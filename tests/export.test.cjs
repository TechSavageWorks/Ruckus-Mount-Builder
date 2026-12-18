'use strict';
// File export: the Bambu Studio project 3MF and the binary STL, checked against Fusion's v15
// fold-open export. Pure Node (own ZIP and XML readers), no Bambu Studio needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const { toBinaryStl } = require('../app/core/stl.cjs');
const { toBambu3mf } = require('../app/core/bambu3mf.cjs');
const { createZip, readZip } = require('../app/core/zip.cjs');

const FIXTURE = path.join(__dirname, 'fixtures', 'fusion_v15_fold-open.stl');

// Binary STL -> { positions, indices }, identical vertices welded (exact float bits).
function loadStl(file) {
  const d = fs.readFileSync(file);
  const n = d.readUInt32LE(80);
  assert.equal(d.length, 84 + 50 * n, 'fixture is a binary STL');
  const seen = new Map();
  const pos = [];
  const indices = new Uint32Array(3 * n);
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 3; k++) {
      const at = 84 + 50 * t + 12 + 12 * k;
      const key = d.toString('latin1', at, at + 12);
      let i = seen.get(key);
      if (i === undefined) {
        i = pos.length / 3;
        seen.set(key, i);
        pos.push(d.readFloatLE(at), d.readFloatLE(at + 4), d.readFloatLE(at + 8));
      }
      indices[3 * t + k] = i;
    }
  }
  const positions = new Float32Array(pos);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], positions[i]);
    max[i % 3] = Math.max(max[i % 3], positions[i]);
  }
  return { positions, indices, bbox: { min, max }, volume: 0, triangleCount: n };
}

// Minimal, independent ZIP reader: every entry's local header must agree with the central directory.
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0 && end === buf.length - 22, 'end of central directory record at the end, no comment');
  const count = buf.readUInt16LE(end + 10);
  assert.equal(buf.readUInt16LE(end + 8), count);
  let at = buf.readUInt32LE(end + 16);
  assert.equal(at + buf.readUInt32LE(end + 12), end, 'central directory runs up to the end record');
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    assert.equal(flags & 0x0009, 0, `${name}: no encryption, no data descriptor`);
    assert.ok(method === 0 || method === 8, `${name}: stored or deflated`);
    assert.equal(buf.readUInt32LE(local), 0x04034b50, `${name}: local header`);
    assert.equal(buf.readUInt16LE(local + 8), method);
    assert.equal(buf.readUInt32LE(local + 14), crc);
    assert.equal(buf.readUInt32LE(local + 18), packed);
    assert.equal(buf.readUInt32LE(local + 22), size);
    assert.equal(buf.toString('utf8', local + 30, local + 30 + buf.readUInt16LE(local + 26)), name);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + packed);
    const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
    assert.equal(data.length, size, `${name}: size`);
    assert.equal(zlib.crc32(data), crc, `${name}: CRC`);
    assert.ok(!entries.has(name), `${name}: not duplicated`);
    entries.set(name, data);
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// Minimal XML parser that enforces well-formedness: balanced tags, quoted unique attributes,
// valid entities, one root element. Returns { name, attrs, children, text }.
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const BAD_AMP = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/;
function decode(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (_, e) => (e[0] === '#'
    ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
    : ENTITY[e]));
}
function parseXml(text) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const decl = /<\?xml\s[^?]*\?>/y;
  decl.lastIndex = i;
  if (decl.test(text)) i = decl.lastIndex;
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    const chunk = lt < 0 ? text.slice(i) : text.slice(i, lt);
    if (BAD_AMP.test(chunk)) throw new Error(`bad entity in text near ${i}`);
    if (chunk.trim()) {
      if (stack.length === 1) throw new Error('text outside the root element');
      stack[stack.length - 1].text += decode(chunk);
    }
    if (lt < 0) break;
    tag.lastIndex = lt;
    const m = tag.exec(text);
    if (!m) throw new Error(`malformed tag: ${text.slice(lt, lt + 80)}`);
    i = tag.lastIndex;
    const [, close, name, attrText, selfClose] = m;
    if (close) {
      if (attrText || selfClose) throw new Error(`malformed end tag </${name}>`);
      const open = stack.pop();
      if (!open || open.name !== name || stack.length === 0) throw new Error(`</${name}> does not close <${open && open.name}>`);
      continue;
    }
    const el = { name, attrs: {}, children: [], text: '' };
    for (const a of attrText.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g)) {
      const v = a[2] ?? a[3];
      if (a[1] in el.attrs) throw new Error(`duplicate attribute ${a[1]} on <${name}>`);
      if (BAD_AMP.test(v)) throw new Error(`bad entity in ${name}@${a[1]}`);
      el.attrs[a[1]] = decode(v);
    }
    if (stack.length === 1 && root.children.length) throw new Error('more than one root element');
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
  }
  if (stack.length !== 1) throw new Error(`<${stack[stack.length - 1].name}> is not closed`);
  if (root.children.length !== 1) throw new Error('no root element');
  return root.children[0];
}
const kids = (el, name) => el.children.filter((c) => c.name === name);
const kid = (el, name) => {
  const found = kids(el, name);
  assert.equal(found.length, 1, `one <${name}> in <${el.name}>`);
  return found[0];
};

