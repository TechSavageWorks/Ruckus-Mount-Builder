# Development handoff

Read [AGENTS.md](AGENTS.md) first. This file records where the project stands, what was verified and what is still
open. Update it after every meaningful change.

## Current state

- **Version:** 1.2.1: a new icon (`assets/icon.svg`: an access point in its mount with Wi-Fi waves), regenerated with
  `npm run icons`.
  1.2.0: **Open in Bambu Studio** writes the project to `%APPDATA%\Ruckus Mount Builder\Opened in Bambu
  Studio` (newest 20 kept) and starts `bambu-studio.exe` with it, without a save dialog. **Save 3MF** and **Export STL**
  are unchanged. The 3MF bytes are the same as Save 3MF's.
  1.1.1: the update installer starts directly, without a bootstrap PowerShell (see the 1.0.3 to 1.1.0
  update below).
  1.1.0: the shared builder look (as Cable Buddy Builder and Frame Builder 3.52.0, with this app's blue
  accent), default and range under every size, a How to use guide (F1) and a three-way theme button. Screen-only:
  geometry, checks and exports are unchanged.
  1.0.3: the install dialog shows the installer's progress, and update notes keep wrapped lines.
  1.0.2: the wing gap goes down to 0.2 mm without a warning (owner: the printer holds 0.2 mm).
  1.0.0 (the first release) could not build the part on the owner's PC; 1.0.1 fixes it.
  Repository `TechSavageWorks/Ruckus-Mount-Builder` (public, no license chosen), default branch `main`. Releases and the update feed are on the same repository.
- **Scope approved by the owner (2026-12-18):** a public repository in TechSavageWorks; signed releases published by
  the release workflow (push, PR, merge on green checks, signed release); fold-open mount only; every Fusion user
  parameter editable; 3MF as a Bambu Studio project without G-code. This is history, not a standing grant for other
  changes.
- **Source of the geometry:** `RuckusMount_v11_Fusion.py` at its v15 state (hinge gap parameter, default 1 mm), kept
  in the owner's Fusion project folder, not in this repository. Fusion's own STL export and build report for the
  defaults and the `flex` set are the test fixtures in `tests/fixtures/`.

## Code map

| Area | Files |
| --- | --- |
| Desktop shell | `app/main.cjs` (window, IPC, logging), `app/preload.cjs` (`window.rmb`), `app/desktop-policy.cjs` (CSP, links, file names, window bounds), `app/desktop-settings.cjs` (atomic settings that keep unknown fields, presets), `app/desktop-handlers.cjs` (build, export, Open in Bambu Studio, folders; lazy core loading, coalesced builds, atomic writes), `app/bambu-studio.cjs` (finds Bambu Studio: saved choice, Program Files and per-user folders, then the registry; starts it detached) |
| Core (no Electron) | `app/core/params.cjs` (33 parameters in 5 groups, 5 derived), `app/core/geometry.cjs` (manifold-3d port of the Fusion v15 body), `app/core/checks.cjs` (hinge checks, opened reach), `app/core/stl.cjs`, `app/core/bambu3mf.cjs`, `app/core/zip.cjs`, `app/core/bambu/project_settings.json` |
| Renderer | `app/ui/index.html`, `styles.css`, `app.js` (panel, presets, dialogs), `viewer.js` (WebGL2 viewer, no three.js), `updates.js`, `dialogs.js`, `icons.js`, `format.js` |
| Updater | `app/update-core.cjs` (REPO, APP_ID, PRODUCT, manifest rules), `update-check.cjs`, `update-scheduler.cjs`, `update-download.cjs`, `update-staging.cjs`, `update-windows.cjs` (identity and same-signer check), `update-launch.cjs`, `update-housekeeping.cjs`, `update-controller.cjs` (state machine for the UI), `update-install.ps1` (signed helper) |
| Icon | `assets/icon.svg` is the source; `npm run icons` (runs under Electron) writes `assets/icon.png`, `assets/icon.ico` (16 to 256) and `docs/images/logo.png` |
| Scripts | `check-layout.cjs`, `smoke.cjs`, `generate-update-manifest.cjs`, `compare-to-fusion.cjs`, `slice-check.cjs` (local only), `build-icons.cjs` |
| Tests | `geometry.test.cjs`, `export.test.cjs`, `app.test.cjs`, `update.test.cjs` (none load the Electron binary, so they run on Linux) |

**Shared look.** Since 1.1.0 the renderer uses the owner's shared builder design (see AGENTS.md "One look"). The
parameter rows are drawn by `renderField()` and the card heads by `renderPanel()` in `app/ui/app.js`; `applyTheme()`
sets the theme button, `howToDialog()` is the F1 guide. The viewer's colours are `VIEWER_THEMES` in `app.js`.

**Shared update design.** The update notice, the update section of Settings and the install review dialog follow the
owner's shared design (as in Frame Builder): in `app/ui/updates.js`, `renderNotice()` draws the notice, `cardBody()`
the shared card, `settingsSection()` the Settings section and `reviewInstall()` the install dialog; `versions()`,
`whatsNew()` and `transfer()` draw their parts.

