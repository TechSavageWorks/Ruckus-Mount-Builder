'use strict';
// Updater tests, adapted from Frame Builder's: identity, manifest and URL validation, checks that
// never claim "up to date" when offline, ETag caching, the scheduler with real timers, verified
// streaming downloads, staging and housekeeping, plus this app's update controller.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const core = require('../app/update-core.cjs');
const { compare, validateManifest, allowedUrl, verifyPayload, validatePE, releaseUrl, REPO, APP_ID, PRODUCT, API } = core;
const { UpdateCheck, fetchJson, retryDelay } = require('../app/update-check.cjs');
const { streamAsset, checkDownloadedFile } = require('../app/update-download.cjs');

const BASE = 'https://github.com/TechSavageWorks/Ruckus-Mount-Builder';
const asset = { name: 'Ruckus_Mount_Builder_1.1.0_Windows_x64.exe', kind: 'windows-portable-exe', size: 23456789, sha256: 'a'.repeat(64), url: BASE + '/releases/download/v1.1.0/Ruckus_Mount_Builder_1.1.0_Windows_x64.exe' };
const manifest = { appId: APP_ID, product: PRODUCT, version: '1.1.0', asset, notes: ['Fixes and updater'], hasMoreNotes: false, readMore: BASE + '/releases/tag/v1.1.0' };
const release = (assets = [{ name: 'update-manifest.json', browser_download_url: BASE + '/releases/download/v1.1.0/update-manifest.json' }, { name: asset.name, size: asset.size, browser_download_url: asset.url }]) => ({ tag_name: 'v1.1.0', assets });
const peHeader = () => { const h = Buffer.alloc(512); h.write('MZ'); h.writeUInt32LE(128, 60); h.write('PE\0\0', 128); h.writeUInt16LE(0x8664, 132); return h; };
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('identity is Ruckus Mount Builder on TechSavageWorks/Ruckus-Mount-Builder only', () => {
  assert.equal(REPO, 'TechSavageWorks/Ruckus-Mount-Builder');
  assert.equal(APP_ID, 'com.techsavageworks.ruckusmountbuilder');
  assert.equal(APP_ID, require('../package.json').build.appId);
  assert.equal(PRODUCT, 'Ruckus Mount Builder');
  assert.equal(PRODUCT, require('../package.json').build.productName);
  assert.equal(API, 'https://api.github.com/repos/TechSavageWorks/Ruckus-Mount-Builder/releases/latest');
  assert.equal(core.EXE_NAME, 'Ruckus Mount Builder.exe');
  assert.equal(core.assetName('2.3.4'), 'Ruckus_Mount_Builder_2.3.4_Windows_x64.exe');
});

test('versions are numeric, not lexical', () => {
  assert.equal(compare('1.10.0', '1.9.9'), 1);
  assert.equal(compare('2.0.0', '1.99.99'), 1);
  assert.equal(compare('1.0.0', '1.0.0'), 0);
  assert.throws(() => compare('banana', '1.0.0'));
});

test('strict manifest identity and version verification', () => {
  assert.equal(validateManifest(manifest, '1.0.0', 'v1.1.0').available, true);
  assert.equal(validateManifest(manifest, '1.1.0', 'v1.1.0').available, false);
  for (const patch of [{ appId: 'com.techsavage3d.canvasframe' }, { product: 'Frame Builder' }, { version: '1.1.1' }, { asset: { ...asset, kind: 'zip' } },
    { asset: { ...asset, sha256: 'oops' } }, { asset: { ...asset, size: 0 } }, { asset: { ...asset, url: 'https://evil.example/a.exe' } }]) {
    assert.throws(() => validateManifest({ ...manifest, ...patch }, '1.0.0', 'v1.1.0'));
  }
});

test('download allowlist accepts only this repository over https', () => {
  assert.equal(allowedUrl(asset.url, 'asset'), asset.url);
  for (const u of [
    asset.url.replace('https:', 'http:'), 'https://evil.com/x.exe',
    asset.url.replace('TechSavageWorks/Ruckus-Mount-Builder', 'TechSavage1989/Ruckus-Mount-Builder'),
    asset.url.replace('TechSavageWorks/Ruckus-Mount-Builder', 'TechSavageWorks/Frame-Builder'),
    asset.url.replace('TechSavageWorks', 'TechSavageWorks.evil'),
    'https://github.com/evil/TechSavageWorks/Ruckus-Mount-Builder/releases/download/v1.1.0/x.exe',
    asset.url.replace('github.com', 'github.com:444'), asset.url.replace('https://', 'https://bob:pass@'), asset.url + '?x=1',
  ]) assert.throws(() => allowedUrl(u, 'asset'), /Unsafe asset URL|Untrusted release asset URL|Invalid download URL/, u);
  assert.throws(() => allowedUrl('https://api.github.com/repos/evil/x/releases/latest', 'api'), /Untrusted API endpoint/);
});

