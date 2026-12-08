# Notes: 06-site-mode-and-global-rules (implementation)

## What landed
### background.js
- `resolveSiteSettings(domain, data)` implemented (pure): own value from `siteSettings[domain]`
  (non-boolean values ignored -> `SITE_DEFAULTS`), global `'on'`/`'off'` wins, anything else =
  perSite. `linkBypass` is also ANDed with `WTBSites.supportsLinkBypass(domain)` (false if the
  catalog isn't loaded). Null/junk storage -> defaults.
- `stageSiteMode`: when `ctx.site.alwaysBlocked` is false, creates
  `{type:'free', origin:'limitsOnly', startTime, lastActive}` or refreshes `lastActive` of an
  existing free session, writes, `syncSpanStateSerialized(now)`, ALLOW.
  **Choice:** any other session on the domain (duration/count/single_url) is replaced by the free
  session. Its `session_` alarm is harmless (handler only acts on `type === 'duration'`).
  Leftover cooldowns are not touched.
- `stageActiveSession`: a `free` session found there (site is Always blocked again) is deleted,
  spans synced, then normal flow continues (cooldown -> cooldown screen, else picker).
- `isSessionGrantingAccess('free')`: strict `now - lastActive <= SPAN_TOLERANCE_MS`.
  `isSessionFreshlyActive` already handled it (default branch). `refreshSessionLiveness` accepts
  `free`, so the content heartbeat keeps it alive.
- `__wtbTest` gained `isSessionGrantingAccess`, `isSessionFreshlyActive`.
- Known small under-billing: after a tab was hidden > 90 s, the first heartbeat on return only
  refreshes `lastActive` (the span sync in the ping runs first), so billing resumes on the next
  ping (up to 30 s unbilled). Navigations open the span at once.

### content.js / prompt.js
- Overlay hidden for `free` sessions (heartbeat still runs).
- `followActiveSessionIfGranting`: `free` -> navigate through. If the site is Always blocked
  again, the background drops the free session on that navigation and shows the picker (one bounce).

### Options (Sites tab) - matches the approved mockup, not the spec's chips/"All sites" card text
- `options.html`: new section "Rules for Every Site" (`#global-rules`) under Target Websites, two
  `.seg.rule-seg` tri-states (Per site / Force on / Force off; radios `rule-alwaysBlocked`,
  `rule-linkBypass`) with the exact `.hint` texts. No intro paragraph. Also loads `sites.js`
  before `options/common.js` (needed for `supportsLinkBypass`; jest already has it via setup.js,
  and limits.js now uses the real `WTBSites.isCountable` in the browser).
- `options/common.js`: `SITE_DEFAULTS`, `GLOBAL_RULE_KEYS`, `siteSupportsLinkBypass`,
  `ownSiteSettings`, `globalRuleOf`, `resolveSiteSettings` (copy of the background resolver).
- `options/sites.js`: rows are `li.site-li` = `span.site-main` (domain only, first child so the
  old `li.childNodes[0].textContent` readers/tests still work; also `li.dataset.domain`),
  `span.site-sub` ("Asks before opening" / "Free, blocked only by time limits"), switch
  `.site-ab-toggle`, hidden `div.site-extra` with "Bypass when opened from a link"
  (`.site-lb-toggle`, catalog sites only) and Remove. Tap the row (or Enter/Space on the domain,
  `role=button`, `aria-expanded`) to expand; clicks on the switch / extras don't toggle.
  Switches save immediately (read-merge-write of `siteSettings`). Forced global rule -> the
  switch shows the forced value, is disabled, title "Set for all sites under Rules for Every
  Site"; sub-label shows the effective value. Remove deletes `siteSettings[domain]` in the same
  write as `targetSites`. Adding writes no entry.
- `options.css`: grid row layout, small CSS chevron after the domain (not text; delete the
  `.site-main::after` rules if the mockup has none), darker unchecked track inside rows (the
  default track was invisible on the row's grey), disabled-switch style, rule block spacing.
  Checked at 360 px and 400 px in headless Chrome: no horizontal scroll.

## Tests (npm test: 32 suites, 519 passed)
- `tests/site-mode.test.js` (36): resolver truth tables (alwaysBlocked 3x4, linkBypass 3x3,
  non-catalog, junk storage); limits-only: free session/no prompt, full block, morning block,
  1-min cap with 30 s heartbeats for 70 s -> blocked, no heartbeats -> 90 s billed only,
  heartbeat refresh, existing session replaced + cooldown kept; global off/on/perSite; flip back
  -> picker, -> cooldown screen, span closes and banks.
- `tests/sites-options.test.js` (10, jsdom): row structure, switch writes + sub-label, restore,
  expand/link-bypass only on catalog sites, linkBypass write, remove drops the entry, add writes
  none, section texts/no em dash, global control disables switches, restore rules.
- `tests/site-mode-prompt.test.js` (2): free session navigates through; no session -> picker.
- `tests/foundation.test.js`: the "stub until spec 06" expectation now asserts the resolved value.

## For spec 07 / a human
- 07: `siteSettings[domain].linkBypass` is written by the UI; `ctx.site.linkBypass` is resolved
  (global rule + catalog support). Implement only `stageLinkBypass`.
- Manual: set reddit to free in the popup, browse it with a 1-min all-day limit, confirm it
  blocks after about a minute of visible use; flip back on -> picker on next navigation.
- Optional (not done): a tab already sitting on the picker isn't released when its site is
  switched to free (it follows only on its next storage change/navigation).
