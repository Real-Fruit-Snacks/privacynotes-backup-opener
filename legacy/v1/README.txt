PrivacyNotes backup opener (unofficial, read-only)

OLD VERSION, kept for reference. Use the current reader for your backups:
https://github.com/Real-Fruit-Snacks/privacynotes-backup-opener/releases/latest

The page released as v1.0.0 can run script hidden in a note. If you have a copy of it, stop using it.
In this copy the Content-Security-Policy names the page's own scripts and style sheet, so nothing else runs.
It also tells Firefox not to look up the hosts of links. The page's scripts are the original ones.

1. Keep privacynotes-backup-opener.html somewhere safe (a USB stick, your laptop).
2. Open it in any modern browser. It works from disk, with no internet.
3. Choose your .pnbackup file (Settings > Import & Export in the app), type your 12 words, click Open backup.

It never sends anything anywhere: the page's own Content-Security-Policy forbids every network request.
Reads both encrypted backups: .pnbackup (notes, format version 3) and .pnbackupz (the full backup, with pictures, audio and files shown inline or as downloads).
Key path is the same as the app's: BIP-39 seed -> HKDF-SHA256 ("privacynotes-encryption-v1") -> XChaCha20-Poly1305,
see packages/shared/src/crypto.ts and backup.ts in the PrivacyNotes repository.

SHA-256 of privacynotes-backup-opener.html: 772437c4bcb1ab482c68cd2208663fb04558f0c83d1f1ae8a63964bc8e8a5bc9
SHA-256 of the page as released in v1.0.0:  2388715382d47cd892b4dddd294df73503cf470f80c43f3555296c1d0396edd1
Built 2026-10-25 against PrivacyNotes v0.696.1.