test('negative hash checks and PE identity', () => {
  assert.throws(() => verifyPayload(Buffer.from('wrong'), asset));
  const h = peHeader();
  assert.equal(validatePE(h), true);
  h.writeUInt16LE(0x14c, 132); assert.equal(validatePE(h), true);
  h.writeUInt16LE(0xAA64, 132); assert.throws(() => validatePE(h));
  const dll = peHeader(); dll.writeUInt16LE(0x2000, 128 + 22); assert.throws(() => validatePE(dll), /DLL/);
});

test('release links and read-more links are limited to this repository', () => {
  const tag = 'v1.1.0';
  assert.equal(releaseUrl(BASE + '/releases/tag/v1.1.0', tag), BASE + '/releases/tag/v1.1.0');
  assert.equal(releaseUrl('https://github.com/evil/Ruckus-Mount-Builder/releases/tag/v1.1.0', tag), null);
  assert.equal(releaseUrl(BASE + '/releases/tag/v1.0.0', tag), null);
  assert.equal(validateManifest(manifest, '1.0.0', tag).readMore, null);
  assert.equal(validateManifest({ ...manifest, hasMoreNotes: true }, '1.0.0', tag).readMore, manifest.readMore);
  assert.equal(validateManifest({ ...manifest, hasMoreNotes: true, readMore: manifest.readMore + '?redirect=evil' }, '1.0.0', tag).readMore, null);
});

test('manifest rejects stale asset filenames, prerelease versions and other releases', () => {
  assert.throws(() => validateManifest({ ...manifest, version: '1.1.0-beta' }, '1.0.0', 'v1.1.0'));
  assert.throws(() => validateManifest({ ...manifest, asset: { ...asset, name: 'Ruckus_Mount_Builder_1.0.0_Windows_x64.exe' } }, '1.0.0', 'v1.1.0'));
  assert.throws(() => validateManifest({ ...manifest, asset: { ...asset, url: asset.url.replace('/v1.1.0/', '/v1.0.0/') } }, '1.0.0', 'v1.1.0'), /Asset release or name mismatch/);
  const notes = Array.from({ length: 20 }, (_, i) => 'note ' + i + ' ' + 'x'.repeat(200));
  const info = validateManifest({ ...manifest, notes }, '1.0.0', 'v1.1.0');
  assert.equal(info.notes.length, 12);
  assert(info.notes.every(n => n.length <= 180));
});

test('offline and 429 never produce up-to-date and back off', async () => {
  let now = 120000; const states = [];
  const c = new UpdateCheck({ installed: '1.0.0', clock: () => now, onState: s => states.push(s), fetcher: async () => { throw Object.assign(Error('offline'), { status: 429, retryAfter: '120' }); } });
  const a = await c.check();
  assert.equal(a.state, 'error');
  assert.equal(c.nextAllowed, 240000);
  now += 60000;
  assert.equal((await c.check()).state, 'cooldown');
  assert.equal(states.filter(x => x.state === 'checking').length, 1);
  assert(!states.some(x => x.state === 'current'));
});

test('ETag result cached, single-flight and version manifest checked', async () => {
  let time = 120000, calls = 0;
  const checker = new UpdateCheck({ installed: '1.0.0', clock: () => time, fetcher: async (url, etag) => {
    calls++;
    if (url.endsWith('/latest')) return etag ? { notModified: true, etag: 'W/123' } : { data: release(), etag: 'W/123' };
    return { data: manifest };
  } });
  const [a, b] = await Promise.all([checker.check(), checker.check()]);
  assert.equal(a.state, 'available'); assert.equal(b.state, 'available'); assert.equal(calls, 2);
  time += 300000;
  assert.equal((await checker.check()).state, 'available');
  assert.equal(calls, 3);
});

test('a release under another repository or with mismatched assets is rejected', async () => {
  const evil = 'https://github.com/evil/Ruckus-Mount-Builder';
  const wrongManifest = release([{ name: 'update-manifest.json', browser_download_url: evil + '/releases/download/v1.1.0/update-manifest.json' }, { name: asset.name, size: asset.size, browser_download_url: asset.url }]);
  const c1 = new UpdateCheck({ installed: '1.0.0', fetcher: async url => url.endsWith('/latest') ? { data: wrongManifest } : { data: manifest } });
  assert.match((await c1.check()).message, /Untrusted or missing manifest asset URL/);
  const wrongExe = release(); wrongExe.assets[1].browser_download_url = evil + '/releases/download/v1.1.0/' + asset.name;
  const c2 = new UpdateCheck({ installed: '1.0.0', fetcher: async url => url.endsWith('/latest') ? { data: wrongExe } : { data: manifest } });
  assert.match((await c2.check()).message, /Release executable metadata mismatch/);
  const wrongSize = release(); wrongSize.assets[1].size = asset.size + 1;
  const c3 = new UpdateCheck({ installed: '1.0.0', fetcher: async url => url.endsWith('/latest') ? { data: wrongSize } : { data: manifest } });
  assert.match((await c3.check()).message, /Release executable metadata mismatch/);
  const pre = { ...release(), prerelease: true };
  const c4 = new UpdateCheck({ installed: '1.0.0', fetcher: async () => ({ data: pre }) });
  assert.equal((await c4.check()).state, 'error');
});

