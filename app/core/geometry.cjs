'use strict';
/*
 * Geometry of the fold-open Ruckus mount: a JavaScript port of the fold-open body built by the
 * Fusion 360 script RuckusMount_v11_Fusion.py (v15), using manifold-3d.
 *
 * Print frame (same as Fusion's model): X runs along the mount, Y is the wall normal (wing A's wall
 * face at Y = 0, its access-point face at Y = plate_thick; wing B stands behind it from
 * Y = -hinge_gap to -(hinge_gap + plate_thick)), Z is up with the bed at Z = 0.
 *
 * The part is built from 2D profiles with every fillet and round worked out as an exact arc:
 *   - each wing's side profile in X-Z (end blocks, bar, legs, all their rounds, minus the
 *     teardrop screw holes), extruded along Y;
 *   - pan-head pockets (teardrops with a flat top) and 90 deg countersink cones cut along Y;
 *   - pegs (circles with a flat underside) extruded along Y on wing A only;
 *   - the hinge notch (45 deg roof), the hinge band and the V-grooves drawn in Y-Z and
 *     extruded along X.
 * Wing B is wing A's core turned 180 deg about the upright line at X = mount_length / 2,
 * Y = -hinge_gap / 2 (so its countersunk and pan-head holes swap ends), with no pegs and legs cut
 * at leg_top_b. Arcs are split into chords no further than CHORD_TOL from the true arc, with the
 * inner points pushed out so that every arc keeps its exact area: extruded volumes then match the
 * true solid's.
 */

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { resolve } = require('./params.cjs');

// Chord sag that sets how many chords each arc gets (mm). With the area-keeping offset below, the
// mesh stays within about 2/3 of this of the true surface (0.0027 mm), well inside Fusion's own
// STL error (about 0.015 mm), so the two-way distance to Fusion's export stays under 0.02 mm.
const CHORD_TOL = 0.004;
const MIN_SEGMENTS = 48; // at least this many chords on a full circle
const CHECK_TOL = 0.02; // coarser arcs for the clearance checks in resolve()
const PI = Math.PI;

// ---- 2D helpers -------------------------------------------------------------------------------

function segmentCount(r, sweep, tol) {
  const byTol = r > tol ? 2 * Math.acos(1 - tol / r) : PI / 2;
  const step = Math.min(byTol, (2 * PI) / MIN_SEGMENTS);
  return Math.max(2, Math.ceil(Math.abs(sweep) / step - 1e-9));
}

// Radius for the inner points of an arc split into n chords of angle th whose two end points stay
// on the circle (radius r), such that the polygon has exactly the arc's area.
function innerRadius(r, n, th) {
  const s = Math.sin(th);
  if (n === 2) return (r * th) / s;
  const a = (n - 2) * s;
  const b = 2 * r * s;
  const c = -r * r * n * th;
  return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
}

// Append an arc from angle a0 to a1 (radians; a1 < a0 runs clockwise), both end points included.
function pushArc(out, cx, cz, r, a0, a1, tol) {
  const sweep = a1 - a0;
  out.push([cx + r * Math.cos(a0), cz + r * Math.sin(a0)]);
  if (Math.abs(sweep) < 1e-12 || r <= 0) return out;
  const n = segmentCount(r, sweep, tol);
  const rho = innerRadius(r, n, Math.abs(sweep) / n);
  for (let i = 1; i < n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push([cx + rho * Math.cos(a), cz + rho * Math.sin(a)]);
  }
  out.push([cx + r * Math.cos(a1), cz + r * Math.sin(a1)]);
  return out;
}

// Full circle, counter-clockwise, with the exact area of the true circle.
function circle(cx, cz, r, tol) {
  let n = Math.max(MIN_SEGMENTS, segmentCount(r, 2 * PI, tol));
  n = Math.ceil(n / 4) * 4;
  const th = (2 * PI) / n;
  const rho = r * Math.sqrt(th / Math.sin(th));
  const out = [];
  for (let i = 0; i < n; i++) out.push([cx + rho * Math.cos(i * th), cz + rho * Math.sin(i * th)]);
  return out;
}

function signedArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j][0] - poly[i][0]) * (poly[j][1] + poly[i][1]);
  }
  return a / 2;
}

// Drop repeated points (and a closing repeat) and make the polygon counter-clockwise.
function clean(poly) {
  const out = [];
  for (const p of poly) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9) out.push(p);
  }
  while (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9) break;
    out.pop();
  }
  if (signedArea(out) < 0) out.reverse();
  return out;
}

function segPointDist(p, a, b) {
  const ax = b[0] - a[0];
  const ay = b[1] - a[1];
  const l2 = ax * ax + ay * ay;
  const s = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ax + (p[1] - a[1]) * ay) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - s * ax, p[1] - a[1] - s * ay);
}

function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function boundsOf(poly) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of poly) {
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return b;
}

// Smallest distance between the boundaries of two closed polygons (A small, B large).
function boundaryDistance(A, B) {
  let best = Infinity;
  const a = boundsOf(A);
  // Each B segment, skipped when its box is already further from A's box than the best so far.
  const far = (p, q) => {
    const dx = Math.max(a[0] - Math.max(p[0], q[0]), Math.min(p[0], q[0]) - a[2], 0);
    const dy = Math.max(a[1] - Math.max(p[1], q[1]), Math.min(p[1], q[1]) - a[3], 0);
    return Math.hypot(dx, dy) >= best;
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0, j = B.length - 1; i < B.length; j = i++) {
      if (far(B[j], B[i])) continue;
      if (pass === 0) {
        for (const p of A) best = Math.min(best, segPointDist(p, B[j], B[i]));
      } else {
        for (let m = 0, n = A.length - 1; m < A.length; n = m++) {
          best = Math.min(best, segPointDist(B[i], A[n], A[m]));
        }
      }
    }
  }
  return best;
}

// ---- Layout: every size and position the part is made of, from the parameter values ----------

function layout(v) {
  const L = v.mount_length;
  const H = v.end_height;
  const bh = v.bar_height;
  const le = v.end_length;
  const rb = v.bar_fillet_r;
  const rs = v.shoulder_r;
  const pegX = [(L - v.peg_spacing) / 2, (L + v.peg_spacing) / 2]; // PEG_X in the Fusion script
  const c0 = pegX[0];
  const zb = H - 4; // leg roots, 4 mm down inside the end blocks
  const zt = v.leg_top;
  const ztb = v.leg_top_b;
  const rw = v.leg_root_w;
  const tw = v.leg_tip_w;
  const rl = v.leg_fillet_r;
  const rc = v.leg_corner_r;
  const rt = v.leg_tip_r;
  const tanT = (rw - tw) / 2 / (zt - zb); // lean of each leg flank
  const T = Math.atan(tanT);
  const cosT = Math.cos(T);
  const sinT = Math.sin(T);
  // Leg root fillet centres (Z = H + rl): outer = beside the mount end, inner = toward the bar.
  const xr = c0 - rw / 2 + (H + rl - zb) * tanT - rl / cosT;
  const xi = c0 + rw / 2 - (H + rl - zb) * tanT + rl / cosT;
  // Outer corner round: on the flat beside the leg, or rolled onto the outer root fillet.
  let corner;
  if (rc <= xr) {
    corner = { rolls: false, zc: H - rc, end: PI / 2, rootStart: -PI / 2 };
  } else {
    const q = (rc + rl) ** 2 - (rc - xr) ** 2;
    const zc = H + rl - Math.sqrt(Math.max(q, 0));
    corner = { rolls: true, zc, end: Math.atan2(H + rl - zc, xr - rc), rootStart: Math.atan2(zc - H - rl, rc - xr) };
  }
  // Shoulder round: on the straight step, or rolled onto the bar fillet.
  const gap = (H - rs) - (bh + rb);
  let shoulder;
  if (gap >= 0) {
    shoulder = { rolls: false, xs: le - rs, end: 0 };
  } else {
    const xs = le + rb - Math.sqrt(Math.max((rs + rb) ** 2 - gap ** 2, 0));
    shoulder = { rolls: true, xs, end: Math.atan2(bh + rb - (H - rs), le + rb - xs) };
  }
  // Leg tips: wing A at leg_top; wing B cut lower at leg_top_b, where the leg is wider.
  const wb = rw - ((rw - tw) * (ztb - zb)) / (zt - zb);
  const legs = {
    A: { top: zt, width: tw, dx: tw / 2 + rt * tanT - rt / cosT },
    B: { top: ztb, width: wb, dx: wb / 2 + rt * tanT - rt / cosT },
  };
  return {
    v, L, H, bh, le, rb, rs, pegX, zb, zt, ztb, rw, tw, rl, rc, rt, tanT, T, cosT, sinT,
    xr, xi, corner, shoulder, legs,
    t: v.plate_thick,
    pz: v.peg_head_dia / 2 - v.peg_flat, // peg axis height
    holeX: [v.screw1_x, v.screw2_x, L - v.screw2_x, L - v.screw1_x],
    pocketX: [v.screw1_x, L - v.screw2_x], // pan-head pockets on wing A
    cskX: [v.screw2_x, L - v.screw1_x], // countersinks on wing A
  };
}

