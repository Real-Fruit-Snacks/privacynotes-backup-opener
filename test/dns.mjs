// A browser may look up the hosts of a note's links before anyone clicks them, which tells the network's name
// server which sites a vault holds. A content security policy does not cover that, and the request checks in
// run.mjs do not see it. This reads Firefox's own resolver log while every note of a made-up backup is opened.
//
//   node test/dns.mjs [--page <other .html>]
//
// The same page with its prefetch line removed has to leak the hosts. Otherwise the log proves nothing.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { firefox } from 'playwright-core';
import { seal } from './crafted.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const option = process.argv.indexOf('--page');
const reader = path.resolve(option < 0 ? path.join(root, 'dist', 'unpacked', 'privacynotes-backup-opener.html') : process.argv[option + 1]);
const phrase = JSON.parse(readFileSync(path.join(root, 'test', 'fixtures', 'facts.json'), 'utf8')).phrases.w24;
const LINE = '<meta http-equiv="x-dns-prefetch-control" content="off">\n';

// Reserved names that no server answers for, one for each way an address becomes a link.
const T = '2026-12-01T10:00:00.000Z';
const item = (title, body, type = 'note') => ({ id: 'id-' + title, title, body, tags: [], createdAt: T, updatedAt: T, type });
const hosts = ['named', 'plain', 'angle', 'bookmark', 'login'].map((name) => `pn-${name}-link.invalid`);
const [named, plain, angle, bookmark, login] = hosts;
const notes = [
  item('Text', `[a](https://${named}/x)\n\nhttps://${plain}/x\n\n<https://${angle}/x>`),
  item('Bookmark', `https://${bookmark}/x`, 'link'),
  item('Login', JSON.stringify({ username: 'u', password: 'p', url: `https://${login}/x`, totp: '', notes: '' }), 'login'),
];
const work = mkdtempSync(path.join(os.tmpdir(), 'pn-opener-dns-'));

const backup = path.join(work, 'links.pnbackup');
const browsers = [];

async function open(name, html) {
  const page = path.join(work, name + '.html');
  writeFileSync(page, html);
  // "sync" has Firefox write each line out at once.
  const browser = await firefox.launch({ env: { ...process.env, MOZ_LOG: 'sync,nsHostResolver:5', MOZ_LOG_FILE: path.join(work, name + '-log') } });
  browsers.push(browser);
  const tab = await browser.newPage();
  await tab.goto(pathToFileURL(page).href);
  await tab.setInputFiles('#file', backup);
  await tab.fill('#phrase', phrase);
  await tab.click('#go');
  await tab.locator('#list button.row').first().waitFor();
  return tab;
}
/** The hosts drawn as links once note `i` is open. */
async function show(tab, i) {
  await tab.locator('#list button.row').nth(i).click();
  const links = await tab.locator('#note a[href^="https:"]').all();
  return Promise.all(links.map(async (link) => new URL(await link.getAttribute('href')).hostname));
}
function lookedUp(name) {
  const text = readdirSync(work).filter((f) => f.startsWith(name + '-log')).map((f) => readFileSync(path.join(work, f), 'latin1')).join('\n');
  return hosts.filter((host) => text.includes(host));
}

try {
  writeFileSync(backup, seal(Buffer.from(JSON.stringify({ version: 3, exportedAt: T, notes })), phrase));
  const html = readFileSync(reader, 'utf8');
  const [page, control] = await Promise.all([open('page', html), open('control', html.replace(LINE, ''))]);
  const drawn = [];
  for (let i = 0; i < notes.length; i++) {
    const [links] = await Promise.all([show(page, i), show(control, i)]);
    drawn.push(...links);
    // Firefox holds lookups back for a moment, longer on a busy machine. Once the control page has made its own,
    // the page under test has had the same time, and gets a little more.
    for (let tries = 0; tries < 150 && !links.every((host) => lookedUp('control').includes(host)); tries++) await control.waitForTimeout(200);
    await page.waitForTimeout(1500);
  }
  assert.deepEqual(drawn.sort(), [...hosts].sort(), 'Every address must be drawn as a link');
  assert.deepEqual(lookedUp('control'), hosts, 'The control page did not leak every host, so this check could miss one');
  assert.deepEqual(lookedUp('page'), [], 'Firefox looked up link hosts when their notes were opened');
  assert.ok(html.includes(LINE), 'The page must turn DNS prefetching off');
  console.log(`[ok] firefox looked up none of ${hosts.length} link hosts; without the prefetch line it looked up all of them`);
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  rmSync(work, { recursive: true, force: true });
}
