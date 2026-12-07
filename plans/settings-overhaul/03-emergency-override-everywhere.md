# 03 — Emergency override works on every block  [opus]

Depends on: 00 (stage functions, migration runner), 01 (Bypass tab exists).

## Audit: every blocking path and what changes

| # | Path (code) | Screen | Today | After |
|---|---|---|---|---|
| a | `guardNavigation` short-form (bg l.841) | `msg=SHORT_FORM` | no override | emergency button; grant bypasses short-form for that domain |
| b | stage scheduled limits — full block (l.1037) | `SCHEDULED_LIMIT` | none, beats sessions | button; grant checked before this stage |
| c | stage scheduled limits — cap exhausted (time) | same | none | same |
| d | scheduled count exhausted (added by 05) | same | — | same |
| e | all-day limit (05, same stage) | same | — | same |
| f | Half Full conditional limit | same (+ "Check again") | none | same |
| g | morning block (l.1052) + `startSessionInternal` refusal (l.1949) | `MORNING_BLOCK` | none, and sessions refused | button; `origin:'emergency'` exempt from refusal |
| h | duration cooldown (stage cooldown) | cooldown | extend/emergency (if mode) | emergency always if enabled + extend if enabled |
| i | count cooldown / `Limit Reached` (count session N+1) | cooldown | emergency if mode | same as h |
| j | `Session Expired` / `Time Up` / `Finished` → picker | picker | n/a (user can pick) | unchanged |
| k | alarm sweeps: `schedlimit_` (l.1394), `sweepTabsForMorningBlock`, `sweepTabsForShortForm`, `session_` alarm | redirect open tabs | would kick an emergency tab out | skip tabs whose domain has an active grant |
| l | prompt pages already open for that domain in other tabs | any | — | storage listener: a new grant for this domain → navigate through |

## Storage
- New: `overrideGrants = { [domain]: { startTime, endTime } }` (domain = `getDomain`, so youtu.be →
  youtube.com; tiktok.com works though it's not a target).
- New settings: `emergencyEnabled: bool`, `quickExtendEnabled: bool` (independent).
  Keep reading `extensionDuration`, `emergencyOverrideMinutes`, `emergencyOverridesPerWeek`,
  `emergencyOverrideUsage` unchanged.
- Migration `'2.0-override-split'` (via 00's runner): from legacy `overrideEnabled`/`overrideType`:
  `quickExtendEnabled = overrideEnabled && overrideType==='extend'`;
  `emergencyEnabled = (overrideEnabled && overrideType==='emergency') || DEFAULT_ON` where
  `DEFAULT_ON` follows README open question 1 (recommended `true`). Leave legacy keys in place.
  `resolveOverrideSettings` reads new keys first, legacy as fallback (readers must work unmigrated).
- `getOverrideStatus` returns `{ emergency:{enabled, minutes, perWeek, used, remaining, weekKey},
  extend:{enabled, seconds} }`; keep the old flat fields too until prompt.js is updated in this
  same piece (then remove).

## Background steps
1. `stageEmergencyGrant(ctx)`: grant for `ctx.domain` with `now < endTime` → return `{allow:true}`
   (no redirect). Expired grant → delete it (inside the queue).
2. `guardShortForm`: before redirecting, `if (await hasActiveGrant(domain)) return null-ish/allow`.
3. `startSessionInternal(origin:'emergency')` → replace with a dedicated message
   `action:'useEmergencyOverride', url` → `useEmergencyOverride(url, tabId)` inside the queue:
   check enabled + remaining > 0 (weekly), write grant `{now, now+minutes}` + `emergencyOverrideUsage`
   in one `storage.set`, create alarm `override_<domain>` at endTime. Allowed during morning block
   and any scheduled limit. **Does not** touch `activeSessions`/`cooldowns`. Keep accepting the old
   `startSession` with `origin:'emergency'` by routing to the same function (back-compat for open tabs).
4. Alarm `override_<domain>`: delete the grant, then re-run `guardNavigation` for every tab on that
   domain (so whatever block is in force — limit, morning, cooldown, picker — takes over; a still
   valid session simply allows).
5. Sweeps (k): `schedlimit_` handler, `sweepTabsForMorningBlock`, `sweepTabsForShortForm`: skip
   domains with an active grant (read `overrideGrants` once per sweep).
6. Span billing: grants are **not** sessions → not in `isAnySessionGrantingAccess` → not billed.
   Document this next to `isSessionGrantingAccess`.
7. Quick extend unchanged (duration session `origin:'extend'`, only on duration cooldowns), but
   gated by `quickExtendEnabled`.
8. `getOverrideStatus` message unchanged name.

## Prompt (prompt.js) steps
1. One shared renderer `renderEmergencySection(container, {delay})`, used by `showShortFormBlockUI`,
   `showScheduledLimitBlockUI`, `showMorningBlockUI`, `showCooldownUI`:
   - enabled & remaining>0 → button "Emergency override · N min" (disabled for the input delay like
     the existing bypass buttons) + note "X of Y left this week".
   - enabled & 0 left → note "No emergency overrides left this week. They reset on Monday."
   - disabled → small link "Emergency overrides are off · turn on in Settings" → opens
     `options.html#bypass` via `chrome.runtime.openOptionsPage` + hash (or `tabs.create`).
   - click → `_sendMessage({action:'useEmergencyOverride', url:intendedUrl})` → success → `navigateToSite()`;
     failure → re-render section with fresh status.
2. Remove the "No session can bypass it" / "no override" copy; replace with "Only an emergency
   override can lift this early."
3. `watchStorageForDomain`: also react to `overrideGrants` changes (path l), on every screen type
   (scheduled/morning/short-form currently don't watch storage at all).
4. Cooldown screen: Extend button only if `extend.enabled`; emergency via the shared renderer.

## Content script (content.js)
- Overlay: if `overrideGrants[domain]` active, show "Emergency m:ss" (warning style) — read the key
  alongside `activeSessions`, listen for its changes. Keep the heartbeat logic untouched.

## Options (Bypass tab, from 01)
- Replace the radio with two cards/switches: Emergency passes (per week, minutes, live "N of M left
  this week") and Quick extend (seconds). Save immediately on toggle, numbers on change.
- Update `tests/override-shortform-options.test.js` accordingly.

## Acceptance — jest `tests/emergency-everywhere.test.js` (one test per path)
For each of a–i: set up the block, call `fireMessage({action:'useEmergencyOverride', url}, {tab:{id}})`
→ `{success:true}`; then navigate the same URL → no redirect (`tabs.update` not called with a prompt URL);
weekly `used` incremented by 1. Plus:
- Morning: `startSession` fresh still refused; emergency allowed.
- Grant expiry alarm → tab redirected to the block that's in force (scheduled limit id in URL).
- Remaining 0 → refused, no grant. Disabled → refused.
- Sweeps skip granted domains (schedlimit alarm with tab on granted domain → no redirect).
- Grant doesn't change `scheduledSpanStart`/usage (no billing).
- Cooldown survives: cooldown active, use emergency, alarm fires → cooldown screen, same endTime.
- Migration table: (enabled, type) × (install, update) → expected new keys.
- prompt.js: jsdom test that each of the 4 screens renders the button with enabled status and the
  Settings link with disabled status.
- E2E (`tests/e2e/blocking-extras.spec.js`): one Chrome+Firefox flow — full-block scheduled limit →
  click emergency → site loads.
