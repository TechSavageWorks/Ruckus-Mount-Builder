'use strict';
// Starts the real app and checks it end to end:
//   1. the window becomes visible and the page reports ready (the same health receipt the updater
//      uses after an install),
//   2. the default mount is built and shown, with no errors and every hinge check passing,
//   3. "Export 3MF for Bambu Studio" and "Export STL" are clicked in the page and the files arrive
//      through IPC (the save dialog is answered by this script),
//   4. a screenshot of the window is saved.
// The script drives the main process through the Node inspector (--inspect on 127.0.0.1), so it
// needs no extra packages and works for `electron .` and for the packaged EXE.
//
//   node scripts/smoke.cjs                          development copy (electron + this folder)
//   node scripts/smoke.cjs --exe "dist\Ruckus_Mount_Builder_1.0.0_Windows_x64.exe"
//   options: --out shot.png   --shots <folder> (light, dark, narrow, dialogs, update notice)
//            --timeout <seconds for start-up, default 240>   --keep (leave the window open)
//            --software-gl (development copy only: Chromium's software WebGL, so a PC or Linux xvfb
//            session without a usable GPU still draws the part, for README screenshots)
// A development run uses a throwaway profile. An EXE run uses the real per-user profile
// (%APPDATA%\Ruckus Mount Builder); its settings.json is restored afterwards.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const PRODUCT = 'Ruckus Mount Builder';

function parseArgs(argv) {
  const out = { exe: '', out: '', shots: '', timeout: 240, keep: false, softwareGl: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--exe') out.exe = path.resolve(argv[++i]);
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--shots') out.shots = path.resolve(argv[++i]);
    else if (a === '--timeout') out.timeout = Number(argv[++i]) || 240;
    else if (a === '--keep') out.keep = true;
    else if (a === '--software-gl') out.softwareGl = true;
    else throw Error('Unknown option ' + a);
  }
  return out;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = text => console.log('[smoke] ' + text);

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(Error('timeout')));
  });
}

async function freePort() {
  const net = require('node:net');
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

class Inspector {
  static async connect(port, deadline) {
    let target = null;
    while (Date.now() < deadline) {
      try { target = (await getJson('http://127.0.0.1:' + port + '/json/list'))[0]; if (target) break; } catch { /* not up yet */ }
      await sleep(500);
    }
    if (!target) throw Error('The main-process inspector did not answer on port ' + port + '. Is the EnableNodeCliInspectArguments fuse turned off?');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(Error('Inspector connection failed')); });
    return new Inspector(ws);
  }
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.onmessage = event => {
      const msg = JSON.parse(event.data);
      const p = msg.id && this.pending.get(msg.id);
      if (p) { this.pending.delete(msg.id); msg.error ? p.reject(Error(msg.error.message)) : p.resolve(msg.result); }
    };
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  // Runs an async function body in the main process with `main` (main.cjs exports), `electron`,
  // `win` (the app window), `page(js)` (run JS in the window) and `fs`/`path`.
  async run(body, arg = null) {
    const expression = `(async () => {
      const M = process.getBuiltinModule('module');
      const key = Object.keys(M._cache).find(k => /[\\\\/]app[\\\\/]main\\.cjs$/.test(k));
      if (!key) throw Error('main.cjs is not loaded yet');
      const main = M._cache[key].exports;
      const req = M.createRequire(key);
      const electron = req('electron'), fs = req('node:fs'), path = req('node:path');
      const win = main.getWindow();
      const page = js => win.webContents.executeJavaScript(js, true);
      const arg = ${JSON.stringify(arg)};
      ${body}
    })()`;
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 120000 });
    if (r.exceptionDetails) throw Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch { /* gone */ } }
}

function processAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function killTree(pid) {
  if (!pid || !processAlive(pid)) return;
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); }
  catch { try { process.kill(pid); } catch { /* gone */ } }
}

function appLog(profile) {
  try { return '\napp.log:\n' + fs.readFileSync(path.join(profile, 'logs', 'app.log'), 'utf8').split('\n').slice(-15).join('\n'); }
  catch { return ''; }
}

