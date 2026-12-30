'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { signedScript, sameProgram, reuseHelper, SIGNER } = require('../scripts/reuse-signed.cjs');

const BLOCK = '\r\n# SIG # Begin signature block\r\n# MIIabc+/=\r\n# ZZZ\r\n# SIG # End signature block\r\n';

// The smallest 64-bit program image with the fields that signing changes; signed adds a certificate.
function program(body, signed) {
  const b = Buffer.alloc(512, body);
  b.write('MZ'); b.writeUInt32LE(64, 60); b.write('PE\0\0', 64, 'latin1'); b.writeUInt16LE(0x20b, 88);
  b.writeUInt32LE(signed ? 777 : 0, 88 + 64);
  b.writeUInt32LE(signed ? 512 : 0, 88 + 144); b.writeUInt32LE(signed ? 16 : 0, 88 + 148);
  return signed ? Buffer.concat([b, Buffer.alloc(16, 9)]) : b;
}

test('a signed script is found only when its bytes are unchanged', () => {
  const source = Buffer.from('Write-Host 1\r\n');
  const container = Buffer.concat([Buffer.from('junk'), source, Buffer.from('not signed'), source, Buffer.from(BLOCK), Buffer.from('more')]);
  assert.equal(signedScript(container, source).toString(), source + BLOCK);
  assert.equal(signedScript(container, Buffer.from('Write-Host 2\r\n')), null);
  assert.equal(signedScript(source, source), null);
});

test('a signed program matches only the program it was made from', () => {
  assert.equal(sameProgram(program(1), program(1, true)), true);
  assert.equal(sameProgram(program(2), program(1, true)), false);
  assert.equal(sameProgram(program(1), program(1)), false);
  assert.equal(sameProgram(Buffer.from('text'), program(1, true)), false);
});

test('the build reuses the signed helper, and stops rather than sign the same one again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reuse-'));
  try {
    const kept = path.join(dir, 'kept'); fs.mkdirSync(kept);
    const file = path.join(dir, 'elevate.exe');
    const about = (sameBuilder) => fs.writeFileSync(path.join(kept, 'about.json'), JSON.stringify({ tag: 'v1', sameBuilder }));
    const valid = () => 'Valid|' + SIGNER;
    fs.writeFileSync(file, program(1));
    assert.equal(reuseHelper(file, { dir: kept, read: valid }), false, 'no signed copy yet');
    fs.writeFileSync(path.join(kept, 'elevate.exe'), program(1, true)); about(true);
    assert.throws(() => reuseHelper(file, { dir: kept, read: () => 'Valid|CN=Someone Else' }), /Stopped before signing/);
    assert.throws(() => reuseHelper(file, { dir: kept, read: () => 'NoTimestamp|' + SIGNER }), /Stopped before signing/);
    assert.equal(reuseHelper(file, { dir: kept, read: valid }), true);
    assert.deepEqual(fs.readFileSync(file), program(1, true));
    fs.writeFileSync(file, program(2));
    assert.throws(() => reuseHelper(file, { dir: kept, read: valid }), /Stopped before signing/);
    about(false);
    assert.equal(reuseHelper(file, { dir: kept, read: valid }), false, 'a new electron-builder brings a new helper');
    assert.equal(reuseHelper(path.join(dir, 'App.exe'), { dir: kept, read: valid }), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
