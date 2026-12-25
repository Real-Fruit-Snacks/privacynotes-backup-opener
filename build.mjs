// Builds dist/privacynotes-backup-opener.html, its README and the zip of both.
//
//   node build.mjs [--date 2026-12-13] [--app v1.3.1]
//
// The page is one file with no outside parts. Its two scripts and its style
// sheet are named in the page's own Content-Security-Policy by their SHA-256,
// so nothing else can run in it, and the policy allows no network request. It
// does not cover a browser looking up the hosts of links ahead of a click, so
// the page turns that off as well (test/dns.mjs).
import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const read = (...p) => readFileSync(path.join(here, ...p), 'utf8').replace(/\r\n/g, '\n');
const today = new Date();
const date = arg('date', `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`);
const facts = existsSync(path.join(here, 'test', 'fixtures', 'facts.json')) ? JSON.parse(read('test', 'fixtures', 'facts.json')) : {};
const app = arg('app', facts.madeWith?.version ?? 'unknown');
const version = JSON.parse(read('package.json')).version;

// The libraries, with the license of each kept beside the code as MIT asks.
const LIBS = ['@noble/ciphers', '@noble/hashes', '@scure/bip39', 'fflate'];
const notices = [];
for (const name of LIBS) {
  const dir = path.join(here, 'node_modules', name);
  if (!existsSync(dir)) throw new Error(`Missing bundled dependency ${name}. Run npm ci first.`);
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const license = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license'].map((f) => path.join(dir, f)).find(existsSync);
  if (!license) throw new Error(`${name} has no license file to carry`);
  notices.push(`${name} ${pkg.version} (${pkg.license})\n\n${readFileSync(license, 'utf8').replace(/\r\n/g, '\n').trim()}`);
}
const banner = `/*\nThis page carries these libraries, unchanged, bundled by esbuild:\n\n${notices.join('\n\n----\n\n')}\n*/`.replace(/\*\/(?!$)/g, '* /');

const bundled = await build({
  entryPoints: [path.join(here, 'src', 'lib.js')],
  bundle: true,
  format: 'iife',
  minify: true,
  target: ['es2020'],
  legalComments: 'none',
  write: false,
  logLevel: 'warning',
});
const lib = `${banner}\n${bundled.outputFiles[0].text.trim()}\n`;
// Build from the same local assets as the download site. The standalone file
// has no external stylesheet, font, image, icon sprite or runtime dependency.
const asset = (...parts) => read('docs', 'assets', ...parts);
const dataUrl = (type, ...parts) =>
  `data:${type};base64,${readFileSync(path.join(here, 'docs', ...parts)).toString('base64')}`;
