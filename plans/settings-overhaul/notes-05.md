# Notes: 05-time-limits-model (implementation)

## What landed
### background.js (scheduled-limit region, stage 05, alarm/ping handlers, getSessionCaps, MIGRATIONS)
- **All day**: `ALL_DAY_BOUNDARY_HOUR = 4` (`MORNING_EARLIEST_HOUR` now aliases it). `windowTimes(entry)`
  feeds the five window helpers (`isWindowActive`, `getWindowDateKey`, `getWindowEndTimestamp`,
  `getCurrentWindowStartTimestamp`, `getNextWindowStartTimestamp`) a start == end == 04:00 window
  for `allDay` entries. **Deviation from the spec's `{s:240, e:1680}` idea:** the existing
  overnight branch already treats start == end as exactly 24 h (evening part = today, early part =
  previous day), so no special case was needed and all five helpers agree at the seam by
  construction. Stored times are ignored for all-day entries.
- **Scope**: `entryAppliesTo(entry, domain, targetSites)` = domain is a target site AND
  (`sites` missing/null or includes it). Legacy entries = all target sites.
- **Per-limit spans**: `scheduledSpans = {[id]: {start, lastLiveness}}` (closed = key absent).
  `readScheduledSpans(data, entries)` falls back to the legacy global span copied to every entry
  when `scheduledSpans` was never written. `reconcileSpan()` is the old open/close/bank logic as a
  pure per-span function; `syncSpanStateSerialized(now, {livenessDomain})` runs it per entry with
  only in-scope sessions, banks per entry, reschedules only entries that transitioned.
  - **Legacy keys are kept and still written** as a derived "any session granting" mirror
    (HANDOFF §3 says never delete them; spec 05 said delete after migrating, HANDOFF wins). Nothing
    in 2.0 reads them except the fallback above. This is also why every pre-existing test that
    asserts `scheduledSpanStart` passed unchanged.
  - **Per-entry spans only (re)open on fresh activity** (`isAnySessionFreshlyActive`, the rule
    that previously applied only right after a stale-close). Without it, an idle in-scope
    count/single_url session (still "granting" for up to 2 h) re-opened a stale span on every
    sync and billed ~75 % of the time while the user browsed another site. The mirror keeps the
    old rule.
  - **Liveness ping scoping**: a ping from X refreshes an entry's span if X is in scope, or an
    in-scope session is a running duration session (needs no page evidence, as before) or was
    itself touched within 90 s. Navigation/alarm syncs refresh as before.
- **Count**: `scheduledUsage[id] = {dateKey, bankedSeconds, countedIds[]}` (banking preserves
  `countedIds`; both reset with dateKey). `checkScheduledLimits(entries, usage, spans, now,
  hfMap, {domain, targetSites, contentId, sweep})`; `scheduledBlockReason` = block/time/count.
  Exhausted count blocks every in-scope navigation except an already-counted id; sweeps never
  redirect for count. A limit with time AND count blocks at whichever runs out first.
  - **Deviation:** the count is recorded only if the navigation is finally ALLOWED.
    `stageScheduledLimits` pushes the write onto `ctx.onAllow`, which `checkAccessSerialized`
    (spec 00's function, 3-line addition) runs after an ALLOW. Recording "before the blocking
    check" as the spec says would spend the count on a video the picker/cooldown then refused.
    Emergency grants (stage 0) are never counted (consistent with no billing).
- Block redirects carry `&reason=block|time|count` (stage + `schedlimit_` sweep). The sweep now
  only redirects tabs whose domain is in the blocking entry's scope.
- `getSessionCaps(now, domain)`: only in-scope limits when `domain` is given (message passes
  `message.domain`; startSession passes its domain); count-only limits included; each item gains
  `limitCount`, `remainingCount`, `allDay` (`limitMinutes`/`remainingMinutes` are null for
  count-only); new top-level `countCap` (= min(maxVideos, remaining counts)) caps fresh count
  sessions.
- Migration `'2.0-per-limit-spans'`: writes `scheduledSpans` (legacy open span -> every entry,
  else `{}`), skips if already present.
- `__wtbTest` gained the window helpers, `computeUsedSeconds`, `entryAppliesTo`,
  `readScheduledSpans`, `spanFor`, `checkScheduledLimits`, `getSessionCaps`.

### prompt.js (reason/detail lines + picker box only)
- Scheduled-limit screen: "every day · All day (resets 4:00 AM)", reason lines "Count limit used up
  (5 of 5).", "10 min or count 5: time|count used up.", scope line "youtube.com is blocked until
  then." (else "All target sites are"). Old URLs without `reason` infer it.
- Picker: sends `{action:'getSessionCaps', domain}`; box shows "count 3 of 5 left"; count input
  max / clamp use `countCap` (falls back to maxVideos).

### Options (options.html modal + Time Limits panel, options/limits.js, options.css)
- Modal: Time row with an **All day** switch (hides the time row, shows "4:00 AM to 4:00 AM"
  hint, disables overnight hint); Limit Allow / Block fully; when Allow: **Time (minutes)** and
  **Count** fields (word "video" appears nowhere in the dialog); **Sites** All target sites /
  Choose -> checklist of current `targetSites`; Half Full select unchanged.
  "Switch to All day?" link for pre-2.0 4:00 AM -> 3:xx AM entries.
- Validation: nothing entered -> "Enter minutes allowed (0 or more), a count, or choose Block
  fully."; 0 min + count -> rejected (0 min = Block fully; legacy "Allow 0" with no count still
  saves a full block); bad count; Choose with no site; sites not in targetSites are dropped.
  Saved shape always has `allDay`, `limitCount` (null = none), `sites` (null = all).
