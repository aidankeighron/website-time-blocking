# HANDOFF — Settings & Blocking Overhaul (v1.38 → v2.0)

Read `README.md` (sections 2–3) first, then only the spec for the item you are doing. Each item is
self-contained. `[opus]` items: hand to an Opus subagent (goal = the spec, done = its Acceptance
section); `[sonnet]` items: do directly. Run at most 2 items in parallel, and only items in the
same wave. Tick boxes as items are merged.

## 0. Setup (once per session)
```bash
cd /home/user/website-time-blocking
git checkout -b overhaul/v2 2>/dev/null || git checkout overhaul/v2   # integration branch
npm ci                                   # node_modules is not checked in
npm test                                 # baseline: all jest tests green before you start
npx playwright install chromium firefox  # optional; e2e may not run in a sandbox -> do manual checks instead
```
Per item: branch `overhaul/<spec-number>` off `overhaul/v2`, implement, `npm test` green, merge
back into `overhaul/v2` (resolve conflicts by keeping both sides — specs are designed to touch
different functions). Commit per item with message `v2.0 <NN>: <title>`.

## 1. Checklist (ordered by wave)

**Wave A — structure (parallel OK: disjoint files)**
- [ ] [00-foundation.md](00-foundation.md) [opus] — pipeline stages, `sites.js`, migration runner,
      resolver stub, manifest wiring (+ `default_popup: options.html?popup=1`, Firefox min 128).
      Verify: `npm test` unchanged-green + `tests/foundation.test.js`; load unpacked in Chrome and
      Firefox, no background errors, YouTube still prompts.
- [ ] [01-settings-ui-shell.md](01-settings-ui-shell.md) [sonnet] — tabs, split `options.js` into
      `options/*.js`. Verify: options jest tests green, `tests/options-tabs.test.js`, popup at
      400 px and page at 360 px have no horizontal scroll.

**Wave B (after A merged; parallel OK)**
- [ ] [02-halffull-longest-match.md](02-halffull-longest-match.md) [opus] — the `!`/`!!` bug.
      Verify: `tests/halffull-patterns.test.js` incl. the exact `!`/`!!` scenario.
- [ ] [04-configuration-compact.md](04-configuration-compact.md) [sonnet; step B migration → opus]
      Verify: legacy-key tests still green, migration table test, Configuration tab ≤ 140 px tall.

**Wave C (after B merged; parallel OK)**
- [ ] [03-emergency-override-everywhere.md](03-emergency-override-everywhere.md) [opus]
      Verify: `tests/emergency-everywhere.test.js` (one test per path a–i, sweeps, expiry, no billing),
      manual: scheduled full block → Emergency button → site opens → after N min blocked again.
- [ ] [08-short-form-hiding.md](08-short-form-hiding.md) [sonnet]
      Verify: `tests/shortform-hide.test.js`; manual on YouTube (desktop + m.youtube.com), Instagram, Facebook.

**Wave D (alone — largest background change)**
- [ ] [05-time-limits-model.md](05-time-limits-model.md) [opus] — all-day, scope, count, per-limit spans.
      Verify: every pre-existing scheduled-limit/span test green + new all-day/scope/count/migration tests.

**Wave E**
- [ ] [06-site-mode-and-global-rules.md](06-site-mode-and-global-rules.md) [opus] — Always-blocked
      slider, global rules, metered `free` sessions. Verify: resolver truth table + limits-only flows.

**Wave F**
- [ ] [07-link-bypass.md](07-link-bypass.md) [opus] — Verify: `tests/link-bypass.test.js`, debounce/
      replaced/backstop tests unchanged-green, manual: click a Google result to a Reddit thread → opens;
      paste the same URL → blocked.

**Wave G — release [sonnet]**
- [ ] `prompt.js` TIPS: update texts that mention old names (Emergency in Settings → Bypass tab,
      short-form "at the bottom of Settings" → Shorts tab, add tips for All day / Link bypass).
- [ ] Root `README.md` Features list: all-day limits, per-limit sites, count limits, Always blocked
      slider, link bypass, emergency on every block, short-form hiding, tabbed settings.
- [ ] Version bump to **2.0** (per CLAUDE.md: major = fundamental behaviour change) in **three** places:
      `manifest.json` `"version"`, `manifest-firefox.json` `"version"`, and `options.html`
      `<p class="version">` (hard-coded; 01 may have moved it into the header — grep for `v1.38`).
- [ ] Full run: `npm test` and (if browsers available) `npm run test:e2e`.
- [ ] Build: `pwsh ./build.ps1` from the project root (PowerShell; install `pwsh` on Linux if needed).
      Outputs: `../wtb-chrome-v2.0.zip` (folder `website-time-blocking/` with Chrome manifest) and
      `./wtb-firefox-v2.0.zip` (flat; `manifest-firefox.json` renamed to `manifest.json`). Check both
      zips contain `sites.js`, `shortform-hide.js`, `options/` and exclude `node_modules/`, `.git/`,
      `playwright-report/`, `test-results/`, `tests/` (and `plans/` — if build.ps1 doesn't exclude
      `plans/`, add it to its exclusion list; that is the only build.ps1 edit allowed).
- [ ] Manual smoke on Firefox Android (or Firefox desktop responsive mode 360 px): popup tabs usable,
      add a site in one tap from the Sites tab.

## 2. Parallel-work rules (avoid merge conflicts)
- background.js: edit only the functions your spec names. Stage functions from 00 carry an
  "Owned by spec NN" comment. Migrations: append to `MIGRATIONS` with your fixed id
  (`2.0-single-cooldown` 04, `2.0-override-split` 03, `2.0-per-limit-spans` 05); never reorder.
- options: edit only your tab's `options/<tab>.js` and your panel in `options.html`. Shared helpers
  go in `options/common.js` — add, don't change signatures.
- prompt.js: 03 owns the block screens' emergency section; 05 only edits the reason/detail lines of
  `showScheduledLimitBlockUI` and `showActiveLimit`.
- sites.js: 00 owns the catalog shape; 07 may refine content patterns; 08 adds `SHORT_FORM_HIDE` only.
- Tests: add new test files rather than editing shared ones, except where a spec says to update.

## 3. Do NOT touch
- The Firefox test bridge host check at the bottom of `content.js` (security: must stay limited to
  the `.invalid` test hosts).
- `HF_API_KEY` / `HF_PROJECT_ID` constants and the token-refresh dedupe (`hfTokenRefreshInFlight`).
- `getDomain` normalization (www./m./mobile. strip, youtu.be alias) in any file.
- Redirect-race machinery: `pendingPromptTabs`, `backstopPendingTab`, `processingTabs`/
  `lastCheckedNavKey` debounce, `onReplaced` retry — except 07's documented candidate deferral.
- Don't delete legacy storage keys (`durationCooldown`, `countCooldown`, `overrideEnabled`,
  `overrideType`, `scheduledSpanStart`, `scheduledSpanLastLiveness`) — readers fall back to them.
- `.github/workflows/release.yml`, `package.json` scripts, `playwright.config.js`.
- Don't weaken existing tests to make them pass; port call signatures only.

## 4. Resume notes
If a session ends mid-item: the item's branch has the partial work; re-run its spec's Acceptance
tests to see what's left. Open questions for the user are in README §7 — if unanswered, use the
recommended answers (they're baked into the specs).
