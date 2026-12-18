// The libraries the page needs, bundled into one script by build.mjs.
// These are the same packages, at the same versions, that the app derives its
// keys with (packages/shared/package.json), so the key steps are the app's
// own code and not a second copy of them.
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { unzipSync } from 'fflate';

globalThis.__pnLib = { mnemonicToSeedSync, validateMnemonic, wordlist, hkdf, sha256, xchacha20poly1305, unzipSync };
