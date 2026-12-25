// Inspect the bytes users will unzip, then put that exact HTML under test.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { unzipSync } from 'fflate';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = path.join(root, 'dist');
const { name, version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const reader = name + '.html';
const zip = readFileSync(path.join(dist, name + '.zip'));
const files = unzipSync(zip);
const hash = (bytes, format = 'hex') => createHash('sha256').update(bytes).digest(format);
assert.deepEqual(Object.keys(files).sort(), ['README.txt', reader]);
for (const [file, bytes] of Object.entries(files)) {
  assert.ok(readFileSync(path.join(dist, file)).equals(bytes), 'Archive differs from build: ' + file);
}

const html = Buffer.from(files[reader]).toString('utf8');
const notes = Buffer.from(files['README.txt']).toString('utf8');
const sha = hash(files[reader]);
assert.ok(notes.includes('v' + version) && notes.includes(sha));
assert.ok(html.includes('Opener ' + version) && html.includes('v' + version));
assert.ok(!/%%[A-Z_]+%%|\r/.test(html), 'Unfilled template or invalid line endings');
const shell = html.replace(/<(script|style)>[\s\S]*?<\/\1>/gi, '');
assert.ok(!/<(?:script|link|img)\b[^>]*\b(?:src|href)="(?!data:)/i.test(shell), 'Unbundled asset in page');
assert.ok(!/\b(?:localStorage|sessionStorage|indexedDB|sendBeacon)\b/.test(html), 'Persistent storage or beacon in reader');
for (const credit of ['GNU AFFERO GENERAL PUBLIC LICENSE', 'SIL OPEN FONT LICENSE', '@noble/ciphers', '@noble/hashes', '@scure/bip39', 'fflate']) {
  assert.ok(html.includes(credit), 'Missing notice: ' + credit);
}

assert.ok(html.includes('<meta http-equiv="x-dns-prefetch-control" content="off">'), 'Link hosts could be looked up before a click');
const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
const approved = (tag, total) => {
  const blocks = Array.from(html.matchAll(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'g')), m => m[1]);
  assert.equal(blocks.length, total);
  return blocks.map(text => "'sha256-" + hash(text, 'base64') + "'").join(' ');
};
assert.equal(policy, [
  "default-src 'none'",
  'script-src ' + approved('script', 2),
  'style-src ' + approved('style', 1),
  'font-src data:', 'img-src data: blob:', 'media-src blob:',
  "form-action 'none'", "base-uri 'none'",
].join('; '));

const unpacked = path.join(dist, 'unpacked');
mkdirSync(unpacked, { recursive: true });
for (const file of [reader, 'README.txt']) writeFileSync(path.join(unpacked, file), files[file]);
const digests = `${hash(zip)}  ${name}-${version}.zip\n${sha}  ${reader}\n`;
writeFileSync(path.join(dist, 'SHA256SUMS.txt'), digests);
console.log('[ok] ZIP, file contents, embedded licenses and content security policy');
process.stdout.write(digests);
console.log('ZIP size for docs/index.html: ' + Math.round(zip.length / 1024) + ' KiB and ' + zip.length.toLocaleString('en-US') + ' bytes');
