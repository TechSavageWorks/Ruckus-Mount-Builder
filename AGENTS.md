# Ruckus Mount Builder - read first

Windows desktop app (Electron 44, portable EXE) that builds the fold-open wall mount for Ruckus access points from
editable sizes, previews it in 3D and exports a Bambu Studio project 3MF or an STL. Read in this order: this file,
[DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md), [docs/REPOSITORY_STANDARDS.md](docs/REPOSITORY_STANDARDS.md),
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Standing release rules

Follow the [shared release standard](https://github.com/TechSavageWorks/.github/blob/main/docs/CROSS_AGENT_HANDOFF.md#standing-release-rules).

1. Public repository and public releases are owner-approved (2026-12-18). No license has been chosen; do not add one
   or change visibility without a separate request.
2. Every application change bumps `package.json` `version` and starts `docs/releases/RELEASE_NOTES.md` with
   `# Ruckus Mount Builder <version>`. Before the next release, move the previous notes to `docs/releases/v<version>.md`.
   Documentation-only and layout-only changes do not bump the version, tag or publish anything.
3. A push to main with a new version publishes a signed release (`.github/workflows/release.yml`); a version that
   already has a release is never rebuilt or replaced. Never overwrite a published tag or asset.
4. Releases are signed with Azure Artifact Signing (docs/CODE_SIGNING.md). The workflow refuses to publish anything
   unsigned. Never add client secrets or certificate files. Never sign again what is already signed (owner,
   2026-12-30): unchanged files keep the signature from the latest release, and a release stops before signing when
   that fails (`scripts/reuse-signed.cjs`).
5. Never re-run tests that already passed on the same tree; the release job relies on the pull request's CI and only
   launches the signed package once.
6. Windows CI and release jobs run on GitHub-hosted `windows-latest`: Electron needs an interactive desktop to show a
   window and its zip extractor needs the Visual C++ runtime, which the self-hosted SERVER2025/BUILDVM01 runners lack.

## Product scope (owner decisions, 2026-12-18)

- **Fold-open version only.** The one-piece vertical and horizontal mounts stay in the Fusion script.
- **Every Fusion user parameter is editable** (hinge gap, leg length, pegs, screw holes, rounds, hinge band), with the
  same names, defaults (Fusion v15) and formulas as `RuckusMount_v11_Fusion.py`. Derived values (`leg_top_b`,
  `screw2_x`, `end_length`, `cb_top`, `hinge_relief`) follow their inputs exactly as in Fusion, so both leg sets stay
  the same distance from the pegs when the hinge gap or notch changes.
- **3MF = Bambu Studio project, no G-code**: X1 Carbon 0.4, textured PEI, Bambu PLA Basic, 0.20 mm Standard, 4 walls,
  10 % crosshatch, no brim, no supports, part centred on the bed in print orientation. The user slices in Bambu Studio.
- Never write personal or account data into exports (no MakerWorld DesignerUserId, user names, paths, serials).
- "Ruckus" names the access points the mount fits. No Ruckus or CommScope logos or artwork anywhere; the README says
  the project is not affiliated with them.

## Geometry accuracy (do not loosen silently)

`app/core/geometry.cjs` is a port of the Fusion v15 fold-open body. `tests/geometry.test.cjs` compares it with Fusion's
own export (`tests/fixtures/fusion_v15_fold-open.stl`) and build report (`tests/fixtures/fusion_v15_build_report.json`,
including the `flex` parameter set): bounding box, volume, two-way surface distance, hinge measurements and opened leg
reach. A geometry change that moves these numbers needs a new Fusion export to compare against, not a wider tolerance.

## Identity, settings and updates

- Product "Ruckus Mount Builder", appId `com.techsavageworks.ruckusmountbuilder`, stable EXE `Ruckus Mount Builder.exe`
  (a renamed copy keeps its name). Per-user storage `%APPDATA%\Ruckus Mount Builder` (settings, presets, logs, update
  downloads, one rollback backup).
- Release assets: `Ruckus_Mount_Builder_<v>_Windows_x64.exe` (signed portable), `..._Windows_x64.zip`
  (`Ruckus Mount Builder.exe` + `README.txt`), `update-manifest.json`, `SHA256SUMS.txt`. The updater accepts only
  `TechSavageWorks/Ruckus-Mount-Builder` (`app/update-core.cjs` `REPO`).
- Check at startup, every five minutes while online and on focus return after two minutes. Never download, install or
  restart without the user's click; block restart during an export. Offline or failed checks are never "up to date".
- One update design shared with the owner's other apps (notice, settings section, install dialog); see
  DEVELOPMENT_HANDOFF.md for the drawing functions.

## One look (1.1.0)

- The window and every dialog follow the owner's shared builder design (Cable Buddy Builder, Frame Builder) with this
  app's blue accent: tokens at the top of `app/ui/styles.css`, small uppercase card titles, parameter rows (label,
  round `?` tip, `Reset` link, slider and value, "Default ... Range ..." line), and the preview and checks on cards.
