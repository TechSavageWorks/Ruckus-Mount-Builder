// Themed dialogs (built on <dialog>), menus and toasts. The app never uses window.alert, confirm or
// prompt, or native message boxes: every question looks like the main window.
(function (root) {
  'use strict';
  const { icon } = root.RMBIcons;

  // h('div', { class: 'x', onclick: fn }, child, 'text', ...)
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key === 'html') el.innerHTML = value; // Only for escaped or static markup.
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
      else if (key === 'text') el.textContent = value;
      else el.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }
  function button(label, { kind = 'secondary', iconName, onClick, attrs = {} } = {}) {
    const b = h('button', { type: 'button', class: 'btn' + (kind === 'secondary' ? '' : ' ' + kind), ...attrs });
    if (iconName) b.append(icon(iconName));
    b.append(h('span', { class: 'btn-label' }, label));
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  let openCount = 0;
  // open({ title, subtitle, body, actions:[{label, kind, value, iconName, autofocus, close:false, onClick}], size, onOpen, onClose })
  // Resolves with the clicked action's value, or null when cancelled (Escape, the close button).
  function open(options) {
    const { title, subtitle, body, actions = [], size = 'md', onOpen, labelledIcon, className } = options;
    const previous = document.activeElement;
    const id = 'dlg-' + Math.random().toString(36).slice(2, 9);
    const dialog = h('dialog', { class: 'modal modal-' + size + (className ? ' ' + className : ''), 'aria-labelledby': id + '-title', 'aria-describedby': subtitle ? id + '-sub' : undefined });
    let settle;
    const done = new Promise(resolve => { settle = resolve; });
    let result = null;
    const close = value => { result = value; if (dialog.open) dialog.close(); };
    const closeButton = h('button', { type: 'button', class: 'icon-btn modal-close', 'aria-label': 'Close', title: 'Close', onclick: () => close(null) }, icon('close'));
    const head = h('header', { class: 'modal-head' },
      labelledIcon ? h('span', { class: 'modal-icon' }, labelledIcon) : null,
      h('div', { class: 'modal-titles' },
        h('h2', { id: id + '-title', class: 'modal-title' }, title),
        subtitle ? h('p', { id: id + '-sub', class: 'modal-subtitle' }, subtitle) : null),
      closeButton);
    const bodyEl = h('div', { class: 'modal-body' });
    if (body) bodyEl.append(body);
    const foot = h('footer', { class: 'modal-foot' });
    let focusTarget = null;
    for (const a of actions) {
      const b = button(a.label, { kind: a.kind || 'secondary', iconName: a.iconName });
      if (a.id) b.id = a.id;
      b.addEventListener('click', async event => {
        if (a.onClick) {
          const keepOpen = await a.onClick(event, { close, dialog, button: b });
          if (keepOpen === false || a.close === false) return;
        } else if (a.close === false) return;
        close(a.value === undefined ? a.label : a.value);
      });
      if (a.autofocus) focusTarget = b;
      foot.append(b);
    }
    if (!actions.length) foot.hidden = true;
    dialog.append(head, bodyEl, foot);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(null); });
    dialog.addEventListener('close', () => {
      openCount = Math.max(0, openCount - 1);
      document.documentElement.classList.toggle('has-modal', openCount > 0);
      dialog.remove();
      if (options.onClose) options.onClose(result);
      if (previous && previous.isConnected && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
      settle(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    openCount++;
    document.documentElement.classList.add('has-modal');
    if (onOpen) onOpen({ dialog, body: bodyEl, close, foot });
    const auto = bodyEl.querySelector('[autofocus]') || focusTarget || foot.querySelector('.btn.primary') || closeButton;
    auto.focus({ preventScroll: true });
    return Object.assign(done, { dialog, body: bodyEl, close });
  }

  function confirm({ title, text, confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false, iconName }) {
    return open({
      title, size: 'sm', labelledIcon: iconName ? icon(iconName) : null,
      body: h('p', { class: 'modal-text' }, text),
      actions: [{ label: cancelLabel, value: false }, { label: confirmLabel, kind: danger ? 'danger' : 'primary', value: true, autofocus: !danger }],
    }).then(v => v === true);
  }

  // prompt({ title, label, value, hint, confirmLabel, validate(value) -> message or '' , note(value) -> text })
  function prompt({ title, label, value = '', hint = '', confirmLabel = 'Save', validate = () => '', note = () => '' }) {
    const inputId = 'prompt-' + Math.random().toString(36).slice(2, 8);
    const input = h('input', { id: inputId, class: 'text-input', type: 'text', value, autocomplete: 'off', spellcheck: 'false', maxlength: '60', autofocus: true, 'aria-describedby': inputId + '-msg' });
    const message = h('p', { id: inputId + '-msg', class: 'field-msg', role: 'status' }, hint);
    const body = h('div', { class: 'prompt-body' }, h('label', { class: 'prompt-label', for: inputId }, label), input, message);
    let current = value;
    const refresh = () => {
      current = input.value;
      const error = validate(current);
      message.textContent = error || note(current) || hint;
      message.dataset.level = error ? 'error' : '';
      input.setAttribute('aria-invalid', error ? 'true' : 'false');
      return !error;
    };
    input.addEventListener('input', refresh);
    const pending = open({
      title, size: 'sm', body,
      actions: [{ label: 'Cancel', value: null }, { label: confirmLabel, kind: 'primary', value: 'ok', onClick: () => refresh() ? undefined : false }],
      onOpen: () => { input.select(); },
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); if (refresh()) pending.close('ok'); }
    });
    return pending.then(v => v === 'ok' ? current.trim() : null);
  }

  // A small popup menu anchored to a button: arrow keys move, Escape closes and returns focus.
  function menu(trigger, panel, { onOpen } = {}) {
    let isOpen = false;
    const items = () => [...panel.querySelectorAll('[role="menuitem"]:not([disabled])')];
    function show() {
      if (isOpen) return;
      if (onOpen) onOpen(panel);
      panel.hidden = false; isOpen = true; trigger.setAttribute('aria-expanded', 'true');
      (items()[0] || panel).focus({ preventScroll: true });
      setTimeout(() => document.addEventListener('pointerdown', outside, true));
    }
    function hide(returnFocus = true) {
      if (!isOpen) return;
      panel.hidden = true; isOpen = false; trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true);
      if (returnFocus) trigger.focus({ preventScroll: true });
    }
    function outside(event) { if (!panel.contains(event.target) && !trigger.contains(event.target)) hide(false); }
    trigger.addEventListener('click', () => (isOpen ? hide() : show()));
    trigger.addEventListener('keydown', event => { if (event.key === 'ArrowDown') { event.preventDefault(); show(); } });
    panel.addEventListener('keydown', event => {
      const list = items(), at = list.indexOf(document.activeElement);
      if (event.key === 'Escape') { event.preventDefault(); hide(); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); (list[(at + 1) % list.length] || list[0])?.focus(); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); (list[(at - 1 + list.length) % list.length] || list[0])?.focus(); }
      else if (event.key === 'Home') { event.preventDefault(); list[0]?.focus(); }
      else if (event.key === 'End') { event.preventDefault(); list[list.length - 1]?.focus(); }
      else if (event.key === 'Tab') hide(false);
    });
    panel.addEventListener('click', event => { if (event.target.closest('[role="menuitem"]')) hide(false); });
    return { show, hide, get open() { return isOpen; } };
  }

  // One toast at a time, above the footer on the left; success toasts stay until closed or replaced.
  let toastTimer = 0;
  function toast({ kind = 'info', title, text, detail, actions = [], timeout = 0 }) {
    const region = document.getElementById('toastRegion');
    clearTimeout(toastTimer);
    region.replaceChildren();
    const el = h('div', { class: 'toast toast-' + kind, role: kind === 'error' ? 'alert' : 'status' },
      h('span', { class: 'toast-icon' }, icon(kind === 'error' ? 'alert' : kind === 'success' ? 'check' : 'info')),
      h('div', { class: 'toast-copy' },
        h('strong', { class: 'toast-title' }, title),
        text ? h('p', { class: 'toast-text' }, text) : null,
        detail ? h('p', { class: 'toast-detail', title: detail }, detail) : null,
        actions.length ? h('div', { class: 'toast-actions' }, actions.map(a => button(a.label, { kind: a.kind || 'secondary', iconName: a.iconName, onClick: a.onClick }))) : null),
      h('button', { type: 'button', class: 'icon-btn toast-close', 'aria-label': 'Close message', title: 'Close', onclick: () => el.remove() }, icon('close')));
    region.append(el);
    if (timeout) {
      const arm = () => { clearTimeout(toastTimer); toastTimer = setTimeout(() => el.remove(), timeout); };
      el.addEventListener('pointerenter', () => clearTimeout(toastTimer));
      el.addEventListener('pointerleave', arm);
      el.addEventListener('focusin', () => clearTimeout(toastTimer));
      arm();
    }
    return el;
  }

  root.RMBDialogs = Object.freeze({ h, button, open, confirm, prompt, menu, toast, isOpen: () => openCount > 0 });
})(window);
