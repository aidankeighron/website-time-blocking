# Settings & Blocking Overhaul — Plan

Target release: **v2.0** (blocking semantics change: emergency bypasses everything, sites can be
"limits only", limits get scopes). Baseline: v1.38 (commit `55fb011`).

## 1. Goal

Make the extension's blocking rules more flexible (all-day limits, per-limit site scope,
count+time limits, per-site "always blocked" vs "limits only", link bypass, global overrides),
fix the Half Full `!` / `!!` pattern bug, make Emergency Override reachable from **every** block,
hide short-form UI, and rework the popup into a compact tabbed settings layout that works on
desktop popups and Firefox Android.

## 2. Current state (what the code does today)

File map: `background.js` (2055 lines, all decisions), `prompt.js/html/css` (every block screen),
`options.html/js/css` (popup **and** options page, one long scrolling page), `content.js` (session
overlay + 30 s liveness heartbeat + Firefox test bridge), `reminders.js`, `tests/*.test.js` (jest,
`tests/setup.js` mocks `chrome.*`; options tests load `options.html` into jsdom), `tests/e2e/*.spec.js`
(Playwright, Chrome + Firefox).

**Decision order today** (`guardNavigation` l.841 → `checkAccessSerialized` l.1010):
1. Short-form block (`shortFormBlockFor`, any site, target or not) → `msg=SHORT_FORM`. No override.
2. Not in `targetSites` → ignored.
3. Scheduled limits (`checkScheduledLimits`, l.1037) → `msg=SCHEDULED_LIMIT`. Beats any active session.
4. Morning block (l.1052) → `msg=MORNING_BLOCK`. Beats any session; `startSessionInternal` also refuses
   every session (including emergency) while it's active (l.1949).
5. Active session (duration / count / single_url) → allow or end + cooldown.
6. Cooldown → cooldown screen. **This is the only screen that renders Extend / Emergency / Finish.**
7. Otherwise → session picker (the "configuration limits": duration or count + cooldown).

**Scheduled limits** (`scheduledLimits[]`: `{id, days, startHour, startMinute, endHour, endMinute,
limitMinutes (0 = full block), createdAt, halfFullPattern?}`):
- Apply to **all** target sites. There is **no per-limit site targeting** (answer to requirement 3:
  it does not exist; the editor even says "Shared across all target sites in this window").
- Usage is a single global span (`scheduledSpanStart`, `scheduledSpanLastLiveness`) open while *any*
  session on *any* domain grants access; banked per entry in `scheduledUsage[id] = {dateKey, bankedSeconds}`.
- Time-only. No count dimension. No "all day": start == end is rejected by the editor, so the
  user fakes it with 4:00 AM → 3:00 AM (leaves a 1 h hole).
- Sites without a session (i.e. allowed without a picker) are never metered — matters for "limits only" sites.

**Half Full bug (requirement 7) — root cause found.** `hfIsPatternActive(pattern)` (l.160) is
evaluated **independently per limit** and returns true if *any* incomplete task matches that
limit's pattern by plain `startsWith` / `endsWith` / `includes` (l.207-213). A task titled
`!! call bank` matches the `!` pattern (`"!! call bank".startsWith("!")` and `.includes("!")`), so
the red `!` full block stays active after the last `!` task is done. Patterns are the stored
`halfFullPattern` copies on each limit (not re-derived from titles); the problem is the missing
"longest matching pattern wins" assignment across *all* patterns. Secondary: the 2-minute task
cache can delay lifting (the "Finished? Check again" button already clears it).

**Emergency Override (requirement 12) — why the user never sees it.**
- Rendered only in `showCooldownUI` (prompt.js l.619). Scheduled-limit, morning and short-form
  screens have no override button; their copy literally says "No session can bypass it".
- Even if a pass were started there, `checkAccessSerialized` checks scheduled limits and morning
  *before* sessions, and `startSessionInternal` refuses everything during morning blocking.
- v1.38 migration (`migrateOverrideSettings`) put every **existing** user on `overrideType:'extend'`
  (Quick Extend), so the emergency-pass button never renders for upgraded users. New installs
  get `overrideEnabled:false`. Extend only shows on *duration* cooldowns.
- Abuse limit in place: `emergencyOverridesPerWeek` × `emergencyOverrideMinutes`, usage in
  `emergencyOverrideUsage = {weekKey, used}`, resets Monday. Keep it.

