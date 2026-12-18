'use strict';
/*
 * Compare the JavaScript build of the fold-open mount with an STL that Fusion 360 exported, and
 * mesh helpers that tests/geometry.test.cjs uses.
 *
 *   node scripts/compare-to-fusion.cjs [fusion.stl] [name=value ...] [--out mine.stl]
 *
 * With no STL it uses tests/fixtures/fusion_v15_fold-open.stl (Fusion v15 defaults). Prints the
 * volume, bounding box, mesh checks and the largest distance from each mesh's vertices to the other
 * mesh's surface. --out also writes this build as a binary STL.
 */

const fs = require('node:fs');
const path = require('node:path');

// ---- STL --------------------------------------------------------------------------------------

/** Read a binary STL into welded positions (Float64Array) and triangle indices (Uint32Array). */
function readStl(buf) {
  const n = buf.readUInt32LE(80);
  if (buf.length < 84 + n * 50) throw new Error('Not a binary STL (too short)');
  const index = new Map();
  const pos = [];
  const indices = new Uint32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50 + 12;
    for (let k = 0; k < 3; k++) {
      const x = buf.readFloatLE(o + k * 12);
      const y = buf.readFloatLE(o + k * 12 + 4);
      const z = buf.readFloatLE(o + k * 12 + 8);
      const key = `${x},${y},${z}`;
      let id = index.get(key);
      if (id === undefined) {
        id = pos.length / 3;
        index.set(key, id);
        pos.push(x, y, z);
      }
      indices[i * 3 + k] = id;
    }
  }
  return { positions: Float64Array.from(pos), indices };
}

/** Binary STL of an indexed mesh. */
function writeStl(positions, indices, header = 'Ruckus Mount Builder') {
  const n = indices.length / 3;
  const buf = Buffer.alloc(84 + n * 50);
  buf.write(header.slice(0, 80), 0, 'latin1');
  buf.writeUInt32LE(n, 80);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50;
    const p = [0, 1, 2].map((k) => {
      const j = indices[i * 3 + k] * 3;
      return [positions[j], positions[j + 1], positions[j + 2]];
    });
    const u = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
    const w = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    const nx = u[1] * w[2] - u[2] * w[1];
    const ny = u[2] * w[0] - u[0] * w[2];
    const nz = u[0] * w[1] - u[1] * w[0];
    const l = Math.hypot(nx, ny, nz) || 1;
    buf.writeFloatLE(nx / l, o);
    buf.writeFloatLE(ny / l, o + 4);
    buf.writeFloatLE(nz / l, o + 8);
    for (let k = 0; k < 3; k++) {
      buf.writeFloatLE(p[k][0], o + 12 + k * 12);
      buf.writeFloatLE(p[k][1], o + 16 + k * 12);
      buf.writeFloatLE(p[k][2], o + 20 + k * 12);
    }
  }
  return buf;
}

// ---- Mesh checks ------------------------------------------------------------------------------

/**
 * Topology of an indexed triangle mesh: every edge should be used by exactly two triangles, once
 * in each direction (closed, consistently oriented), all in one connected piece, with a positive
 * signed volume.
 */
function meshTopology(positions, indices) {
  const nv = positions.length / 3;
  const nt = indices.length / 3;
  const directed = new Map();
  let degenerate = 0;
  for (let t = 0; t < nt; t++) {
    const a = indices[t * 3];
    const b = indices[t * 3 + 1];
    const c = indices[t * 3 + 2];
    if (a === b || b === c || c === a) degenerate++;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const key = p * nv + q;
      directed.set(key, (directed.get(key) || 0) + 1);
    }
  }
  let repeated = 0; // a directed edge used twice: two triangles disagree on orientation
  let open = 0; // a directed edge with no reverse: a hole or a non-manifold edge
  for (const [key, count] of directed) {
    if (count !== 1) repeated++;
    const p = Math.floor(key / nv);
    const q = key - p * nv;
    if (directed.get(q * nv + p) !== 1) open++;
  }
  // Connected pieces (triangles that share a vertex).
  const parent = new Int32Array(nv).map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let t = 0; t < nt; t++) {
    const a = find(indices[t * 3]);
    for (let k = 1; k < 3; k++) {
      const b = find(indices[t * 3 + k]);
      if (a !== b) parent[b] = a;
    }
  }
  const roots = new Set();
  for (let t = 0; t < nt; t++) roots.add(find(indices[t * 3]));
  let vol6 = 0;
  for (let t = 0; t < nt; t++) {
    const a = indices[t * 3] * 3;
    const b = indices[t * 3 + 1] * 3;
    const c = indices[t * 3 + 2] * 3;
    const [ax, ay, az] = [positions[a], positions[a + 1], positions[a + 2]];
    const [bx, by, bz] = [positions[b], positions[b + 1], positions[b + 2]];
    const [cx, cy, cz] = [positions[c], positions[c + 1], positions[c + 2]];
    vol6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return {
    triangles: nt, vertices: nv, degenerate, repeatedEdges: repeated, openEdges: open,
    pieces: roots.size, signedVolume: vol6 / 6,
    closedManifold: repeated === 0 && open === 0 && degenerate === 0,
  };
}

function bboxOf(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], positions[i + k]);
      max[k] = Math.max(max[k], positions[i + k]);
    }
  }
  return { min, max };
}

// ---- Point to mesh distance -------------------------------------------------------------------

