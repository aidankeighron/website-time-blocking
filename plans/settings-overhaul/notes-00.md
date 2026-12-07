# Notes: 00-foundation (implementation)

## What landed
- `sites.js` (new, UMD like reminders.js; sets `globalThis.WTBSites` and `module.exports`).
  Catalog: youtube, reddit (aliases `old.reddit.com`, `new.reddit.com`), instagram, x (alias
  twitter.com), tiktok, facebook, twitch, pinterest, linkedin, news.ycombinator.com.
  API: `SITES, lookup, keyFor, classify, contentId, isCountable, supportsLinkBypass`.
  - `classify` tests each pattern against `pathname` AND `pathname+search`; **content is checked
    before home** (so facebook `/watch?v=1` is content, `/watch` is home).
  - `contentId` only returns an id on content URLs; facebook/linkedin have no extractor (null).
    YouTube extractor mirrors `getYouTubeVideoId` plus `/live/<id>`. Reddit `/r/x/s/<share>` links
    are content but have no id (share id is not the post id).
  - Host normalization inside sites.js copies getDomain's www./m./mobile. strip (getDomain itself
    untouched). `music.youtube.com` etc. are not in the catalog.
  - Optional tumblr/quora/medium were not added.
- `background.js`
  - Top: `importScripts('sites.js')` guarded (Chrome SW only). Reads `globalThis.WTBSites`.
  - `guardShortForm(tabId, url, domain)` split out of `guardNavigation` (03 adds grant check there).
  - `checkAccessSerialized(tabId, url, domain, nav = {})` now: `syncSpanStateSerialized` →
    `loadAccessContext` (one storage read, adds `siteSettings`, `globalRules`; `ctx.site`,
    `ctx.catalogEntry`, `ctx.nav`) → `ACCESS_STAGES` loop. Stages return `ALLOW`/`BLOCK` (frozen
    `{allow:true}` / `{block:true}`) or undefined. Session/cooldown/picker bodies are verbatim
    moves (only `return true/false` → `BLOCK/ALLOW`).
  - Stage list: `stageRecordActivity, stageEmergencyGrant(03), stageScheduledLimits(05),
    stageMorningBlock, stageSiteMode(06), stageLinkBypass(07), stageActiveSession, stageCooldown,
    stagePicker`.
    **Deviation:** morning-activity recording is its own first stage (`stageRecordActivity`, never
    decides) instead of living inside `stageScheduledLimits`, so a visit let through by an
    emergency grant (stage 0) still counts as the day's first browsing, and 05 doesn't own it.
  - `SITE_DEFAULTS` + `resolveSiteSettings` stub (06 implements).
  - `MIGRATIONS` (empty) + `runMigrations(reason)`: re-reads full storage before each migration,
    skips ids in `migrationsDone`, keeps unknown ids, writes result + `migrationsDone` in one
    `set`; a throwing migration is logged, not recorded (retried next run), others still run.
    `run(data, reason)` signature. Called via `enqueueSessionOp` from `onInstalled` (after
    `migrateOverrideSettings`, before span sync) and first thing in `onStartup`.
  - Test hook `globalThis.__wtbTest` only when `typeof jest !== 'undefined'`.
- Manifests: both `default_popup: options.html?popup=1`; Firefox `background.scripts:
  ["sites.js","background.js"]`, `strict_min_version: 128.0`.
- `tests/setup.js`: `global.WTBSites = require('../sites.js')`.
- `tests/foundation.test.js`: 29 tests (catalog table >=3 home/content per site incl. youtu.be,
  m.youtube.com, old.reddit.com; migrations once/no-op/unknown ids/throwing/install; stage order;
  first decision wins; picker with/without nav arg; ctx shape; resolver stub).

## Line references moved (for 04 etc.)
Specs cite old line numbers (e.g. 04: "l.1016/1064/1151/1181"). Now: the storage read list is in
`loadAccessContext`; duration/count cooldown reads are in `stageActiveSession`
(`data.durationCooldown`, `data.countCooldown`, `data` = `ctx.data`).

## Checks
- `npm test`: 291/291 pass (includes the concurrent 01 session's options tests). One transient
  failure seen once mid-run while the other session was writing files; 4 reruns all green.
- Loaded sites.js + the importScripts guard in a plain vm context (SW-like): works.
- build.ps1: zips every root file except excluded dirs, so `sites.js` is packed. It does NOT
  exclude `plans/` (Wave G item; not edited here).

## Still to do by a human
- Load unpacked in Chrome and Firefox (about:debugging, manifest-firefox.json as manifest.json):
  confirm no background console errors, YouTube still prompts, popup opens with `?popup=1`.