// Wing side profile in X-Z (counter-clockwise), with the legs of wing 'A' or 'B'.
function outline(lay, wing, tol) {
  const { L, H, bh, le, rb, rs, rl, rc, rt, T, xr, xi, corner, shoulder } = lay;
  const c0 = lay.pegX[0];
  const leg = lay.legs[wing];
  const P = [[0, 0]];
  // Up the end face, then the outer corner round (centre (rc, zc)), clockwise.
  pushArc(P, rc, corner.zc, rc, PI, corner.end, tol);
  // Outer leg-root fillet (concave), up to the leg's outer flank.
  pushArc(P, xr, H + rl, rl, corner.rootStart, -T, tol);
  // Up the flank to the tip rounds and across the tip.
  pushArc(P, c0 - leg.dx, leg.top - rt, rt, PI - T, PI / 2, tol);
  pushArc(P, c0 + leg.dx, leg.top - rt, rt, PI / 2, T, tol);
  // Down the inner flank to the inner root fillet, onto the top of the end block.
  pushArc(P, xi, H + rl, rl, PI + T, 1.5 * PI, tol);
  // Along the top to the shoulder round, then the bar fillet down onto the bar.
  if (shoulder.rolls) {
    pushArc(P, shoulder.xs, H - rs, rs, PI / 2, shoulder.end, tol);
    pushArc(P, le + rb, bh + rb, rb, shoulder.end + PI, 1.5 * PI, tol);
  } else {
    pushArc(P, le - rs, H - rs, rs, PI / 2, 0, tol);
    pushArc(P, le + rb, bh + rb, rb, PI, 1.5 * PI, tol);
  }
  // The other half is the mirror image about X = L / 2.
  const right = P.slice().reverse().map(([x, z]) => [L - x, z]);
  return clean(P.concat(right));
}

// Teardrop with its tip pointing up (45 deg sides); with topZ its tip is cut flat at that height.
function teardrop(cx, cz, r, topZ, tol) {
  const P = [];
  pushArc(P, cx, cz, r, PI / 4, PI / 4 - 1.5 * PI, tol); // from 45 deg clockwise under to 135 deg
  const tipZ = cz + r * Math.SQRT2;
  if (topZ == null || topZ >= tipZ) {
    P.push([cx, tipZ]);
  } else {
    const w = tipZ - topZ;
    P.push([cx - w, topZ], [cx + w, topZ]);
  }
  return clean(P);
}

