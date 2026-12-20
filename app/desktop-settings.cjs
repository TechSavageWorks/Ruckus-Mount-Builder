'use strict';
// Per-user settings in settings.json: theme, window bounds, last values, last export folder,
// presets, update preferences and panel layout. Every write re-reads the file, changes only
// the fields this version owns and keeps everything else, so an older app version (after a
// rollback) never wipes fields a newer one added. Writes are atomic (temp file + rename).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const THEMES = ['system', 'light', 'dark'];
const PROJECTIONS = ['orthographic', 'perspective'];
const MAX_PRESETS = 100;
const NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }

// Plain-number parameter maps only: { name: finite number }.
function cleanValues(input, known) {
  const out = {};
  if (!isObject(input)) return out;
  for (const [name, value] of Object.entries(input)) {
    if (!NAME_PATTERN.test(name) || (known && !known.has(name))) continue;
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof n === 'number' && Number.isFinite(n)) out[name] = n;
  }
  return out;
}

function presetName(value) {
  const name = String(value == null ? '' : value).replace(/[\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim();
  if (!name) throw Error('Enter a name for the preset.');
  if (name.length > 60) throw Error('Use a name of 60 characters or fewer.');
  return name;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

function createSettingsStore(file, { log = () => {} } = {}) {
  let cache = {};
  function readRaw() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
      if (error.code !== 'ENOENT') log('Settings could not be read: ' + error.message);
      return error.code === 'ENOENT' ? {} : cache;
    }
    try {
      const data = JSON.parse(text);
      if (isObject(data)) { cache = data; return data; }
      throw Error('not an object');
    } catch (error) {
      // Keep the unreadable file for inspection instead of silently overwriting it.
      const aside = file + '.unreadable-' + Date.now();
      try { fs.renameSync(file, aside); log('Settings were unreadable and were set aside as ' + path.basename(aside)); } catch { /* keep going */ }
      cache = {};
      return {};
    }
  }
  function mutate(change) {
    const raw = readRaw();
    const next = change(structuredClone(raw)) || raw;
    next.schema = Math.max(Number(raw.schema) || 0, 1);
    writeAtomic(file, JSON.stringify(next, null, 2) + '\n');
    cache = next;
    return next;
  }
  function view(raw = readRaw()) {
    const updates = isObject(raw.updates) ? raw.updates : {};
    const ui = isObject(raw.ui) ? raw.ui : {};
    return {
      theme: THEMES.includes(raw.theme) ? raw.theme : 'system',
      lastValues: cleanValues(raw.lastValues),
      lastExportFolder: typeof raw.lastExportFolder === 'string' ? raw.lastExportFolder : '',
      bambuStudioPath: typeof raw.bambuStudioPath === 'string' ? raw.bambuStudioPath : '',
      presets: listPresets(raw),
      updates: {
        automatic: updates.automatic !== false,
        postponedVersion: typeof updates.postponedVersion === 'string' ? updates.postponedVersion : '',
      },
      ui: {
        collapsed: Array.isArray(ui.collapsed) ? ui.collapsed.filter(x => typeof x === 'string').slice(0, 40) : [],
        advancedOpen: Array.isArray(ui.advancedOpen) ? ui.advancedOpen.filter(x => typeof x === 'string').slice(0, 40) : [],
        projection: PROJECTIONS.includes(ui.projection) ? ui.projection : 'orthographic',
      },
    };
  }
  function listPresets(raw = readRaw()) {
    return (Array.isArray(raw.presets) ? raw.presets : [])
      .filter(p => isObject(p) && typeof p.name === 'string' && p.name.trim())
      .map(p => ({ name: p.name, values: cleanValues(p.values), savedAt: typeof p.savedAt === 'string' ? p.savedAt : '' }));
  }
  return {
    file,
    get: () => view(),
    // Renderer-writable fields only; anything else in the patch is ignored.
    setPublic(patch, knownNames) {
      if (!isObject(patch)) throw Error('Settings must be an object');
      const next = mutate(raw => {
        if ('theme' in patch && THEMES.includes(patch.theme)) raw.theme = patch.theme;
        if ('lastValues' in patch && isObject(patch.lastValues)) {
          // Values this version does not know (from a newer version) stay as they were.
          raw.lastValues = { ...(isObject(raw.lastValues) ? raw.lastValues : {}), ...cleanValues(patch.lastValues, knownNames) };
        }
        if ('ui' in patch && isObject(patch.ui)) {
          const ui = isObject(raw.ui) ? raw.ui : {};
          if (Array.isArray(patch.ui.collapsed)) ui.collapsed = patch.ui.collapsed.filter(x => typeof x === 'string' && x.length < 64).slice(0, 40);
          if (Array.isArray(patch.ui.advancedOpen)) ui.advancedOpen = patch.ui.advancedOpen.filter(x => typeof x === 'string' && x.length < 64).slice(0, 40);
          if (PROJECTIONS.includes(patch.ui.projection)) ui.projection = patch.ui.projection;
          raw.ui = ui;
        }
        return raw;
      });
      return view(next);
    },
    // Main-process-only fields.
    setPrivate(patch) {
      mutate(raw => {
        if (isObject(patch.window)) raw.window = { ...(isObject(raw.window) ? raw.window : {}), ...patch.window };
        if (typeof patch.lastExportFolder === 'string') raw.lastExportFolder = patch.lastExportFolder;
        if (typeof patch.bambuStudioPath === 'string') raw.bambuStudioPath = patch.bambuStudioPath;
        if (isObject(patch.updates)) {
          const u = isObject(raw.updates) ? raw.updates : {};
          if (typeof patch.updates.automatic === 'boolean') u.automatic = patch.updates.automatic;
          if (typeof patch.updates.postponedVersion === 'string') u.postponedVersion = patch.updates.postponedVersion;
          raw.updates = u;
        }
        return raw;
      });
    },
    windowBounds() { const raw = readRaw(); return isObject(raw.window) ? raw.window : null; },
    presets: () => listPresets(),
    savePreset(name, values, knownNames) {
      const clean = presetName(name);
      const cleanVals = cleanValues(values, knownNames);
      if (!Object.keys(cleanVals).length) throw Error('There are no values to save.');
      const next = mutate(raw => {
        const list = Array.isArray(raw.presets) ? raw.presets.filter(isObject) : [];
        const at = list.findIndex(p => typeof p.name === 'string' && p.name.toLowerCase() === clean.toLowerCase());
        // Keep fields a newer version stored on the preset, and values this version does not know.
        const entry = { ...(at >= 0 ? list[at] : {}), name: clean, values: { ...(at >= 0 && isObject(list[at].values) ? list[at].values : {}), ...cleanVals }, savedAt: new Date().toISOString() };
        if (at >= 0) list[at] = entry;
        else {
          if (list.length >= MAX_PRESETS) throw Error('You can keep up to ' + MAX_PRESETS + ' presets. Delete one first.');
          list.push(entry);
        }
        raw.presets = list;
        return raw;
      });
      return listPresets(next);
    },
    removePreset(name) {
      const target = String(name || '').toLowerCase();
      const next = mutate(raw => {
        raw.presets = (Array.isArray(raw.presets) ? raw.presets : []).filter(p => !(isObject(p) && typeof p.name === 'string' && p.name.toLowerCase() === target));
        return raw;
      });
      return listPresets(next);
    },
  };
}

module.exports = { createSettingsStore, cleanValues, presetName, writeAtomic, THEMES };
