# 00 — Foundation: pipeline split, site catalog, migrations, resolver  [opus]

Must land before 02–08 touch background.js. Pure refactor + scaffolding: **no behaviour change**
(all existing tests stay green unchanged, except `tests/setup.js` additions).

## Files
- `background.js` — split `checkAccessSerialized`, add migration runner, add resolver stub, load sites.js.
- `sites.js` (new) — site catalog, shared by background / options / content scripts.
- `manifest.json`, `manifest-firefox.json` — load sites.js; Firefox `strict_min_version` → `128.0`.
- `tests/setup.js` — make `WTBSites` available before background.js is required.
- `tests/foundation.test.js` (new).
- Do NOT touch options.*, prompt.*, content.js.

## Steps

### A. Split the decision pipeline [opus]
Refactor `checkAccessSerialized(tabId, url, domain)` (l.1010-1256) into stage functions that each
return `undefined` (continue) or a decision `{ block: true }` / `{ allow: true }` after doing their
own redirect/side effects. Keep everything inside the single serialized queue op.

```js
async function checkAccessSerialized(tabId, url, domain, nav = {}) {
  await syncSpanStateSerialized(Date.now());
  const ctx = await loadAccessContext(tabId, url, domain, nav); // one storage read, now, settings
  for (const stage of ACCESS_STAGES) {
    const r = await stage(ctx);
    if (r) return r.block === true;
  }
  return true; // unreachable: stagePicker always returns
}
const ACCESS_STAGES = [
  stageEmergencyGrant,   // 03 fills in; stub returns undefined
  stageScheduledLimits,  // current step 0 (+ morning activity recording before it)
  stageMorningBlock,     // current step 0b
  stageSiteMode,         // 06 fills in; stub returns undefined
  stageLinkBypass,       // 07 fills in; stub returns undefined
  stageActiveSession,    // current step 1 (duration/count/single_url) unchanged
  stageCooldown,         // current step 2
  stagePicker,           // current step 3
];
```
`nav` = `{ transitionType, transitionQualifiers, sourceUrl }` — optional, filled by 07; default `{}`.
Short-form stays in `guardNavigation` (it runs for non-target sites too), but move it into
`guardShortForm(tabId, url, domain)` so 03 can add the emergency check there.
Keep `checkAccess`/`checkAccessSerialized` signatures backward compatible (the 4th arg is optional) —
`syncOtherPromptTabs` and `startSessionInternal` call it directly.

Each stage function gets a header comment "Owned by spec NN" so parallel sessions edit only theirs.

### B. Site catalog `sites.js` [sonnet-level content, opus reviews shape]
UMD-style like `reminders.js` (`module.exports` when `module` exists, else `self.WTBSites = api`
— use `globalThis`, works in SW, background page, content script, jsdom).

```js
// Shape (data, plus tiny helpers). Paths are tested against URL.pathname (+search where noted).
const SITES = {
  'youtube.com': {
    name: 'YouTube', aliases: ['youtu.be'],
    home:    [/^\/$/, /^\/feed\//, /^\/results/, /^\/@[^/]+\/?$/],   // doomscroll surfaces
    content: [/^\/watch$/, /^\/live\/[\w-]+/, /^\/shorts\/[\w-]+/, /^\/[\w-]{11}$/ /* youtu.be */],
    contentId: url => /* existing getYouTubeVideoId logic */,
    countable: 'video',
    shortForm: ['youtubeShorts'],
  },
  'reddit.com':      { name:'Reddit', home:[/^\/$/, /^\/r\/[^/]+\/?$/, /^\/(best|hot|new|top|rising|popular|all)\/?$/],
                       content:[/^\/r\/[^/]+\/comments\/\w+/, /^\/comments\/\w+/, /^\/r\/[^/]+\/s\/\w+/],
                       contentId: post id from /comments/<id> },
  'instagram.com':   { name:'Instagram', home:[/^\/$/, /^\/explore\//, /^\/reels\/?$/],
                       content:[/^\/(p|reel|tv)\/[\w-]+/], contentId: /(p|reel|tv)\/<id>/, shortForm:['instagramReels'] },
  'x.com':           { name:'X', aliases:['twitter.com'], home:[/^\/$/, /^\/home/, /^\/explore/],
                       content:[/^\/[^/]+\/status\/\d+/], contentId: status id },
  'tiktok.com':      { name:'TikTok', home:[/^\/$/, /^\/foryou/, /^\/following/],
                       content:[/^\/@[^/]+\/video\/\d+/], contentId: video id, shortForm:['tiktok'] },
  'facebook.com':    { name:'Facebook', home:[/^\/$/, /^\/watch\/?$/],
                       content:[/^\/[^/]+\/posts\//, /^\/permalink\.php/, /^\/story\.php/, /^\/groups\/[^/]+\/posts\//,
                                /^\/watch\/?\?v=/ /* match on pathname+search */, /^\/share\//],
                       shortForm:['facebookReels'] },
  'twitch.tv':       { name:'Twitch', home:[/^\/$/, /^\/directory/], content:[/^\/videos\/\d+/, /^\/[^/]+\/clip\/[\w-]+/] },
  'pinterest.com':   { name:'Pinterest', home:[/^\/$/, /^\/ideas/], content:[/^\/pin\/\d+/] },
  'linkedin.com':    { name:'LinkedIn', home:[/^\/$/, /^\/feed\/?$/],
                       content:[/^\/posts\//, /^\/feed\/update\//, /^\/pulse\//, /^\/jobs\/view\//] },
  'news.ycombinator.com': { name:'Hacker News', home:[/^\/$/, /^\/news/, /^\/newest/, /^\/front/],
                       content:[/^\/item$/ /* ?id= */] },
  // add: tumblr.com, quora.com, medium.com (optional, same shape)
};
api = {
  SITES,
  lookup(domain),                // exact or alias -> entry|null
  classify(url) -> 'home'|'content'|'other'|null,  // null = not in catalog
  contentId(url) -> string|null,
  isCountable(domain) -> bool,
  supportsLinkBypass(domain) -> bool,              // has content patterns
};
```
Note domains are the `getDomain()` form (www./m./mobile. stripped). `x.com`/`twitter.com`: catalog
lookup handles both; the user's `targetSites` entry is whichever they typed.
Don't change `getYouTubeVideoId`/`checkSingleUrlMatch` callers yet (07 switches them to the catalog).

