// Serve only the download guide under its GitHub Pages path. No backup enters this test.
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright-core';

const root = fileURLToPath(new URL('../', import.meta.url));
const docs = path.join(root, 'docs');
const files = new Set(readdirSync(docs, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => path.relative(docs, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/')));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json')));
const prefix = '/' + pkg.name + '/';
const site = 'https://real-fruit-snacks.github.io' + prefix;
const repo = 'https://github.com/Real-Fruit-Snacks/' + pkg.name;
const type = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/vnd.microsoft.icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
const option = process.argv.indexOf('--browser');
const engine = option === -1 ? 'chromium' : process.argv[option + 1];
const problems = [];
assert.deepEqual([...files].filter(f => /\.html?$/i.test(f)).sort(), ['404.html', 'index.html']);
for (const file of files) {
  assert.doesNotMatch(file, /\.(?:pnbackupz?|zip|log|env|map|txt\.bak)$/i);
}
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const file = url.pathname.slice(prefix.length) || 'index.html';
  if (!url.pathname.startsWith(prefix) || !files.has(file)) {
    problems.push('Missing ' + url.pathname);
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': type[path.extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(path.join(docs, file)));
});
const browser = await { chromium, firefox, webkit }[engine].launch();
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + prefix;
  const context = await browser.newContext({ colorScheme: 'light', reducedMotion: 'reduce' });
  // The light landscape waits here until it is let through, so that the page can be measured without it.
  let askedForLight = false;
  let letLightThrough;
  const lightMayLoad = new Promise(resolve => { letLightThrough = resolve; });
  await context.route('**/*', async route => {
    const target = route.request().url();
    if (target.includes('/afterglow-light-static.webp')) {
      askedForLight = true;
      await lightMayLoad;
    }
    if (target.startsWith(url)) return route.continue();
    problems.push('Unexpected request ' + target.slice(0, 130));
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const drawn = img => page.waitForFunction(name => {
    const picture = document.querySelector(name);
    return picture.complete && picture.naturalWidth > 0 && picture.getBoundingClientRect().width > 0;
  }, img);
  await drawn('.horizon.night');
  const notFetched = () => assert.equal(askedForLight, false, 'The light landscape must not be fetched while the dark one shows');
  notFetched();
  await page.waitForLoadState('load');
  await page.evaluate(() => document.fonts.ready.then(() => true));
  // WebKit may reserve Tab for form controls unless full keyboard access is enabled.
  if (engine === 'webkit') await page.locator('.skip').focus();
  else await page.keyboard.press('Tab');
  assert.ok(await page.locator('.skip').evaluate(el => {
    const b = el.getBoundingClientRect();
    return el === document.activeElement && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === el;
  }), 'The skip link must appear above the fixed header');
  await page.keyboard.press('Enter');
  await page.waitForURL(url + '#download');
  const noEntry = async () => {
    assert.equal(await page.locator('form, input, textarea, [contenteditable], iframe, object, embed').count(), 0);
  };
  await noEntry();
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
  assert.equal(await page.getAttribute('link[rel=canonical]', 'href'), site);
  const info = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
  assert.equal(info.url, site);
  assert.equal(info.sameAs, repo);
  assert.equal(info.description, pkg.description);
  const version = info.softwareVersion;
  const archive = pkg.name + '-' + version + '.zip';
  assert.equal(info.downloadUrl, repo + '/releases/download/v' + version + '/' + archive);
  assert.equal(await page.getAttribute('#primary', 'href'), info.downloadUrl);
  // The README and the site have to send people to the same version.
  const text = file => readFileSync(path.join(root, file), 'utf8');
  assert.ok(text('README.md').includes('[Download v' + version + ' · ZIP](' + info.downloadUrl + ')'), 'README.md does not link to the ZIP of v' + version);
  const named = /(?:releases\/(?:download|tag)\/v|privacynotes-backup-opener-|(?:site\.\w+|afterglow-[\w-]+\.webp)\?v=)(\d+\.\d+\.\d+)/g;
  for (const file of ['README.md', 'docs/index.html', 'docs/404.html']) {
    const others = Array.from(text(file).matchAll(named), m => m[1]).filter(v => v !== version);
    assert.deepEqual(others, [], file + ' names another version than v' + version);
  }
  assert.equal(await page.getAttribute('meta[property="og:image"]', 'content'), site + 'assets/social-dark.png');
  assert.deepEqual(await page.evaluate(() => [...document.links].map(a => a.hash)
    .filter(h => h && !document.getElementById(h.slice(1)))), []);
  const manifest = JSON.parse(readFileSync(path.join(docs, 'site.webmanifest')));
  for (const { src } of manifest.icons) assert.ok(files.has(src), src);
  const digest = await page.locator('#digest').textContent();
  assert.match(digest, /^[0-9a-f]{64}$/);
  if (process.argv.includes('--release')) {
    assert.equal(version, pkg.version, 'docs/index.html and package.json name different versions');
    const sums = readFileSync(path.join(root, 'dist', 'SHA256SUMS.txt'), 'utf8');
    assert.equal(sums.split('\n')[0], digest + '  ' + archive, 'docs/index.html shows another checksum than the ZIP in dist');
    const bytes = readFileSync(path.join(root, 'dist', pkg.name + '.zip')).length;
    assert.ok((await page.innerText('.file-info')).includes(bytes.toLocaleString('en-US') + ' bytes'), 'docs/index.html shows another size in bytes than the ZIP in dist');
    assert.ok((await page.innerText('.release')).includes(Math.round(bytes / 1024) + ' KiB'), 'docs/index.html shows another size in KiB than the ZIP in dist');
    const built = readFileSync(path.join(root, 'dist', pkg.name + '.html'), 'utf8').match(/built (\d{4}-\d\d-\d\d)\./)[1];
    const [, reproduce] = text('CONTRIBUTING.md').match(/## Reproduce (v[\s\S]+?)\n## /);
    assert.ok(reproduce.startsWith('v' + version + '\n') && reproduce.includes('node build.mjs --date ' + built + '\n') &&
      reproduce.includes('/releases/download/v' + version + '/SHA256SUMS.txt'), 'CONTRIBUTING.md does not say how to reproduce v' + version);
  }

  // The light landscape is fetched when it is first shown. Its place is kept until it arrives.
  const heroLayout = () => page.evaluate(() => [...document.querySelectorAll('.hero, .hero *, .trust')].map(el => {
    const b = el.getBoundingClientRect();
    return [el.id || el.getAttribute('class') || el.localName, b.x, b.y, b.width, b.height].join(' ');
  }));
  notFetched();
  await page.click('#theme');
  for (let i = 0; i < 100 && !askedForLight; i++) await page.waitForTimeout(50);
  assert.ok(askedForLight, 'Switching to light must fetch its landscape');
  const beforePicture = await heroLayout();
  letLightThrough();
  await drawn('.horizon.day');
  assert.deepEqual(await heroLayout(), beforePicture, 'The light landscape must not move anything when it arrives');
  await page.click('#theme');

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const target of ['light', 'dark']) {
    await page.locator('#theme').evaluate(b => { b.click(); b.click(); b.click(); });
    await page.waitForFunction(t => document.documentElement.dataset.theme === t, target);
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations === 1)
      .map(a => a.finished.catch(() => null))).then(() => true));
    assert.equal(await page.getAttribute('html', 'data-theme'), target);
    assert.equal(await page.getAttribute('meta[name="color-scheme"]', 'content'), target);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });

  for (const light of [false, true]) {
    if (light) {
      await page.click('#theme');
      await page.reload();
      assert.equal(await page.getAttribute('html', 'data-theme'), 'light');
      await drawn('.horizon.day');
    }
    for (const width of [320, 390, 768, 769, 1024, 1218, 1798]) {
      await page.setViewportSize({ width, height: 820 });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const broken = await page.evaluate(() => {
        const checks = '#scroll, .mast, .hero-copy, .actions, .trust, .section, .checksum, #digest, .questions, footer, .links';
        return [...document.querySelectorAll(checks)].filter(el => el.scrollWidth > el.clientWidth + 1)
          .map(el => el.id || el.className || el.localName);
      });
      assert.deepEqual(broken, [], 'Overflow at ' + width + 'px: ' + broken);
    }
    await page.locator('#primary').hover();
    await page.locator('#primary').focus();
    await page.waitForTimeout(300);
    const contrast = await page.locator('#primary').evaluate(el => {
      const luminance = (color) => color.match(/[\d.]+/g).slice(0, 3).map(v => Number(v) / 255)
        .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
        .reduce((total, v, i) => total + v * [.2126, .7152, .0722][i], 0);
      const style = getComputedStyle(el);
      const [a, b] = [luminance(style.color), luminance(style.backgroundColor)].sort((x, y) => y - x);
      return (a + .05) / (b + .05);
    });
    assert.ok(contrast >= 4.5, 'Download label contrast ' + contrast);
  }
  await page.locator('.actions a[href="#verify"]').click();
  await page.waitForURL(url + '#verify');
  await page.locator('#verify summary').focus();
  await page.keyboard.press('Enter');
  await page.locator('.instructions').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.instructions pre').count(), 3);
  for (const command of await page.locator('.instructions pre').allTextContents()) assert.ok(command.endsWith(archive));
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: {
    async writeText(text) {
      if (window.denied) throw new Error('unavailable');
      window.copied = text;
    },
  } }));
  const checksumLayout = () => page.evaluate(() =>
    [...document.querySelectorAll('#copy, #digest, .file-info, #help')].map(el =>
      [el.offsetTop, el.offsetLeft, el.offsetWidth, el.offsetHeight]));
  const beforeCopy = await checksumLayout();
  await page.click('#copy');
  await page.waitForFunction(() => !!window.copied);
  assert.deepEqual(await checksumLayout(), beforeCopy, 'Copy feedback should keep the checksum in place');
  assert.equal(await page.evaluate(() => window.copied), digest);
  await page.evaluate(() => { window.denied = true; });
  await page.click('#copy');
  await page.locator('#copy-state[data-failed]').waitFor();
  assert.deepEqual(await checksumLayout(), beforeCopy, 'Manual copy should keep the checksum in place');
  assert.equal(await page.evaluate(() => getSelection().toString().replace(/\s/g, '')), digest);
  await page.setViewportSize({ width: 320, height: 640 });
  for (const summary of await page.locator('#help summary').all()) await summary.click();
  assert.equal(await page.locator('#help details[open]').count(), 4);
  assert.ok(await page.locator('#scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await noEntry();
  await page.goto(url + '404.html');
  await noEntry();
  assert.equal(await page.locator('.actions a').evaluate(a => a.href), url);
  assert.deepEqual(problems, []);
  console.log('[ok] ' + engine + ' download-only site, local assets, layout, contrast and verification controls');
} finally {
  server.close();
  await browser.close();
}
