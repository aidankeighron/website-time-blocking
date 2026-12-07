# 06 — Per-site "Always blocked" slider + global rules  [opus]

Depends on: 00, 01, 05 (scope helpers + per-limit spans, so free sessions bill correctly).
Covers requirements 2, 6, 8.

## Behaviour
- **Always blocked ON** (default, today's behaviour): visiting shows the session picker (duration /
  count + cooldown) unless a session is active.
- **Always blocked OFF** ("limits only"): the site opens freely; it is only blocked while a time
  limit (scheduled, all-day, Half Full conditional, count) or morning blocking applies to it.
  Short-form blocks and the emergency stage are unaffected.
- **Global rules** override per-site values: `'perSite'` (default) | `'on'` | `'off'`.
  Requirement 8 = global Always blocked `'off'` ("Only block during time limits" — sites usable
  outside scheduled limits). Same tri-state for link bypass (used by 07).

## Storage
```js
siteSettings = { 'reddit.com': { alwaysBlocked: false, linkBypass: true }, ... } // missing = defaults
globalRules  = { alwaysBlocked: 'perSite', linkBypass: 'perSite' }
```
No migration needed (absent = today's behaviour). Removing a site deletes its `siteSettings` entry.

## Resolver (fills 00's stub; pure, background.js + copy in options/common.js)
```js
function resolveSiteSettings(domain, { siteSettings = {}, globalRules = {} }) {
  const own = { ...SITE_DEFAULTS, ...(siteSettings[domain] || {}) };
  const g = k => globalRules[k] === 'on' ? true : globalRules[k] === 'off' ? false : own[k];
  return {
    alwaysBlocked: g('alwaysBlocked'),
    linkBypass: g('linkBypass') && WTBSites.supportsLinkBypass(domain),
  };
}
```

## Metered free session (README D4)
`stageSiteMode(ctx)`: if `!ctx.site.alwaysBlocked` →
- ensure `activeSessions[domain] = { type:'free', origin:'limitsOnly', startTime, lastActive:now }`
  (create or refresh `lastActive`), sync spans, return `{allow:true}`.
- Ignore (don't delete) any leftover cooldown for the domain; if the user turns the site back to
  Always blocked, the cooldown still applies if unexpired.
- `isSessionGrantingAccess('free')` and `isSessionFreshlyActive('free')`: granting iff
  `now - lastActive <= SPAN_TOLERANCE_MS` (strict; there's no explicit end, so only real heartbeat
  evidence bills time). `refreshSessionLiveness` must accept `type 'free'` (today it returns early
  for anything but count/single_url, l.281).
- content.js already heartbeats when `activeSessions[domain]` exists (visible tabs only). Overlay:
  for `free` show nothing, or the tightest in-scope limit's remaining minutes if cheap — optional;
  minimal change: hide the overlay for `free`.
- When the site flips back to Always blocked: next navigation hits `stageActiveSession` with a
  `free` session → treat as no session (delete it) and continue to cooldown/picker.
- prompt.js `followActiveSessionIfGranting`: `free` sessions → navigate through.
- Morning sweep / schedlimit sweep already redirect limits-only sites (they're target sites) — correct.

## Options (Sites tab)
- Each site row: **Always blocked** switch (saves `siteSettings[domain].alwaysBlocked`
  immediately; row hint "Free outside time limits" when off).
- Expand chevron → per-site extras (07 adds the link-bypass switch here; leave a container
  `<div class="site-extras">`). Show chips of limits whose scope includes the site (read
  `scheduledLimits`).
- "All sites" card at top: two segmented tri-state controls (Always blocked, Link bypass). When a
  global rule is not `perSite`, per-site switches render disabled with "Set for all sites" note.
- Adding a site: default Always blocked ON (no entry written).

## Acceptance (jest)
- Resolver truth table: (per-site on/off/absent) × (global perSite/on/off).
- Limits-only site, no active limit → navigation allowed, `free` session created, no prompt.
- Limits-only + full-block limit in window → SCHEDULED_LIMIT.
- Limits-only + 1-min cap: heartbeats every 30 s for 70 s → cap exhausted → blocked; no heartbeats
  (hidden tab) → not billed beyond tolerance.
- Limits-only + morning block → MORNING_BLOCK.
- Global off overrides per-site on; global on overrides per-site off.
- Flip back to always blocked → picker on next navigation; leftover unexpired cooldown → cooldown screen.
- Options jsdom: switch writes `siteSettings`; global segmented control disables per-site switches;
  removing a site removes its `siteSettings` entry.
