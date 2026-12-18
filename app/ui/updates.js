// Update notice (bottom right), the Settings card and the install review dialog. The notice never
// opens a dialog by itself; every download, install and restart starts with the user's click.
(function (root) {
  'use strict';
  const F = root.RMBFormat, D = root.RMBDialogs, { icon } = root.RMBIcons, h = D.h;
  const PRODUCT = F.PRODUCT;
  let bridge = null, status = null, dismissedKey = '', openSettings = () => {}, toastError = () => {};
  const cards = new Set(); // live Settings cards to refresh
  let review = null; // open install review { pending, progress }

  function versions(s) {
    return h('span', { class: 'update-versions', 'aria-label': 'Version ' + s.current + ' to ' + s.version },
      h('span', { class: 'update-pill' }, s.current), h('span', { 'aria-hidden': 'true' }, '→'), h('span', { class: 'update-pill new' }, s.version));
  }
  function whatsNew(s, full) {
    if (!s.notes || !s.notes.length) return null;
    const body = h('div', { class: 'whatsnew-body', html: F.safeMarkdown(s.notes, full ? 0 : 4) });
    return h('div', { class: 'whatsnew' },
      h('div', { class: 'whatsnew-head' }, h('strong', {}, 'What’s new'), s.version && s.version !== s.current ? versions(s) : null),
      body,
      s.readMore ? h('button', { type: 'button', class: 'link-btn', onclick: () => bridge.openReleaseInfo(s.readMore) }, 'Full release notes', icon('external')) : null);
  }
  function transfer(p) {
    const verifying = p.phase === 'verifying' || p.percent >= 100;
    const bar = h('progress', { max: String(p.size || 100), 'aria-label': 'Update download progress' });
    bar.value = verifying ? (p.size || 100) : (p.size ? p.bytes : p.percent);
    return h('div', { class: 'update-transfer' + (verifying ? ' verifying' : '') },
      h('div', { class: 'update-transfer-label' }, h('span', {}, verifying ? 'Verifying download' : p.progressLabel), h('strong', {}, p.percent + '%')),
      h('div', { class: 'update-bar' }, bar),
      h('small', { class: 'update-transfer-note' }, icon('check'), 'Checked against the release’s SHA-256 digest before it can be installed.'));
  }
  function primaryButton(s, p) {
    if (!p.action) return null;
    const b = D.button(p.actionLabel, { kind: 'primary', iconName: p.action === 'review' ? 'refresh' : p.action === 'check' ? 'refresh' : 'download' });
    b.dataset.updateAction = p.action;
    if (p.actionDisabled) b.disabled = true;
    b.addEventListener('click', () => act(p.action));
    return b;
  }
  // The card body shared by the notice and the Settings dialog.
  function cardBody(s, { notice }) {
    const p = F.updatePresentation(s);
    const meta = [];
    if (p.showVersions) meta.push(versions(s));
    else meta.push(h('span', {}, 'Installed ' + (s.current || '')));
    if (p.sizeLabel && (s.phase === 'available' || s.phase === 'downloading')) meta.push(h('span', { class: 'update-size' }, p.sizeLabel));
    const frag = document.createDocumentFragment();
    frag.append(h('div', { class: 'update-head' },
      h('span', { class: 'update-symbol' }, icon(p.icon)),
      h('div', { class: 'update-copy' },
        h('span', { class: 'update-kicker' }, PRODUCT),
        h('strong', { class: 'update-title', role: 'status' }, p.title),
        h('div', { class: 'update-meta' }, meta))));
    frag.append(h('p', { class: 'update-description' }, p.description));
    if (notice && s.notes && s.notes.length && ['available', 'ready'].includes(s.phase)) {
      const first = String(s.notes[0]).replace(/^\s*(?:[-*]\s+|#{1,6}\s+)/, '');
      frag.append(h('p', { class: 'update-summary', title: first, html: F.safeMarkdown([first], 1).replace(/^<ul><li>|<\/li><\/ul>$/g, '') }));
    }
    if (s.phase === 'downloading' || s.phase === 'verifying') frag.append(transfer(p));
    const actions = h('div', { class: 'update-actions' }, primaryButton(s, p));
    if (notice) {
      actions.append(D.button('Details', { kind: 'quiet', onClick: () => openSettings('updates') }));
      if (s.phase !== 'installing') actions.append(D.button('Not now', { kind: 'quiet', onClick: notNow }));
    } else {
      actions.append(D.button('Release history', { kind: 'secondary', iconName: 'external', onClick: () => root.rmb.openExternal(s.releases || 'https://github.com/TechSavageWorks/Ruckus-Mount-Builder/releases') }));
    }
    frag.append(actions);
    return { frag, p };
  }

  function renderNotice() {
    const box = document.getElementById('updateNotice');
    const visible = !!status && F.noticeVisible(status) && dismissedKey !== F.noticeKey(status);
    box.hidden = !visible;
    if (!visible) { box.replaceChildren(); return; }
    const focusedAction = box.contains(document.activeElement) ? document.activeElement.dataset.updateAction || document.activeElement.textContent : null;
    const { frag, p } = cardBody(status, { notice: true });
    box.dataset.tone = p.tone; box.dataset.spinning = String(p.spinning);
    box.replaceChildren(frag);
    if (focusedAction) {
      const again = [...box.querySelectorAll('button')].find(b => (b.dataset.updateAction || b.textContent) === focusedAction);
      if (again && !again.disabled) again.focus({ preventScroll: true });
    }
  }
  function notNow() {
    const s = status || {};
    if (s.version && s.version !== s.current && ['available', 'ready', 'downloading', 'verifying'].includes(s.phase)) bridge.postpone(s.version);
    dismissedKey = F.noticeKey(s);
    renderNotice();
  }

  async function act(action) {
    try {
      if (action === 'download') {
        const r = await bridge.downloadUpdate();
        if (r && r.ok === false && r.message && !(status && status.phase === 'error')) toastError('The update could not download', r.message);
      } else if (action === 'review') reviewInstall();
      else if (action === 'check') await bridge.checkUpdate();
    } catch (error) { toastError('Update', error.message); }
  }

  // Settings > App updates
  function settingsSection() {
    const card = h('div', { class: 'update-card' });
    const checkButton = D.button('Check for updates', { iconName: 'refresh', onClick: () => act('check') });
    const auto = h('input', { type: 'checkbox', id: 'autoUpdates' });
    auto.addEventListener('change', () => bridge.setAutomatic(auto.checked));
    const facts = h('dl', { class: 'facts' });
    const whats = h('div');
    const section = h('section', { class: 'section', id: 'settings-updates', 'aria-labelledby': 'updatesHeading' },
      h('div', { class: 'section-head' }, h('h3', { id: 'updatesHeading' }, 'App updates'), checkButton),
      card,
      whats,
      h('label', { class: 'tick', for: 'autoUpdates' }, auto,
        h('span', {}, 'Check for updates automatically', h('small', {}, 'At startup, every 5 minutes while online, and when you come back to the app. Downloading and restarting always wait for you.'))),
      h('details', { class: 'expander' },
        h('summary', {}, icon('chevronRight'), 'Update information'),
        h('div', { class: 'expander-body' }, facts,
          h('p', { class: 'muted verify-note' }, 'How downloads are verified: updates come only from the TechSavageWorks/Ruckus-Mount-Builder releases on GitHub. The app checks each download against the SHA-256 digest and size published with the release, makes sure it is a Windows program named ' + PRODUCT + ' with the expected version and, when this copy is signed, that it carries the same publisher signature. The previous version is kept so it can be restored if the new one does not start.'))));
    const refresh = () => {
      const s = status || { phase: 'idle', current: '' };
      const { frag, p } = cardBody(s, { notice: false });
      card.dataset.tone = p.tone; card.dataset.spinning = String(p.spinning);
      card.replaceChildren(frag);
      checkButton.disabled = p.busy || s.phase === 'installing';
      auto.checked = s.automatic !== false;
      const when = t => t ? new Date(t).toLocaleString() : 'Not yet';
      facts.replaceChildren(
        h('dt', {}, 'Installed version'), h('dd', {}, s.current || '-'),
        h('dt', {}, 'Latest known version'), h('dd', {}, s.version && s.lastCheckedAt ? s.version : 'Unknown'),
        h('dt', {}, 'Last successful check'), h('dd', {}, when(s.lastCheckedAt)),
        h('dt', {}, 'Next automatic check'), h('dd', {}, !s.automatic ? 'Off' : !s.scheduled ? 'Only in the packaged app' : s.nextCheckAt ? 'About ' + new Date(s.nextCheckAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Soon'),
        h('dt', {}, 'Installs here'), h('dd', {}, s.canInstall ? 'Yes, in place of this EXE' : 'No (development copy); download new versions from the release page'));
      whats.replaceChildren(whatsNew(s, false) || '');
    };
    refresh();
    cards.add(refresh);
    const observer = new MutationObserver(() => { if (!section.isConnected) { cards.delete(refresh); observer.disconnect(); } });
    observer.observe(document.body, { childList: true, subtree: true });
    return section;
  }

  // What the installer is doing while the button says "Preparing...", with the time spent on it. On a
  // busy PC these steps have taken minutes, and with no sign of life the dialog looked stuck.
  function installProgress() {
    const stepText = h('span', {});
    const time = h('strong', {});
    const hint = h('small', { class: 'update-transfer-note' }, icon('check'),
      'This can take a few minutes on a busy PC. You can also close ' + PRODUCT + ' now: the update installs as soon as it closes.');
    const el = h('div', { class: 'update-transfer verifying', role: 'status', 'aria-live': 'polite', hidden: '' },
      h('div', { class: 'update-transfer-label' }, stepText, time), hint);
    let step = null, started = 0, timer = 0;
    const clock = ms => { const t = Math.max(0, Math.round(ms / 1000)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
    function tick() {
      if (!step) return;
      time.textContent = clock(Date.now() - started);
      hint.hidden = !(step.helper && Date.now() - started > 20000);
    }
    return {
      el,
      update(next) {
        if (!next || !next.text) { step = null; el.hidden = true; clearInterval(timer); timer = 0; return; }
        if (!step) started = Date.now();
        step = next; stepText.textContent = next.text + '...'; el.hidden = false; tick();
        if (!timer) timer = setInterval(tick, 1000);
      },
      stop() { clearInterval(timer); timer = 0; },
    };
  }

  function reviewInstall() {
    const s = status;
    if (!s || !s.ready) return;
    const progress = installProgress();
    const error = h('p', { class: 'inline-error', role: 'alert' });
    const body = h('div', {},
      whatsNew(s, true) || h('div', { class: 'whatsnew' }, h('div', { class: 'whatsnew-head' }, h('strong', {}, 'Ready to install'), versions(s))),
      h('ul', { class: 'assurances' },
        h('li', {}, icon('check'), 'The app closes, installs the verified update in place of this EXE and reopens.'),
        h('li', {}, icon('check'), 'Your sizes, presets, theme and export folder are kept.'),
        h('li', {}, icon('check'), 'The previous version is kept and restored automatically if the new one does not start.')),
      h('p', { class: 'review-note' }, 'Finish any export first. The install waits until nothing is being saved.'),
      progress.el, error);
    const pending = D.open({
      title: 'Install ' + PRODUCT + ' ' + s.version + '?', subtitle: 'Review the update before restarting', size: 'md', body,
      labelledIcon: icon('download'),
      actions: [
        { label: 'Cancel', value: null },
        { label: 'Install and restart', kind: 'primary', iconName: 'refresh', autofocus: true, close: false,
          onClick: async (_e, { button }) => {
            error.textContent = '';
            button.disabled = true; button.querySelector('.btn-label').textContent = 'Preparing...';
            const r = await bridge.installUpdate().catch(e => ({ ok: false, message: e.message }));
            if (r && r.ok) { button.querySelector('.btn-label').textContent = 'Restarting...'; return false; }
            error.textContent = (r && r.message) || 'The update could not be installed.';
            button.disabled = false; button.querySelector('.btn-label').textContent = 'Install and restart';
            return false;
          } },
      ],
    });
    review = { pending, progress };
    pending.then(() => { progress.stop(); review = null; });
  }

  function apply(next) {
    if (!next) return;
    status = next;
    if (review) review.progress.update(next.installStep);
    renderNotice();
    for (const refresh of cards) refresh();
  }

  function init(options) {
    bridge = options.bridge; openSettings = options.openSettings; toastError = options.toastError;
    bridge.onUpdateStatus(apply);
    bridge.getUpdateStatus().then(apply).catch(() => {});
  }
  function check() { dismissedKey = ''; return act('check'); }

  root.RMBUpdates = Object.freeze({ init, settingsSection, check, status: () => status, reviewInstall });
})(window);
