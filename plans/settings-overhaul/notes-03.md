# Notes: 03-emergency-override-everywhere (implementation)

## What landed
### background.js
- Override section rewritten (`// --- Emergency Override (spec 03) ---`):
  - `EMERGENCY_DEFAULT_ON = true` (README Q1, recommended answer).
  - `legacyOverrideSettings(data)` (v1.38 switch / pre-1.38 extensionDuration fallback),
    `resolveOverrideSettings(data)` now returns `{ emergencyEnabled, quickExtendEnabled,
    extensionSeconds, emergencyMinutes, perWeek }`. New keys win; unmigrated: emergency on,
    legacy decides quick extend.
  - `getOverrideStatus` returns ONLY the new shape `{ emergency:{enabled, minutes, perWeek, used,
    remaining, weekKey}, extend:{enabled, seconds} }` (old flat `mode`/... fields removed, since
    prompt.js was updated in this piece).
  - Grants: `isGrantActive`, `grantedDomainsIn` (pure), `activeGrantDomains` (one read per sweep),
    `hasActiveGrant`, `useEmergencyOverride[Internal](url, tabId)` (queued; checks enabled +
    weekly remaining, writes `overrideGrants` + `emergencyOverrideUsage` in one `set`, alarm
    `override_<domain>`), `endEmergencyGrant(domain)` (queued delete, then `guardNavigation` for
    every tab on the domain OUTSIDE the queue; an early alarm re-arms instead).
  - **Choice:** using a pass while the domain's grant is still running returns success without
    spending another use (a second tab / double click doesn't burn the allowance).
  - Expired grants are pruned in `useEmergencyOverrideInternal` only when a new grant is written,
    and by `stageEmergencyGrant` on navigation.
- `stageEmergencyGrant` implemented (ALLOW / delete expired). `loadAccessContext` reads
  `overrideGrants` → `ctx.grants`.
- `guardShortForm`: grant → not blocked. Sweeps skip granted domains: `schedlimit_`,
  `sweepTabsForMorningBlock`, `sweepTabsForShortForm`, and the `session_` alarm's Time Up redirect.
- Messages: `useEmergencyOverride {url}` → `{success, endTime?, error?}`; `openBypassSettings`
  (opens `options.html#bypass` via `tabs.create`; used by the block screens' "turn on in
  Settings" link, works on the Firefox test-bridge page too). `startSession` with
  `origin:'emergency'` is routed to the grant at the top of `startSessionInternal` (exempt from
  the morning refusal) for v1.38 tabs still open.
- Quick extend: `startSessionInternal` refuses `origin:'extend'` unless `extend.enabled`
  (gated in the background, not only in the UI). `isCooldownBypassOrigin` keeps 'emergency' for
  v1.38 emergency sessions left in storage.
- Migration `'2.0-override-split'` appended to `MIGRATIONS`. Only writes a key that isn't already
  a boolean (settings UI may have saved it first). Legacy keys untouched. `migrateOverrideSettings`
  (v1.38) unchanged and still runs first in `onInstalled`.
- No billing: documented above `isSessionGrantingAccess`; grants aren't sessions, so spans never
  open for them (tested).
- Test hooks added to `__wtbTest`: `resolveOverrideSettings, getOverrideStatus,
  useEmergencyOverride, endEmergencyGrant, grantedDomainsIn`.

### prompt.js / prompt.css
- `EMERGENCY_SECTION_HTML` (defined above `init()` because the short-form screen renders
  synchronously) + `renderEmergencySection(container, {delay, status?})` used by all four screens.
  Button "Emergency override · N min" held back by the input delay (block screens other than
  cooldown now read `inputDelay`), note "X of Y emergency overrides left this week.", none-left
  note, or disabled link "Emergency overrides are off · turn on in Settings". Failure re-renders
  from fresh status.
- `watchGrantsForDomain(domain)` called first in `init()` for every screen: checks once (e.g.
  after Back) and on every `overrideGrants` change (extension pages only; the Firefox bridge page
  has no `storage.onChanged`, same limitation as before).
- Copy: "No session can bypass it" / "no override" → "Only an emergency override can lift this
  early." Cooldown: Extend only if `extend.enabled`; old emergency button code removed.
- One TIP reworded (it said "or a quick Extend"); Wave G still owns the rest of the TIPS.
- CSS: `.emergency-section[hidden]`, no double divider after the bypass buttons, link style.

### content.js
- Reads `overrideGrants` with `activeSessions`; an active grant shows "Emergency m:ss" (warning
  style) instead of the session text; listens for `overrideGrants` changes. Heartbeat untouched
  (no heartbeat for a grant alone). Test bridge untouched.

### Options (Bypass panel + options/bypass.js)
- Structure kept: header switch, segmented "Emergency passes / Quick extend", fields per kind.
  Each kind's pane now starts with its own switch (`#emergency-enabled`,
  `#quick-extend-enabled`); the segmented control only picks which pane is shown.
  Header switch = "any on" (derived, no extra key): off → both off; on → emergency passes on.
  Editor hidden only when both are off at load.
- Live "N of M left this week." (`#emergency-left`, follows `emergencyOverrideUsage` changes).
- Switches save immediately, numbers on `change` (clamped). The Save button is gone.
- Hint now says "from any block screen".

## Tests
- New `tests/emergency-everywhere.test.js` (51 + 1 todo): paths a (Shorts on target, TikTok
  non-target), b, c, e (24 h window), f (Half Full signed out), g, h, i (Limit Reached and count
  cooldown); morning refusal vs emergency (+ legacy message); expiry alarm → scheduled-limit
  screen with limit id; valid session keeps allowing; early alarm re-arms; expired grant on
  navigation; refusals (0 left, disabled); sweeps (schedlimit, morning, short-form, session_);
  no billing; cooldown survives with same endTime; migration table (12 rows) + runs-once +
  unmigrated reader; status shape; Settings link; jsdom of all four screens (enabled / disabled),
  none-left, input delay, click/failure re-render, Extend gating.
- **d (count limits) is `test.todo`**: limit counts don't exist until spec 05. Stage 0 runs before
  `stageScheduledLimits`, so 05 should turn it into a real test (and switch path e to `allDay`).
- Ported to the new semantics: `tests/emergency-override.test.js` (status shape, grants instead
  of emergency sessions, quick-extend gating, v1.38 emergency session still resumes cooldown),
  the Emergency describe of `tests/override-shortform-options.test.js` (short-form describe not
  touched), `tests/session-caps.test.js` extend test now sets `quickExtendEnabled: true`.
- E2E `tests/e2e/blocking-extras.spec.js`: emergency test asserts a grant; new full-block
  scheduled limit → emergency → site loads; default now shows emergency (no Extend); disabled →
  Settings link. **Not run** (no Playwright browsers in this sandbox).
- `npm test`: 26 suites, 419 passed + 1 todo (includes the concurrent 08 session's tests).

## Still to do by a human
- Run `npm run test:e2e` (blocking-extras + extend specs in youtube/session-sync/session-fixes
  rely on the legacy-key fallback for quick extend; should pass).
- Manual: scheduled full block → Emergency button → site opens → overlay "Emergency 4:59" → after
  N min the tab is sent back to the scheduled-limit screen. Check the Bypass tab at 360 px.
