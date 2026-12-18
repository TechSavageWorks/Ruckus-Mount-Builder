'use strict';
/*
 * Parameters of the fold-open Ruckus mount.
 *
 * Every entry is a user parameter of the Fusion 360 build script RuckusMount_v11_Fusion.py (v15),
 * with the same name and default. Fusion parameters whose value is an expression (screw2_x,
 * end_length, cb_top, hinge_relief, leg_top_b) are derived entries: they carry the expression as
 * `formula` and are computed by `compute`. Fusion favourites are normal fields, the rest are
 * `advanced`. All lengths are millimetres.
 */

const GROUPS = [
  { id: 'mount', label: 'Mount' },
  { id: 'pegs', label: 'Pegs' },
  { id: 'screws', label: 'Screw holes' },
  { id: 'legs', label: 'Legs' },
  { id: 'hinge', label: 'Hinge' },
];

// Clean up floating-point noise in derived values (23.700000000000006 -> 23.7).
function tidy(x) {
  return Math.round(x * 1e9) / 1e9;
}

const PARAMS = [
  // ---- Mount ----------------------------------------------------------------------------------
  {
    name: 'mount_length', label: 'Mount length', group: 'mount', unit: 'mm', default: 93,
    min: 50, max: 250, step: 0.1,
    help: 'Overall length of the mount, end to end.',
  },
  {
    name: 'plate_thick', label: 'Plate thickness', group: 'mount', unit: 'mm', default: 4,
    min: 2, max: 10, step: 0.1,
    help: 'Thickness of each wing. It is also how far the access point stands off the wall.',
  },
  {
    name: 'end_height', label: 'End block height', group: 'mount', unit: 'mm', default: 13,
    min: 8, max: 30, step: 0.1,
    help: 'Height of the thick block at each end, as printed (the legs stand on top of it).',
  },
  {
    name: 'bar_height', label: 'Bar height', group: 'mount', unit: 'mm', default: 7,
    min: 3, max: 29, step: 0.1,
    help: 'Height of the thinner bar that joins the two end blocks.',
  },
  {
    name: 'end_length', label: 'End block length', group: 'mount', unit: 'mm', default: 0,
    step: 0.1, advanced: true, derived: true,
    formula: 'screw2_x + csk_dia / 2 + 3 mm',
    compute: (v) => v.screw2_x + v.csk_dia / 2 + 3,
    help: 'Length of each thick end block. It reaches 3 mm past the edge of the inner screw holes.',
  },
  {
    name: 'bar_fillet_r', label: 'Bar fillet radius', group: 'mount', unit: 'mm', default: 5,
    min: 0.5, max: 20, step: 0.1,
    help: 'Radius of the curve where the bar meets each end block.',
  },
  {
    name: 'shoulder_r', label: 'Shoulder round radius', group: 'mount', unit: 'mm', default: 5,
    min: 0.5, max: 20, step: 0.1,
    help: 'Round on the top edge of each step down to the bar. When it is taller than the straight '
      + 'part of the step, it rolls onto the bar fillet and the two make one S-curve.',
  },

  // ---- Pegs -----------------------------------------------------------------------------------
  {
    name: 'peg_spacing', label: 'Peg spacing', group: 'pegs', unit: 'mm', default: 84.4,
    min: 30, max: 240, step: 0.1,
    help: 'Centre-to-centre distance between the two pegs. Match the slots on the back of the '
      + 'access point.',
  },
  {
    name: 'peg_shaft_dia', label: 'Peg neck diameter', group: 'pegs', unit: 'mm', default: 4.4,
    min: 2, max: 10, step: 0.1,
    help: 'Diameter of the narrow neck of each peg, where the access point slots sit.',
  },
  {
    name: 'peg_head_dia', label: 'Peg head diameter', group: 'pegs', unit: 'mm', default: 6.7,
    min: 3, max: 14, step: 0.1,
    help: 'Diameter of the peg heads that hold the access point on.',
  },
  {
    name: 'peg_flat', label: 'Flat under the peg heads', group: 'pegs', unit: 'mm', default: 0.3,
    min: 0.05, max: 1.5, step: 0.05, advanced: true,
    help: 'How much is cut off the underside of the peg heads so they sit flat on the print bed.',
  },
  {
    name: 'peg_neck_len', label: 'Peg neck length', group: 'pegs', unit: 'mm', default: 2.3,
    min: 0.5, max: 10, step: 0.1,
    help: 'How far the peg neck stands out from the plate: the lip that the access point slots '
      + 'slide over.',
  },
  {
    name: 'peg_head_len', label: 'Peg head length', group: 'pegs', unit: 'mm', default: 3.5,
    min: 0.5, max: 10, step: 0.1,
    help: 'Length of each peg head.',
  },

  // ---- Screw holes ----------------------------------------------------------------------------
  {
    name: 'screw_hole_dia', label: 'Screw hole diameter', group: 'screws', unit: 'mm', default: 4.4,
    min: 2, max: 8, step: 0.1,
    help: 'Clearance hole for the wall screws (teardrop shaped so it prints without support).',
  },
  {
    name: 'screw_z', label: 'Screw hole height', group: 'screws', unit: 'mm', default: 5.5,
    min: 2, max: 20, step: 0.1, advanced: true,
    help: 'Height of the screw hole centres above the print bed.',
  },
  {
    name: 'csk_dia', label: 'Countersink diameter', group: 'screws', unit: 'mm', default: 8.8,
    min: 4, max: 16, step: 0.1,
    help: 'Diameter of the 90 degree countersink at the access-point face, for countersunk screws.',
  },
  {
    name: 'cb_dia', label: 'Pan-head pocket diameter', group: 'screws', unit: 'mm', default: 8.2,
    min: 4, max: 16, step: 0.1,
    help: 'Diameter of the pockets for pan-head screws.',
  },
  {
    name: 'cb_floor', label: 'Plastic under the pan-head pockets', group: 'screws', unit: 'mm',
    default: 0.8, min: 0.2, max: 8, step: 0.05,
    help: 'Material left under each pan-head pocket, on the wall side.',
  },
  {
    name: 'cb_top', label: 'Pan-head pocket top', group: 'screws', unit: 'mm', default: 0,
    step: 0.1, advanced: true, derived: true,
    formula: 'screw_z + cb_dia / 2 + 0.6 mm',
    compute: (v) => v.screw_z + v.cb_dia / 2 + 0.6,
    help: 'Height of the flat top of the teardrop-shaped pan-head pockets.',
  },
  {
    name: 'screw1_x', label: 'Outer screw holes from the ends', group: 'screws', unit: 'mm',
    default: 14, min: 3, max: 60, step: 0.1,
    help: 'Distance from each end of the mount to the outer screw holes.',
  },
  {
    name: 'screw2_x', label: 'Inner screw holes from the ends', group: 'screws', unit: 'mm',
    default: 0, step: 0.1, advanced: true, derived: true,
    formula: 'screw1_x + csk_dia / 2 + 1.2 mm + cb_dia / 2',
    compute: (v) => v.screw1_x + v.csk_dia / 2 + 1.2 + v.cb_dia / 2,
    help: 'Distance from each end to the inner screw holes, so that a countersink and the pan-head '
      + 'pocket next to it are 1.2 mm apart.',
  },

  // ---- Legs -----------------------------------------------------------------------------------
  {
    name: 'leg_top', label: 'Leg tip height', group: 'legs', unit: 'mm', default: 33.05,
    min: 15, max: 80, step: 0.05,
    help: 'Height of the support-leg tips on wing A, the wing with the pegs.',
  },
  {
    name: 'leg_root_w', label: 'Leg width at the root', group: 'legs', unit: 'mm', default: 5,
    min: 1.5, max: 15, step: 0.1,
    help: 'Width of each support leg where it meets the end block.',
  },
  {
    name: 'leg_tip_w', label: 'Leg width at the tip', group: 'legs', unit: 'mm', default: 2.4,
    min: 1, max: 15, step: 0.1,
    help: 'Width of each support leg at its tip.',
  },
  {
    name: 'leg_fillet_r', label: 'Leg root fillet radius', group: 'legs', unit: 'mm', default: 1.5,
    min: 0.2, max: 6, step: 0.1,
    help: 'Radius of the curve where each leg meets the top of the end block.',
  },
  {
    name: 'leg_corner_r', label: 'Outer corner round', group: 'legs', unit: 'mm', default: 5,
    min: 0.5, max: 15, step: 0.1,
    help: 'Round on the outer top corners beside the legs. It rolls onto the leg root fillet and '
      + 'runs smoothly into the leg.',
  },
  {
    name: 'leg_tip_r', label: 'Leg tip round', group: 'legs', unit: 'mm', default: 0.8,
    min: 0.1, max: 5, step: 0.05,
    help: 'Round on the leg tips. Keep it under half the leg tip width.',
  },
  {
    name: 'leg_top_b', label: 'Wing B leg tip height', group: 'legs', unit: 'mm', default: 0,
    step: 0.05, derived: true,
    formula: 'leg_top - 2 * (peg_head_dia / 2 - peg_flat) - hinge_gap - 2 * hinge_notch_d + 2 * hinge_relief',
    compute: (v) => v.leg_top - 2 * (v.peg_head_dia / 2 - v.peg_flat) - v.hinge_gap
      - 2 * v.hinge_notch_d + 2 * v.hinge_relief,
    help: 'Height of the leg tips on wing B, the wing without pegs. It follows the pegs and the '
      + 'hinge sizes so that, opened flat, both sets of leg tips are the same distance from the pegs.',
  },

  // ---- Hinge ----------------------------------------------------------------------------------
  {
    name: 'hinge_gap', label: 'Gap between the wings', group: 'hinge', unit: 'mm', default: 1,
    min: 0.3, max: 6, step: 0.05,
    help: 'Gap between the two wings as printed, back face to back face. Keep it 0.8 mm or more '
      + 'so they print apart.',
  },
  {
    name: 'hinge_t', label: 'Hinge band thickness', group: 'hinge', unit: 'mm', default: 0.6,
    min: 0.2, max: 2, step: 0.05,
    help: 'Thickness of the thin band on the bed that joins the two wings and folds.',
  },
  {
    name: 'hinge_notch_d', label: 'Notch depth', group: 'hinge', unit: 'mm', default: 0.8,
    min: 0.1, max: 3, step: 0.05,
    help: 'How far the notch over the hinge band cuts into each wing from its wall face. Its '
      + '45 degree roof rises this much more to the wall face; deeper runs into the pan-head pockets.',
  },
  {
    name: 'hinge_notch_h', label: 'Notch height', group: 'hinge', unit: 'mm', default: 0.9,
    min: 0.3, max: 4, step: 0.05,
    help: 'Height of the notch\'s deep wall, where its 45 degree roof starts. Keep it above the '
      + 'band thickness.',
  },
  {
    name: 'hinge_relief', label: 'Bend groove depth', group: 'hinge', unit: 'mm', default: 0,
    step: 0.05, derived: true,
    formula: 'hinge_t / 2',
    compute: (v) => v.hinge_t / 2,
    help: 'Depth of the 90 degree V-groove under the band at each bend line. The band folds about '
      + 'the groove tip.',
  },
];

