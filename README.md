# PrivacyNotes Backup Opener

Open PrivacyNotes backups offline with your recovery phrase

<a href="https://real-fruit-snacks.github.io/privacynotes-backup-opener/">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/assets/cover-dark.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/cover-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cover-dark.svg">
    <img src="docs/assets/cover-light.svg" width="100%" alt="A steel-bound journal with an orange bookmark and a keyhole above the Afterglow lake. Open a PrivacyNotes backup offline.">
  </picture>
</a>

[Download v2.1.2 · ZIP](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/download/v2.1.2/privacynotes-backup-opener-2.1.2.zip) · [Verify the download](https://real-fruit-snacks.github.io/privacynotes-backup-opener/#verify)

An unofficial, read-only backup viewer. PrivacyNotes does not make or endorse this tool.

## Open a backup

1. Download the ZIP, check its SHA-256 and extract it on a trusted device.
2. Open `privacynotes-backup-opener.html` in a desktop browser. The address should start with `file://`.
3. Choose your backup and enter the recovery phrase you had when you made it.
4. Select **Open backup**. You can use the reader without an internet connection.

**Only enter your phrase in the verified local file.** Never post a backup, phrase or export in an issue.

## What you can do

- Read notes and vault items from `.pnbackup` files.
- View pictures, listen to audio and save attachments from a full `.pnbackupz`.
- Search by title, text or tag. Switch to **Trash only** to check deleted items.
- Save JSON or Markdown, or extract a full backup as a plain ZIP.

**Exports are unencrypted.** They can include hidden passwords, even when you filter the list.
Keep the original encrypted backup. Closing the reader clears the view and leaves saved files and clipboard contents alone.

## Documentation

- [File formats, recovery phrases and export options](https://real-fruit-snacks.github.io/privacynotes-backup-opener/#formats)
- [Build, test and reproduce the release](CONTRIBUTING.md)
- [Earlier versions and release notes](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases)
- [Issues and support](https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/issues) · [Report a security concern](https://github.com/Real-Fruit-Snacks/.github/blob/main/SECURITY.md)

## License

You can use, modify and share the opener under the [GNU AGPL v3.0](LICENSE).
The standalone file includes the library and font licenses. See [credits](CONTRIBUTING.md#credits) for sources.
