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

async function lookedUp(name, html) {
  const page = path.join(work, name + '.html');
  const backup = path.join(work, 'links.pnbackup');
  const log = path.join(work, name + '-log');
  writeFileSync(page, html);
  writeFileSync(backup, seal(Buffer.from(JSON.stringify({ version: 3, exportedAt: T, notes })), phrase));
  const browser = await firefox.launch({ env: { ...process.env, MOZ_LOG: 'nsHostResolver:5', MOZ_LOG_FILE: log } });
  try {
    const tab = await browser.newPage();
    await tab.goto(pathToFileURL(page).href);
    await tab.setInputFiles('#file', backup);
    await tab.fill('#phrase', phrase);
    await tab.click('#go');
    await tab.locator('#vault').waitFor();
    const links = new Set();
    for (let i = 0; i < notes.length; i++) {
      await tab.locator('#list button.row').nth(i).click();
      for (const link of await tab.locator('#note a[href^="https:"]').all()) {
        links.add(new URL(await link.getAttribute('href')).hostname);
      }
      await tab.waitForTimeout(3000);   // Firefox holds the lookups back for a moment
    }
    assert.deepEqual([...links].sort(), [...hosts].sort(), 'Every address must be drawn as a link');
  } finally {
    await browser.close();
  }
  const text = readdirSync(work).filter((f) => f.startsWith(name + '-log')).map((f) => readFileSync(path.join(work, f), 'latin1')).join('\n');
  assert.ok(text.length, 'Firefox wrote no resolver log');
  return hosts.filter((host) => text.includes(host));
}

try {
  const html = readFileSync(reader, 'utf8');
  const [seen, control] = await Promise.all([lookedUp('page', html), lookedUp('control', html.replace(LINE, ''))]);
  assert.deepEqual(seen, [], 'Firefox looked up link hosts when their notes were opened');
  assert.ok(html.includes(LINE), 'The page must turn DNS prefetching off');
  assert.deepEqual(control, hosts, 'The control page did not leak every host, so this check could miss one');
  console.log(`[ok] firefox looked up none of ${hosts.length} link hosts; without the prefetch line it looked up ${control.length}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
