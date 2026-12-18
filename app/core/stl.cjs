'use strict';
// Binary STL writer. The part is written exactly as built (print frame, millimetres), one facet
// per triangle with its normal computed from the vertex winding.

function checkPart(part) {
  const { positions, indices } = part || {};
  if (!positions || positions.length % 3 !== 0) throw new Error('part.positions must hold x, y, z per vertex');
  if (!indices || indices.length % 3 !== 0 || indices.length === 0) throw new Error('part.indices must hold 3 vertex indices per triangle');
  const vertexCount = positions.length / 3;
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i];
    if (!(v >= 0 && v < vertexCount) || !Number.isInteger(v)) throw new Error(`part.indices[${i}] = ${v} is not a vertex`);
  }
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) throw new Error(`part.positions[${i}] is not a finite number`);
  }
  return { positions, indices, vertexCount, triangleCount: indices.length / 3 };
}

// 80-byte header: printable ASCII only, padded with spaces. A binary STL header must not start
// with "solid" (readers would take the file for ASCII STL), so such a header gets a prefix.
function stlHeader(text) {
  let s = String(text == null ? '' : text).replace(/[^\x20-\x7e]/g, '?');
  if (/^\s*solid/i.test(s)) s = `STL ${s}`;
  const header = Buffer.alloc(80, 0x20);
  header.write(s.slice(0, 80), 0, 'latin1');
  return header;
}

function toBinaryStl(part, headerText = 'Ruckus Mount Builder') {
  const { positions, indices, triangleCount } = checkPart(part);
  const out = Buffer.alloc(84 + 50 * triangleCount);
  stlHeader(headerText).copy(out, 0);
  out.writeUInt32LE(triangleCount, 80);
  let at = 84;
  for (let t = 0; t < triangleCount; t++) {
    const a = indices[3 * t] * 3;
    const b = indices[3 * t + 1] * 3;
    const c = indices[3 * t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 0) { nx /= len; ny /= len; nz /= len; } else { nx = ny = nz = 0; }
    out.writeFloatLE(nx, at); out.writeFloatLE(ny, at + 4); out.writeFloatLE(nz, at + 8);
    at += 12;
    for (const v of [a, b, c]) {
      out.writeFloatLE(positions[v], at);
      out.writeFloatLE(positions[v + 1], at + 4);
      out.writeFloatLE(positions[v + 2], at + 8);
      at += 12;
    }
    out.writeUInt16LE(0, at);
    at += 2;
  }
  return out;
}

module.exports = { toBinaryStl, checkPart };