- Top bar: version chip, `?` Help menu (How to use = F1, tips, keys, check for updates, about), gear for Settings, and
  a theme button that cycles Match Windows, Light and Dark (saved as `theme`). Themed in-app dialogs only.
- UI changes are screen-only: never change geometry, checks or export bytes with them. `scripts/smoke.cjs` relies on
  `#settingsButton`, `[data-action]`, `.reset-btn`, `.field input[type=text]` and `#drawerToggle`; keep them.

## Build and test

```sh
npm ci
npm run check            # layout allowlist + node --test "tests/*.test.cjs"
npm start                # run from source
npm run build:windows    # unsigned portable EXE in dist/
node scripts/smoke.cjs --exe "dist/Ruckus_Mount_Builder_<v>_Windows_x64.exe" --out shot.png
node scripts/slice-check.cjs <file.3mf>   # local only: Bambu Studio CLI slices the 3MF
node scripts/smoke.cjs --software-gl --shots <dir>   # README screenshots (see DEVELOPMENT_HANDOFF.md)
```

npm 11 skips install scripts by default; after a fresh `npm ci` on a developer PC run `node node_modules/electron/install.js`
if `node_modules/electron/dist/electron.exe` is missing. CI uses Node 22 (npm 10), which runs it. Run the tests through the quoted glob `"tests/*.test.cjs"`: Node 22 reads a bare
`node --test tests/` as one file and fails, although newer Node accepts it.

## Layout

Root allowlist enforced by `scripts/check-layout.cjs` (run before committing): `.github`, `.gitignore`, `.gitattributes`,
`AGENTS.md`, `CLAUDE.md`, `DEVELOPMENT_HANDOFF.md`, `README.md`, `app`, `assets`, `docs`, `package-lock.json`,
`package.json`, `scripts`, `tests`. `app/` holds the desktop shell (`main.cjs`, `preload.cjs`, `update-*`), `app/core/`
the geometry and exporters (no Electron imports), `app/ui/` the renderer. Never commit `dist/`, `node_modules/`, logs or
exported 3MF/STL files except test fixtures.

## Repository standards

This repository follows [docs/REPOSITORY_STANDARDS.md](docs/REPOSITORY_STANDARDS.md) (identical in every app repository):
showcase README, real screenshots in `docs/images/`, short-lived `feat/` `fix/` `docs/` `chore/` `release/` branches,
one focused change per pull request, merge only on green checks; `.github/workflows/delete-merged-branches.yml` deletes
merged branches. Keep this file under 16,000 characters; detailed rules go in `docs/agents/`.

## Reporting to the owner

Only two bold markers, used nowhere else: **⚠️ ACTION NEEDED: ...** when the owner must decide, approve, provide a
file or check something on their PC (say exactly what, where and what is blocked; repeat until answered), and
**🚀 PUBLISHED: Ruckus Mount Builder X.Y.Z is live** once a release and its assets are verified, with the link and
what to check. End every update with a short status.

## Cloud agent handoffs

For Claude Code and Codex Cloud, follow the [shared handoff standard](https://github.com/TechSavageWorks/.github/blob/main/docs/CROSS_AGENT_HANDOFF.md).
Record approved scope in the issue or draft PR before editing, push small checkpoints, one writer per task branch.
