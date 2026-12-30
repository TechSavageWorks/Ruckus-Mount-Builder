'use strict';
// Every signature counts toward the signing account's monthly allowance, so a file that is already signed is never
// signed again. Two files in this app do not change from release to release: app/update-install.ps1 and, where
// electron-builder signs it, its helper elevate.exe. Their signed copies are read back out of the latest published
// portable EXE and used only when they are exactly the file at hand plus a signature that Windows calls Valid, with a
// timestamp, from the expected signer.
//
//   node scripts/reuse-signed.cjs            put the signed script in place and keep the signed helper for the build
//   node scripts/reuse-signed.cjs --check    the same against the published release, changing nothing (CI)
//
// It stops before anything is signed when a file that did not change since the release has no usable copy: then this
// check is broken, and signing again would hide that. RESIGN=1 signs everything again on purpose.
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = 'app/update-install.ps1';
const KEPT = 'node_modules/.signed-copies';
const SIGNER = process.env.SIGNER || 'CN=James Paull, O=James Paull, L=New Bedford, S=ma, C=US';

// The published copy of a script: its exact bytes, then one PowerShell signature block. Null when it is not there.
function signedScript(container, source) {
  if (!source.length) return null;
  const block = /^(\r\n)?# SIG # Begin signature block\r\n(?:# [A-Za-z0-9+/=]+\r\n)+# SIG # End signature block\r\n/;
  for (let at = container.indexOf(source); at >= 0; at = container.indexOf(source, at + 1)) {
    const end = at + source.length;
    const found = block.exec(container.toString('latin1', end, end + 65536));
    if (found) return Buffer.concat([source, Buffer.from(found[0], 'latin1')]);
  }
  return null;
}

// Signing a Windows program changes its checksum and its certificate table entry, and adds the certificate at the end.
// True when nothing else differs.
function sameProgram(unsigned, signed) {
  const fields = (b) => {
    if (b.length < 64 || b.toString('latin1', 0, 2) !== 'MZ') return null;
    const pe = b.readUInt32LE(60);
    if (pe + 24 + 152 > b.length || b.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null;
    const magic = b.readUInt16LE(pe + 24);
    if (magic !== 0x10b && magic !== 0x20b) return null;
    const table = pe + 24 + (magic === 0x20b ? 112 : 96) + 32;
    return table + 8 > b.length ? null : { checksum: pe + 24 + 64, table, start: b.readUInt32LE(table), size: b.readUInt32LE(table + 4) };
  };
  const a = fields(unsigned); const b = fields(signed);
  if (!a || !b || a.start || a.size || !b.start || b.start + b.size !== signed.length) return false;
  if (a.checksum !== b.checksum || a.table !== b.table) return false;
  // The certificate starts on an 8-byte boundary, after zeros.
  if (b.start < unsigned.length || b.start - unsigned.length > 7) return false;
  const x = Buffer.alloc(b.start); unsigned.copy(x);
  const y = Buffer.from(signed.subarray(0, b.start));
  for (const c of [x, y]) { c.fill(0, a.checksum, a.checksum + 4); c.fill(0, a.table, a.table + 8); }
  return x.equals(y);
}

// "Valid|<signer>" when the signature is good and timestamped. PSModulePath is dropped because Windows PowerShell
// started from PowerShell 7 inherits a path from which it cannot load Get-AuthenticodeSignature.
function readSignature(file) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
  return execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '$s = Get-AuthenticodeSignature -LiteralPath $env:REUSE_FILE; $t = if ($s.Status -eq "Valid" -and -not $s.TimeStamperCertificate) { "NoTimestamp" } else { $s.Status }; "$t|$($s.SignerCertificate.Subject)"'],
  { env: { ...env, REUSE_FILE: file }, encoding: 'utf8', windowsHide: true }).trim();
}
const usable = (file, read = readSignature) => read(file) === 'Valid|' + SIGNER;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
function changedSince(tag, file) {
  const r = spawnSync('git', ['diff', '--quiet', '--ignore-cr-at-eol', 'refs/tags/' + tag, '--', file]);
  if (r.status !== 0 && r.status !== 1) throw new Error('git could not compare ' + file + ' with ' + tag);
  return r.status === 1;
}
const builder = (lock) => JSON.parse(lock).packages['node_modules/app-builder-lib'].version;

// The files wanted from the portable EXE. 7-Zip opens it as an installer that holds app-64.7z, or directly.
function unpack(exe, dir) {
  const run = (...args) => spawnSync('7z', ['x', '-y', '-o' + dir, ...args], { stdio: 'ignore' });
  const wanted = [path.join('resources', 'app.asar'), path.join('resources', 'elevate.exe')];
  if (run(exe, '$PLUGINSDIR' + path.sep + 'app-64.7z').error) throw new Error('7-Zip is not installed');
  const inner = path.join(dir, '$PLUGINSDIR', 'app-64.7z');
  run(fs.existsSync(inner) ? inner : exe, ...wanted);
  const [asar, elevate] = wanted.map((f) => path.join(dir, f));
  if (!fs.existsSync(asar)) throw new Error('The published program could not be unpacked');
  return { asar, elevate: fs.existsSync(elevate) ? elevate : null };
}