// Peg cross-section: a circle with the part below the bed (Z < 0) cut off flat.
function pegProfile(cx, cz, r, tol) {
  if (cz - r >= 0) return circle(cx, cz, r, tol);
  const a = Math.asin(Math.max(-1, -cz / r)); // where the circle crosses Z = 0, right side
  return clean(pushArc([], cx, cz, r, a, PI - a, tol));
}

// ---- Clearance checks used by params.resolve() -----------------------------------------------

function fmt(x) {
  return String(Math.round(x * 100) / 100);
}

/**
 * Sizes that cannot be built together (errors) or are risky (warnings), beyond the per-value
 * ranges. `v` holds every parameter, derived ones included, each within its range.
 */
function checkLayout(v) {
  const errors = [];
  const warnings = [];
  const err = (name, message) => errors.push({ name, message });
  const warn = (name, message) => warnings.push({ name, message });
  const L = v.mount_length;
  const H = v.end_height;
  const bh = v.bar_height;
  const t = v.plate_thick;
  const rh = v.peg_head_dia / 2;
  const rn = v.peg_shaft_dia / 2;
  const rsh = v.screw_hole_dia / 2;
  const R = v.csk_dia / 2;
  const rcb = v.cb_dia / 2;
  const sz = v.screw_z;
  const d = v.hinge_notch_d;
  const h = v.hinge_notch_h;
  const c = v.hinge_relief;

  // The basic outline first: the rest is measured on it.
  if (bh >= H - 1e-9) {
    err('bar_height', `The bar (${fmt(bh)} mm) must be lower than the end blocks (${fmt(H)} mm).`);
  }
  if (v.leg_top <= H + 1e-9) {
    err('leg_top', `The leg tips (${fmt(v.leg_top)} mm) must be higher than the end blocks (${fmt(H)} mm).`);
  }
  if (v.leg_tip_w > v.leg_root_w + 1e-9) {
    err('leg_tip_w', 'The legs must not be wider at the tip than at the root.');
  }
  if (v.peg_shaft_dia >= v.peg_head_dia - 1e-9) {
    err('peg_shaft_dia', 'The peg neck must be narrower than the peg head.');
  }
  if (v.peg_flat >= rh / 2) {
    err('peg_flat', `The flat under the peg heads must be under a quarter of the head diameter (${fmt(rh / 2)} mm).`);
  }
  if (rsh >= R - 1e-9) err('csk_dia', 'The countersink must be wider than the screw hole.');
  if (rsh >= rcb - 1e-9) err('cb_dia', 'The pan-head pockets must be wider than the screw hole.');
  if (v.cb_top >= sz + rcb * Math.SQRT2 - 0.01) {
    err('cb_dia', 'The pan-head pockets are too small for their flat top (0.6 mm above the circle).');
  }
  if (t - v.cb_floor < 0.2) {
    err('cb_floor', `The plastic under the pan-head pockets must be at least 0.2 mm thinner than the plate (${fmt(t)} mm).`);
  }
  if (d + c >= t - 1e-9) {
    err('hinge_notch_d', `The notch and the bend groove under it (${fmt(d + c)} mm together) must be shallower than the plate (${fmt(t)} mm).`);
  }
  if (h + d >= bh - 1e-9) {
    err('hinge_notch_h', `The notch roof (${fmt(h + d)} mm high at the wall face) must stay below the top of the bar (${fmt(bh)} mm).`);
  }
  if (errors.length) return { errors, warnings };

  const lay = layout(v);
  const { rb, le, rl, rt, sinT, xr, xi, corner, shoulder, legs } = lay;
  const c0 = lay.pegX[0];
  if (rb >= H - bh - 0.05) {
    err('bar_fillet_r', `The bar fillet must be smaller than the ${fmt(H - bh)} mm step from the bar up to the end blocks.`);
  }
  if (L - 2 * le - 2 * rb < 0.1) {
    err('mount_length', `The mount is too short for its end blocks (${fmt(le)} mm each, set by the screw holes) `
      + `and bar fillets: it needs to be at least ${fmt(2 * le + 2 * rb + 0.1)} mm.`);
  }
  if (c0 - rh < 0) {
    err('peg_spacing', `The peg heads stick out past the ends: the peg spacing plus the head diameter `
      + `(${fmt(v.peg_spacing + 2 * rh)} mm) must not exceed the mount length (${fmt(L)} mm).`);
  }
  if (c0 - v.leg_root_w / 2 < 0) {
    err('leg_root_w', 'The legs stick out past the ends of the mount: move the pegs in or make the legs narrower.');
  } else if (xr < 0.05) {
    err('leg_fillet_r', 'The legs are too close to the ends of the mount for their root fillets: make the '
      + 'root fillet or the legs smaller, or move the pegs in.');
  } else if (corner.rolls && corner.rootStart > -lay.T - 1e-6) {
    err('leg_corner_r', 'The outer corner round is too big: it would run up onto the leg.');
  } else if (corner.zc < 0.5) {
    err('leg_corner_r', 'The outer corner round is too big for the end block.');
  }
  if (c0 + v.leg_root_w / 2 > le) {
    err('peg_spacing', 'The legs (one over each peg) must stand on the end blocks: the pegs are too far in.');
  } else if (shoulder.xs - xi < 0.05) {
    err('shoulder_r', 'The shoulder round runs into the leg root fillet: make the shoulder round or the '
      + 'leg root fillet smaller.');
  }
  if (v.leg_tip_r >= v.leg_tip_w / 2 - 1e-9 || legs.A.dx <= 1e-3) {
    err('leg_tip_r', `The leg tip round must be under half the leg tip width (${fmt(v.leg_tip_w / 2)} mm).`);
  }
  const rootTop = H + rl - rl * sinT; // where the root fillets meet the flanks
  const tipLow = (top) => top - rt + rt * sinT; // where the tip rounds meet the flanks
  if (tipLow(legs.A.top) - rootTop < 0.1) {
    err('leg_top', 'The legs are too short for their root fillets and tip rounds.');
  } else if (tipLow(legs.B.top) - rootTop < 0.1) {
    err('leg_top', `Wing B's legs come out too short (${fmt(legs.B.top)} mm) for their root fillets and `
      + 'tip rounds: make the legs taller.');
  } else if (legs.B.top > tipLow(legs.A.top) - 0.1) {
    err('hinge_t', `Wing B's legs (${fmt(legs.B.top)} mm) would not be shorter than wing A's: the hinge `
      + 'band is too thick for the pegs and notches.');
  }
  if (errors.length === 0 && v.mount_length - 2 * v.screw2_x < R + rcb + 0.1) {
    err('mount_length', 'The inner screw holes of the two ends run into each other.');
  }
  if (errors.length) return { errors, warnings };

  // Screw holes against the outline, the pegs and the bed. Wing B has the hole types swapped, so
  // every hole position gets both shapes: the pan-head pocket and the countersink.
  const out = outline(lay, 'A', CHECK_TOL);
  let thinnest = Infinity;
  let thinName = 'screw1_x';
  for (const x of lay.holeX) {
    const shapes = [
      { name: 'cb_dia', what: 'pan-head pockets', poly: teardrop(x, sz, rcb, v.cb_top, CHECK_TOL) },
      { name: 'csk_dia', what: 'countersinks', poly: circle(x, sz, R, CHECK_TOL) },
      { name: 'screw_hole_dia', what: 'screw holes', poly: teardrop(x, sz, rsh, null, CHECK_TOL) },
    ];
    for (const s of shapes) {
      const outside = s.poly.filter((p) => !pointInPolygon(p, out));
      if (outside.length) {
        let msg;
        let name;
        if (outside.some((p) => p[1] < 0)) {
          name = 'screw_z';
          msg = `The ${s.what} break out through the bottom of the mount: raise the screw holes or make the ${s.what} smaller.`;
        } else if (outside.some((p) => p[0] < 0 || p[0] > L)) {
          name = 'screw1_x';
          msg = `The ${s.what} break out through the ends of the mount: move the screw holes further in or make the ${s.what} smaller.`;
        } else {
          name = 'screw_z';
          msg = `The ${s.what} break out through the top of the mount: lower the screw holes or make the ${s.what} smaller.`;
        }
        err(name, msg);
        return { errors, warnings };
      }
      const gapToEdge = boundaryDistance(s.poly, out);
      if (gapToEdge < thinnest) {
        thinnest = gapToEdge;
        thinName = s.name;
      }
    }
  }
  if (thinnest < 0.8) {
    warn(thinName, `Only ${fmt(thinnest)} mm of plastic between a screw hole and the edge of the mount; `
      + '0.8 mm or more is safer.');
  }
  // The hinge notch (Y <= hinge_notch_d, under its 45 deg roof) must not open into a pan-head pocket
  // or a countersink. (Screw holes are covered by the hinge check "roof below the screw holes".)
  const cbf = v.cb_floor;
  const pocketHit = cbf < d && sz - rcb < h + d - cbf;
  // The cone's lowest edge, z = sz - (y - (t - R)), and the roof, z = h + d - y, are parallel.
  const coneHit = Math.max(0, t - R) < d && sz + t - R < h + d;
  if (pocketHit || coneHit) {
    warn('hinge_notch_d', `The hinge notch cuts into the ${pocketHit ? 'pan-head pockets' : 'countersinks'}: `
      + 'make the notch shallower or lower, or leave more plastic under the pockets.');
  }
  // Pegs: no hole cutter may reach a peg. The cutters run a little past the access-point face, as in
  // Fusion (pockets by cb_floor, countersink cones 0.5 mm, screw holes 1 mm), so they must clear the
  // peg neck, and the head too if they reach past the neck.
  for (const px of lay.pegX) {
    const centre = [px, lay.pz];
    for (const x of lay.holeX) {
      const cutters = [
        { reach: v.cb_floor, poly: teardrop(x, sz, rcb, v.cb_top, CHECK_TOL) },
        { reach: 0.5, poly: circle(x, sz, R + 0.5, CHECK_TOL) },
        { reach: 1, poly: teardrop(x, sz, rsh, null, CHECK_TOL) },
      ];
      for (const { reach, poly: s } of cutters) {
        const pegR = reach >= v.peg_neck_len ? rh : rn;
        let gapToPeg = Infinity;
        for (let i = 0, j = s.length - 1; i < s.length; j = i++) {
          gapToPeg = Math.min(gapToPeg, segPointDist(centre, s[j], s[i]));
        }
        if (pointInPolygon(centre, s) || gapToPeg < pegR) {
          err('screw1_x', 'The screw holes run into the pegs: move the outer screw holes or change the peg '
            + 'spacing so that they clear each other.');
          return { errors, warnings };
        }
      }
    }
    const neck = pegProfile(px, lay.pz, rn, CHECK_TOL);
    if (!neck.every((p) => pointInPolygon(p, out) || p[1] < 1e-6)) {
      err('peg_spacing', 'The peg necks hang off the edge of the plate.');
      return { errors, warnings };
    }
  }
  if (v.cb_floor < 0.6) {
    warn('cb_floor', `Only ${fmt(v.cb_floor)} mm of plastic under the pan-head pockets; 0.6 mm or more is safer.`);
  }
  return { errors, warnings };
}

