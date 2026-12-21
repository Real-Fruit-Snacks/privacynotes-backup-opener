// Exercise the installed reader offline with the public fictional 12-word fixture.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';

const option = process.argv.indexOf('--browser');
const engine = option < 0 ? 'chromium' : process.argv[option + 1];
const sample = fileURLToPath(new URL('fixtures/w12.pnbackup', import.meta.url));
const facts = JSON.parse(readFileSync(new URL('fixtures/facts.json', import.meta.url)));
const url = new URL('../dist/unpacked/privacynotes-backup-opener.html', import.meta.url).href;
const browser = await { chromium, firefox, webkit }[engine].launch();
const opening = '.opening-panel, .scene, .picker, #visibility:not([hidden]), #phrase, .action, #go';
const reading = '.top, .file-bar, #export, #q, .filters, #kind, .trash, .count-line, #list';

// Compare in each scroll region's coordinates. Focusing a control can scroll it into view.
const boxes = (page, selectors) => page.locator(selectors).evaluateAll(nodes =>
  nodes.map(node => {
    const box = node.getBoundingClientRect();
    const y = box.top + (node.closest('#open, aside')?.scrollTop ?? 0);
    return [node.id || node.className, box.left, y, box.width, box.height];
  }));

async function check(page, selectors, before, action) {
  // Leave the button so its temporary hover lift isn't counted as a layout shift.
  await page.mouse.move(0, 0);
  const after = await boxes(page, selectors);
  assert.equal(after.length, before.length, action);
  for (const [i, [name, ...values]] of after.entries()) {
    assert.equal(name, before[i][0], action);
    assert.ok(values[2] > 0 && values[3] > 0, name + ' disappeared after ' + action);
    assert.ok(values.every((v, j) => Math.abs(v - before[i][j + 1]) <= .51),
      name + ' moved after ' + action + ' at ' + page.viewportSize().width + 'px');
  }
}

try {
  const sizes = [[1200, 800, 16], [840, 680, 24], [667, 375, 16], [390, 844, 24], [320, 560, 32]];
  for (const [width, height, fontSize] of sizes) {
    const page = await browser.newPage({ viewport: { width, height }, offline: true, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.evaluate(async size => {
      document.documentElement.style.fontSize = size + 'px';
      await document.fonts.ready;
    }, fontSize);
    const initial = await boxes(page, opening);
    const checkForm = label => check(page, opening, initial, label);
    const fits = async selectors => {
      const clipped = await page.locator(selectors).evaluateAll(nodes =>
        nodes.filter(n => n.scrollHeight > n.clientHeight + 2).map(n => n.id));
      assert.deepEqual(clipped, [], 'Clipped guidance at ' + width + 'px');
    };
    await fits('#phrase, #phrase-help');
    await page.click('#theme');
    await checkForm('theme');
    await page.click('#go');
    await checkForm('missing file');
    await fits('#status, #retry, #response');
    const retry = await boxes(page, '#retry');
    await page.locator('#file').setInputFiles({
      name: 'Fictional copy '.repeat(10) + '.pnbackup',
      mimeType: 'application/octet-stream', buffer: readFileSync(sample),
    });
    await checkForm('long filename');
    await page.click('#go');
    await checkForm('empty phrase');
    await fits('#status, #retry, #response');
    await check(page, '#retry', retry, 'switching the retry action');
    await page.locator('#file').setInputFiles(sample);
    await page.fill('#phrase', facts.phrases.w12);
    await fits('#phrase-hint');
    if (await page.isVisible('#visibility')) {
      await page.click('#visibility');
      await checkForm('show words');
      await page.click('#visibility');
      await checkForm('hide words');
    }
    await page.click('#go');
    await page.locator('#vault').waitFor({ state: 'visible' });
    await fits('#notice');
    assert.equal(await page.getAttribute('#q', 'placeholder'), 'Search');
    assert.equal(await page.getAttribute('#q', 'aria-label'), 'Search titles, text and tags');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'q');
    const opened = await boxes(page, reading);
    const checkReader = label => check(page, reading, opened, label);
    for (const value of await page.locator('#kind option').evaluateAll(nodes => nodes.map(n => n.value))) {
      await page.selectOption('#kind', value);
      await checkReader('changing kind');
    }
    await page.selectOption('#kind', { index: 0 });
    await page.click('#trash');
    await checkReader('trash');
    await page.click('#trash');
    await page.fill('#q', 'No matching fictional entry');
    await checkReader('empty results');
    await page.fill('#q', '');
    // A long record must not shrink the Back button on a single-pane display.
    const detail = '.reader, #back, #note';
    let firstRecord;
    for (const row of (await page.locator('#list button.row').all()).slice(0, 2)) {
      await row.click();
      if (!await page.isVisible('#back')) break;
      firstRecord ??= await boxes(page, detail);
      await check(page, detail, firstRecord, 'switching records');
      await page.click('#back');
    }
    await page.click('#tags [data-tag="travel"]');
    await checkReader('tag filter');
    await page.click('#export');
    await page.locator('#exports[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#exports').waitFor({ state: 'hidden' });
    await checkReader('dismissing export');
    assert.deepEqual(errors, []);
    await page.close();
    console.log('[ok]', engine, width + 'x' + height, fontSize + 'px reader controls');
  }
} finally {
  await browser.close();
}
