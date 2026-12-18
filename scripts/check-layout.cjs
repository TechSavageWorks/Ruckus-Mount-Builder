'use strict';
// Keeps the repository root tidy: only the folders and files below may be tracked at the top level.
// Uses `git ls-files` when Git is available; otherwise (a source ZIP, no .git) it reads the folder
// and skips what .gitignore and the usual build folders exclude.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ALLOWED = new Set([
  '.github', '.gitignore', '.gitattributes', 'AGENTS.md', 'CLAUDE.md', 'DEVELOPMENT_HANDOFF.md', 'README.md',
  'app', 'assets', 'docs', 'package-lock.json', 'package.json', 'scripts', 'tests',
]);
const ALWAYS_IGNORED = new Set(['.git', 'node_modules', 'dist', 'out', '.claude']);

function fromGit(root) {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return [...new Set(out.split('\0').filter(Boolean).map(f => f.split('/')[0]))];
  } catch { return null; }
}

function ignorePatterns(root) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#') && !l.startsWith('!'))
    .map(l => l.replace(/^\//, '').replace(/\/$/, ''))
    .filter(l => !l.includes('/'))
    .map(l => new RegExp('^' + l.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i'));
}

function fromFolder(root) {
  const patterns = ignorePatterns(root);
  return fs.readdirSync(root).filter(name => !ALWAYS_IGNORED.has(name) && !patterns.some(re => re.test(name)));
}

function check(root = path.resolve(__dirname, '..'), { useGit = fs.existsSync(path.join(root, '.git')) } = {}) {
  const entries = (useGit && fromGit(root)) || fromFolder(root);
  const unexpected = entries.filter(name => !ALLOWED.has(name)).sort();
  return { entries: entries.sort(), unexpected };
}

if (require.main === module) {
  const { unexpected } = check();
  if (unexpected.length) {
    console.error('These top-level items do not belong in the repository root:\n  ' + unexpected.join('\n  ') +
      '\nMove them into app/, assets/, docs/, scripts/ or tests/, or remove them.');
    process.exit(1);
  }
  console.log('Repository layout OK');
}

module.exports = { check, ALLOWED };