- Warning (live) when count-only and the scope has non-countable sites:
  "instagram.com, reddit.com have no time limit here until the count is used up. Add minutes to
  cap them." Countability uses `WTBSites.isCountable` if loaded, else youtube.com (sites.js is not
  loaded by options.html; adding it would mean editing tests/options-scripts.js).
- List rows are cards: `.limit-card > .limit-body (.limit-title bold, .limit-detail, .limit-sites,
  .hf-pattern-badge) + .limit-actions` with two 40 px `.icon-btn`s stacked (Edit on top, Remove
  below; inline SVG, aria-label "Edit limit"/"Remove limit", visually hidden text "Edit"/"Remove",
  edit also has `btn-secondary`, remove `remove-btn` so old selectors keep working). CSS uses
  existing tokens only; `.sr-only` helper added.

## Tests
- `tests/time-limits-model.test.js` (32): all-day helpers/seam/date key/alarm/reset/HF/caps; scope
  (exhausted youtube-only vs instagram, removed target, no cross-billing, all-sites billed by both,
  two independent scoped limits, getSessionCaps by domain + startSession trim, scoped sweep, ping
  scoping both ways); count (A/B/C/reload/homepage/instagram, reset at 04:00, picker-refused not
  counted, count session, out of scope, 10 min or 5 both ways, banking keeps ids, no sweep,
  remainingCount/countCap); migration (copy + identical used seconds + caps, closed/already done,
  unmigrated reader, legacy entries).
- `tests/time-limits-options.test.js` (16, jsdom): save shapes, validation, warning text, edit
  round-trips, legacy entry, Switch-to-All-day, cards, icon buttons, CSS classes.
- `tests/time-limits-prompt.test.js` (3): block-screen lines and picker box/count cap.
- `tests/emergency-everywhere.test.js`: todo **d** is now a real count-exhausted test; **e** uses
  `allDay: true` (stored times 9-10 deliberately outside the clock to prove they're ignored).
- No pre-existing test was edited apart from those two placeholders. `npm test`: 29 suites,
  471 passed, 0 todo.

## Not done / for a human
- E2E (`scheduled-limits.spec.js`, `span-usage.spec.js`) not run: no Playwright browsers here.
  They only use legacy keys + the mirror, which keeps the old semantics; should pass.
- Manual: add an All-day / Count / youtube-only limit in the popup at 360 px; watch a YouTube
  count limit block the 3rd video and the homepage while reloading video 1 still works.
- Wave G TIPS (prompt.js) should mention All day.
