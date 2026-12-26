// Backups the app would never write: old spellings, odd contents and hostile
// text, sealed the same way as a real one. They check that the page stays
// safe, quick and complete whatever it is handed.
import { mnemonicToSeedSync } from '@scure/bip39';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { strToU8, zipSync } from 'fflate';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const T = '2026-12-01T10:00:00.000Z';
// The two characters the page uses inside itself to park a finished tag.
const M0 = '\uE000';
const M1 = '\uE001';
export const FILE_ID = '11111111-2222-4333-8444-555555555555';

export function seal(plain, phrase) {
  const key = hkdf(sha256, mnemonicToSeedSync(phrase), undefined, new TextEncoder().encode('privacynotes-encryption-v1'), 32);
  const nonce = randomBytes(24);
  return Buffer.concat([nonce, xchacha20poly1305(key, nonce).encrypt(plain)]);
}

const note = (title, body, more = {}) => ({ id: `id-${title}`, title, body, tags: [], createdAt: T, updatedAt: T, type: 'note', ...more });

const oddNotes = [
  note('Marks', [
    'https://x.example/[a](https://evil.example/onmouseover=window.__pwned=2//)',
    '<https://y.example/[b](https://evil.example/onfocus=window.__pwned=2//)>',
    '![shot `one` two](https://pics.example/p.png)',
    '[label](https://z.example/`code`)',
    `typed marks ${M0}0${M1} end`,
  ].join('\n\n')),
  note('Headings', '# Learning C#\n\n## Closed ##\n\n### C# and F#\n\n#### #\n'),
  note('Tables', '| Item | Count |\n| --- | ---: |\n| - | - |\n| apples | 3 |\n\nNo head:\n\n| a | b |\n| c | d |\n', { tags: ['fruit'] }),
  note('Wide table', ['| Column header '.repeat(16) + '|', '| --- '.repeat(16) + '|', '| A value '.repeat(15) + '| Last column |'].join('\n')),
  note('Empty login', '', { type: 'login', trackers: { login: { fields: [{ id: 'f1', label: 'Backup code', value: 'ODD-7781', type: 'password' }], extraUrls: [] }, vaultExpiry: '2028-01-01' } }),
  note('Old-style login', 'user lena / pass hunter2-legacy', { type: 'login' }),
  note('Plain bookmark', 'https://example.com/plain', { type: 'link' }),
  note('Login of the future', JSON.stringify({ username: 'u', password: 'p', url: '', totp: '', notes: '', toString: 'proto-name-1', constructor: 'proto-name-2' }), {
    type: 'login',
    trackers: {
      login: { fields: [], extraUrls: [], futureKey: 'future-secret-42', nested: { a: 1 } },
      card: { fields: [{ id: 'c1', label: 'Stray', value: 'foreign-99', type: 'password' }] },
    },
  }),
  note('Flagged with true', 'In the trash, by an older spelling.', { trashed: true, starred: true }),
  note('Starred with true', 'Leads the list.', { starred: true, archived: true, pinProtected: true, locked: true }),
  note('Odd kind', 'A kind named like a built-in.', { type: 'constructor' }),
];

// Lines built to stall the page: to make a pattern search again from every
// position, or to hand the browser tens of thousands of small pieces to lay
// out in one unbroken run. test/time-lines.mjs times each one on its own.
export const SLOW_LINES = {
  'heading of hashes': '# ' + '# '.repeat(50000) + 'x',
  'open brackets': '['.repeat(200000),
  'open pictures': '!['.repeat(100000),
  'links with an open brace': '[a](b){'.repeat(40000),
  'open angle addresses': '<http://x'.repeat(30000),
  'links with an open angle': '[a](<'.repeat(50000),
  'open note links': '[['.repeat(100000),
  'bracket then text': ('[' + 'a'.repeat(999)).repeat(200),
  'nested brackets': '[x[y]'.repeat(40000),
  'quotes in a link': '[a](x "'.repeat(30000),
  'open parens': '[a](' + '('.repeat(200000),
  'code spans': '`' + 'x``'.repeat(60000),
  'stars': '*a'.repeat(100000),
  'underscores': '_a '.repeat(70000),
  'tags': '<b>'.repeat(60000),
  'backslashes': '\\*'.repeat(100000),
  'addresses': 'http://a.b,'.repeat(20000),
  'table cells': '|' + ' a |'.repeat(50000),
  'table rows': '| a | b |\n'.repeat(30000),
  'list items': '- a\n'.repeat(50000),
  'list levels': Array.from({ length: 1500 }, (_, i) => ' '.repeat(i * 2) + '- x').join('\n'),
  'quote levels': '>'.repeat(5000) + ' x',
  'rules': '---\n'.repeat(40000),
  'short paragraphs': 'a\n\n'.repeat(60000),
};

