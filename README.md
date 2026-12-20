<p align="center">
  <img src="docs/images/logo.png" width="112" alt="Ruckus Mount Builder icon: a wall plate with two pegs and a second wing folding open on its hinge">
</p>

<h1 align="center">Ruckus Mount Builder</h1>

<p align="center"><b>Change the sizes of the fold-open Ruckus access-point wall mount and export a ready-to-slice Bambu Studio project.</b></p>

<p align="center">
  <a href="https://github.com/TechSavageWorks/Ruckus-Mount-Builder/releases/latest"><img src="https://img.shields.io/github/v/release/TechSavageWorks/Ruckus-Mount-Builder?label=latest&color=1765c5" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Windows-x64%20portable-0b1f43" alt="Windows x64 portable">
  <img src="https://img.shields.io/badge/exports-3MF%20%7C%20STL-ff8b17" alt="Exports 3MF and STL">
  <img src="https://img.shields.io/badge/code--signed-Azure%20Artifact%20Signing-2e7d32" alt="Code-signed with Azure Artifact Signing">
</p>

<p align="center">
  <a href="#download">Download</a> · <a href="#getting-started">Get started</a> · <a href="#features">Features</a> · <a href="#screenshots">Screenshots</a> · <a href="#updates-and-settings">Updates</a> · <a href="#development">Development</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" width="900" alt="Ruckus Mount Builder main window: size cards with sliders, defaults and ranges on the left, the fold-open mount in the 3D preview, hinge checks below and the Export STL, Save 3MF and Open in Bambu Studio buttons">
</p>

> An independent project. It is not affiliated with or endorsed by Ruckus Networks or CommScope; "Ruckus" only names
> the access points the mount fits.

## Features

For people who 3D print wall mounts for Ruckus access points and want to adjust the fit without opening CAD.

<table>
  <tr>
    <td width="33%" valign="top"><h3>📐 Every size editable</h3>Mount length, pegs, screw holes, legs and the hinge: every parameter of the Fusion design, with the same defaults.</td>
    <td width="33%" valign="top"><h3>🧊 Live 3D preview</h3>The part rebuilds as you type, with its print size, volume and triangle count.</td>
    <td width="33%" valign="top"><h3>🖨️ Bambu Studio project</h3>A 3MF set up for the X1 Carbon with PLA Basic, placed on the bed in print orientation.</td>
  </tr>
  <tr>
    <td valign="top"><h3>✅ Hinge checks</h3>Five clearance checks and the opened leg reach, so a size change cannot quietly break the fold.</td>
    <td valign="top"><h3>💾 Presets</h3>Save the sizes that fit your access points and load them again later.</td>
    <td valign="top"><h3>🔄 Safe updates</h3>Checks for new versions, but downloads and restarts only when you say so.</td>
  </tr>
</table>

### Design

- **Fold-open mount:** two wings joined by a thin printed hinge band under their bottom edges. Wing A carries the
  pegs; wing B folds open so both wings screw flat to the wall.
- **Grouped sizes:** **Mount**, **Pegs**, **Screw holes**, **Legs** and **Hinge**. Each size has a slider, a number
  box, a round **?** tip and a line with its default and range; **Reset** appears once you change it, and each card
  counts the sizes you changed. Rarely changed sizes sit under **More settings**.
- **Linked sizes follow automatically:** the end block length, inner screw holes, pan-head pocket top, bend groove
  depth and wing B's leg height are worked out from the other sizes exactly as in the Fusion design, so both leg sets
  stay the same distance from the pegs when you change the hinge gap or notch.
- **Range checks:** a size outside its range is marked in red with the allowed range; the preview keeps showing the
  last part that could be built and exports wait until the size is fixed.

### Inspect

- **3D preview:** rotate, pan and zoom, switch between orthographic and perspective, and jump to the 3D, Front, Top or
  End view. **Part size** shows the X, Y and Z extents of the part as printed.
- **Hinge checks:** band below the wall face when opened, air over the band as printed, band left over each groove,
  notch roof to the pan-head pockets and notch roof below the screw holes, each with its minimum.
- **Opened reach:** how far each wing's legs reach from the wall once the mount is folded open.

### Export

- **Open in Bambu Studio:** one click builds the project and opens it in Bambu Studio, with no save dialog. The app
  finds Bambu Studio in its usual folders; if it is installed elsewhere, pick `bambu-studio.exe` once and it is
  remembered.
- **Save 3MF:** the same Bambu Studio project, saved where you choose: a project file with the part centred on the bed, X1 Carbon 0.4 nozzle, Textured PEI
  plate, Bambu PLA Basic, 0.20 mm Standard, 4 walls, 10 % crosshatch infill, no brim and no supports. It contains no
  G-code: open it and slice in Bambu Studio, where you can still change the printer and filament.
- **Export STL:** the same part as a binary STL for any slicer.
- **No personal data in exports:** no user names, account IDs, folder paths or serial numbers.

