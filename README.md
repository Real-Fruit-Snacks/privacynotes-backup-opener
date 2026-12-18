# PrivacyNotes backup opener

One HTML file that opens a sealed PrivacyNotes backup (`.pnbackup` or `.pnbackupz`) with the recovery phrase, 12 or 24 words, from disk and with no connection. Unofficial and read-only. Not made or endorsed by the PrivacyNotes developers.

## Download

From [Releases](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases). Each zip holds the page and a `README.txt` that gives the page's SHA-256.

| Version | Phrase | Use it when |
| :--- | :--- | :--- |
| [2.0.0](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/tag/v2.0.0) | 12 or 24 words | Always, unless you need the old one. Built 2026-12-13 for backups of PrivacyNotes v0.992.0 and earlier. |
| [1.0.0](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/tag/v1.0.0) | 12 words (24 also open if typed plainly on one line) | You already use it, or want the page you were given before. Built 2026-10-25 against PrivacyNotes v0.696.1. |

Open the page in any modern browser, choose the backup file, type the phrase and click Open backup. The `README.txt` beside it says more.

What 2.0.0 does that 1.0.0 does not:

- Takes words pasted with their numbers or commas, the way the app's `privacynotes-recovery-phrase.txt` lists them. 1.0.0 fails on those.
- Checks each word against the BIP-39 list before trying the file, and says which word is wrong. 1.0.0 only says the file did not open.
- When the phrase does not open the file, says that a backup made before a phrase change (for example from 12 words to 24) needs the earlier phrase.
- Names its scripts and style sheet by SHA-256 in its Content-Security-Policy. 1.0.0 allows inline script. Both forbid every network request.

## The first opener

1.0.0 was built by hand and its source was not kept. The page is in [`legacy/v1/`](legacy/v1/) exactly as it was handed out, with its `README.txt`. Everything else in this repository is 2.0.0, with the source, the build and the tests.

## Layout

| Path | What it is |
| :--- | :--- |
| `src/app.js` | The page's own code, kept readable in the built file. |
| `src/lib.js` | The libraries, bundled and minified into one script: `@scure/bip39`, `@noble/hashes`, `@noble/ciphers` at the versions the app uses, and `fflate` for the zip. |
| `src/page.html`, `src/page.css` | The page and its style sheet. |
| `build.mjs` | Writes `dist/`: the page, `README.txt` with the page's SHA-256, and the zip. |
| `test/run.mjs` | Opens the built page from disk in a headless browser and runs it against the backups in `test/fixtures/` and the hand-made ones. |
| `test/crafted.mjs` | Hand-made backups the app would not write: old spellings, hostile text, text built to stall a browser, and guesses at what a later app version might write. Made fresh on each run, sealed like a real one. |
| `test/time-lines.mjs` | Times each stall case on its own, per browser. For finding a slow one. |
| `test/make-fixtures.mjs`, `test/make-fixtures.app.test.ts` | Make those backups with the app's own export code, in a checkout of the app's public source. |

## Build and test

```sh
npm install
npm run build                      # dist/privacynotes-backup-opener.html, README.txt, .zip
npm test                           # build, then the checks in Chromium
node test/run.mjs --browser firefox
node test/run.mjs --browser webkit
node test/time-lines.mjs --browser webkit   # how long each stall case takes to draw
```

The browsers come from Playwright: `npx playwright-core install chromium firefox webkit` once.

The build stamps the day it runs at the page's foot. To make the 2.0.0 release page again, byte for byte, give it that day: `node build.mjs --date 2026-12-13`. The page's SHA-256 is then the one in the release's `README.txt`.

## The test backups

`test/fixtures/` holds real backups: the same builders the app's Export and its automatic backup call, sealed with keys the app's own code derives from a 12, an 18 and a 24 word phrase (the public BIP-39 test vectors, never a real account's). The two `backup-golden-v3*` files are the app's own frozen files, which stand for every backup already on somebody's disk.

To make them again after the app's format changes:

```sh
node test/make-fixtures.mjs C:/path/to/PrivacyNotes.app/application
```

The folder to name is the one that holds `packages/web`: `application` in a clone of the public repository. Its packages must be installed (`pnpm install --frozen-lockfile --ignore-scripts --filter shared... --filter web...` is enough). The script drops one test file and one small vitest config into it, runs them, and takes both out again. The public source ships no vitest config, so the script writes the whole of it: the `@notes/shared` aliases and the build constants the web code expects.

The page is handed to people who use the released app, so it is built from the public source and nothing else: the build line at its foot names the public release the backups were made with, and the page knows no field that release does not write.

## Rules the page keeps

- No network. The page's Content-Security-Policy is `default-src 'none'` and names its two scripts and its style sheet by SHA-256, so no inline handler, no injected script and no style attribute can take effect. `build.mjs` computes the hashes; the page must keep LF line ends.
- Every piece of note text is escaped once before it becomes HTML. The few tags the renderer draws are built from escaped parts. No style attribute and no event attribute is written anywhere.
- A secret (password, key, PIN, a hidden custom field) is not in the page until Show is pressed. The stored data block is filled only while it is open.
- Nothing is dropped: a key the page has no name for is listed under its own name, and the stored data block holds the item as the app keeps it. A value it cannot name beside a vault item waits behind Show, since it may be a secret.
- A file the phrase opens is never turned away. A higher format number gives a notice. A layout the page cannot read opens with nothing listed and a button that saves what was decrypted. Only a wrong phrase, or a change to the key steps in a later app version, stops it, and the message says so.
- The marks the renderer parks its finished tags behind (U+E000, U+E001) are taken out of all text from the backup first, file names included, and no attribute value is built from text that holds one.
- Drawing has limits, so no note can stall or crash the tab: tags per line, tags per text, table columns, list depth (the constants beside `MAX_TAGS_IN_A_LINE` in `src/app.js`). Past a limit the text is shown plain. Patterns are bounded and stop at the next opening bracket. `test/crafted.mjs` holds a case for each.
- The key steps are the app's, done by the same libraries: phrase, BIP-39 seed, HKDF-SHA256 with info `privacynotes-encryption-v1`, XChaCha20-Poly1305 with the nonce in the file's first 24 bytes.

## Licence

AGPL-3.0, the same as PrivacyNotes. See [LICENSE](LICENSE).

- The two `backup-golden-v3*` test files come from the PrivacyNotes source, which is AGPL-3.0.
- The libraries the page bundles (`@scure/bip39`, `@noble/hashes`, `@noble/ciphers`, `fflate`) are MIT. Their notices are carried at the top of the page's script.