## Build and test

```sh
npm ci
node node_modules/electron/install.js   # only if node_modules/electron/dist/electron.exe is missing (npm 11)
npm run check                           # layout check and node --test "tests/*.test.cjs"
npm start
npm run build:windows                   # unsigned portable EXE in dist/ (about 14 minutes on the owner's PC)
node scripts/smoke.cjs --exe "dist/Ruckus_Mount_Builder_1.1.0_Windows_x64.exe" --out shot.png
node scripts/compare-to-fusion.cjs      # geometry against the Fusion fixtures, with numbers
node scripts/slice-check.cjs <file.3mf> # Bambu Studio CLI slice (BAMBU_STUDIO overrides the EXE path)
```

`scripts/smoke.cjs` launches the app with `--inspect` on 127.0.0.1, waits for the window's health receipt, checks the
build (no errors, every hinge check passing, preview triangle count equal to the build), clicks both export buttons,
validates the 3MF ZIP and the STL, and captures the window. `--shots <dir>` captures the full screenshot set. With
`--exe` it uses the real `%APPDATA%\Ruckus Mount Builder` profile and restores `settings.json` afterwards. If Electron's
inspect-arguments fuse is ever turned off, the smoke needs another way in.

## Verified for 1.1.0 (2026-12-19, before the pull request)

- `npm run check`: layout OK, 84 pass, 0 fail, 1 skipped off Windows. Smoke from source on Linux (xvfb, no WebGL) with
  the full `--shots` set: PASS, 33 fields, 3MF and STL exported through the page, STL 5,740 triangles.
- Exports through the real handlers, 1.0.3 tree against this one with the same app version: the STL is byte-identical
  and every 3MF entry matches once the save date and the random `p:UUID` values (new on every export) are masked.
  `app/core` and the desktop handlers are unchanged.
- **Hosted:** PR #6 CI passed on 79fdff8 (Linux checks and windows-latest tests, unsigned build and packaged launch).
  Squash-merged as b7bc756.
- **Release run 50453639787 published v1.1.0 at b7bc756 in about 4.5 minutes** (06:19:27 to 06:24:01 UTC):
  - The helper script, the app EXE and the portable EXE are all `Valid` with the signer `CN=James Paull, O=James Paull,
    L=New Bedford, S=ma, C=US` and a timestamp.
  - The signed app launched (window after 11.2 s, smoke PASS).
- **Assets checked again after download:** `SHA256SUMS.txt` matches:
  - EXE: 100,424,952 bytes, `edc791a7...e33c4`.
  - ZIP: 100,428,245 bytes, `6086ef73...885e4`.
  - `update-manifest.json`: `069cfb98...d85ba`.
  - The ZIP's `Ruckus Mount Builder.exe` is the same file as the EXE, and the manifest names that EXE and its hash.
  - The EXE's Authenticode certificate chain ends in the James Paull certificate under Microsoft ID Verified CS EOC CA 04.
- **Not run:** the real 1.0.3 to 1.1.0 update on the owner's PC.

**README screenshots** come from the smoke script with software WebGL, so the part is drawn without a GPU:
`ELECTRON_DISABLE_SANDBOX=1 xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/smoke.cjs --software-gl --shots <dir>`
on Linux (or the same `node` command on Windows). `hero.png` is `01-light`, `dark-theme.png` `02-dark`,
`assembly-tips.png` `03-dark-tips`, `size-check.png` `09-light-errors` and `how-to-use.png` `14-light-how-to-use`. The
Settings shots show the throwaway profile path, so they are not used in the README.

## Verified (before the first commit, 2026-12-18)

- **Geometry against Fusion v15:** volume delta -1.9e-5 mm³; surface distance 0.01714 mm (ours to Fusion) and
  0.00265 mm (Fusion to ours); the `flex` set matches; hinge measurements and opened reach match the build report.
  The test asserts 0.02 mm and 1 mm³. 47 ms per build, 5,740 triangles. A sweep of 29 builds plus 27 named
  rejections, and 1,800 random parameter sets with no crash.
- **Defaults:** 93.0 × 14.8 × 33.05 mm, volume 8,214.81 mm³, `leg_top_b` 24.950, opened reach 30/30 mm; hinge
  checks 0.50 / 0.30 / 0.30 / 0.354 / 1.60 mm, all passing. `hinge_gap` 0.8 with `leg_top` 36: `leg_top_b` 28.100,
  reach 32.95/32.95 mm.
- **Bambu Studio CLI slice of the app's 3MF:** exit 0, 165 layers, 33 min 45 s, 10.04 g PLA (3.31 m), profiles X1
  Carbon 0.4 / 0.20mm Standard @BBL X1C / Bambu PLA Basic @BBL X1C / Textured PEI Plate, no warnings. The owner's
  existing hand-made print file: 33 min 50 s, 10.04 g.
- **Tests:** `node --test "tests/*.test.cjs"` 84 pass, 0 fail, 1 skipped off Windows (the PowerShell parse check); layout check OK.
- **Smoke:** pass from source and from the packaged portable EXE (WebGL2, 33 fields, 3MF 72,950 bytes, STL 5,740
  triangles). The asar matched the working tree and manifold-3d is unpacked.