### C. Load sites.js
- `manifest.json`: keep `"service_worker": "background.js"`; at the top of background.js:
  `if (typeof importScripts === 'function' && typeof WTBSites === 'undefined') importScripts('sites.js');`
- `manifest-firefox.json`: `"background": { "scripts": ["sites.js", "background.js"] }`,
  `strict_min_version: "128.0"`.
- Both manifests: `"action": { "default_popup": "options.html?popup=1" }` (for 01's popup sizing;
  harmless before 01 lands). Leave `options_page` as `options.html`.
- background.js references `globalThis.WTBSites`.
- `tests/setup.js`: `global.WTBSites = require('../sites.js');` (jest has `module`, so the UMD
  branch returns via module.exports; assign it to global).
- Verify `build.ps1` packs new root files (it zips everything except the excluded dirs — check, don't edit unless needed).

### D. Migration runner [opus]
```js
// Named, idempotent, order-independent. Pieces append entries; never renumber.
const MIGRATIONS = [
  // { id: '2.0-single-cooldown', run: async (data) => ({ ...keysToSet }) }   // added by 04
  // { id: '2.0-override-split',  run: ... }                                  // added by 03
  // { id: '2.0-per-limit-spans', run: ... }                                  // added by 05
];
async function runMigrations(reason) { /* read migrationsDone[], run missing in array order,
   write results + updated migrationsDone in ONE storage.set per migration */ }
```
Call from `onInstalled` (after existing `migrateOverrideSettings`, which stays) and `onStartup`.
Run inside `enqueueSessionOp` so it can't interleave with access checks. On `reason === 'install'`
migrations still run (they must write defaults correctly for empty storage).
Rule for every later piece: **readers must work before the migration ran** (fall back to legacy keys).

### E. Settings resolver stub
```js
const SITE_DEFAULTS = { alwaysBlocked: true, linkBypass: false };
function resolveSiteSettings(domain, data) { return { ...SITE_DEFAULTS }; } // 06 implements
```
`loadAccessContext` reads `siteSettings`, `globalRules` (unused yet) and attaches `ctx.site`.

## Acceptance
- `npm ci && npm test` — all existing jest tests pass with no edits besides `tests/setup.js`.
- New `tests/foundation.test.js`:
  - `WTBSites.classify` table test: ≥3 home + ≥3 content URLs per catalog site (incl. youtu.be,
    m.youtube.com, old.reddit.com → `getDomain` gives `old.reddit.com`: document that it is NOT in
    the catalog unless aliased; add `old.reddit.com` as alias of reddit.com).
  - `runMigrations`: runs each id once; second call is a no-op; unknown ids in `migrationsDone` ignored.
  - Stage order: with a fake stage list injected (export for tests via `globalThis.__wtbTest` only
    when `typeof jest !== 'undefined'`, or test through behaviour) — at minimum, the existing
    behaviour tests cover it.
- Load the unpacked extension in Chrome and Firefox (about:debugging → manifest-firefox.json): no
  console errors in the service worker / background page; YouTube still prompts.
