// Opens the built page from disk in a headless browser and runs it against the
// real backups in test/fixtures (made by the app's own export code, see
// make-fixtures.mjs).
//
//   node test/run.mjs [--browser chromium|firefox|webkit] [--page <other .html>] [--shots <folder>]
//
// Nothing here reaches a network: the page forbids it, and the run fails on
// any request that is not the page's own file, a blob: or a data: address.
import { chromium, firefox, webkit } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SLOW_LINES, drawing, futureJson, futureZip, noNotesJson, noNotesZip, sparseJson, sparseZip, unknownBytes, writeCrafted } from './crafted.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const browserName = arg('browser', 'chromium');
const pagePath = path.resolve(arg('page', path.join(here, '..', 'dist', 'privacynotes-backup-opener.html')));
const shots = arg('shots', '');
const fx = (name) => path.join(here, 'fixtures', name);
const facts = JSON.parse(readFileSync(fx('facts.json'), 'utf8'));
const { w12, w18, w24 } = facts.phrases;
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

const browser = await { chromium, firefox, webkit }[browserName].launch({ headless: true });
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
const requests = [];
const errors = [];
// Set while a check loads a picture address the page has already let go: the browser logs that refusal.
let expectRevoked = false;

async function fresh() {
  const page = await context.newPage();
  // Count the picture and file addresses the page makes and lets go, to check Close against.
  await page.addInitScript(() => {
    const live = new Set();
    const make = URL.createObjectURL.bind(URL);
    const drop = URL.revokeObjectURL.bind(URL);
    const types = window.__urlTypes = {};
    URL.createObjectURL = (blob) => { const u = make(blob); live.add(u); types[u] = blob.type; return u; };
    URL.revokeObjectURL = (u) => { live.delete(u); drop(u); };
    window.__liveUrls = live;
    // Keep every decrypted byte array the libraries hand the page, to check that Close overwrites them.
    const decrypted = window.__decrypted = [];
    const keep = (bytes) => { decrypted.push(bytes); return bytes; };
    let lib;
    Object.defineProperty(window, '__pnLib', {
      get: () => lib,
      set(real) {
        lib = {
          ...real,
          xchacha20poly1305: (...args) => {
            const cipher = real.xchacha20poly1305(...args);
            return { ...cipher, decrypt: (...sealed) => keep(cipher.decrypt(...sealed)) };
          },
          unzipSync: (...args) => {
            const entries = real.unzipSync(...args);
            Object.values(entries).forEach(keep);
            return entries;
          },
        };
      },
    });
  });
  page.on('request', (r) => requests.push(r.url()));
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !(expectRevoked && /blob:/.test(m.text()))) errors.push(`console: ${m.text()}`); });
  await page.goto(pathToFileURL(pagePath).href);
  return page;
}

async function attempt(page, file, phrase) {
  if (file) await page.setInputFiles('#file', file);
  await page.fill('#phrase', phrase);
  await page.waitForFunction(() => document.getElementById('file-name').textContent !== '' || !document.getElementById('file').files.length);
  await page.click('#go');
  await page.waitForFunction(() => {
    const status = document.getElementById('status').textContent.trim();
    return !document.getElementById('go').disabled && (!document.getElementById('vault').hidden || status !== '');
  }, null, { timeout: 30000 });
  return { opened: await page.isVisible('#vault'), status: (await page.textContent('#status')).trim(), summary: (await page.textContent('#summary')).trim() };
}

async function pick(page, title) {
  const ok = await page.evaluate((t) => {
    for (const b of document.querySelectorAll('#list button.row')) {
      if (b.querySelector('.t').textContent.replace(/^★ /, '') === t) { b.click(); return true; }
    }
    return false;
  }, title);
  assert.ok(ok, `no row titled ${title}`);
}

const rowsOf = (page) => page.evaluate(() => [...document.querySelectorAll('#note table.fields tr')].map((tr) => {
  const shown = tr.querySelector('td .secret, td .v, td a, td button.linkish');
  return { label: tr.querySelector('th').textContent, value: shown ? shown.textContent : '', secret: !!tr.querySelector('td .secret'), photo: !!tr.querySelector('td img.photo') };
}));
const valueOf = (rows, label) => { const r = rows.find((x) => x.label === label); assert.ok(r, `no row "${label}" among: ${rows.map((x) => x.label).join(', ')}`); return r; };

async function reveal(page, label) {
  return page.evaluate((l) => {
    for (const tr of document.querySelectorAll('#note table.fields tr')) {
      if (tr.querySelector('th').textContent !== l) continue;
      tr.querySelector('button.reveal').click();
      return tr.querySelector('.secret').textContent;
    }
    return null;
  }, label);
}

async function download(page, selector) {
  if (selector.startsWith('#save-')) {
    await page.click('#export');
    await page.locator('#exports').waitFor({ state: 'visible' });
    assert.match(await page.innerText('#export-warning'), /unencrypted[\s\S]+hidden passwords[\s\S]+Filters do not limit/);
    assert.equal(await page.evaluate(() => document.activeElement.matches('#exports [data-dismiss]')), true);
  }
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  return { name: dl.suggestedFilename(), bytes: readFileSync(await dl.path()) };
}

async function attachment(page, selector, name) {
  // The page must preserve the original name. WebKitGTK replaces spaces in
  // the filename it suggests to the operating system after the link is clicked.
  assert.equal(await page.getAttribute(selector, 'download'), name);
  const result = await download(page, selector);
  const webkitGTK = browserName === 'webkit' && process.platform === 'linux';
  if (!webkitGTK || result.name !== name.replaceAll(' ', '_')) assert.equal(result.name, name);
  return result;
}

let passed = 0;
const failed = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed.push(name); console.log(`  FAIL ${name}\n       ${String(e && e.message).split('\n').join('\n       ')}`); }
}

console.log(`${browserName}: ${pagePath}`);

// ---- the phrase, either length ----------------------------------------------

for (const [file, phrase, words] of [['w12.pnbackup', w12, 12], ['w24.pnbackup', w24, 24], ['w18.pnbackup', w18, 18], ['w12.pnbackupz', w12, 12], ['w24.pnbackupz', w24, 24]]) {
  await check(`a ${words}-word phrase opens ${file}`, async () => {
    const page = await fresh();
    const r = await attempt(page, fx(file), phrase);
    assert.equal(r.status, '');
    assert.ok(r.opened, 'the backup did not open');
    assert.match(r.summary, /15 items, 1 in trash/);
    assert.match(r.summary, file.endsWith('z') ? /full backup, 6 pictures and files/ : /notes backup/);
    await page.close();
  });
}

await check('the frozen golden .pnbackup still opens, and its contents are the expected ones', async () => {
  const page = await fresh();
  const r = await attempt(page, fx('backup-golden-v3.pnbackup'), ABANDON);
  assert.ok(r.opened, r.status);
  const saved = await download(page, '#save-json');
  assert.deepEqual(JSON.parse(saved.bytes.toString('utf8')), JSON.parse(readFileSync(fx('backup-golden-v3.expected.json'), 'utf8')));
  await page.close();
});

await check('the golden backup written by an early app version opens too', async () => {
  const page = await fresh();
  const r = await attempt(page, fx('backup-golden-v3-app.pnbackup'), ABANDON);
  assert.ok(r.opened, r.status);
  const saved = await download(page, '#save-json');
  assert.deepEqual(JSON.parse(saved.bytes.toString('utf8')), JSON.parse(readFileSync(fx('backup-golden-v3-app.expected.json'), 'utf8')));
  await page.close();
});

await check('a valid phrase of the other length does not open the file, and says why', async () => {
  const page = await fresh();
  let r = await attempt(page, fx('w24.pnbackup'), w12);
  assert.equal(r.opened, false);
  assert.match(r.status, /does not open this file/);
  assert.match(r.status, /replaced your phrase/);
  assert.ok(await page.evaluate(() => document.activeElement.id === 'status'
    && document.getElementById('retry').getBoundingClientRect().bottom <= innerHeight + 1));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.ok(await page.evaluate(() => document.activeElement.id === 'phrase'));
  r = await attempt(page, fx('w12.pnbackupz'), w24);
  assert.equal(r.opened, false);
  assert.match(r.status, /does not open this file/);
  // The right phrase straight after: the chosen file is still held.
  r = await attempt(page, null, w12);
  assert.ok(r.opened, r.status);
  await page.close();
});

await check('a phrase pasted with numbers, capitals, commas and line breaks opens the file', async () => {
  const page = await fresh();
  const messy = w24.split(' ').map((w, i) => `${i + 1}. ${i % 2 ? w.toUpperCase() : w}${i % 3 ? ',' : ''}`).join('\n');
  const r = await attempt(page, fx('w24.pnbackup'), `  ${messy}\n`);
  assert.ok(r.opened, r.status);
  await page.close();
});