const BY_NAME = Object.fromEntries(PARAMS.map((p) => [p.name, p]));
// Derived values in an order where each one only uses values computed before it.
const DERIVED_ORDER = ['screw2_x', 'end_length', 'cb_top', 'hinge_relief', 'leg_top_b'];

function defaults() {
  const out = {};
  for (const p of PARAMS) if (!p.derived) out[p.name] = p.default;
  return out;
}

function computeDerived(values) {
  for (const name of DERIVED_ORDER) values[name] = tidy(BY_NAME[name].compute(values));
  return values;
}

// Fill in the derived entries' defaults (computed from the Fusion v15 defaults).
{
  const d = computeDerived(defaults());
  for (const name of DERIVED_ORDER) BY_NAME[name].default = d[name];
}

function fmt(x) {
  return String(Math.round(x * 1000) / 1000);
}

/**
 * Resolve a (possibly partial) set of parameter values.
 * @param {object} input { name: number | numeric string }; missing values fall back to defaults,
 *   derived values in the input are ignored (they are always computed).
 * @returns {{ values: object, errors: {name, message}[], warnings: {name, message}[] }}
 */
function resolve(input) {
  const src = input && typeof input === 'object' ? input : {};
  const values = {};
  const errors = [];
  const warnings = [];
  for (const p of PARAMS) {
    if (p.derived) continue;
    const raw = src[p.name];
    if (raw === undefined || raw === null || raw === '') {
      values[p.name] = p.default;
      continue;
    }
    const text = typeof raw === 'number' ? null : String(raw).trim().replace(/\s*mm$/i, '');
    const x = text === null ? raw : text === '' ? NaN : Number(text);
    if (!Number.isFinite(x)) {
      errors.push({ name: p.name, message: `${p.label} must be a number.` });
      values[p.name] = p.default;
      continue;
    }
    values[p.name] = x;
    if (x < p.min - 1e-9 || x > p.max + 1e-9) {
      errors.push({
        name: p.name,
        message: `${p.label} must be between ${fmt(p.min)} and ${fmt(p.max)} mm (it is ${fmt(x)} mm).`,
      });
    }
  }
  computeDerived(values);

  // Sizes that only make sense together: checked once every single value is usable.
  if (errors.length === 0) {
    const geometry = require('./geometry.cjs');
    const found = geometry.checkLayout(values);
    errors.push(...found.errors);
    warnings.push(...found.warnings);
  }

  if (errors.length === 0) {
    const { hingeChecks } = require('./checks.cjs');
    for (const c of hingeChecks(values)) {
      if (!c.ok) {
        warnings.push({
          name: c.param, check: c.id,
          message: `${c.label} is ${fmt(c.value)} mm; the hinge needs at least ${fmt(c.min)} mm.`,
        });
      }
    }
  }
  if (values.hinge_gap < 0.8 - 1e-9) {
    warnings.push({
      name: 'hinge_gap',
      message: `The wings are only ${fmt(values.hinge_gap)} mm apart as printed; keep the gap 0.8 mm `
        + 'or more so they print as two wings and do not fuse.',
    });
  }
  return { values, errors, warnings };
}

module.exports = { GROUPS, PARAMS, defaults, resolve };