**Configuration block** (options "Configuration"): `durationCooldown`, `countCooldown`,
`inputDelay`, `maxSessionMinutes`, `maxSessionVideos`, one Save button. Cooldown keys are read in
background.js l.1016/1064/1151/1181/1316/1329/1997.

**Short-form**: `shortFormBlock = {youtubeShorts, instagramReels, facebookReels, tiktok}`, URL-only
blocking via `shortFormKindOf`. Nothing hides Shorts shelves / Reels tabs in pages.

**Popup**: `action.default_popup` and `options_page` are both `options.html`. No fixed width;
container max 600 px; ~9 stacked sections. Chrome and Firefox desktop popups are capped at
**800×600 px** (content scrolls beyond 600 px height). Firefox Android opens the popup as a
full-screen page (viewport ~360–412 px wide). Version string is hard-coded in `options.html`
(`<p class="version">v1.38</p>`) in addition to both manifests.

## 3. Decisions (and why)

D1. **One ordered decision pipeline** (built in `00-foundation`), final order:
```
0  Emergency grant active for this domain          -> ALLOW (bypasses everything below)
1  Short-form block for this URL                    -> SHORT_FORM screen   (+ emergency)
2  Not a target site                                -> not managed
3  Scheduled limits whose scope includes the domain -> SCHEDULED_LIMIT     (+ emergency)
4  Morning block                                    -> MORNING_BLOCK       (+ emergency)
5  Site mode = "limits only" (resolved w/ globals)  -> ALLOW + metered 'free' session
6  Link-bypass arrival (eligible deep link)         -> ALLOW via single_url session
7  Active session (duration/count/single_url)       -> existing logic
8  Cooldown                                         -> cooldown screen     (+ extend/emergency/finish)
9  Session picker
```
Each stage becomes a small named function so parallel pieces edit different functions, not the
same 250-line body.

D2. **Emergency = separate grant, not a session.** `overrideGrants[domain] = {startTime, endTime}`
plus alarm `override_<domain>`. Checked first (stage 0) and by every tab sweep. Does not overwrite
an existing session/cooldown; when it ends, whatever was in force resumes. Emergency time is
**not** billed to scheduled-limit usage (it's an explicit escape; billing it would exhaust caps
right after use). Weekly allowance unchanged. Quick Extend stays cooldown-only (no cap on uses,
so letting it bypass hard blocks would defeat them). Emergency passes and Quick Extend become two
independent switches instead of a radio choice.

D3. **Per-site settings live next to the existing list**, not inside it: keep `targetSites:
string[]` (read by content.js, sweeps, tests) and add `siteSettings[domain] = {alwaysBlocked,
linkBypass}`; missing = defaults. Global rules (`globalRules`) are tri-state `'perSite' | 'on' |
'off'` and win over per-site values. Requirement 8 ("let me use sites outside scheduled limits")
= global rule `alwaysBlocked: 'off'`. One resolver `resolveSiteSettings(domain, data)` used
everywhere.

D4. **"Limits only" sites are still metered.** Entering such a site creates a `free` session
(no end, kept alive by the content heartbeat) so capped time limits and counts still accrue.

D5. **Scheduled limits get `allDay`, `sites` scope and `limitCount`.** Usage spans move from one
global span to one span per limit (`scheduledSpans[id]`), open while a session on a site in that
limit's scope grants access. Count = unique content IDs from the site catalog's `countable`
extractor (YouTube videos only in v2.0; Instagram/Reddit have none). A limit is exhausted when
**either** minutes or count is used up, and then blocks **every** site in its scope (Instagram time
counts toward "10 min", YouTube videos toward "5 videos"; at either, both are blocked). The editor
warns when a count-only limit's scope contains non-countable sites ("Instagram is only limited by
time — add minutes or it stays unlimited").

D6. **Half Full: longest pattern wins across all patterns.** For each incomplete task, the single
best pattern = longest matching pattern text among *all* the user's Half Full patterns (fetched by
the background, cached 30 min) ∪ patterns stored on limits. A limit's condition is active iff some
incomplete task's best pattern is that limit's pattern.

D7. **Link bypass is decided from webNavigation transition data, not referrer.** Eligible only
when: site has it on, URL matches the catalog's *content* pattern (never homepage/feed), Chrome/FF
`onCommitted.transitionType === 'link'`, no `forward_back` / `from_address_bar` qualifier, and the
**source** page (previous committed URL in the same tab, or the opener tab for a new tab) is on a
different, non-target domain. Typed/pasted/bookmarked/reloaded/back-forward and in-site SPA
navigation never qualify (closes the "paste a deep link" loophole). Grants a `single_url`
session for just that item — navigating to the homepage or another item on the site goes back
through normal blocking. Doesn't bypass stages 0–4 (hard blocks).

