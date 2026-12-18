'use strict';
// Regenerates the app icons from assets/icon.svg with Electron's own renderer (no extra packages):
//   assets/icon.png      512 x 512, the window icon
//   assets/icon.ico      16, 24, 32, 48, 64, 128 and 256 px (PNG entries), the EXE icon
//   docs/images/logo.png 256 x 256, the README logo
// Run: npx electron scripts/build-icons.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const o = 6 + 16 * i;
    header[o] = size >= 256 ? 0 : size; header[o + 1] = size >= 256 ? 0 : size;
    header[o + 2] = 0; header[o + 3] = 0;
    header.writeUInt16LE(1, o + 4); header.writeUInt16LE(32, o + 6);
    header.writeUInt32LE(png.length, o + 8); header.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(x => x.png)]);
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'rmb-icons-')));
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(root, 'assets', 'icon.svg'), 'utf8');
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
  const page = path.join(app.getPath('userData'), 'render.html');
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><title>icons</title><body></body>');
  await win.loadFile(page);
  const render = size => win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = ${size}; c.height = ${size};
      const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, ${size}, ${size});
      resolve(c.toDataURL('image/png').split(',')[1]);
    };
    img.onerror = () => reject(new Error('SVG did not load'));
    img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
  })`, true).then(b64 => Buffer.from(b64, 'base64'));
  const images = [];
  for (const size of ICO_SIZES) images.push({ size, png: await render(size) });
  fs.writeFileSync(path.join(root, 'assets', 'icon.ico'), ico(images));
  fs.writeFileSync(path.join(root, 'assets', 'icon.png'), await render(512));
  fs.mkdirSync(path.join(root, 'docs', 'images'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'images', 'logo.png'), images.find(x => x.size === 256).png);
  console.log('Icons written: assets/icon.png, assets/icon.ico (' + ICO_SIZES.join(', ') + '), docs/images/logo.png');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
