'use strict';
// Writes dist/update-manifest.json for the release named by RELEASE_TAG (v<package version>), from the
// signed portable EXE in dist/ and the summary bullets of docs/releases/RELEASE_NOTES.md.
// The in-app updater reads this file from the latest release and checks the EXE against its SHA-256
// and size before it can be installed. Run by .github/workflows/release.yml after signing.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const pkg = require('../package.json');
const { REPO, APP_ID, PRODUCT } = require('../app/update-core.cjs');

// The summary bullets of the release notes, for the in-app "What's new". A bullet may wrap onto
// indented lines below it; those lines belong to the bullet (1.0.1 and 1.0.2 showed only each bullet's
// first line because of this). At most three bullets of at most 180 characters each.
function summaryNotes(text) {
  const bullets = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (line.startsWith('- ')) bullets.push(line.slice(2).trim());
    else if (bullets.length && /^\s+\S/.test(line)) bullets[bullets.length - 1] += ' ' + line.trim();
    else if (bullets.length && line.trim() && !/^\s/.test(line)) bullets.push(null); // a new block ends the bullet
  }
  const all = bullets.filter(Boolean);
  const notes = all.slice(0, 3).map((n) => (n.length > 180 ? n.slice(0, 177).replace(/\s+\S*$/, '') + '...' : n));
  return { notes, more: all.length > notes.length || notes.some((n) => n.endsWith('...')) };
}

function main() {
  const tag = process.env.RELEASE_TAG || '';
  if (tag !== `v${pkg.version}` || !/^\d+\.\d+\.\d+$/.test(pkg.version)) throw Error('RELEASE_TAG must exactly match the package version');
  if (REPO !== 'TechSavageWorks/Ruckus-Mount-Builder') throw Error('Unexpected update repository: ' + REPO);
  if (APP_ID !== pkg.build.appId) throw Error('update-core APP_ID differs from package.json build.appId');

  const name = `Ruckus_Mount_Builder_${pkg.version}_Windows_x64.exe`;
  const exe = path.resolve(__dirname, '../dist', name);
  if (!fs.existsSync(exe)) throw Error('Windows portable EXE missing: ' + exe);
  const bytes = fs.readFileSync(exe);
  if (bytes.length < 1_000_000) throw Error('Unexpectedly small executable');

  const notesText = fs.readFileSync(path.resolve(__dirname, '../docs/releases/RELEASE_NOTES.md'), 'utf8');
  if (notesText.split(/\r?\n/, 1)[0] !== `# ${PRODUCT} ${pkg.version}`) throw Error('Release notes must start with "# ' + PRODUCT + ' ' + pkg.version + '"');
  const { notes, more } = summaryNotes(notesText);
  if (!notes.length) throw Error('Release notes need at least one summary bullet');

  const manifest = {
    appId: APP_ID,
    product: PRODUCT,
    version: pkg.version,
    asset: {
      name,
      kind: 'windows-portable-exe',
      url: `https://github.com/${REPO}/releases/download/${tag}/${name}`,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
    },
    notes,
    hasMoreNotes: more,
    readMore: `https://github.com/${REPO}/releases/tag/${tag}`,
  };
  fs.writeFileSync(path.join(path.dirname(exe), 'update-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`update-manifest.json: ${name} ${manifest.asset.sha256} (${bytes.length} bytes)`);
}

if (require.main === module) main();
module.exports = { summaryNotes };
