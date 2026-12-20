// Ruckus Mount Builder window: the parameter panel, checks, 3D preview, exports, presets, theme,
// Help and Settings. All file and geometry work happens in the main process through window.rmb.
(function () {
  'use strict';
  const rmb = window.rmb;
  const F = window.RMBFormat, D = window.RMBDialogs, { icon } = window.RMBIcons, h = D.h;
  const $ = id => document.getElementById(id);
  const VIEWER_THEMES = {
    light: { bg: '#e9ebf0', part: '#6d8dc0', edge: '#22324d', grid: '#d0d3db', gridMajor: '#b0b5c1', axis: ['#d0353d', '#23904d', '#3159cc'] },
    dark: { bg: '#171a21', part: '#88a5d8', edge: '#0a0c11', grid: '#262a34', gridMajor: '#383d4b', axis: ['#ff8a8f', '#74d99b', '#8fb1ff'] },
  };

  const state = {
    ready: false, info: null, schema: null, params: [], byName: new Map(), inputs: [], defaults: {},
    values: {}, localErrors: {}, result: null, lastGood: null, seq: 0, applied: 0,
    buildState: 'building', exporting: null, theme: 'system', ui: { collapsed: [], advancedOpen: [], projection: 'orthographic' },
    fields: new Map(), cards: new Map(), presets: [],
  };
  let viewer = null, buildTimer = 0, saveTimer = 0, uiTimer = 0;

  // ---------- small helpers ----------
  function hydrateIcons(rootEl = document) {
    for (const el of rootEl.querySelectorAll('[data-icon]')) el.replaceWith(icon(el.dataset.icon));
  }
  function mm(n) {
    if (!Number.isFinite(n)) return '-';
    return n.toFixed(2).replace(/(\.\d)0$/, '$1');
  }
  function plainFormula(formula) {
    return String(formula || '')
      .replace(/\b[a-z][a-z0-9_]*\b/g, name => (state.byName.has(name) ? state.byName.get(name).label : name))
      .replace(/ \* /g, ' × ').replace(/ \/ /g, ' ÷ ');
  }
  function input() {
    const out = {};
    for (const p of state.inputs) if (Number.isFinite(state.values[p.name])) out[p.name] = state.values[p.name];
    return out;
  }
  function toastError(title, text) { D.toast({ kind: 'error', title, text }); }

  // ---------- theme ----------
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const THEMES = ['system', 'light', 'dark'];
  const THEME_NAMES = { system: 'Match Windows', light: 'Light', dark: 'Dark' };
  function resolvedTheme() { return state.theme === 'dark' || (state.theme === 'system' && darkQuery.matches) ? 'dark' : 'light'; }
  function nextTheme() { return THEMES[(THEMES.indexOf(state.theme) + 1) % THEMES.length]; }
  function applyTheme() {
    const t = resolvedTheme();
    document.documentElement.dataset.theme = t;
    // One button cycles Match Windows, Light and Dark; its icon shows the current choice.
    const toggle = $('themeToggle'), choice = THEMES.includes(state.theme) ? state.theme : 'system';
    const label = 'Theme: ' + THEME_NAMES[choice] + '. Click for ' + THEME_NAMES[nextTheme()] + '.';
    toggle.setAttribute('aria-label', label); toggle.title = label;
    toggle.replaceChildren(icon(choice === 'system' ? 'auto' : choice === 'light' ? 'sun' : 'moon'));
    if (viewer) viewer.setTheme(VIEWER_THEMES[t]);
    for (const b of document.querySelectorAll('[data-theme-choice]')) b.setAttribute('aria-pressed', String(b.dataset.themeChoice === state.theme));
  }
  async function setTheme(theme) {
    state.theme = theme;
    applyTheme();
    try { await rmb.settings.set({ theme }); } catch { /* the choice still applies to this session */ }
    applyTheme(); // Windows' colour scheme may change with nativeTheme
  }
  darkQuery.addEventListener('change', applyTheme);

  // ---------- parameter panel ----------
  function renderPanel() {
    const host = $('groups');
    host.replaceChildren();
    state.fields.clear(); state.cards.clear();
    for (const group of state.schema.groups) {
      const params = state.params.filter(p => p.group === group.id);
      if (!params.length) continue;
      const bodyId = 'card-' + group.id;
      const collapsed = state.ui.collapsed.includes(group.id);
      const badges = h('span', { class: 'card-badges' });
      const changedCount = h('span', { class: 'changed-count' });
      const head = h('button', { type: 'button', class: 'card-head', 'aria-expanded': String(!collapsed), 'aria-controls': bodyId },
        h('span', { class: 'card-title' }, group.label), changedCount, badges, icon('chevronDown', 'chev'));
      const body = h('div', { class: 'card-body', id: bodyId, hidden: collapsed });
      const basic = params.filter(p => !p.advanced), advanced = params.filter(p => p.advanced);
      for (const p of basic) body.append(renderField(p));
      let moreBody = null, moreToggle = null;
      if (advanced.length) {
        const moreOpen = state.ui.advancedOpen.includes(group.id);
        moreBody = h('div', { class: 'more-body', id: bodyId + '-more', hidden: !moreOpen });
        for (const p of advanced) moreBody.append(renderField(p));
        moreToggle = h('button', { type: 'button', class: 'more-toggle', 'aria-expanded': String(moreOpen), 'aria-controls': bodyId + '-more' },
          icon('chevronRight'), h('span', {}, 'More settings (' + advanced.length + ')'));
        moreToggle.addEventListener('click', () => setAdvancedOpen(group.id, moreToggle.getAttribute('aria-expanded') !== 'true'));
        body.append(moreToggle, moreBody);
      }
      head.addEventListener('click', () => setCollapsed(group.id, head.getAttribute('aria-expanded') === 'true'));
      const card = h('section', { class: 'card', 'aria-label': group.label }, head, body);
      state.cards.set(group.id, { card, head, body, badges, changedCount, moreBody, moreToggle });
      host.append(card);
    }
    refreshFields();
  }
  function setCollapsed(groupId, collapse) {
    const c = state.cards.get(groupId); if (!c) return;
    c.head.setAttribute('aria-expanded', String(!collapse)); c.body.hidden = collapse;
    state.ui.collapsed = collapse ? [...new Set([...state.ui.collapsed, groupId])] : state.ui.collapsed.filter(x => x !== groupId);
    saveUi();
  }
  function setAdvancedOpen(groupId, open) {
    const c = state.cards.get(groupId); if (!c || !c.moreBody) return;
    c.moreToggle.setAttribute('aria-expanded', String(open)); c.moreBody.hidden = !open;
    state.ui.advancedOpen = open ? [...new Set([...state.ui.advancedOpen, groupId])] : state.ui.advancedOpen.filter(x => x !== groupId);
    saveUi();
  }
  function saveUi() {
    clearTimeout(uiTimer);
    uiTimer = setTimeout(() => rmb.settings.set({ ui: { collapsed: state.ui.collapsed, advancedOpen: state.ui.advancedOpen, projection: state.ui.projection } }).catch(() => {}), 300);
  }

  function renderField(p) {
    const id = 'f-' + p.name, msgId = 'm-' + p.name;
    const unit = F.unitLabel(p.unit);
    const tipButton = h('button', { type: 'button', class: 'tip-btn', 'aria-label': 'About ' + p.label, title: 'About this setting', 'aria-expanded': 'false', 'aria-controls': 'tipPop' }, '?');
    tipButton.addEventListener('click', () => toggleTip(tipButton, p));
    const msg = h('p', { class: 'field-msg', id: msgId });
    if (p.derived) {
      const value = h('span', { class: 'derived-value', id }, '-');
      const el = h('div', { class: 'field derived', dataset: { name: p.name } },
        h('div', { class: 'field-top' }, h('span', { class: 'field-label' }, p.label, tipButton, h('span', { class: 'read-only-tag' }, 'auto'))),
        h('div', { class: 'field-controls' }, h('div', { class: 'formula' }, '= ' + plainFormula(p.formula)), value),
        msg);
      state.fields.set(p.name, { el, p, value, msg, derived: true });
      return el;
    }
    const reset = h('button', { type: 'button', class: 'reset-btn', 'aria-label': 'Reset ' + p.label + ' to ' + F.formatValue(p.default, p.step) + ' ' + unit, title: 'Back to ' + F.formatValue(p.default, p.step) + ' ' + unit, hidden: true }, 'Reset');
    const text = h('input', { id, type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': msgId, 'aria-label': p.label + ' in ' + (p.unit === 'deg' ? 'degrees' : 'millimetres') });
    const hasRange = Number.isFinite(p.min) && Number.isFinite(p.max) && p.max > p.min;
    const slider = hasRange ? h('input', { type: 'range', min: String(p.min), max: String(p.max), step: String(p.step || 'any'), tabindex: '-1', 'aria-hidden': 'true' }) : h('span');
    const plain = n => F.formatValue(n, p.step).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    const defaultText = 'Default ' + plain(p.default) + ' ' + unit + '.' + (hasRange ? ' Range ' + plain(p.min) + ' to ' + plain(p.max) + '.' : '');
    const el = h('div', { class: 'field', dataset: { name: p.name } },
      h('div', { class: 'field-top' }, h('span', { class: 'field-label' }, h('label', { for: id }, p.label), tipButton), reset),
      h('div', { class: 'field-controls' }, slider, h('div', { class: 'num' }, text, h('span', { class: 'unit', 'aria-hidden': 'true' }, unit))),
      h('p', { class: 'field-default' }, defaultText),
      msg);
    const field = { el, p, text, slider: hasRange ? slider : null, reset, msg };
    state.fields.set(p.name, field);
    text.addEventListener('input', () => {
      const n = F.parseNumber(text.value);
      if (!Number.isFinite(n)) { state.localErrors[p.name] = text.value.trim() ? 'Enter a number, for example ' + F.formatValue(p.default, p.step) + '.' : 'Enter a value.'; refreshFieldMessages(); updateExportButtons(); return; }
      delete state.localErrors[p.name];
      setValue(p.name, n, { fromText: true });
    });
    text.addEventListener('change', () => { if (!state.localErrors[p.name]) text.value = F.formatValue(state.values[p.name], p.step); });
    text.addEventListener('keydown', event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const step = (p.step || 0.1) * (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1);
      let n = (Number.isFinite(state.values[p.name]) ? state.values[p.name] : p.default) + step;
      if (Number.isFinite(p.min)) n = Math.max(p.min, n);
      if (Number.isFinite(p.max)) n = Math.min(p.max, n);
      delete state.localErrors[p.name];
      setValue(p.name, Number(n.toFixed(6)));
    });
    if (hasRange) slider.addEventListener('input', () => { delete state.localErrors[p.name]; setValue(p.name, Number(slider.value)); });
    reset.addEventListener('click', () => { delete state.localErrors[p.name]; setValue(p.name, p.default); text.focus({ preventScroll: true }); });
    return el;
  }

  function setValue(name, value, { fromText = false } = {}) {
    state.values[name] = value;
    syncField(name, { fromText });
    refreshFieldMessages();
    scheduleBuild();
    scheduleSave();
  }
  function syncField(name, { fromText = false } = {}) {
    const f = state.fields.get(name); if (!f || f.derived) return;
    const v = state.values[name];
    if (!fromText) f.text.value = F.formatValue(v, f.p.step);
    if (f.slider) {
      f.slider.value = String(Math.min(Math.max(v, f.p.min), f.p.max));
      f.slider.style.setProperty('--fill', ((Math.min(Math.max(v, f.p.min), f.p.max) - f.p.min) / (f.p.max - f.p.min) * 100).toFixed(1) + '%');
    }
    const changed = Math.abs(v - f.p.default) > 1e-9;
    f.el.classList.toggle('changed', changed);
    f.reset.hidden = !changed;
    refreshChangedCount(f.p.group);
  }
  function refreshChangedCount(groupId) {
    const c = state.cards.get(groupId); if (!c) return;
    let n = 0;
    for (const f of state.fields.values()) if (f.p.group === groupId && !f.derived && f.el.classList.contains('changed')) n++;
    c.changedCount.textContent = n ? n + ' changed' : '';
  }
  function refreshFields() {
    for (const name of state.fields.keys()) syncField(name);
    refreshDerived();
    refreshFieldMessages();
  }
  function refreshDerived() {
    const values = state.result && state.result.values ? state.result.values : {};
    for (const f of state.fields.values()) {
      if (!f.derived) continue;
      const v = values[f.p.name];
      f.value.replaceChildren(Number.isFinite(v) ? F.formatValue(v, f.p.step) : '-', h('span', { class: 'unit' }, F.unitLabel(f.p.unit)));
    }
  }
  function messagesByName() {
    const map = new Map();
    const add = (name, level, message) => {
      if (!map.has(name)) map.set(name, []);
      map.get(name).push({ level, message });
    };
    const r = state.result || {};
    for (const e of r.errors || []) add(e.name, 'error', e.message);
    for (const w of r.warnings || []) add(w.name, 'warning', w.message);
    for (const [name, message] of Object.entries(state.localErrors)) { map.set(name, [{ level: 'error', message }]); }
    return map;
  }
  function refreshFieldMessages() {
    const map = messagesByName();
    for (const [name, f] of state.fields) {
      const list = map.get(name) || [];
      const level = list.some(m => m.level === 'error') ? 'error' : list.length ? 'warning' : '';
      f.el.dataset.level = level;
      f.msg.dataset.level = level;
      f.msg.replaceChildren(...(list.length ? [icon(level === 'error' ? 'alert' : 'info'), h('span', {}, list.map(m => m.message).join(' '))] : []));
      if (f.text) f.text.setAttribute('aria-invalid', level === 'error' ? 'true' : 'false');
    }
    for (const [groupId, c] of state.cards) {
      let errors = 0, warnings = 0;
      for (const f of state.fields.values()) {
        if (f.p.group !== groupId) continue;
        if (f.el.dataset.level === 'error') errors++; else if (f.el.dataset.level === 'warning') warnings++;
      }
      c.badges.replaceChildren(
        errors ? h('span', { class: 'badge error', title: errors + ' to fix' }, String(errors)) : '',
        warnings ? h('span', { class: 'badge warning', title: warnings + ' to check' }, String(warnings)) : '');
    }
    renderSummary(map);
  }
  function renderSummary(map) {
    const box = $('issueSummary');
    const errors = [], warnings = [];
    for (const [name, list] of map) for (const m of list) (m.level === 'error' ? errors : warnings).push({ name, message: m.message });
    box.hidden = !errors.length && !warnings.length;
    box.replaceChildren();
    const block = (level, items, title) => {
      if (!items.length) return;
      box.append(h('div', { class: 'issue-block', dataset: { level } },
        h('h2', {}, icon(level === 'error' ? 'alert' : 'info'), title),
        h('ul', {}, items.map(it => {
          const f = state.fields.get(it.name);
          return h('li', {}, f ? h('button', { type: 'button', class: 'issue-link', onclick: () => revealField(it.name) }, it.message.startsWith(f.p.label) ? it.message : f.p.label + ': ' + it.message) : h('span', { class: 'issue-text' }, it.message));
        }))));
    };
    block('error', errors, errors.length === 1 ? '1 size needs fixing' : errors.length + ' sizes need fixing');
    block('warning', warnings, warnings.length === 1 ? '1 thing to check' : warnings.length + ' things to check');
  }
  function revealField(name) {
    const f = state.fields.get(name); if (!f) return;
    if (state.cards.get(f.p.group)?.body.hidden) setCollapsed(f.p.group, false);
    if (f.p.advanced) setAdvancedOpen(f.p.group, true);
    f.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    (f.text || f.el.querySelector('button')).focus({ preventScroll: true });
  }

  // Tip popover with the help text and the internal field name.
  let tipOwner = null;
  function toggleTip(button, p) {
    const pop = $('tipPop');
    if (tipOwner === button) { closeTip(); return; }
    closeTip();
    pop.replaceChildren(h('div', {}, p.help || p.label));
    if (p.derived && p.formula) pop.append(h('span', { class: 'tip-name' }, 'Formula: ', h('code', {}, p.formula)));
    pop.append(h('span', { class: 'tip-name' }, 'Field name: ', h('code', {}, p.name)));
    if (!p.derived && Number.isFinite(p.min)) pop.append(h('span', { class: 'tip-name' }, 'Range ' + F.formatValue(p.min, p.step) + ' to ' + F.formatValue(p.max, p.step) + ' ' + F.unitLabel(p.unit) + ', default ' + F.formatValue(p.default, p.step) + ' ' + F.unitLabel(p.unit)));
    pop.hidden = false;
    const r = button.getBoundingClientRect(), w = pop.offsetWidth, hgt = pop.offsetHeight;
    let left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    let top = r.bottom + 6;
    if (top + hgt > window.innerHeight - 8) top = Math.max(8, r.top - hgt - 6);
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
    tipOwner = button; button.setAttribute('aria-expanded', 'true');
  }
  function closeTip() {
    if (!tipOwner) return;
    $('tipPop').hidden = true; tipOwner.setAttribute('aria-expanded', 'false'); tipOwner = null;
  }
  document.addEventListener('pointerdown', e => { if (tipOwner && !tipOwner.contains(e.target) && !$('tipPop').contains(e.target)) closeTip(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && tipOwner) { const b = tipOwner; closeTip(); b.focus(); e.stopPropagation(); } }, true);

  // ---------- build ----------
  function scheduleBuild(delay = 60) {
    clearTimeout(buildTimer);
    setBuildState('building');
    if (Object.keys(state.localErrors).length) { setBuildState('error', 'Fix the sizes marked in red'); updateExportButtons(); return; }
    buildTimer = setTimeout(runBuild, delay);
  }
  async function runBuild() {
    const seq = ++state.seq;
    let res;
    try { res = await rmb.build(input()); }
    catch (error) { res = { ok: false, errors: [{ name: null, message: error.message }], warnings: [] }; }
    if (!res || res.superseded || seq < state.applied) return;
    state.applied = seq;
    applyResult(res, seq === state.seq);
  }
  function applyResult(res, latest) {
    state.result = res;
    refreshDerived();
    refreshFieldMessages();
    renderChecks(res.checks || [], res.reach);
    if (res.ok && res.part) {
      const part = {
        positions: new Float32Array(res.part.positions), indices: new Uint32Array(res.part.indices),
        bbox: res.part.bbox, volume: res.part.volume, triangleCount: res.part.triangleCount,
      };
      state.lastGood = part;
      viewer.setPart(part);
      viewer.setStale(false);
      showStats(part, false);
      $('viewerNote').hidden = true;
      if (viewer.renderer !== 'none') $('viewerEmpty').hidden = true;
    } else {
      viewer.setStale(!!state.lastGood);
      if (state.lastGood) {
        showStats(state.lastGood, true);
        const note = $('viewerNote');
        note.dataset.level = 'error';
        note.replaceChildren(icon('alert'), h('span', {}, 'Showing the last part that could be built. Fix the sizes marked in red to update it.'));
        note.hidden = false;
      } else {
        showEmpty('The part cannot be built with these sizes', (res.errors || []).map(e => e.message).join(' ') || 'Check the sizes marked in red.');
      }
    }
    if (latest) setBuildState(res.ok ? 'ready' : 'error', res.ok ? 'Up to date' : errorStateText(res));
    updateExportButtons();
  }
  function errorStateText(res) {
    const named = (res.errors || []).filter(e => state.fields.has(e.name)).length;
    if (named) return named === 1 ? 'Fix 1 size' : 'Fix ' + named + ' sizes';
    return 'Cannot build';
  }
  function setBuildState(kind, text) {
    state.buildState = kind;
    const pill = $('stState');
    pill.dataset.state = kind;
    pill.replaceChildren(icon(kind === 'building' ? 'spinner' : kind === 'ready' ? 'check' : 'alert'), h('span', { class: 'state-text' }, text || (kind === 'building' ? 'Building...' : kind === 'ready' ? 'Up to date' : 'Cannot build')));
  }
  function showStats(part, stale) {
    const b = part.bbox, size = [0, 1, 2].map(i => b.max[i] - b.min[i]);
    $('stSize').textContent = size.map(mm).join(' × ') + ' mm' + (stale ? ' (last good)' : '');
    $('stVolume').textContent = (part.volume / 1000).toFixed(2) + ' cm³';
    $('stTris').textContent = F.formatCount(part.triangleCount);
    $('dimX').textContent = mm(size[0]) + ' mm'; $('dimY').textContent = mm(size[1]) + ' mm'; $('dimZ').textContent = mm(size[2]) + ' mm';
  }
  function showEmpty(title, text) {
    const box = $('viewerEmpty');
    box.replaceChildren(h('div', { class: 'viewer-empty-card' }, h('h2', {}, title), h('p', {}, text)));
    box.hidden = false;
  }
  function renderChecks(checks, reach) {
    const list = $('hingeChecks');
    list.replaceChildren(...checks.map(c => h('li', { class: 'chip ' + (c.ok ? 'ok' : 'fail'), title: c.help || c.label },
      icon(c.ok ? 'check' : 'alert'),
      h('span', {}, c.label),
      h('span', { class: 'chip-value' }, F.formatValue(c.value, 0.01) + ' ' + c.unit),
      h('span', { class: 'chip-min' }, (c.ok ? '≥ ' : '< ') + F.formatValue(c.min, 0.01)),
      h('span', { class: 'sr-only' }, c.ok ? 'passes' : 'fails'))));
    if (!checks.length) list.append(h('li', { class: 'chip' }, 'No hinge checks yet'));
    const r = $('reach');
    r.replaceChildren();
    if (reach && Number.isFinite(reach.wing_a)) {
      r.append(h('span', { class: 'strip-title' }, 'Opened reach'),
        h('span', { class: 'chip', title: 'Opened flat, how far wing A’s leg tips reach from the pegs' }, 'Wing A ', h('span', { class: 'chip-value' }, mm(reach.wing_a) + ' mm')),
        h('span', { class: 'chip', title: 'Opened flat, how far wing B’s leg tips reach from the pegs' }, 'Wing B ', h('span', { class: 'chip-value' }, mm(reach.wing_b) + ' mm')));
    }
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => rmb.settings.set({ lastValues: input() }).catch(() => {}), 600);
  }

  // ---------- export ----------
  function canExport() {
    return !!(state.result && state.result.ok && state.applied === state.seq && !Object.keys(state.localErrors).length && !state.exporting);
  }
  function updateExportButtons() {
    const ok = canExport();
    const labels = { open: 'Open in Bambu Studio', '3mf': 'Save 3MF', stl: 'Export STL' };
    const busy = { open: 'Opening...', '3mf': 'Saving...', stl: 'Saving...' };
    const tips = { open: 'Open the project in Bambu Studio without saving it first', '3mf': 'Save the Bambu Studio project (3MF) where you choose', stl: 'Save the part alone as an STL' };
    for (const [id, kind] of [['openBambu', 'open'], ['export3mf', '3mf'], ['exportStl', 'stl']]) {
      const b = $(id);
      b.disabled = !ok;
      b.title = state.exporting ? busy[state.exporting] : ok ? tips[kind] : state.buildState === 'building' ? 'Wait for the part to finish building' : 'Fix the sizes marked in red first';
      b.querySelector('.btn-label').textContent = state.exporting === kind ? busy[kind] : labels[kind];
    }
  }
  async function exportAs(format) {
    if (!canExport()) return;
    state.exporting = format; updateExportButtons();
    let res;
    try { res = await rmb.exportFile({ input: input(), format }); }
    catch (error) { res = { ok: false, message: error.message }; }
    state.exporting = null; updateExportButtons();
    if (res.ok) exportToast(res);
    else if (!res.canceled) D.toast({ kind: 'error', title: format === '3mf' ? 'The 3MF project was not saved' : 'The STL was not saved', text: res.message || 'The export did not finish.' });
  }
  // Writes the project to the app's own folder and starts Bambu Studio with it: no save dialog. If
  // Bambu Studio is not found where it is usually installed, the main process asks for it once.
  async function openInBambu() {
    if (!canExport()) return;
    state.exporting = 'open'; updateExportButtons();
    let res;
    try { res = await rmb.openInBambu({ input: input() }); }
    catch (error) { res = { ok: false, message: error.message }; }
    state.exporting = null; updateExportButtons();
    if (res.ok) {
      D.toast({
        kind: 'success', title: 'Opening in Bambu Studio', text: res.name,
        detail: 'Bambu Studio can take a moment to start. To keep the project, use Save Project As in Bambu Studio, or Save 3MF here.',
        actions: [{ label: 'Show in folder', iconName: 'folder', onClick: () => rmb.showInFolder(res.path) }],
      });
    } else if (!res.canceled) {
      D.toast({ kind: 'error', title: 'Bambu Studio did not open the project', text: res.message || 'Something went wrong.',
        actions: res.path ? [{ label: 'Show in folder', iconName: 'folder', onClick: () => rmb.showInFolder(res.path) }] : [] });
    } else if (res.message) {
      D.toast({ kind: 'info', title: 'Bambu Studio was not found', text: 'Install Bambu Studio, or choose Open in Bambu Studio again and pick bambu-studio.exe. Save 3MF still works.' });
    }
  }

  function exportToast(res) {
    const is3mf = res.format === '3mf';
    const open = async () => {
      const r = await rmb.openPath(res.path);
      if (!r.ok) D.toast({ kind: 'error', title: 'The file did not open', text: (r.message || '') + (is3mf ? ' Is Bambu Studio installed? You can also open the file from Bambu Studio’s File menu.' : '') });
    };
    D.toast({
      kind: 'success', title: is3mf ? '3MF project saved' : 'STL saved', text: res.name, detail: res.path,
      actions: [
        { label: is3mf ? 'Open in Bambu Studio' : 'Open', kind: 'primary', iconName: is3mf ? 'printer' : 'external', onClick: open },
        { label: 'Show in folder', iconName: 'folder', onClick: () => rmb.showInFolder(res.path) },
      ],
    });
  }

  // ---------- presets and reset ----------
  async function loadPresets() { try { state.presets = await rmb.presets.list(); } catch { state.presets = []; } }
  function renderPresetsMenu(panel) {
    panel.replaceChildren(h('div', { class: 'menu-heading' }, 'Saved presets'));
    if (!state.presets.length) panel.append(h('p', { class: 'menu-empty' }, 'No saved presets yet.'));
    for (const preset of state.presets) {
      panel.append(h('div', { class: 'preset-row' },
        h('button', { type: 'button', class: 'menu-item', role: 'menuitem', title: 'Load ' + preset.name, onclick: () => applyPreset(preset) }, icon('layers'), h('span', {}, preset.name)),
        h('button', { type: 'button', class: 'icon-btn small', role: 'menuitem', 'aria-label': 'Delete preset ' + preset.name, title: 'Delete', onclick: () => deletePreset(preset) }, icon('trash'))));
    }
    panel.append(h('div', { class: 'menu-sep', role: 'separator' }),
      h('button', { type: 'button', class: 'menu-item', role: 'menuitem', onclick: savePreset }, icon('save'), 'Save current sizes as a preset...'));
  }
  function setAll(values) {
    state.localErrors = {};
    for (const p of state.inputs) state.values[p.name] = Number.isFinite(values[p.name]) ? values[p.name] : p.default;
    refreshFields(); scheduleBuild(0); scheduleSave();
  }
  function applyPreset(preset) {
    setAll({ ...state.defaults, ...preset.values });
    D.toast({ kind: 'info', title: 'Loaded preset “' + preset.name + '”', timeout: 5000 });
  }
  async function savePreset() {
    await loadPresets();
    const names = state.presets.map(p => p.name.toLowerCase());
    const name = await D.prompt({
      title: 'Save preset', label: 'Preset name', value: '', confirmLabel: 'Save preset',
      hint: 'Saves every size shown in the panel.',
      validate: v => !v.trim() ? 'Enter a name.' : v.trim().length > 60 ? 'Use 60 characters or fewer.' : '',
      note: v => names.includes(v.trim().toLowerCase()) ? 'A preset with this name exists. Saving replaces it.' : '',
    });
    if (!name) return;
    const r = await rmb.presets.save(name, input());
    if (!r.ok) { toastError('The preset was not saved', r.message); return; }
    state.presets = r.presets;
    D.toast({ kind: 'success', title: 'Saved preset “' + name + '”', timeout: 5000 });
  }
  async function deletePreset(preset) {
    const yes = await D.confirm({ title: 'Delete preset “' + preset.name + '”?', text: 'The saved sizes in this preset are removed. This cannot be undone.', confirmLabel: 'Delete preset', danger: true, iconName: 'trash' });
    if (!yes) return;
    const r = await rmb.presets.remove(preset.name);
    if (!r.ok) { toastError('The preset was not deleted', r.message); return; }
    state.presets = r.presets;
    D.toast({ kind: 'info', title: 'Deleted preset “' + preset.name + '”', timeout: 5000 });
  }
  async function resetAll() {
    const yes = await D.confirm({ title: 'Reset all sizes to the defaults?', text: 'Every size goes back to its default (the Fusion v15 mount). Saved presets do not change.', confirmLabel: 'Reset all', iconName: 'reset' });
    if (!yes) return;
    setAll(state.defaults);
    D.toast({ kind: 'info', title: 'All sizes are back to the defaults', timeout: 5000 });
  }

  // ---------- Help and Settings ----------
  function howToDialog() {
    if (D.isOpen()) return;
    const step = (title, text) => h('li', {}, h('div', {}, h('strong', {}, title), h('p', {}, text)));
    // The tips open once this dialog has closed and handed focus back.
    D.open({
      title: 'How to use Ruckus Mount Builder', subtitle: 'From sizes to a file for Bambu Studio', size: 'md', labelledIcon: icon('info'),
      body: h('div', {},
        h('ol', { class: 'tips' },
          step('Set the sizes', 'Each card on the left holds a group of sizes. Drag a slider or type a value. The ? next to a size explains it, and Reset puts back its default. More settings opens the sizes you rarely change.'),
          step('Watch the hinge checks', 'The strip under the preview measures the printed hinge. A green check passes; a red one tells you which size to change. Sizes the part cannot use are marked in red.'),
          step('Look at the part', 'Drag to rotate, right-drag or Shift-drag to pan and scroll to zoom. 3D, Front, Top and End jump to a view, and Fit brings the whole part back.'),
          step('Export', 'Open in Bambu Studio opens the ready-to-slice project straight away. Save 3MF saves it where you choose, and Export STL saves the part alone for other slicers.'),
          step('Keep your sizes', 'Presets saves the current sizes under a name. The app also remembers the last sizes you used.')),
        h('p', { class: 'tips-note' }, 'Press F1 at any time to open this guide.')),
      actions: [
        { label: 'Assembly & print tips', iconName: 'book', value: 'tips' },
        { label: 'Close', kind: 'primary', value: null, autofocus: true },
      ],
    }).then(v => { if (v === 'tips') tipsDialog(); });
  }
  function tipsDialog() {
    const tip = (title, text) => h('li', {}, h('div', {}, h('strong', {}, title), h('p', {}, text)));
    D.open({
      title: 'Assembly & print tips', subtitle: 'From the printer to the wall', size: 'md', labelledIcon: icon('book'),
      body: h('div', {},
        h('ol', { class: 'tips' },
          tip('Print it as exported', 'The 3MF places the mount the way it prints: both wings standing on their long edges, with the thin hinge band flat on the bed. Do not rotate or lay it down.'),
          tip('No supports', 'Supports are off in the project and the part does not need them.'),
          tip('Fold wing B open after printing', 'Let the part cool, then fold wing B open on the printed hinge until both wings lie flat.'),
          tip('Screw both wings to the wall', 'Hold the mount flat against the wall and screw each wing on through its screw holes. Countersunk and pan-head screws both fit.'),
          tip('Hang the access point on the pegs', 'Line the slots on the back of the access point up with the two pegs, push it against the mount and slide it down until it seats.')),
        h('p', { class: 'tips-note' }, 'The project is set up for Bambu PLA Basic with the 0.20 mm Standard profile on an X1 Carbon. In Bambu Studio you can choose your own printer and filament before slicing.')),
      actions: [{ label: 'Close', kind: 'primary', value: null }],
    });
  }
  function keysDialog() {
    const row = (keys, what) => h('tr', {}, h('td', {}, keys), h('td', {}, what));
    const k = t => h('kbd', {}, t);
    D.open({
      title: 'Keyboard shortcuts', size: 'sm', labelledIcon: icon('keyboard'),
      body: h('div', {},
        h('p', { class: 'muted' }, 'In the 3D preview (click it or Tab to it first):'),
        h('table', { class: 'keys-table' }, h('tbody', {},
          row([k('←'), ' ', k('↑'), ' ', k('→'), ' ', k('↓')], 'Pan (Shift moves further)'),
          row([k('+'), ' ', k('-')], 'Zoom in, out'),
          row([k('F'), ' or ', k('0')], 'Fit the part'),
          row([k('R'), ' / ', k('P')], 'Drag rotates / pans'),
          row(k('O'), 'Orthographic or perspective'),
          row(k('Home'), '3D view'))),
        h('p', { class: 'muted', style: null }, 'In a size box:'),
        h('table', { class: 'keys-table' }, h('tbody', {},
          row([k('↑'), ' ', k('↓')], 'Change by one step'),
          row([k('Shift'), ' + ', k('↑'), ' ', k('↓')], 'Change by ten steps'),
          row(k('Esc'), 'Close a tip, menu or dialog')))),
      actions: [{ label: 'Close', kind: 'primary', value: null }],
    });
  }
  function aboutDialog() {
    const info = state.info || {};
    D.open({
      title: 'About Ruckus Mount Builder', size: 'sm',
      body: h('div', { class: 'about' },
        h('img', { src: '../../assets/icon.png', alt: '' }),
        h('div', {},
          h('h3', {}, 'Ruckus Mount Builder'),
          h('p', {}, 'Version ' + (info.version || '') + ' · Electron ' + (info.electron || '') + ' · Chromium ' + String(info.chrome || '').split('.')[0]),
          h('p', {}, 'Builds the fold-open wall mount for Ruckus access points from editable sizes, previews it in 3D and exports ready-to-slice Bambu Studio projects. It works offline; only update checks use the internet.'),
          h('p', {}, 'An independent project, not affiliated with or endorsed by Ruckus Networks or CommScope. Ruckus is a trademark of its owner.'))),
      actions: [
        { label: 'Project page', iconName: 'external', close: false, onClick: () => { rmb.openExternal('https://github.com/TechSavageWorks/Ruckus-Mount-Builder'); return false; } },
        { label: 'Close', kind: 'primary', value: null },
      ],
    });
  }
  function settingsDialog(focus) {
    const themeButtons = ['system', 'light', 'dark'].map(t => {
      const b = h('button', { type: 'button', 'aria-pressed': String(state.theme === t), dataset: { themeChoice: t } }, icon(t === 'system' ? 'monitor' : t === 'light' ? 'sun' : 'moon'), t === 'system' ? 'Match Windows' : t === 'light' ? 'Light' : 'Dark');
      b.addEventListener('click', async () => { await setTheme(t); for (const x of themeButtons) x.setAttribute('aria-pressed', String(x === b)); });
      return b;
    });
    const info = state.info || {};
    const body = h('div', {},
      h('section', { class: 'section', 'aria-labelledby': 'appearanceHeading' },
        h('div', { class: 'section-head' }, h('h3', { id: 'appearanceHeading' }, 'Appearance')),
        h('div', { class: 'segmented', role: 'group', 'aria-label': 'Theme' }, themeButtons)),
      window.RMBUpdates.settingsSection(),
      h('section', { class: 'section', 'aria-labelledby': 'filesHeading' },
        h('div', { class: 'section-head' }, h('h3', { id: 'filesHeading' }, 'Settings and logs'),
          D.button('Open folder', { iconName: 'folder', onClick: () => rmb.openDataFolder() })),
        h('p', { class: 'note' }, 'Your sizes, presets, theme, window position, logs and update downloads are kept for your Windows account in:'),
        h('div', { class: 'path-box' }, h('span', {}, info.dataFolder || ''))));
    const dlg = D.open({ title: 'Settings', size: 'lg', labelledIcon: icon('gear'), body, actions: [{ label: 'Close', kind: 'primary', value: null }] });
    if (focus === 'updates') {
      const target = dlg.body.querySelector('#settings-updates');
      if (target) { target.scrollIntoView({ block: 'start' }); target.querySelector('button')?.focus({ preventScroll: true }); }
    }
  }

  // ---------- wiring ----------
  function wire() {
    $('themeToggle').addEventListener('click', () => setTheme(nextTheme()));
    $('settingsButton').addEventListener('click', () => settingsDialog());
    D.menu($('helpButton'), $('helpMenu'));
    $('helpMenu').addEventListener('click', e => {
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action === 'how-to') howToDialog();
      else if (action === 'tips') tipsDialog();
      else if (action === 'keys') keysDialog();
      else if (action === 'about') aboutDialog();
      else if (action === 'check-updates') window.RMBUpdates.check();
    });
    document.addEventListener('keydown', e => { if (e.key === 'F1') { e.preventDefault(); howToDialog(); } });
    D.menu($('presetsButton'), $('presetsMenu'), { onOpen: renderPresetsMenu });
    $('presetsButton').addEventListener('pointerdown', () => { loadPresets(); });
    $('resetAll').addEventListener('click', resetAll);
    $('openBambu').addEventListener('click', openInBambu);
    $('export3mf').addEventListener('click', () => exportAs('3mf'));
    $('exportStl').addEventListener('click', () => exportAs('stl'));
    // Viewer toolbar
    const modeButtons = { rotate: $('modeRotate'), pan: $('modePan') };
    const projButtons = { orthographic: $('projOrtho'), perspective: $('projPersp') };
    const syncViewerButtons = s => {
      for (const [k, b] of Object.entries(modeButtons)) b.setAttribute('aria-pressed', String(s.mode === k));
      for (const [k, b] of Object.entries(projButtons)) b.setAttribute('aria-pressed', String(s.projection === k));
      if (state.ui.projection !== s.projection) { state.ui.projection = s.projection; saveUi(); }
    };
    viewer.onView = syncViewerButtons;
    modeButtons.rotate.addEventListener('click', () => viewer.setMode('rotate'));
    modeButtons.pan.addEventListener('click', () => viewer.setMode('pan'));
    projButtons.orthographic.addEventListener('click', () => viewer.setProjection('orthographic'));
    projButtons.perspective.addEventListener('click', () => viewer.setProjection('perspective'));
    for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => viewer.setView(b.dataset.view));
    $('fitView').addEventListener('click', () => viewer.fit());
    const keysButton = $('keysButton'), keysPop = $('keysPop');
    keysButton.addEventListener('click', () => { keysPop.hidden = !keysPop.hidden; keysButton.setAttribute('aria-expanded', String(!keysPop.hidden)); });
    document.addEventListener('pointerdown', e => { if (!keysPop.hidden && !keysPop.contains(e.target) && !keysButton.contains(e.target)) { keysPop.hidden = true; keysButton.setAttribute('aria-expanded', 'false'); } }, true);
    keysPop.addEventListener('keydown', e => { if (e.key === 'Escape') { keysPop.hidden = true; keysButton.setAttribute('aria-expanded', 'false'); keysButton.focus(); } });
    // Narrow windows: the panel is a drawer from the top.
    const panel = $('panel'), drawer = $('drawerToggle');
    const narrow = window.matchMedia('(max-width: 899px)');
    const setDrawer = open => {
      panel.classList.toggle('open', open); drawer.setAttribute('aria-expanded', String(open));
      if (open) setTimeout(() => panel.querySelector('button, input')?.focus({ preventScroll: true }), 30);
    };
    drawer.addEventListener('click', () => setDrawer(!panel.classList.contains('open')));
    panel.addEventListener('keydown', e => { if (e.key === 'Escape' && narrow.matches && panel.classList.contains('open') && !D.isOpen()) { setDrawer(false); drawer.focus(); } });
    narrow.addEventListener('change', () => { if (!narrow.matches) setDrawer(false); });
    $('panelScroll').addEventListener('scroll', closeTip, { passive: true });
  }

  async function init() {
    hydrateIcons();
    viewer = new window.RMBViewer($('view'), { gizmo: $('axisGizmo') });
    let info = {}, schema = null, settings = null;
    try {
      [info, schema, settings] = await Promise.all([rmb.info(), rmb.schema(), rmb.settings.get()]);
    } catch (error) {
      schema = { ok: false, message: error.message };
    }
    state.info = info || {};
    $('appVersion').textContent = state.info.version ? 'v' + state.info.version : '';
    if (settings) {
      state.theme = settings.theme;
      state.ui = { ...state.ui, ...settings.ui };
    }
    applyTheme();
    viewer.setProjection(state.ui.projection);
    if (viewer.renderer === 'none') showEmpty('The 3D preview is not available on this PC', 'Windows did not give the app a WebGL graphics context, so the part cannot be drawn. Sizes, checks and exports still work.');
    wire();
    window.RMBUpdates.init({ bridge: rmb.updates, openSettings: settingsDialog, toastError });
    if (!schema || !schema.ok) {
      setBuildState('error', 'Cannot build');
      showEmpty('The geometry engine did not load', (schema && schema.message) || 'Reinstall the app or download it again from the release page.');
      state.ready = true; window.__rmbReady = true;
      return;
    }
    state.schema = schema;
    state.params = schema.params;
    state.byName = new Map(schema.params.map(p => [p.name, p]));
    state.inputs = schema.params.filter(p => !p.derived);
    state.defaults = schema.defaults;
    const last = settings ? settings.lastValues : {};
    for (const p of state.inputs) state.values[p.name] = Number.isFinite(last[p.name]) ? last[p.name] : schema.defaults[p.name];
    renderPanel();
    loadPresets();
    scheduleBuild(0);
    state.ready = true;
    window.__rmbReady = true;
  }

  // Read-only state for the smoke test and support.
  window.RMBApp = Object.freeze({
    state: () => ({
      ready: state.ready, buildState: state.buildState, theme: document.documentElement.dataset.theme, themeChoice: state.theme,
      values: { ...state.values }, errors: (state.result && state.result.errors) || [], warnings: (state.result && state.result.warnings) || [],
      checks: (state.result && state.result.checks) || [], triangleCount: state.lastGood ? state.lastGood.triangleCount : 0,
      bbox: state.lastGood ? state.lastGood.bbox : null, exportEnabled: canExport(), fields: state.fields.size,
    }),
    viewer: () => (viewer ? viewer.state() : null),
    setTheme,
  });

  init().catch(error => {
    console.error(error);
    setBuildState('error', 'Cannot start');
    showEmpty('Ruckus Mount Builder could not start', error.message);
    window.__rmbReady = true;
  });
})();