- Hosted CI, the signed release and the update path are recorded below once they run.

## Known limitations

- **Bambu Studio drops `Metadata/ruckus_mount_builder.json`** (the sizes used) when you re-save the project. The
  part and settings are unaffected.
- **1.1.1 to 1.2.0 on the owner's PC (2026-12-20): rolled back twice** with "New application exited before health
  confirmation": the helper started at once (the 1.1.1 fix worked), 1.2.0 opened and wrote its health receipt, then
  its process was gone within seconds, so the helper restored 1.1.1. The same update run on windows-latest with the
  real signed 1.1.1 and 1.2.0 (a temporary probe workflow starting the helper through `update-launch.cjs`) succeeded:
  window confirmed about 15 s after the swap. Cause on that PC not yet known; since 1.2.1 `logs\app.log` records start
  (with "opened by the update installer"), the installer confirmation, window close, child-process crashes and exit,
  and the helper logs the receipt pid and the app processes still running. Read those after the next update there.
- **1.1.1 to 1.2.1 on the owner's PC (2026-12-20): installed and restarted on its own** ("Update installed, 1.2.1 is
  now running"), with the helper started by `cmd start`. Why the two 1.2.0 attempts closed is still unknown; if an
  update rolls back again, read `logs\app.log` from the new version first.
- **Open in Bambu Studio is not yet tested on Windows with a real Bambu Studio** (CI has none): detection, the
  file write and the launch are covered by stub tests. If it does not open, the toast says why and the project is
  still in the Opened in Bambu Studio folder.
- The ICO holds PNG entries only (as Frame Builder's).
- **First real update (1.0.0 to 1.0.2, owner's PC, 2026-12-18):** the install dialog sat on "Preparing..." and the
  app did not close itself; the owner closed it, and the helper then installed 1.0.2. The cause was not confirmed (no
  logs from that PC); the likeliest reading is that the helper's checks before "ready" (two SHA-256 passes over
  100 MB, two Authenticode checks, a 100 MB copy) were still running under on-access scanning when the owner closed
  the app. Since 1.0.3 the helper logs each step with its time in `updates\install.log` and writes
  `progress-<id>.json`, and the dialog shows the step, the elapsed time and that closing the app is fine. If it
  happens again, read `install.log` and `logs\app.log` ("Install: ..." lines) to see which step was slow.
- **1.0.2 to 1.0.3 on the owner's PC (2026-12-19): went fine**, per the owner. This is the first update that completed
  through the app on its own (download, verification, helper, restart).
- **1.0.3 to 1.1.0 on the owner's PC (2026-12-19): never closed itself.** The dialog sat on "Starting the Windows
  installer... 3:20": the bootstrap PowerShell that ran Start-Process for the helper had not finished after more
  than three minutes (Windows PowerShell starts take about 3 minutes there), and it had a 300 s limit. Since 1.1.1
  `update-launch.cjs` starts the helper with `cmd /d /s /c "start "" /min powershell.exe ... -WindowStyle Hidden"`
  (about 2 s), which saves one PowerShell start. Measured on windows-latest: a Node `detached` PowerShell has no
  console and exits 0 without running the script; an attached one is ended with the app. cmd exits at once, so
  the helper reports its own `$PID` in `progress-<id>.json` and `ready-<id>.json`, and `waitForHelper` watches that
  ID. The ready wait is 600 s to cover the helper's own start. A Windows-only test starts a real helper this way.
  Updates *to* 1.1.1
  still run 1.1.0's code, so the first update that uses the new start is 1.1.1 to the next version.
- 1.0.1 and 1.0.2 shipped update notes cut at the end of each bullet's first line: the manifest script read only
  `- ` lines. `summaryNotes()` in `scripts/generate-update-manifest.cjs` now joins indented continuation lines.
- **Slow process start on the owner's PC:** new processes started very slowly during development (PowerShell 182 s,
  the portable EXE about 5 minutes to a ready window), which looks like on-access scanning. The updater's waits are
  ceilings sized for it: identity check 300 s, helper start and ready 600 s (since 1.1.1 started by `cmd start`, without a bootstrap PowerShell), old app exit 240 s, new
  version start 600 s. Each step ends as soon as it succeeds.
- **manifold-3d is imported by file path, not by package name** (`manifoldEntry()` in `app/core/geometry.cjs`).
  1.0.0's `import('manifold-3d')` from inside `app.asar` failed on the owner's Windows PC ("Cannot find package
  ...app.asar\node_modules\manifold-3d\index.js": the ESM package lookup could not read the unpacked package
  through the asar), although the CI smoke on `windows-latest` passed with the same EXE. Keep the direct
  `app.asar.unpacked` path; a packaged check should still build with the package's `package.json` emptied.
- Parts with changed sizes have not been test-printed; the defaults are the Fusion v15 design.

## Documentation and layout exceptions

None. The root follows the allowlist in `scripts/check-layout.cjs`.
