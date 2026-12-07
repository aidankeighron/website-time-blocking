# 01 — Tabbed settings shell (popup + options page)  [sonnet]

Restructure only: move every existing section into tabs, **no storage/behaviour change** (except
popup sizing). Runs in parallel with 00 (different files). Every later piece adds its UI into the
tab files created here, which is what prevents options.js merge conflicts.

## Files
- `options.html` — tab bar + 5 tab panels; existing sections moved verbatim (keep all element ids).
- `options.css` — tab bar, panel, compact cards, popup sizing.
- `options.js` → split into per-tab scripts (plain `<script>` tags, no modules, load order below):
  - `options/common.js` — `showStatus`, `readIntSetting`, `getDomain`, `clampSessionCap`, `formatTime`, `localDateKey`, tab switching.
  - `options/sites.js` — target sites list (`addSite`, `createSiteElement`, save of `targetSites`).
  - `options/config.js` — Configuration section (cooldowns, input delay, max length/videos).
  - `options/limits.js` — scheduled limits list + modal + morning blocking + time picker logic.
  - `options/shorts.js` — short-form switches.
  - `options/bypass.js` — emergency override section.
  - `options/halffull.js` + reminders live in config.js.
  - `options.js` — becomes a tiny bootstrap (`DOMContentLoaded` → call each tab's `restore*`).
  (Directory name `options/` is fine: build.ps1 zips subfolders; confirm by running it or reading it.)
- `tests/*-options.test.js` — update the loader helper to read all scripts in the same order (put the
  list in one exported array, e.g. `tests/options-scripts.js`), keep all assertions.
- Don't touch background.js, prompt.*, content.js, manifests.

## Layout
- Sticky header: small title "Website Time Blocking" + version; tab grid of 5 buttons (3+2 rows, title + teaser line each; see README §6)
  `role="tablist"`, each `role="tab"`, `aria-controls`, icon (inline SVG or emoji-free glyph) over
  a short label: **Sites, Configuration, Time Limits, Shorts, Bypass**.
- Panels `role="tabpanel"`, only the active one visible (`hidden` attribute).
- Mapping of current sections → tabs: Target Websites → Sites; Configuration (+ Reminders, + 'Free time outside schedules') → Configuration; Scheduled
  Limits + Morning Blocking → Limits; Block Short-Form → Shorts; Emergency Override + Unlimited sessions/day → Bypass;
  Half Full Integration (+ info modal) → top of Sites (prominent). No More tab. Scheduled limit modal stays a modal
  (on ≤480 px it becomes a full-height bottom sheet via CSS).
- Remember the last tab in `localStorage` (`wtb.lastTab`); default Sites. Support `#limits` style
  hash to deep-link a tab (block screens will link to `options.html#bypass`).
- Keyboard: Left/Right arrows move between tabs (WAI-ARIA tabs pattern).

## Popup sizing
- Chrome & Firefox desktop popups max out at 800×600 and size to content. Set
  `html, body { width: 400px; }` **only in popup context**; detect via `?popup=1` (00 changes
  `action.default_popup` to `options.html?popup=1` in both manifests). Add class `is-popup` on
  `<html>` when present.
- Options page / Firefox Android (full page): `max-width: 520px; margin: 0 auto; width: 100%`.
- Firefox Android: the popup opens as a full tab — no `?popup` width lock there is needed, but if
  the param is present, use `@media (max-width: 480px)` to switch to `width: 100%` (the device is
  narrower than 400 px). Test at 360 px.
  (The manifest edit itself is done in **00**, so 01 never touches manifests and the two can run
  in parallel. If 01 finishes first, detect popup context with a fallback: `window.outerWidth <= 800
  && chrome.extension?.getViews?.({type:'popup'})?.includes(window)`.)
- Max content height in popup ≈ 600 − header (~96 px). Panels scroll inside `<main>`
  (`overflow-y: auto`), header stays fixed.
- Touch targets ≥ 44 px on tabs and switches.

## Acceptance
- All existing options jest tests pass (only loader changes).
- New `tests/options-tabs.test.js` (jsdom): clicking each tab shows exactly one panel; hash
  `#bypass` opens Bypass; last tab restored from localStorage; every pre-existing element id still
  exists exactly once.
- Manual: Chrome popup (no horizontal scroll at 400 px, tab bar visible while scrolling Limits),
  Firefox desktop popup, Chrome DevTools device mode 360×740 for the options page.
- No behaviour change: add a site, save config, add a scheduled limit, toggle short-form → same
  storage writes as before (the tests assert this).