// ---- manifold-3d ------------------------------------------------------------------------------

// Where manifold-3d's ES module really is on disk. The packaged app keeps the package outside the
// asar archive (build.asarUnpack), and Node's package lookup cannot always follow Electron's asar
// redirect: on a Windows PC `import('manifold-3d')` failed with "Cannot find package
// ...app.asar\node_modules\manifold-3d\index.js". So take the file from the app's own node_modules
// (app/core/../../node_modules), point it at app.asar.unpacked and import that plain file by URL.
// No package.json is read on the way; require.resolve is only a fallback for unusual layouts.
const unpackedPath = (file) => file.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
function manifoldEntry({
  dir = __dirname,
  exists = fs.existsSync,
  resolveFile = (id) => require.resolve(id),
} = {}) {
  const direct = unpackedPath(path.join(dir, '..', '..', 'node_modules', 'manifold-3d', 'manifold.js'));
  if (exists(direct)) return direct;
  return unpackedPath(resolveFile('manifold-3d/manifold.js'));
}

let wasmPromise = null;
function loadManifold() {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const Module = (await import(pathToFileURL(manifoldEntry()).href)).default;
      const wasm = await Module();
      wasm.setup();
      return wasm;
    })();
    wasmPromise.catch(() => { wasmPromise = null; });
  }
  return wasmPromise;
}

