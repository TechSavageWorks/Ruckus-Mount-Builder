// Pure helpers shared by the renderer and the Node tests: number formatting, safe Markdown for
// release notes, and the update card's wording for each state.
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RMBFormat = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const PRODUCT = 'Ruckus Mount Builder';

  function escapeHtml(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }
  function decimalsFor(step) {
    const s = String(step == null ? '' : step);
    if (!/^\d*\.?\d+(e-\d+)?$/i.test(s)) return 2;
    if (/e-/i.test(s)) return Math.min(4, Number(s.split(/e-/i)[1]));
    const i = s.indexOf('.');
    return i < 0 ? 0 : Math.min(4, s.length - i - 1);
  }
  // Shows at least the step's decimals and drops float noise (0.30000000000000004 -> 0.3).
  function formatValue(value, step) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    const d = Math.max(decimalsFor(step), 0);
    const rounded = Number(n.toFixed(Math.max(d, 3)));
    let text = String(rounded);
    if (d > 0) {
      const [whole, frac = ''] = text.split('.');
      text = whole + '.' + (frac + '0'.repeat(d)).slice(0, Math.max(d, frac.length));
    }
    return text;
  }
  function formatMM(value, digits = 1) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(digits) : '-';
  }
  function parseNumber(text) {
    const s = String(text == null ? '' : text).trim().replace(',', '.');
    if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return Number(s);
  }
  function formatBytes(n) {
    const v = Number(n) || 0;
    if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB';
    if (v >= 1024) return Math.round(v / 1024) + ' KB';
    return v + ' bytes';
  }
  function formatCount(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
  }
  function unitLabel(unit) { return unit === 'deg' ? '°' : unit || ''; }

  // Release notes: escaped first, then only bullets, **bold**, `code` and small headings.
  function safeMarkdown(input, limit = 0) {
    const text = Array.isArray(input) ? input.map(line => /^\s*([-*]|#{1,6})\s/.test(line) ? line : '- ' + line).join('\n') : String(input || '');
    const out = [], list = [];
    let count = 0;
    const flush = () => { if (list.length) { out.push('<ul>' + list.join('') + '</ul>'); list.length = 0; } };
    const inline = s => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || /^#\s/.test(line)) continue;
      if (limit && count >= limit) break;
      if (/^#{2,6}\s/.test(line)) { flush(); if (!limit) out.push('<h4>' + inline(line.replace(/^#+\s*/, '')) + '</h4>'); continue; }
      if (/^[-*]\s/.test(line)) { list.push('<li>' + inline(line.replace(/^[-*]\s+/, '')) + '</li>'); count++; continue; }
      flush(); out.push('<p>' + inline(line) + '</p>'); count++;
    }
    flush();
    return out.join('');
  }

  function updatePresentation(status) {
    const s = status || {};
    const phase = s.phase || 'idle';
    const size = Number(s.size) > 0 ? Number(s.size) : 0;
    const bytes = Math.min(Math.max(Number(s.bytes) || 0, 0), size || Infinity);
    const percent = phase === 'verifying' ? 100 : size ? Math.min(100, Math.floor(bytes / size * 100)) : Math.min(100, Number(s.percent) || 0);
    const states = {
      idle: ['Not checked yet', 'Check for a newer version of ' + PRODUCT + '.', 'refresh'],
      checking: ['Checking for updates', 'Looking for the latest release on GitHub.', 'refresh'],
      current: ['You are up to date', PRODUCT + ' ' + (s.current || '') + ' is the latest version.', 'check'],
      available: ['Update available', 'Download it now. Nothing changes until you choose to restart.', 'download'],
      downloading: ['Downloading update', 'You can keep working while it downloads.', 'download'],
      verifying: ['Verifying update', 'Checking the download before it can be installed.', 'shield'],
      ready: ['Ready to install', 'The download is verified. Restart when you are ready.', 'check'],
      installing: ['Installing update', PRODUCT + ' closes, installs the update and reopens.', 'refresh'],
      installed: ['Update installed', PRODUCT + ' ' + (s.version || s.current || '') + ' is now running.', 'check'],
      error: ['Update needs attention', s.message || 'The update could not finish. Try again.', 'alert'],
    };
    const copy = states[phase] || states.idle;
    let action = null, actionLabel = '', actionDisabled = false;
    if (phase === 'downloading') { action = 'download'; actionLabel = 'Downloading...'; actionDisabled = true; }
    else if (phase === 'verifying') { action = 'download'; actionLabel = 'Verifying...'; actionDisabled = true; }
    else if (s.ready) { action = 'review'; actionLabel = 'Review and restart'; }
    else if (phase === 'error' && s.errorKind === 'download') { action = 'download'; actionLabel = 'Retry download'; }
    else if (phase === 'available' || (phase === 'error' && s.available && s.errorKind !== 'check')) { action = 'download'; actionLabel = 'Download update'; }
    else if (phase === 'error' && s.errorKind === 'check') { action = 'check'; actionLabel = 'Check again'; }
    const tone = ['ready', 'current', 'installed'].includes(phase) ? 'ready' : phase === 'error' ? 'error' : 'accent';
    return {
      phase, tone, title: copy[0], description: copy[1], icon: copy[2], percent, size, bytes,
      sizeLabel: size ? formatBytes(size) : '',
      progressLabel: size ? formatBytes(bytes) + ' of ' + formatBytes(size) : formatBytes(bytes),
      busy: ['downloading', 'verifying', 'installing', 'checking'].includes(phase),
      spinning: phase === 'checking' || phase === 'installing',
      showVersions: !!(s.version && s.version !== s.current && (s.available || s.ready || phase === 'installed')),
      action, actionLabel, actionDisabled,
    };
  }

  // The bottom-right notice appears only when something needs the user, never for background checks
  // that found nothing or failed quietly, and never while that version is postponed or installing.
  function noticeVisible(status) {
    const s = status || {};
    if (!s.phase || s.postponed || s.phase === 'installing') return false;
    if (['available', 'downloading', 'verifying', 'ready', 'installed'].includes(s.phase)) return true;
    if (s.phase === 'error') return s.errorKind !== 'check' || !!s.manual;
    if (s.phase === 'checking' || s.phase === 'current') return !!s.manual;
    return false;
  }
  function noticeKey(status) {
    const s = status || {};
    return [s.phase, s.version, s.errorKind, s.message].join('|');
  }

  return { PRODUCT, escapeHtml, decimalsFor, formatValue, formatMM, parseNumber, formatBytes, formatCount, unitLabel, safeMarkdown, updatePresentation, noticeVisible, noticeKey };
});
