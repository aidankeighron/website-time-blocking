# 07 — Bypass blocking when arriving via an external link  [opus]

Depends on: 00 (catalog, `nav` ctx), 06 (resolver incl. `linkBypass`, Sites tab row extras).
Requirement 5. Off by default per site.

## What counts as "arrived via a link" (design decision, README D7)
Bypass is granted only if ALL hold:
1. `resolveSiteSettings(domain).linkBypass` (site in catalog with content patterns, per-site or global on).
2. `WTBSites.classify(url) === 'content'` (never `home`/`other` — the homepage/feed is what we block).
3. Top-frame `webNavigation.onCommitted` with `transitionType === 'link'` (Chrome & Firefox both
   report it) and qualifiers contain neither `forward_back` nor `from_address_bar`.
   Excluded types: `typed` (incl. pasted URL), `auto_bookmark`, `reload`, `generated`, `keyword`,
   `start_page`, `form_submit`, `auto_toplevel`.
4. **Source** is external: the source URL's `getDomain` ≠ target domain, is http(s), is not an
   extension page, and is **not** itself in `targetSites` (no hopping YouTube → Reddit thread).
   Source = previous committed top-level URL in the same tab (tab memory), or for a tab with no
   history, the opener tab's current URL (`tabs.get(tabId).openerTabId` → `tabs.get(opener).url`).
   Redirect hops (`server_redirect`/`client_redirect` qualifiers, e.g. google.com/url, t.co, l.facebook.com)
   keep the original source: tab memory only updates on commits that are *not* redirect hops of
   the same navigation, and link shorteners (`t.co`, `l.facebook.com`, `lm.facebook.com`, `out.reddit.com`, `youtube.com/redirect`)
   are treated as transparent: if the last source was one of them, use the one before it.
5. Not inside an in-site SPA navigation: `onHistoryStateUpdated` never grants bypass (it's in-site by definition).
6. Hard blocks still win: stages 0–4 run first (README open question 2; recommended: bypass skips
   picker and cooldown only).

Unknown / missing transition info (prerender `onReplaced` path, any Firefox Android flow lacking
it, service-worker restart with no tab memory and no opener) → **no bypass** (normal blocking).

Loophole review (write into the code comment): paste deep link → `typed` → blocked. Bookmark →
blocked. Reload of a bypassed page → `reload` → blocked once the single_url session ended (while it
lasts, `stageActiveSession` allows the same URL anyway). Open thread from the site's own homepage →
same domain source → blocked. From another target site → blocked. From a search engine / chat app /
email / news site → bypass (intended). Self-made redirect page on a non-target domain → bypass
(accepted residual risk; note it).

## Tab memory
`tabSourceMemory`: `Map<tabId, {url, domain}>` mirrored to `chrome.storage.session` (key
`wtbTabNav`, capped at 200 tabs, cleaned in `onRemoved`/`onReplaced`) so a suspended service worker
keeps it (Firefox ≥115 / Chrome ≥102; min versions raised in 00). Update on every top-frame
`onCommitted` **after** the bypass decision for that commit (so the decision sees the *previous* URL).

## Race with onUpdated
`tabs.onUpdated(status:'loading')` often fires before `onCommitted` and would redirect to the
picker first. In the onUpdated listener (l.852) and `backstopPendingTab`: if the URL is a bypass
*candidate* (conditions 1+2 only, cheap, from a cached settings snapshot), skip and let
`handleWebNavigationEvent` (onCommitted) make the decision with transition data. Make
`handleWebNavigationEvent` pass `{transitionType, transitionQualifiers, sourceUrl}` as `nav` into
`guardNavigation` → `checkAccessSerialized(…, nav)`. `onHistoryStateUpdated` passes `nav = {}`.
Keep the 1 s same-navKey debounce semantics; the e2e "redirect race" tests must stay green.
Settings snapshot: keep an in-memory copy of `siteSettings`/`globalRules`/`targetSites` refreshed via
`storage.onChanged` (re-read lazily after worker restart).

## Grant
`stageLinkBypass(ctx)`: when eligible and no active session for the domain (an active duration/count
session handles itself) → create `activeSessions[domain] = { type:'single_url', origin:'linkBypass',
targetUrl:url, startTime, lastActive }` and allow. Cooldown: bypass applies even during cooldown
(per open question 2 recommendation); the cooldown record is left untouched, so leaving the item
returns to the cooldown screen. Span billing: single_url sessions are already billed — intended.
Switch `checkSingleUrlMatch` to `WTBSites.contentId(url)` equality (same domain + same content id),
keeping the existing YouTube/Reddit/Instagram behaviour as test cases.
Add `msg=Finished`-style message `Opened from a link` is NOT needed; the picker appears normally on leaving.

## Options
Sites tab row extras (container from 06): "Open links directly" switch, label hint "Links from other
sites to a post/video skip the block. The homepage stays blocked." Hidden/disabled with "Not available
for this site" if `!WTBSites.supportsLinkBypass(domain)`. Global tri-state already in 06's card.

## Acceptance
Jest (`tests/link-bypass.test.js`, fire `onCommitted` with transition fields; extend
`tests/helpers.js fireCommitted` to pass them):
- Google → `youtube.com/watch?v=X` (`link`) with bypass on → allowed, single_url session.
- Same with bypass off → picker. Same URL `typed` → picker. `link` + `forward_back` → picker.
- Google → `youtube.com/` (home) → picker. Reddit home → thread (same-domain source) → picker.
- youtube.com → reddit thread, both targets → picker.
- New tab with opener on news site → allowed; no opener, no memory → picker.
- `t.co` hop: source news site → t.co → x.com/status/1 → allowed.
- From bypassed video, SPA nav to another video → picker.
- Full-block scheduled limit active → SCHEDULED_LIMIT despite eligible link. Cooldown → allowed (rec. Q2).
- onUpdated(loading) for candidate arrives before onCommitted → no redirect from onUpdated;
  onCommitted decides. Non-candidate URLs unchanged (existing tests green).
- `tests/domain-debounce.test.js`, `tab-replaced.test.js`, `prompt-backstop.test.js` unchanged & green.
E2E (Chrome + Firefox): local fixture page with `<a href="https://www.youtube.com/watch?v=…">` →
click → no prompt; `page.goto` same URL → prompt. If Playwright's Firefox (Juggler) does not supply
transition types, mark the Firefox case `test.fixme` with a note and verify manually.