function checkZip(file) {
  const b = fs.readFileSync(file);
  if (b.subarray(0, 4).toString('latin1') !== 'PK\u0003\u0004') throw Error(file + ' is not a ZIP file');
  for (const part of ['[Content_Types].xml', '3D/3dmodel.model']) if (!b.includes(part)) throw Error(file + ' has no ' + part);
  return b.length;
}
function checkStl(file) {
  const b = fs.readFileSync(file);
  const n = b.readUInt32LE(80);
  if (b.length !== 84 + 50 * n || n < 100) throw Error(file + ' is not a valid binary STL (' + n + ' triangles, ' + b.length + ' bytes)');
  return n;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (process.platform !== 'win32' && opts.exe) throw Error('The EXE smoke test runs on Windows only');
  const port = await freePort();
  const id = crypto.randomBytes(12).toString('hex');
  const token = crypto.randomBytes(24).toString('hex');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rmb-smoke-'));
  const exportDir = path.join(work, 'exports');
  fs.mkdirSync(exportDir);
  let profile, command, args;
  const env = { ...process.env, RMB_HEALTH_TOKEN: token };
  delete env.ELECTRON_RUN_AS_NODE;
  if (opts.exe) {
    if (!fs.existsSync(opts.exe)) throw Error('No such EXE: ' + opts.exe);
    profile = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), PRODUCT);
    command = opts.exe; args = ['--inspect=127.0.0.1:' + port];
  } else {
    profile = path.join(work, 'profile');
    env.RMB_PROFILE_DIR = profile;
    command = require('electron'); args = ['--inspect=127.0.0.1:' + port, root];
    if (opts.softwareGl) args.splice(1, 0, '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist');
  }
  const settingsFile = path.join(profile, 'settings.json');
  const savedSettings = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile) : null;
  const health = path.join(profile, 'updates', 'health-' + id + '.txt');
  fs.mkdirSync(path.dirname(health), { recursive: true });
  env.RMB_HEALTH_FILE = health;

  log('Starting ' + (opts.exe ? path.basename(opts.exe) : 'the development copy') + ' (inspector port ' + port + ')');
  const started = Date.now();
  let child, output = '', exited = null, attempts = 0;
  const launch = () => {
    attempts++; output = ''; exited = null;
    child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    child.on('exit', code => { exited = code; });
  };
  launch();
  let inspector = null;
  const report = { ok: false };
  try {
    const deadline = started + opts.timeout * 1000;
    while (!fs.existsSync(health)) {
      // One retry: a first start on a busy PC has been seen to end with code 1 and no message.
      if (exited !== null && exited !== 0 && attempts < 2 && Date.now() < deadline) {
        log('The app ended with code ' + exited + ' after ' + Math.round((Date.now() - started) / 1000) + ' s without a window; starting it once more');
        await sleep(2000); launch(); continue;
      }
      if (exited !== null) throw Error('The app exited (code ' + exited + ') before its window was ready. Is another copy running?\n' + output.slice(-2000) + appLog(profile));
      if (Date.now() > deadline) throw Error('No visible, ready window within ' + opts.timeout + ' s\n' + output.slice(-2000) + appLog(profile));
      await sleep(250);
    }
    const receipt = JSON.parse(fs.readFileSync(health, 'utf8'));
    if (receipt.token !== token || !receipt.windowVisible || !receipt.rendererReady) throw Error('Unexpected health receipt ' + JSON.stringify(receipt));
    report.startSeconds = Math.round((Date.now() - started) / 100) / 10;
    report.attempts = attempts;
    report.version = receipt.version;
    log('Window visible and ready after ' + report.startSeconds + ' s (version ' + receipt.version + ')');

    inspector = await Inspector.connect(port, Date.now() + 30000);
    // Bring the window forward so its contents are painted for the screenshots.
    await inspector.run(`win.setAlwaysOnTop(true); win.show(); win.moveTop(); return true;`);

    const state = await inspector.run(`
      const until = Date.now() + 90000;
      let s;
      while (Date.now() < until) {
        s = await page('window.RMBApp && window.RMBApp.state()');
        if (s && s.ready && s.buildState !== 'building') break;
        await new Promise(r => setTimeout(r, 250));
      }
      return { ...s, viewer: await page('window.RMBApp.viewer()'), title: win.getTitle(), visible: win.isVisible(), bounds: win.getBounds(), packaged: electron.app.isPackaged };`);
    report.state = { buildState: state.buildState, triangles: state.triangleCount, bbox: state.bbox, fields: state.fields, errors: state.errors, checks: state.checks.map(c => c.label + ' ' + (c.ok ? 'ok' : 'FAIL')), renderer: state.viewer.renderer, drawn: state.viewer.triangles, packaged: state.packaged };
    if (state.buildState !== 'ready') throw Error('The model did not build: ' + JSON.stringify(state.errors));
    if (!(state.triangleCount > 100)) throw Error('No model in the preview');
    if (state.viewer.renderer !== 'none' && state.viewer.triangles !== state.triangleCount) throw Error('The preview is not showing the built model');
    if (!state.checks.length || !state.checks.every(c => c.ok)) throw Error('Hinge checks failed: ' + JSON.stringify(state.checks));
    const size = state.bbox.max.map((v, i) => Math.round((v - state.bbox.min[i]) * 100) / 100);
    log('Model built: ' + state.triangleCount + ' triangles, ' + size.join(' x ') + ' mm, preview ' + state.viewer.renderer + ', ' + state.fields + ' fields, checks: ' + report.state.checks.join(', '));

    // Exports, clicked in the page; this script answers the save dialog.
    report.exports = await inspector.run(`
      const original = electron.dialog.showSaveDialog;
      const seen = [];
      electron.dialog.showSaveDialog = async (_w, o) => { seen.push(path.basename(o.defaultPath)); return { canceled: false, filePath: path.join(arg, path.basename(o.defaultPath)) }; };
      try {
        const out = {};
        for (const [button, title] of [['export3mf', '3MF project saved'], ['exportStl', 'STL saved']]) {
          await page("document.querySelectorAll('.toast').forEach(t => t.remove()); document.getElementById('" + button + "').click(); true");
          const until = Date.now() + 60000; let t = null;
          while (Date.now() < until) {
            t = await page("(() => { const t = document.querySelector('.toast'); return t ? { title: t.querySelector('.toast-title').textContent, text: t.textContent, kind: t.dataset.kind || t.className } : null; })()");
            if (t) break;
            await new Promise(r => setTimeout(r, 200));
          }
          if (!t || t.title !== title) throw Error('Export via ' + button + ' did not finish: ' + JSON.stringify(t));
          out[button] = t;
        }
        return { seen, toasts: out, files: fs.readdirSync(arg) };
      } finally { electron.dialog.showSaveDialog = original; }`, exportDir);
    const threeMf = report.exports.files.find(f => f.endsWith('.3mf'));
    const stl = report.exports.files.find(f => f.endsWith('.stl'));
    if (!threeMf || !stl) throw Error('Export files missing: ' + report.exports.files.join(', '));
    report.exports.threeMfBytes = checkZip(path.join(exportDir, threeMf));
    report.exports.stlTriangles = checkStl(path.join(exportDir, stl));
    if (report.exports.stlTriangles !== state.triangleCount) throw Error('The STL has ' + report.exports.stlTriangles + ' triangles, the preview ' + state.triangleCount);
    log('Exported "' + threeMf + '" (' + report.exports.threeMfBytes + ' bytes) and "' + stl + '" (' + report.exports.stlTriangles + ' triangles) through the page');
    await inspector.run(`await page("document.querySelectorAll('.toast').forEach(t => t.remove()); true"); return true;`);

    const shot = async (file, prep = '') => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return inspector.run(`
        ${prep}
        await new Promise(r => setTimeout(r, 700));
        const image = await win.webContents.capturePage();
        fs.writeFileSync(arg, image.toPNG());
        return image.getSize();`, file);
    };
    if (opts.out) { const s = await shot(opts.out); log('Screenshot ' + opts.out + ' (' + s.width + ' x ' + s.height + ')'); }
    if (opts.shots) await screenshots(inspector, shot, opts.shots);
    report.ok = true;
  } finally {
    if (inspector && !opts.keep) {
      try { await inspector.run(`win.setAlwaysOnTop(false); setTimeout(() => electron.app.quit(), 50); return true;`); } catch { /* already closing */ }
    }
    if (inspector) inspector.close();
    if (!opts.keep) {
      const until = Date.now() + 20000;
      while (exited === null && Date.now() < until) await sleep(200);
      if (exited === null) { log('The app did not close by itself; ending it'); killTree(child.pid); }
      await sleep(500);
      try { fs.rmSync(health, { force: true }); } catch { /* best effort */ }
      if (opts.exe) {
        if (savedSettings) fs.writeFileSync(settingsFile, savedSettings);
        else fs.rmSync(settingsFile, { force: true });
      }
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
  }
  console.log(JSON.stringify(report, null, 2));
  log('PASS');
}

