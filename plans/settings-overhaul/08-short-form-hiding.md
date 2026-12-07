# 08 — Hide short-form UI inside pages  [sonnet]

Depends on: 00 (sites.js exists), 01 (Shorts tab). Independent of all background work.
Requirement 11. URL blocking (v1.38) stays as is; this adds cosmetic hiding so links/shelves
aren't tempting.

## Files
- `shortform-hide.js` (new content script), optional `shortform-hide.css` is NOT used — styles are
  injected by the script so they can be toggled live.
- `sites.js` — add `hide` selector lists per kind (data only; section `SHORT_FORM_HIDE`).
- `manifest.json`, `manifest-firefox.json` — new `content_scripts` entry:
  `matches: ["*://*.youtube.com/*", "*://*.instagram.com/*", "*://*.facebook.com/*"]`,
  `js: ["sites.js", "shortform-hide.js"]`, `run_at: "document_start"`. Do not change the existing entry.
- `options/shorts.js` + Shorts panel in `options.html`.
- `tests/shortform-hide.test.js` (jsdom).
- Don't touch background.js / content.js / prompt.js.

## Storage
`shortFormHide = { youtubeShorts: true, instagramReels: true, facebookReels: true }` — missing key =
`true`. Hiding is active for a kind iff `shortFormBlock[kind] && shortFormHide[kind] !== false`.

## Mechanism
1. At `document_start`, read `shortFormBlock`/`shortFormHide`; if any kind for this host is active,
   inject `<style id="wtb-sf-hide">` into `document.documentElement` with `selector{display:none!important}`
   for every CSS-expressible selector (`:has()` is OK: Firefox min 128, Chrome ≥105).
2. For entries that need text/attribute checks (e.g. a chip whose label is "Shorts"), a
   `MutationObserver` on `document.documentElement` (subtree, childList) batched with
   `requestAnimationFrame`, marking matches with `data-wtb-sf-hidden` (styled hidden). Disconnect
   when no kind is active.
3. `storage.onChanged` → rebuild/remove the style and observer live (toggle in popup reflects immediately).
4. SPA navigation needs nothing special: CSS applies to new nodes, the observer covers the rest.
5. Never hide the main content of an allowed page; only navigation entries, shelves, chips, cards.

## Initial selector lists (put in sites.js; several strategies each so one markup change doesn't break all)
- **YouTube desktop**: `ytd-guide-entry-renderer:has(a[title="Shorts"])`,
  `ytd-mini-guide-entry-renderer[aria-label="Shorts"]`, `ytd-reel-shelf-renderer`,
  `ytd-rich-shelf-renderer[is-shorts]`, `ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])`,
  `ytd-video-renderer:has(a[href^="/shorts/"])`, `ytd-grid-video-renderer:has(a[href^="/shorts/"])`,
  `ytd-rich-item-renderer:has(a[href^="/shorts/"])`, `grid-shelf-view-model:has(a[href^="/shorts/"])`,
  `ytm-shorts-lockup-view-model`, `yt-tab-shape[tab-title="Shorts"]`, chips: observer rule
  "`yt-chip-cloud-chip-renderer` whose text is `Shorts`".
- **YouTube mobile (m.youtube.com, Firefox Android)**: `ytm-reel-shelf-renderer`,
  `ytm-pivot-bar-item-renderer:has(.pivot-shorts)`, `ytm-shorts-lockup-view-model`,
  `ytm-video-with-context-renderer:has(a[href^="/shorts/"])`, `ytm-rich-section-renderer:has(ytm-reel-shelf-renderer)`.
- **Instagram**: `a[href="/reels/"]`, `a[href^="/reels/"]`, `a:has(svg[aria-label="Reels"])`,
  profile tab `a[href$="/reels/"]`, explore grid items linking `/reel/` (`a[href^="/reel/"]` inside explore only —
  observer rule scoped to `location.pathname.startsWith('/explore')`).
- **Facebook**: `a[href*="/reel/"]`, `a[aria-label="Reels"]`, `[aria-label="Reels"][role="region"]`,
  left-nav `a[href*="/reels/"]`.
- TikTok: whole site is blocked by URL; nothing to hide (no toggle shown).
Verify each selector live in a browser before shipping; drop ones that don't match anything, and
record the date checked in a comment in sites.js.

## Options (Shorts tab)
Per platform: **Block** switch (existing `.sf-toggle`), and when on, an indented **Also hide links &
shelves** switch (`.sf-hide-toggle`, `data-kind`), not shown for TikTok. Hint: "Hiding is cosmetic;
opening a Short/Reel is still blocked."

## Acceptance
- jsdom: load a fixture snippet per platform (store small HTML fixtures under `tests/fixtures/shortform/`),
  run the script with mocked storage → targeted nodes `display:none` (check via the injected style
  matching `element.matches(selector)` — jsdom doesn't compute `:has` styles reliably, so assert
  `matches` per selector list + `data-wtb-sf-hidden` for observer rules), main video untouched.
- Toggle off via `storage.onChanged` → style removed, attributes cleared.
- Block off → nothing hidden even if hide on.
- Manual: YouTube home/search/channel (desktop + m.youtube.com in DevTools mobile), Instagram home
  & profile, Facebook home. No layout jump > 1 frame on load (document_start style).
