'use strict';
/*
 * The fold-open mount against Fusion 360's own v15 build:
 *   tests/fixtures/fusion_v15_fold-open.stl       Fusion's STL export at default parameters
 *   tests/fixtures/fusion_v15_build_report.json   Fusion's build report (B-rep volume, bbox,
 *                                                 hinge and reach numbers, and the `flex` set)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { GROUPS, PARAMS, defaults, resolve } = require('../app/core/params.cjs');
const { buildMount, manifoldEntry } = require('../app/core/geometry.cjs');
const { hingeChecks, openedReach, HINGE_MIN } = require('../app/core/checks.cjs');
const { readStl, meshTopology, bboxOf, vertexToSurface } = require('../scripts/compare-to-fusion.cjs');

const FIX = path.join(__dirname, 'fixtures');
const REPORT = JSON.parse(fs.readFileSync(path.join(FIX, 'fusion_v15_build_report.json'), 'utf8'));
const FUSION_STL = path.join(FIX, 'fusion_v15_fold-open.stl');

const BBOX_TOL = 0.01; // mm
const VOLUME_TOL = 1; // mm3 (docs/ARCHITECTURE.md; the brief allows 2)
const SURFACE_TOL = 0.02; // mm (docs/ARCHITECTURE.md; the brief allows 0.05)
const CHECK_TOL = 0.01; // mm, hinge and reach numbers

const r5 = (x) => Math.round(x * 1e5) / 1e5;

function assertBbox(t, bbox, props, label) {
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(bbox.min[k] - props.bbox_min[k]) <= BBOX_TOL,
      `${label} bbox min[${k}] ${bbox.min[k]} vs Fusion ${props.bbox_min[k]}`);
    assert.ok(Math.abs(bbox.max[k] - props.bbox_max[k]) <= BBOX_TOL,
      `${label} bbox max[${k}] ${bbox.max[k]} vs Fusion ${props.bbox_max[k]}`);
  }
  t.diagnostic(`${label} bbox [${bbox.min.map(r5)}] .. [${bbox.max.map(r5)}], Fusion `
    + `[${props.bbox_min.map(r5)}] .. [${props.bbox_max.map(r5)}]`);
}

function assertSolid(part, label) {
  assert.ok(part.positions instanceof Float32Array, `${label}: positions is a Float32Array`);
  assert.ok(part.indices instanceof Uint32Array, `${label}: indices is a Uint32Array`);
  assert.equal(part.triangleCount, part.indices.length / 3);
  assert.equal(part.manifold, true);
  const topo = meshTopology(part.positions, part.indices);
  assert.equal(topo.degenerate, 0, `${label}: triangles with a repeated vertex`);
  assert.equal(topo.openEdges, 0, `${label}: edges not shared by exactly two triangles`);
  assert.equal(topo.repeatedEdges, 0, `${label}: triangles with inconsistent orientation`);
  assert.equal(topo.pieces, 1, `${label}: one solid`);
  assert.ok(topo.signedVolume > 0, `${label}: positive signed volume`);
  assert.ok(Math.abs(topo.signedVolume - part.volume) < 0.05,
    `${label}: mesh volume ${topo.signedVolume} vs reported ${part.volume}`);
  return topo;
}

function assertHinge(t, values, fusionHinge, fusionReach, label) {
  const checks = hingeChecks(values);
  assert.deepEqual(checks.map((c) => c.id), Object.keys(HINGE_MIN));
  for (const c of checks) {
    assert.ok(Math.abs(c.value - fusionHinge[c.id]) <= CHECK_TOL, `${label} ${c.id}: ${c.value} vs Fusion ${fusionHinge[c.id]}`);
    assert.equal(c.min, HINGE_MIN[c.id]);
    assert.equal(c.ok, c.value >= c.min - 1e-9);
    assert.equal(c.unit, 'mm');
    assert.ok(c.label && c.help);
  }
  assert.equal(checks.filter((c) => !c.ok).length, fusionHinge.problems.length);
  const reach = openedReach(values);
  assert.ok(Math.abs(reach.wing_a - fusionReach.wing_a) <= CHECK_TOL, `${label} reach A ${reach.wing_a}`);
  assert.ok(Math.abs(reach.wing_b - fusionReach.wing_b) <= CHECK_TOL, `${label} reach B ${reach.wing_b}`);
  t.diagnostic(`${label} hinge ${checks.map((c) => `${c.id}=${c.value}`).join(' ')}; reach A ${reach.wing_a}, B ${reach.wing_b}`);
}

// ---- Parameters -------------------------------------------------------------------------------

test('parameters: every Fusion v15 user parameter, same names and values', () => {
  assert.deepEqual(GROUPS.map((g) => g.label), ['Mount', 'Pegs', 'Screw holes', 'Legs', 'Hinge']);
  const names = PARAMS.map((p) => p.name);
  assert.equal(new Set(names).size, names.length, 'no duplicate names');
  const fusion = REPORT.parameters;
  assert.deepEqual([...names].sort(), fusion.map((p) => p.name).sort());
  const { values, errors, warnings } = resolve({});
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  for (const p of fusion) {
    assert.ok(Math.abs(values[p.name] - p.value_mm) < 1e-9, `${p.name}: ${values[p.name]} vs Fusion ${p.value_mm}`);
  }
  const d = defaults();
  for (const p of PARAMS) {
    assert.ok(GROUPS.some((g) => g.id === p.group), `${p.name} group`);
    assert.equal(p.unit, 'mm');
    assert.ok(p.label && !p.label.includes('_'), `${p.name} has a plain-word label`);
    assert.ok(p.help && p.help.length > 10, `${p.name} has help`);
    if (p.derived) {
      assert.equal(typeof p.compute, 'function');
      assert.equal(typeof p.formula, 'string');
      assert.ok(!(p.name in d), `${p.name} is derived, so not in defaults()`);
      assert.ok(Math.abs(p.default - values[p.name]) < 1e-9);
    } else {
      assert.equal(d[p.name], p.default);
      assert.ok(p.min < p.default && p.default < p.max, `${p.name} default inside its range`);
      assert.ok(p.step === 0.1 || p.step === 0.05, `${p.name} step`);
    }
  }
  // Fusion favourites are normal fields, the rest are advanced.
  const advanced = PARAMS.filter((p) => p.advanced).map((p) => p.name).sort();
  assert.deepEqual(advanced, ['cb_top', 'end_length', 'peg_flat', 'screw2_x', 'screw_z']);
});

test('parameters: resolve() errors and warnings', () => {
  const errs = (input) => resolve(input).errors.map((e) => e.name);
  const warns = (input) => resolve(input).warnings.map((e) => e.name);
  assert.deepEqual(errs({ mount_length: 'abc' }), ['mount_length']);
  assert.deepEqual(errs({ mount_length: 400 }), ['mount_length']);
  assert.deepEqual(errs({ mount_length: '93 mm' }), []);
  assert.deepEqual(errs({ leg_tip_r: 1.2 }), ['leg_tip_r']); // leg_tip_r >= leg_tip_w / 2
  assert.ok(errs({ peg_spacing: 88 }).includes('peg_spacing')); // peg heads past the ends
  assert.deepEqual(errs({ plate_thick: 2, hinge_notch_d: 2 }), ['hinge_notch_d']); // notch deeper than the plate
  assert.ok(errs({ screw1_x: 4 }).length > 0); // holes through the ends / into the pegs
  assert.ok(errs({ screw1_x: 40 }).includes('mount_length')); // inner holes overlap
  assert.deepEqual(errs({ bar_height: 13 }), ['bar_height']);
  // The printer holds a 0.2 mm gap (owner, 2026-12-18): no warning down to 0.2, refused below it.
  assert.deepEqual(warns({ hinge_gap: 0.2 }), []);
  assert.deepEqual(warns({ hinge_gap: 0.5 }), []);
  assert.deepEqual(errs({ hinge_gap: 0.2 }), []);
  assert.deepEqual(errs({ hinge_gap: 0.15 }), ['hinge_gap']);
  assert.deepEqual(warns({ hinge_t: 0.3 }), ['hinge_t']); // groove web 0.15 < HINGE_MIN 0.2
  assert.deepEqual(warns({ cb_floor: 0.5 }), ['cb_floor', 'hinge_notch_d']); // thin floor, roof near the pocket
  // Derived values in the input are ignored.
  assert.equal(resolve({ leg_top_b: 10 }).values.leg_top_b, 24.95);
});

test('parameters: wing B legs follow the pegs and hinge, so both reach the same once opened', () => {
  const sets = [{}, { hinge_gap: 2.5 }, { peg_head_dia: 7.5, peg_flat: 0.5 }, { hinge_t: 0.8, hinge_notch_d: 1.1 },
    { leg_top: 40 }];
  for (const input of sets) {
    const r = openedReach(resolve(input).values);
    assert.ok(Math.abs(r.wing_a - r.wing_b) < 1e-9, `${JSON.stringify(input)}: ${r.wing_a} vs ${r.wing_b}`);
  }
});

// ---- Geometry against Fusion ------------------------------------------------------------------

test('defaults: matches the Fusion v15 fold-open body', async (t) => {
  const { values } = resolve({});
  const t0 = performance.now();
  const part = await buildMount(values);
  const ms = performance.now() - t0;
  const t1 = performance.now();
  await buildMount(values);
  const warmMs = performance.now() - t1;
  t.diagnostic(`build ${ms.toFixed(0)} ms (first, incl. WebAssembly load), ${warmMs.toFixed(0)} ms warm; `
    + `${part.triangleCount} triangles`);
  assert.ok(warmMs < 1000, 'builds in well under a second');
  assert.ok(part.triangleCount < 60000);

  const props = REPORT.bodies['fold-open'].props;
  assertBbox(t, part.bbox, props, 'defaults');
  assertBbox(t, bboxOf(part.positions), props, 'defaults (Float32 vertices)');

  const dv = part.volume - props.volume_mm3;
  t.diagnostic(`volume ${part.volume.toFixed(5)} mm3, Fusion B-rep ${props.volume_mm3.toFixed(5)}, delta ${dv.toExponential(2)} mm3`);
  assert.ok(Math.abs(dv) <= VOLUME_TOL, `volume delta ${dv}`);

  const topo = assertSolid(part, 'defaults');
  t.diagnostic(`closed manifold, ${topo.pieces} piece, ${topo.vertices} vertices`);

  const fusion = readStl(fs.readFileSync(FUSION_STL));
  const mine = { positions: part.positions, indices: part.indices };
  const a = vertexToSurface(mine, fusion);
  const b = vertexToSurface(fusion, mine);
  t.diagnostic(`max distance, our vertices to Fusion's surface ${a.max.toFixed(5)} mm at [${a.at.map(r5)}]; `
    + `Fusion's vertices to ours ${b.max.toFixed(5)} mm at [${b.at.map(r5)}]`);
  assert.ok(a.max < SURFACE_TOL, `our vertices to Fusion: ${a.max}`);
  assert.ok(b.max < SURFACE_TOL, `Fusion vertices to ours: ${b.max}`);

  assertHinge(t, values, REPORT.bodies.hinge_mm, REPORT.bodies.opened_reach_mm, 'defaults');
});

test('flex: Fusion\'s second parameter set builds and matches', async (t) => {
  const flex = REPORT.flex;
  const input = Object.fromEntries(flex.changes.map(([name, expr]) => [name, parseFloat(expr)]));
  const { values, errors } = resolve(input);
  assert.deepEqual(errors, []);
  const part = await buildMount(values);
  assertSolid(part, 'flex');
  const props = flex.bodies['fold-open'] && flex.bodies['fold-open'].props;
  if (props) {
    assertBbox(t, part.bbox, props, 'flex');
    const dv = part.volume - props.volume_mm3;
    t.diagnostic(`flex volume ${part.volume.toFixed(5)} mm3, Fusion ${props.volume_mm3.toFixed(5)}, delta ${dv.toExponential(2)} mm3`);
    assert.ok(Math.abs(dv) <= VOLUME_TOL, `flex volume delta ${dv}`);
  }
  assertHinge(t, values, flex.bodies.hinge_mm, flex.bodies.opened_reach_mm, 'flex');
});

test('builds are deterministic', async () => {
  const a = await buildMount(resolve({ hinge_gap: 1.5 }).values);
  const b = await buildMount(resolve({ hinge_gap: 1.5 }).values);
  assert.deepEqual(Buffer.from(a.positions.buffer), Buffer.from(b.positions.buffer));
  assert.deepEqual(Buffer.from(a.indices.buffer), Buffer.from(b.indices.buffer));
  assert.equal(a.volume, b.volume);
});

test('buildMount refuses sizes that resolve() rejects', async () => {
  await assert.rejects(buildMount({ leg_tip_r: 1.2 }), /leg_tip_r/);
});

// ---- Parameter sweep --------------------------------------------------------------------------

test('sweep: every parameter at its min and max either is rejected or builds one solid', async (t) => {
  let built = 0;
  let rejected = 0;
  let maxTris = 0;
  const rejectedCases = [];
  for (const p of PARAMS.filter((q) => !q.derived)) {
    for (const value of [p.min, p.max]) {
      const label = `${p.name}=${value}`;
      const r = resolve({ [p.name]: value });
      if (r.errors.length) {
        rejected++;
        rejectedCases.push(label);
        for (const e of r.errors) {
          assert.ok(PARAMS.some((q) => q.name === e.name), `${label}: error names a parameter`);
          assert.ok(e.message.length > 0);
        }
        continue;
      }
      const part = await buildMount(r.values);
      assertSolid(part, label);
      maxTris = Math.max(maxTris, part.triangleCount);
      built++;
    }
  }
  t.diagnostic(`${built} built as one closed solid (up to ${maxTris} triangles), ${rejected} rejected by resolve(): `
    + rejectedCases.join(', '));
  assert.equal(built + rejected, PARAMS.filter((q) => !q.derived).length * 2);
});

test('manifold-3d loads from app.asar.unpacked in the packaged app', () => {
  // The app's own node_modules, mapped out of the asar archive, with no package lookup.
  const dir = path.join(path.sep, 'opt', 'x', 'resources', 'app.asar', 'app', 'core');
  const direct = manifoldEntry({ dir, exists: () => true, resolveFile: () => assert.fail('no package lookup') });
  assert.equal(direct, path.join(path.sep, 'opt', 'x', 'resources', 'app.asar.unpacked', 'node_modules', 'manifold-3d', 'manifold.js'));
  // Windows paths through the require.resolve fallback.
  const win = manifoldEntry({ dir, exists: () => false,
    resolveFile: () => 'C:\\Users\\someone\\AppData\\Local\\Temp\\x\\resources\\app.asar\\node_modules\\manifold-3d\\manifold.js' });
  assert.equal(win, 'C:\\Users\\someone\\AppData\\Local\\Temp\\x\\resources\\app.asar.unpacked\\node_modules\\manifold-3d\\manifold.js');
  // From source: the real file, unchanged.
  const fromSource = manifoldEntry();
  assert.ok(fs.existsSync(fromSource) && !fromSource.includes('app.asar'), fromSource);
});
