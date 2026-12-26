# Build and test the offline reader

Use a separate checkout and the fictional backups under `test/fixtures/`.
Do not submit personal backups, exported records, recovery phrases or screenshots of real data.
Follow the [private reporting guidance](https://github.com/Real-Fruit-Snacks/.github/blob/main/SECURITY.md) for security concerns.

## Reproduce v2.1.2

Start from the `v2.1.2` tag with Node.js 24 and npm. Run these commands from the repository root.
Installing build dependencies and browser binaries requires a connection. The reader works offline.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node build.mjs --date 2026-12-25
node test/package.mjs
```

The build writes `privacynotes-backup-opener.html`, `README.txt` and a ZIP containing those two files to `dist/`.
The package check unpacks the archive into `dist/unpacked/` and verifies its contents.
Compare the hashes it prints to [the release checksums](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/download/v2.1.2/SHA256SUMS.txt).
The release adds the version to the ZIP filename without changing its bytes.
Running `npm run build` without a date uses the current local date.

## Release a version

1. Set the version with `npm version <version> --no-git-tag-version`. Build with today’s date and run `node test/package.mjs`. It prints the ZIP’s checksum and its size in KiB and bytes.
2. Replace the old version wherever `README.md`, `docs/index.html` and `docs/404.html` name it. In `docs/index.html`, also replace the ZIP checksum and both sizes.
3. In this file, put the new version and build date under “Reproduce”, and add the previous version to “Earlier releases”.
4. Run `node test/site.mjs --release`. It fails while the README, the site, the “Reproduce” section and the built ZIP disagree. Commit on the same day, because CI builds with the commit’s date.
5. Push a `v` tag on that commit. [release.yml](.github/workflows/release.yml) builds the ZIP again, runs the browser tests, compares it to the download site and records where it was built. It then drafts a release.
6. Write the notes and publish the draft. Then push `main`, so that the site and the README never link to a ZIP that is not there yet.

Anyone can check the origin of a ZIP from such a release with the GitHub CLI.

```sh
gh attestation verify privacynotes-backup-opener-<version>.zip --repo Real-Fruit-Snacks/privacynotes-backup-opener
```

## Browser tests

```sh
node node_modules/playwright-core/cli.js install chromium firefox webkit
node test/run.mjs --browser chromium --page dist/unpacked/privacynotes-backup-opener.html
node test/run.mjs --browser firefox --page dist/unpacked/privacynotes-backup-opener.html
node test/run.mjs --browser webkit --page dist/unpacked/privacynotes-backup-opener.html
node test/layout.mjs --browser chromium
node test/legacy.mjs --browser chromium
node test/dns.mjs
node test/site.mjs --browser chromium --release
```

On Linux, add `--with-deps` after `install` if the browser needs system packages.
For a quick development check, `npm test` rebuilds the reader and tests it with Chromium.
`node test/time-lines.mjs --browser webkit` measures individual rendering cases.
`node test/dns.mjs` reads Firefox’s resolver log to check that opening a note does not look up the hosts of its links.
Run the layout and site checks with `--browser firefox` and `--browser webkit` to cover all three engines.
`npm run lint` looks for mistakes such as unused or undeclared names. [biome.json](biome.json) lists its rules.

## Artwork

The build uses the checked-in artwork. To verify it, place an [RFS v3.3.2 checkout](https://github.com/Real-Fruit-Snacks/rfs-brand/tree/a33b4b7862eb52ff3a6c88f0c0e42a31d8debe6b) at `../rfs-brand` and use a Python virtual environment.

```sh
python -m pip install -r tools/requirements.txt
python tools/artwork.py ../rfs-brand --check
```

Omit `--check` to redraw the two landscapes, README covers, stills and social card from the RFS artwork and `docs/assets/journal.svg`. The reader uses the landscapes as SVG. The download site shows them as still WebP images, because drawing the SVG takes a phone several seconds.

## Where to make changes

- `src/page.html`, `src/page.css` and `src/app.js` define the local reader. `src/lib.js` imports its libraries.
- `build.mjs` embeds the libraries, application, local fonts, icons and artwork. Keep line endings as LF. The content security policy identifies both scripts and the style sheet by their SHA-256 hashes.
- `docs/` is the public download site. Keep the reader, backups, fixtures and any input for recovery words out of that directory. Keep the versioned download link, ZIP digest and file size in sync for each release.
- `test/crafted.mjs` covers unusual data, missing files, formatting limits and later layouts. Unknown fields in a vault entry may contain private values. Keep them out of the document until requested.
- The text renderer escapes user content and limits markup, table columns and list depth. Plain text is the fallback when a limit is reached. Check that links and filenames stay inside the intended element.

## Test data and compatibility

The fixtures use public test vectors and fictional data. The `backup-golden-v3*` pairs are fixed examples from PrivacyNotes. Preserve them when refreshing the other examples.
The reader recognizes version 3 notes backups and version 2 full backups. The build takes the tested PrivacyNotes version from `test/fixtures/facts.json`.

To refresh generated fixtures when a format changes, use a disposable checkout of the public PrivacyNotes source.
Install its workspace dependencies in `application/` with `pnpm install --frozen-lockfile --ignore-scripts --filter shared... --filter web...`.
From the opener checkout, run the following command with the path to the directory that contains `packages/web`.

```sh
node test/make-fixtures.mjs /path/to/PrivacyNotes.app/application
```

The generator creates a temporary Vitest configuration and test in that checkout, runs the app's export code, then removes the temporary files.
Review changes to the fictional data and expected outputs before committing.

## Earlier releases

In Firefox, v2.0.0, v2.1.0 and v2.1.1 look up the hosts of a note’s links as soon as the note is opened. Use v2.1.2 or later to read a backup.

- [v2.1.1](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/tag/v2.1.1) steadied the layout and refreshed the artwork. Rebuild from its own tag with `node build.mjs --date 2026-12-20`.
- [v2.1.0](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/tag/v2.1.0) introduced the journal and the download guide. Rebuild from its own tag with `node build.mjs --date 2026-12-18`.
- [v2.0.0](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/tag/v2.0.0) added numbered pastes, word checks and a hash-based content security policy. Rebuild from its own tag with `node build.mjs --date 2026-12-13`.
- [v1.0.0](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/tag/v1.0.0) was assembled by hand. Do not use that download: a note can make its page run script. The copy in [legacy/v1](legacy/v1/) has the original scripts, a stricter content security policy that blocks this and a notice. The tag keeps the original files.

## Credits

The opener and original PrivacyNotes test fixtures use [AGPL-3.0-only](LICENSE).
The file includes the MIT notices for the bundled Noble, Scure and fflate libraries.
The journal and product icon use [RFS](https://github.com/Real-Fruit-Snacks/rfs-brand) artwork and interface assets.
Albert Sans, Big Shoulders Stencil and Azeret Mono use the [SIL Open Font License](docs/assets/fonts/OFL.txt).