D8. **Built-in site catalog** in a new shared file `sites.js` (homepage patterns, content patterns,
content-ID extractor, countable flag, short-form kinds + hide selectors). Loaded by background
(Chrome `importScripts`, Firefox `background.scripts`), options and the new content script.

D9. **Settings stay in the popup, tabbed** (section 6). One cooldown (`cooldownMinutes`, migrated
as `max(durationCooldown, countCooldown)`). Configuration fields in a 2×2 grid, auto-save on change.

D10. **Migrations are named and order-independent**: `migrationsDone: string[]`, each migration
idempotent, run from `onInstalled` and lazily on `onStartup`; every reader tolerates unmigrated
data (falls back to legacy keys). This lets pieces merge in any order.

D11. **Firefox `strict_min_version` → 128** (ESR 128+): gives `storage.session` (link-bypass tab
memory survives worker suspension) and CSS `:has()` (short-form hiding). Safe in Dec 2026.

## 4. Pieces (specs)

| # | Spec | Model | Main files |
|---|---|---|---|
| 00 | [00-foundation.md](00-foundation.md) — pipeline split, `sites.js`, migrations runner, resolver stub, manifests | opus | background.js, sites.js (new), manifests, tests/setup.js |
| 01 | [01-settings-ui-shell.md](01-settings-ui-shell.md) — tabbed popup, move sections, popup sizing | sonnet | options.html/js/css, tests/*-options.test.js |
| 02 | [02-halffull-longest-match.md](02-halffull-longest-match.md) — `!`/`!!` bug | opus | background.js (HF region only) |
| 03 | [03-emergency-override-everywhere.md](03-emergency-override-everywhere.md) | opus | background.js (stage 0, sweeps, startSession), prompt.js, content.js overlay, options Bypass tab |
| 04 | [04-configuration-compact.md](04-configuration-compact.md) — single cooldown + dense layout | sonnet (+opus migration step) | background.js cooldown reads, options Configuration tab |
| 05 | [05-time-limits-model.md](05-time-limits-model.md) — all-day, scope, count, per-limit spans | opus | background.js scheduled region, options Limits tab, prompt scheduled screen |
| 06 | [06-site-mode-and-global-rules.md](06-site-mode-and-global-rules.md) — always-blocked slider, globals, metered free sessions | opus | background.js stage 5, options Sites tab |
| 07 | [07-link-bypass.md](07-link-bypass.md) | opus | background.js nav listeners + stage 6, sites.js patterns, options Sites tab |
| 08 | [08-short-form-hiding.md](08-short-form-hiding.md) | sonnet | shortform-hide.js/.css (new), sites.js selectors, manifests, options Shorts tab |

Order and parallelism are in [HANDOFF.md](HANDOFF.md). Hot spots: `background.js`
`checkAccessSerialized` (03/05/06/07), `options.html/js` (everything) — solved by doing 00 + 01
first (they split both into per-stage functions and per-tab files).

## 5. Risks

- **Span-accounting regressions** (05/06): the span design has many historical bug fixes encoded in
  comments (l.227-665). Per-limit spans must keep: liveness tolerance, stale-close re-open rule,
  `createdAt` clipping, overnight date keys. Keep every existing `scheduled-limits*.test.js` and
  `e2e/span-usage.spec.js` green; port, don't delete.
- **Link-bypass detection gaps**: prerender swaps (`onReplaced`) and some Firefox Android flows may
  lack transition data → we default to *block* (safe). Chrome `onUpdated` can race ahead of
  `onCommitted`; 07 defers bypass-candidate URLs to `onCommitted` and must not regress the
  redirect-race backstop.
- **Short-form selectors rot** when YouTube/Instagram ship markup changes. Mitigate with several
  selector strategies per element (href, aria-label, tag), a data-driven list in `sites.js`, and a
  jsdom fixture test; failure mode is just "not hidden" (URL blocking still works).
- **Emergency abuse**: bypassing hard blocks is new power. Kept bounded by the weekly allowance,
  the input delay before the button enables, and per-domain scope.
- **Popup height**: 600 px cap on desktop; tabs keep each page short, the tab bar is sticky.
- **Parallel merge conflicts** in background.js: mitigated by 00's stage functions and the
  "touch only your stage" rule in each spec.

## 6. Settings layout (REVISED after mockup review; mockup artifact is the visual reference)

Five tabs, shown as a 3 + 2 two-row grid so each has a title AND a one-line teaser (descriptive,
inviting names; every tab carries a short helper line under its controls explaining what they do):
**Sites** ("Who gets blocked") · **Configuration** ("Cooldowns & quotes") · **Time Limits**
("Schedules & tasks") · **Shorts** ("Hide Shorts & Reels") · **Bypass** ("Emergency & extend").
There is no More tab and no "Sessions" tab.

Visual rule: the mockup must use the EXISTING app styling (tokens.css / options.css: monospace
font, #262626 background, purple accent, neutral-grey rows, accent-text section headings with an
underline, 40x22 switches). No new theme. No em dashes in any UI text.

1. **Sites** (default tab): add-site row; "Apply to every site" section with two tri-state controls
   (Per site / Force on / Force off), each with a plain-language explanation:
   - *Ask before opening* - On: each visit asks how long you want to stay. Off: site is free and
     only blocked during time limits. (per-site "Always blocked" switch). This is ALSO the answer to
     the user feedback about configuration limits taking over outside scheduled hours: a site set to
     "free" is only affected by time limits. NO separate "free time outside schedules" setting.
   - *Skip prompt for direct links* - specific post/video links skip the prompt; homepages still ask.
     Catalog-supported sites only.
   Site rows show ONLY: the switch (sub-label "Asks before opening" / "Free, blocked only by time
   limits"), "Bypass when opened from a link" (catalog sites only), Remove. No "Limited by" chips.
2. **Configuration**: Cooldown, Input delay, Max length, Max count (UI text; storage keys unchanged)
   in the existing config-item row style, plus the existing **Reminders** section reused as is
   (switch, textarea prefilled with the 4 DEFAULT_REMINDERS from reminders.js, the tag chips
   {site} {visits} {time} {day} with descriptions, Save Reminders, unsaved indicator).
3. **Time Limits**: **Half Full Integration section at the top** (logo icons/half-full-logo.png,
   summary + info modal, email/password sign in, signed-in state "Signed in as ..." + Sign Out,
   halffull.pro link; same markup as today), then Scheduled Limits, then Morning Blocking. Add-limit
   sheet wording: **Time** (min) and **Count** (no "videos"). Morning blocking: when ON its settings
   (Delay, Ends by) are always visible inline; when OFF it collapses to a one-line section.
4. **Shorts**: per-platform Block switch + indented "Also hide links and shelves".
5. **Bypass**: Emergency passes and Quick extend only. There is NO "unlimited sessions" concept
   anywhere in the product (it does not exist in code today either, only in old comments); only
   count or duration sessions exist, and extra time comes only from emergency passes or Quick extend.
   No preview card.

Spec adjustments that follow: 01 tab list/mapping (no More: reminders -> Configuration, Half Full ->
Half Full -> top of Time Limits; file `options/sessions.js` becomes `options/config.js`;
`options/more.js` is dropped); 04 targets the Configuration tab and renames "videos" to "count" in
UI text only (storage keys unchanged); 05/06 labels use "Count"/"Ask before opening" wording.

## 7. Open questions (recommended answer first)

1. **Emergency passes on by default?** Recommend: **yes** — on upgrade to 2.0 turn emergency passes
   on (2 × 5 min/week) for everyone, independent of Quick Extend (existing Extend settings kept).
   Alternative: leave off, but every block screen shows "Enable emergency passes in Settings".
2. **What does link bypass skip?** Recommend: **the session prompt and cooldowns only**; time
   limits, morning blocking and short-form blocks still apply (emergency is the bypass-everything
   tool). Alternative: skip capped (non-full) time limits too.
3. **All-day day boundary?** Recommend: **4:00 AM → 4:00 AM** (matches morning blocking's "before
   4 AM is still last night" and the user's own 4am–3am workaround; usage resets at 4 AM).
   Alternative: midnight. Half Full tasks are still read by calendar date either way.

## 8. Optional improvements (not scheduled)

- "Pause all blocking for N minutes" counted against the same emergency allowance (one-tap from popup).
- Popup "Now" strip on the Sites tab: current blocks/limits in effect and minutes left today.
- Export/import settings JSON (back up before the 2.0 migration).
- Per-limit "grace": warn 2 minutes before a cap is hit (content overlay turns amber).
- Weekly usage summary per site (data already exists in spans/sessions).
- Make the "Finish Video/Post" grant use the site catalog so it works for X, Facebook, etc.
- Allow emergency reason text (one line, stored locally) for self-reflection.