const part = loadStl(FIXTURE);
const VALUES = { mount_length: 93, hinge_gap: 1, plate_thick: 4 };
const APP_VERSION = '1.2.3';
const file = toBambu3mf(part, { name: 'Ruckus Mount - fold-open', plateName: 'Plate & <one>', values: VALUES, appVersion: APP_VERSION });
const zip = unzip(file);
const text = (name) => {
  assert.ok(zip.has(name), `${name} is in the 3MF`);
  return zip.get(name).toString('utf8');
};

const EXPECTED = [
  '[Content_Types].xml',
  '_rels/.rels',
  '3D/3dmodel.model',
  '3D/_rels/3dmodel.model.rels',
  '3D/Objects/object_1.model',
  'Metadata/project_settings.config',
  'Metadata/model_settings.config',
  'Metadata/slice_info.config',
  'Metadata/ruckus_mount_builder.json',
];

test('fixture: Fusion v15 fold-open STL welds into a closed mesh', () => {
  assert.equal(part.triangleCount, 3548);
  assert.equal(part.positions.length / 3, 1760);
  const edges = new Map();
  for (let t = 0; t < part.indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = part.indices[t + k];
      const b = part.indices[t + (k + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) || 0) + 1);
    }
  }
  assert.ok([...edges.values()].every((c) => c === 2), 'every edge shared by two triangles');
});

test('3MF: a ZIP holding exactly the Bambu project entries, no G-code or images', () => {
  assert.deepEqual([...zip.keys()], EXPECTED);
  assert.ok(file.length < 200 * 1024, `compressed (${file.length} bytes)`);
});

