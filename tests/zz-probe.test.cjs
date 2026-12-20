'use strict';
// TEMPORARY probe (PR #8): which way of starting a long-lived PowerShell helper works on Windows.
const test = require('node:test');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
test('probe helper start variants', { skip: process.platform !== 'win32' }, async () => {
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmb-probe-'));
  const script = path.join(dir, 'h.ps1');
  fs.writeFileSync(script, "param([string]$Out)\n[IO.File]::WriteAllText($Out, [string]$PID)\n");
  const variants = {
    detachedFiles: (o) => spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Out', o], { detached: true, windowsHide: true, stdio: ['ignore', fs.openSync(o + '.out', 'w'), fs.openSync(o + '.err', 'w')] }),
    detachedIgnore: (o) => spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Out', o], { detached: true, windowsHide: true, stdio: 'ignore' }),
    detachedShown: (o) => spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Out', o], { detached: true, windowsHide: false, stdio: 'ignore' }),
    detachedWindowStyle: (o) => spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', script, '-Out', o], { detached: true, stdio: 'ignore' }),
    attached: (o) => spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Out', o], { windowsHide: true, stdio: 'ignore' }),
    cmdStart: (o) => spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `start "" /min "${ps}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${script}" -Out "${o}"`], { detached: true, windowsHide: true, stdio: 'ignore', windowsVerbatimArguments: true }),
  };
  const results = {};
  await Promise.all(Object.entries(variants).map(async ([name, start]) => {
    const out = path.join(dir, name + '.txt');
    const t0 = Date.now(); let exit = null, pid = null;
    try { const c = start(out); pid = c.pid; c.on('exit', (code) => { exit = code; }); c.on('error', (e) => { exit = 'error ' + e.message; }); } catch (e) { exit = 'throw ' + e.message; }
    for (let i = 0; i < 300 && !fs.existsSync(out); i++) await new Promise(r => setTimeout(r, 200));
    const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return null; } };
    results[name] = { wrote: fs.existsSync(out), helperPid: read(out), childPid: pid, exit, ms: Date.now() - t0, err: read(out + '.err') };
  }));
  console.log('PROBE ' + JSON.stringify(results));
});
