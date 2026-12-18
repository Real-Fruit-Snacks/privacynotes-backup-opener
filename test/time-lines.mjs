// Times how long the page takes to draw each line built to stall it (see
// SLOW_LINES in crafted.mjs), one note per line, and the forced layout with it.
//
//   node test/time-lines.mjs [--browser chromium|firefox|webkit]
import { chromium, firefox, webkit } from 'playwright-core';
import { strToU8 } from 'fflate';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SLOW_LINES, seal } from './crafted.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const browserName = arg('browser', 'chromium');
const { w24 } = JSON.parse(readFileSync(path.join(here, 'fixtures', 'facts.json'), 'utf8')).phrases;
const T = '2026-12-01T10:00:00.000Z';
const notes = Object.entries(SLOW_LINES).map(([title, body], i) => ({ id: `n${i}`, title, body, tags: [], createdAt: T, updatedAt: T, type: 'note' }));
const dir = path.join(os.tmpdir(), `pn-opener-time-${process.pid}`);
mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'lines.pnbackup');
writeFileSync(file, seal(strToU8(JSON.stringify({ version: 3, exportedAt: T, notes })), w24));

const browser = await { chromium, firefox, webkit }[browserName].launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(pathToFileURL(path.join(here, '..', 'dist', 'privacynotes-backup-opener.html')).href);
await page.setInputFiles('#file', file);
await page.fill('#phrase', w24);
await page.click('#go');
await page.waitForSelector('#vault:not([hidden])');
let worst = 0;
for (const title of Object.keys(SLOW_LINES)) {
  const ms = await page.evaluate((t) => {
    const at = performance.now();
    for (const b of document.querySelectorAll('#list button.row')) if (b.querySelector('.t').textContent === t) b.click();
    void document.getElementById('note').offsetHeight;
    return Math.round(performance.now() - at);
  }, title);
  worst = Math.max(worst, ms);
  console.log(`${String(ms).padStart(7)} ms  ${title} (${SLOW_LINES[title].length} characters)`);
}
await browser.close();
console.log(`${browserName}: slowest ${worst} ms`);