// Review screenshots: light and dark, an error state, the narrow-window drawer, both dialogs and the
// update notice (a made-up "downloading" state sent to the page; nothing is downloaded).
async function screenshots(inspector, shot, dir) {
  const files = [];
  const take = async (name, prep) => { const file = path.join(dir, name + '.png'); await shot(file, prep); files.push(file); };
  const original = await inspector.run(`return (await page('window.RMBApp.state()')).themeChoice;`);
  await take('01-light', `await page("window.RMBApp.setTheme('light')");`);
  await take('02-dark', `await page("window.RMBApp.setTheme('dark')");`);
  await take('03-dark-tips', `await page("document.querySelector('[data-action=tips]').click(); true");`);
  await take('04-dark-settings', `await page("document.querySelector('dialog[open] .modal-foot .btn.primary, dialog[open] button.primary')?.click(); true");
    await new Promise(r => setTimeout(r, 300));
    await page("document.getElementById('settingsButton').click(); true");`);
  await take('05-light-settings', `await page("window.RMBApp.setTheme('light')");`);
  await take('06-light-update-notice', `await page("document.querySelector('dialog[open] .modal-foot button.primary')?.click(); true");
    await new Promise(r => setTimeout(r, 300));
    win.webContents.send('rmb:update-status', { phase: 'downloading', current: '1.0.0', version: '1.1.0', available: true, notes: ['**Faster** previews while you drag a slider', 'Fixes the hinge check for small gaps'], size: 2621440, bytes: 1258291, percent: 48, automatic: true, canInstall: true, scheduled: true, releases: 'https://github.com/TechSavageWorks/Ruckus-Mount-Builder/releases' });`);
  await take('07-dark-update-ready', `await page("window.RMBApp.setTheme('dark')");
    win.webContents.send('rmb:update-status', { phase: 'ready', ready: true, current: '1.0.0', version: '1.1.0', available: true, notes: ['**Faster** previews while you drag a slider', 'Fixes the hinge check for small gaps'], size: 2621440, bytes: 2621440, percent: 100, automatic: true, canInstall: true, scheduled: true });`);
  await take('08-dark-install-review', `await page("document.querySelector('#updateNotice button[data-update-action=review]').click(); true");`);
  await take('09-light-errors', `await page("document.querySelector('dialog[open] .modal-foot button:not(.primary)')?.click(); true");
    win.webContents.send('rmb:update-status', { phase: 'idle', current: '1.0.0', automatic: true });
    await page("window.RMBApp.setTheme('light')");
    await page("(() => { const i = document.querySelector('.field input[type=text]'); i.value = '9999'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await new Promise(r => setTimeout(r, 1200));`);
  await take('10-light-narrow-drawer', `await page("(() => { const i = document.querySelector('.field input[type=text]'); i.closest('.field').querySelector('.reset-btn').click(); return true; })()");
    await new Promise(r => setTimeout(r, 800));
    win.setBounds({ width: 820, height: 760 });
    await new Promise(r => setTimeout(r, 500));
    await page("document.getElementById('drawerToggle').click(); true");`);
  await take('11-dark-narrow', `await page("document.getElementById('drawerToggle').click(); true");
    await page("window.RMBApp.setTheme('dark')");`);
  await take('12-light-presets-menu', `win.setBounds({ width: 1360, height: 880 });
    await page("window.RMBApp.setTheme('light')");
    await new Promise(r => setTimeout(r, 600));
    await page("document.getElementById('presetsButton').click(); true");`);
  await take('13-light-save-preset', `await page("[...document.querySelectorAll('#presetsMenu .menu-item')].pop().click(); true");`);
  await take('14-light-how-to-use', `await page("document.querySelector('dialog[open] .modal-foot button:not(.primary)')?.click(); true");
    await new Promise(r => setTimeout(r, 300));
    await page("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true })); true");`);
  await inspector.run(`await page("document.querySelector('dialog[open] .modal-foot button.primary')?.click(); true"); return true;`);
  await inspector.run(`await page(${JSON.stringify(`window.RMBApp.setTheme(${JSON.stringify(original)})`)}); win.setBounds({ width: 1360, height: 880 }); return true;`);
  log('Review screenshots:\n  ' + files.join('\n  '));
}

main().catch(error => { console.error('[smoke] FAIL: ' + (error.stack || error.message)); process.exit(1); });
