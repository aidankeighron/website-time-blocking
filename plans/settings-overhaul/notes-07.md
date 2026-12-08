# Notes: 07-link-bypass (implementation)

README Q2 uses the recommended answer: link bypass skips only the session picker and the
cooldown. Emergency grants, short-form blocks, scheduled limits and morning blocking still apply
(they run first).

## Options (already done by spec 06, not changed)
The Sites tab row extra "Bypass when opened from a link" (catalog sites only) writes
`siteSettings[domain].linkBypass`. The "Skip prompt for direct links" tri-state writes
`globalRules.linkBypass`. `tests/sites-options.test.js` still passes. The background reads both
through `resolveSiteSettings`, so `ctx.site.linkBypass` is already resolved (global rule + catalog
support).

## What landed (background.js)
- **Source tracking** (new block below `guardNavigation`, with the loophole review as a code comment):
  - `tabSourceMemory: Map<tabId, [{url}]>`. Holds up to 4 recent top-frame commits per tab
    (newest last). Extension pages are recorded too, so the block screen is never treated as an
    external source.
  - Mirrored to `chrome.storage.session` under `wtbTabNav` (LRU cap of 200 tabs) and loaded once
    at worker start. The first commit after a restart waits for that load. If `storage.session` is
    missing (as in jest), nothing is read or written.
  - New wrapper `handleCommittedEvent` (the onCommitted listener): `buildCommitNav` takes the
    memory as it was before this commit, then `recordTabCommit` saves the new commit, then it calls
    `handleWebNavigationEvent(details, nav)`. A commit with the `client_redirect` qualifier
    replaces the hop entry instead of adding a new one.
  - `onHistoryStateUpdated` now passes `nav = {kind:'history'}`. Chrome reports a transitionType
    there too, so it has to be ignored explicitly.
  - Memory is cleared in **separate** `tabs.onRemoved` / `tabs.onReplaced` listeners. The existing
    listeners are on the do-not-touch list.
- `nav` = `{kind:'commit', transitionType, transitionQualifiers, clientRedirect, sourceUrl,
  sourceChain}` flows through `handleWebNavigationEvent` → `guardNavigation(…, nav)` →
  `checkAccess(…, nav)` → `ctx.nav`.
- `isExternalLinkSource(ctx)` walks the chain from newest to oldest, then the opener tab
  (`tabs.get(tabId).openerTabId` → `tabs.get(opener).url`; looked up only when everything else
  already passed).
  - It rejects any page that is not http(s), a prompt/test-bridge page, the same site as the
    target, or on any target site. "Same site" also covers subdomains (music.youtube.com) and
    catalog aliases (old.reddit.com, twitter.com).
  - Some pages are skipped as hops: link shorteners (`t.co`, `l.facebook.com`, `lm.facebook.com`,
    `l.instagram.com`, `out.reddit.com`, `youtube.com/redirect`), `about:blank`, and on a
    client-redirect commit the page that did the redirect. A hop is checked for "target / same
    site" *before* it is skipped, so facebook (target) → l.facebook.com → YouTube is blocked.
- `stageLinkBypass` checks resolved `linkBypass`, `nav.kind==='commit'`, `transitionType==='link'`,
  no `forward_back` / `from_address_bar` qualifier, `WTBSites.classify(url)==='content'`, and an
  external source. If all pass it writes `{type:'single_url', origin:'linkBypass', targetUrl,
  startTime, lastActive}`, syncs spans, and returns ALLOW. The cooldown record is not touched.
  **Choices:**
  - An existing duration/count session decides for itself, and so does a single_url session for
    the same item.
  - A single_url session for a different item (or a stale free session) is replaced.
- **Race deferral** (the documented exception to HANDOFF §3):
  - In the onUpdated listener, after the domain is resolved and before the debounce lock,
    `isLinkBypassCandidate(url, domain)` returns early. It checks target site, resolved
    linkBypass and content URL against an in-memory snapshot of
    `targetSites/siteSettings/globalRules`. The snapshot is loaded at module start and updated
    from `storage.onChanged`. The lock is not taken, so the onCommitted event for the same nav
    key is not swallowed.
  - `backstopPendingTab(tabId, url, nav = null)` also skips candidates, but only when called from
    onUpdated (`nav` null). Calls from webNavigation pass `nav`, so they always decide.
- `checkSingleUrlMatch` is now: exact URL, or same catalog site + equal `WTBSites.contentId`.
- Test hooks: `checkSingleUrlMatch, isLinkBypassCandidate, isLinkShortener, isSameSiteDomain,
  tabSourceMemory`.

## prompt.js (one small change outside the spec)
`followActiveSessionIfGranting` no longer follows a `single_url` session whose origin is
`linkBypass`. Without this, every other block-screen tab for that domain would navigate to its own
URL as soon as the grant was written. stageActiveSession would see that URL as a different item,
end the grant and show "Finished". Finish-video sessions are followed as before.

## Tests (npm test: 34 suites, 587 passed; was 519)
- `tests/helpers.js`: `fireCommitted` now passes `transitionType` / `transitionQualifiers` when
  they are given (old calls are unchanged). New helper `fireHistoryStateUpdated`.
- `tests/link-bypass.test.js` (66 tests): covers every Acceptance bullet, plus excluded
  transition types, missing transition data, global rule on/off, music.youtube.com and
  extension-page sources, google.com/url and l.facebook.com hops, opener→target, a client
  redirect from a target page, reload during and after the grant, duration/count sessions
  untouched, morning and short-form blocks, cooldown kept then cooldown screen on leaving,
  pending-tab backstop deferral, snapshot refresh, storage.session mirror and cap plus a
  worker-restart survival test, and a checkSingleUrlMatch table (YouTube/Reddit/Instagram/X).
- Sabotage check: disabling the stage fails 15 tests. Disabling the onUpdated deferral fails the
  2 race tests.
- `tests/link-bypass-prompt.test.js` (2, jsdom): covers the prompt.js change.
- The domain-debounce, tab-replaced and prompt-backstop tests pass without edits.
- E2E `tests/e2e/link-bypass.spec.js`: a local `link-source.invalid` page with a link to a video
  → click → no prompt; `page.goto` of the same URL → prompt; a link to the homepage → prompt.
  The Firefox click case is `test.fixme` (Juggler transition data is unverified). **Not run**:
  no Playwright browsers in this sandbox.

## Known gaps / for a human
- During a count session's cooldown (cap reached), a linked new video is still refused by the
  count session ("count/duration handles itself" from the spec). Only a plain cooldown record is
  bypassed. An expired duration session also still shows "Time Up" first.
- `youtu.be/<id>` only matches as the same item when the id is 11 characters long (sites.js
  content pattern). Real ids always are.
- The overlay for a bypass grant still says "Finish this post/video" (content.js unchanged).
- Accepted residual risk: a self-made link or redirect page on a non-target domain gets a bypass.
- Manual check:
  1. Turn on "Bypass when opened from a link" for reddit.
  2. Click a Google result to a Reddit thread: it should open.
  3. Paste the same URL: it should be blocked.
  4. Click to the subreddit from the thread: it should be blocked ("Finished").
  5. Repeat in Firefox desktop, and if possible on Firefox Android.
- Wave G: add a link-bypass TIP to prompt.js.
