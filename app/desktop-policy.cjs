'use strict';
// Pure desktop rules (no Electron import): window preferences, the content security policy,
// which links may open in the browser, export file names and window placement.
const path = require('node:path');

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function windowPreferences(preload) {
  return {
    preload, nodeIntegration: false, contextIsolation: true, sandbox: true,
    webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
    navigateOnDragDrop: false, spellcheck: false,
  };
}

// Only https links to github.com open, and only in the user's browser.
function externalUrl(value) {
  let u;
  try { u = new URL(String(value || '')); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.username || u.password || u.port) return null;
  return u.href;
}

function safeFilename(name, fallback = 'Ruckus Mount.3mf') {
  const base = String(name || '').split(/[\\/]/).pop();
  const clean = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim();
  return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(clean) || !clean ? fallback : clean;
}

const FORMATS = Object.freeze({
  '3mf': { extension: '3mf', label: 'Bambu Studio project (3MF)' },
  stl: { extension: 'stl', label: 'STL model' },
});

function fileFilters(format) {
  const f = FORMATS[format];
  return f ? [{ name: f.label, extensions: [f.extension] }] : [{ name: 'All files', extensions: ['*'] }];
}

// "1" -> "1.0", "0.85" -> "0.85": at least one decimal, at most two.
function formatGap(value) {
  const n = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(n)) return '';
  const text = String(n);
  return text.includes('.') ? text : n.toFixed(1);
}

function exportFileName(values, format) {
  const f = FORMATS[format];
  if (!f) throw Error('Unknown export format');
  const gap = formatGap(values && values.hinge_gap);
  return safeFilename('Ruckus Mount - fold-open' + (gap ? ' - gap ' + gap + ' mm' : '') + '.' + f.extension);
}

// Saved window bounds, clamped so the whole window sits on a connected monitor. Bounds that no
// longer touch any monitor (an unplugged screen) fall back to the primary monitor, centred.
function clampBounds(saved, displays, primary, { width = 1360, height = 880, minWidth = 640, minHeight = 520 } = {}) {
  const areas = (displays || []).map(d => d.workArea).filter(Boolean);
  const home = (primary && primary.workArea) || areas[0] || { x: 0, y: 0, width, height };
  const fit = (w, h, area) => ({
    width: Math.max(Math.min(minWidth, area.width), Math.min(Math.round(w), area.width)),
    height: Math.max(Math.min(minHeight, area.height), Math.min(Math.round(h), area.height)),
  });
  const centred = (w, h, area) => {
    const size = fit(w, h, area);
    return { x: Math.round(area.x + (area.width - size.width) / 2), y: Math.round(area.y + (area.height - size.height) / 2), ...size };
  };
  const ok = saved && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(saved[k])) && saved.width > 0 && saved.height > 0;
  if (!ok) {
    const w = saved && Number.isFinite(saved.width) && saved.width > 0 ? saved.width : width;
    const h = saved && Number.isFinite(saved.height) && saved.height > 0 ? saved.height : height;
    return centred(w, h, home);
  }
  let best = null, bestArea = 0;
  for (const a of areas) {
    const w = Math.min(saved.x + saved.width, a.x + a.width) - Math.max(saved.x, a.x);
    const h = Math.min(saved.y + saved.height, a.y + a.height) - Math.max(saved.y, a.y);
    if (w > 0 && h > 0 && w * h > bestArea) { best = a; bestArea = w * h; }
  }
  // A sliver of the title bar on a screen is not enough to grab the window again.
  if (!best || bestArea < Math.min(saved.width * saved.height * 0.2, 120 * 80)) return centred(saved.width, saved.height, home);
  const size = fit(saved.width, saved.height, best);
  const x = Math.min(Math.max(Math.round(saved.x), best.x), best.x + best.width - size.width);
  const y = Math.min(Math.max(Math.round(saved.y), best.y), best.y + best.height - size.height);
  return { x, y, ...size };
}

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

module.exports = { CSP, FORMATS, windowPreferences, externalUrl, safeFilename, fileFilters, formatGap, exportFileName, clampBounds, isInside };