### Look and feel

- **One design with the other builders:** the same layout, cards and themed dialogs as Cable Buddy Builder and Frame
  Builder, in this app's blue.
- **Light, dark or Match Windows:** the theme button at the top right cycles them; **Settings > Appearance** has the
  same choice.
- **How to use (F1):** a short guide from sizes to the Bambu Studio file, next to **Assembly & print tips** in the
  **?** menu.

## Screenshots

<details>
<summary>How to use (F1): from sizes to the Bambu Studio file</summary>

<img src="docs/images/how-to-use.png" alt="The How to use dialog: set the sizes, watch the hinge checks, look at the part, export, keep your sizes">

</details>

<details>
<summary>Dark theme</summary>

<img src="docs/images/dark-theme.png" alt="Ruckus Mount Builder in the dark theme with the default mount in the 3D preview and every hinge check passing">

</details>

<details>
<summary>Assembly &amp; print tips, from the printer to the wall</summary>

<img src="docs/images/assembly-tips.png" alt="The Assembly and print tips dialog: print as exported, no supports, fold wing B open, screw both wings to the wall, hang the access point on the pegs">

</details>

<details>
<summary>A size out of range, marked in red while the last good part stays in view</summary>

<img src="docs/images/size-check.png" alt="Mount length set to 9999 mm is marked in red with its 50 to 250 mm range, the last good part stays in the preview, and the export buttons wait until it is fixed">

</details>

## Download

<p>
  <a href="https://github.com/TechSavageWorks/Ruckus-Mount-Builder/releases/latest"><b>⬇️ Get the latest release</b></a> · <a href="https://github.com/TechSavageWorks/Ruckus-Mount-Builder/releases">All releases</a>
</p>

| File | What it is |
| --- | --- |
| `Ruckus_Mount_Builder_<version>_Windows_x64.zip` | The portable app: `Ruckus Mount Builder.exe` and a short `README.txt`. Extract it and run the EXE. **Start here.** |
| `Ruckus_Mount_Builder_<version>_Windows_x64.exe` | The signed app on its own, the file the in-app updater downloads. The versioned name is only the download name. |
| `SHA256SUMS.txt` | SHA-256 hashes of the release files. |
| `update-manifest.json` | The update manifest the app reads. |

Release notes are on the same page. GitHub's **Source code** archives are for development.

## Requirements

- **Windows 10 or 11, x64.** No installer and no administrator rights; the app runs from any folder you can write to.
- **Bambu Studio** to slice the exported 3MF (any slicer for the STL).
- Internet access only to download the app and check for updates; building and exporting work offline.

Releases are code-signed with Azure Artifact Signing. The app has been tested with Bambu Studio's command-line
slicer on the default sizes; printed parts with changed sizes are yours to test.

## Getting started

1. **Download** `Ruckus_Mount_Builder_<version>_Windows_x64.zip`, extract it and run `Ruckus Mount Builder.exe`.
2. **Change the sizes** in the left panel. Start with **Mount length** and **Peg spacing** for your access point,
   then the **Hinge** group if your printer needs a wider or narrower gap. Press **F1** for a short guide.
3. **Check the preview and the hinge checks** below it. Every check should show a green tick.
4. Choose **Open in Bambu Studio**: the project opens there straight away. To keep a copy somewhere else, choose
   **Save 3MF** instead and pick where to save it.
5. **Slice and print** in Bambu Studio. Open **? > Assembly & print tips** for folding and mounting.

> Print a test mount before a batch. Keep the part in the orientation the 3MF places it in, with no supports.

## How to use

- **Change a size:** drag its slider, type in its box, or click the box and use the arrow keys. Click the round **?**
  for what it does; the line under the slider shows its default and range. A changed size's name turns bold, and
  **Reset** beside it puts it back.
- **Linked sizes:** open **More settings** in a group to see the sizes that follow the others.
- **Presets:** **Presets > Save current sizes as a preset...** stores the sizes under a name; pick a preset from the
  same menu to load it, or use its bin button to delete it. **Reset all to defaults** returns every size to the
  Fusion v15 mount without touching your presets.
- **View the part:** **Rotate** or **Pan** sets what dragging does; **Ortho** / **Perspective**; **3D**, **Front**,
  **Top** and **End** views; **Fit** frames the part. **Controls** lists the mouse and keyboard controls.
- **Export:** **Open in Bambu Studio** opens the project without saving it first; **Save 3MF** or **Export STL**
  asks where to save. The file name includes the hinge gap,
  for example `Ruckus Mount - fold-open - gap 1.0 mm.3mf`.

With the 3D preview focused (click it or Tab to it first):

| Keys | What they do |
| --- | --- |
| Arrow keys | Pan the view (Shift pans further) |
| + / - | Zoom in / out |
| F or 0 | Fit the part to the view |
| R / P | Dragging rotates / pans |
| O | Switch between orthographic and perspective |
| Home | Back to the 3D view |

