'use strict';
/*
 * Fold-open hinge checks, ported from hinge_rules(), HINGE_MIN and opened_reach() in the Fusion 360
 * build script RuckusMount_v11_Fusion.py (v15). Values are rounded to 0.001 mm like Fusion's report.
 */

// Smallest sizes the hinge needs (mm), as HINGE_MIN in the Fusion script.
const HINGE_MIN = {
  band_below_wall_face: 0.2,
  air_over_band: 0.2,
  groove_web: 0.2,
  roof_to_pan_head_pocket: 0.3,
  roof_below_screw_holes: 0.5,
};

const RULES = [
  {
    id: 'band_below_wall_face',
    label: 'Band below the wall face when opened',
    param: 'hinge_notch_d',
    help: 'Opened flat, how far the top of the hinge band sits below the wall face, so the mount '
      + 'still sits flat on the wall.',
  },
  {
    id: 'air_over_band',
    label: 'Air over the band as printed',
    param: 'hinge_notch_h',
    help: 'As printed, the gap between the top of the hinge band and the lowest edge of the notch '
      + 'roof, so the band does not fuse to the wing.',
  },
  {
    id: 'groove_web',
    label: 'Band left over each groove',
    param: 'hinge_t',
    help: 'Thickness of the band left over the tip of each V-groove: the part that bends.',
  },
  {
    id: 'roof_to_pan_head_pocket',
    label: 'Notch roof to the pan-head pockets',
    param: 'hinge_notch_d',
    help: 'Plastic between the slanted notch roof and the lowest edge of a pan-head pocket floor.',
  },
  {
    id: 'roof_below_screw_holes',
    label: 'Notch roof below the screw holes',
    param: 'hinge_notch_h',
    help: 'Plastic between the top of the notch roof, at the wall face, and the bottom of the '
      + 'screw holes.',
  },
];

const NEEDED = ['hinge_notch_d', 'hinge_notch_h', 'hinge_t', 'hinge_relief', 'cb_floor', 'screw_z',
  'cb_dia', 'screw_hole_dia', 'peg_head_dia', 'peg_flat', 'leg_top', 'leg_top_b', 'hinge_gap'];

// Accept raw input too: fill in defaults and derived values when any are missing.
function full(values) {
  if (values && NEEDED.every((k) => Number.isFinite(values[k]))) return values;
  return require('./params.cjs').resolve(values).values;
}

function round3(x) {
  return Math.round(x * 1000) / 1000;
}

// Distance from point p to the segment a-b (2D).
function segDist(p, a, b) {
  const ax = b[0] - a[0];
  const ay = b[1] - a[1];
  const s = Math.max(0, Math.min(1, ((p[0] - a[0]) * ax + (p[1] - a[1]) * ay) / (ax * ax + ay * ay)));
  return Math.hypot(p[0] - a[0] - s * ax, p[1] - a[1] - s * ay);
}

/**
 * The fold-open hinge's clearances (mm), worked out in the wing's cross-section (Y, Z). Opened
 * flat, each wing turns 90 deg about the tip of its V-groove, (hinge_notch_d, hinge_relief), so
 * its wall face comes to hinge_relief + hinge_notch_d above the bed while the band stays at hinge_t.
 * @returns {{id, label, value, min, ok, unit, help, param}[]}
 */
function hingeChecks(values) {
  const v = full(values);
  const d = v.hinge_notch_d;
  const h = v.hinge_notch_h;
  const t = v.hinge_t;
  const c = v.hinge_relief;
  const pocket = [v.cb_floor, v.screw_z - v.cb_dia / 2]; // lowest edge of a pan-head pocket floor
  const raw = {
    band_below_wall_face: c + d - t,
    air_over_band: h - t,
    groove_web: t - c,
    roof_to_pan_head_pocket: segDist(pocket, [d, h], [0, h + d]),
    roof_below_screw_holes: (v.screw_z - v.screw_hole_dia / 2) - (h + d),
  };
  return RULES.map((r) => {
    const value = round3(raw[r.id]);
    const min = HINGE_MIN[r.id];
    return {
      id: r.id, label: r.label, value, min, ok: value >= min - 1e-9, unit: 'mm', help: r.help,
      param: r.param,
    };
  });
}

/**
 * Fold-open part opened flat: how far each wing's leg tips reach from the peg axis (mm). Each wing
 * turns about the tip of the V-groove under its bend line.
 */
function openedReach(values) {
  const v = full(values);
  const pz = v.peg_head_dia / 2 - v.peg_flat;
  const c = v.hinge_relief;
  const a = v.leg_top - pz;
  const b = (pz - c) + (v.hinge_gap + 2 * v.hinge_notch_d) + (v.leg_top_b - c);
  return { wing_a: round3(a), wing_b: round3(b) };
}

module.exports = { hingeChecks, openedReach, HINGE_MIN };