const noteFile = (title, id, body) => strToU8(`---\ntitle: "${title}"\ncreated: ${T}\nupdated: ${T}\ntags: []\nid: ${id}\ntype: note\nstarred: false\ntrashed: false\nlocked: false\npinProtected: false\n---\n\n${body}\n`);
const manifest = (noteCount, attachments = {}) => strToU8(JSON.stringify({ version: 2, format: 'privacynotes-backup', exportedAt: T, noteCount, images: {}, attachments }));

// What a later version of the app might write: a higher format number, a kind and keys this page has never seen.
export const futureJson = {
  version: 4,
  exportedAt: T,
  notes: [
    note('Hologram item', '{"beam":"blue","power":7}', { type: 'hologram', newFlag: { x: 1 }, tags: ['later'] }),
    note('Still a note', 'Plain text survives.'),
  ],
  holograms: [{ id: 1, of: 'id-Hologram item' }],
  settingsV2: { a: true },
};
export const futureZip = zipSync({
  'manifest.json': strToU8(JSON.stringify({ version: 3, format: 'privacynotes-backup', exportedAt: T, noteCount: 1, images: {}, attachments: {}, layout: 'later' })),
  'still-a-note.md': noteFile('Still a note', 'n1', 'Plain text survives.'),
  'notes/moved.md': noteFile('Moved', 'n2', 'In a folder this page does not read.'),
  'tasks.db': strToU8('a database this page does not know'),
  'sketches/a.bin': new Uint8Array([1, 2, 3, 4]),
});
// A zip with nothing where this page looks for notes, an object with no notes list, and bytes that are neither.
export const noNotesZip = zipSync({ 'manifest.json': strToU8(JSON.stringify({ version: 9, format: 'privacynotes-backup', exportedAt: T })), 'vault.sqlite': strToU8('everything is in here now') });
// Preserve the exact spelling of a numeric ID beyond JavaScript's safe integer range.
export const noNotesJson = Buffer.from(`{"schema":9,"exportedAt":"${T}","items":[{"id":9007199254740993,"text":"kept"}]}\n`);
export const unknownBytes = Buffer.concat([Buffer.from('PNB9\u0000\u0001'), Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 7) % 256))]);

