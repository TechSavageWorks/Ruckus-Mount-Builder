'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { spawn: nodeSpawn } = require('node:child_process');

// Starts the install helper (Windows PowerShell running update-install.ps1) with its own lifetime: it
// must outlive this app, which closes before the helper swaps the EXE.
//
// Up to 1.1.0 a bootstrap Windows PowerShell ran Start-Process for the helper. On the owner's PC each
// Windows PowerShell start took about three minutes, so the bootstrap alone used most of its
// five-minute limit ("Starting the Windows installer... 3:20") and the install never closed the app.
// The helper is now started by `cmd /c start`, which takes about two seconds. Other ways were measured
// on windows-latest (PR #8): a detached PowerShell (no console) exits 0 without running the script, and
// an attached one is ended with this app. cmd exits at once; the helper reports its own process ID in
// its progress and ready files. The launcher's output goes to a log in the updates folder, and its
// working folder is the updates folder, so nothing holds a handle into the portable unpack folder.
function launchWindowsHelper(helper, jobFile, storage, { spawn = nodeSpawn, platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return Promise.reject(Error('Windows installer required'));
  for (const p of [helper, jobFile, storage]) {
    // cmd reads " and % as syntax even inside quotes; the app's own paths never hold them.
    if (/["%\r\n]/.test(p)) return Promise.reject(Error('Unsupported character in the updates folder path: ' + p));
  }
  const root = env.SystemRoot || 'C:\\Windows';
  const powershell = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const cmd = path.join(root, 'System32', 'cmd.exe');
  const stem = path.basename(helper, '.ps1');
  const launchLog = path.join(storage, stem + '.log');
  const out = fs.openSync(launchLog, 'wx', 0o600);
  const command = `start "" /min "${powershell}" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass`
    + ` -File "${helper}" -JobFile "${jobFile}"`;
  return new Promise((resolve, reject) => {
    let child;
    const close = () => { try { fs.closeSync(out); } catch { /* closed */ } };
    try {
      child = spawn(cmd, ['/d', '/s', '/c', '"' + command + '"'],
        { cwd: storage, detached: true, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', out, out], env: { ...env } });
    } catch (error) { close(); reject(error); return; }
    child.once('error', error => { close(); reject(Error('Windows could not start the installer: ' + error.message)); });
    child.once('spawn', () => {
      close();
      const pid = child.pid;
      child.unref();
      // pid is cmd's, which exits at once; waitForHelper learns the helper's own ID from its files.
      resolve({ pid, helperPid: null, helperLog: launchLog });
    });
  });
}
module.exports = { launchWindowsHelper };
