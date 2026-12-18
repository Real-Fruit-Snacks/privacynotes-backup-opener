// Makes test/fixtures/ with the app's own export code.
//
//   node test/make-fixtures.mjs <checkout> [--out <folder>]
//
// <checkout> is the folder that holds `packages/web`, with its packages
// installed (`pnpm install`): the `application` folder of a clone of the
// public source, or the root of a development checkout. The backups in
// test/fixtures/ are made from the public source, so that what the page is
// tested against is what the released app writes.
//
// It copies make-fixtures.app.test.ts into the checkout's tests/ folder, runs
// it with the checkout's vitest, and takes it out again whether the run passed
// or not. It also copies the checkout's frozen golden .pnbackup, the file that
// stands for every backup already on somebody's disk.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const checkout = process.argv[2];
if (!checkout || !existsSync(path.join(checkout, 'packages', 'web', 'src', 'export.ts'))) {
  console.error('Give the folder that holds packages/web: node test/make-fixtures.mjs <checkout> [--out <folder>]');
  process.exit(2);
}
const outArg = process.argv.indexOf('--out');
const out = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(here, 'fixtures'));
mkdirSync(out, { recursive: true });
const tests = path.join(checkout, 'tests');
const dropped = path.join(tests, 'zzOpenerFixtures.test.ts');
if (existsSync(dropped)) {
  console.error(`${dropped} is already there. Remove it first.`);
  process.exit(2);
}

const config = path.join(checkout, 'vitest.opener-fixtures.config.mts');
const run = "test: { ...test, include: ['tests/zzOpenerFixtures.test.ts'], pool: 'forks', silent: false }";
let configText;
if (existsSync(path.join(checkout, 'vitest.config.mts'))) {
  // A development checkout. Its own config sorts every test file into a
  // project by a path it builds with the system's separator, which on Windows
  // matches nothing. This one keeps its aliases and setup and names the one file.
  configText = `import base from './vitest.config.mts';
const { projects: _projects, sequence: _sequence, ...test } = base.test ?? {};
export default { ...base, ${run} };
`;
} else {
  // The public source carries no tests and no test config. This one resolves
  // the shared package to its source, by the entries its package.json names,
  // and gives the build-time constants the web build's value.
  const shared = JSON.parse(readFileSync(path.join(checkout, 'packages', 'shared', 'package.json'), 'utf8'));
  const alias = Object.entries(shared.exports ?? {})
    .map(([name, entry]) => [`@notes/shared${name.slice(1)}`, String(entry.import ?? entry).replace(/^\.\/dist\//, 'packages/shared/src/').replace(/\.js$/, '.ts')])
    // The longer names first: an alias matches by prefix.
    .sort((a, b) => b[0].length - a[0].length);
  configText = `import { resolve } from 'node:path';
const test = {};
export default {
  define: {
    __PN_BUILD_PLATFORM__: '""',
    __PN_ENABLE_PHONE_AUTOFILL__: 'false',
    __PN_ENABLE_HEALTH_SYNC__: 'false',
    __PN_EXCALIDRAW_ASSET_PATH__: '"/excalidraw/"',
    __PN_LATEST_RELEASE__: JSON.stringify({ version: '0.0', date: '2026-01-01', title: '' }),
  },
  resolve: { alias: [
${alias.map(([find, file]) => `    { find: ${JSON.stringify(find)}, replacement: resolve(import.meta.dirname, ${JSON.stringify(file)}) },`).join('\n')}
  ] },
  ${run},
};
`;
}

const madeTestsFolder = !existsSync(tests);
mkdirSync(tests, { recursive: true });
copyFileSync(path.join(here, 'make-fixtures.app.test.ts'), dropped);
writeFileSync(config, configText);
let status = 1;
try {
  const vitest = spawnSync('pnpm', ['exec', 'vitest', 'run', '--config', 'vitest.opener-fixtures.config.mts'], {
    cwd: checkout,
    env: { ...process.env, PN_OPENER_FIXTURES: out },
    stdio: 'inherit',
    shell: true,
  });
  status = vitest.status ?? 1;
} finally {
  rmSync(dropped, { force: true });
  rmSync(config, { force: true });
  // Only a folder this run made, and only when nothing else is in it.
  if (madeTestsFolder) { try { rmdirSync(tests); } catch { /* something else is in it: left alone */ } }
}
if (status !== 0) process.exit(status);

for (const name of ['backup-golden-v3.pnbackup', 'backup-golden-v3.expected.json', 'backup-golden-v3-app.pnbackup', 'backup-golden-v3-app.expected.json']) {
  copyFileSync(path.join(checkout, 'tools', 'fixtures', name), path.join(out, name));
}
// The app's version is the one its own version file names.
const versionFile = readFileSync(path.join(checkout, 'packages', 'web', 'src', 'version.ts'), 'utf8');
const version = `v${(/VERSION = '([0-9.]+)'/.exec(versionFile) ?? [])[1] ?? 'unknown'}`;
const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
const facts = JSON.parse(readFileSync(path.join(out, 'facts.json'), 'utf8'));
writeFileSync(path.join(out, 'facts.json'), `${JSON.stringify({ ...facts, madeWith: { version, commit: head } }, null, 2)}\n`);
console.log(`Fixtures written to ${out} with the app at ${version} (${head}).`);