await check('each phrase mistake gets its own message, before the file is tried', async () => {
  const page = await fresh();
  let r = await attempt(page, null, w12);
  assert.match(r.status, /Choose your backup file first/);
  await page.setInputFiles('#file', fx('w12.pnbackup'));
  r = await attempt(page, null, '');
  assert.match(r.status, /Type your recovery phrase first/);
  r = await attempt(page, null, w12.split(' ').slice(0, 11).join(' '));
  assert.match(r.status, /12, 15, 18, 21 or 24 words\. This phrase has 11\./);
  r = await attempt(page, null, w12.replace('legal', 'leagl'));
  if (await page.isVisible('#visibility')) {
    assert.doesNotMatch(r.status, /leagl|legal/);
    assert.match(r.status, /Word 1 is not in the word list/);
    await page.click('#visibility');
    r = await attempt(page, null, w12.replace('legal', 'leagl'));
  }
  assert.match(r.status, /Word 1, "leagl", is not in the word list\. Did you mean "legal"\?/);
  if (await page.isVisible('#visibility')) {
    await page.click('#visibility');
    assert.equal(await page.textContent('#status'), '');
  }
  r = await attempt(page, null, w12.replace('yellow', 'year'));
  assert.match(r.status, /not a valid phrase/);
  r = await attempt(page, null, `${w12} zoo`);
  assert.match(r.status, /This phrase has 13\./);
  assert.equal(await page.isVisible('#vault'), false);
  await page.close();
});

await check('the line under the phrase box counts words and does not alarm at word 12 of 24', async () => {
  const page = await fresh();
  const hint = async (text) => { await page.fill('#phrase', text); return (await page.textContent('#phrase-hint')).trim(); };
  assert.equal(await hint(w12), '12 words. A valid phrase.');
  assert.equal(await hint(w24), '24 words. A valid phrase.');
  assert.equal(await hint(w24.split(' ').slice(0, 12).join(' ')), '12 words. Not a valid 12-word phrase. Keep typing if yours has 24.');
  assert.equal(await hint('legal winner than'), '3 words.');
  assert.equal(await hint('legal winnner thank '), '3 words. Not in the word list: word 2.');
  await page.close();
});

