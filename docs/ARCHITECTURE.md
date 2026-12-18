# Architecture

Ruckus Mount Builder is a Windows desktop app (Electron 44, portable EXE) that builds the fold-open
wall mount for Ruckus access points from editable sizes, previews it in 3D and exports it as a
Bambu Studio project 3MF (part placed on an X1 Carbon plate with print settings, no G-code) or STL.

The geometry is a JavaScript port of the Fusion 360 build script `RuckusMount_v11_Fusion.py` (v15),
fold-open body only. Fusion is not needed at run time.

## Processes

| Where | What | Files |
| --- | --- | --- |
| Main process (Node) | Window, settings, save dialogs, updater, **geometry build and file export** | `app/main.cjs`, `app/update-*.cjs`, `app/core/*` |
| Preload | The `window.rmb` bridge (contextIsolation on, nodeIntegration off) | `app/preload.cjs` |
| Renderer | Parameter panel, checks, 3D preview (WebGL), export buttons, update notice | `app/ui/*` |

Geometry and export run in the main process because manifold-3d is a WebAssembly ES module that
loads simply in Node; the renderer only receives mesh buffers over IPC.

## Core modules (`app/core/`)

Plain CommonJS for Node 22 and later. They never import `electron`, so `node --test "tests/*.test.cjs"` runs
them directly. All lengths are millimetres.

### Coordinates (same as the Fusion script)

Print frame: X runs along the mount (0 to `mount_length`), Y is the wall normal (wing A's wall face
at Y = 0, its AP face at Y = `plate_thick`; wing B stands behind it from Y = -`hinge_gap` to
-(`hinge_gap` + `plate_thick`)), Z is up with the bed at Z = 0. The fold-open part is built in print
orientation: both wings standing on their long edges, the hinge band flat on the bed.

### `params.cjs`

```js
const { GROUPS, PARAMS, defaults, resolve } = require('./params.cjs');
// GROUPS: [{ id: 'mount', label: 'Mount' }, ...] in display order
// PARAMS: [{ name, label, group, unit: 'mm' | 'deg', default, min, max, step, help,
//            advanced?: true,            // shown under "More settings"
//            derived?: true, formula?: 'text shown to the user', compute?: (v) => number }]
// defaults() -> { name: number } for every non-derived parameter (Fusion v15 values)
// resolve(input) -> { values, errors, warnings }
//   values:   every parameter, derived ones computed (input missing a value falls back to its default)
//   errors:   [{ name, message }]  the part cannot be built (out of range, impossible geometry)
//   warnings: [{ name, message }]  it builds, but something is risky (thin hinge web, gap under 0.8 mm)
```

Names, defaults and formulas match the Fusion script's user parameters exactly (`hinge_gap`,
`leg_top`, `leg_top_b`, `screw2_x`, `end_length`, `cb_top`, ...), so values can be compared with
Fusion's build report.

### `geometry.cjs`

```js
const { buildMount } = require('./geometry.cjs');
const part = await buildMount(values);   // values = resolve(...).values
// part = { positions: Float32Array /* x,y,z per vertex */, indices: Uint32Array /* 3 per triangle */,
//          bbox: { min: [x, y, z], max: [x, y, z] }, volume, triangleCount, manifold: true }
```

One closed, manifold solid (both wings and the hinge band), in the print frame above.

### `checks.cjs`

```js
const { hingeChecks, openedReach } = require('./checks.cjs');
// hingeChecks(values) -> [{ id, label, value, min, ok, unit: 'mm', help }]  (the Fusion hinge rules)
// openedReach(values) -> { wing_a, wing_b }   leg-tip distance from the pegs once opened flat
```

### `stl.cjs`, `bambu3mf.cjs`, `zip.cjs`

```js
const { toBinaryStl } = require('./stl.cjs');        // (part, headerText) -> Buffer
const { toBambu3mf } = require('./bambu3mf.cjs');    // (part, { name, plateName, values, appVersion }) -> Buffer
```

`toBambu3mf` writes a Bambu Studio project: the part centred on the X1 Carbon bed (128, 128) with
its lowest point at Z = 0, one plate, Bambu PLA Basic, 0.20 mm Standard, 4 walls, 10 % crosshatch,
no brim, no supports (`app/core/bambu/project_settings.json`). It holds no G-code, no thumbnails
that need a renderer, and no personal or account data. `zip.cjs` is a small store/deflate ZIP
writer on Node's `zlib`, so there is no extra dependency.

## IPC (`window.rmb`, defined in `app/preload.cjs`)

| Call | Returns |
| --- | --- |
| `rmb.schema()` | `{ groups, params, defaults }` (no functions; derived params carry `formula`) |
| `rmb.build(input)` | `{ ok, values, errors, warnings, checks, reach, part: { positions, indices, bbox, volume, triangleCount } }` (buffers as ArrayBuffers) |
| `rmb.exportFile({ input, format: '3mf' \| 'stl' })` | Shows a save dialog, writes the file; `{ ok, path }` or `{ ok: false, canceled }` |
| `rmb.settings.get()` / `rmb.settings.set(patch)` | Theme, window bounds, last values, last export folder |
| `rmb.presets.list() / save(name, input) / remove(name)` | Saved parameter sets |
| `rmb.openPath(path)` / `rmb.showInFolder(path)` | Opens an exported file or its folder |
| Updater calls | Same shape as Frame Builder's preload (`rmb.updates.*`) |

## Tests

`node --test "tests/*.test.cjs"` runs every test file:

- `geometry.test.cjs`: default parameters match Fusion's v15 fold-open export
  (`tests/fixtures/fusion_v15_fold-open.stl`) to within 0.02 mm surface distance and 1 mm^3 volume
  (Fusion B-rep volume 8214.81 mm^3), the bounding box matches, the mesh is closed and manifold, and
  the Fusion flex parameter set (`tests/fixtures/fusion_v15_build_report.json`, `flex`) also builds
  with the volume and hinge measurements Fusion reported.
- `export.test.cjs`: the 3MF opens as a ZIP with the expected Bambu entries, the model XML parses,
  vertex and triangle counts round-trip, the part sits on the bed centred at (128, 128), and the STL
  round-trips.
- `app.test.cjs`: main-process IPC handlers with a stubbed Electron, settings persistence.

`scripts/slice-check.cjs` (local only, needs Bambu Studio installed) slices an exported 3MF with
`bambu-studio.exe --slice 0 --export-3mf` to prove Bambu Studio accepts it.