test('3MF: content types and relationships', () => {
  const types = parseXml(text('[Content_Types].xml'));
  assert.equal(types.name, 'Types');
  assert.equal(types.attrs.xmlns, 'http://schemas.openxmlformats.org/package/2006/content-types');
  const byExt = Object.fromEntries(kids(types, 'Default').map((d) => [d.attrs.Extension, d.attrs.ContentType]));
  assert.equal(byExt.rels, 'application/vnd.openxmlformats-package.relationships+xml');
  assert.equal(byExt.model, 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml');

  const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
  for (const [relsName, target] of [['_rels/.rels', '/3D/3dmodel.model'], ['3D/_rels/3dmodel.model.rels', '/3D/Objects/object_1.model']]) {
    const relsXml = parseXml(text(relsName));
    assert.equal(relsXml.name, 'Relationships');
    assert.equal(relsXml.attrs.xmlns, 'http://schemas.openxmlformats.org/package/2006/relationships');
    const rel = kid(relsXml, 'Relationship');
    assert.equal(rel.attrs.Target, target);
    assert.equal(rel.attrs.Type, MODEL_REL);
    assert.ok(zip.has(target.slice(1)), `${target} exists`);
  }
});

// World position of every vertex in the file: object mesh + build item translation.
function placedVertices() {
  const model = parseXml(text('3D/3dmodel.model'));
  const object = kid(kid(model, 'resources'), 'object');
  const component = kid(kid(object, 'components'), 'component');
  assert.equal(component.attrs['p:path'], '/3D/Objects/object_1.model');
  assert.equal(component.attrs.transform, '1 0 0 0 1 0 0 0 1 0 0 0');
  const item = kid(kid(model, 'build'), 'item');
  assert.equal(item.attrs.objectid, object.attrs.id);
  assert.equal(item.attrs.printable, '1');
  const m = item.attrs.transform.split(' ').map(Number);
  assert.deepEqual(m.slice(0, 9), [1, 0, 0, 0, 1, 0, 0, 0, 1], 'translation only, no rotation or scale');

  const sub = parseXml(text('3D/Objects/object_1.model'));
  const mesh = kid(kid(kid(sub, 'resources'), 'object'), 'mesh');
  assert.equal(kid(kid(sub, 'resources'), 'object').attrs.id, component.attrs.objectid);
  const vertices = kids(kid(mesh, 'vertices'), 'vertex').map((v) => [
    Number(v.attrs.x) + m[9], Number(v.attrs.y) + m[10], Number(v.attrs.z) + m[11]]);
  const triangles = kids(kid(mesh, 'triangles'), 'triangle').map((t) => [Number(t.attrs.v1), Number(t.attrs.v2), Number(t.attrs.v3)]);
  return { model, sub, vertices, triangles, transform: item.attrs.transform };
}

test('3MF: every 3D/*.model parses; vertex and triangle counts and topology round-trip', () => {
  const models = [...zip.keys()].filter((n) => /^3D\/.*\.model$/.test(n));
  assert.equal(models.length, 2);
  for (const n of models) {
    const root = parseXml(text(n));
    assert.equal(root.name, 'model');
    assert.equal(root.attrs.unit, 'millimeter');
    assert.equal(root.attrs.xmlns, 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02');
  }
  const { model, vertices, triangles } = placedVertices();
  const meta = Object.fromEntries(kids(model, 'metadata').map((e) => [e.attrs.name, e.text]));
  assert.match(meta.Application, /^BambuStudio-\d\d\.\d\d\.\d\d\.\d\d$/);
  assert.equal(meta['BambuStudio:3mfVersion'], '1');
  assert.equal(meta.Title, 'Ruckus Mount - fold-open');

  assert.equal(vertices.length, part.positions.length / 3);
  assert.equal(triangles.length, part.triangleCount);
  assert.deepEqual(triangles.flat(), [...part.indices], 'triangles written as given');
  // The file holds the input mesh moved by one translation (at least 4 decimals of precision).
  const shift = [0, 1, 2].map((k) => vertices[0][k] - part.positions[k]);
  let worst = 0;
  for (let i = 0; i < vertices.length; i++) {
    for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(vertices[i][k] - part.positions[3 * i + k] - shift[k]));
  }
  assert.ok(worst < 1e-4, `vertex positions kept to ${worst}`);
});

test('3MF: part centred on the X1 Carbon bed at (128, 128), lowest point at Z = 0', () => {
  const { vertices } = placedVertices();
  const lo = [0, 1, 2].map((k) => Math.min(...vertices.map((v) => v[k])));
  const hi = [0, 1, 2].map((k) => Math.max(...vertices.map((v) => v[k])));
  assert.ok(Math.abs((lo[0] + hi[0]) / 2 - 128) < 1e-5, `X centre ${(lo[0] + hi[0]) / 2}`);
  assert.ok(Math.abs((lo[1] + hi[1]) / 2 - 128) < 1e-5, `Y centre ${(lo[1] + hi[1]) / 2}`);
  assert.ok(Math.abs(lo[2]) < 1e-5, `min Z ${lo[2]}`);
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(hi[k] - lo[k] - (part.bbox.max[k] - part.bbox.min[k])) < 1e-5, 'size unchanged');
  }
  assert.ok(lo[0] >= 0 && lo[1] >= 0 && hi[0] <= 256 && hi[1] <= 256 && hi[2] <= 250, 'inside the print volume');
});

