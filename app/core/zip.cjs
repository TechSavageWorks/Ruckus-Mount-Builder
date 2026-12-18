'use strict';
// Small ZIP writer and reader on Node's zlib (no dependency). Enough for 3MF packages: stored or
// deflated entries, UTF-8 names, no ZIP64 (every entry and the whole archive stay under 4 GB).

const zlib = require('node:zlib');

const crc32 = zlib.crc32 || ((data) => {
  let c = 0xffffffff;
  for (const b of data) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
});

const LIMIT = 0xffffffff;

function dosTime(date) {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

// entries: [[name, data]] or [{ name, data, store }]; data is a Buffer, Uint8Array or string (UTF-8).
// Entries are deflated unless store is set or deflating does not make them smaller.
// options.date sets every entry's modification time (default: now).
function createZip(entries, options = {}) {
  const stamp = dosTime(options.date || new Date());
  const local = [];
  const central = [];
  const names = new Set();
  let offset = 0;
  for (const entry of entries) {
    const { name, data, store } = Array.isArray(entry) ? { name: entry[0], data: entry[1] } : entry;
    if (typeof name !== 'string' || !name || name.startsWith('/') || name.includes('\\')) {
      throw new Error(`Invalid ZIP entry name: ${name}`);
    }
    if (names.has(name)) throw new Error(`Duplicate ZIP entry: ${name}`);
    names.add(name);
    const raw = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const deflated = store ? null : zlib.deflateRawSync(raw);
    const method = deflated && deflated.length < raw.length ? 8 : 0;
    const body = method === 8 ? deflated : raw;
    const nameBytes = Buffer.from(name, 'utf8');
    const flags = /[^\x20-\x7e]/.test(name) ? 0x0800 : 0;    // bit 11: the name is UTF-8
    const crc = crc32(raw);
    if (raw.length >= LIMIT || body.length >= LIMIT) throw new Error(`ZIP entry too large: ${name}`);

    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);                 // version needed: 2.0
    head.writeUInt16LE(flags, 6);
    head.writeUInt16LE(method, 8);
    head.writeUInt16LE(stamp.time, 10);
    head.writeUInt16LE(stamp.date, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    head.writeUInt16LE(0, 28);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);                  // made by: MS-DOS, 2.0
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(flags, 8);
    dir.writeUInt16LE(method, 10);
    dir.writeUInt16LE(stamp.time, 12);
    dir.writeUInt16LE(stamp.date, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(body.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(nameBytes.length, 28);
    dir.writeUInt32LE(offset, 42);             // extra, comment, disk, attributes stay 0

    local.push(head, nameBytes, body);
    central.push(dir, nameBytes);
    offset += head.length + nameBytes.length + body.length;
    if (offset >= LIMIT) throw new Error('ZIP archive too large');
  }
  if (names.size > 0xffff) throw new Error('Too many ZIP entries');
  const dirBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.size, 8);
  end.writeUInt16LE(names.size, 10);
  end.writeUInt32LE(dirBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dirBytes, end]);
}

// Reads a ZIP (stored or deflated entries, sizes from the central directory, so archives written
// with data descriptors, like Bambu Studio's, read too). Checks each entry's CRC.
// Returns a Map of entry name -> Buffer, in archive order.
function readZip(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer || input, input.byteOffset || 0, input.byteLength);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('Not a ZIP archive (no end of central directory)');
  const count = buf.readUInt16LE(end + 10);
  const dirOffset = buf.readUInt32LE(end + 16);
  if (count === 0xffff || dirOffset === LIMIT) throw new Error('ZIP64 archives are not supported');
  const out = new Map();
  let at = dirOffset;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('Corrupt ZIP central directory');
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const localAt = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    if (flags & 1) throw new Error(`Encrypted ZIP entry: ${name}`);
    if (packed === LIMIT || size === LIMIT || localAt === LIMIT) throw new Error('ZIP64 archives are not supported');
    if (buf.readUInt32LE(localAt) !== 0x04034b50) throw new Error(`Corrupt ZIP entry: ${name}`);
    const start = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
    const body = buf.subarray(start, start + packed);
    let data;
    if (method === 0) data = Buffer.from(body);
    else if (method === 8) data = zlib.inflateRawSync(body);
    else throw new Error(`Unsupported ZIP compression ${method}: ${name}`);
    if (data.length !== size || crc32(data) !== crc) throw new Error(`ZIP entry failed its CRC check: ${name}`);
    out.set(name, data);
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

module.exports = { createZip, readZip, crc32 };
