// @vitest-environment jsdom
/**
 * Makes the opener's test backups with the app's own export code.
 *
 * This file does not run here. `make-fixtures.mjs` copies it into the `tests/`
 * folder of a checkout of the app, runs it there with vitest, and takes it
 * out again. The files it writes are real `.pnbackup` and `.pnbackupz` files:
 * the same builders the app's Export and its automatic backup call, sealed
 * with keys the app's own code derives from a 12, an 18 and a 24 word phrase.
 *
 * The phrases are the public BIP-39 test vectors, never a real account's.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { phraseToSeed, deriveEncryptionKey, isValidPhrase, decodeBackup, decodeZipBackup } from '@notes/shared';
import { buildEncryptedFullBackup, buildEncryptedTextBackup } from '../packages/web/src/export';
import { serializeLoginBody, withLoginPersona } from '../packages/web/src/loginBody';
import { serializeCardBody } from '../packages/web/src/cardBody';
import { serializeIdentityBody } from '../packages/web/src/identityBody';
import { serializeSshKeyBody } from '../packages/web/src/sshKeyBody';
import { serializeWifiBody } from '../packages/web/src/wifiBody';
import { serializePersonaBody } from '../packages/web/src/personaBody';
import { buildContactBody, emptyContact } from '../packages/web/src/contactBody';
import { buildLinkBody } from '../packages/web/src/linkBody';
import { withVaultFiles } from '../packages/web/src/vaultBody';
import { withLoginExtras, withCardExtras } from '../packages/web/src/loginExtras';
import type { LocalNote } from '../packages/web/src/db';

const OUT = process.env.PN_OPENER_FIXTURES ?? '';

const PHRASES = {
  w12: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
  w18: 'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal will',
  w24: 'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title',
} as const;

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
// A 1 x 1 PNG and a 44-byte WAV header with no samples: small, and real enough for a browser to take.
const PNG = b64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');
const WAV = b64('UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=');
const TXT = new TextEncoder().encode('Day 1: train to Kandersteg.\nDay 2: the lake.\n');
const KEYFILE = new TextEncoder().encode('recovery codes: 1111-2222, 3333-4444\n');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const IMG_LAKE = id(901);
const IMG_FACE = id(902);
const FILE_TXT = id(911);
const FILE_WAV = id(912);
const FILE_PIC = id(913);
const FILE_CODES = id(914);

const images = new Map<string, Uint8Array>([[IMG_LAKE, PNG], [IMG_FACE, PNG]]);
const files = new Map<string, { meta: { name: string; mime: string; size: number }; data: Uint8Array }>([
  [FILE_TXT, { meta: { name: 'Trip plan (final).txt', mime: 'text/plain', size: TXT.length }, data: TXT }],
  [FILE_WAV, { meta: { name: 'memo.wav', mime: 'audio/wav', size: WAV.length }, data: WAV }],
  [FILE_PIC, { meta: { name: 'scan.png', mime: 'image/png', size: PNG.length }, data: PNG }],
  [FILE_CODES, { meta: { name: 'recovery codes.txt', mime: 'text/plain', size: KEYFILE.length }, data: KEYFILE }],
]);
const imageStore = { getImage: async (uuid: string) => images.get(uuid) ?? null };
const attachmentStore = { getAttachment: async (uuid: string) => files.get(uuid) ?? null };

const FOLDER_TRAVEL = id(801);
const FOLDER_ALPS = id(802);
const FOLDER_2024 = id(803);
const STAMP = '2026-12-01T09:00:00.000Z';
const folders = [
  { id: FOLDER_TRAVEL, name: 'Travel', parentId: null, order: 0, updatedAt: STAMP },
  { id: FOLDER_ALPS, name: 'Alps / lakes', parentId: FOLDER_TRAVEL, order: 0, updatedAt: STAMP },
  { id: FOLDER_2024, name: '2024', parentId: null, order: 1, updatedAt: STAMP },
];

let seq = 0;
function note(over: Partial<LocalNote> & { title: string; body: string }): LocalNote {
  seq += 1;
  const at = new Date(Date.UTC(2026, 10, seq, 8, seq)).toISOString();
  return {
    id: id(seq), tags: [], createdAt: at, updatedAt: at,
    dirty: 0, deleted: 0, trashed: 0, starred: 0, locked: 0, pinProtected: 0, type: 'note', folderId: null,
    ...over,
  } as unknown as LocalNote;
}

const PERSONA_ID = id(700);
const XSS = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';

function buildNotes(): LocalNote[] {
  seq = 0;
  const tripBody = [
    '# Oeschinensee',
    '',
    'A **bold** plan with *care*, ~~no rain~~ and ==sun==. Code: `pnpm test`.',
    '',
    '- [x] Book the train',
    '- [ ] Pack <u>light</u>',
    '',
    '1. Kandersteg',
    '2. The lake',
    '',
    '| Day | Plan |',
    '| --- | --- |',
    '| 1 | Train<br>Walk |',
    '',
    `![Lake](pn:img/${IMG_LAKE}){width=50}`,
    '',
    `[Trip plan (final).txt|${TXT.length} B|text/plain](pn:file/${FILE_TXT})`,
    '',
    `[memo.wav|${WAV.length} B|audio/wav](pn:file/${FILE_WAV})`,
    '',
    `![Scan](pn:file/${FILE_PIC})`,
    '',
    'See [the site](https://example.com/lake) and [[Packing list]].',
    '',
    '> A quote.',
    '',
    '```',
    'echo "kept as typed" <b>',
    '```',
  ].join('\n');

  const login = withVaultFiles(
    withLoginPersona(
      serializeLoginBody({
        url: 'https://mail.example.com/login',
        username: 'lena.berg@example.com',
        password: 'Tr0ub4dor&3 <b>"x"',
        totp: 'JBSWY3DPEHPK3PXP',
        notes: 'Recovery mail is the **old** one.',
        passkeys: [{
          v: 1,
          credentialId: 'Y3JlZGVudGlhbC1pZC0x',
          rpId: 'example.com',
          userHandle: 'dXNlci0x',
          userName: 'lena.berg',
          displayName: 'Lena Berg',
          key: 'cHJpdmF0ZS1rZXktYnl0ZXMtbm90LXJlYWw',
          prfSecret: 'cHJmLXNlY3JldC1ub3QtcmVhbA',
          created: STAMP,
        }],
      }),
      PERSONA_ID,
    ),
    [{ uuid: FILE_CODES, name: 'recovery codes.txt', size: `${KEYFILE.length} B`, mime: 'text/plain' }],
  );
  const loginTrackers = withLoginExtras({ vaultExpiry: '2027-03-01' }, {
    extraUrls: ['https://webmail.example.com'],
    fields: [
      { id: 'f1', label: 'Recovery code', value: 'ZX-9981-QQ', type: 'hidden' },
      { id: 'f2', label: 'Member since', value: '2019', type: 'text' },
      { id: 'f3', label: 'First pet', value: 'tulip-anchor', type: 'question' },
    ],
  });

  const contact = emptyContact();
  Object.assign(contact, {
    first: 'Mara', last: 'Keller', org: 'Bergbahn AG', jobTitle: 'Guide', nickname: 'Mo',
    phones: [{ label: 'mobile', value: '+41 79 555 01 23' }],
    emails: [{ label: 'work', value: 'mara@example.com' }],
    addresses: [{ label: 'home', street: 'Dorfstrasse 1', city: 'Kandersteg', region: 'BE', postal: '3718', country: 'Switzerland' }],
    urls: [{ label: 'homepage', value: 'https://example.com/mara' }],
    dates: [{ label: 'birthday', value: '1990-04-12' }],
    photo: `pn:img/${IMG_FACE}`,
    photoBytes: PNG.length,
    notes: 'Met on the trail.',
    sections: [{ id: 's1', title: 'Hut', fields: [{ id: 'c1', label: 'Door code', value: '4411', type: 'hidden' }] }],
  });

  return [
    note({ title: 'Trip plan', body: tripBody, tags: ['travel', 'alps'], starred: 1, folderId: FOLDER_ALPS,
      trackers: { location: { lat: 46.4983, lng: 7.7264, label: 'Oeschinensee' } } as never }),
    note({ title: 'Packing list', type: 'task', body: '- [ ] Boots\n- [x] Map', tags: ['travel'], folderId: FOLDER_TRAVEL }),
    note({ title: 'She said "go" at C:\\notes', body: 'A title with quotes and a backslash.', folderId: FOLDER_2024 }),
    note({ title: `Hostile ${XSS}`, body: `Body ${XSS}\n\n[click](javascript:window.__pwned=1)\n\n<table><tr><td>cell</td></tr></table>`, tags: ['x<y'] }),
    note({ title: 'Monday', type: 'journal', body: 'Slept well.', trackers: { mood: 4, sleep: 7.5, steps: 8123 } as never }),
    note({ title: 'Mail', type: 'login', body: login, trackers: loginTrackers as never, tags: ['work'] }),
    note({ title: 'Visa', type: 'card', body: serializeCardBody({ cardholderName: 'Lena Berg', cardNumber: '4111111111111111', expMonth: '08', expYear: '2029', cvv: '123', billingZip: '3718', notes: 'Daily card.' }),
      trackers: withCardExtras(undefined, { fields: [{ id: 'k1', label: 'Bank phone', value: '+41 31 555 00 00', type: 'text' }] }) as never }),
    note({ title: 'Server key', type: 'ssh-key', body: serializeSshKeyBody({ label: 'lena@laptop', host: 'box.example.com', privateKey: 'PRIVATE-KEY-LINE-1\nPRIVATE-KEY-LINE-2', publicKey: 'ssh-ed25519 AAAAC3Nza lena@laptop', passphrase: 'correct horse', notes: '' } as never) }),
    note({ title: 'Passport', type: 'identity', body: serializeIdentityBody({ firstName: 'Lena', lastName: 'Berg', birthDate: '1988-02-03', passportNumber: 'X1234567', ssn: '756.1234.5678.97', email: 'lena@example.com', phone: '+41 79 555 01 99', address1: 'Seeweg 2', city: 'Thun', postalCode: '3600', country: 'Switzerland', notes: 'Renew in 2030.' }) }),
    note({ title: 'Home Wi-Fi', type: 'wifi', body: serializeWifiBody({ ssid: 'Berghaus', password: 'edelweiss-2026', security: 'WPA', hidden: false, notes: '' } as never) }),
    note({ id: PERSONA_ID, title: 'Shop persona', type: 'persona', pinProtected: 1, body: serializePersonaBody({ firstName: 'Nora', lastName: 'Vale', displayName: 'nvale', username: 'nora.vale7', email: 'nora.vale7@alias.example', pin: '4821', phone: '(202) 555-0143', city: 'Dayton', state: 'OH', country: 'US', occupation: 'Florist', avatar: { style: 'pixel', n: 42 }, notes: '' }) }),
    note({ title: 'Lake webcam', type: 'link', body: buildLinkBody('https://example.com/webcam'), tags: ['alps'] }),
    note({ title: 'Mara Keller', type: 'contact', body: buildContactBody(contact) }),
    note({ title: 'Hut dinner', type: 'event', body: 'Bring cash.', trackers: { start: '2026-12-20T18:00:00.000Z', end: '2026-12-20T20:00:00.000Z' } as never }),
    note({ title: 'Old draft', body: 'Thrown away.', trashed: 1 }),
    note({ title: 'Last year', body: 'Put aside.', archived: 1 } as never),
  ];
}

describe('the opener fixtures', () => {
  it('writes real backups for 12, 18 and 24 words', async () => {
    expect(OUT, 'PN_OPENER_FIXTURES names the folder to write to').not.toBe('');
    mkdirSync(OUT, { recursive: true });
    const notes = buildNotes();
    const facts: Record<string, unknown> = { phrases: PHRASES, noteCount: notes.length, titles: notes.map((n) => n.title), ids: { IMG_LAKE, FILE_TXT, FILE_WAV, FILE_PIC, FILE_CODES, PERSONA_ID } };

    for (const [name, phrase] of Object.entries(PHRASES)) {
      expect(isValidPhrase(phrase)).toBe(true);
      const key = deriveEncryptionKey(phraseToSeed(phrase));
      const text = buildEncryptedTextBackup(notes, new Uint8Array(key), folders as never);
      expect(decodeBackup(text, key).notes.length).toBe(notes.length);
      writeFileSync(path.join(OUT, `${name}.pnbackup`), text);
      if (name !== 'w18') {
        const { sealed, zip, missing } = await buildEncryptedFullBackup(notes, imageStore as never, attachmentStore as never, new Uint8Array(key), undefined, folders as never);
        expect(missing).toEqual([]);
        expect(decodeZipBackup(sealed, key).length).toBe(zip.length);
        writeFileSync(path.join(OUT, `${name}.pnbackupz`), sealed);
        if (name === 'w24') writeFileSync(path.join(OUT, 'w24.plain.zip'), zip);
      }
    }
    writeFileSync(path.join(OUT, 'facts.json'), JSON.stringify(facts, null, 2));
  }, 120_000);
});