test('3MF: one object on one named plate (model_settings.config, slice_info.config)', () => {
  const config = parseXml(text('Metadata/model_settings.config'));
  const object = kid(config, 'object');
  const objectMeta = Object.fromEntries(kids(object, 'metadata').filter((e) => e.attrs.key).map((e) => [e.attrs.key, e.attrs.value]));
  assert.equal(objectMeta.name, 'Ruckus Mount - fold-open');
  assert.equal(objectMeta.extruder, '1');
  assert.equal(kids(object, 'metadata').find((e) => e.attrs.face_count).attrs.face_count, String(part.triangleCount));
  const volume = kid(object, 'part');
  assert.equal(volume.attrs.subtype, 'normal_part');
  assert.equal(kids(volume, 'metadata').find((e) => e.attrs.key === 'name').attrs.value, 'Ruckus Mount - fold-open');
  assert.equal(kid(volume, 'mesh_stat').attrs.face_count, String(part.triangleCount));

  const plate = kid(config, 'plate');
  const plateMeta = Object.fromEntries(kids(plate, 'metadata').map((e) => [e.attrs.key, e.attrs.value]));
  assert.equal(plateMeta.plater_id, '1');
  assert.equal(plateMeta.plater_name, 'Plate & <one>', 'plate name escaped and read back');
  const instance = Object.fromEntries(kids(kid(plate, 'model_instance'), 'metadata').map((e) => [e.attrs.key, e.attrs.value]));
  assert.equal(instance.object_id, object.attrs.id);
  assert.equal(kid(kid(config, 'assemble'), 'assemble_item').attrs.transform, placedVertices().transform);

  const info = parseXml(text('Metadata/slice_info.config'));
  assert.equal(kids(info, 'plate').length, 0, 'not sliced');
  assert.ok(![...zip.keys()].some((n) => /\.(gcode|png|md5)$/.test(n)));
});

test('3MF: project settings are the X1 Carbon, PLA Basic, 0.20 mm Standard profile', () => {
  const ps = JSON.parse(text('Metadata/project_settings.config'));
  assert.equal(ps.printer_settings_id, 'Bambu Lab X1 Carbon 0.4 nozzle');
  assert.equal(ps.printer_model, 'Bambu Lab X1 Carbon');
  assert.deepEqual(ps.nozzle_diameter, ['0.4']);
  assert.equal(ps.curr_bed_type, 'Textured PEI Plate');
  assert.deepEqual(ps.printable_area, ['0x0', '256x0', '256x256', '0x256']);
  assert.deepEqual(ps.filament_settings_id, ['Bambu PLA Basic @BBL X1C'], 'one filament slot');
  assert.deepEqual(ps.filament_type, ['PLA']);
  assert.equal(ps.filament_colour.length, 1);
  assert.equal(ps.print_settings_id, '0.20mm Standard @BBL X1C');
  assert.equal(ps.layer_height, '0.2');
  assert.equal(ps.wall_loops, '4');
  assert.equal(ps.sparse_infill_density, '10%');
  assert.equal(ps.sparse_infill_pattern, 'crosshatch');
  assert.equal(ps.brim_type, 'no_brim');
  assert.equal(ps.enable_support, '0');
  assert.equal(ps.from, 'project');
  const meta = parseXml(text('3D/3dmodel.model'));
  const app = kids(meta, 'metadata').find((e) => e.attrs.name === 'Application').text;
  assert.equal(app, `BambuStudio-${ps.version}`, 'settings and project from the same Bambu Studio version');
});

