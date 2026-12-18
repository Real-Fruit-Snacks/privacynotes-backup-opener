// Builds dist/privacynotes-backup-opener.html, its README and the zip of both.
//
//   node build.mjs [--date 2026-12-13] [--app v1.3.1]
//
// The page is one file with no outside parts. Its two scripts and its style
// sheet are named in the page's own Content-Security-Policy by their SHA-256,
// so nothing else can run in it, and the policy allows no network request.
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
const LIBS = ['@noble/ciphers', '@noble/hashes', '@scure/bip39', '@scure/base', 'fflate'];
const notices = [];
for (const name of LIBS) {
  const dir = path.join(here, 'node_modules', name);
  if (!existsSync(dir)) continue;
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
const appJs = `${read('src', 'app.js').trim()}\n`;
const css = read('src', 'page.css').trim();

for (const [name, text] of [['the library script', lib], ['the page script', appJs]]) {
  if (/<\/script|<!--/i.test(text)) throw new Error(`${name} holds text that would end or break its <script> element`);
}
if (/<\/style/i.test(css)) throw new Error('the style sheet holds text that would end its <style> element');

const hash = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const csp = [
  "default-src 'none'",
  `script-src ${hash(lib)} ${hash(appJs)}`,
  `style-src ${hash(css)}`,
  'img-src data: blob:',
  'media-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const builtLine = `Opener ${version}, built ${date} for backups of PrivacyNotes ${app} and earlier.`;
const fill = { CSP: csp, CSS: css, LIB: lib, APP: appJs, BUILD: builtLine };
const html = read('src', 'page.html').replace(/%%([A-Z]+)%%/g, (all, key) => {
  if (!(key in fill)) throw new Error(`page.html asks for ${key}, which the build does not have`);
  return fill[key];
});
if (html.includes('\r')) throw new Error('the page must have LF line ends only: the script hashes are over LF text');

const sha = createHash('sha256').update(html, 'utf8').digest('hex');
const readme = `PrivacyNotes backup opener ${version} (unofficial, read-only)

1. Keep privacynotes-backup-opener.html somewhere safe (a USB stick, your laptop).
2. Open it in any modern browser. It works from disk, with no internet.
3. Choose your backup file, type your recovery phrase (12 or 24 words), click Open backup.

Which phrase: the one the account had on the day the backup was made. If you
later replaced your phrase in the app (for example 12 words with 24), a backup
from before that day still opens with the earlier phrase.

Which files: both sealed backups the app makes, by hand (Settings > Import &
Export) or as an automatic backup:
  .pnbackup   notes and vault items as text (format version 3)
  .pnbackupz  the full backup, with pictures, audio and files, shown inline
              or as downloads (format version 2)

What it shows: notes, task lists, journal entries, events and templates as
text; logins, cards, SSH keys, identities, Wi-Fi networks, personas, bookmarks
and contacts as labelled fields with their custom fields, passkeys and files.
It can save everything as JSON or Markdown, and a full backup as its plain zip.

A backup from a later version of the app: the page shows what it can read. A
kind of item or a field it has no name for is listed under its own name, and
the saves hold everything, shown or not. If the phrase opens the file but the
layout inside is new to this page, it says so and saves what was decrypted.
If a later version changes how the key is made from the phrase, this page
cannot open that backup and says the phrase does not open the file: look for
a newer opener then. A backup this page opens today, it will always open.

It never sends anything anywhere: the page's own Content-Security-Policy
forbids every network request, and names its two scripts and its style sheet
by their SHA-256, so nothing a note contains can run as code.

Key path, the same as the app's for a phrase of either length:
  recovery phrase -> BIP-39 seed (PBKDF2-SHA512, 2048 rounds)
                  -> HKDF-SHA256, info "privacynotes-encryption-v1", 32 bytes
                  -> XChaCha20-Poly1305, the file's first 24 bytes are the nonce
See crypto.ts and backup.ts in application/packages/shared/src of the
PrivacyNotes source.
The page uses the same libraries as the app for these steps (@scure/bip39,
@noble/hashes, @noble/ciphers, all MIT), and fflate (MIT) to unpack the zip.

SHA-256 of privacynotes-backup-opener.html:
${sha}
${builtLine}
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