await check('a file too small or damaged is refused with a plain message', async () => {
  const page = await fresh();
  const tmp = path.join(os.tmpdir(), `pn-opener-test-${process.pid}`);
  mkdirSync(tmp, { recursive: true });
  writeFileSync(path.join(tmp, 'tiny.pnbackup'), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
  const damaged = Buffer.from(readFileSync(fx('w24.pnbackup')));
  damaged[damaged.length - 20] ^= 0xff;
  writeFileSync(path.join(tmp, 'damaged.pnbackup'), damaged);
  writeFileSync(path.join(tmp, 'export.zip'), readFileSync(fx('w24.plain.zip')));
  let r = await attempt(page, path.join(tmp, 'tiny.pnbackup'), w24);
  assert.match(r.status, /too small to be a backup/);
  r = await attempt(page, path.join(tmp, 'damaged.pnbackup'), w24);
  assert.match(r.status, /does not open this file/);
  assert.match(r.status, /the file may be damaged/);
  r = await attempt(page, path.join(tmp, 'export.zip'), w24);
  assert.match(r.status, /is not sealed/);
  await page.close();
});

// ---- what a full backup shows -------------------------------------------------

const page = await fresh();
await check('the 24-word full backup opens for the content checks', async () => {
  const r = await attempt(page, fx('w24.pnbackupz'), w24);
  assert.ok(r.opened, r.status);
  assert.match(r.summary, /3 folders/);
  assert.equal(await page.inputValue('#phrase'), '', 'the phrase is still in its box after the backup opened');
});

await check('the list: trash hidden until asked, archive and PIN marked, quoted and backslashed titles read back', async () => {
  const titles = () => page.evaluate(() => [...document.querySelectorAll('#list .t')].map((e) => e.textContent.replace(/^★ /, '')));
  let t = await titles();
  assert.equal(t.length, 15);
  assert.ok(!t.includes('Old draft'));
  assert.ok(t.includes('She said "go" at C:\\notes'), t.join(' | '));
  assert.equal(t[0], 'Trip plan', 'the starred item leads');
  const meta = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#list button.row')].map((b) => [b.querySelector('.t').textContent.replace(/^★ /, ''), b.querySelector('.m').textContent])));
  assert.match(meta['Trip plan'], /^Note · Travel \/ Alps \/ lakes · /);
  assert.match(meta['She said "go" at C:\\notes'], /^Note · 2024 · /);
  assert.match(meta['Last year'], /archived/);
  assert.match(meta['Shop persona'], /^Persona · .* · PIN$/);
  await page.check('#trash');
  t = await titles();
  assert.deepEqual(t, ['Old draft']);
  await page.uncheck('#trash');
});

await check('search, the kind list and the tags narrow the list', async () => {
  const count = () => page.evaluate(() => document.querySelectorAll('#list button.row').length);
  await page.fill('#q', 'edelweiss');
  assert.equal(await count(), 1);
  await page.fill('#q', 'zx-9981');
  assert.equal(await count(), 1, 'a custom field is found by search');
  await page.fill('#q', '');
  await page.selectOption('#kind', 'login');
  assert.equal(await count(), 1);
  await page.selectOption('#kind', '');
  await page.click('#tags [data-tag="travel"]');
  assert.equal(await count(), 2);
  await page.click('#tags [data-tag=""]');
  assert.equal(await count(), 15);
});

await check('a note: text forms, the picture, the files, the place and the link to another note', async () => {
  await pick(page, 'Trip plan');
  const got = await page.evaluate(async () => {
    const body = document.querySelector('#note .body');
    const imgs = [...body.querySelectorAll('img')];
    await Promise.all(imgs.map((i) => i.decode().catch(() => {})));
    return {
      h1: body.querySelector('h1')?.textContent,
      strong: body.querySelector('strong')?.textContent, em: body.querySelector('em')?.textContent, s: body.querySelector('s')?.textContent, mark: body.querySelector('mark')?.textContent,
      code: body.querySelector('p code')?.textContent,
      boxes: [...body.querySelectorAll('li.task input')].map((b) => b.checked),
      u: body.querySelector('li.task u')?.textContent,
      ordered: body.querySelectorAll('ol li').length,
      th: [...body.querySelectorAll('table.md th')].map((c) => c.textContent),
      cellBreak: !!body.querySelector('table.md td br'),
      imgs: imgs.map((i) => ({ src: i.src.slice(0, 5), alt: i.alt, width: i.getAttribute('width'), natural: i.naturalWidth })),
      audio: body.querySelector('audio')?.src.slice(0, 5),
      files: [...body.querySelectorAll('a.filelink')].map((a) => ({ text: a.textContent, download: a.download, href: a.href.slice(0, 5) })),
      web: [...body.querySelectorAll('a[target=_blank]')].map((a) => ({ href: a.href, rel: a.rel })),
      quote: body.querySelector('blockquote')?.textContent.trim(),
      pre: body.querySelector('pre code')?.textContent,
      goto: body.querySelector('button.linkish')?.textContent,
      head: document.querySelector('#note .nh p').textContent,
      values: [...document.querySelectorAll('#note table.fields tr')].map((tr) => tr.textContent),
    };
  });
  assert.equal(got.h1, 'Oeschinensee');
  assert.deepEqual([got.strong, got.em, got.s, got.mark, got.code], ['bold', 'care', 'no rain', 'sun', 'pnpm test']);
  assert.deepEqual(got.boxes, [true, false]);
  assert.equal(got.u, 'light');
  assert.equal(got.ordered, 2);
  assert.deepEqual(got.th, ['Day', 'Plan']);
  assert.ok(got.cellBreak);
  assert.deepEqual(got.imgs, [{ src: 'blob:', alt: 'Lake', width: '50%', natural: 1 }, { src: 'blob:', alt: 'Scan', width: null, natural: 1 }]);
  assert.equal(got.audio, 'blob:');
  assert.deepEqual(got.files, [{ text: 'Trip plan (final).txt', download: 'Trip plan (final).txt', href: 'blob:' }, { text: 'memo.wav', download: 'memo.wav', href: 'blob:' }]);
  assert.deepEqual(got.web, [{ href: 'https://example.com/lake', rel: 'noopener noreferrer' }]);
  assert.equal(got.quote, 'A quote.');
  assert.equal(got.pre, 'echo "kept as typed" <b>');
  assert.equal(got.goto, 'Packing list');
  assert.match(got.head, /^Note · in Travel \/ Alps \/ lakes · created /);
  assert.ok(got.values.some((v) => v.startsWith('PlaceOeschinensee (46.4983, 7.7264)')), got.values.join(' | '));
  const file = await attachment(page, '#note a.filelink', 'Trip plan (final).txt');
  assert.equal(file.bytes.toString('utf8'), 'Day 1: train to Kandersteg.\nDay 2: the lake.\n');
  await page.click('#note .body button.linkish');
  assert.equal(await page.textContent('#note h2'), 'Packing list');
  assert.match(await page.textContent('#note .nh p'), /^Task list · in Travel · /);
});

await check('a hostile note is shown as text and runs nothing', async () => {
  const title = facts.titles.find((t) => t.startsWith('Hostile'));
  await pick(page, title);
  await page.waitForTimeout(300);
  const got = await page.evaluate(() => ({
    pwned: window.__pwned,
    h2: document.querySelector('#note h2').textContent,
    scripts: document.querySelectorAll('#note script, #list script').length,
    imgs: document.querySelectorAll('#note img, #list img').length,
    handlers: [...document.querySelectorAll('#note *, #list *')].filter((e) => [...e.attributes].some((a) => a.name.startsWith('on'))).length,
    links: [...document.querySelectorAll('#note a')].map((a) => a.getAttribute('href')),
    body: document.querySelector('#note .body').textContent,
    tables: document.querySelectorAll('#note .body table').length,
  }));
  assert.equal(got.pwned, undefined);
  assert.equal(got.h2, title);
  assert.deepEqual([got.scripts, got.imgs, got.handlers, got.tables], [0, 0, 0, 0]);
  assert.deepEqual(got.links, []);
  assert.match(got.body, /<img src=x onerror="window\.__pwned=1"><script>/);
  assert.match(got.body, /click \(javascript:window\.__pwned=1\)/);
  assert.match(got.body, /<table><tr><td>cell<\/td><\/tr><\/table>/);
});

await check('a login: every field, secrets hidden until Show, custom fields, passkey, persona link, files, notes', async () => {
  await pick(page, 'Mail');
  const before = await page.evaluate(() => document.getElementById('note').innerHTML);
  for (const secret of ['Tr0ub4dor', 'JBSWY3DPEHPK3PXP', 'ZX-9981-QQ', 'tulip-anchor', 'cHJpdmF0ZS1rZXk']) assert.ok(!before.includes(secret), `${secret} is in the page before Show`);
  const rows = await rowsOf(page);
  assert.deepEqual(rows.map((r) => r.label), ['Username', 'Password', 'Authenticator key (2FA)', 'Website', 'Website', 'Passkey for example.com', 'Passkey data', 'Persona', 'Recovery code', 'Member since', 'First pet', 'Expires']);
  assert.equal(valueOf(rows, 'Username').value, 'lena.berg@example.com');
  assert.deepEqual(rows.filter((r) => r.label === 'Website').map((r) => r.value), ['https://mail.example.com/login', 'https://webmail.example.com']);
  assert.equal(valueOf(rows, 'Passkey for example.com').value, 'lena.berg');
  assert.equal(valueOf(rows, 'Member since').value, '2019');
  assert.equal(valueOf(rows, 'Expires').value, '2027-03-01');
  for (const label of ['Password', 'Authenticator key (2FA)', 'Passkey data', 'Recovery code', 'First pet']) assert.ok(valueOf(rows, label).secret, `${label} is not hidden`);
  assert.equal(valueOf(rows, 'Password').value, '••••••••');
  assert.equal(await reveal(page, 'Password'), 'Tr0ub4dor&3 <b>"x"');
  assert.equal(await reveal(page, 'Password'), '••••••••', 'Hide puts the dots back');
  assert.equal(await reveal(page, 'Recovery code'), 'ZX-9981-QQ');
  assert.equal(await reveal(page, 'First pet'), 'tulip-anchor');
  assert.equal(JSON.parse(await reveal(page, 'Passkey data')).key, 'cHJpdmF0ZS1rZXktYnl0ZXMtbm90LXJlYWw');
  assert.equal(await page.evaluate(() => document.querySelector('#note .body h3 + p strong')?.textContent), 'old');
  const file = await attachment(page, '#note .body ul a.filelink', 'recovery codes.txt');
  assert.equal(file.bytes.toString('utf8'), 'recovery codes: 1111-2222, 3333-4444\n');
  // The stored data is filled only while open.
  assert.equal(await page.evaluate(() => document.querySelector('#note details.raw code').textContent), '');
  await page.click('#note details.raw summary');
  await page.waitForFunction(() => document.querySelector('#note details.raw code').textContent !== '');
  const raw = await page.evaluate(() => document.querySelector('#note details.raw code').textContent);
  assert.match(raw, /"password": "Tr0ub4dor&3 <b>\\"x\\""/);
  assert.match(raw, /"vaultExpiry": "2027-03-01"/);
  await page.click('#note details.raw summary');
  await page.waitForFunction(() => document.querySelector('#note details.raw code').textContent === '');
  await page.click('#note table.fields button.linkish');
  assert.equal(await page.textContent('#note h2'), 'Shop persona');
});

await check('a persona, a card, an SSH key, an identity and a Wi-Fi network show their fields', async () => {
  await pick(page, 'Shop persona');
  let rows = await rowsOf(page);
  assert.match(await page.textContent('#note .nh p'), /PIN-protected in the app/);
  assert.equal(valueOf(rows, 'Name').value, 'Nora Vale');
  assert.equal(valueOf(rows, 'Email').value, 'nora.vale7@alias.example');
  assert.ok(valueOf(rows, 'PIN').secret);
  assert.equal(await reveal(page, 'PIN'), '4821');
  assert.equal(valueOf(rows, 'Address').value, 'Dayton, OH\nUS');
  assert.equal(valueOf(rows, 'Picture').value, 'pixel no. 42');

  await pick(page, 'Visa');
  rows = await rowsOf(page);
  assert.deepEqual(rows.map((r) => r.label), ['Name on card', 'Card number', 'Expires', 'Security code', 'Billing ZIP or postcode', 'Bank phone']);
  assert.equal(await reveal(page, 'Card number'), '4111 1111 1111 1111');
  assert.equal(valueOf(rows, 'Expires').value, '08/2029');
  assert.equal(await reveal(page, 'Security code'), '123');
  assert.equal(valueOf(rows, 'Bank phone').value, '+41 31 555 00 00');
  assert.equal(await page.evaluate(() => document.querySelector('#note .body h3 + p')?.textContent), 'Daily card.');

  await pick(page, 'Server key');
  rows = await rowsOf(page);
  assert.equal(valueOf(rows, 'Host').value, 'box.example.com');
  assert.equal(valueOf(rows, 'Public key').value, 'ssh-ed25519 AAAAC3Nza lena@laptop');
  assert.equal(await reveal(page, 'Private key'), 'PRIVATE-KEY-LINE-1\nPRIVATE-KEY-LINE-2');
  assert.equal(await reveal(page, 'Passphrase'), 'correct horse');

  await pick(page, 'Passport');
  rows = await rowsOf(page);
  assert.equal(valueOf(rows, 'Name').value, 'Lena Berg');
  assert.equal(valueOf(rows, 'Date of birth').value, '1988-02-03');
  assert.equal(await reveal(page, 'Passport number'), 'X1234567');
  assert.equal(await reveal(page, 'Social security or national ID number'), '756.1234.5678.97');
  assert.equal(valueOf(rows, 'Address').value, 'Seeweg 2\nThun, 3600\nSwitzerland');

  await pick(page, 'Home Wi-Fi');
  rows = await rowsOf(page);
  assert.equal(valueOf(rows, 'Network name').value, 'Berghaus');
  assert.equal(await reveal(page, 'Password'), 'edelweiss-2026');
  assert.equal(valueOf(rows, 'Security').value, 'WPA');
});

await check('a bookmark, a contact with its photo, a journal entry and an event', async () => {
  await pick(page, 'Lake webcam');
  let rows = await rowsOf(page);
  assert.deepEqual(rows.map((r) => [r.label, r.value]), [['Website', 'https://example.com/webcam']]);

  await pick(page, 'Mara Keller');
  rows = await rowsOf(page);
  assert.ok(valueOf(rows, 'Photo').photo);
  assert.equal(await page.evaluate(async () => { const i = document.querySelector('#note img.photo'); await i.decode(); return i.naturalWidth; }), 1);
  assert.equal(valueOf(rows, 'Name').value, 'Mara Keller');
  assert.equal(valueOf(rows, 'Phone (mobile)').value, '+41 79 555 01 23');
  assert.equal(valueOf(rows, 'Email (work)').value, 'mara@example.com');
  assert.equal(valueOf(rows, 'Address (home)').value, 'Dorfstrasse 1\n3718 Kandersteg\nBE\nSwitzerland');
  assert.equal(valueOf(rows, 'Website (homepage)').value, 'https://example.com/mara');
  assert.equal(valueOf(rows, 'Date (birthday)').value, '1990-04-12');
  assert.ok(valueOf(rows, 'Hut (Door code)').secret);
  assert.equal(await reveal(page, 'Hut (Door code)'), '4411');
  assert.ok(!rows.some((r) => /photo bytes|uid/i.test(r.label)), 'bookkeeping stays out of the table');

  await pick(page, 'Monday');
  assert.match(await page.textContent('#note .nh p'), /^Journal entry · /);
  rows = await rowsOf(page);
  assert.deepEqual(rows.map((r) => [r.label, r.value]), [['Mood', '4'], ['Sleep', '7.5'], ['Steps', '8123']]);

  await pick(page, 'Hut dinner');
  rows = await rowsOf(page);
  assert.deepEqual(rows.map((r) => [r.label, r.value]), [['Start', '2026-12-20T18:00:00.000Z'], ['End', '2026-12-20T20:00:00.000Z']]);
});

await check('the plain ZIP preserves every byte, JSON includes trash and Markdown omits it', async () => {
  const zip = await download(page, '#save-zip');
  assert.equal(zip.name, 'w24-decrypted.zip');
  assert.ok(zip.bytes.equals(readFileSync(fx('w24.plain.zip'))), 'the saved zip differs from the one the app sealed');
  const json = JSON.parse((await download(page, '#save-json')).bytes.toString('utf8'));
  assert.equal(json.version, 3);
  assert.equal(json.notes.length, 16);
  assert.equal(json.folders.length, 3);
  const login = json.notes.find((n) => n.title === 'Mail');
  assert.equal(JSON.parse(login.body).password, 'Tr0ub4dor&3 <b>"x"');
  assert.equal(login.trackers.login.fields[0].value, 'ZX-9981-QQ');
  assert.equal(json.notes.find((n) => n.title === 'Old draft').trashed, 1);
  const markdown = await download(page, '#save-md');
  assert.equal(markdown.name, 'w24-decrypted.md');
  const md = markdown.bytes.toString('utf8');
  assert.match(md, /^# Trip plan\n/);
  assert.match(md, /\*\*Password:\*\* Tr0ub4dor&3 <b>"x"/);
  assert.match(md, /\*\*Recovery code:\*\* ZX-9981-QQ/);
  assert.match(md, /\*\*Start:\*\* 2026-12-20T18:00:00\.000Z/, 'the saved values of a plain item are in the Markdown save');
  assert.match(md, /\*\*Mood:\*\* 4/);
  assert.ok(!md.includes('# Old draft'), 'the trash stays out of the Markdown save');
});

await check('Close clears the page and lets the pictures go', async () => {
  const blobSrc = await page.evaluate(() => { for (const b of document.querySelectorAll('#list button.row')) if (b.querySelector('.t').textContent.includes('Trip plan')) b.click(); return document.querySelector('#note .body img').src; });
  await page.click('#close');
  const got = await page.evaluate(() => ({ open: !document.getElementById('open').hidden, vault: document.getElementById('vault').hidden, phrase: document.getElementById('phrase').value, note: document.getElementById('note').innerHTML, list: document.getElementById('list').innerHTML, file: document.getElementById('file').files.length, tags: document.getElementById('tags').innerHTML, kinds: document.getElementById('kind').options.length, count: document.getElementById('count').textContent, q: document.getElementById('q').value }));
  assert.deepEqual(got, { open: true, vault: true, phrase: '', note: '', list: '', file: 0, tags: '', kinds: 0, count: '', q: '' });
  const left = await page.evaluate(() => window.__decrypted.map((bytes) => ({ size: bytes.length, wiped: bytes.every((b) => b === 0) })));
  assert.ok(left.filter((bytes) => bytes.size).length > 10, 'the decrypted backup and the files in it are being watched');
  assert.equal(left.filter((bytes) => !bytes.wiped).length, 0, 'decrypted bytes are still in memory after Close');
  // The saves let their own address go a few seconds after the click.
  await page.waitForFunction(() => window.__liveUrls.size === 0, null, { timeout: 8000 }).catch(() => {});
  assert.deepEqual(await page.evaluate(() => [...window.__liveUrls]), [], 'addresses the page made are still live after Close');
  // Firefox keeps a drawn picture in its picture cache under the old address, so the reload check is for the others.
  if (browserName !== 'firefox') {
    expectRevoked = true;
    const stillThere = await page.evaluate((src) => new Promise((done) => { const i = new Image(); i.onload = () => done(true); i.onerror = () => done(false); i.src = src; }), blobSrc);
    await page.waitForTimeout(100);
    expectRevoked = false;
    assert.equal(stillThere, false, 'a picture address still works after Close');
  }
});

await check('a notes backup says what it does not hold, and shows placeholders for pictures and files', async () => {
  const r = await attempt(page, fx('w24.pnbackup'), w24);
  assert.ok(r.opened, r.status);
  assert.match(await page.textContent('#notice'), /Text only\. Open a full backup \(\.pnbackupz\) to view attachments\./);
  assert.equal(await page.locator('#save-zip').evaluate((element) => element.hidden), true);
  await pick(page, 'Trip plan');
  const body = await page.textContent('#note .body');
  assert.match(body, /\[picture: Lake, not in a notes backup\]/);
  assert.match(body, /\[file: Trip plan \(final\)\.txt, not in a notes backup\]/);
  assert.match(body, /\[picture: Scan, not in a notes backup\]/);
  assert.match(await page.textContent('#note .nh p'), /in Travel \/ Alps \/ lakes/);
  await pick(page, 'Mara Keller');
  assert.equal(valueOf(await rowsOf(page), 'Photo').value, 'A picture, not in a notes backup');
  await pick(page, 'Mail');
  assert.match(await page.textContent('#note .body ul'), /recovery codes\.txt \(37 B\) \[not in a notes backup\]/);
});
await page.close();

// ---- backups the app would not write: old, odd and hostile -------------------

const crafted = writeCrafted(path.join(os.tmpdir(), `pn-opener-crafted-${process.pid}`), w24);
const safety = (p) => p.evaluate(() => ({
  pwned: window.__pwned,
  handlers: [...document.querySelectorAll('#note *, #list *')].filter((e) => [...e.attributes].some((a) => a.name.startsWith('on'))).map((e) => e.outerHTML.slice(0, 200)),
  links: [...document.querySelectorAll('#note .body a')].map((a) => ({ href: a.getAttribute('href'), names: [...a.attributes].map((x) => x.name).sort().join(' '), text: a.textContent, inner: a.querySelectorAll('a').length })),
  marks: /[\uE000\uE001]/.test(document.getElementById('note').innerHTML),
  text: document.querySelector('#note .body').textContent,
}));

const odd = await fresh();
await check('the hand-made notes backup opens: flags spelled true count, a kind named like a built-in is only a name', async () => {
  const r = await attempt(odd, crafted.odd, w24);
  assert.ok(r.opened, r.status);
  assert.match(r.summary, /10 items, 1 in trash/);
  const rows = () => odd.evaluate(() => [...document.querySelectorAll('#list button.row')].map((b) => [b.querySelector('.t').textContent.replace(/^★ /, ''), b.querySelector('.m').textContent]));
  let list = await rows();
  assert.equal(list[0][0], 'Starred with true', 'the starred item leads');
  assert.match(list[0][1], /archived · PIN$/);
  assert.ok(!list.some(([t]) => t === 'Flagged with true'), 'an item trashed with "true" is in the live list');
  assert.match(list.find(([t]) => t === 'Odd kind')[1], /^Constructor · /);
  assert.ok((await odd.evaluate(() => [...document.getElementById('kind').options].map((o) => o.textContent))).includes('Constructor (1)'));
  await odd.check('#trash');
  list = await rows();
  assert.deepEqual(list.map(([t]) => t), ['Flagged with true']);
  await odd.uncheck('#trash');
  await pick(odd, 'Starred with true');
  assert.match(await odd.textContent('#note .nh p'), /read-only · PIN-protected in the app · archived$/);
});

await check('a link cannot carry a held piece into an address: no handler, no nested link, no stray mark', async () => {
  await pick(odd, 'Marks');
  const got = await safety(odd);
  assert.equal(got.pwned, undefined);
  assert.deepEqual(got.handlers, []);
  assert.equal(got.marks, false, 'a private mark is left in the page');
  assert.deepEqual(got.links.map((l) => l.href), ['https://x.example/', 'https://evil.example/onmouseover=window.__pwned=2//', 'https://evil.example/onfocus=window.__pwned=2//', 'https://pics.example/p.png', 'https://z.example/']);
  for (const l of got.links) { assert.equal(l.names, 'href rel target'); assert.equal(l.inner, 0); }
  assert.equal(got.links[3].text, 'shot one two');
  // A link whose address holds code is shown as typed; the plain start of the address is still a link, and stops at the code.
  assert.match(got.text, /\[label\]\(https:\/\/z\.example\/code\)/);
  assert.match(got.text, /typed marks 0 end/);
});

await check('headings keep a # that belongs to the text, and a table keeps a row of dashes that is data', async () => {
  await pick(odd, 'Headings');
  assert.deepEqual(await odd.evaluate(() => ['h1', 'h2', 'h3', 'h4'].map((h) => document.querySelector('#note .body ' + h)?.textContent)), ['Learning C#', 'Closed', 'C# and F#', '']);
  await pick(odd, 'Tables');
  const tables = await odd.evaluate(() => [...document.querySelectorAll('#note .body table.md')].map((t) => ({ head: [...t.querySelectorAll('th')].map((c) => c.textContent), rows: [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.cells].map((c) => c.textContent)) })));
  assert.deepEqual(tables, [{ head: ['Item', 'Count'], rows: [['-', '-'], ['apples', '3']] }, { head: [], rows: [['a', 'b'], ['c', 'd']] }]);
});

await check('wide tables scroll within the note and every column is reachable by keyboard', async () => {
  await odd.setViewportSize({ width: 390, height: 800 });
  await pick(odd, 'Wide table');
  const table = odd.locator('#note .tbl[role="region"][tabindex="0"]');
  await table.waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(await odd.locator('#note .md td').last().innerText(), 'Last column');
  assert.ok(await table.evaluate(el => el.scrollWidth > el.clientWidth && el.closest('#note').scrollWidth <= el.closest('#note').clientWidth + 1));
  await table.focus();
  await odd.keyboard.press('ArrowRight');
  await odd.waitForFunction(() => document.querySelector('#note .tbl').scrollLeft > 0, null, { timeout: 3000 });
  assert.ok(await table.evaluate(el => {
    el.scrollLeft = el.scrollWidth;
    return el.querySelector('td:last-child').getBoundingClientRect().right <= el.getBoundingClientRect().right + 1;
  }));
  await odd.setViewportSize({ width: 1280, height: 800 });
});

await check('a vault item with an empty or unknown body still shows its custom fields, and keeps the unknown text behind Stored data', async () => {
  await pick(odd, 'Empty login');
  let rows = await rowsOf(odd);
  assert.deepEqual(rows.map((r) => [r.label, r.secret]), [['Backup code', true], ['Expires', false]]);
  assert.ok(!(await odd.innerHTML('#note')).includes('ODD-7781'));
  assert.equal(await reveal(odd, 'Backup code'), 'ODD-7781');

  await pick(odd, 'Old-style login');
  assert.ok(!(await odd.innerHTML('#note')).includes('hunter2-legacy'), 'the unknown text of a vault item is in the page before it is asked for');
  assert.match(await odd.textContent('#note .body'), /not in the form this page knows/);
  await odd.click('#note details.raw summary');
  await odd.waitForFunction(() => document.querySelector('#note details.raw code').textContent !== '');
  assert.match(await odd.textContent('#note details.raw code'), /hunter2-legacy/);

  await pick(odd, 'Plain bookmark');
  assert.equal(await odd.getAttribute('#note .body a[target=_blank]', 'href'), 'https://example.com/plain');
});

await check('what the app keeps beside an item that this page has no name for is listed, hidden until Show', async () => {
  await pick(odd, 'Login of the future');
  const rows = await rowsOf(odd);
  assert.deepEqual(rows.map((r) => [r.label, r.secret]), [['Username', false], ['Password', true], ['To string', true], ['Constructor', true], ['Future key', true], ['Nested', true], ['Card', true]]);
  const html = await odd.innerHTML('#note');
  for (const secret of ['proto-name-1', 'proto-name-2', 'future-secret-42', 'foreign-99']) assert.ok(!html.includes(secret), `${secret} is in the page before Show`);
  assert.equal(await reveal(odd, 'To string'), 'proto-name-1');
  assert.equal(await reveal(odd, 'Constructor'), 'proto-name-2');
  assert.equal(await reveal(odd, 'Future key'), 'future-secret-42');
  assert.match(await reveal(odd, 'Card'), /foreign-99/);
  const md = (await download(odd, '#save-md')).bytes.toString('utf8');
  assert.match(md, /\*\*Backup code:\*\* ODD-7781/, 'the custom field of the empty login is in the Markdown save');
  assert.match(md, /user lena \/ pass hunter2-legacy/);
  assert.match(md, /\*\*Future key:\*\* future-secret-42/);
});

await check('Close empties the search, the kinds and the tags too', async () => {
  await odd.fill('#q', 'apples');
  await odd.click('#tags [data-tag="fruit"]');
  assert.equal(await odd.evaluate(() => document.querySelectorAll('#list button.row').length), 1);
  await odd.click('#close');
  assert.deepEqual(await odd.evaluate(() => ({ tags: document.getElementById('tags').innerHTML, kinds: document.getElementById('kind').options.length, count: document.getElementById('count').textContent, q: document.getElementById('q').value, trash: document.getElementById('trash').checked })), { tags: '', kinds: 0, count: '', q: '', trash: false });
  const r = await attempt(odd, fx('w12.pnbackup'), w12);
  assert.ok(r.opened, r.status);
  assert.equal(await odd.evaluate(() => document.querySelectorAll('#list button.row').length), 15);
});

await check('the browser is left holding no text that a pattern matched', async () => {
  // RegExp.input and its relatives keep the whole text of the last match. They are read in the same task as each step,
  // because the test driver uses patterns of its own.
  const p = await fresh();
  await p.evaluate(() => {
    window.__held = () => ['input', 'lastMatch', 'lastParen', 'leftContext', 'rightContext', '$1', '$2', '$3', '$4', '$5', '$6', '$7', '$8', '$9'].map((k) => RegExp[k]).join('');
    window.__open = () => new Promise((done) => {
      document.getElementById('go').click();
      const timer = setInterval(() => {
        if (document.getElementById('go').disabled) return;
        clearInterval(timer);
        done(window.__held());
      }, 5);
    });
    window.__close = () => { document.getElementById('close').click(); return window.__held(); };
  });
  const type = async (file, phrase) => {
    await p.setInputFiles('#file', file);
    await p.click('#phrase');
    await p.keyboard.type(phrase);
  };
  await type(fx('w24.pnbackup'), w24);
  assert.equal(await p.evaluate(() => {
    const phrase = document.getElementById('phrase');
    phrase.value = '';
    phrase.dispatchEvent(new InputEvent('input', { bubbles: true }));
    return window.__held();
  }), '', 'after a phrase is typed and deleted');
  await type(fx('w24.pnbackup'), w12);
  assert.equal(await p.evaluate(() => window.__open()), '', 'after a phrase that does not open the file');
  assert.match(await p.textContent('#status'), /does not open this file/);
  await p.fill('#phrase', '');
  await type(fx('w24.pnbackup'), 'one two');
  assert.equal(await p.evaluate(() => window.__open()), '', 'after a phrase that cannot be right');
  await p.fill('#phrase', '');
  await type(crafted.unknown, w24);
  assert.equal(await p.evaluate(() => window.__open()), '', 'after a file the page cannot read opens');
  assert.equal(await p.evaluate(() => window.__close()), '', 'after Close on a file the page cannot read');
  await type(fx('w24.pnbackup'), w24);
  assert.equal(await p.evaluate(() => window.__open()), '', 'after a backup opens');
  const login = await p.evaluate(() => {
    [...document.querySelectorAll('#list button.row')].find((b) => b.querySelector('.t').textContent === 'Mail').click();
    return window.__held();
  });
  assert.ok(login.length > 0, 'opening a login matches some of its text, or the next check proves nothing');
  assert.equal(await p.evaluate(() => window.__close()), '', 'after Close on a login');
  await p.close();
});

await check('undo and redo after Close bring back neither a phrase nor a search', async () => {
  const p = await fresh();
  const typeOver = async (field, text) => {
    await p.focus(field);
    await p.keyboard.press('ControlOrMeta+a');
    await p.keyboard.type(text);
  };
  await p.setInputFiles('#file', fx('w24.pnbackup'));
  await typeOver('#phrase', w12);
  await typeOver('#phrase', w24);
  await p.click('#go');
  await p.locator('#list button.row').first().waitFor();
  await typeOver('#q', 'secret');
  await typeOver('#q', 'Mail');
  await p.click('#close');
  for (const field of ['#phrase', '#q']) {
    await p.evaluate((id) => document.querySelector(id).focus(), field);
    for (const key of ['ControlOrMeta+z', 'ControlOrMeta+Shift+z']) {
      for (let i = 0; i < 12; i++) {
        await p.keyboard.press(key);
        assert.deepEqual([await p.inputValue('#phrase'), await p.inputValue('#q')], ['', ''], `${key} in ${field}`);
      }
    }
  }
  await p.close();
});

await check('a file name that carries the page\'s own marks cannot break out of its place', async () => {
  await odd.click('#close');
  const r = await attempt(odd, crafted.marked, w24);
  assert.ok(r.opened, r.status);
  await pick(odd, 'Marked name');
  const got = await safety(odd);
  assert.equal(got.pwned, undefined);
  assert.deepEqual(got.handlers, []);
  assert.equal(got.marks, false);
  assert.deepEqual(got.links.map((l) => l.names), ['href rel target', 'class download href']);
  assert.equal(await odd.getAttribute('#note .body a.filelink', 'download'), 'evil0.txt');
  assert.equal((await download(odd, '#note .body a.filelink')).bytes.toString('utf8'), 'plain');
});
await odd.close();

// ---- backups with parts missing or broken ----

const sparse = await fresh();
const typeOfFile = (p, name) => p.evaluate((n) => window.__urlTypes[[...document.querySelectorAll('#note .body a.filelink')].find((a) => a.textContent === n).href], name);
await check('items with almost nothing filled in are listed and drawn, and folders in a loop do not hang the page', async () => {
  const r = await attempt(sparse, crafted.sparseJson, w24);
  assert.ok(r.opened, r.status);
  assert.match(r.summary, /5 items/);
  const titles = await sparse.locator('#list .t').allTextContents();
  assert.deepEqual(titles.sort(), ['(untitled)', 'Broken login', 'Forms', 'In a loop', 'Sketch']);
  await pick(sparse, '(untitled)');
  assert.match(await sparse.textContent('#note .nh p'), /^Note · /);
  await pick(sparse, 'In a loop');
  assert.match(await sparse.textContent('#note .nh p'), /^Note · in .*Two \/ One · /);
  assert.equal(await sparse.textContent('#note .body'), 'Found.');
  await pick(sparse, 'Sketch');
  assert.match(await sparse.textContent('#note .body'), /This is a drawing\. .*this page cannot draw it, and keeps it whole/);
  await pick(sparse, 'Broken login');
  assert.ok(!(await sparse.innerHTML('#note')).includes('cut-off-77'), 'text that may be a password is shown before it is asked for');
  assert.match(await sparse.textContent('#note .body'), /not in the form this page knows/);
  const saved = await download(sparse, '#save-json');
  assert.deepEqual(JSON.parse(saved.bytes.toString('utf8')), sparseJson);
  const md = (await download(sparse, '#save-md')).bytes.toString('utf8');
  for (const text of ['Found.', '"strokes":[1,2]', 'cut-off-77', '4. four']) assert.ok(md.replace(/\s/g, '').includes(text.replace(/\s/g, '')), `${text} is not in the Markdown save`);
});

await check('lists, tables, addresses and pictures in less common forms', async () => {
  await pick(sparse, 'Forms');
  const got = await sparse.evaluate(() => {
    const body = document.querySelector('#note .body');
    return {
      start: body.querySelector('ol').getAttribute('start'),
      items: [...body.querySelectorAll('ol > li')].map((li) => li.firstChild.textContent),
      inner: body.querySelector('ol li ul li').textContent,
      cells: [...body.querySelectorAll('table.md th, table.md td')].map((c) => c.textContent),
      links: [...body.querySelectorAll('a')].map((a) => a.getAttribute('href')),
      images: [...body.querySelectorAll('img')].map((i) => i.alt),
      text: body.textContent,
    };
  });
  assert.deepEqual([got.start, got.items, got.inner], ['3', ['three', 'four', 'five'], 'inner']);
  assert.deepEqual(got.cells, ['a | b', 'c', '1', '2']);
  assert.deepEqual(got.links, ['https://auto.example/x', 'https://pics.example/q.png']);
  assert.deepEqual(got.images, ['dot'], 'only plain picture types are drawn from an address in the text');
  assert.match(got.text, /and closed, gone, /);
  assert.match(got.text, /\[picture: draw\]/);
  assert.match(got.text, /bad \(%E0%A4%A\) \[file: lost, not in a notes backup\]/);
  await sparse.click('#close');
});

await check('a full backup with an unreadable manifest and bare note files still shows every note', async () => {
  const r = await attempt(sparse, crafted.sparseZip, w24);
  assert.ok(r.opened, r.status);
  assert.match(r.summary, /4 items/);
  await pick(sparse, 'bare');
  assert.equal(await sparse.textContent('#note .body'), 'Only text, no front matter.');
  await pick(sparse, 'open-end');
  assert.match(await sparse.textContent('#note .body'), /Never closed[\s\S]*Still all here\./);
  await pick(sparse, 'Plain title: with a colon');
  assert.match(await sparse.textContent('#note .nh p'), /in Work\/home \/ Back\\slash · .*read-only/);
  assert.equal(await sparse.innerHTML('#note .body p'), 'Line one<br>Line two');
  assert.equal(valueOf(await rowsOf(sparse), 'Place').value, '(-47.5, 8)');
  assert.ok((await download(sparse, '#save-zip')).bytes.equals(Buffer.from(sparseZip)));
});

await check('a saved web page or drawing is handed over as plain bytes, so a browser does not open it as a page', async () => {
  await pick(sparse, 'links');
  assert.equal(await sparse.locator('#note .body img').getAttribute('alt'), 'draw');
  assert.ok(await sparse.locator('#note .body video').count() === 1);
  assert.match(await sparse.textContent('#note .body'), /\[file: none, not in this backup\]/);
  for (const name of ['page.html', 'draw.svg']) assert.equal(await typeOfFile(sparse, name), 'application/octet-stream', name);
  await sparse.click('#close');

  // The type and the file name come from the manifest here. The first type is only nearly a picture's.
  const r = await attempt(sparse, crafted.oddFilesZip, w24);
  assert.ok(r.opened, r.status);
  await pick(sparse, 'files');
  assert.deepEqual(await sparse.locator('#note .body p').allTextContents(), ['f1 (35 B)', '[file: f2, not in this backup]', '[file: f3, not in this backup]', '[file: f4, not in this backup]', 'f5 (62 B)', 'f6 (7 B)']);
  for (const name of ['f1', 'f5', 'f6']) assert.equal(await typeOfFile(sparse, name), 'application/octet-stream', name);
  assert.equal((await download(sparse, '#note .body a.filelink[download="draw.svg"]')).bytes.toString('utf8'), drawing);
  assert.equal(await sparse.evaluate(() => window.__pwned), undefined);
  await sparse.click('#close');
});

await check('a list in place of a backup, and half a zip, open with nothing listed and can be saved as they are', async () => {
  let r = await attempt(sparse, crafted.list, w24);
  assert.ok(r.opened, r.status);
  assert.match(await sparse.textContent('#notice'), /cannot read the format inside/);
  assert.equal(await sparse.locator('#list button.row').count(), 0);
  let raw = await download(sparse, '#save-raw');
  assert.deepEqual([raw.name, raw.bytes.toString('utf8')], ['list-decrypted.json', '[1,2]']);
  await sparse.click('#close');
  r = await attempt(sparse, crafted.halfZip, w24);
  assert.ok(r.opened, r.status);
  assert.match(await sparse.textContent('#notice'), /cannot read the format inside/);
  assert.equal(await sparse.locator('#list button.row').count(), 0);
  raw = await download(sparse, '#save-raw');
  assert.equal(raw.name, 'half-decrypted.zip');
  assert.ok(raw.bytes.equals(Buffer.from(sparseZip.slice(0, 400))));
});
await sparse.close();

// ---- backups from a later version of the app, as far as that can be guessed ----

const later = await fresh();
await check('a notes backup with a higher format number, an unknown kind and unknown keys opens, and its save loses nothing', async () => {
  const r = await attempt(later, crafted.futureJson, w24);
  assert.ok(r.opened, r.status);
  assert.match(await later.textContent('#notice'), /format version 4\. The opener was tested with version 3/);
  const meta = await later.evaluate(() => Object.fromEntries([...document.querySelectorAll('#list button.row')].map((b) => [b.querySelector('.t').textContent, b.querySelector('.m').textContent])));
  assert.match(meta['Hologram item'], /^Hologram · /);
  await pick(later, 'Hologram item');
  assert.match(await later.textContent('#note .body'), /"beam":"blue","power":7/);
  const preserved = (await download(later, '#save-json')).bytes;
  assert.deepEqual(JSON.parse(preserved.toString('utf8')), futureJson);
  assert.ok(preserved.equals(Buffer.from(JSON.stringify(futureJson))));
  await later.click('#close');
});

await check('a full backup with a higher format number and files in unknown places opens, lists them, and its plain zip is whole', async () => {
  const r = await attempt(later, crafted.futureZip, w24);
  assert.ok(r.opened, r.status);
  assert.match(r.summary, /1 item/);
  const notice = await later.textContent('#notice');
  assert.match(notice, /format version 3\. The opener was tested with version 2/);
  assert.deepEqual(await later.evaluate(() => [...document.querySelectorAll('#notice a.filelink')].map((a) => a.textContent)), ['notes/moved.md', 'tasks.db', 'sketches/a.bin']);
  const db = await download(later, '#notice a.filelink:nth-of-type(1) >> nth=1');
  assert.equal(db.bytes.toString('utf8'), 'a database this page does not know');
  assert.ok((await download(later, '#save-zip')).bytes.equals(Buffer.from(futureZip)));
  await later.click('#close');
});

await check('a backup the phrase opens but this page cannot read is not turned away: it says so and saves what was decrypted', async () => {
  let r = await attempt(later, crafted.noNotesZip, w24);
  assert.ok(r.opened, r.status);
  const unlisted = async id => {
    const summary = await later.textContent('#summary');
    assert.match(summary, /items unavailable/);
    assert.doesNotMatch(summary, /0 items/);
    assert.ok(await later.isVisible('#unlisted'));
    assert.ok(await later.isHidden('#q'));
    assert.ok(await later.isHidden('#list'));
    assert.doesNotMatch(await later.textContent('#note'), /No items/);
    const formats = await later.locator('#exports .options button:not([hidden])').evaluateAll(nodes => nodes.map(n => n.id));
    assert.deepEqual(formats, [id]);
  };
  await unlisted('save-zip');
  assert.match(await later.textContent('#notice'), /Your phrase opened the file.*found no items.*Save the plain ZIP/s);
  assert.ok((await download(later, '#save-zip')).bytes.equals(Buffer.from(noNotesZip)));
  await later.click('#close');

  r = await attempt(later, crafted.noNotesJson, w24);
  assert.ok(r.opened, r.status);
  assert.match(await later.textContent('#notice'), /Your phrase opened the file.*found no items.*Save decrypted JSON/s);
  await unlisted('save-json');
  assert.ok((await download(later, '#save-json')).bytes.equals(noNotesJson), 'Preserve every byte, including long IDs');
  await later.click('#close');

  r = await attempt(later, crafted.unknown, w24);
  assert.ok(r.opened, r.status);
  assert.match(r.summary, /decrypted, 306 B/);
  await unlisted('save-raw');
  assert.match(await later.textContent('#notice'), /Your phrase opened the file.*cannot read the format inside.*Save the decrypted file/s);
  assert.deepEqual(await later.evaluate(() => ['save-zip', 'save-json', 'save-md', 'save-raw'].map((id) => document.getElementById(id).hidden)), [true, true, true, false]);
  const raw = await download(later, '#save-raw');
  assert.equal(raw.name, 'unknown-decrypted.bin');
  assert.ok(raw.bytes.equals(unknownBytes));
  // The wrong phrase is still the wrong phrase.
  await later.click('#close');
  r = await attempt(later, crafted.unknown, w12);
  assert.equal(r.opened, false);
  assert.match(r.status, /does not open this file/);
  assert.match(r.status, /newer format/);
});
await later.close();

await check('text built to stall or crash the page does neither: every such note draws within seconds', async () => {
  const slow = await fresh();
  const limit = (what, ms, work) => Promise.race([work, new Promise((_, no) => setTimeout(() => no(new Error(`${what} took more than ${ms / 1000} s`)), ms))]);
  try {
    let at = Date.now();
    const r = await limit('opening', 15000, attempt(slow, crafted.slow, w24));
    assert.ok(r.opened, r.status);
    const opened = Date.now() - at;
    const drawn = {};
    for (const title of Object.keys(SLOW_LINES)) {
      at = Date.now();
      await limit(`drawing "${title}"`, 8000, (async () => {
        await pick(slow, title);
        // Reading a size makes the browser lay the note out now, inside the limit.
        await slow.evaluate((t) => { if (document.querySelector('#note h2').textContent !== t) throw new Error('not drawn'); return document.getElementById('note').offsetHeight; }, title);
      })());
      drawn[title] = Date.now() - at;
    }
    const slowest = Object.entries(drawn).sort((a, b) => b[1] - a[1])[0];
    console.log(`       opened in ${opened} ms; slowest note "${slowest[0]}" drew in ${slowest[1]} ms`);
    const count = (sel) => slow.evaluate((s) => document.querySelectorAll(s).length, sel);
    await pick(slow, 'heading of hashes');
    assert.equal(await slow.evaluate(() => document.querySelector('#note .body h1')?.textContent.slice(-3)), '# x');
    await pick(slow, 'stars');
    assert.equal(await count('#note .body em'), 0, 'a line of tens of thousands of pieces is drawn plain');
    assert.equal((await slow.textContent('#note .body')).length, SLOW_LINES.stars.length);
    await pick(slow, 'table cells');
    assert.equal(await count('#note .body table'), 0, 'a row thousands of cells wide is drawn plain');
    await pick(slow, 'list levels');
    assert.equal(await slow.evaluate(() => { let deepest = 0; for (const li of document.querySelectorAll('#note .body li')) { let d = 0; for (let e = li; e; e = e.parentElement) if (e.tagName === 'UL') d++; deepest = Math.max(deepest, d); } return deepest; }), 12);
    assert.equal(await count('#note .body li'), 1500, 'every item of the deep list is still there');
    await pick(slow, 'list items');
    assert.match(await slow.textContent('#note .body p.muted'), /a great many parts, so it is shown plain/);
    assert.equal(await count('#note .body li'), 0);
    assert.equal((await slow.textContent('#note .body pre')).trim(), SLOW_LINES['list items'].trim());
    await pick(slow, 'Many breaks');
    assert.match(await slow.textContent('#note .body'), /^first\s*last$/);
  } finally {
    slow.close().catch(() => {});
  }
});

// ---- keyboard, privacy and layout -----------------------------------------

await check('repeated theme requests settle on the last selection', async () => {
  const p = await fresh();
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  for (const target of ['light', 'dark']) {
    await p.locator('#theme').evaluate(b => { b.click(); b.click(); b.click(); });
    await p.waitForFunction(t => document.documentElement.dataset.theme === t, target);
    await p.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations === 1)
      .map(a => a.finished.catch(() => null))).then(() => true));
    assert.equal(await p.getAttribute('html', 'data-theme'), target);
  }
  await p.close();
});

