'use strict';
// The window.rmb bridge (contextIsolation on, nodeIntegration off, sandboxed renderer).
// Every call goes to a main-process handler that checks the sender and its arguments.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
function subscribe(channel, callback) {
  if (typeof callback !== 'function') throw new TypeError('A callback is required.');
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('rmb', Object.freeze({
  info: () => call('rmb:info'),
  schema: () => call('rmb:schema'),
  build: input => call('rmb:build', input),
  exportFile: request => call('rmb:export', request),
  openInBambu: request => call('rmb:open-in-bambu', request),
  settings: Object.freeze({
    get: () => call('rmb:settings-get'),
    set: patch => call('rmb:settings-set', patch),
  }),
  presets: Object.freeze({
    list: () => call('rmb:presets-list'),
    save: (name, input) => call('rmb:presets-save', name, input),
    remove: name => call('rmb:presets-remove', name),
  }),
  openPath: file => call('rmb:open-path', file),
  showInFolder: file => call('rmb:show-in-folder', file),
  openDataFolder: () => call('rmb:open-data-folder'),
  openExternal: url => call('rmb:open-external', url),
  // Same shape as Frame Builder's update bridge, plus postpone and the automatic-check choice.
  updates: Object.freeze({
    getUpdateStatus: () => call('rmb:update-status'),
    checkUpdate: () => call('rmb:update-check'),
    downloadUpdate: () => call('rmb:update-download'),
    installUpdate: () => call('rmb:update-install'),
    postpone: version => call('rmb:update-postpone', version),
    setAutomatic: on => call('rmb:update-auto', on === true),
    openReleaseInfo: url => call('rmb:open-release', url),
    onUpdateStatus: callback => subscribe('rmb:update-status', callback),
  }),
}));
