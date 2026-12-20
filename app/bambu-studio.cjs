'use strict';
// Finds Bambu Studio on Windows and opens a 3MF project in it. No Electron imports: the handlers pass
// the saved path in, and tests pass stubs for the file system, reg.exe and spawn.
//
// The file is handed to bambu-studio.exe itself rather than to Windows' .3mf association, which on many
// PCs is 3D Viewer or 3D Builder.
const path = require('node:path');
const fs = require('node:fs');
const { execFile, spawn: nodeSpawn } = require('node:child_process');

const EXE_NAMES = ['bambu-studio.exe', 'BambuStudio.exe'];

// Usual install folders: the installer's default under Program Files, and a per-user install.
function candidatePaths(env = process.env) {
  const roots = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'],
    env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean);
  const out = [];
  for (const root of [...new Set(roots)]) for (const name of EXE_NAMES) out.push(path.win32.join(root, 'Bambu Studio', name));
  return out;
}

const REG_QUERIES = [
  ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Bambu Studio', 'InstallLocation'],
  ['HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Bambu Studio', 'InstallLocation'],
  ['HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Bambu Studio', 'InstallLocation'],
  ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Bambu Studio', 'DisplayIcon'],
  ['HKCR\\Applications\\bambu-studio.exe\\shell\\open\\command', ''],
];

// One value from `reg query` output ("    Name    REG_SZ    data"), as an exe path where it names one.
function parseRegValue(output, name) {
  for (const line of String(output || '').split(/\r?\n/)) {
    const m = /^\s+(.+?)\s{2,}REG_(?:SZ|EXPAND_SZ)\s{2,}(.*)$/.exec(line);
    if (!m) continue;
    if (name ? m[1] !== name : !/^\(.*\)$/.test(m[1])) continue; // the unnamed value: (Default), localized
    let data = m[2].trim();
    const quoted = /^"([^"]+)"/.exec(data);
    if (quoted) data = quoted[1];
    else data = data.replace(/,\s*-?\d+$/, '').replace(/\s+"?%1"?$/, '').trim(); // DisplayIcon "x.exe,0"; open command
    if (!data) continue;
    if (/\.exe$/i.test(data)) return data;
    return EXE_NAMES.map(n => path.win32.join(data, n)); // InstallLocation is a folder
  }
  return null;
}

function regQuery(key, name, run = execFile) {
  return new Promise(resolve => {
    const args = ['query', key, ...(name ? ['/v', name] : ['/ve'])];
    run('reg.exe', args, { windowsHide: true, timeout: 15000 }, (error, stdout) => resolve(error ? '' : String(stdout || '')));
  });
}

const looksLikeBambu = file => /\.exe$/i.test(file) && /bambu/i.test(path.win32.basename(file));

// The saved choice first, then the usual folders, then what the registry says. null if none exists.
async function findBambuStudio({ saved = '', env = process.env, exists = fs.existsSync, run = execFile, platform = process.platform } = {}) {
  if (platform !== 'win32') return null;
  if (saved && looksLikeBambu(saved) && exists(saved)) return saved;
  for (const file of candidatePaths(env)) if (exists(file)) return file;
  for (const [key, name] of REG_QUERIES) {
    const found = parseRegValue(await regQuery(key, name, run), name);
    for (const file of [].concat(found || [])) if (looksLikeBambu(file) && exists(file)) return file;
  }
  return null;
}

// Starts Bambu Studio with the project. It runs on its own: closing this app does not close it.
function openInBambuStudio(exe, file, { spawn = nodeSpawn } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(exe, [file], { cwd: path.dirname(exe), detached: true, stdio: 'ignore', windowsHide: false }); }
    catch (error) { reject(error); return; }
    child.once('error', error => reject(Error('Bambu Studio did not start: ' + error.message)));
    child.once('spawn', () => { child.unref(); resolve({ pid: child.pid }); });
  });
}

module.exports = { candidatePaths, parseRegValue, findBambuStudio, openInBambuStudio, looksLikeBambu, REG_QUERIES };
