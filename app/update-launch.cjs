'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { spawn: nodeSpawn } = require('node:child_process');

// Starts the install helper (Windows PowerShell running update-install.ps1) as a detached process
// with its own lifetime: it outlives this app, which must close before the helper can swap the EXE.
// Its output goes to log files in the updates folder, its working folder is the updates folder, and
// it holds no handle into the portable app's unpack folder.
//
// Up to 1.1.0 a bootstrap PowerShell ran Start-Process to do this. On the owner's PC each Windows
// PowerShell start took about three minutes, so the bootstrap alone used most of its five-minute limit
// before the helper even began ("Starting the Windows installer... 3:20"), and the install never got
// as far as closing the app. Starting the helper directly saves that whole PowerShell start.
function launchWindowsHelper(helper, jobFile, storage, { spawn = nodeSpawn, platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return Promise.reject(Error('Windows installer required'));
  const powershell = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const stem = path.basename(helper, '.ps1');
  const stdoutLog = path.join(storage, stem + '.out.log');
  const stderrLog = path.join(storage, stem + '.log');
  const out = fs.openSync(stdoutLog, 'wx', 0o600);
  let err;
  try { err = fs.openSync(stderrLog, 'wx', 0o600); } catch (error) { fs.closeSync(out); return Promise.reject(error); }
  return new Promise((resolve, reject) => {
    let child;
    const done = () => { try { fs.closeSync(out); } catch { /* closed */ } try { fs.closeSync(err); } catch { /* closed */ } };
    try {
      child = spawn(powershell,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-JobFile', jobFile],
        { cwd: storage, detached: true, windowsHide: true, stdio: ['ignore', out, err], env: { ...env } });
    } catch (error) { done(); reject(error); return; }
    child.once('error', error => { done(); reject(Error('Windows could not start the installer: ' + error.message)); });
    child.once('spawn', () => {
      done();
      const pid = child.pid;
      child.unref();
      if (!Number.isSafeInteger(pid) || pid <= 0) { reject(Error('Invalid installer process ID')); return; }
      resolve({ pid, helperLog: stderrLog });
    });
  });
}
module.exports = { launchWindowsHelper };