// Column-major 4x4 matrices (manifold-3d's Mat4).
// Profile drawn in (u, v) = (X, Z), extruded along w: X = u + dx, Y = y1 - w, Z = v + dz.
const alongY = (y1, dx = 0, dz = 0) => [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, dx, y1, dz, 1];
// Profile drawn in (u, v) = (Y, Z), extruded along w: X = w + x0, Y = u, Z = v.
const alongX = (x0) => [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, x0, 0, 0, 1];

/**
 * Build the fold-open mount.
 * @param {object} values parameter values (resolve(...).values, or a partial input)
 * @returns {Promise<{positions: Float32Array, indices: Uint32Array, bbox: {min: number[], max: number[]},
 *   volume: number, triangleCount: number, manifold: true}>}
 */
async function buildMount(values) {
  const r = resolve(values);
  if (r.errors.length) {
    throw new Error(`The mount cannot be built with these sizes: ${r.errors.map((e) => `${e.name}: ${e.message}`).join(' ')}`);
  }
  const v = r.values;
  const wasm = await loadManifold();
  const { Manifold, CrossSection } = wasm;
  const owned = [];
  const k = (o) => { owned.push(o); return o; };
  try {
    const lay = layout(v);
    const tol = CHORD_TOL;
    const { L, t, pz } = lay;
    const g = v.hinge_gap;
    const d = v.hinge_notch_d;
    const h = v.hinge_notch_h;
    const c = v.hinge_relief;
    const ht = v.hinge_t;
    const sz = v.screw_z;
    const R = v.csk_dia / 2;
    const section = (polys) => k(new CrossSection(polys));
    const extrudeY = (cs, y0, y1, dx, dz) => k(k(cs.extrude(y1 - y0)).transform(alongY(y1, dx, dz)));
    const extrudeX = (cs, x0, x1) => k(k(cs.extrude(x1 - x0)).transform(alongX(x0)));

    // Wing core (in wing A's frame): side profile minus the through screw holes, extruded across
    // the plate, minus the pan-head pockets, the countersinks and the hinge notch.
    const screwHoles = section(lay.holeX.map((x) => teardrop(x, sz, v.screw_hole_dia / 2, null, tol)));
    const plate = (wing) => extrudeY(k(section([outline(lay, wing, tol)]).subtract(screwHoles)), 0, t);
    // Pockets: cut from cb_floor, plate_thick deep (as in Fusion, past the access-point face).
    const pockets = extrudeY(section(lay.pocketX.map((x) => teardrop(x, sz, v.cb_dia / 2, v.cb_top, tol))),
      v.cb_floor, v.cb_floor + t);
    // Countersinks: 90 deg cones with the tip on the hole axis at Y = t - R, R + 0.5 wide at Y = t + 0.5.
    const coneBase = section([circle(0, 0, R + 0.5, tol)]);
    const cones = lay.cskX.map((x) => k(k(coneBase.extrude(R + 0.5, 0, 0, [0, 0])).transform(alongY(t + 0.5, x, sz))));
    // Hinge notch along the wall-side bottom edge: deep wall hinge_notch_d in, hinge_notch_h high,
    // roof rising at 45 deg to the wall face.
    const notch = extrudeX(section([[[-1, -1], [d, -1], [d, h], [-1, h + d + 1]]]), -1, L + 1);
    const cutters = k(Manifold.union([pockets, ...cones, notch]));
    const coreA = k(plate('A').subtract(cutters));
    const coreB = k(plate('B').subtract(cutters));

    // Pegs on wing A: necks from inside the plate (clear of the notch) into the heads, heads with
    // their underside cut flat on the bed.
    const neckY0 = (d + t) / 2;
    const necks = extrudeY(section(lay.pegX.map((x) => pegProfile(x, pz, v.peg_shaft_dia / 2, tol))),
      neckY0, t + v.peg_neck_len + v.peg_head_len / 2);
    const heads = extrudeY(section(lay.pegX.map((x) => pegProfile(x, pz, v.peg_head_dia / 2, tol))),
      t + v.peg_neck_len, t + v.peg_neck_len + v.peg_head_len);
    const wingA = k(Manifold.union([coreA, necks, heads]));

    // Wing B: the core turned 180 deg about the upright line X = L/2, Y = -hinge_gap/2.
    const wingB = k(coreB.transform([-1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, L, -g, 0, 1]));

    // Hinge band on the bed from notch to notch, then a 90 deg V-groove under it at each bend line.
    const band = extrudeX(section([[[-(g + d), 0], [d, 0], [d, ht], [-(g + d), ht]]]), 0, L);
    const groove = (yc) => [[yc - c - 1, -1], [yc + c + 1, -1], [yc, c]];
    const grooves = extrudeX(section([groove(d), groove(-(g + d))]), -1, L + 1);
    const body = k(k(Manifold.union([wingA, wingB, band])).subtract(grooves));

    const status = body.status();
    if (status !== 'NoError') throw new Error(`The mount did not build (${status}).`);
    const pieces = body.decompose();
    const pieceCount = pieces.length;
    for (const p of pieces) p.delete();
    if (pieceCount !== 1) throw new Error(`The mount came out in ${pieceCount} pieces instead of one.`);

    const mesh = body.getMesh();
    const np = mesh.numProp;
    const nv = mesh.vertProperties.length / np;
    // Weld any split vertices so that each position has one index.
    const remap = new Uint32Array(nv);
    for (let i = 0; i < nv; i++) remap[i] = i;
    if (mesh.mergeFromVert && mesh.mergeFromVert.length) {
      for (let i = 0; i < mesh.mergeFromVert.length; i++) remap[mesh.mergeFromVert[i]] = mesh.mergeToVert[i];
    }
    const used = new Int32Array(nv).fill(-1);
    let count = 0;
    const tri = mesh.triVerts;
    const indices = new Uint32Array(tri.length);
    const posList = [];
    for (let i = 0; i < tri.length; i++) {
      const src = remap[tri[i]];
      if (used[src] < 0) {
        used[src] = count++;
        posList.push(mesh.vertProperties[src * np], mesh.vertProperties[src * np + 1], mesh.vertProperties[src * np + 2]);
      }
      indices[i] = used[src];
    }
    const positions = new Float32Array(posList);
    const bb = body.boundingBox();
    return {
      positions,
      indices,
      bbox: { min: Array.from(bb.min), max: Array.from(bb.max) },
      volume: body.volume(),
      triangleCount: indices.length / 3,
      manifold: true,
    };
  } finally {
    for (const o of owned) {
      try { o.delete(); } catch { /* already freed */ }
    }
  }
}

module.exports = {
  buildMount,
  // Lower-level pieces, for checks, tests and scripts.
  layout, outline, teardrop, pegProfile, circle, checkLayout, loadManifold, manifoldEntry, CHORD_TOL,
};