// Squared distance from p to triangle abc (Ericson, Real-Time Collision Detection, 5.1.5).
function pointTriangleDist2(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax; const aby = by - ay; const abz = bz - az;
  const acx = cx - ax; const acy = cy - ay; const acz = cz - az;
  const apx = px - ax; const apy = py - ay; const apz = pz - az;
  const d2p = (qx, qy, qz) => (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return d2p(ax, ay, az);
  const bpx = px - bx; const bpy = py - by; const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return d2p(bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 - d3 > 0 ? d1 / (d1 - d3) : 0;
    return d2p(ax + v * abx, ay + v * aby, az + v * abz);
  }
  const cpx = px - cx; const cpy = py - cy; const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return d2p(cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 - d6 > 0 ? d2 / (d2 - d6) : 0;
    return d2p(ax + w * acx, ay + w * acy, az + w * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const den = (d4 - d3) + (d5 - d6);
    const w = den > 0 ? (d4 - d3) / den : 0;
    return d2p(bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz));
  }
  const den = va + vb + vc;
  if (!(Math.abs(den) > 0)) return Math.min(d2p(ax, ay, az), d2p(bx, by, bz), d2p(cx, cy, cz));
  const v = vb / den;
  const w = vc / den;
  return d2p(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

/** A uniform grid over a mesh's triangles for nearest-surface queries out to `reach` mm. */
function surfaceIndex(mesh, cell = 1, reach = 0.25) {
  const { positions: P, indices: I } = mesh;
  const cells = new Map();
  const key = (i, j, k) => `${i},${j},${k}`;
  for (let t = 0; t < I.length / 3; t++) {
    let lo = [Infinity, Infinity, Infinity];
    let hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 3; k++) {
      const o = I[t * 3 + k] * 3;
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], P[o + a]);
        hi[a] = Math.max(hi[a], P[o + a]);
      }
    }
    lo = lo.map((x) => Math.floor((x - reach) / cell));
    hi = hi.map((x) => Math.floor((x + reach) / cell));
    for (let i = lo[0]; i <= hi[0]; i++) {
      for (let j = lo[1]; j <= hi[1]; j++) {
        for (let k = lo[2]; k <= hi[2]; k++) {
          const kk = key(i, j, k);
          let list = cells.get(kk);
          if (!list) cells.set(kk, (list = []));
          list.push(t);
        }
      }
    }
  }
  const triDist2 = (t, x, y, z) => {
    const a = I[t * 3] * 3;
    const b = I[t * 3 + 1] * 3;
    const c = I[t * 3 + 2] * 3;
    return pointTriangleDist2(x, y, z, P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2]);
  };
  return {
    /** Distance from (x, y, z) to the nearest point of the mesh surface. */
    distance(x, y, z) {
      let best = Infinity;
      const list = cells.get(key(Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell)));
      if (list) for (const t of list) best = Math.min(best, triDist2(t, x, y, z));
      if (best <= reach * reach) return Math.sqrt(best);
      for (let t = 0; t < I.length / 3; t++) best = Math.min(best, triDist2(t, x, y, z));
      return Math.sqrt(best);
    },
  };
}

/** Largest (and mean) distance from the vertices of mesh `from` to the surface of mesh `to`. */
function vertexToSurface(from, to) {
  const index = surfaceIndex(to);
  const P = from.positions;
  let max = -1;
  let sum = 0;
  let at = null;
  for (let i = 0; i < P.length; i += 3) {
    const d = index.distance(P[i], P[i + 1], P[i + 2]);
    sum += d;
    if (d > max) {
      max = d;
      at = [P[i], P[i + 1], P[i + 2]];
    }
  }
  return { max, mean: sum / (P.length / 3), at };
}

// ---- Command line -----------------------------------------------------------------------------

async function main(argv) {
  const root = path.join(__dirname, '..');
  const { buildMount } = require(path.join(root, 'app', 'core', 'geometry.cjs'));
  let stlPath = path.join(root, 'tests', 'fixtures', 'fusion_v15_fold-open.stl');
  let outPath = null;
  const input = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') outPath = argv[++i];
    else if (a.includes('=')) {
      const [k, val] = a.split('=');
      input[k] = parseFloat(val);
    } else stlPath = a;
  }
  const t0 = Date.now();
  const part = await buildMount(input);
  const ms = Date.now() - t0;
  const mine = { positions: part.positions, indices: part.indices };
  const fusion = readStl(fs.readFileSync(stlPath));
  const topo = meshTopology(mine.positions, mine.indices);
  const fusionTopo = meshTopology(fusion.positions, fusion.indices);
  const a = vertexToSurface(mine, fusion);
  const b = vertexToSurface(fusion, mine);
  const r = (x) => Math.round(x * 1e5) / 1e5;
  console.log(`build: ${ms} ms, ${part.triangleCount} triangles, volume ${part.volume.toFixed(4)} mm3`);
  console.log(`bbox: [${part.bbox.min.map(r)}] .. [${part.bbox.max.map(r)}]`);
  console.log(`mesh: closed manifold ${topo.closedManifold}, pieces ${topo.pieces}, signed volume ${topo.signedVolume.toFixed(4)}`);
  const fb = bboxOf(fusion.positions);
  console.log(`fusion STL: ${fusionTopo.triangles} triangles, mesh volume ${fusionTopo.signedVolume.toFixed(4)} mm3, `
    + `bbox [${fb.min.map(r)}] .. [${fb.max.map(r)}]`);
  console.log(`max distance, this build's vertices to the Fusion surface: ${a.max.toFixed(5)} mm at [${a.at.map(r)}] (mean ${a.mean.toFixed(5)})`);
  console.log(`max distance, Fusion's vertices to this build's surface: ${b.max.toFixed(5)} mm at [${b.at.map(r)}] (mean ${b.mean.toFixed(5)})`);
  if (outPath) {
    fs.writeFileSync(outPath, writeStl(part.positions, part.indices));
    console.log(`wrote ${outPath}`);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { readStl, writeStl, meshTopology, bboxOf, vertexToSurface, surfaceIndex, pointTriangleDist2 };