await check('Help, theme, errors and keyboard activation work without saving state', async () => {
  const p = await fresh();
  await p.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await p.reload();
  assert.equal(await p.locator('meta[name="color-scheme"]').getAttribute('content'), 'dark');
  assert.equal(await p.locator('html').getAttribute('data-theme'), null);
  await p.focus('#help');
  await p.keyboard.press('Enter');
  await p.locator('#guide[open]').waitFor();
  assert.ok(await p.evaluate(() => document.activeElement.matches('#guide [data-dismiss]')));
  await p.keyboard.press('Escape');
  assert.ok(await p.evaluate(() => document.activeElement.id === 'help'));
  await p.click('#theme');
  assert.equal(await p.locator('html').getAttribute('data-theme'), 'light');
  assert.equal(await p.getAttribute('#theme', 'aria-label'), 'Switch to dark mode');
  await p.click('#theme');
  assert.equal(await p.locator('html').getAttribute('data-theme'), 'dark');
  await p.click('#go');
  assert.match(await p.innerText('#status'), /Choose your backup/);
  await p.setInputFiles('#file', fx('w24.pnbackupz'));
  await p.fill('#phrase', w24);
  assert.equal(await p.innerText('#status'), '');
  const busy = await p.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    window.__reads = 0;
    Blob.prototype.arrayBuffer = function () { window.__reads++; return read.call(this); };
    const press = () => document.querySelector('#phrase').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    press();
    press();
    return ['go', 'phrase', 'file'].every((id) => document.getElementById(id).disabled)
      && !document.getElementById('busy').hidden;
  });
  assert.equal(busy, true);
  await p.locator('#vault').waitFor();
  assert.equal(await p.evaluate(() => window.__reads), 1);
  assert.ok(await p.evaluate(() => document.activeElement.id === 'q'));
  assert.equal(await p.inputValue('#phrase'), '');
  await p.click('#export');
  await p.locator('#exports[open]').waitFor();
  await p.keyboard.press('Escape');
  assert.ok(await p.isHidden('#exports'));
  assert.equal(await p.locator('#list button').count(), 15);
  await p.click('#close');
  assert.ok(await p.evaluate(() => document.activeElement.id === 'file'));
  assert.equal(await p.innerText('#file-name'), '');
  await p.reload();
  assert.equal(await p.locator('html').getAttribute('data-theme'), null);
  assert.equal(await p.inputValue('#phrase'), '');
  await p.close();
});