function stubHTTPS(specifications) {
  let calls = 0;
  return {
    get(_url, _options, onResponse) {
      calls += 1;
      const spec = specifications[calls - 1];
      if (!spec) throw Error('Unexpected request #' + calls);
      const request = new EventEmitter();
      request.setTimeout = (_timeout, callback) => { if (spec.timeout) process.nextTick(callback); };
      request.destroy = err => { if (err) process.nextTick(() => request.emit('error', err)); };
      process.nextTick(() => {
        if (spec.timeout) return;
        const body = new PassThrough();
        body.statusCode = spec.status || 200;
        body.headers = spec.headers || {};
        onResponse(body);
        body.end(spec.body || '');
      });
      return request;
    },
    get calls() { return calls; },
  };
}

test('timeout is rejected as a normal error', async () => {
  await assert.rejects(fetchJson(API, null, 0, stubHTTPS([{ timeout: true }])), /Update request timed out/);
});

test('untrusted update redirect is rejected before following it', async () => {
  const transport = stubHTTPS([{ status: 302, headers: { location: 'https://evil.example/manifest.json' } }]);
  await assert.rejects(fetchJson(API, null, 0, transport), /Untrusted update endpoint/);
  assert.equal(transport.calls, 1);
});

test('GitHub redirects to release-asset hosts are followed', async () => {
  const t = stubHTTPS([{ status: 302, headers: { location: 'https://release-assets.githubusercontent.com/github-production-release-asset/1/manifest' } }, { body: '{"ok":true}' }]);
  assert.deepEqual((await fetchJson(BASE + '/releases/download/v1.1.0/update-manifest.json', null, 0, t)).data, { ok: true });
});

test('GitHub rate limit reset and Retry-After HTTP-date extend backoff', () => {
  const now = Date.UTC(2026, 11, 18, 2);
  const error = Object.assign(Error('limited'), { status: 403, rateLimitReset: String(Math.ceil((now + 180000) / 1000)) });
  assert(retryDelay(error, now, 1) >= 180000);
  error.rateLimitReset = undefined;
  error.retryAfter = new Date(now + 240000).toUTCString();
  assert(retryDelay(error, now, 1) >= 240000);
});