test('3MF: parameter values and app version saved in Metadata/ruckus_mount_builder.json', () => {
  const saved = JSON.parse(text('Metadata/ruckus_mount_builder.json'));
  assert.equal(saved.format, 1);
  assert.equal(saved.app, 'Ruckus Mount Builder');
  assert.equal(saved.appVersion, APP_VERSION);
  assert.equal(saved.name, 'Ruckus Mount - fold-open');
  assert.deepEqual(saved.values, VALUES);
});

test('3MF: holds no personal, account or device data', () => {
  const all = [...zip].map(([name, data]) => [name, data.toString('utf8')]);
  for (const [name, s] of all) {
    assert.doesNotMatch(s, /DesignerUserId|DesignerCover|ProfileCover/i, `${name}: designer ids`);
    const user = require('node:os').userInfo().username;
    if (user.length >= 3) assert.ok(!s.toLowerCase().includes(user.toLowerCase()), `${name}: user name`);
    // Windows paths (C:\..., C:/..., \\server\..., %TEMP%), not URLs (http://...).
    assert.doesNotMatch(s, /Users[\\/]|(?<![A-Za-z])[A-Za-z]:(?:\\|\/(?!\/))|%[A-Z]+%|\\\\[\w.-]+\\/i, `${name}: local paths`);
    assert.doesNotMatch(s, /[\w.+-]+@[\w-]+\.[\w.-]+/, `${name}: email address`);
    // '@' only in Bambu's own preset names ("... @BBL X1C").
    assert.equal((s.match(/@/g) || []).length, (s.match(/@BBL X1C"/g) || []).length, `${name}: stray '@'`);
    assert.doesNotMatch(s, /\b(?:serial|serial_number|dev_id|device_id|dev_name|device_name|user_id|userid|user_name|username|access_code|nickname|email|account|token|password|api_?key|printhost_(?:apikey|user|password|cafile|port)|print_host(?:_webui)?)\b/i,
      `${name}: account or device field`);
  }
  const ps = JSON.parse(text('Metadata/project_settings.config'));
  for (const key of Object.keys(ps)) {
    assert.doesNotMatch(key, /serial|device|user|account|designer|email|token|password|apikey|print_host|printhost_(?!authorization_type|ssl_ignore_revoke)/i, `settings key ${key}`);
  }
});

test('3MF: names and metadata are XML-escaped', () => {
  const name = 'Mount "A" & <B> éè \'x\'';
  const buf = toBambu3mf(part, { name, plateName: '<plate> & "1"', values: { a: 1 }, appVersion: '<v>' });
  const entries = unzip(buf);
  const model = parseXml(entries.get('3D/3dmodel.model').toString('utf8'));
  assert.equal(kids(model, 'metadata').find((e) => e.attrs.name === 'Title').text, name);
  const config = parseXml(entries.get('Metadata/model_settings.config').toString('utf8'));
  const object = kid(config, 'object');
  assert.equal(kids(object, 'metadata').find((e) => e.attrs.key === 'name').attrs.value, name);
  assert.equal(kids(kid(object, 'part'), 'metadata').find((e) => e.attrs.key === 'name').attrs.value, name);
  assert.equal(kids(kid(config, 'plate'), 'metadata').find((e) => e.attrs.key === 'plater_name').attrs.value, '<plate> & "1"');
  assert.equal(JSON.parse(entries.get('Metadata/ruckus_mount_builder.json')).appVersion, '<v>');
});

test('3MF: default names, and a part off the bed is placed anyway', () => {
  const moved = { ...part, positions: part.positions.map((v, i) => v + [500, -300, 40][i % 3]) };
  const entries = unzip(toBambu3mf(moved, {}));
  const config = parseXml(entries.get('Metadata/model_settings.config').toString('utf8'));
  assert.equal(kids(kid(config, 'object'), 'metadata').find((e) => e.attrs.key === 'name').attrs.value, 'Ruckus Mount - fold-open');
  const item = kid(kid(parseXml(entries.get('3D/3dmodel.model').toString('utf8')), 'build'), 'item');
  const got = item.attrs.transform.split(' ').map(Number);
  const want = placedVertices().transform.split(' ').map(Number);
  assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 1e-4), `same placement wherever the part was: ${item.attrs.transform}`);
});

test('3MF and STL: reject a broken mesh and a part too big for the bed', () => {
  const bad = { ...part, indices: Uint32Array.from([0, 1, 999999]) };
  assert.throws(() => toBambu3mf(bad, {}), /not a vertex/);
  assert.throws(() => toBinaryStl(bad, 'x'), /not a vertex/);
  const big = { ...part, positions: part.positions.map((v, i) => (i % 3 === 0 ? v * 3 : v)) };
  assert.throws(() => toBambu3mf(big, {}), /does not fit/);
});

test('STL: binary, round-trips triangle count and vertex coordinates', () => {
  const stl = toBinaryStl(part, 'Ruckus Mount Builder test');
  assert.equal(stl.length, 84 + 50 * part.triangleCount);
  assert.equal(stl.toString('latin1', 0, 25), 'Ruckus Mount Builder test');
  assert.equal(stl.readUInt32LE(80), part.triangleCount);
  let worst = 0;
  for (let t = 0; t < part.triangleCount; t++) {
    const at = 84 + 50 * t;
    const p = [0, 1, 2].map((k) => [0, 1, 2].map((c) => stl.readFloatLE(at + 12 + 12 * k + 4 * c)));
    for (let k = 0; k < 3; k++) {
      const v = part.indices[3 * t + k];
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(p[k][c] - part.positions[3 * v + c]));
    }
    // The stored normal is the unit normal of the triangle's winding.
    const n = [0, 1, 2].map((c) => stl.readFloatLE(at + 4 * c));
    const u = [0, 1, 2].map((c) => p[1][c] - p[0][c]);
    const w = [0, 1, 2].map((c) => p[2][c] - p[0][c]);
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(...cross);
    if (len > 1e-9) {
      assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-5, `triangle ${t}: unit normal`);
      assert.ok((n[0] * cross[0] + n[1] * cross[1] + n[2] * cross[2]) / len > 0.999, `triangle ${t}: normal follows winding`);
    }
    assert.equal(stl.readUInt16LE(at + 48), 0);
  }
  assert.ok(worst < 1e-5, `coordinates kept to ${worst}`);
  // The fixture's own facets come back identical.
  const original = fs.readFileSync(FIXTURE);
  for (let t = 0; t < part.triangleCount; t++) {
    assert.ok(original.subarray(84 + 50 * t + 12, 84 + 50 * t + 48).equals(stl.subarray(84 + 50 * t + 12, 84 + 50 * t + 48)), `facet ${t}`);
  }
});