In a size box, **↑ / ↓** change the size by one step and **Shift + ↑ / ↓** by ten. **F1** opens How to use from
anywhere in the window, and **Esc** closes a tip, menu or dialog.

- **Help:** the **?** at the top right opens **How to use**, **Assembly & print tips**, **Keyboard shortcuts**,
  **Check for updates** and **About**. The gear opens **Settings**; the theme button cycles **Match Windows**,
  **Light** and **Dark**.

<details>
<summary><b>What the hinge sizes do</b></summary>

- **Gap between the wings** (`hinge_gap`, default 1 mm): the air between the two wings as printed, 0.2 to 6 mm. A
  smaller gap folds tighter; 0.2 mm is the smallest gap the printer reliably keeps open.
- **Hinge band thickness** (`hinge_t`): the thin band under the wings that bends when you fold the mount open.
- **Notch depth** and **Notch height** (`hinge_notch_d`, `hinge_notch_h`): the notch in the bottom edge of each wing
  that holds the band, so the wall face stays flat once the mount is open.
- **Bend groove depth** (`hinge_relief`) follows the band thickness and notch depth, and wing B's leg height follows
  the gap and notch, so both wings' legs stay the same distance from the pegs.

The hinge checks below the preview turn red with the measured value when a change leaves too little material or air.
</details>

## Updates and settings

Open **? > Check for updates**, or **App updates** in **Settings** (the gear at the top right). If a newer release is
available, a notice appears at the bottom right: choose **Download update**, save your work, then **Review and restart** and
**Install and restart**.
While the installer gets ready, the dialog shows what it is checking and for how long; on a busy PC this can take a few
minutes. You can also close the app then: the update installs as soon as it closes and the new version opens.

Checks run at startup, every five minutes while online, and when you come back to the app after at least two minutes.
**Downloads and restarts always wait for you.** A restart is blocked while an export is being written, and an offline or
failed check never says you are up to date. The updater accepts only signed releases from this repository, replaces
`Ruckus Mount Builder.exe` in its folder (a renamed copy keeps its name), keeps one rollback backup and restores it if
the new version does not open.

| What | Where |
| --- | --- |
| Theme, last sizes, presets and window position | `%APPDATA%\Ruckus Mount Builder` (**Settings > Open folder**) |
| Logs, update downloads and the rollback backup | `%APPDATA%\Ruckus Mount Builder` |
| Exported 3MF and STL files | Where you save them (the app remembers the last folder) |
| Projects opened in Bambu Studio | `%APPDATA%\Ruckus Mount Builder\Opened in Bambu Studio` (the newest 20 are kept) |
| The app | `Ruckus Mount Builder.exe` in the folder you extracted it to |

## Troubleshooting

- **Export buttons are greyed out:** a size is out of range. Fix the size marked in red; the message at the top of the
  panel names it.
- **A hinge check is red:** the change leaves too little band, air or plastic around the hinge. Undo the last change or
  adjust the hinge sizes until every check is green.
- **Open in Bambu Studio asks for `bambu-studio.exe`:** Bambu Studio is not in its usual folder. Pick
  `bambu-studio.exe` in its install folder (for example `C:\Program Files\Bambu Studio`); the app remembers it. If
  Bambu Studio is not installed, use **Save 3MF** or **Export STL**.
- **Bambu Studio asks about the printer or filament:** the project is set up for the X1 Carbon with PLA Basic. Choose
  your own printer and filament in Bambu Studio before slicing.
- **Update check failed:** check your connection and use **Check again**. A failed check does not mean you are up to
  date.
- **The app is slow to open the first time:** Windows and antivirus software scan a new EXE on its first launch. Later
  starts are faster.

## Development

Read [AGENTS.md](AGENTS.md) and [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md) before making changes or publishing.
The design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and signing in [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).

Use **Node.js 22 on Windows**:

```sh
npm ci
npm run check            # layout check and every test
npm start                # run from source
npm run build:windows    # unsigned portable EXE in dist/
```

<details>
<summary><b>Source layout and validation</b></summary>

- `app/main.cjs`, `app/preload.cjs`, `app/desktop-*.cjs`: the desktop shell. `app/update-*`: the updater.
- `app/core/`: parameters, geometry (a port of the Fusion v15 fold-open body on manifold-3d), hinge checks and the
  STL and Bambu 3MF writers. No Electron imports.
- `app/ui/`: the window, with a small WebGL viewer.
- `tests/`: geometry against Fusion's own export, export, app and updater tests. `scripts/`: layout check, smoke
  launch, update manifest and a local Bambu Studio slice check (`node scripts/slice-check.cjs <file.3mf>`).

The geometry test compares the default part with Fusion's STL export: volume within 1 mm³ and surface distance within
0.02 mm. Release notes are in [docs/releases](docs/releases/RELEASE_NOTES.md).
</details>

Source and releases are public; **no reuse license has been selected**, so there is no License section yet.
