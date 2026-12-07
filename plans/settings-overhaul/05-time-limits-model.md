# 05 — Time limits: all-day, per-limit site scope, count + duration  [opus]

Depends on: 00, 01. Should land after 02 and 03 (same file regions nearby; see HANDOFF).
Covers requirements 1, 3, 4.

## Data shape (scheduledLimits entry, additive)
```js
{
  id, days:[0-6], startHour, startMinute, endHour, endMinute,   // ignored when allDay
  allDay: false,            // NEW. true = whole day for each selected day
  limitMinutes: 30,         // existing. 0 = full block (legacy meaning kept). null = no time budget (count-only)
  limitCount: null,         // NEW. unique countable items (YouTube videos) per occurrence; null = none
  sites: null,              // NEW. null = all target sites; string[] = these domains only
  createdAt, halfFullPattern
}
```
Validation: full block ⇔ `limitMinutes === 0` (count ignored). Otherwise at least one of
`limitMinutes > 0` / `limitCount > 0`. `sites` entries must be in `targetSites` at save time; a
site later removed from `targetSites` is just ignored (no blocking for non-targets). Empty array is
invalid (editor prevents it).

## All-day (requirement 1)
- Day boundary per README open question 3; recommended **4:00 AM → 4:00 AM** (constant
  `ALL_DAY_BOUNDARY_HOUR = 4`, shared with `MORNING_EARLIEST_HOUR`). An all-day occurrence for day D
  runs D 04:00 → D+1 04:00. Implement by treating allDay as a 24 h window starting at the boundary:
  give the window helpers a normalized view `{s: 240, e: 240+1440}` and special-case `e - s === 1440`
  (the existing overnight logic assumes e ≤ s means overnight; 24 h windows must not hit that path).
- Update together (they must agree at the seam): `isWindowActive`, `getWindowDateKey`,
  `getWindowEndTimestamp`, `getCurrentWindowStartTimestamp`, `getNextWindowStartTimestamp`.
  Consecutive all-day days: window "ends" at 04:00 and the next starts at 04:00 the same instant →
  usage resets per day; blocking is continuous (full block). Alarm at the seam must re-evaluate.
- Display: "All day" in list, block screen "All day (resets 4:00 AM)".
- Full block + all day + Half Full condition = "blocked until the task is done" (requirement 1
  use case) — no extra code, just test it.
- Do NOT auto-convert existing 4:00→3:00 entries; the editor shows a one-time hint on such entries
  "Switch to All day?" (optional nicety).

## Per-limit scope (requirement 3) — span refactor
Today one global span bills every active entry. Scoped limits need per-entry spans.
- New storage `scheduledSpans = { [entryId]: { start, lastLiveness } }` replaces
  `scheduledSpanStart`/`scheduledSpanLastLiveness`.
- `entryAppliesTo(entry, domain, targetSites)` → `entry.sites == null ? targetSites.includes(domain) : entry.sites.includes(domain)`.
- `syncSpanStateSerialized`: for each entry, "granting" = some session in `activeSessions` whose
  domain is in scope is granting (`isSessionGrantingAccess`); same close/bank/re-open rules as
  today, per entry (stale-close re-open needs `isSessionFreshlyActive` among in-scope sessions).
  `computeUsedSeconds`, `computeNextEventTime`, `scheduleSingleEntryAlarm` take the entry's span.
- Liveness ping (`scheduledLimitLivenessPing`, carries `domain`): refresh `lastLiveness` of open
  spans whose scope includes that domain only.
- `checkScheduledLimits(entries, …, domain)` returns only entries that apply to `domain`.
  `stageScheduledLimits` passes `ctx.domain`. `schedlimit_` alarm sweep redirects only tabs whose
  domain is in the blocking entry's scope (and, after 03, without a grant).
- `getSessionCaps(now, domain)`: only in-scope entries cap the picker (prompt.js passes domain in
  `getSessionCaps` message; fall back to all when absent).
- Migration `'2.0-per-limit-spans'`: if legacy global span open, copy `{start, lastLiveness}` to
  every entry (equivalent to old semantics since old entries are all-sites); delete legacy keys
  only after writing. Readers: if `scheduledSpans` missing, derive from legacy keys.

## Count (requirement 4)
- Countable = `WTBSites.isCountable(domain)` (YouTube only in v2.0). ID = `WTBSites.contentId(url)`.
- Usage record grows: `scheduledUsage[id] = { dateKey, bankedSeconds, countedIds: [] }` (reset with dateKey).
- Recording: in `stageScheduledLimits`, before the blocking check, for each active, in-scope entry
  with `limitCount` and a countable content URL: if ID not in `countedIds` and
  `countedIds.length < limitCount` → push (write inside the queue). If ID is new and
  `countedIds.length >= limitCount` → this entry blocks this navigation.
- Exhausted-by-count semantics (mirror session count): the Nth item is allowed; after that, any
  navigation in scope blocks **except** reopening an already-counted ID (so the current video
  isn't cut off on reload/SPA re-fire). Alarm sweeps do not redirect for count exhaustion (only
  navigations do); time exhaustion keeps today's sweep.
- Count is recorded regardless of session type (picker session, `free` session from 06, link
  bypass from 07) — it's per limit, not per session.
- Non-countable sites in scope consume only minutes. A count-only limit (`limitMinutes:null`) never
  blocks a non-countable site **until** the count is exhausted by YouTube, then blocks the whole
  scope (README D5).
- Prompt scheduled-limit screen: reason line "5-video limit used up" / "10 min or 5 videos — videos
  used up". `getSessionCaps` limits[] gains `remainingCount` for the picker's "Scheduled limit
  active" box and to cap a count session's number.

## Options (Limits tab)
Editor (modal/bottom sheet from 01) adds: **All day** switch (hides time row, disables overnight
hint), Limit: `Block fully | Allow` → when Allow: `[ ] min` and `[ ] videos` (either/both; helper
"Videos count on YouTube only"), **Sites**: radio `All target sites | Choose` → checklist of
`targetSites`. Warning line when count-only and scope has non-countable sites. List row shows scope
chips and "10 min or 5 videos". Validation messages for the new rules.

## Acceptance (jest)
- All-day: active at 04:00, 12:00, 03:59 next day; inactive on unselected day after 04:00; date key
  rolls at 04:00; full-block all-day blocks; capped all-day resets at 04:00; alarm scheduled at the seam.
- Scope: limit `sites:['youtube.com']` exhausted → youtube blocked, instagram allowed; instagram
  session time does NOT bill the youtube-only limit; all-sites limit billed by both.
- Two overlapping scoped limits with different sessions → independent usage.
- Count: limitCount 2 → videos A, B allowed; C blocked; A reload allowed; homepage blocked after
  exhaustion; time-only site in same scope blocked after count exhaustion; counts reset next day.
- `limitMinutes:10, limitCount:5`: blocks at whichever first.
- Migration: legacy open span → all entries' spans equal it; usage continuity across migration
  (used seconds identical before/after).
- **Every existing test in `scheduled-limits.test.js`, `session-caps.test.js`, `prompt-backstop.test.js`
  and e2e `scheduled-limits.spec.js`, `span-usage.spec.js` passes** (update only call signatures).
- Options jsdom: all-day save shape, scope save shape, count-only validation, warning text.