function latest(repo) {
  const r = spawnSync('gh', ['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name'], { encoding: 'utf8' });
  if (r.status === 0) return r.stdout.trim();
  if (/HTTP 404/.test(r.stderr)) return null;
  throw new Error('The latest release could not be read: ' + (r.stderr || r.error));
}

function main(check) {
  const output = (sign) => { if (!check && process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `sign_script=${sign}\n`); };
  if (!check) fs.rmSync(KEPT, { recursive: true, force: true });
  if (process.env.RESIGN === '1') { console.log('Signing everything again, as asked.'); return output(true); }
  const repo = process.env.GITHUB_REPOSITORY;
  const tag = latest(repo);
  if (!tag) { console.log('Nothing is published yet, so there are no signed copies.'); return output(true); }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-'));
  try {
    execFileSync('gh', ['release', 'download', tag, '--repo', repo, '--pattern', '*_Windows_x64.exe', '--dir', work], { stdio: 'inherit' });
    const exe = fs.readdirSync(work).find((f) => f.endsWith('.exe'));
    const found = unpack(path.join(work, exe), path.join(work, 'x'));
    git('fetch', '-q', '--depth=1', 'origin', `+refs/tags/${tag}:refs/tags/${tag}`);

    const copy = signedScript(fs.readFileSync(found.asar), fs.readFileSync(SCRIPT));
    const file = path.join(work, 'copy.ps1');
    if (copy) fs.writeFileSync(file, copy);
    if (copy && usable(file)) {
      console.log(`${SCRIPT}: the signed copy from ${tag} is reused.`);
      if (!check) fs.writeFileSync(SCRIPT, copy);
      output(false);
    } else if (changedSince(tag, SCRIPT)) {
      console.log(`${SCRIPT} changed since ${tag}, so it needs a signature.`);
      output(true);
    } else {
      throw new Error(`Nothing was signed. ${SCRIPT} has not changed since ${tag}, but its signed copy there cannot be reused. Fix this check, or set RESIGN=1 to sign it again on purpose (docs/CODE_SIGNING.md).`);
    }

    // Not every app signs its helper. One that is signed must be usable.
    const helper = found.elevate ? readSignature(found.elevate) : 'NotSigned|';
    if (!helper.startsWith('NotSigned|') && helper !== 'Valid|' + SIGNER) {
      throw new Error(`Nothing was signed. The signed elevate.exe in ${tag} cannot be reused (${helper}). Fix this check, or set RESIGN=1 to sign it again on purpose (docs/CODE_SIGNING.md).`);
    }
    if (helper.startsWith('Valid|')) {
      console.log(`elevate.exe: the signed copy from ${tag} is kept for the build.`);
      const same = builder(git('show', `refs/tags/${tag}:package-lock.json`)) === builder(fs.readFileSync('package-lock.json', 'utf8'));
      const dir = check ? path.join(work, 'kept') : KEPT;
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(found.elevate, path.join(dir, 'elevate.exe'));
      fs.writeFileSync(path.join(dir, 'about.json'), JSON.stringify({ tag, sameBuilder: same }));
      const built = 'dist/win-unpacked/resources/elevate.exe';
      if (check && fs.existsSync(built)) console.log('elevate.exe of this build: ' + (reuseHelper(built, { dir, write: false }) ? 'reused' : 'needs a signature'));
    }
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

// Called while the app is built, for each program about to be signed. True when a signed copy was put in its place.
function reuseHelper(file, { dir = KEPT, write = true, read = readSignature } = {}) {
  const kept = path.join(dir, 'elevate.exe');
  if (path.basename(file).toLowerCase() !== 'elevate.exe' || !fs.existsSync(kept)) return false;
  const about = JSON.parse(fs.readFileSync(path.join(dir, 'about.json'), 'utf8'));
  const signed = fs.readFileSync(kept);
  if (sameProgram(fs.readFileSync(file), signed) && usable(kept, read)) {
    if (write) fs.writeFileSync(file, signed);
    return true;
  }
  if (about.sameBuilder) throw new Error(`Stopped before signing: elevate.exe comes from the same electron-builder as in ${about.tag}, but its signed copy cannot be reused. Fix this check, or set RESIGN=1 to sign it again on purpose (docs/CODE_SIGNING.md).`);
  return false;
}

module.exports = { signedScript, sameProgram, reuseHelper, SIGNER };
if (require.main === module) main(process.argv.includes('--check'));