test('streaming download rejects truncated, oversized, corrupted and non-PE payloads and reports bytes', async () => {
  const folder = tmp('rmb-download-test-');
  const small = peHeader();
  const record = { ...asset, size: small.length, sha256: crypto.createHash('sha256').update(small).digest('hex') };
  try {
    const valid = path.join(folder, 'valid.exe');
    const progress = [];
    await streamAsset(asset.url, valid, record, (percent, bytes, size) => progress.push([percent, bytes, size]), stubHTTPS([{ body: small }]));
    assert.equal(await checkDownloadedFile(valid, record), valid);
    assert.deepEqual(progress.at(-1), [100, 512, 512]);
    for (const [name, payload, expected] of [
      ['truncated.exe', small.subarray(0, 480), /Invalid update size/],
      ['oversized.exe', Buffer.concat([small, small]), /Download exceeded declared size/],
      ['corrupt.exe', Buffer.alloc(512), /Invalid update SHA-256/],
    ]) {
      await assert.rejects(streamAsset(asset.url, path.join(folder, name), record, undefined, stubHTTPS([{ body: payload }])), expected);
    }
    const notPe = Buffer.alloc(512, 1);
    const notPeRecord = { ...record, sha256: crypto.createHash('sha256').update(notPe).digest('hex') };
    await assert.rejects(streamAsset(asset.url, path.join(folder, 'notpe.exe'), notPeRecord, undefined, stubHTTPS([{ body: notPe }])), /Not a Windows executable/);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('a failed check preserves the validated ETag result for the next 304', async () => {
  let now = 100000, count = 0;
  const fetcher = async (url, etag) => {
    if (!url.endsWith('/latest')) return { data: manifest };
    count++;
    if (count === 1) return { data: release(), etag: '"known"' };
    if (count === 2) throw Error('offline');
    assert.equal(etag, '"known"'); return { notModified: true, etag: '"known"' };
  };
  const c = new UpdateCheck({ installed: '1.0.0', clock: () => now, fetcher });
  assert.equal((await c.check()).state, 'available'); now += 300000;
  assert.equal((await c.check()).state, 'error'); now += 300000;
  assert.equal((await c.check()).state, 'available');
});

test('validated disk cache survives restart and binds to installed version', async () => {
  const folder = tmp('rmb-cache-');
  const cacheFile = path.join(folder, 'cache.json'); let now = 100000;
  try {
    const first = new UpdateCheck({ installed: '1.0.0', clock: () => now, cacheFile, fetcher: async url => url.endsWith('/latest') ? { data: release(), etag: 'cached' } : { data: manifest } });
    await first.check(); now += 300000;
    const second = new UpdateCheck({ installed: '1.1.0', clock: () => now, cacheFile, fetcher: async (_url, etag) => { assert.equal(etag, 'cached'); return { notModified: true }; } });
    assert.equal(second.last, null);
    assert.equal((await second.check()).state, 'current');
    assert.equal(second.cached.info.installedVersion, '1.1.0');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('failed manifest fetch never commits the release ETag', async () => {
  const c = new UpdateCheck({ installed: '1.0.0', fetcher: async url => url.endsWith('/latest') ? { data: release([{ name: 'update-manifest.json', browser_download_url: BASE + '/releases/download/v1.1.0/update-manifest.json' }]), etag: 'unusable' } : Promise.reject(Error('network failed')) });
  assert.equal((await c.check()).state, 'error');
  assert.equal(c.etag, null);
});

test('main-process scheduler: startup check, interval, focus age, online, preference and unbind on close', async () => {
  const { bindUpdateSchedule, INTERVAL_MS, FOCUS_MS } = require('../app/update-scheduler.cjs');
  assert.equal(INTERVAL_MS, 300000); assert.equal(FOCUS_MS, 120000);
  const win = new EventEmitter(); win.isDestroyed = () => false;
  let count = 0, online = true, enabled = true;
  const checker = { lastAt: Date.now(), check() { count++; this.lastAt = Date.now(); } };
  bindUpdateSchedule({ window: win, checker, online: () => online, enabled: () => enabled, interval: 30, focusAge: 10 });
  assert.equal(count, 1);
  await new Promise(r => setTimeout(r, 80));
  assert(count >= 3);
  online = false; let n = count;
  await new Promise(r => setTimeout(r, 60));
  assert.equal(count, n);
  online = true; enabled = false; n = count;
  await new Promise(r => setTimeout(r, 60));
  win.emit('focus');
  assert.equal(count, n, 'automatic checks off: no checks at all');
  enabled = true;
  win.emit('focus'); assert.equal(count, n + 1);
  win.emit('closed'); const done = count;
  await new Promise(r => setTimeout(r, 60));
  assert.equal(count, done);
});

test('only committed transactions are cleaned after helper exit; user files stay', async () => {
  const { finishInstallJobs, hashFile } = require('../app/update-housekeeping.cjs');
  const folder = tmp('rmb-cleanup-');
  const storage = path.join(folder, 'profile', 'updates'), id = 'b'.repeat(24);
  const target = path.join(folder, 'My renamed mount builder.exe'), stage = path.join(storage, core.STAGE_PREFIX + id);
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(target, 'new'); fs.writeFileSync(path.join(stage, 'previous.exe'), 'old');
  const sha256 = await hashFile(target), oldSha256 = await hashFile(path.join(stage, 'previous.exe'));
  const payload = path.join(storage, 'update-' + sha256 + '.exe'); fs.writeFileSync(payload, 'new');
  const job = { appId: APP_ID, id, target, storage, stage, payload, version: '1.1.0', sha256, oldSha256 };
  const jf = path.join(storage, 'install-' + id + '.json'), rf = path.join(storage, 'result-' + id + '.json');
  fs.writeFileSync(jf, JSON.stringify(job));
  fs.writeFileSync(path.join(storage, 'my-export.3mf'), 'keep');
  const helperLog = path.join(storage, 'helper-' + id + '.log'); fs.writeFileSync(helperLog, 'installer output');
  fs.writeFileSync(rf, JSON.stringify({ id, state: 'success', helperPid: process.pid }));
  try {
    assert.equal(await finishInstallJobs(storage), null, 'helper still running');
    assert(fs.existsSync(stage)); assert(fs.existsSync(helperLog));
    fs.writeFileSync(rf, JSON.stringify({ id, state: 'success', helperPid: -1 }));
    assert.equal((await finishInstallJobs(storage)).state, 'installed');
    assert(!fs.existsSync(stage)); assert(!fs.existsSync(payload)); assert(!fs.existsSync(jf)); assert(!fs.existsSync(helperLog));
    assert.equal(fs.readFileSync(path.join(storage, 'rollback.exe'), 'utf8'), 'old');
    assert.equal(fs.readFileSync(path.join(storage, 'my-export.3mf'), 'utf8'), 'keep');
    assert.equal(fs.readFileSync(target, 'utf8'), 'new');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('transactions of another app are ignored', async () => {
  const { finishInstallJobs } = require('../app/update-housekeeping.cjs');
  const folder = tmp('rmb-foreign-'), id = 'f'.repeat(24);
  const jf = path.join(folder, 'install-' + id + '.json');
  fs.writeFileSync(jf, JSON.stringify({ appId: 'com.techsavage3d.canvasframe', id, storage: folder }));
  fs.writeFileSync(path.join(folder, 'result-' + id + '.json'), JSON.stringify({ id, state: 'success', helperPid: -1 }));
  try { assert.equal(await finishInstallJobs(folder), null); assert(fs.existsSync(jf)); }
  finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('staging uses per-user storage without creating a Desktop folder', () => {
  const { stagePath, isOwnedStage } = require('../app/update-staging.cjs');
  const folder = tmp('rmb-stage-');
  const desktop = path.join(folder, 'Desktop'), storage = path.join(folder, 'profile', 'updates'), id = 'c'.repeat(24);
  fs.mkdirSync(desktop); fs.mkdirSync(storage, { recursive: true });
  const target = path.join(desktop, 'Ruckus Mount Builder.exe'); fs.writeFileSync(target, 'existing');
  try {
    const stage = stagePath(target, storage, id, desktop);
    assert.equal(stage, path.join(storage, '.ruckus-mount-builder-update-' + id));
    assert.deepEqual(fs.readdirSync(desktop), ['Ruckus Mount Builder.exe']);
    assert(isOwnedStage({ target, storage, id, stage }));
    assert(!isOwnedStage({ target, storage, id, stage: desktop }));
    assert(!isOwnedStage({ target, storage, id, stage: path.join(desktop, core.STAGE_PREFIX + id) }), 'no legacy sibling-folder staging');
    assert.throws(() => stagePath(target, storage, '../other'));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('successful retry clears superseded failure records only after staging is gone', async () => {
  const { finishInstallJobs, hashFile } = require('../app/update-housekeeping.cjs');
  const folder = tmp('rmb-retry-');
  const storage = path.join(folder, 'updates'), id = 'e'.repeat(24), target = path.join(folder, 'Ruckus Mount Builder.exe');
  const stage = path.join(storage, core.STAGE_PREFIX + id);
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(target, 'new'); fs.writeFileSync(path.join(stage, 'previous.exe'), 'old');
  const sha256 = await hashFile(target), oldSha256 = await hashFile(path.join(stage, 'previous.exe'));
  const jobFile = path.join(storage, 'install-' + id + '.json'), resultFile = path.join(storage, 'result-' + id + '.json');
  fs.writeFileSync(jobFile, JSON.stringify({ appId: APP_ID, id, target, storage, stage, sha256, oldSha256, version: '1.1.0' }));
  fs.writeFileSync(resultFile, JSON.stringify({ id, state: 'rolled-back', helperPid: -1 }));
  try {
    assert.equal(await finishInstallJobs(storage), null); assert(fs.existsSync(jobFile)); assert(fs.existsSync(stage));
    fs.rmSync(stage, { recursive: true });
    fs.writeFileSync(target, 'unrecognized replacement');
    assert.equal(await finishInstallJobs(storage), null); assert(fs.existsSync(jobFile));
    fs.writeFileSync(target, 'new');
    assert.equal(await finishInstallJobs(storage), null);
    assert(!fs.existsSync(jobFile)); assert(!fs.existsSync(resultFile));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('the install helper and Windows identity check carry this app identity and the signer rule', () => {
  const ps1 = fs.readFileSync(path.join(__dirname, '../app/update-install.ps1'), 'utf8');
  assert.match(ps1, /\$job\.appId -cne 'com\.techsavageworks\.ruckusmountbuilder'/);
  assert.match(ps1, /ProductName -cne 'Ruckus Mount Builder'/);
  assert.match(ps1, /'\.ruckus-mount-builder-update-'/);
  assert.match(ps1, /RMB_HEALTH_FILE/);
  assert.match(ps1, /Get-AuthenticodeSignature -LiteralPath \$job\.target/);
  assert.match(ps1, /SignerCertificate\.Subject -cne/);
  assert(!/Frame|canvasframe|FRAME_/i.test(ps1));
  const { COMMAND } = require('../app/update-windows.cjs');
  assert.match(COMMAND, /\$running\.Status -eq 'Valid'/);
  assert.match(COMMAND, /SignerCertificate\.Subject -cne \$running\.SignerCertificate\.Subject/);
  for (const file of fs.readdirSync(path.join(__dirname, '../app')).filter(f => /^update-.*\.cjs$/.test(f))) {
    assert(!/TechSavage1989|Frame-Builder|canvasframe|Canvas Frame/.test(fs.readFileSync(path.join(__dirname, '../app', file), 'utf8')), file);
  }
});

test('Windows identity check passes the running EXE so a signed copy demands the same signer', async () => {
  const { verifyWindowsIdentity } = require('../app/update-windows.cjs');
  if (process.platform !== 'win32') { assert.equal(await verifyWindowsIdentity('x', '1.0.0', 'y'), undefined); return; }
  let seen = null;
  await verifyWindowsIdentity('C:\\u\\update.exe', '1.1.0', 'C:\\apps\\Ruckus Mount Builder.exe', (_exe, _args, options, cb) => { seen = options.env; cb(null, '', ''); });
  assert.equal(seen.RMB_VERIFY_FILE, 'C:\\u\\update.exe');
  assert.equal(seen.RMB_VERIFY_CURRENT, 'C:\\apps\\Ruckus Mount Builder.exe');
  assert.equal(seen.RMB_VERIFY_PRODUCT, 'Ruckus Mount Builder');
  await assert.rejects(verifyWindowsIdentity('a', '1.1.0', 'b', (_e, _a, _o, cb) => cb(Error('x'), '', 'The update is signed by a different publisher')), /different publisher/);
});

// ---------- update controller ----------
const { createUpdateController, friendlyCheckError } = require('../app/update-controller.cjs');
function controller(overrides = {}) {
  const sent = [];
  let checker;
  const prefs = { automatic: true, postponedVersion: '' };
  const settings = { get: () => ({ updates: { ...prefs } }), setPrivate: p => Object.assign(prefs, p.updates) };
  const c = createUpdateController({
    version: '1.0.0', storage: overrides.storage || (() => os.tmpdir()), settings, notify: s => sent.push(s),
    checkerFactory: options => (checker = new UpdateCheck({ ...options, fetcher: overrides.fetcher || (async url => url.endsWith('/latest') ? { data: release() } : { data: manifest }) })),
    download: overrides.download || (async (a, _dir, progress) => { progress(50, a.size / 2, a.size); progress(100, a.size, a.size); return 'C:\\updates\\update.exe'; }),
    verifyIdentity: overrides.verifyIdentity || (async () => {}),
    operationBusy: overrides.operationBusy || (async () => false),
    canInstall: overrides.canInstall || (() => false),
    launchHelper: overrides.launchHelper || (async () => { throw Error('not in tests'); }), hashFile: async () => 'x', stagePath: () => 'x',
    isRunning: overrides.isRunning || (() => false), portablePath: overrides.portablePath || (() => ''), quit: overrides.quit || (() => {}),
    helperScript: overrides.helperScript || 'x', scheduled: () => true,
  });
  return { c, sent, prefs, get checker() { return checker; } };
}

test('controller: offline check is "needs attention", never "up to date", and stays quiet unless manual', async () => {
  const { c } = controller({ fetcher: async () => { throw Object.assign(Error('getaddrinfo ENOTFOUND api.github.com'), { code: 'ENOTFOUND' }); } });
  await c.checker.check(false);
  let s = c.status();
  assert.equal(s.phase, 'error'); assert.equal(s.errorKind, 'check'); assert.equal(s.manual, false);
  assert.match(s.message, /not known whether a newer version exists/);
  assert.notEqual(s.phase, 'current');
  assert.match(friendlyCheckError('Update check unavailable: GitHub update HTTP 429'), /limiting/);
});

test('controller: available -> download with progress -> verified ready; nothing installs without a click', async () => {
  const { c, sent } = controller();
  await c.check(true);
  assert.equal(c.status().phase, 'available');
  assert.equal(c.status().version, '1.1.0');
  assert.deepEqual(c.status().notes, ['Fixes and updater']);
  const r = await c.download();
  assert.equal(r.ok, true);
  const phases = sent.map(s => s.phase);
  assert(phases.includes('downloading')); assert(phases.includes('verifying'));
  assert.equal(c.status().phase, 'ready'); assert.equal(c.status().ready, true);
  const downloading = sent.find(s => s.phase === 'downloading' && s.bytes > 0);
  assert.equal(downloading.size, asset.size);
});

test('controller: install is refused while an export runs and outside the packaged app; the update stays ready', async () => {
  let busy = true;
  const { c } = controller({ operationBusy: async () => busy });
  await c.check(true); await c.download();
  let r = await c.install();
  assert.equal(r.ok, false); assert.match(r.message, /export/i);
  assert.equal(c.status().ready, true); assert.equal(c.status().errorKind, 'install');
  busy = false;
  r = await c.install();
  assert.equal(r.ok, false); assert.match(r.message, /packaged Windows app/);
  assert.equal(c.status().ready, true);
});

test('controller: a failed download offers a retry and keeps the release', async () => {
  const { c } = controller({ download: async () => { throw Error('Invalid update SHA-256'); } });
  await c.check(true);
  const r = await c.download();
  assert.equal(r.ok, false);
  const s = c.status();
  assert.equal(s.phase, 'error'); assert.equal(s.errorKind, 'download'); assert.equal(s.available, true);
});

test('controller: "Not now" postpones only that version; a manual check shows it again', async () => {
  const { c, prefs } = controller();
  await c.checker.check(false);
  assert.equal(c.status().postponed, false);
  c.postpone('1.1.0');
  assert.equal(prefs.postponedVersion, '1.1.0');
  assert.equal(c.status().postponed, true);
  await c.check(true);
  assert.equal(prefs.postponedVersion, '');
  assert.equal(c.status().postponed, false);
  c.setAutomatic(false);
  assert.equal(c.status().automatic, false);
  assert.equal(c.status().nextCheckAt, 0);
});

test('install preparation reports each helper step from its progress file', async () => {
  const { waitForHelper } = require('../app/update-controller.cjs');
  const folder = tmp('rmb-progress-'), id = 'c'.repeat(24), child = { pid: 4242 };
  const ready = path.join(folder, 'ready-' + id + '.json'), progressFile = path.join(folder, 'progress-' + id + '.json');
  const steps = [];
  try {
    const waiting = waitForHelper(ready, id, child, path.join(folder, 'result-' + id + '.json'), path.join(folder, 'helper.log'),
      { isRunning: () => true, timeout: 5000, progressFile, onStep: text => steps.push(text) });
    fs.writeFileSync(progressFile, JSON.stringify({ id, step: "Checking the update's signature", helperPid: 4242 }));
    await new Promise(r => setTimeout(r, 450));
    fs.writeFileSync(progressFile, JSON.stringify({ id: 'd'.repeat(24), step: 'Another job' })); // ignored
    await new Promise(r => setTimeout(r, 450));
    fs.writeFileSync(progressFile, JSON.stringify({ id, step: 'Copying the update next to the app', helperPid: 4242 }));
    await new Promise(r => setTimeout(r, 450));
    fs.writeFileSync(ready, JSON.stringify({ id, helperPid: 4242 }));
    await waiting;
    assert.deepEqual(steps, ["Checking the update's signature", 'Copying the update next to the app']);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('release-note bullets that wrap onto indented lines reach the update manifest whole', () => {
  const { summaryNotes } = require('../scripts/generate-update-manifest.cjs');
  const text = '# Ruckus Mount Builder 1.2.3\n\n- **Gap** now goes down to 0.2 mm: the printer holds a\n  0.2 mm gap.\n- Second\n\nMore text.\n';
  assert.deepEqual(summaryNotes(text), { notes: ['**Gap** now goes down to 0.2 mm: the printer holds a 0.2 mm gap.', 'Second'], more: false });
  const long = summaryNotes('# X\n\n- ' + 'word '.repeat(60) + '\n');
  assert.ok(long.notes[0].endsWith('...') && long.notes[0].length <= 180 && long.more);
  assert.equal(summaryNotes('# X\n\n- a\n- b\n- c\n- d\n').more, true);
});

test('controller: install shows each preparation step, then closes for the installer', async () => {
  const folder = tmp('rmb-install-steps-');
  const target = path.join(folder, 'Ruckus Mount Builder.exe'); fs.writeFileSync(target, 'old');
  const script = path.join(folder, 'helper.ps1'); fs.writeFileSync(script, '# helper');
  const storage = path.join(folder, 'updates');
  let quit = 0;
  const { c, sent } = controller({
    canInstall: () => true, storage: () => storage, portablePath: () => target, helperScript: script, isRunning: () => true,
    quit: () => { quit++; },
    launchHelper: async (helper, jobFile) => {
      const id = path.basename(jobFile).slice(8, -5);
      setTimeout(() => fs.writeFileSync(path.join(storage, 'progress-' + id + '.json'), JSON.stringify({ id, step: 'Checking the downloaded update' })), 50);
      setTimeout(() => fs.writeFileSync(path.join(storage, 'ready-' + id + '.json'), JSON.stringify({ id, helperPid: 77 })), 600);
      return { pid: 77, helperLog: path.join(storage, 'helper.log') };
    },
  });
  try {
    await c.check(true); await c.download();
    const r = await c.install();
    assert.equal(r.ok, true); assert.equal(quit, 1);
    const steps = sent.map(s => s.installStep).filter(Boolean);
    assert.deepEqual([...new Set(steps.map(s => s.text))],
      ['Starting the Windows installer', 'Waiting for the Windows installer to start', 'Checking the downloaded update', 'Closing to install']);
    assert.equal(steps[0].helper, false); assert.equal(steps.at(-1).helper, true);
    assert.ok(steps.every(s => s.since > 0));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('the install helper parses in Windows PowerShell', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const { execFileSync } = require('node:child_process');
  const file = path.join(__dirname, '../app/update-install.ps1');
  const code = "$e=$null;[void][Management.Automation.Language.Parser]::ParseFile($env:RMB_PS1,[ref]$null,[ref]$e);if($e){$e|ForEach-Object{$_.ToString()};exit 1}";
  execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', code], { env: { ...process.env, RMB_PS1: file }, encoding: 'utf8' });
});

test('the install helper starts through cmd start, which returns at once and outlives nothing of the app', async () => {
  const { launchWindowsHelper } = require('../app/update-launch.cjs');
  const folder = tmp('rmb-launch-');
  const helper = path.join(folder, 'helper-' + 'e'.repeat(24) + '.ps1'), job = path.join(folder, 'install-' + 'e'.repeat(24) + '.json');
  const calls = [];
  const fakeSpawn = (file, args, options) => {
    const child = new EventEmitter(); child.pid = 4321; child.unref = () => { child.unrefed = true; };
    calls.push({ file, args, options, child });
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  try {
    const r = await launchWindowsHelper(helper, job, folder, { spawn: fakeSpawn, platform: 'win32', env: { SystemRoot: 'C:\\Windows' } });
    assert.equal(r.helperPid, null, 'the helper reports its own ID later');
    assert.equal(calls.length, 1);
    const [{ file, args, options, child }] = calls;
    assert.match(file, /System32[\\/]cmd\.exe$/);
    assert.deepEqual(args.slice(0, 3), ['/d', '/s', '/c']);
    assert.match(args[3], /^"start "" \/min "C:\\Windows[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe" /);
    assert.ok(args[3].includes(' -NoProfile ') && args[3].includes(' -WindowStyle Hidden '));
    assert.ok(args[3].endsWith(`-File "${helper}" -JobFile "${job}""`));
    assert.equal(options.detached, true); assert.equal(options.windowsHide, true); assert.equal(options.cwd, folder);
    assert.equal(options.windowsVerbatimArguments, true);
    assert.ok(child.unrefed, 'the app does not wait for the launcher');
    assert.ok(fs.existsSync(r.helperLog));
    // A launcher that cannot start is reported, not waited on; paths cmd would misread are refused.
    const failing = () => { const c = new EventEmitter(); setImmediate(() => c.emit('error', Object.assign(Error('spawn ENOENT'), { code: 'ENOENT' }))); return c; };
    await assert.rejects(launchWindowsHelper(path.join(folder, 'helper-' + 'f'.repeat(24) + '.ps1'), job, folder, { spawn: failing, platform: 'win32', env: {} }), /could not start the installer/);
    await assert.rejects(launchWindowsHelper(helper, job, path.join(folder, '100%'), { spawn: fakeSpawn, platform: 'win32', env: {} }), /Unsupported character/);
    await assert.rejects(launchWindowsHelper(helper, job, folder, { platform: 'linux' }), /Windows installer required/);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('the helper ID comes from its progress file; a helper that stops early is reported, another ready file is ignored', async () => {
  const { waitForHelper } = require('../app/update-controller.cjs');
  const folder = tmp('rmb-helper-pid-'), id = '9'.repeat(24);
  const ready = path.join(folder, 'ready-' + id + '.json'), progressFile = path.join(folder, 'progress-' + id + '.json');
  const result = path.join(folder, 'result-' + id + '.json');
  let alive = true;
  try {
    const waiting = waitForHelper(ready, id, { pid: 1 }, result, path.join(folder, 'launch.log'),
      { isRunning: pid => pid === 555 && alive, timeout: 5000, progressFile });
    fs.writeFileSync(progressFile, JSON.stringify({ id, step: 'Windows installer started', helperPid: 555 }));
    await new Promise(r => setTimeout(r, 450));
    fs.writeFileSync(ready, JSON.stringify({ id, helperPid: 999 })); // not the helper that reported progress
    await new Promise(r => setTimeout(r, 450));
    fs.writeFileSync(result, JSON.stringify({ id, state: 'failed', message: 'Downloaded update digest mismatch' }));
    alive = false;
    await assert.rejects(waiting, /Downloaded update digest mismatch/);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('a real helper started through cmd start runs, outlives its launcher and reports its own ID', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const { launchWindowsHelper } = require('../app/update-launch.cjs');
  const folder = tmp('rmb-launch-real-');
  const helper = path.join(folder, 'helper-' + '1'.repeat(24) + '.ps1'), job = path.join(folder, 'my job.json');
  // Like update-install.ps1: wait a little (so the launcher is gone), then report its own process ID.
  fs.writeFileSync(helper, "param([string]$JobFile)\nStart-Sleep -Seconds 3\n[IO.File]::WriteAllText((Join-Path (Split-Path -Parent $JobFile) 'pid.txt'), [string]$PID)\n");
  try {
    const r = await launchWindowsHelper(helper, job, folder);
    const pidFile = path.join(folder, 'pid.txt');
    for (let i = 0; i < 600 && !fs.existsSync(pidFile); i++) await new Promise(res => setTimeout(res, 200));
    const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return '(none)'; } };
    assert.ok(fs.existsSync(pidFile), 'the helper did not run; launcher log: ' + read(r.helperLog));
    const helperPid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(Number.isSafeInteger(helperPid) && helperPid > 0 && helperPid !== r.pid);
  } finally {
    for (let i = 0; i < 20; i++) { try { fs.rmSync(folder, { recursive: true, force: true }); break; } catch { await new Promise(res => setTimeout(res, 250)); } }
  }
});