await check('hidden fields, clipboard feedback and selected items follow the active view', async () => {
  const p = await fresh();
  assert.ok((await attempt(p, fx('w24.pnbackupz'), w24)).opened);
  // Simulate both permission outcomes without changing the system clipboard.
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async writeText(text) {
        if (window.__denied) throw new Error('unavailable');
        window.__copied = text;
      },
    } });
  });
  await pick(p, 'Mail');
  const reveal = p.locator('#note .reveal').first();
  await reveal.click();
  assert.equal(await reveal.getAttribute('aria-pressed'), 'true');
  await p.locator('.nh .copy').click();
  await p.waitForFunction(() => document.getElementById('feedback').textContent.includes('Copied'));
  await p.locator('#note details.raw summary').click();
  await p.waitForFunction(() => document.querySelector('#note details.raw code').textContent.length > 0);
  assert.ok(await p.evaluate(() => window.__copied === document.querySelector('#note details.raw code').textContent));
  await p.evaluate(() => { window.__denied = true; });
  await reveal.click();
  await p.locator('#note .reveal').first().locator('..').locator('.copy').click();
  await p.waitForFunction(() => document.getElementById('feedback').textContent.includes('Clipboard unavailable'));
  assert.match(await p.textContent('#feedback'), /Select Show/);
  assert.equal(await reveal.getAttribute('aria-pressed'), 'false');
  await p.fill('#q', 'Trip plan');
  assert.equal(await p.locator('#note .secret, #note details, #list [aria-current]').count(), 0);
  assert.equal(await p.locator('#note h2').innerText(), 'Choose an item');
  await p.fill('#q', 'definitely not in these fixtures');
  assert.equal(await p.locator('#note h2').innerText(), 'No results');
  await p.fill('#q', '');
  await p.click('#tags [data-tag="travel"]');
  assert.equal(await p.getAttribute('#tags [data-tag="travel"]', 'aria-pressed'), 'true');
  await p.check('#trash');
  assert.equal(await p.locator('#tags [data-tag="travel"]').count(), 0);
  assert.equal(await p.locator('#list button.row').count(), 1);
  assert.match(await p.innerText('#list'), /Old draft/);
  await p.click('#export');
  await p.click('#exports [data-dismiss]');
  assert.equal(await p.isChecked('#trash'), true);
  await p.click('#close');
  assert.equal(await p.textContent('#feedback'), '');
  await p.close();
});