test('STL: header never starts with "solid" and is 80 bytes', () => {
  const stl = toBinaryStl(part, 'solid mount, a very long header text that goes well past the eighty bytes of an STL header');
  assert.doesNotMatch(stl.toString('latin1', 0, 80), /^\s*solid/i);
  assert.equal(stl.readUInt32LE(80), part.triangleCount);
});

test('zip.cjs: reader and writer round-trip stored, deflated and UTF-8 entries', () => {
  const big = 'x'.repeat(10000);
  const buf = createZip([['a.txt', 'hello'], { name: 'dir/é.txt', data: big }, { name: 'raw.bin', data: Buffer.from([1, 2, 3]), store: true }]);
  const independent = unzip(buf);
  const own = readZip(buf);
  for (const entries of [independent, own]) {
    assert.deepEqual([...entries.keys()], ['a.txt', 'dir/é.txt', 'raw.bin']);
    assert.equal(entries.get('a.txt').toString(), 'hello');
    assert.equal(entries.get('dir/é.txt').toString(), big);
    assert.deepEqual([...entries.get('raw.bin')], [1, 2, 3]);
  }
  assert.ok(buf.length < 1000, 'repetitive entry deflated');
  assert.throws(() => createZip([['a', 'x'], ['a', 'y']]), /Duplicate/);
  const corrupt = Buffer.from(buf);
  corrupt[30 + 'a.txt'.length] ^= 0xff;
  assert.throws(() => readZip(corrupt), /CRC/);
});
