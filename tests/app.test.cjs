'use strict';
// Desktop shell tests that run without the Electron binary (CI sets ELECTRON_SKIP_BINARY_DOWNLOAD):
// window and link policy, settings persistence, the IPC handlers with stub and real core modules,
// build coalescing, atomic exports and exporter errors, the preload bridge and the renderer helpers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const policy = require('../app/desktop-policy.cjs');
const bambu = require('../app/bambu-studio.cjs');
const { createSettingsStore, cleanValues, presetName } = require('../app/desktop-settings.cjs');
const { createHandlers, createBuildQueue, writeFileAtomic, transferablePart } = require('../app/desktop-handlers.cjs');
const F = require('../app/ui/format.js');

const root = path.join(__dirname, '..');
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// ---------- policy ----------
test('renderer is sandboxed, isolated and without Node', () => {
  const p = policy.windowPreferences('preload.cjs');
  assert.equal(p.nodeIntegration, false);
  assert.equal(p.contextIsolation, true);
  assert.equal(p.sandbox, true);
  assert.equal(p.webSecurity, true);
  assert.equal(p.webviewTag, false);
});

test('the page CSP blocks scripts from elsewhere and every network connection', () => {
  const html = read('app/ui/index.html');
  const meta = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert(meta, 'index.html carries a CSP meta tag');
  assert.equal(meta[1], policy.CSP, 'index.html and desktop-policy agree');
  assert.match(policy.CSP, /default-src 'none'/);
  assert.match(policy.CSP, /script-src 'self'(;|$)/);
  assert.match(policy.CSP, /connect-src 'none'/);
  assert(!/unsafe-inline|unsafe-eval|https?:/.test(policy.CSP));
  assert(!/<script>|\son[a-z]+="/i.test(html), 'no inline scripts or inline event handlers');
  assert(!/https?:\/\//.test(html.replace(/http-equiv="[^"]+"/, '')), 'no CDN or remote resources');
  for (const file of fs.readdirSync(path.join(root, 'app/ui')).filter(f => f.endsWith('.js'))) {
    const src = read('app/ui/' + file);
    assert(!/\bfetch\(|XMLHttpRequest|new WebSocket|eval\(|new Function\(|window\.(alert|confirm|prompt)\(|\balert\(/.test(src), file + ' uses no network, eval or system message boxes');
  }
});

test('only https github.com links open externally', () => {
  assert.equal(policy.externalUrl('https://github.com/TechSavageWorks/Ruckus-Mount-Builder/releases'), 'https://github.com/TechSavageWorks/Ruckus-Mount-Builder/releases');
  for (const bad of ['http://github.com/x', 'https://github.com.evil.com/x', 'https://evil.com/github.com', 'https://user:pw@github.com/x', 'https://github.com:8443/x', 'file:///C:/Windows/system32/calc.exe', 'javascript:alert(1)', '', null]) {
    assert.equal(policy.externalUrl(bad), null, String(bad));
  }
});

test('export file names follow the gap and stay valid on Windows', () => {
  assert.equal(policy.exportFileName({ hinge_gap: 1 }, '3mf'), 'Ruckus Mount - fold-open - gap 1.0 mm.3mf');
  assert.equal(policy.exportFileName({ hinge_gap: 0.85 }, 'stl'), 'Ruckus Mount - fold-open - gap 0.85 mm.stl');
  assert.equal(policy.exportFileName({ hinge_gap: 0.3000000004 }, '3mf'), 'Ruckus Mount - fold-open - gap 0.3 mm.3mf');
  assert.equal(policy.exportFileName({}, '3mf'), 'Ruckus Mount - fold-open.3mf');
  assert.throws(() => policy.exportFileName({}, 'exe'));
  assert.equal(policy.safeFilename('con.3mf'), 'Ruckus Mount.3mf');
  assert.equal(policy.safeFilename('a<b>:c?.3mf'), 'a_b__c_.3mf');
  assert.deepEqual(policy.fileFilters('3mf'), [{ name: 'Bambu Studio project (3MF)', extensions: ['3mf'] }]);
});

test('saved window bounds are clamped to a connected monitor', () => {
  const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const second = { workArea: { x: 1920, y: 0, width: 1280, height: 984 } };
  assert.deepEqual(policy.clampBounds({ x: 100, y: 80, width: 1200, height: 800 }, [primary, second], primary), { x: 100, y: 80, width: 1200, height: 800 });
  // Partly off the right edge of the second monitor: pulled back inside.
  assert.deepEqual(policy.clampBounds({ x: 2800, y: 100, width: 1000, height: 700 }, [primary, second], primary), { x: 2200, y: 100, width: 1000, height: 700 });
  // Unplugged monitor: centred on the primary one.
  assert.deepEqual(policy.clampBounds({ x: 5000, y: 100, width: 1000, height: 700 }, [primary], primary), { x: 460, y: 170, width: 1000, height: 700 });
  // Larger than the screen: shrunk to fit.
  const big = policy.clampBounds({ x: 0, y: 0, width: 4000, height: 3000 }, [primary], primary);
  assert.equal(big.width, 1920); assert.equal(big.height, 1040);
  // Nothing saved: default size centred.
  assert.deepEqual(policy.clampBounds(null, [primary], primary), { x: 280, y: 80, width: 1360, height: 880 });
  // Garbage is ignored.
  assert.deepEqual(policy.clampBounds({ x: 'a', y: null, width: -1, height: NaN }, [primary], primary), { x: 280, y: 80, width: 1360, height: 880 });
});

// ---------- settings ----------
test('settings writes are atomic and keep fields this version does not know', () => {
  const folder = tmp('rmb-settings-');
  const file = path.join(folder, 'settings.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ futureFeature: { on: true }, theme: 'dark', lastValues: { peg_spacing: 80, future_param: 3 }, presets: [{ name: 'Old', values: { peg_spacing: 70 }, colour: 'red' }] }));
    const store = createSettingsStore(file);
    assert.equal(store.get().theme, 'dark');
    store.setPublic({ theme: 'light', lastValues: { peg_spacing: 82, unknown_to_this_version: 5 }, ui: { collapsed: ['hinge'], projection: 'perspective' }, evil: 1 }, new Set(['peg_spacing']));
    store.setPrivate({ window: { x: 1, y: 2, width: 900, height: 700 }, lastExportFolder: 'C:\\Exports', updates: { automatic: false } });
    store.savePreset('Old', { peg_spacing: 75 }, new Set(['peg_spacing']));
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(raw.futureFeature, { on: true });
    assert.equal(raw.theme, 'light');
    assert.deepEqual(raw.lastValues, { peg_spacing: 82, future_param: 3 });
    assert.equal(raw.evil, undefined);
    assert.equal(raw.presets[0].colour, 'red', 'extra preset fields survive');
    assert.equal(raw.presets[0].values.peg_spacing, 75);
    assert.equal(store.get().ui.projection, 'perspective');
    assert.equal(store.get().updates.automatic, false);
    assert.deepEqual(store.windowBounds(), { x: 1, y: 2, width: 900, height: 700 });
    assert.deepEqual(fs.readdirSync(folder), ['settings.json'], 'no temp files left');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('an unreadable settings file is set aside, not overwritten', () => {
  const folder = tmp('rmb-settings-bad-');
  const file = path.join(folder, 'settings.json');
  try {
    fs.writeFileSync(file, '{ not json');
    const store = createSettingsStore(file);
    assert.equal(store.get().theme, 'system');
    store.setPublic({ theme: 'dark' });
    const names = fs.readdirSync(folder);
    assert(names.some(n => n.startsWith('settings.json.unreadable-')));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).theme, 'dark');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('presets: names are checked, saved case-insensitively and removable', () => {
  const folder = tmp('rmb-presets-');
  try {
    const store = createSettingsStore(path.join(folder, 'settings.json'));
    assert.throws(() => presetName('   '), /Enter a name/);
    assert.throws(() => presetName('x'.repeat(61)), /60 characters/);
    assert.equal(presetName('  Office\u0007  wall '), 'Office wall');
    store.savePreset('Office', { peg_spacing: 80, bad: 'x' });
    store.savePreset('office', { peg_spacing: 81 });
    assert.equal(store.presets().length, 1);
    assert.equal(store.presets()[0].values.peg_spacing, 81);
    assert.throws(() => store.savePreset('Empty', { nope: 'x' }), /no values/);
    assert.deepEqual(store.removePreset('OFFICE'), []);
    assert.deepEqual(cleanValues({ a: 1, B: 2, c: '3', d: 'x', e: Infinity, __proto__x: 1 }), { a: 1, c: 3 });
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

// ---------- handlers with a stub core ----------
function stubCore({ buildDelay = 0, exporter } = {}) {
  const PARAMS = [
    { name: 'peg_spacing', label: 'Peg spacing', group: 'pegs', unit: 'mm', default: 80, min: 40, max: 120, step: 0.5, help: 'Distance between the pegs.' },
    { name: 'hinge_gap', label: 'Hinge gap', group: 'hinge', unit: 'mm', default: 1, min: 0.3, max: 2, step: 0.05, help: 'Gap.' },
    { name: 'end_length', label: 'End length', group: 'mount', unit: 'mm', derived: true, formula: 'peg_spacing / 2', compute: v => v.peg_spacing / 2 },
  ];
  const builds = [];
  const part = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]), bbox: { min: [0, 0, 0], max: [1, 1, 1] }, volume: 0.1667, triangleCount: 4 };
  const modules = {
    params: {
      GROUPS: [{ id: 'mount', label: 'Mount' }, { id: 'pegs', label: 'Pegs' }, { id: 'hinge', label: 'Hinge' }],
      PARAMS,
      defaults: () => ({ peg_spacing: 80, hinge_gap: 1 }),
      resolve(input) {
        const values = { peg_spacing: 80, hinge_gap: 1, ...input };
        values.end_length = values.peg_spacing / 2;
        const errors = values.peg_spacing > 120 ? [{ name: 'peg_spacing', message: 'Use 120 mm or less.' }] : [];
        return { values, errors, warnings: [] };
      },
    },
    geometry: { async buildMount(values) { builds.push(values.peg_spacing); if (buildDelay) await new Promise(r => setTimeout(r, buildDelay)); return part; } },
    checks: { hingeChecks: () => [{ id: 'gap', label: 'Hinge gap', value: 1, min: 0.6, ok: true, unit: 'mm' }], openedReach: () => ({ wing_a: 50, wing_b: 52 }) },
    stl: { toBinaryStl: () => Buffer.alloc(84 + 50 * 4) },
    bambu3mf: { toBambu3mf: exporter || (() => Buffer.from('PK\u0003\u0004 fake 3mf')) },
  };
  return { loadCore: name => modules[name], builds, modules };
}

function harness(options = {}) {
  const folder = tmp('rmb-handlers-');
  const settings = createSettingsStore(path.join(folder, 'profile', 'settings.json'));
  const opened = [];
  let saveAs = path.join(folder, 'out', 'model');
  const dialog = { showSaveDialog: async (_win, opts) => { dialog.last = opts; return options.cancel ? { canceled: true } : { canceled: false, filePath: saveAs }; } };
  const shell = { openPath: async p => { opened.push(['open', p]); return ''; }, showItemInFolder: p => opened.push(['show', p]), openExternal: async u => opened.push(['external', u]) };
  const core = options.core || stubCore(options);
  const handlers = createHandlers({ loadCore: core.loadCore, settings, dialog, shell, appVersion: '1.2.3', downloadsDir: folder, dataDir: path.join(folder, 'profile'), ...(options.extra || {}) });
  fs.mkdirSync(path.join(folder, 'out'));
  return { folder, settings, dialog, shell, opened, handlers, core, setSaveAs: p => { saveAs = p; }, cleanup: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

test('schema lists groups and fields without functions', () => {
  const h = harness();
  try {
    const s = h.handlers.schema();
    assert.equal(s.ok, true);
    assert.deepEqual(s.groups.map(g => g.id), ['mount', 'pegs', 'hinge']);
    const derived = s.params.find(p => p.name === 'end_length');
    assert.equal(derived.derived, true);
    assert.equal(derived.formula, 'peg_spacing / 2');
    assert.equal(derived.compute, undefined);
    assert.deepEqual(s.defaults, { peg_spacing: 80, hinge_gap: 1 });
  } finally { h.cleanup(); }
});

test('a missing core module disables only what needs it', async () => {
  const h = harness({ core: { loadCore: name => { throw Error('Cannot find module ' + name); } } });
  try {
    const s = h.handlers.schema();
    assert.equal(s.ok, false);
    const b = await h.handlers.build({ peg_spacing: 80 });
    assert.equal(b.ok, false);
    assert.match(b.errors[0].message, /params module is not available/);
  } finally { h.cleanup(); }
});

test('build returns transferable buffers, checks, reach and inline errors', async () => {
  const h = harness();
  try {
    const r = await h.handlers.build({ peg_spacing: '82', junk: 5, __proto__: { x: 1 } });
    assert.equal(r.ok, true);
    assert(r.part.positions instanceof ArrayBuffer);
    assert.equal(new Float32Array(r.part.positions).length, 12);
    assert.equal(r.part.triangleCount, 4);
    assert.equal(r.values.end_length, 41);
    assert.equal(r.checks[0].ok, true);
    assert.deepEqual(r.reach, { wing_a: 50, wing_b: 52 });
    const bad = await h.handlers.build({ peg_spacing: 500 });
    assert.equal(bad.ok, false);
    assert.equal(bad.errors[0].name, 'peg_spacing');
    assert.equal(bad.part, undefined);
  } finally { h.cleanup(); }
});

test('builds are coalesced: only the newest waiting request runs', async () => {
  const runs = [];
  const queue = createBuildQueue(async input => { runs.push(input); await new Promise(r => setTimeout(r, 20)); return { ok: true, input }; });
  const results = await Promise.all([1, 2, 3, 4].map(n => queue(n)));
  assert.deepEqual(runs, [1, 4]);
  assert.deepEqual(results.map(r => r.superseded ? 'skip' : r.input), [1, 'skip', 'skip', 4]);
  assert.equal(queue.busy(), false);
  const failing = createBuildQueue(async () => { throw Error('boom'); });
  assert.match((await failing(1)).errors[0].message, /boom/);
});

test('3MF export: save dialog defaults, atomic write, remembered folder and openable path', async () => {
  const h = harness();
  try {
    const r = await h.handlers.exportFile({ input: { peg_spacing: 80, hinge_gap: 1 }, format: '3mf' });
    assert.equal(r.ok, true, r.message);
    assert.equal(path.basename(h.dialog.last.defaultPath), 'Ruckus Mount - fold-open - gap 1.0 mm.3mf');
    assert.equal(path.dirname(h.dialog.last.defaultPath), h.folder, 'first export defaults to Downloads');
    assert.deepEqual(h.dialog.last.filters, [{ name: 'Bambu Studio project (3MF)', extensions: ['3mf'] }]);
    assert.equal(r.path, path.join(h.folder, 'out', 'model.3mf'), 'the extension is added');
    assert.equal(fs.readFileSync(r.path, 'latin1').slice(0, 4), 'PK\u0003\u0004');
    assert.deepEqual(fs.readdirSync(path.join(h.folder, 'out')), ['model.3mf'], 'no temp file left');
    assert.equal(h.settings.get().lastExportFolder, path.join(h.folder, 'out'));
    assert.deepEqual(await h.handlers.openPath(r.path), { ok: true });
    assert.deepEqual(h.handlers.showInFolder(r.path), { ok: true });
    assert.deepEqual(h.opened, [['open', r.path], ['show', r.path]]);
    // Paths that were not exported in this session never open.
    assert.equal((await h.handlers.openPath('C:\\Windows\\System32\\calc.exe')).ok, false);
    // The next export starts in the last folder.
    await h.handlers.exportFile({ input: {}, format: 'stl' });
    assert.equal(path.dirname(h.dialog.last.defaultPath), path.join(h.folder, 'out'));
  } finally { h.cleanup(); }
});

test('an exporter error (part too big) is reported and no file is written', async () => {
  const message = 'The part (300.0 x 40.0 x 30.0 mm) does not fit the 256 x 256 x 250 mm print volume';
  const h = harness({ exporter: () => { throw Error(message); } });
  try {
    h.setSaveAs(path.join(h.folder, 'out', 'big.3mf'));
    fs.writeFileSync(path.join(h.folder, 'out', 'big.3mf'), 'previous export');
    const r = await h.handlers.exportFile({ input: {}, format: '3mf' });
    assert.deepEqual(r, { ok: false, message });
    assert.equal(fs.readFileSync(path.join(h.folder, 'out', 'big.3mf'), 'utf8'), 'previous export', 'the old file is untouched');
    assert.deepEqual(fs.readdirSync(path.join(h.folder, 'out')), ['big.3mf']);
    assert.equal(h.handlers.exportBusy(), false);
  } finally { h.cleanup(); }
});

test('export: cancel, invalid sizes, unknown format and one export at a time', async () => {
  const h = harness({ cancel: true });
  try {
    assert.deepEqual(await h.handlers.exportFile({ input: {}, format: '3mf' }), { ok: false, canceled: true });
    assert.match((await h.handlers.exportFile({ input: { peg_spacing: 500 }, format: '3mf' })).message, /marked in red/);
    assert.match((await h.handlers.exportFile({ input: {}, format: 'exe' })).message, /3MF or STL/);
    assert.match((await h.handlers.exportFile(null)).message, /3MF or STL/);
    let release;
    h.dialog.showSaveDialog = () => new Promise(r => { release = r; });
    const first = h.handlers.exportFile({ input: {}, format: 'stl' });
    assert.equal(h.handlers.exportBusy(), true);
    assert.match((await h.handlers.exportFile({ input: {}, format: 'stl' })).message, /already running/);
    release({ canceled: true });
    await first;
    assert.equal(h.handlers.exportBusy(), false);
  } finally { h.cleanup(); }
});

test('atomic write replaces the destination and cleans up after a failure', async () => {
  const folder = tmp('rmb-atomic-');
  try {
    const file = path.join(folder, 'a.stl');
    fs.writeFileSync(file, 'old');
    await writeFileAtomic(file, Buffer.from('new'));
    assert.equal(fs.readFileSync(file, 'utf8'), 'new');
    await assert.rejects(writeFileAtomic(path.join(folder, 'missing', 'b.stl'), Buffer.from('x')), { code: 'ENOENT' });
    assert.deepEqual(fs.readdirSync(folder), ['a.stl']);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('external links and presets go through the handlers', async () => {
  const h = harness();
  try {
    assert.equal((await h.handlers.openExternal('https://evil.example')).ok, false);
    assert.equal((await h.handlers.openExternal('https://github.com/TechSavageWorks/Ruckus-Mount-Builder')).ok, true);
    assert.equal(h.handlers.presetsSave('Garage', { peg_spacing: 90, not_a_param: 4 }).presets[0].values.not_a_param, undefined);
    assert.equal(h.handlers.presetsSave('', {}).ok, false);
    assert.deepEqual(h.handlers.presetsRemove('garage'), { ok: true, presets: [] });
    const s = h.handlers.settingsSet({ theme: 'dark', lastValues: { peg_spacing: 85, nope: 1 } });
    assert.equal(s.theme, 'dark');
    assert.deepEqual(s.lastValues, { peg_spacing: 85 });
  } finally { h.cleanup(); }
});

// ---------- handlers with the real core ----------
test('real core: default mount builds, checks pass, and exports a 3MF and an STL', async () => {
  const h = harness({ core: { loadCore: undefined } });
  const real = createHandlers({ settings: h.settings, dialog: h.dialog, shell: h.shell, appVersion: '0.0.0-test', downloadsDir: h.folder });
  try {
    const schema = real.schema();
    assert.equal(schema.ok, true);
    assert(schema.params.length > 10);
    for (const p of schema.params) {
      assert(p.label && !/_/.test(p.label), p.name + ' has a plain-word label');
      assert(p.help, p.name + ' has help text');
    }
    const r = await real.build(schema.defaults);
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert(r.part.triangleCount > 100);
    assert(r.checks.length > 0 && r.checks.every(c => c.ok), 'default hinge checks pass');
    assert(Number.isFinite(r.reach.wing_a) && Number.isFinite(r.reach.wing_b));
    const size = r.part.bbox.max.map((v, i) => v - r.part.bbox.min[i]);
    assert(size.every(v => v > 1 && v < 256), 'fits the bed: ' + size);
    h.setSaveAs(path.join(h.folder, 'out', 'real.3mf'));
    const a = await real.exportFile({ input: schema.defaults, format: '3mf' });
    assert.equal(a.ok, true, a.message);
    const zip = fs.readFileSync(a.path);
    assert.equal(zip.subarray(0, 4).toString('latin1'), 'PK\u0003\u0004');
    assert(zip.includes('3D/3dmodel.model'));
    h.setSaveAs(path.join(h.folder, 'out', 'real.stl'));
    const b = await real.exportFile({ input: schema.defaults, format: 'stl' });
    assert.equal(b.ok, true, b.message);
    const stl = fs.readFileSync(b.path);
    assert.equal(stl.length, 84 + 50 * stl.readUInt32LE(80));
    assert.equal(stl.readUInt32LE(80), r.part.triangleCount);
  } finally { h.cleanup(); }
});

test('transferable parts copy only the used bytes of a view', () => {
  const big = new Float32Array(20);
  const view = new Float32Array(big.buffer, 8, 9);
  const t = transferablePart({ positions: view, indices: [0, 1, 2], bbox: { min: [0, 0, 0], max: [1, 1, 1] }, volume: 1 });
  assert.equal(t.positions.byteLength, 36);
  assert.equal(t.triangleCount, 1);
});

// ---------- preload and main ----------
function loadPreload() {
  const exposed = {}; const invoked = []; const listeners = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      invoke: (channel, ...args) => { invoked.push([channel, ...args]); return Promise.resolve(null); },
      on: (channel, fn) => { (listeners[channel] ||= []).push(fn); },
      removeListener: (channel, fn) => { listeners[channel] = (listeners[channel] || []).filter(x => x !== fn); },
    },
  };
  const source = read('app/preload.cjs');
  const fn = vm.runInThisContext(Module.wrap(source), { filename: 'preload.cjs' });
  const mod = { exports: {} };
  fn(mod.exports, id => { if (id === 'electron') return electron; throw Error('preload may only require electron, not ' + id); }, mod, 'preload.cjs', path.join(root, 'app'));
  return { api: exposed.rmb, invoked, listeners };
}

test('preload exposes only window.rmb, and every channel it uses is handled in main', async () => {
  const { api, invoked, listeners } = loadPreload();
  assert(Object.isFrozen(api));
  await api.info(); await api.schema(); await api.build({ a: 1 }); await api.exportFile({ format: '3mf' }); await api.openInBambu({});
  await api.settings.get(); await api.settings.set({ theme: 'dark' });
  await api.presets.list(); await api.presets.save('n', {}); await api.presets.remove('n');
  await api.openPath('x'); await api.showInFolder('x'); await api.openDataFolder(); await api.openExternal('https://github.com');
  const u = api.updates;
  await u.getUpdateStatus(); await u.checkUpdate(); await u.downloadUpdate(); await u.installUpdate(); await u.postpone('1.0.0'); await u.setAutomatic('yes'); await u.openReleaseInfo('x');
  assert.deepEqual(invoked.find(c => c[0] === 'rmb:update-auto'), ['rmb:update-auto', false], 'only a real true turns checks on');
  const seen = [];
  const off = u.onUpdateStatus(s => seen.push(s));
  listeners['rmb:update-status'][0]({}, { phase: 'available' });
  off();
  assert.deepEqual(seen, [{ phase: 'available' }]);
  assert.equal(listeners['rmb:update-status'].length, 0);
  const main = read('app/main.cjs');
  const handled = new Set([...main.matchAll(/handle\('(rmb:[a-z-]+)'/g)].map(m => m[1]));
  for (const [channel] of invoked) assert(handled.has(channel), channel + ' is handled in main.cjs');
  assert.equal(handled.size, new Set(invoked.map(c => c[0])).size, 'no unused handlers');
});

test('main process keeps the window rules: single instance, sender checks, no navigation, locked session', () => {
  const main = read('app/main.cjs');
  new vm.Script(Module.wrap(main), { filename: 'main.cjs' });
  assert.match(main, /requestSingleInstanceLock\(\)/);
  assert.match(main, /event\.sender !== mainWindow\.webContents/);
  assert.match(main, /will-navigate', event => event\.preventDefault\(\)/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /return \{ action: 'deny' \}/);
  assert.match(main, /setPermissionRequestHandler\(\(_contents, _permission, callback\) => callback\(false\)\)/);
  assert.match(main, /webRequest\.onBeforeRequest/);
  assert.match(main, /path\.join\(app\.getPath\('appData'\), PRODUCT\)/);
  assert.match(main, /windowPreferences\(preload\)/);
  assert.match(main, /!app\.isPackaged && process\.env\.RMB_PROFILE_DIR/, 'the profile override only works in development');
});

test('package build settings: identity, icon, unpacked geometry engine and the files the app loads', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.build.productName, 'Ruckus Mount Builder');
  assert.equal(pkg.build.executableName, 'Ruckus Mount Builder');
  assert.deepEqual(pkg.build.asarUnpack, ['node_modules/manifold-3d/**']);
  assert.equal(pkg.build.portable.artifactName, 'Ruckus_Mount_Builder_${version}_Windows_${arch}.exe');
  assert(pkg.build.files.includes('assets/icon.png'));
  assert(fs.existsSync(path.join(root, 'assets/icon.png')) && fs.existsSync(path.join(root, 'assets/icon.ico')));
  const ico = fs.readFileSync(path.join(root, 'assets/icon.ico'));
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) sizes.push(ico[6 + 16 * i] || 256);
  assert.deepEqual(sizes, [16, 24, 32, 48, 64, 128, 256]);
  // Every file the page references exists.
  const html = read('app/ui/index.html');
  for (const [, ref] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) assert(fs.existsSync(path.join(root, 'app/ui', ref)), ref);
});

test('repository layout check passes and catches stray root files', () => {
  const { check } = require('../scripts/check-layout.cjs');
  const folder = tmp('rmb-layout-');
  try {
    for (const name of ['app', 'docs', 'node_modules', 'dist']) fs.mkdirSync(path.join(folder, name));
    fs.writeFileSync(path.join(folder, 'package.json'), '{}');
    fs.writeFileSync(path.join(folder, '.gitignore'), 'node_modules/\n*.log\n');
    fs.writeFileSync(path.join(folder, 'debug.log'), '');
    assert.deepEqual(check(folder, { useGit: false }).unexpected, []);
    fs.writeFileSync(path.join(folder, 'Ruckus_Mount_v11.3mf'), '');
    assert.deepEqual(check(folder, { useGit: false }).unexpected, ['Ruckus_Mount_v11.3mf']);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

// ---------- renderer helpers ----------
test('number formatting and parsing for the size boxes', () => {
  assert.equal(F.formatValue(0.30000000000000004, 0.05), '0.30');
  assert.equal(F.formatValue(80, 0.5), '80.0');
  assert.equal(F.formatValue(3, 1), '3');
  assert.equal(F.formatValue(1.25, 0.1), '1.25');
  assert.equal(F.parseNumber(' 1,5 '), 1.5);
  assert.equal(F.parseNumber('.5'), 0.5);
  assert(Number.isNaN(F.parseNumber('1.2.3')));
  assert(Number.isNaN(F.parseNumber('')));
  assert.equal(F.unitLabel('deg'), '°');
  assert.equal(F.formatBytes(2621440), '2.5 MB');
});

test('release notes are escaped before the small Markdown subset is applied', () => {
  const html = F.safeMarkdown(['**Faster** builds', '<img src=x onerror=alert(1)>', '`code`'], 0);
  assert.equal(html, '<ul><li><strong>Faster</strong> builds</li><li>&lt;img src=x onerror=alert(1)&gt;</li><li><code>code</code></li></ul>');
  assert(!/<img|<script|href=/.test(F.safeMarkdown('## Hi\n- [link](javascript:alert(1))\n<script>x</script>')));
  assert.equal((F.safeMarkdown(['a', 'b', 'c', 'd', 'e'], 2).match(/<li>/g) || []).length, 2);
});

test('update card wording follows the state and never claims "up to date" after a failure', () => {
  const p = s => F.updatePresentation({ current: '1.0.0', ...s });
  assert.equal(p({ phase: 'available', version: '1.1.0', available: true }).actionLabel, 'Download update');
  const d = p({ phase: 'downloading', version: '1.1.0', available: true, size: 2621440, bytes: 1258291 });
  assert.equal(d.progressLabel, '1.2 MB of 2.5 MB');
  assert.equal(d.percent, 47);
  assert.equal(d.actionLabel, 'Downloading...');
  assert.equal(d.actionDisabled, true);
  assert.equal(p({ phase: 'verifying', size: 10, bytes: 10 }).percent, 100);
  assert.equal(p({ phase: 'ready', ready: true, version: '1.1.0', available: true }).actionLabel, 'Review and restart');
  assert.equal(p({ phase: 'error', errorKind: 'download', available: true }).actionLabel, 'Retry download');
  const offline = p({ phase: 'error', errorKind: 'check', message: 'You seem to be offline.' });
  assert.equal(offline.title, 'Update needs attention');
  assert.equal(offline.tone, 'error');
  assert.equal(p({ phase: 'current' }).title, 'You are up to date');
  assert.equal(p({ phase: 'checking' }).spinning, true);
  // The notice: never for quiet background results, never while postponed or installing.
  assert.equal(F.noticeVisible({ phase: 'current' }), false);
  assert.equal(F.noticeVisible({ phase: 'current', manual: true }), true);
  assert.equal(F.noticeVisible({ phase: 'error', errorKind: 'check' }), false);
  assert.equal(F.noticeVisible({ phase: 'error', errorKind: 'check', manual: true }), true);
  assert.equal(F.noticeVisible({ phase: 'available', postponed: true }), false);
  assert.equal(F.noticeVisible({ phase: 'installing' }), false);
  assert.equal(F.noticeVisible({ phase: 'ready' }), true);
});

test('renderer scripts parse and reference only ids that exist in index.html', () => {
  const html = read('app/ui/index.html');
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  for (const file of ['app.js', 'updates.js', 'dialogs.js', 'viewer.js', 'icons.js', 'format.js']) {
    const src = read('app/ui/' + file);
    new vm.Script(src, { filename: file });
    for (const [, id] of src.matchAll(/(?:\$|getElementById)\('([A-Za-z][\w-]*)'\)/g)) assert(ids.has(id), file + ' uses #' + id);
  }
});

// ---------- Open in Bambu Studio ----------
test('Bambu Studio is found in the usual folders, the saved choice or the registry', async () => {
  const env = { ProgramFiles: 'C:\\Program Files', ProgramW6432: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' };
  const candidates = bambu.candidatePaths(env);
  assert.equal(candidates[0], 'C:\\Program Files\\Bambu Studio\\bambu-studio.exe');
  assert.ok(candidates.includes('C:\\Users\\u\\AppData\\Local\\Programs\\Bambu Studio\\bambu-studio.exe'));
  assert.equal(new Set(candidates).size, candidates.length, 'no duplicate folders');

  assert.equal(bambu.parseRegValue('\r\nHKEY\\x\r\n    InstallLocation    REG_SZ    D:\\Apps\\Bambu Studio\r\n', 'InstallLocation')[0], 'D:\\Apps\\Bambu Studio\\bambu-studio.exe');
  assert.equal(bambu.parseRegValue('    DisplayIcon    REG_SZ    D:\\B\\bambu-studio.exe,0', 'DisplayIcon'), 'D:\\B\\bambu-studio.exe');
  assert.equal(bambu.parseRegValue('    (Default)    REG_SZ    "D:\\B S\\bambu-studio.exe" "%1"', ''), 'D:\\B S\\bambu-studio.exe');
  assert.equal(bambu.parseRegValue('ERROR: not found', 'InstallLocation'), null);
  assert.equal(bambu.looksLikeBambu('C:\\x\\bambu-studio.exe'), true);
  assert.equal(bambu.looksLikeBambu('C:\\Windows\\System32\\cmd.exe'), false);

  const has = files => f => files.includes(f);
  const none = (_c, _a, _o, cb) => cb(Error('missing'), '');
  assert.equal(await bambu.findBambuStudio({ platform: 'linux' }), null);
  assert.equal(await bambu.findBambuStudio({ platform: 'win32', env, run: none, exists: has([candidates[0]]) }), candidates[0]);
  assert.equal(await bambu.findBambuStudio({ platform: 'win32', env, run: none, saved: 'E:\\BS\\bambu-studio.exe', exists: has(['E:\\BS\\bambu-studio.exe', candidates[0]]) }), 'E:\\BS\\bambu-studio.exe');
  assert.equal(await bambu.findBambuStudio({ platform: 'win32', env, run: none, saved: 'C:\\evil.exe', exists: () => false }), null, 'a non-Bambu saved path is ignored');
  const reg = (_c, args, _o, cb) => cb(null, args[1].endsWith('Uninstall\\Bambu Studio') && args[3] === 'InstallLocation' ? '    InstallLocation    REG_SZ    F:\\Bambu Studio\n' : '');
  assert.equal(await bambu.findBambuStudio({ platform: 'win32', env, run: reg, exists: has(['F:\\Bambu Studio\\bambu-studio.exe']) }), 'F:\\Bambu Studio\\bambu-studio.exe');
});

test('Bambu Studio is started detached with the project, and a start failure is reported', async () => {
  const { EventEmitter } = require('node:events');
  const calls = [];
  const fake = fail => (exe, args, opts) => {
    calls.push({ exe, args, opts });
    const child = new EventEmitter(); child.pid = 42; child.unref = () => { child.unrefed = true; };
    setImmediate(() => fail ? child.emit('error', Error('ENOENT')) : child.emit('spawn'));
    return child;
  };
  assert.deepEqual(await bambu.openInBambuStudio('C:\\B\\bambu-studio.exe', 'C:\\p\\a.3mf', { spawn: fake(false) }), { pid: 42 });
  assert.deepEqual(calls[0].args, ['C:\\p\\a.3mf']);
  assert.equal(calls[0].opts.detached, true);
  await assert.rejects(bambu.openInBambuStudio('C:\\B\\bambu-studio.exe', 'C:\\p\\a.3mf', { spawn: fake(true) }), /did not start/);
});

test('Open in Bambu Studio writes the project to the app folder without a save dialog and launches it', async () => {
  const launched = [];
  const h = harness({ extra: { findBambuStudio: async () => 'C:\\B\\bambu-studio.exe', launchBambuStudio: async (exe, file) => { launched.push([exe, file]); } } });
  try {
    const r = await h.handlers.openInBambu({ input: { peg_spacing: 80, hinge_gap: 1 } });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.opened, true);
    assert.equal(h.dialog.last, undefined, 'no save dialog');
    assert.equal(path.dirname(r.path), path.join(h.folder, 'profile', 'Opened in Bambu Studio'));
    assert.equal(r.name, 'Ruckus Mount - fold-open - gap 1.0 mm.3mf');
    assert.equal(fs.readFileSync(r.path, 'latin1').slice(0, 4), 'PK\u0003\u0004');
    assert.deepEqual(launched, [['C:\\B\\bambu-studio.exe', r.path]]);
    assert.deepEqual(h.handlers.showInFolder(r.path), { ok: true }, 'the opened copy can be shown');
    assert.equal(h.settings.get().lastExportFolder || '', '', 'the save folder is not changed');
    // Opening again replaces the same file.
    const again = await h.handlers.openInBambu({ input: { peg_spacing: 80, hinge_gap: 1 } });
    assert.equal(again.path, r.path);
    assert.deepEqual(fs.readdirSync(path.dirname(r.path)), [r.name]);
    // Sizes in red are refused before anything is written or started.
    const bad = await h.handlers.openInBambu({ input: { peg_spacing: 200 } });
    assert.equal(bad.ok, false);
    assert.match(bad.message, /marked in red/);
    assert.equal(launched.length, 2);
  } finally { h.cleanup(); }
});

test('Open in Bambu Studio asks for bambu-studio.exe when it is not found, and remembers it', async () => {
  const launched = [];
  let finds = 0;
  const h = harness({ extra: { findBambuStudio: async ({ saved }) => { finds++; return saved || null; }, launchBambuStudio: async (exe, file) => { launched.push([exe, file]); } } });
  try {
    let pick = { canceled: true, filePaths: [] };
    h.dialog.showOpenDialog = async (_w, opts) => { h.dialog.lastOpen = opts; return pick; };
    const canceled = await h.handlers.openInBambu({ input: {} });
    assert.deepEqual([canceled.ok, canceled.canceled], [false, true]);
    assert.equal(launched.length, 0);
    assert.ok(!fs.existsSync(path.join(h.folder, 'profile', 'Opened in Bambu Studio')), 'nothing written when canceled');

    pick = { canceled: false, filePaths: [path.join(h.folder, 'notepad.exe')] };
    assert.match((await h.handlers.openInBambu({ input: {} })).message, /not Bambu Studio/);

    const exe = path.join(h.folder, 'Bambu Studio', 'bambu-studio.exe');
    pick = { canceled: false, filePaths: [exe] };
    const r = await h.handlers.openInBambu({ input: {} });
    assert.equal(r.ok, true, r.message);
    assert.equal(h.settings.get().bambuStudioPath, exe);
    assert.deepEqual(launched, [[exe, r.path]]);
    assert.deepEqual(await h.handlers.bambuStudio(), { path: exe });
    assert.ok(finds >= 4);
  } finally { h.cleanup(); }
});

test('Open in Bambu Studio keeps the saved project when Bambu Studio does not start', async () => {
  const h = harness({ extra: { findBambuStudio: async () => 'C:\\B\\bambu-studio.exe', launchBambuStudio: async () => { throw Error('Bambu Studio did not start: ENOENT'); } } });
  try {
    const r = await h.handlers.openInBambu({ input: {} });
    assert.equal(r.ok, false);
    assert.ok(fs.existsSync(r.path));
    assert.match(r.message, /did not start.*project was saved/);
  } finally { h.cleanup(); }
});
