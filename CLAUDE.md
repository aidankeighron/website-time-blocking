# Website Time Blocking — Build Notes

## Version scheme
`major.minor` — minor = new features / test infrastructure, major = fundamental behaviour changes.
Current: see `manifest.json` → `"version"`.

## Build

Run from the project root:
```powershell
.\build.ps1
```

### What it produces

| Output | Location | Contents |
|---|---|---|
| `wtb-chrome-v{ver}.zip` | **one level up** (`../`) | `website-time-blocking/` folder with `manifest.json` (Chrome MV3) |
| `wtb-firefox-v{ver}.zip` | **project root** (`./`) | flat file contents; `manifest-firefox.json` → `manifest.json` |

### Excluded from both zips
`node_modules/`, `.git/`, `playwright-report/`, `test-results/`, `tests/`

### Version bump workflow
1. Update `"version"` in both `manifest.json` and `manifest-firefox.json`.
2. Run `.\build.ps1` — version is read from `manifest.json` automatically.

### Firefox submission note
AMO requires the zip to contain files at the root (no wrapper folder) and the manifest
must be named `manifest.json`. `build.ps1` handles both automatically.

## Testing
- `npm test` runs the jest unit tests (jsdom: no real layout).
- `npm run test:e2e` runs the real-browser Playwright suite. Layout bugs (popup size, overflow)
  can only be caught here: see `tests/e2e/popup-layout.spec.js`. If the installed Chromium
  revision differs from Playwright's default, set `WTB_CHROME_PATH` to a Chromium binary. On a
  machine without a display, wrap it: `xvfb-run -a npm run test:e2e:chrome`.
- `count session sync` in `session-sync.spec.js` is timing-flaky (it was already before v2.0).
