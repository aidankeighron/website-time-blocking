# 02 — Half Full: longest matching pattern wins  [opus]

## Bug
User has patterns `!` (red → full-block limit) and `!!` (blue → 10-min limit). After the last `!`
task is checked off, the red full block persists while any `!!` task is open.

**Cause** (background.js l.160-224): `buildHalfFullPatternMap` calls `hfIsPatternActive(entry.halfFullPattern)`
per limit; each call returns true if *any* unchecked task matches *that* pattern via plain
`startsWith`/`endsWith`/`includes`. `"!! pay rent"` matches `!` under every type, so the `!` limit
stays active. Nothing assigns a task to a single best pattern.

## Required semantics
For each unchecked task title (case-insensitive, as today): collect every pattern that matches by
its own type (`start` → startsWith, `end` → endsWith, anything else incl. `any`/`contains` →
includes). The task belongs to the **single best** pattern = longest pattern text. Ties (same
length): prefer `start`/`end` over `contains`; then same text+type are the same pattern
(dedupe by normalized `text|type`); finally lowest id (deterministic). A limit's condition is
active iff at least one unchecked task's best pattern is that limit's pattern (match by id, or by
normalized `text|type` if the id isn't in the candidate set).

Examples to encode as tests: patterns `work`(contains), `workout`(contains):
`"workout legs"` → workout; `"homework"` → work; `"work on workout plan"` → workout (longest wins).
`!`(start), `!!`(start): `"!! a"` → `!!`; `"! a"` → `!`; `"!!! a"` → `!!`.

## Candidate pattern set
Must include patterns that are NOT attached to any limit (otherwise with only the `!` limit
configured, a `!!` task would still trigger it). Source: the user's full Half Full pattern list.
- Background fetches `users/{uid}/pattern` (same parsing as `options.js refreshHalfFullPatterns`,
  l.553-579 — move parsing into a shared helper in background.js; options.js keeps calling its own
  for now, 01/05 may later switch it to a message) and caches in `halfFullPatterns` with a
  `halfFullPatternsFetchedAt` timestamp, TTL 30 min, refreshed alongside the task fetch.
- Candidates = cached `halfFullPatterns` ∪ every `scheduledLimits[].halfFullPattern`.
- If the pattern fetch fails and the cache is empty: fall back to candidates from limits only
  (today's behaviour, but still longest-match among them) — conservative, never "unblock everything".

## Files
- `background.js` — HF region only (l.45-225): new pure `hfBestPatternForTask(name, candidates)`,
  `hfActivePatternKeys(tasks, candidates) -> Set`, rewrite `buildHalfFullPatternMap` to fetch tasks
  once, compute the set once, map each entry. Keep `hfIsPatternActive` only if still used (else remove).
  Keep conservative fallbacks: no token / fetch error → limit active (`true`), as today.
- `tests/halffull-patterns.test.js` (new). Do not touch other regions.

## Steps
1. Extract task fetch from `hfIsPatternActive` into `hfGetTodayTasks()` → `tasks[] | null` (null =
   indeterminate). Same cache/TTL semantics.
2. Add `hfGetPatterns()` with its own cache (see above).
3. Pure matching functions + tie-break; normalize `type` (`'any'|'contains'|undefined` → contains).
4. `buildHalfFullPatternMap(entries, now)`: if no entry needs checking → `{}`; tasks null → every
   checked entry `true`; else compute active keys and map.
5. `halfFullAuthChanged` / `refreshHalfFullCache` messages also clear the pattern cache timestamp.

## Acceptance (jest, mock `fetch`)
- `!`/`!!` scenario: tasks `[{name:'! a', checked:true}, {name:'!! b', checked:false}]`, limits
  `!`(full) and `!!`(10 min) → navigation to youtube.com while both windows active: NOT blocked by
  `!` limit (no `limitId=<!>` in redirect); `!!` limit applies normally (blocked only when its 10 min used).
- Same with only the `!` limit configured but `!!` existing in `halfFullPatterns` → `!` inactive.
- `work`/`workout`/`homework` table test on the pure function.
- Fetch failure → limits stay active (existing conservative behaviour).
- Existing `scheduled-limits.test.js` HF tests and `e2e/hf-recheck.spec.js` still pass.