// As text, not base64: a third smaller, and the ZIP can compress it.
const vector = (name) => 'data:image/svg+xml,' + read('docs', name).trim().replace(/[%#"<>&\n]/g, encodeURIComponent);
const fonts = asset('rfs-fonts.css').replace(/url\("fonts\/([a-z-]+\.woff2)"\)/g,
  (_, name) => `url("${dataUrl('font/woff2', 'assets', 'fonts', name)}")`);
const licenses = [
  `PrivacyNotes Backup Opener v${version} · Real-Fruit-Snacks\nSource for this release: https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/tree/v${version}`,
  'Afterglow landscape, UI assets and journal by Real-Fruit-Snacks. The RFS name and mark are reserved.',
  read('LICENSE'), asset('fonts', 'OFL.txt'),
].join('\n\n');
const appJs = [asset('rfs-motion.js').trim(), read('src', 'app.js').trim(), ''].join('\n');
const css = [
  `/*\n${licenses.replace(/\*\//g, '* /')}\n*/`,
  asset('rfs.css'), asset('rfs-components.css'), fonts, read('src', 'page.css'),
].join('\n').trim();
const sprite = asset('rfs-icons.svg');
function icon(name) {
  const id = 'rfs-i-' + name.toLowerCase().replaceAll('_', '-');
  const symbol = sprite.match(new RegExp(`<symbol id="${id}"[^>]*>([\\s\\S]*?)</symbol>`));
  if (!symbol) throw new Error('Missing icon ' + id);
  return `<svg class="rfs-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${symbol[1]}</svg>`;
}

for (const [name, text] of [['the library script', lib], ['the page script', appJs]]) {
  if (/<\/script|<!--/i.test(text)) throw new Error(`${name} holds text that would end or break its <script> element`);
}
if (/<\/style/i.test(css)) throw new Error('the style sheet holds text that would end its <style> element');

const hash = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const csp = [
  "default-src 'none'",
  `script-src ${hash(lib)} ${hash(appJs)}`,
  `style-src ${hash(css)}`,
  'font-src data:',
  'img-src data: blob:',
  'media-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const builtLine = `Opener ${version}, built ${date}. Tested with PrivacyNotes ${app} backups and earlier fixtures.`;
const fill = {
  CSP: csp, CSS: css, LIB: lib, APP: appJs, BUILD: builtLine, VERSION: version,
  MARK: vector('icon.svg'), JOURNAL: vector('assets/journal.svg'),
  DARK: vector('assets/afterglow-dark.svg'), LIGHT: vector('assets/afterglow-light.svg'),
};
const html = read('src', 'page.html').replace(/%%([A-Z_]+)%%/g, (all, key) => {
  if (key.startsWith('I_')) return icon(key.slice(2));
  if (!(key in fill)) throw new Error(`page.html asks for ${key}, which the build does not have`);
  return fill[key];
});
if (html.includes('\r')) throw new Error('the page must have LF line ends only: the script hashes are over LF text');

const sha = createHash('sha256').update(html, 'utf8').digest('hex');
const readme = `PrivacyNotes Backup Opener v${version}
Unofficial, read-only software from Real-Fruit-Snacks

Keep a copy of your encrypted backup. Use a trusted device.

1. Extract the ZIP. Open privacynotes-backup-opener.html in your browser.
   The address should start with file://. You can disconnect first.
2. Choose a .pnbackup file for text and vault items, or .pnbackupz for a
   full backup that can also contain pictures, audio and attachments.
3. Enter the recovery phrase from the day you made the backup. If you
   replaced your phrase later, use the earlier one. Enter the English
   words in order. Most phrases have 12 or 24 words. The reader also
   accepts 15, 18 or 21 words, including numbered lists.
4. Select Open backup. Search by title, text or tag. Select an item to
   read it. Use Show to reveal a hidden field. Trash only lists deleted
   items that were still present when the backup was made.

Keep your copies private

The opener works from disk without a server. The opener never edits your
backup. Following a web link in a note can take you online.

Files you download or export are unencrypted. They may contain passwords
and private fields, even when those fields are hidden. Filters do not
limit an export. Choose a private location.

- Plain ZIP keeps the full backup contents, including attached files.
- JSON includes trash. For a notes backup, it saves the original data.
  For a full backup, it reconstructs the records without attached files.
- Markdown saves readable text without trash or attached files. It may
  leave out fields or item types the reader does not recognize.

Keep the original if the reader reports an unfamiliar format. When it
cannot list any items, Export lets you save the decrypted contents.
Close clears the view. Files and clipboard contents remain outside the reader.
Never send your backup, recovery words or exported data to support.

HTML file SHA-256
${sha}

${builtLine}
Source and license (AGPL-3.0-only)
https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/tree/v${version}
`;
const dist = path.join(here, 'dist');
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, 'privacynotes-backup-opener.html'), html);
writeFileSync(path.join(dist, 'README.txt'), readme);
const stamp = new Date(`${date}T12:00:00`);
const enc = new TextEncoder();
writeFileSync(path.join(dist, 'privacynotes-backup-opener.zip'), zipSync({
  'README.txt': [enc.encode(readme), { mtime: stamp }],
  'privacynotes-backup-opener.html': [enc.encode(html), { mtime: stamp }],
}, { level: 9 }));
console.log(`Built dist/privacynotes-backup-opener.html (${Buffer.byteLength(html)} bytes)\nSHA-256 ${sha}`);