// Items with next to nothing filled in, folders that contain each other, and every kind of drawing.
export const sparseJson = {
  version: 3,
  folders: [{ id: 'a', name: 'One', parentId: 'b' }, { id: 'b', name: 'Two', parentId: 'a' }, { id: 7 }, null],
  notes: [
    { id: 'n1' },
    null,
    'text',
    { title: 'In a loop', body: 'Found.', folderId: 'a', tags: 'none', type: 5, updatedAt: T },
    { title: 'Sketch', body: '{"strokes":[1,2]}', type: 'drawing', updatedAt: T },
    { title: 'Broken login', body: '{"password":"cut-off-77', type: 'login', updatedAt: T },
    { title: 'Forms', updatedAt: T, body: [
      '3. three', '4. four', '   - inner', '5. five', '',
      '| a \\| b | c', '| --- | --- |', '| 1 | 2', '',
      '<https://auto.example/x> and </b>closed, [[Nowhere|gone]], ![](https://pics.example/q.png)', '',
      '![dot](data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=) ![draw](data:image/svg+xml;base64,PHN2Zy8+)', '',
      '[bad](%E0%A4%A) [lost](files/%E0%A4%A)',
    ].join('\n') },
  ],
};
// A full backup in which nothing but the files themselves can be relied on.
const page = '<script>window.__pwned = 4</script>';
export const drawing = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
const HTML_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
export const sparseZip = zipSync({
  'manifest.json': strToU8('{"version": 2, "notes'),
  'bare.md': strToU8('Only text, no front matter.\n'),
  'windows.md': strToU8(['\uFEFF---', 'title: Plain title: with a colon', 'folder: Work\\/home/Back\\\\slash', 'location: -47.5,8', 'trackers: {broken', 'locked: true', 'no colon here', '---', '', 'Line one', 'Line two', '', ''].join('\r\n')),
  'open-end.md': strToU8('---\ntitle: "Never closed"\n\nStill all here.\n'),
  'files/page.html': strToU8(page),
  'images/draw.svg': strToU8(drawing),
  'video/clip.mp4': strToU8('no real video'),
  'links.md': strToU8('[page.html](files/page.html) ![draw](images/draw.svg) [draw.svg](images/draw.svg) [clip](video/clip.mp4) [none](files/none.txt)'),
});
// The manifest is readable here, but what it says about the files is only partly of use.
const oddFilesZip = zipSync({
  'manifest.json': strToU8(JSON.stringify({ version: 2, exportedAt: T, missing: ['x', 'y'], attachments: {
    [HTML_ID.toUpperCase()]: { name: 'page.html', mime: 'image/png+html', folder: 'files' },
    'aaaaaaaa-0000-4000-8000-000000000002': { name: 'gone.txt', folder: 'files' },
    'aaaaaaaa-0000-4000-8000-000000000003': { name: 'no-folder.txt' },
    'aaaaaaaa-0000-4000-8000-000000000004': 'text',
    'aaaaaaaa-0000-4000-8000-000000000005': { name: 'draw.svg', mime: 'image/svg', folder: 'files' },
    'aaaaaaaa-0000-4000-8000-000000000006': { name: 'feed.xml', mime: 'text/xml', folder: 'files' },
  } })),
  'files/page.html': strToU8(page),
  'files/draw.svg': strToU8(drawing),
  'files/feed.xml': strToU8('<feed/>'),
  'files.md': strToU8([1, 2, 3, 4, 5, 6].map((i) => `[f${i}|1 KB|text/plain](pn:file/aaaaaaaa-0000-4000-8000-00000000000${i})`).join('\n\n')),
});

/** Writes the hand-made backups into `dir` and returns their paths. */
export function writeCrafted(dir, phrase) {
  mkdirSync(dir, { recursive: true });
  const put = (name, bytes) => { const p = path.join(dir, name); writeFileSync(p, bytes); return p; };
  return {
    futureJson: put('later.pnbackup', seal(strToU8(JSON.stringify(futureJson)), phrase)),
    futureZip: put('later.pnbackupz', seal(futureZip, phrase)),
    noNotesZip: put('no-notes.pnbackupz', seal(noNotesZip, phrase)),
    noNotesJson: put('no-notes.pnbackup', seal(noNotesJson, phrase)),
    unknown: put('unknown.pnbackup', seal(unknownBytes, phrase)),
    sparseJson: put('sparse.pnbackup', seal(strToU8(JSON.stringify(sparseJson)), phrase)),
    sparseZip: put('sparse.pnbackupz', seal(sparseZip, phrase)),
    oddFilesZip: put('odd-files.pnbackupz', seal(oddFilesZip, phrase)),
    list: put('list.pnbackup', seal(strToU8('[1,2]'), phrase)),
    halfZip: put('half.pnbackupz', seal(sparseZip.slice(0, 400), phrase)),
    odd: put('odd.pnbackup', seal(strToU8(JSON.stringify({ version: 3, exportedAt: T, notes: oddNotes })), phrase)),
    // A file whose name, as the manifest gives it, carries the page's own marks.
    marked: put('marked.pnbackupz', seal(zipSync({
      'manifest.json': manifest(1, { [FILE_ID]: { name: `evil${M0}0${M1}.txt`, mime: 'text/plain', size: 5, folder: 'files', file: 'plain.txt' } }),
      'marked-name.md': noteFile('Marked name', 'n1', `[x](https://e.example/onmouseover=window.__pwned=3//) [evil|5|text/plain](pn:file/${FILE_ID})`),
      'files/plain.txt': strToU8('plain'),
    }), phrase)),
    // One note per line, so each is drawn, and timed, on its own.
    slow: put('slow.pnbackupz', seal(zipSync({
      'manifest.json': manifest(Object.keys(SLOW_LINES).length + 1),
      'many-breaks.md': noteFile('Many breaks', 'n0', `first${'\n'.repeat(300000)}last`),
      ...Object.fromEntries(Object.entries(SLOW_LINES).map(([title, body], i) => [`slow-${i + 1}.md`, noteFile(title, `n${i + 1}`, body)])),
    }), phrase)),
  };
}