await check('narrow and short windows keep controls in view, and Back hides revealed content', async () => {
  const p = await fresh();
  const fits = async (selector) => {
    const broken = await p.locator(selector).evaluateAll(nodes => nodes.filter(e => {
      const b = e.getBoundingClientRect();
      return b.width && (b.left < -1 || b.right > innerWidth + 1 || e.scrollWidth > e.clientWidth + 1);
    }).map(e => [e.id || e.className, e.scrollWidth, e.clientWidth]));
    assert.deepEqual(broken, []);
  };
  await p.setViewportSize({ width: 320, height: 568 });
  await fits('header, .top, #open, .opening-panel, .form-area, #go');
  await p.click('#help');
  await fits('#guide, #guide .dialog-top');
  await p.click('#guide [data-dismiss]');
  const file = { name: 'Example-'.repeat(22) + '.pnbackupz', mimeType: 'application/octet-stream', buffer: readFileSync(fx('w24.pnbackupz')) };
  assert.ok((await attempt(p, file, w24)).opened);
  await fits('header, .top, #vault, .file-bar, .backup-info, #summary, #list, .tools, #tags');
  await p.click('#backup-details');
  await fits('#details-dialog, #details-dialog .dialog-top, #facts, #facts dd');
  assert.equal(await p.locator('#facts dd').first().textContent(), file.name);
  assert.match(await p.textContent('#facts'), /15 items, 1 in trash/);
  await p.keyboard.press('Escape');
  await p.locator('#details-dialog').waitFor({ state: 'hidden' });
  assert.equal(await p.locator('#details-dialog').evaluate(d => d.open), false);
  await pick(p, 'Mail');
  await p.locator('#note .reveal').first().click();
  await fits('#note, #note .nh, #note .fields, #back');
  await p.click('#back');
  assert.equal(await p.locator('#note .secret, #note details').count(), 0);
  assert.ok(await p.evaluate(() => document.activeElement.matches('#list .row')));
  await p.setViewportSize({ width: 740, height: 320 });
  await pick(p, 'Trip plan');
  await p.click('#export');
  await fits('#exports, #exports .dialog-top, #exports button');
  await p.keyboard.press('Escape');
  await p.click('#back');
  await p.setViewportSize({ width: 1024, height: 576 });
  await pick(p, 'Mail');
  await fits('header, .top, #vault, #summary, #note, .explorer, .tools, #list');
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#note .nh').count(), 0);
  await p.setViewportSize({ width: 1218, height: 901 });
  assert.ok(await p.isVisible('#summary'));
  assert.equal(await p.isVisible('#backup-details'), false, 'The wide layout shows the full summary');
  await p.click('#close');
  await p.close();
});

