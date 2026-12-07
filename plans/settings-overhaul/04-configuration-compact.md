# 04 — Configuration block: single cooldown, compact layout  [sonnet] (+ step B [opus])

Depends on: 00 (migration runner), 01 (Configuration tab, `options/config.js`).

## Storage
- New `cooldownMinutes` (int ≥1, default 30). Replaces `durationCooldown` and `countCooldown`.
- `maxSessionMinutes`, `maxSessionVideos`, `inputDelay` unchanged.
- Legacy keys left in storage (not deleted) for downgrade safety.

## Steps
### A. Background reads [sonnet]
Add `function cooldownMinutesOf(data)`: `cooldownMinutes` if valid, else
`max(durationCooldown||30, countCooldown||30)`. Replace every read: background.js l.1016/1064
(duration expiry), l.1151 & l.1181 (count), l.1316/1329 (`endSessionAndStartCooldownInternal`),
l.1997-2010 (`startSessionInternal`). Each `storage.get` list adds `cooldownMinutes` (keep the legacy
keys in the list for the fallback). Touch nothing else in those functions.

### B. Migration `'2.0-single-cooldown'` [opus — data migration]
`cooldownMinutes = Math.max(valid(durationCooldown) ?? 30, valid(countCooldown) ?? 30)` where
`valid` = finite integer ≥1. Skip if `cooldownMinutes` already set. Fresh install → 30.

### C. Options Configuration tab [sonnet]
- Replace the five rows with a 2×2 grid of compact fields (label above, input with unit suffix):
  `Cooldown [30] min` · `Input delay [5] s` / `Max length [ ] min` · `Max videos [ ]`.
  Empty max fields = "no cap" (placeholder "none"; stored as the hard max 1440 / 100 like today).
- Auto-save on `change` (debounced 300 ms), remove the "Save Configuration" button, show the toast.
- One hint line under the grid. Target height ≤ 140 px at 400 px width.
- Remove `duration-cooldown`/`count-cooldown` inputs; new id `cooldown-minutes`.
- Site add/remove must still save `targetSites` (it currently piggybacks on `saveOptions`; split it
  so the Sites tab saves only `targetSites`).

## Tests
- Update `tests/youtube.test.js`, `reddit.test.js`, `instagram.test.js`, e2e `youtube/reddit/instagram.spec.js`
  which set `durationCooldown`/`countCooldown`: keep them passing *unchanged* first (fallback path),
  then add cases with `cooldownMinutes` only.
- New: migration table (none / one / both legacy / invalid values / already migrated).
- New: count cooldown and duration cooldown both use `cooldownMinutes` when set.
- `scheduled-limits-options.test.js` / new `config-options.test.js`: grid renders values, change
  → storage write, clearing a max field stores the hard max.
