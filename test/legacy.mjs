// The first opener is kept in legacy/v1. A note could make the released v1.0.0 page run script, so this copy's
// security policy names the page's own scripts and nothing else.
//
//   node test/legacy.mjs [--browser chromium|firefox|webkit]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { seal } from './crafted.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = process.argv.indexOf('--browser');
const engine = option < 0 ? 'chromium' : process.argv[option + 1];
const old = path.join(root, 'legacy', 'v1', 'privacynotes-backup-opener.html');
const html = readFileSync(old, 'utf8');
const phrase = JSON.parse(readFileSync(path.join(root, 'test', 'fixtures', 'facts.json'), 'utf8')).phrases.w12;
const T = '2026-10-25T10:00:00.000Z';
const body = '[a](https://x.example/<https://y.example/onmouseover=window.__ran=1//>)';
const work = mkdtempSync(path.join(os.tmpdir(), 'pn-opener-legacy-'));
const browser = await { chromium, firefox, webkit }[engine].launch();

async function open(file, backup) {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.setInputFiles('#file', backup);
  await page.waitForFunction(() => document.getElementById('file-name').textContent !== '');
  await page.fill('#phrase', phrase);
  await page.click('#go');
  await page.locator('#vault').waitFor();
  return page;
}
async function hover(file) {
  const page = await open(file, backup);
  await page.locator('#list button.row').first().click();
  const link = page.locator('#note .body a').first();
  assert.ok(await link.evaluate((a) => a.hasAttribute('onmouseover')), 'The note no longer carries a handler, so this check proves nothing');
  await link.hover();
  await page.waitForTimeout(100);
  return page.evaluate(() => window.__ran);
}

const backup = path.join(work, 'note.pnbackup');
try {
  writeFileSync(backup, seal(Buffer.from(JSON.stringify({ version: 3, exportedAt: T, notes: [{ id: '1', title: 'Link', body, tags: [], createdAt: T, updatedAt: T, type: 'note' }] })), phrase));
  assert.equal(await hover(old), undefined, 'A note ran script in the old page');
  // The same page with the policy it was released with has to run it, or the check above cannot fail.
  const released = path.join(work, 'released.html');
  writeFileSync(released, html.replace(/script-src [^;]+/, "script-src 'unsafe-inline'"));
  assert.equal(await hover(released), 1, 'The released policy should let the handler run');

  // Its own scripts and styles still work, and the page says what to use instead.
  const page = await open(old, path.join(root, 'test', 'fixtures', 'w12.pnbackup'));
  assert.ok(await page.locator('#list button.row').count() > 0);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#vault')).display), 'grid');
  await page.reload();
  assert.match(await page.innerText('#open'), /Old version[\s\S]+current reader/);

  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  const hashes = (tag) => Array.from(html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g')), (m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
  assert.ok(policy.includes('script-src ' + hashes('script') + ';') && policy.includes('style-src ' + hashes('style') + ';'));
  assert.ok(html.includes('<meta http-equiv="x-dns-prefetch-control" content="off">'));
  assert.ok(readFileSync(path.join(root, 'legacy', 'v1', 'README.txt'), 'utf8').includes(createHash('sha256').update(readFileSync(old)).digest('hex')));
  console.log(`[ok] ${engine} old page opens a backup and a note cannot run script in it`);
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