await check('the page asked for nothing outside itself, and nothing was refused or thrown', async () => {
  const outside = requests.filter((u) => !u.startsWith('file:') && !u.startsWith('blob:') && !u.startsWith('data:'));
  assert.deepEqual(outside, []);
  const pageFile = pathToFileURL(pagePath).href;
  // Firefox reports no request for a page opened from disk; the others report the page itself and nothing else.
  assert.deepEqual([...new Set(requests.filter((u) => u.startsWith('file:') && u !== pageFile))], []);
  assert.deepEqual(errors, []);
});

// Optional visual QA runs after the offline checks. Playwright adds a temporary
// "body {}" stylesheet for WebKit screenshots. The application blocks that style.
if (shots && !failed.length) {
  mkdirSync(shots, { recursive: true });
  const p = await fresh();
  await p.emulateMedia({ reducedMotion: 'reduce' });
  const proof = async (name) => {
    await p.evaluate(() => document.fonts.ready.then(() => true));
    await p.screenshot({ path: path.join(shots, `${browserName}-${name}.png`), caret: 'initial' });
  };
  await proof('open');
  await p.setViewportSize({ width: 390, height: 844 });
  await proof('enter');
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.click('#theme');
  await proof('light');
  await p.click('#theme');
  assert.ok((await attempt(p, fx('w24.pnbackupz'), w24)).opened);
  await proof('list');
  for (const [title, name] of [['Trip plan', 'note'], ['Mail', 'login'], ['Mara Keller', 'dark']]) {
    await pick(p, title);
    await proof(name);
  }
  await p.click('#export');
  await proof('exports');
  await p.keyboard.press('Escape');
  await p.click('#theme');
  await proof('reader-light');
  await p.click('#close');
  assert.ok((await attempt(p, crafted.noNotesZip, w24)).opened);
  await proof('unlisted');
  await p.click('#export');
  await proof('preserve');
  await p.keyboard.press('Escape');
  await p.click('#close');
  assert.ok((await attempt(p, crafted.odd, w24)).opened);
  await p.setViewportSize({ width: 390, height: 800 });
  await pick(p, 'Wide table');
  await proof('wide-table');
  await p.click('#close');
  await p.click('#theme');
  await p.setViewportSize({ width: 390, height: 800 });
  assert.ok((await attempt(p, fx('w24.pnbackup'), w24)).opened);
  await proof('phone-list');
  await pick(p, 'Mail');
  await proof('phone');
  await p.close();
}

await browser.close();
console.log(`\n${browserName}: ${passed} passed, ${failed.length} failed`);
if (failed.length) { console.log(failed.map((f) => `  - ${f}`).join('\n')); process.exit(1); }
