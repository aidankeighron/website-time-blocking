# Notes: 02-halffull-longest-match (implementation)

## What landed (background.js, Half Full region only)
- `HF_PATTERN_CACHE_TTL_MS` (30 min) next to `HF_TASK_CACHE_TTL_MS`.
- `hfIsPatternActive` removed. Replaced by:
  - `hfGetTodayTasks(token, auth)` -> `tasks[] | null` (same 2-min `halfFullTaskCache`, same
    "no stale fallback on server error" rule; null = indeterminate).
  - `hfParsePatternDocs(data)` (same parsing as `options/limits.js refreshHalfFullPatterns`;
    options still uses its own copy) and `hfGetPatterns(token, auth)`: caches
    `halfFullPatterns` + `halfFullPatternsFetchedAt`. On fetch failure returns whatever is cached
    (stale or `[]`), never indeterminate. A list written by options.js has no timestamp, so it is
    used as fallback but refetched on the next check.
  - Pure: `hfBestPatternForTask`, `hfActivePatternKeys`, `hfBuildCandidates`,
    `hfLimitPatternKey`, helpers `hfNormType` / `hfPatternKey` / `hfMatches` / `hfCompareIds`.
    Tie-break: longest text, then start/end over contains, then lowest id, then key.
    Type `'any'|'contains'|undefined|other` -> contains. Keys are `lowercase(text)|type`.
  - `buildHalfFullPatternMap(entries, now)`: no checked entry -> `{}`; no token / no auth / tasks
    null -> every checked entry `true`; else fetches tasks + patterns in parallel once, candidates =
    fetched patterns + every limit's `halfFullPattern` (read from storage `scheduledLimits` as well
    as `entries`, because `getSessionCaps` passes a filtered list). Fetched patterns win on id
    collision (a limit's stale copy resolves to the current Half Full text by id).
  - Jest-only export `globalThis.__wtbHalfFull` (kept separate from `__wtbTest` to avoid editing
    the shared line at the bottom of the file).
- Message handlers `halfFullAuthChanged` / `refreshHalfFullCache` now also remove
  `halfFullPatternsFetchedAt` (the list itself is kept for the options dropdown).

## Decisions / caveats
- Invisible patterns (`visible:false`) are included as candidates (spec: "full pattern list").
  If Half Full treats hidden patterns as disabled, filter them in `hfBuildCandidates`.
- `hfRefreshTokenNow` sign-out removes `halfFullPatterns` but not `halfFullPatternsFetchedAt`
  (token-refresh code is on the do-not-touch list). Harmless: an empty list with a fresh
  timestamp only means limit-only candidates for <=30 min; signing back in sends
  `halfFullAuthChanged`, which clears the timestamp.
- The periodic recheck alarm ceiling is still the 2-min task TTL; pattern-list changes can take
  up to 30 min to be seen (the "Check again" button clears both).

## Checks
- `tests/halffull-patterns.test.js`: 26 tests (pure tables work/workout/homework and `!`/`!!`,
  tie-breaks, dedupe, id resolution; navigation scenarios: both limits with `!!` unused/used,
  only `!` limit with `!!` fetched or cached, pattern fetch failure, open `!` task, network/server
  errors and signed-out stay blocked, 404 = no tasks, cache-clearing messages, filtered entries).
- `npm test`: 24 suites, 352/352 pass.
- Running the new file alone prints Jest's "did not exit one second after" note: the 5 s
  `AbortSignal.timeout` timers on mocked fetches. Not a failure; not seen in the full run.
- Not run: `tests/e2e/hf-recheck.spec.js` (Playwright). Run it before release.
