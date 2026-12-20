'use strict';
// Main-process handlers behind window.rmb (see docs/ARCHITECTURE.md). No Electron import: main.cjs
// passes the dialog, shell and window in, and tests pass stubs. The geometry and export modules in
// app/core are loaded lazily on first use, so a missing or failing module only disables what needs it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { cleanValues } = require('./desktop-settings.cjs');
const { exportFileName, fileFilters, externalUrl, FORMATS } = require('./desktop-policy.cjs');
const bambu = require('./bambu-studio.cjs');

const CORE_FILES = { params: 'params.cjs', geometry: 'geometry.cjs', checks: 'checks.cjs', stl: 'stl.cjs', bambu3mf: 'bambu3mf.cjs' };

function defaultCoreLoader(dir = path.join(__dirname, 'core')) {
  return name => require(path.join(dir, CORE_FILES[name]));
}

// Write next to the destination, flush, then rename over it: a failed export never leaves a
// partial file behind. Windows can briefly lock a file (antivirus, a slicer reading it), so a
// locked destination is retried a few times before giving up.
async function writeFileAtomic(file, data, { retries = 4, delay = 150 } = {}) {
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + crypto.randomBytes(5).toString('hex') + '.tmp');
  try {
    const fd = fs.openSync(temp, 'wx', 0o644);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temp, file); return; }
      catch (error) {
        if (attempt >= retries || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

function friendlyWriteError(error, file) {
  if (['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) return 'Windows would not let the app write ' + path.basename(file) + '. Close it in other programs (for example Bambu Studio) or choose another name or folder.';
  if (error.code === 'ENOSPC') return 'The drive is full. Free some space or choose another drive.';
  if (error.code === 'ENOENT') return 'That folder no longer exists. Choose another folder.';
  return error.message || String(error);
}

function publicParam(p) {
  const out = {};
  for (const key of ['name', 'label', 'group', 'unit', 'default', 'min', 'max', 'step', 'help', 'advanced', 'derived', 'formula']) {
    if (p[key] !== undefined && typeof p[key] !== 'function') out[key] = p[key];
  }
  return out;
}

function transferablePart(part) {
  const slice = view => view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
  const positions = part.positions instanceof Float32Array ? part.positions : Float32Array.from(part.positions);
  const indices = part.indices instanceof Uint32Array ? part.indices : Uint32Array.from(part.indices);
  return {
    positions: slice(positions), indices: slice(indices),
    bbox: { min: Array.from(part.bbox.min), max: Array.from(part.bbox.max) },
    volume: Number(part.volume), triangleCount: Number(part.triangleCount) || indices.length / 3,
  };
}

// Only the newest request waits while a build runs; older waiting requests resolve as superseded.
function createBuildQueue(run) {
  let pending = null, running = false;
  async function pump() {
    running = true;
    while (pending) {
      const job = pending; pending = null;
      let result;
      try { result = await run(job.input); }
      catch (error) { result = { ok: false, errors: [{ name: null, message: 'The part could not be built: ' + (error.message || error) }], warnings: [] }; }
      job.resolve(result);
    }
    running = false;
  }
  const request = input => new Promise(resolve => {
    if (pending) pending.resolve({ ok: false, superseded: true });
    pending = { input, resolve };
    if (!running) pump();
  });
  request.busy = () => running;
  return request;
}

function createHandlers({
  loadCore = defaultCoreLoader(), settings, dialog, shell, getWindow = () => null,
  appVersion = '0.0.0', downloadsDir = '', dataDir = '', log = () => {},
  findBambuStudio = bambu.findBambuStudio, launchBambuStudio = bambu.openInBambuStudio,
} = {}) {
  const modules = {};
  const core = name => {
    if (!modules[name]) {
      try { modules[name] = loadCore(name); }
      catch (error) { throw Object.assign(Error('The ' + name + ' module is not available: ' + error.message), { cause: error }); }
    }
    return modules[name];
  };
  const exported = new Set();
  let exporting = false;
  let lastBuilt = null; // { key, part }

  function inputNames() {
    try { return new Set(core('params').PARAMS.filter(p => !p.derived).map(p => p.name)); }
    catch { return null; }
  }
  function resolveInput(input) {
    const params = core('params');
    const clean = cleanValues(input, inputNames());
    const r = params.resolve(clean);
    return { values: r.values, errors: Array.isArray(r.errors) ? r.errors : [], warnings: Array.isArray(r.warnings) ? r.warnings : [] };
  }
  function runChecks(values) {
    let checks = [], reach = null;
    try { checks = (core('checks').hingeChecks(values) || []).map(c => ({ id: c.id, label: c.label, value: c.value, min: c.min, ok: !!c.ok, unit: c.unit || 'mm', help: c.help || '' })); }
    catch (error) { log('Hinge checks failed: ' + error.message); }
    try { reach = core('checks').openedReach(values) || null; }
    catch (error) { log('Opened reach failed: ' + error.message); }
    return { checks, reach };
  }
  async function partFor(values) {
    const key = JSON.stringify(values);
    if (lastBuilt && lastBuilt.key === key) return lastBuilt.part;
    const part = await core('geometry').buildMount(values);
    if (!part || !part.positions || !part.indices || !part.bbox) throw Error('The geometry module returned no mesh');
    lastBuilt = { key, part };
    return part;
  }
  async function build(input) {
    let resolved;
    try { resolved = resolveInput(input); }
    catch (error) { return { ok: false, values: {}, errors: [{ name: null, message: error.message }], warnings: [], checks: [], reach: null }; }
    const { values, errors, warnings } = resolved;
    const { checks, reach } = runChecks(values);
    const base = { values, errors, warnings, checks, reach };
    if (errors.length) return { ok: false, ...base };
    try {
      const part = await partFor(values);
      return { ok: true, ...base, part: transferablePart(part) };
    } catch (error) {
      log('Build failed: ' + (error.stack || error.message));
      return { ok: false, ...base, errors: [{ name: null, message: 'The part could not be built: ' + error.message }] };
    }
  }
  const queuedBuild = createBuildQueue(build);

  function exportFolder() {
    const saved = settings ? settings.get().lastExportFolder : '';
    try { if (saved && fs.statSync(saved).isDirectory()) return saved; } catch { /* fall back */ }
    return downloadsDir;
  }

  async function projectBytes(values, format) {
    try {
      const part = await partFor(values);
      const bytes = format === '3mf'
        ? core('bambu3mf').toBambu3mf(part, { name: 'Ruckus Mount (fold-open)', plateName: 'Ruckus Mount', values, appVersion })
        : core('stl').toBinaryStl(part, 'Ruckus Mount Builder ' + appVersion + ' fold-open, gap ' + values.hinge_gap + ' mm');
      return { ok: true, bytes };
    } catch (error) {
      log('Export failed before writing: ' + (error.stack || error.message));
      return { ok: false, message: error.message || String(error) };
    }
  }

  // Projects opened straight in Bambu Studio are written here, without a save dialog. The folder is
  // the app's own, so a file of the same name is simply replaced; only the newest few are kept.
  const openedFolder = () => path.join(dataDir, 'Opened in Bambu Studio');
  const KEEP_OPENED = 20;
  function pruneOpened(folder, keep) {
    try {
      const files = fs.readdirSync(folder).filter(n => /\.3mf$/i.test(n))
        .map(n => ({ file: path.join(folder, n), time: fs.statSync(path.join(folder, n)).mtimeMs }))
        .sort((a, b) => b.time - a.time);
      for (const { file } of files.slice(keep)) { try { fs.rmSync(file, { force: true }); exported.delete(file.toLowerCase()); } catch { /* in use */ } }
    } catch { /* nothing to prune */ }
  }

  async function bambuStudioPath(ask) {
    const saved = settings ? settings.get().bambuStudioPath : '';
    const found = await findBambuStudio({ saved });
    if (found || !ask) return found;
    const choice = await dialog.showOpenDialog(getWindow() || undefined, {
      title: 'Find Bambu Studio (bambu-studio.exe)',
      defaultPath: process.env.ProgramFiles || undefined,
      buttonLabel: 'Use this Bambu Studio',
      filters: [{ name: 'Bambu Studio', extensions: ['exe'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    if (!choice || choice.canceled || !choice.filePaths || !choice.filePaths[0]) return null;
    const picked = path.resolve(choice.filePaths[0]);
    if (!bambu.looksLikeBambu(picked)) throw Error('That is not Bambu Studio. Choose bambu-studio.exe in the Bambu Studio folder.');
    try { settings && settings.setPrivate({ bambuStudioPath: picked }); } catch (error) { log('Could not remember Bambu Studio: ' + error.message); }
    return picked;
  }

  async function openInBambu(request) {
    if (exporting) return { ok: false, message: 'An export is already running.' };
    exporting = true;
    try {
      let resolved;
      try { resolved = resolveInput(request && request.input); }
      catch (error) { return { ok: false, message: error.message }; }
      if (resolved.errors.length) return { ok: false, message: 'Fix the sizes marked in red before opening the project.' };
      const values = resolved.values;
      let exe;
      try { exe = await bambuStudioPath(true); }
      catch (error) { return { ok: false, message: error.message }; }
      if (!exe) return { ok: false, canceled: true, message: 'Bambu Studio was not found.' };
      const made = await projectBytes(values, '3mf');
      if (!made.ok) return made;
      const folder = openedFolder();
      fs.mkdirSync(folder, { recursive: true });
      const name = exportFileName(values, '3mf');
      const stem = name.replace(/\.3mf$/i, '');
      let file = null, lastError = null;
      // Bambu Studio may still hold the previous copy of this name open; then a numbered copy is used.
      for (let n = 1; n <= 9 && !file; n++) {
        const candidate = path.join(folder, n === 1 ? name : stem + ' (' + n + ').3mf');
        try { await writeFileAtomic(candidate, made.bytes, { retries: 1 }); file = candidate; }
        catch (error) { lastError = error; if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) break; }
      }
      if (!file) {
        log('Open in Bambu Studio: write failed: ' + (lastError && lastError.message));
        return { ok: false, message: friendlyWriteError(lastError || Error('write failed'), path.join(folder, name)) };
      }
      exported.add(file.toLowerCase());
      pruneOpened(folder, KEEP_OPENED);
      try { await launchBambuStudio(exe, file); }
      catch (error) {
        log('Open in Bambu Studio failed: ' + error.message);
        return { ok: false, path: file, message: error.message + ' The project was saved; open it from Bambu Studio\u2019s File menu.' };
      }
      log('Opened ' + file + ' (' + made.bytes.length + ' bytes) in ' + exe);
      return { ok: true, path: file, name: path.basename(file), folder, format: '3mf', bytes: made.bytes.length, opened: true };
    } finally { exporting = false; }
  }

  async function exportFile(request) {
    const format = request && typeof request.format === 'string' ? request.format.toLowerCase() : '';
    if (!FORMATS[format]) return { ok: false, message: 'Choose 3MF or STL.' };
    if (exporting) return { ok: false, message: 'An export is already running.' };
    exporting = true;
    try {
      let resolved;
      try { resolved = resolveInput(request.input); }
      catch (error) { return { ok: false, message: error.message }; }
      if (resolved.errors.length) return { ok: false, message: 'Fix the sizes marked in red before exporting.' };
      const values = resolved.values;
      const name = exportFileName(values, format);
      const choice = await dialog.showSaveDialog(getWindow() || undefined, {
        title: format === '3mf' ? 'Save the Bambu Studio project' : 'Save the STL model',
        defaultPath: path.join(exportFolder(), name),
        buttonLabel: 'Save',
        filters: fileFilters(format),
        properties: ['showOverwriteConfirmation', 'createDirectory'],
      });
      if (!choice || choice.canceled || !choice.filePath) return { ok: false, canceled: true };
      let file = path.resolve(choice.filePath);
      if (path.extname(file).toLowerCase() !== '.' + FORMATS[format].extension) file += '.' + FORMATS[format].extension;
      const made = await projectBytes(values, format);
      if (!made.ok) return made;
      const bytes = made.bytes;
      try { await writeFileAtomic(file, bytes); }
      catch (error) {
        log('Export write failed: ' + error.message);
        return { ok: false, message: friendlyWriteError(error, file) };
      }
      exported.add(file.toLowerCase());
      try { settings && settings.setPrivate({ lastExportFolder: path.dirname(file) }); } catch (error) { log('Could not remember the export folder: ' + error.message); }
      log('Exported ' + format + ' (' + bytes.length + ' bytes) to ' + file);
      return { ok: true, path: file, name: path.basename(file), folder: path.dirname(file), format, bytes: bytes.length };
    } finally { exporting = false; }
  }

  function knownPath(value) {
    if (typeof value !== 'string' || !value) return null;
    const file = path.resolve(value);
    return exported.has(file.toLowerCase()) && fs.existsSync(file) ? file : null;
  }

  return {
    exportBusy: () => exporting,
    buildBusy: () => queuedBuild.busy(),
    info: () => ({ version: appVersion, dataFolder: dataDir }),
    schema() {
      try {
        const { GROUPS, PARAMS, defaults } = core('params');
        return { ok: true, groups: GROUPS.map(g => ({ id: g.id, label: g.label })), params: PARAMS.map(publicParam), defaults: defaults() };
      } catch (error) {
        log('Schema failed: ' + error.message);
        return { ok: false, message: error.message, groups: [], params: [], defaults: {} };
      }
    },
    build: input => queuedBuild(input),
    exportFile,
    openInBambu,
    bambuStudio: async () => ({ path: await bambuStudioPath(false) || '' }),
    settingsGet: () => settings.get(),
    settingsSet: patch => settings.setPublic(patch, inputNames()),
    presetsList: () => settings.presets(),
    presetsSave(name, input) {
      try { return { ok: true, presets: settings.savePreset(name, input, inputNames()) }; }
      catch (error) { return { ok: false, message: error.message }; }
    },
    presetsRemove(name) {
      try { return { ok: true, presets: settings.removePreset(name) }; }
      catch (error) { return { ok: false, message: error.message }; }
    },
    async openPath(value) {
      const file = knownPath(value);
      if (!file) return { ok: false, message: 'That file is no longer available.' };
      const error = await shell.openPath(file);
      return error ? { ok: false, message: error } : { ok: true };
    },
    showInFolder(value) {
      const file = knownPath(value);
      if (!file) return { ok: false, message: 'That file is no longer available.' };
      shell.showItemInFolder(file);
      return { ok: true };
    },
    async openDataFolder() {
      if (!dataDir) return { ok: false, message: 'No data folder.' };
      fs.mkdirSync(dataDir, { recursive: true });
      const error = await shell.openPath(dataDir);
      return error ? { ok: false, message: error } : { ok: true };
    },
    async openExternal(value) {
      const url = externalUrl(value);
      if (!url) return { ok: false, message: 'Only GitHub links open from the app.' };
      await shell.openExternal(url);
      return { ok: true };
    },
  };
}

module.exports = { createHandlers, createBuildQueue, writeFileAtomic, transferablePart, publicParam, defaultCoreLoader };
