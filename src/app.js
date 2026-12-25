// PrivacyNotes backup opener. Read-only. Nothing leaves this page: the
// Content-Security-Policy in the head forbids every network request and lets
// only this script and the library script before it run. The page also tells the
// browser not to look up the hosts of links ahead of a click.
//
// Key steps, the app's own for a phrase of any length (12 or 24 words):
//   phrase -> BIP-39 seed (PBKDF2-SHA512, 2048 rounds, salt "mnemonic")
//          -> HKDF-SHA256, no salt, info "privacynotes-encryption-v1", 32 bytes
// File:
//   .pnbackup  = [24-byte nonce][XChaCha20-Poly1305 ciphertext of JSON]
//                JSON = { version: 3, exportedAt, notes: [...], folders?: [...] }
//   .pnbackupz = [24-byte nonce][XChaCha20-Poly1305 ciphertext of a zip]
//                zip = manifest.json, one .md per item with front matter,
//                      images/ audio/ video/ docs/ files/
(() => {
  'use strict';
  const lib = window.__pnLib;
  const $ = (id) => document.getElementById(id);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  /** A lookup table with no inherited names, so a key such as "constructor" finds nothing. */
  const table = (o) => Object.assign(Object.create(null), o);

  // The two marks the Markdown renderer parks its finished tags behind (see
  // there). Text from the backup has them taken out before it is drawn.
  const M0 = '\uE000';
  const M1 = '\uE001';
  const MARKS = /[\uE000\uE001]/g;
  const HELD = /\uE000(\d+)\uE001/g;
  const unmark = (s) => String(s ?? '').replace(MARKS, '');
  const hasMark = (s) => s.includes(M0) || s.includes(M1);

  // RegExp.input and its relatives keep the whole text the last pattern matched, which can be the phrase or a login with
  // its password. An empty match takes its place.
  const forgetMatch = () => { /^/.test(''); };

  // Emptying a field leaves its undo history: in WebKit, undo and redo brought the whole phrase back, even after Close.
  // A new field has no history. Their listeners are on the elements around them, because the fields get replaced.
  function renewField(id) {
    const field = $(id).cloneNode();
    field.value = '';
    $(id).replaceWith(field);
  }

  // ---- the recovery phrase ------------------------------------------------

  const WORDS = new Set(lib ? lib.wordlist : []);
  // The app makes 12 or 24 words and takes any valid BIP-39 length at sign-in.
  const LENGTHS = [12, 15, 18, 21, 24];

  /** The words of what was typed or pasted: any case, any spacing, with or without numbering. */
  function readWords(text) {
    return String(text).normalize('NFKD').toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean);
  }

  /** True when one letter is changed, added or dropped, or two neighbours have changed places. */
  function oneSlipApart(a, b) {
    if (a === b) return false;
    if (a.length === b.length) {
      const diff = [];
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
      return diff.length === 1 || (diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]);
    }
    const [short, long] = a.length < b.length ? [a, b] : [b, a];
    if (long.length - short.length !== 1) return false;
    let i = 0;
    while (i < short.length && short[i] === long[i]) i++;
    return short.slice(i) === long.slice(i + 1);
  }

  function nearWords(word) {
    const out = lib.wordlist.filter((w) => oneSlipApart(word, w)).slice(0, 3);
    if (out.length || word.length < 4) return out;
    return lib.wordlist.filter((w) => w.startsWith(word.slice(0, 4))).slice(0, 3);
  }

  /** What is wrong with the phrase, in words a person can act on, or '' when it is a valid phrase. */
  function phraseProblem(words) {
    if (!words.length) return 'Type your recovery phrase first.';
    const unknown = [];
    words.forEach((w, i) => { if (!WORDS.has(w)) unknown.push({ w, at: i + 1 }); });
    if (unknown.length) {
      const lines = unknown.slice(0, 4).map(({ w, at }) => {
        if ($('phrase').classList.contains('masked')) return 'Word ' + at + ' is not in the word list. Show your phrase to check the spelling.';
        const near = nearWords(w);
        return 'Word ' + at + ', "' + w + '", is not in the word list.' + (near.length ? ' Did you mean ' + near.map((n) => '"' + n + '"').join(' or ') + '?' : '');
      });
      if (unknown.length > 4) lines.push('And ' + (unknown.length - 4) + ' more.');
      return lines.join('\n');
    }
    if (!LENGTHS.includes(words.length)) return 'Use 12, 15, 18, 21 or 24 words. This phrase has ' + words.length + '.';
    if (!lib.validateMnemonic(words.join(' '), lib.wordlist)) return 'Every word is a real one, but together they are not a valid phrase. One word is probably wrong, or two have changed places.';
    return '';
  }

  /** The line under the phrase box while typing. */
  function phraseHint() {
    if (!lib) return;
    const raw = $('phrase').value;
    const words = readWords(raw);
    const hint = $('phrase-hint');
    hint.className = 'muted';
    if (!words.length) { hint.textContent = ''; return; }
    // The last word may still be half typed.
    const finished = /[a-z]$/i.test(raw) ? words.slice(0, -1) : words;
    const bad = [];
    finished.forEach((w, i) => { if (!WORDS.has(w)) bad.push(i + 1); });
    let text = words.length + (words.length === 1 ? ' word' : ' words');
    if (bad.length) {
      text += '. Not in the word list: word ' + bad.slice(0, 6).join(', ') + (bad.length > 6 ? ' and more' : '') + '.';
      hint.className = 'bad';
    } else if (LENGTHS.includes(words.length) && WORDS.has(words[words.length - 1])) {
      if (lib.validateMnemonic(words.join(' '), lib.wordlist)) text += '. A valid phrase.';
      else if (words.length === 24) text += '. Not a valid phrase yet: check each word and the order.';
      else if (words.length === 12) text += '. Not a valid 12-word phrase. Keep typing if yours has 24.';
      else text += '.';
    } else {
      text += '.';
    }
    hint.textContent = text;
  }

  function keyFromWords(words) {
    const seed = lib.mnemonicToSeedSync(words.join(' '));
    try {
      return lib.hkdf(lib.sha256, seed, undefined, enc.encode('privacynotes-encryption-v1'), 32);
    } finally {
      seed.fill(0);
    }
  }

  // ---- opening the file ---------------------------------------------------

  const WRONG_PHRASE = 'This phrase does not open this file. If you replaced your phrase, use the earlier one. If the words match, the file may be damaged or use a newer format. See Help for compatible versions.';

  function unseal(bytes, key) {
    if (bytes.length < 41) throw new Error('This file is too small to be a backup.');
    try {
      return lib.xchacha20poly1305(key, bytes.slice(0, 24)).decrypt(bytes.subarray(24));
    } catch {
      throw new Error(WRONG_PHRASE);
    }
  }

  function folderPathOf(folders, id) {
    const parts = [];
    let f = folders.get(id);
    for (let guard = 0; f && guard < 40; guard++) { parts.unshift(String(f.name ?? '')); f = folders.get(f.parentId); }
    return parts;
  }

  const FLAGS = ['starred', 'trashed', 'locked', 'pinProtected', 'archived'];

  /** One note, whatever it came from, in the shape the page draws. */
  function tidyNote(n, folderPath) {
    const trackers = isObject(n.trackers) ? n.trackers : undefined;
    const place = trackers && isObject(trackers.location) && Number.isFinite(trackers.location.lat) && Number.isFinite(trackers.location.lng) ? trackers.location : null;
    const out = {
      ...n,
      id: String(n.id ?? ''),
      title: String(n.title ?? ''),
      body: String(n.body ?? ''),
      tags: Array.isArray(n.tags) ? n.tags.map(String) : [],
      type: typeof n.type === 'string' && n.type ? n.type : 'note',
      createdAt: String(n.createdAt ?? ''),
      updatedAt: String(n.editedAt ?? n.updatedAt ?? ''),
      trackers,
      folderPath,
      place,
    };
    // A flag is 1 or absent from here on, whether the file spelled it 1 or true.
    for (const k of FLAGS) { if (n[k] === 1 || n[k] === true) out[k] = 1; else delete out[k]; }
    return out;
  }

  // A file the phrase opened is never turned away, even when this page cannot
  // read what is inside (a later app version may lay a backup out another
  // way): it opens with nothing listed, and what was decrypted can be saved.
  const unread = (plain, ext) => ({ kind: 'unknown', version: undefined, exportedAt: '', notes: [], folderCount: 0, media: new Map(), byFileId: new Map(), byImageId: new Map(), extras: [], missing: 0, plain, ext });

  function fromJson(plain) {
    let json;
    try { json = JSON.parse(dec.decode(plain)); } catch { return unread(plain, 'bin'); }
    if (!isObject(json)) return unread(plain, 'json');
    const folders = new Map();
    for (const f of Array.isArray(json.folders) ? json.folders : []) if (isObject(f) && typeof f.id === 'string') folders.set(f.id, f);
    const listed = Array.isArray(json.notes);
    const notes = listed ? json.notes.filter(isObject).map((n) => tidyNote(n, folderPathOf(folders, n.folderId))) : [];
    return { kind: 'text', version: json.version, exportedAt: String(json.exportedAt ?? ''), notes, folderCount: folders.size, plain, media: new Map(), byFileId: new Map(), byImageId: new Map(), extras: [], missing: 0, noNotes: !listed };
  }

  // The full backup: a zip of manifest.json, one Markdown file per item with a
  // front matter block, and the folders of pictures and files.
  const MEDIA_DIR = /^(images|audio|video|docs|files)\//;
  const MIME = table({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', heic: 'image/heic', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', weba: 'audio/webm', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', zip: 'application/zip' });
  const mimeOfPath = (path) => MIME[path.split('.').pop().toLowerCase()] || 'application/octet-stream';

  function unquote(v) {
    if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') return v.slice(1, -1).replace(/\\"/g, '"');
    if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return v.slice(1, -1).replace(/''/g, "'");
    return v;
  }

  /** `Travel/Alps \/ lakes` -> ['Travel', 'Alps / lakes']: a slash or backslash inside a name has a backslash before it. */
  function folderNames(v) {
    if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') v = v.slice(1, -1).replace(/\\"/g, '"');
    const names = [];
    let name = '';
    for (let i = 0; i < v.length; i++) {
      if (v[i] === '\\' && (v[i + 1] === '/' || v[i + 1] === '\\')) { name += v[i + 1]; i++; }
      else if (v[i] === '/') { names.push(name); name = ''; }
      else name += v[i];
    }
    names.push(name);
    return names.filter(Boolean);
  }

  function readNoteFile(path, text) {
    text = text.replace(/^\uFEFF/, '');
    const meta = Object.create(null);
    let body = text;
    const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    if (m) {
      for (const line of m[1].split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
      body = text.slice(m[0].length);
    }
    // The writer puts one blank line before the body and a line break after it.
    // The end is walked by hand: a pattern for "line breaks, then the end" starts over at every line break of a long run.
    let end = body.length;
    while (end > 0 && body[end - 1] === '\n') end -= end > 1 && body[end - 2] === '\r' ? 2 : 1;
    body = body.slice(0, end).replace(/^(?:\r?\n)+/, '');
    let trackers;
    try { trackers = meta.trackers ? JSON.parse(meta.trackers) : undefined; } catch { trackers = undefined; }
    if (!isObject(trackers)) trackers = undefined;
    const place = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(meta.location || '');
    if (place) trackers = { ...trackers, location: { lat: Number(place[1]), lng: Number(place[2]), ...(meta.location_name ? { label: unquote(meta.location_name) } : {}) } };
    const tags = meta.tags ? meta.tags.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean) : [];
    const n = {
      id: meta.id || path,
      title: meta.title === undefined ? path.replace(/\.md$/i, '') : unquote(meta.title),
      body,
      tags,
      createdAt: meta.created || '',
      updatedAt: meta.updated || '',
      type: meta.type || 'note',
    };
    // The flags are kept sparse, as the app's own notes backup writes them.
    if (meta.starred === 'true') n.starred = 1;
    if (meta.trashed === 'true') n.trashed = 1;
    if (meta.locked === 'true') n.locked = 1;
    if (meta.pinProtected === 'true') n.pinProtected = 1;
    if (meta.archived === 'true') n.archived = 1;
    if (meta.folderId) n.folderId = meta.folderId;
    if (trackers) n.trackers = trackers;
    return tidyNote(n, meta.folder ? folderNames(meta.folder) : []);
  }

  function fromZip(zipBytes) {
    let entries;
    try { entries = lib.unzipSync(zipBytes); } catch { return unread(zipBytes, 'zip'); }
    let manifest = {};
    if (own(entries, 'manifest.json')) { try { const m = JSON.parse(dec.decode(entries['manifest.json'])); if (isObject(m)) manifest = m; } catch { /* a backup without a readable manifest still shows its notes */ } }
    const notes = [];
    const media = new Map();
    const byImageId = new Map();
    const extras = [];
    for (const path of Object.keys(entries)) {
      const data = entries[path];
      if (path.endsWith('/') || !(data instanceof Uint8Array)) continue;
      if (!path.includes('/') && /\.md$/i.test(path)) notes.push(readNoteFile(path, dec.decode(data)));
      else if (MEDIA_DIR.test(path)) {
        media.set(path, { path, bytes: data, name: unmark(path.slice(path.indexOf('/') + 1)), mime: mimeOfPath(path), size: data.length });
        const img = /^images\/([0-9a-f-]{36})\.[a-z0-9]+$/i.exec(path);
        if (img) byImageId.set(img[1].toLowerCase(), path);
      } else if (path !== 'manifest.json') extras.push({ path, bytes: data, name: path.split('/').pop(), mime: mimeOfPath(path), size: data.length });
    }
    // A vault item keeps its files as pn:file/<id> links; the manifest says which file in the zip each id is.
    const byFileId = new Map();
    if (isObject(manifest.attachments)) {
      for (const id of Object.keys(manifest.attachments)) {
        const a = manifest.attachments[id];
        if (!isObject(a) || typeof a.folder !== 'string') continue;
        const path = a.folder + '/' + (typeof a.file === 'string' ? a.file : a.name);
        const m = media.get(path);
        if (!m) continue;
        if (typeof a.mime === 'string' && a.mime) m.mime = a.mime;
        if (typeof a.name === 'string' && unmark(a.name)) m.name = unmark(a.name);
        byFileId.set(id.toLowerCase(), path);
      }
    }
    const folderCount = Array.isArray(manifest.folders) ? manifest.folders.length : new Set(notes.map((n) => n.folderPath.join('/')).filter(Boolean)).size;
    return { kind: 'full', version: manifest.version, exportedAt: String(manifest.exportedAt ?? ''), notes, folderCount, manifest, zipBytes, files: Object.values(entries), media, byFileId, byImageId, extras, missing: Array.isArray(manifest.missing) ? manifest.missing.length : 0, noNotes: !notes.length };
  }

  function openBackup(bytes, key) {
    const plain = unseal(bytes, key);
    // "PK": the full backup's zip. Anything else is the notes backup's JSON, or a layout this page does not know.
    return plain[0] === 0x50 && plain[1] === 0x4b ? fromZip(plain) : fromJson(plain);
  }

  // ---- pictures and files of a full backup --------------------------------

  let backup = null;
  let notes = [];
  const urls = [];
  const blobUrl = (bytes, mime) => { const u = URL.createObjectURL(new Blob([bytes], { type: mime })); urls.push(u); return u; };
  const showUrl = (m) => m.show || (m.show = blobUrl(m.bytes, m.mime));
  // A saved file is never a page: anything a browser would run or draw as a document is handed over as plain bytes.
  const saveUrl = (m) => m.save || (m.save = blobUrl(m.bytes, /html|xml|svg|script/i.test(m.mime) ? 'application/octet-stream' : m.mime));
  const sizeText = (n) => (n < 1000 ? n + ' B' : n < 1e6 ? (n / 1000).toFixed(n < 1e4 ? 1 : 0) + ' KB' : n < 1e9 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e9).toFixed(2) + ' GB');

  function mediaFor(target) {
    if (!backup || !backup.media.size) return null;
    let m = /^pn:img\/([0-9a-f-]{36})/i.exec(target);
    if (m) return backup.media.get(backup.byImageId.get(m[1].toLowerCase())) || null;
    m = /^pn:file\/([0-9a-f-]{36})/i.exec(target);
    if (m) return backup.media.get(backup.byFileId.get(m[1].toLowerCase())) || null;
    const path = target.replace(/^\.\//, '');
    if (backup.media.has(path)) return backup.media.get(path);
    try { return backup.media.get(decodeURIComponent(path)) || null; } catch { return null; }
  }

  const ref = (text) => '<span class="ref">[' + esc(text) + ']</span>';
  const missingWhy = () => (backup && backup.kind === 'text' ? 'not in a notes backup' : 'not in this backup');

  function fileHtml(m, shown) {
    const name = shown || m.name;
    const link = '<a class="filelink" href="' + esc(saveUrl(m)) + '" download="' + esc(unmark(m.name)) + '">' + esc(name) + '</a> <span class="muted">(' + esc(sizeText(m.size)) + ')</span>';
    if (/^audio\//.test(m.mime)) return '<audio controls preload="none" src="' + esc(showUrl(m)) + '"></audio>' + link;
    if (/^video\//.test(m.mime)) return '<video controls preload="metadata" src="' + esc(showUrl(m)) + '"></video>' + link;
    return link;
  }

  // ---- a small, safe Markdown renderer ------------------------------------
  // Every piece of note text is escaped exactly once. The few forms drawn as
  // tags are built here from escaped parts and parked behind two private-use
  // marks until the rest of the line is escaped.
  //
  // The marks are taken out of every piece of text that comes from the backup
  // before it is used here, so only this code writes them, and no address or
  // other attribute value is ever built from text that holds one: a held tag
  // put back inside an attribute would end the attribute early.
  //
  // No pattern here can be made to search a long line again from each of its
  // positions: every repeat has an upper bound, and a search for a closing
  // bracket stops at the next opening one. A bracket inside a link's text is
  // fine when it is closed, one level deep: [see [1]](https://...).
  const LABEL_PART = String.raw`((?:\\.|[^\[\]\\\n]|\[[^\[\]\n]{0,200}\]){0,1000})`;
  const TARGET = String.raw`(<[^<>\n]{0,600}>|(?:\\.|[^()\s\\]|\([^()\s]*\))*)(?:\s+"((?:\\.|[^"\\\n]){0,1000})")?\s*`;
  const PICTURE = new RegExp(String.raw`!\[` + LABEL_PART + String.raw`\]\(` + TARGET + String.raw`\)(\{[^}\n]{0,200}\})?`, 'g');
  const LINK = new RegExp(String.raw`\[` + LABEL_PART + String.raw`\]\(` + TARGET + String.raw`\)(?:\{[^}\n]{0,200}\})?`, 'g');
  const SAFE_TAGS = /<(\/?)(u|sup|sub|mark|kbd|b|i|s|em|strong)>/gi;
  // Limits on what is drawn as formatted text. A real note is far inside them. Past them the text
  // is shown plain: browsers take minutes, or give up, when handed tens of thousands of small
  // pieces in one unbroken run, a table thousands of columns wide, or lists nested a thousand deep.
  const MAX_TAGS_IN_A_LINE = 6000;
  const MAX_TAGS_IN_A_TEXT = 40000;
  const MAX_COLUMNS = 200;
  const MAX_LIST_DEPTH = 12;
  // Escaped text holds no "<", so each one found in finished HTML begins a tag.
  const moreTagsThan = (html, max) => { let n = 0; for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i + 1)) if (++n > max) return true; return false; };
  const unslash = (s) => String(s ?? '').replace(/\\([!-/:-@[-`{-~])/g, '$1');
  const cleanTarget = (t) => unslash(t.startsWith('<') ? t.slice(1, -1) : t).trim();
  const isWebLink = (t) => /^(https?:\/\/|mailto:)[^\s"<>\uE000\uE001]+$/i.test(t);
  const webLink = (url, html) => '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + html + '</a>';

  function emphasis(escaped) {
    return escaped
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__([^_\n]+)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/(^|[^*])\*([^*\s][^*\n]*)\*/g, '$1<em>$2</em>')
      .replace(/(^|[^\w])_([^_\s][^_\n]*)_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
      .replace(/==([^=\n]+)==/g, '<mark>$1</mark>');
  }

  function inline(src) {
    const held = [];
    const hold = (html) => M0 + (held.push(html) - 1) + M1;
    const text = (s) => emphasis(esc(s));
    let s = unmark(src);

    s = s.replace(/(`+)([^`]|[^`][\s\S]{0,5000}?[^`])\1(?!`)/g, (all, ticks, code) => hold('<code>' + esc(code) + '</code>'));

    s = s.replace(PICTURE, (all, alt, target, title, attrs) => {
      // An address with a held piece in it (a code span) is left as typed.
      if (hasMark(target)) return all;
      const t = cleanTarget(target);
      const shown = unslash(alt);
      // In an attribute the text stands without its held pieces; as plain text it keeps them.
      const altText = esc(unmark(shown));
      const m = mediaFor(t);
      if (m && /^image\//.test(m.mime)) {
        const w = /width=["']?(\d{1,3})/.exec(attrs || '');
        const width = w ? ' width="' + Math.min(100, Math.max(10, Number(w[1]))) + '%"' : '';
        return hold('<img src="' + esc(showUrl(m)) + '" alt="' + altText + '"' + width + '>');
      }
      if (m) return hold(fileHtml(m, shown));
      if (/^pn:(img|file)\//i.test(t) || MEDIA_DIR.test(t)) return hold(ref('picture' + (shown ? ': ' + shown : '') + ', ' + missingWhy()));
      if (/^data:image\/(png|jpeg|gif|webp|avif|bmp);base64,[A-Za-z0-9+/=]+$/.test(t)) return hold('<img src="' + t + '" alt="' + altText + '">');
      if (isWebLink(t)) return hold(ref('picture on the web, not loaded') + ' ' + webLink(t, esc(shown || t)));
      return hold(ref('picture' + (shown ? ': ' + shown : '')));
    });

    s = s.replace(LINK, (all, label, target) => {
      if (hasMark(target)) return all;
      const t = cleanTarget(target);
      // An attachment chip is [name|size|type](pn:file/<id>).
      const isFile = /^pn:file\//i.test(t);
      const name = unslash(isFile ? label.split('|')[0] : label);
      const m = mediaFor(t);
      if (m) return hold(fileHtml(m, name));
      if (isFile || MEDIA_DIR.test(t)) return hold(ref('file' + (name ? ': ' + name : '') + ', ' + missingWhy()));
      if (isWebLink(t)) return hold(webLink(t, text(name)));
      return hold(text(name) + (t && !t.startsWith('#') ? ' <span class="muted">(' + esc(t) + ')</span>' : ''));
    });

    s = s.replace(/\[\[([^\[\]\n]{1,500})\]\]/g, (all, inner) => {
      const [title, shown] = inner.split('|');
      const at = notes.findIndex((n) => n.title.trim().toLowerCase() === title.trim().toLowerCase());
      return hold(at < 0 ? '<span class="ref">' + esc(shown || title) + '</span>' : '<button type="button" class="linkish" data-goto="' + at + '">' + esc(shown || title) + '</button>');
    });

    // An address stops at a held piece: it never takes one in.
    s = s.replace(/<((?:https?:\/\/|mailto:)[^<>\s"\uE000\uE001]{1,2000})>/gi, (all, url) => hold(webLink(url, esc(url))));
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<>"\uE000\uE001]+[^\s<>".,;:!?)\]\uE000\uE001])/gi, (all, lead, url) => lead + hold(webLink(url, esc(url))));

    // A handful of plain tags with no attributes, kept balanced so one left open cannot run on.
    const open = [];
    s = s.replace(SAFE_TAGS, (all, slash, tag) => {
      tag = tag.toLowerCase();
      if (!slash) { open.push(tag); return hold('<' + tag + '>'); }
      const at = open.lastIndexOf(tag);
      if (at < 0) return '';
      const closing = open.splice(at).reverse().map((t) => '</' + t + '>').join('');
      return hold(closing);
    });
    s = s.replace(/<br\s*\/?>/gi, () => hold('<br>'));
    s = s.replace(/&nbsp;/g, '\u00A0');
    s = s.replace(/\\([!-/:-@[-`{-~])/g, (all, ch) => hold(esc(ch)));

    let out = text(s) + open.reverse().map((t) => '</' + t + '>').join('');
    // A held piece can hold others (a picture inside a link's text), a few levels deep at most.
    for (let pass = 0; pass < 6 && out.includes(M0); pass++) out = out.replace(HELD, (all, i) => held[Number(i)] ?? '');
    out = unmark(out);
    return moreTagsThan(out, MAX_TAGS_IN_A_LINE) ? esc(unmark(src)) : out;
  }

  const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

  function listHtml(lines) {
    let html = '';
    const stack = [];
    const close = () => { const top = stack.pop(); return '</li>' + (top.ordered ? '</ol>' : '</ul>'); };
    for (const line of lines) {
      const m = LIST_ITEM.exec(line);
      const indent = m[1].replace(/\t/g, '    ').length;
      const ordered = /\d/.test(m[2]);
      while (stack.length && indent < stack[stack.length - 1].indent) html += close();
      // Past the deepest level drawn, a further indent is one more item at that level.
      if (!stack.length || (indent > stack[stack.length - 1].indent && stack.length < MAX_LIST_DEPTH)) {
        stack.push({ indent, ordered });
        const start = ordered && parseInt(m[2], 10) !== 1 ? ' start="' + parseInt(m[2], 10) + '"' : '';
        html += ordered ? '<ol' + start + '>' : '<ul>';
      } else {
        html += '</li>';
      }
      const box = /^\[( |x|X)\]\s+(.*)$/.exec(m[3]);
      html += box ? '<li class="task"><input type="checkbox" disabled' + (box[1] === ' ' ? '' : ' checked') + '> ' + inline(box[2]) : '<li>' + inline(m[3]);
    }
    while (stack.length) html += close();
    return html;
  }

  function tableHtml(rows) {
    // Split on each pipe that has no backslash before it. Walked by hand: a lookbehind is a syntax error in older browsers.
    const cells = (row) => {
      const out = [];
      const r = row.trim().replace(/^\|/, '');
      let cur = '';
      for (let i = 0; i < r.length; i++) {
        if (r[i] === '\\' && r[i + 1] === '|') { cur += '|'; i++; }
        else if (r[i] === '|') { out.push(cur.trim()); cur = ''; }
        else cur += r[i];
      }
      if (cur.trim() !== '') out.push(cur.trim());
      return out;
    };
    const grid = rows.map(cells);
    if (grid.some((r) => r.length > MAX_COLUMNS)) return '<p>' + rows.map((r) => esc(unmark(r))).join('<br>') + '</p>';
    // Only the second row can be the rule under a heading row. Further down, a row of dashes is data.
    const isRule = (r) => r.length > 0 && r.every((x) => /^:?-+:?$/.test(x));
    const head = grid.length > 1 && isRule(grid[1]) ? grid[0] : null;
    const body = head ? grid.slice(2) : grid;
    return '<div class="tbl"><table class="md">' +
      (head ? '<thead><tr>' + head.map((c) => '<th>' + inline(c) + '</th>').join('') + '</tr></thead>' : '') +
      '<tbody>' + body.map((r) => '<tr>' + r.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
  }

  /** A heading's text without a closing run of #. The run counts as closing only after a space: "C#" keeps its #. */
  function headingText(s) {
    const t = s.trimEnd();
    let end = t.length;
    while (end > 0 && t[end - 1] === '#') end--;
    return end < t.length && (end === 0 || t[end - 1] === ' ' || t[end - 1] === '\t') ? t.slice(0, end).trimEnd() : t;
  }

  function markdown(src, depth = 0) {
    const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    const para = [];
    const flush = () => { if (para.length) out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para.length = 0; };
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      let m;
      if ((m = /^\s*(`{3,}|~{3,})/.exec(l))) {
        flush();
        const fence = m[1];
        const code = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i++]);
        i++;
        out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
        continue;
      }
      if ((m = /^(#{1,6})[ \t]+(.*)$/.exec(l))) { flush(); out.push('<h' + m[1].length + '>' + inline(headingText(m[2])) + '</h' + m[1].length + '>'); i++; continue; }
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { flush(); out.push('<hr>'); i++; continue; }
      if (/^\s*>/.test(l)) {
        flush();
        const quote = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push('<blockquote>' + (depth < 8 ? markdown(quote.join('\n'), depth + 1) : esc(quote.join('\n'))) + '</blockquote>');
        continue;
      }
      if (LIST_ITEM.test(l)) {
        flush();
        const items = [];
        while (i < lines.length && LIST_ITEM.test(lines[i])) items.push(lines[i++]);
        out.push(listHtml(items));
        continue;
      }
      if (/^\s*\|/.test(l)) {
        flush();
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
        out.push(tableHtml(rows));
        continue;
      }
      if (l.trim() === '') { flush(); i++; continue; }
      para.push(l);
      i++;
    }
    flush();
    return out.join('\n');
  }

  /** A text as formatted HTML, or plain when it would be more pieces than a browser lays out in good time. */
  function textHtml(src) {
    const html = markdown(src);
    if (!moreTagsThan(html, MAX_TAGS_IN_A_TEXT)) return html;
    return '<p class="muted">This text has a great many parts, so it is shown plain, as it is stored.</p><pre>' + esc(unmark(src)) + '</pre>';
  }

  // ---- items whose body is a record: vault items, bookmarks, contacts ------

  const KIND = table({ note: 'Note', task: 'Task list', journal: 'Journal entry', file: 'File', login: 'Login', card: 'Card', 'ssh-key': 'SSH key', identity: 'Identity', wifi: 'Wi-Fi', persona: 'Persona', link: 'Bookmark', contact: 'Contact', event: 'Event', drawing: 'Drawing', canvas: 'Canvas', doodle: 'Doodle', template: 'Template' });
  const RECORD_KINDS = new Set(['login', 'card', 'ssh-key', 'identity', 'wifi', 'persona', 'link', 'contact']);
  const DRAWN_KINDS = new Set(['drawing', 'canvas', 'doodle']);
  // Where each vault kind keeps its custom fields in the note's saved values.
  const EXTRAS_KEY = table({ login: 'login', card: 'card', 'ssh-key': 'ssh', identity: 'identity', wifi: 'wifi', persona: 'persona' });
  const VAULT_KINDS = new Set(Object.keys(EXTRAS_KEY));
  const LABEL = table({
    url: 'Website', username: 'Username', password: 'Password', totp: 'Authenticator key (2FA)',
    cardholderName: 'Name on card', cardNumber: 'Card number', cvv: 'Security code', billingZip: 'Billing ZIP or postcode',
    label: 'Label', host: 'Host', publicKey: 'Public key', privateKey: 'Private key', passphrase: 'Passphrase',
    birthDate: 'Date of birth', company: 'Company', jobTitle: 'Job title', ssn: 'Social security or national ID number', passportNumber: 'Passport number', licenseNumber: 'License number', email: 'Email', phone: 'Phone',
    ssid: 'Network name', security: 'Security', hidden: 'Hidden network',
    displayName: 'Display name', gender: 'Gender', emailHandle: 'Email name', pin: 'PIN', occupation: 'Job title', language: 'Language', favoriteColor: 'Favorite color', hobby: 'Hobby', bio: 'Bio',
    keyword: 'Keyword', nickname: 'Nickname', org: 'Company', department: 'Department',
    phones: 'Phone', emails: 'Email', urls: 'Website', profiles: 'Profile', dates: 'Date', related: 'Related',
  });
  const SECRET = new Set(['password', 'totp', 'privateKey', 'passphrase', 'cvv', 'cardNumber', 'pin', 'ssn', 'passportNumber']);
  const MONO = new Set(['publicKey', 'privateKey', 'totp', 'host', 'label']);
  // A custom field of one of these types is shown as it is; every other type is a secret.
  const OPEN_FIELD_TYPES = new Set(['text', 'number', 'yesno', 'date']);
  // Bookkeeping the app keeps beside the content. It stays out of the table and is still in "Stored data".
  const QUIET = new Set(['photoBytes', 'uid', 'v', 'carried', 'id']);
  const human = (k) => String(k).replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/ ([A-Z])(?=[a-z])/g, (all, c) => ' ' + c.toLowerCase());
  const text = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
  const blank = (v) => v === '' || v == null || v === false || (Array.isArray(v) && !v.length);
  const valueText = (v) => (typeof v === 'string' ? v : v === true ? 'Yes' : v === false ? 'No' : typeof v === 'number' ? String(v) : JSON.stringify(v, null, 1));

  function recordOf(n) {
    if (!/^\s*\{/.test(n.body)) return null;
    try { const data = JSON.parse(n.body); return isObject(data) ? data : null; } catch { return null; }
  }

  function customFields(list, rows, group) {
    if (!Array.isArray(list)) return;
    for (const f of list) {
      if (!isObject(f) || text(f.value) === '') continue;
      const name = text(f.label) || 'Custom field';
      const value = f.type === 'yesno' ? (f.value === 'yes' ? 'Yes' : 'No') : text(f.value);
      rows.push({ label: group ? group + ' (' + name + ')' : name, value, secret: !OPEN_FIELD_TYPES.has(f.type) });
    }
  }

  /** The labelled rows of a record item, its files and its notes. Every key it does not know is still listed. */
  function recordRows(n, data) {
    const rows = [];
    const used = new Set(['notes', 'files']);
    const take = (k) => { used.add(k); return data[k]; };
    const add = (label, value, more = {}) => { value = String(value ?? ''); if (value !== '') rows.push({ label: String(label), value, ...more }); };
    const plain = (...keys) => { for (const k of keys) add(LABEL[k] || human(k), text(take(k)), { secret: SECRET.has(k), mono: MONO.has(k) }); };
    const joined = (keys, sep = ' ') => keys.map((k) => text(take(k))).filter(Boolean).join(sep);
    const kind = n.type;
    const group = EXTRAS_KEY[kind];
    const extras = group && n.trackers && isObject(n.trackers[group]) ? n.trackers[group] : {};
    const usedExtras = new Set(Array.isArray(extras.fields) ? ['fields'] : []);

    if (kind === 'login') {
      plain('username');
      plain('password', 'totp');
      add('Website', text(take('url')), { web: true });
      if (Array.isArray(extras.extraUrls)) { usedExtras.add('extraUrls'); for (const u of extras.extraUrls) add('Website', text(u), { web: true }); }
    } else if (kind === 'card') {
      plain('cardholderName');
      add('Card number', text(take('cardNumber')).replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 '), { secret: true, mono: true });
      add('Expires', joined(['expMonth', 'expYear'], '/'));
      plain('cvv', 'billingZip');
    } else if (kind === 'ssh-key') {
      plain('label', 'host', 'publicKey', 'privateKey', 'passphrase');
    } else if (kind === 'identity') {
      add('Name', joined(['title', 'firstName', 'middleName', 'lastName', 'suffix']));
      plain('birthDate', 'username', 'company', 'jobTitle', 'ssn', 'passportNumber', 'licenseNumber', 'email', 'phone');
      add('Address', [text(take('address1')), text(take('address2')), text(take('address3')), joined(['city', 'state', 'postalCode'], ', '), text(take('country'))].filter(Boolean).join('\n'));
    } else if (kind === 'wifi') {
      plain('ssid', 'password');
      const security = text(take('security'));
      add('Security', security === 'none' ? 'None' : security);
      if (take('hidden') === true) add('Hidden network', 'Yes');
    } else if (kind === 'persona') {
      add('Name', joined(['firstName', 'lastName']));
      plain('displayName', 'birthDate', 'gender', 'username', 'email', 'emailHandle', 'pin', 'phone');
      add('Address', [text(take('street')), joined(['city', 'state', 'postalCode'], ', '), text(take('country'))].filter(Boolean).join('\n'));
      plain('occupation', 'company', 'language', 'favoriteColor', 'hobby', 'bio');
      const avatar = take('avatar');
      if (isObject(avatar) && text(avatar.style)) add('Picture', text(avatar.style) + ' no. ' + text(avatar.n) + (text(avatar.icon) ? ', ' + text(avatar.icon) : ''));
    } else if (kind === 'link') {
      add('Website', text(take('url')), { web: true });
      plain('keyword');
      take('keywordTag');
    } else if (kind === 'contact') {
      const photo = text(take('photo'));
      if (photo) {
        const m = mediaFor(photo);
        if (m && /^image\//.test(m.mime)) rows.push({ label: 'Photo', value: '', photo: showUrl(m) });
        else add('Photo', 'A picture, ' + missingWhy());
      }
      add('Name', joined(['prefix', 'first', 'middle', 'last', 'suffix']));
      plain('nickname');
      const phonetic = take('phonetic');
      if (isObject(phonetic)) add('Phonetic name', [phonetic.first, phonetic.middle, phonetic.last].map(text).filter(Boolean).join(' '));
      plain('org', 'department', 'jobTitle');
      for (const k of ['phones', 'emails', 'urls', 'profiles', 'dates', 'related']) {
        for (const e of Array.isArray(take(k)) ? data[k] : []) if (isObject(e)) add(LABEL[k] + (text(e.label) ? ' (' + text(e.label) + ')' : ''), text(e.value), { web: k === 'urls' });
      }
      for (const a of Array.isArray(take('addresses')) ? data.addresses : []) {
        if (isObject(a)) add('Address' + (text(a.label) ? ' (' + text(a.label) + ')' : ''), [text(a.street), [text(a.postal), text(a.city)].filter(Boolean).join(' '), text(a.region), text(a.country)].filter(Boolean).join('\n'));
      }
      for (const s of Array.isArray(take('sections')) ? data.sections : []) if (isObject(s)) customFields(s.fields, rows, text(s.title));
    }

    // A site passkey: where it signs in, and its key behind Show, so it can be moved to another manager.
    for (const p of Array.isArray(take('passkeys')) ? data.passkeys : []) {
      if (!isObject(p)) continue;
      add('Passkey for ' + (text(p.rpId) || 'a site'), text(p.userName) || text(p.displayName) || text(p.rpId) || 'saved');
      add('Passkey data', JSON.stringify(p, null, 1), { secret: true, mono: true });
    }
    const personaId = text(take('personaId'));
    if (personaId) {
      const at = notes.findIndex((x) => x.id === personaId);
      add('Persona', at < 0 ? 'A persona that is not in this backup' : notes[at].title || '(untitled)', at < 0 ? {} : { goto: at });
    }

    // A value newly introduced in a vault item could be sensitive. Reveal it only on request.
    for (const k of Object.keys(data)) {
      if (used.has(k) || QUIET.has(k)) continue;
      const v = data[k];
      if (blank(v)) continue;
      add(LABEL[k] || human(k), valueText(v), { secret: VAULT_KINDS.has(kind) || SECRET.has(k), mono: typeof v === 'object' });
    }

    customFields(extras.fields, rows, '');
    // Whatever else the app keeps beside the custom fields. This page cannot tell what it is, so it waits behind Show.
    for (const k of Object.keys(extras)) {
      if (usedExtras.has(k) || blank(extras[k])) continue;
      add(human(k), valueText(extras[k]), { secret: true, mono: typeof extras[k] === 'object' });
    }
    if (n.trackers && text(n.trackers.vaultExpiry)) add('Expires', text(n.trackers.vaultExpiry));

    // A vault item's files are a list of [name|size|type](pn:file/<id>) links.
    const files = [];
    for (const f of Array.isArray(data.files) ? data.files : []) {
      const m = /^\[([^|\]]*)(?:\|([^|\]]*))?(?:\|[^\]]*)?\]\((pn:file\/[0-9a-f-]{36})\)$/i.exec(String(f));
      if (m) files.push({ name: unslash(m[1]), size: m[2] || '', target: m[3] });
      else files.push({ name: String(f), size: '', target: '' });
    }
    return { rows, files, notes: typeof data.notes === 'string' ? data.notes : '' };
  }

  // The values behind the Show and Copy buttons of the open item, kept out of the page's markup.
  let cellValues = [];
  const cell = (value) => cellValues.push(value) - 1;

  function rowsHtml(rows) {
    return rows.map((r) => {
      let td;
      if (r.photo) td = '<img class="photo" src="' + esc(r.photo) + '" alt="">';
      else if (r.secret) { const i = cell(r.value); td = '<span class="secret" data-cell="' + i + '">••••••••</span><span class="acts"><button type="button" class="mini reveal" aria-pressed="false" data-cell="' + i + '" aria-label="Show ' + esc(r.label) + '">Show</button> <button type="button" class="mini copy" data-cell="' + i + '" aria-label="Copy ' + esc(r.label) + '">Copy</button></span>'; }
      else {
        const shown = r.goto !== undefined ? '<button type="button" class="linkish" data-goto="' + r.goto + '">' + esc(r.value) + '</button>'
          : r.web && isWebLink(r.value) ? webLink(r.value, esc(r.value))
          : '<span class="v' + (r.mono ? ' mono' : '') + '">' + esc(r.value) + '</span>';
        td = shown + '<span class="acts"><button type="button" class="mini copy" data-cell="' + cell(r.value) + '" aria-label="Copy ' + esc(r.label) + '">Copy</button></span>';
      }
      return '<tr><th scope="row">' + esc(r.label) + '</th><td>' + td + '</td></tr>';
    }).join('');
  }

  function filesHtml(files) {
    if (!files.length) return '';
    return '<h3>Files</h3><ul>' + files.map((f) => {
      const m = f.target ? mediaFor(f.target) : null;
      return '<li>' + (m ? fileHtml(m, f.name) : esc(f.name) + (f.size ? ' <span class="muted">(' + esc(f.size) + ')</span>' : '') + ' ' + ref(missingWhy())) + '</li>';
    }).join('') + '</ul>';
  }

  /** The other saved values of an item: journal answers, an event's times, a place. */
  function savedValues(n) {
    const rows = [];
    if (n.place) rows.push({ label: 'Place', value: (text(n.place.label) ? text(n.place.label) + ' ' : '') + '(' + n.place.lat + ', ' + n.place.lng + ')' });
    // The place is drawn above, and a vault item's own group and expiry are among its rows already.
    const skip = new Set(['location', 'vaultExpiry']);
    if (EXTRAS_KEY[n.type]) skip.add(EXTRAS_KEY[n.type]);
    // Beside a vault item, a value this page has no name for may be a secret, so it waits behind Show.
    const secret = VAULT_KINDS.has(n.type);
    for (const k of Object.keys(n.trackers || {})) {
      if (skip.has(k)) continue;
      const v = n.trackers[k];
      if (v === '' || v == null) continue;
      rows.push({ label: human(k), value: valueText(v), mono: typeof v === 'object', ...(secret ? { secret } : {}) });
    }
    return rows;
  }

  function storedText(n) {
    let body = n.body;
    try { body = JSON.stringify(JSON.parse(n.body), null, 2); } catch { /* shown as stored */ }
    const values = n.trackers ? '\n\nSaved values:\n' + JSON.stringify(n.trackers, null, 2) : '';
    return body + values;
  }

  // Keep stored fields out of the document until the reader requests them.
  function storedData(n) {
    return '<details class="raw" data-cell="' + cell(storedText(n)) + '"><summary>View stored data, including hidden fields</summary><pre><code></code></pre></details>';
  }
  // ---- drawing the list and the open item ---------------------------------

  let current = -1;
  let query = '';
  let tag = '';
  let kindFilter = '';
  let showTrash = false;
  let fileName = '';
  const kindName = (n) => KIND[n.type] || human(n.type);
  const dateText = (s) => { const d = new Date(s); return s && !Number.isNaN(d.getTime()) ? d.toLocaleString() : String(s || ''); };

  // Only a table wider than its pane needs a separate keyboard scroll stop.
  const tables = new ResizeObserver(entries => {
    for (const { target } of entries) {
      if (target.scrollWidth > target.clientWidth + 1) {
        target.tabIndex = 0;
        target.setAttribute('role', 'region');
        target.setAttribute('aria-label', 'Note table. Scroll horizontally for more columns.');
      } else {
        for (const name of ['tabindex', 'role', 'aria-label']) target.removeAttribute(name);
      }
    }
  });

  function showEmpty(message) {
    tables.disconnect();
    const detail = !notes.length ? 'Check the backup details before exporting a copy.'
      : message === 'No results' ? 'Try a different search or change the filters.'
      : 'Select a title from the list to read it here.';
    $('note').removeAttribute('aria-labelledby');
    current = -1;
    cellValues = [];
    $('vault').classList.remove('reading');
    $('note').innerHTML = '<div class="empty"><span class="empty-symbol" aria-hidden="true"></span>' +
      '<h2>' + esc(message) + '</h2><p class="muted">' +
      detail + '</p></div>';
    $('note').scrollTop = 0;
  }

  function inScope(n) {
    return showTrash ? n.trashed === 1 : n.trashed !== 1;
  }

  function renderList() {
    if (backup?.noNotes || backup?.kind === 'unknown') {
      $('count').textContent = $('list').textContent = $('note').textContent = '';
      return;
    }
    const q = query.trim().toLowerCase();
    const shown = notes.map((n, i) => ({ n, i }))
      .filter(({ n }) => inScope(n))
      .filter(({ n }) => !kindFilter || n.type === kindFilter)
      .filter(({ n }) => !tag || n.tags.includes(tag))
      .filter(({ n }) => !q || n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q) || n.tags.join(' ').toLowerCase().includes(q) || (n.trackers ? JSON.stringify(n.trackers).toLowerCase().includes(q) : false))
      .sort((a, b) => (b.n.starred || 0) - (a.n.starred || 0) || String(b.n.updatedAt).localeCompare(String(a.n.updatedAt)));
    if (current < 0 || !shown.some(({ i }) => i === current)) {
      showEmpty(!notes.length ? 'No items in this backup' : shown.length ? 'Choose an item' : 'No results');
    }
    $('count').textContent = shown.length + ' of ' + notes.filter(inScope).length + (showTrash ? ' in trash' : '');
    $('list').innerHTML = shown.map(({ n, i }) =>
      '<button type="button" class="row' + (current === i ? ' on' : '') + '" data-open="' + i + '"' + (current === i ? ' aria-current="true"' : '') + '>' +
      '<span class="t">' + (n.starred ? '★ ' : '') + esc(n.title || '(untitled)') + '</span>' +
      '<span class="m">' + esc([kindName(n), n.folderPath.join(' / '), dateText(n.updatedAt), n.archived ? 'archived' : '', n.pinProtected ? 'PIN' : ''].filter(Boolean).join(' · ')) + '</span>' +
      (n.tags.length ? '<span class="tags">' + n.tags.map((t) => '<span class="tag">#' + esc(t) + '</span>').join(' ') + '</span>' : '') +
      '</button>').join('') || '<p class="muted pad">' + (notes.length ? 'Nothing matches.' : 'No items.') + '</p>';
  }

  function renderNote(i) {
    const n = notes[i];
    if (!n) return;
    current = i;
    cellValues = [];
    renderList();
    const isRecord = RECORD_KINDS.has(n.type);
    let main;
    if (isRecord) {
      const data = recordOf(n);
      const record = recordRows(n, data || {});
      const rows = rowsHtml(record.rows) + rowsHtml(savedValues(n));
      // A body that is not the usual record: a vault item's stays behind "Stored data", a bookmark's or a contact's is plain text.
      const odd = data || !n.body.trim() ? '' : VAULT_KINDS.has(n.type)
        ? '<p class="muted">The stored text of this item is not in the form this page knows, so its fields cannot be listed. All of it is under "Stored data" below.</p>'
        : textHtml(n.body);
      main = odd + (rows ? '<table class="fields"><tbody>' + rows + '</tbody></table>' : '') +
        (record.notes.trim() ? '<h3>Notes</h3>' + textHtml(record.notes) : '') + filesHtml(record.files) + storedData(n);
    } else if (DRAWN_KINDS.has(n.type)) {
      main = '<p class="muted">This is a ' + esc(kindName(n).toLowerCase()) + '. The app draws it from the data below; this page cannot draw it, and keeps it whole. Save decrypted JSON holds it too.</p>' + storedData(n);
    } else {
      const more = savedValues(n);
      main = textHtml(n.body) + (more.length ? '<h3>Saved values</h3><table class="fields"><tbody>' + rowsHtml(more) + '</tbody></table>' : '');
    }
    const facts = [kindName(n), n.folderPath.length ? 'in ' + n.folderPath.join(' / ') : '', 'created ' + dateText(n.createdAt), 'updated ' + dateText(n.updatedAt), n.locked ? 'read-only' : '', n.pinProtected ? 'PIN-protected in the app' : '', n.archived ? 'archived' : '', n.trashed ? 'in trash' : ''].filter(Boolean);
    const source = isRecord || DRAWN_KINDS.has(n.type);
    const copyText = source ? storedText(n) : n.body;
    const copyLabel = source ? 'Copy stored data, including hidden fields' : 'Copy Markdown';
    $('note').innerHTML = '<div class="nh"><h2>' + esc(n.title || '(untitled)') + '</h2><p class="muted">' + esc(facts.join(' · ')) + '</p>' +
      (n.tags.length ? '<p>' + n.tags.map((t) => '<span class="tag">#' + esc(t) + '</span>').join(' ') + '</p>' : '') +
      (copyText ? '<p><button type="button" class="mini copy" data-cell="' + cell(copyText) + '">' + copyLabel + '</button></p>' : '') +
      '</div><div class="body">' + main + '</div>';
    tables.disconnect();
    for (const table of $('note').querySelectorAll('.tbl')) tables.observe(table);
    for (const d of $('note').querySelectorAll('details.raw')) {
      d.addEventListener('toggle', () => { d.querySelector('code').textContent = d.open ? cellValues[Number(d.dataset.cell)] ?? '' : ''; });
    }
    $('vault').classList.add('reading');
    $('note').setAttribute('aria-labelledby', 'item-title');
    const heading = $('note').querySelector('.nh h2');
    heading.id = 'item-title';
    heading.tabIndex = -1;
    $('note').scrollTop = 0;
    heading.focus({ preventScroll: true });
  }

  let feedbackTimer;
  function feedback(message, failed = false) {
    clearTimeout(feedbackTimer);
    $('feedback').textContent = message;
    $('feedback').className = 'rfs-toast ' + (failed ? 'is-fail' : 'is-ok');
    if (message) feedbackTimer = setTimeout(() => feedback(''), failed ? 5500 : 2500);
  }

  async function copy(value, btn) {
    try {
      await navigator.clipboard.writeText(value);
      if (btn.isConnected) feedback('Copied to the clipboard.');
    } catch {
      if (!btn.isConnected) return;
      const hidden = btn.closest('td')?.querySelector('.reveal[aria-pressed="false"]');
      const stored = btn.closest('.nh') && $('note').querySelector('details.raw:not([open])');
      const action = hidden ? 'Select Show to reveal the field, then copy the text manually.'
        : stored ? 'Open View stored data to select and copy the text manually.'
        : 'Select the text and copy it manually.';
      feedback('Clipboard unavailable. ' + action, true);
    }
  }

  function resetFilters(trash) {
    $('trash').checked = showTrash = trash;
    $('q').value = query = '';
    kindFilter = tag = '';
    renderKinds();
    renderTags();
  }

  function renderTags() {
    const counts = new Map();
    for (const n of notes) if (inScope(n)) for (const t of n.tags) counts.set(t, (counts.get(t) || 0) + 1);
    const list = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const empty = notes.some(n => n.tags.length)
      ? '<span class="muted">' + (showTrash ? 'No tags in Trash.' : 'No tags in these items.') + '</span>'
      : '';
    $('tags').innerHTML = list.length ? [['', 0], ...list].map(([t, count]) =>
      '<button type="button" class="chip" aria-pressed="' + (tag === t) + '" data-tag="' + esc(t) + '">' +
      (t ? '#' + esc(t) + ' <small>' + count + '</small>' : 'All tags') + '</button>').join('') : empty;
  }

  function renderKinds() {
    const counts = new Map();
    for (const n of notes) if (inScope(n)) counts.set(n.type, (counts.get(n.type) || 0) + 1);
    const order = Object.keys(KIND);
    const kinds = [...counts.keys()].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
    $('kind').innerHTML = '<option value="">All kinds</option>' + kinds.map((k) => '<option value="' + esc(k) + '">' + esc(KIND[k] || human(k)) + ' (' + counts.get(k) + ')</option>').join('');
  }

  function renderNotice() {
    const lines = [];
    const newer = ' It may come from a newer version of PrivacyNotes. See Help for the tested version.';
    if (backup.kind === 'unknown') lines.push('Your phrase opened the file. This opener cannot read the format inside.' + newer + ' Choose Export, then Save the decrypted file to keep a copy of the original contents.');
    else if (backup.noNotes) lines.push('Your phrase opened the file. The opener found no items in the expected folders.' + newer + ' Choose Export, then ' + (backup.kind === 'full' ? 'Save the plain ZIP' : 'Save decrypted JSON') + ' to keep the contents.');
    else if (backup.kind === 'text') lines.push('Text only. Open a full backup (.pnbackupz) to view attachments.');
    const known = backup.kind === 'text' ? 3 : 2;
    if (backup.version !== undefined && backup.version !== known) lines.push('This backup uses format version ' + valueText(backup.version) + '. The opener was tested with version ' + known + '. Keep the original backup. Exported text may omit unfamiliar data.');
    if (backup.missing) lines.push('PrivacyNotes could not include ' + backup.missing + (backup.missing === 1 ? ' picture or file' : ' pictures or files') + ' when it made this backup.');
    const html = lines.map((l) => '<p>' + esc(l) + '</p>');
    // Files in the zip that are neither a note nor in one of the known folders.
    for (const e of backup.extras.slice(0, 40)) html.push('<p>Also in this backup: <a class="filelink" href="' + esc(saveUrl(e)) + '" download="' + esc(e.name) + '">' + esc(e.path) + '</a> <span class="muted">(' + esc(sizeText(e.size)) + ')</span></p>');
    if (backup.extras.length > 40) html.push('<p>And ' + (backup.extras.length - 40) + ' more files this page does not list. They are all in the plain zip.</p>');
    $('notice').innerHTML = html.join('');
    $('notice').hidden = !html.length;
  }

  function showBackup(opened, name) {
    backup = opened;
    notes = opened.notes;
    fileName = name;
    current = -1; tag = ''; query = ''; kindFilter = ''; showTrash = false; cellValues = [];
    const live = notes.filter((n) => n.trashed !== 1).length;
    const trashed = notes.length - live;
    const unlisted = Boolean(opened.noNotes || opened.kind === 'unknown');
    const count = unlisted ? 'items unavailable' : live + (live === 1 ? ' item' : ' items') +
      (trashed ? ', ' + trashed + ' in trash' : '');
    const format = opened.kind === 'full'
      ? 'full backup' + (unlisted ? '' : ', ' + opened.media.size + (opened.media.size === 1 ? ' picture or file' : ' pictures and files'))
      : opened.kind === 'text' ? 'notes backup' : 'decrypted, ' + sizeText(opened.plain.length);
    const made = opened.exportedAt ? dateText(opened.exportedAt) : '';
    const folders = opened.folderCount ? opened.folderCount + (opened.folderCount === 1 ? ' folder' : ' folders') : '';
    $('summary').textContent = [name, made && 'made ' + made, count, folders, format].filter(Boolean).join(' · ');
    $('short-name').textContent = name;
    $('facts').replaceChildren();
    for (const [key, value] of [['File', name], ['Made', made], ['Contents', [count, folders].filter(Boolean).join(' · ')], ['Format', format]]) {
      if (!value) continue;
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = key;
      detail.textContent = value;
      detail.dir = 'auto';
      $('facts').append(term, detail);
    }
    $('vault').classList.toggle('unlisted', unlisted);
    $('unlisted').hidden = !unlisted;
    // The phrase has done its work: it does not stay in the page while the backup is open.
    renewField('phrase'); $('phrase-hint').textContent = '';
    $('open').hidden = true; $('tagline').hidden = true;
    $('vault').hidden = false; $('close').hidden = false; $('summary').hidden = false;
    $('save-zip').hidden = opened.kind !== 'full';
    $('save-json').hidden = opened.kind === 'unknown' || (unlisted && opened.kind === 'full');
    $('save-md').hidden = unlisted || live === 0;
    $('save-raw').hidden = opened.kind !== 'unknown';
    $('json-detail').textContent = opened.kind === 'full'
      ? 'Reconstructed notes and vault data, including trash, without attached files'
      : 'Original JSON data, including trash';
    maskPhrase(true);
    resetFilters(false);
    renderNotice();
    renderList();
    $(unlisted ? 'unlisted' : 'q').focus();
  }
  function closeBackup() {
    tables.disconnect();
    for (const u of urls.splice(0)) URL.revokeObjectURL(u);
    // The text made from these bytes, and the copy in a file being saved, are the browser's to let go.
    for (const bytes of [backup.plain, backup.zipBytes, ...(backup.files || [])]) bytes?.fill(0);
    backup = null; notes = []; cellValues = []; current = -1; picked = null; fileBytes = null; fileName = '';
    query = ''; tag = ''; kindFilter = ''; showTrash = false;
    renewField('phrase'); renewField('q'); $('file').value = ''; $('file-name').textContent = ''; $('phrase-hint').textContent = ''; setStatus('');
    $('note').innerHTML = ''; $('list').innerHTML = ''; $('notice').innerHTML = ''; $('summary').textContent = '';
    $('short-name').textContent = ''; $('facts').replaceChildren();
    $('tags').innerHTML = ''; $('kind').innerHTML = ''; $('count').textContent = ''; $('trash').checked = false;
    $('vault').hidden = true; $('close').hidden = true; $('summary').hidden = true;
    $('open').hidden = false; $('tagline').hidden = false;
    $('vault').classList.remove('reading');
    $('note').removeAttribute('aria-labelledby');
    $('unlisted').hidden = true;
    $('vault').classList.remove('unlisted');
    chooserLabel.textContent = 'Choose a file';
    maskPhrase(true);
    feedback('');
    $('open').scrollTop = 0;
    $('file').focus();
    forgetMatch();
  }

  // ---- saving what was opened ---------------------------------------------

  function save(parts, mime, name) {
    const url = URL.createObjectURL(new Blob(parts, { type: mime }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  const stem = () => fileName.replace(/\.pnbackupz?$/i, '') || 'privacynotes-backup';

  /** The notes in the shape of the app's own notes backup, so the saved JSON reads like one. */
  function plainNotes() {
    return notes.map((n) => {
      const out = { id: n.id, title: n.title, body: n.body, tags: n.tags, createdAt: n.createdAt, updatedAt: n.updatedAt, type: n.type };
      for (const k of FLAGS) if (n[k]) out[k] = 1;
      if (n.folderId) out.folderId = n.folderId;
      if (n.folderPath.length) out.folder = n.folderPath.join(' / ');
      if (n.trackers) out.trackers = n.trackers;
      return out;
    });
  }

  function saveJson() {
    // A JSON round trip can silently round large IDs and discard unknown data.
    if (backup.kind === 'text') {
      save([backup.plain], 'application/json', stem() + '-decrypted.json');
      return;
    }
    const out = { version: 3, exportedAt: backup.exportedAt, notes: plainNotes(), ...(Array.isArray(backup.manifest.folders) ? { folders: backup.manifest.folders } : {}), ...(isObject(backup.manifest.settings) ? backup.manifest.settings : {}) };
    save([JSON.stringify(out, null, 2)], 'application/json', stem() + '-decrypted.json');
  }

  function saveMarkdown() {
    const parts = notes.filter((n) => n.trashed !== 1).map((n) => {
      const head = '# ' + (n.title || '(untitled)') + '\n\n' + [kindName(n), n.folderPath.join(' / ')].filter(Boolean).join(', ') + (n.tags.length ? '\n\nTags: ' + n.tags.map((t) => '#' + t).join(' ') : '') + '\n\n';
      const line = (r) => (r.value.includes('\n') ? '**' + r.label + ':**\n\n```\n' + r.value + '\n```' : '**' + r.label + ':** ' + r.value);
      // A plain item: its text, then its other saved values (journal answers, an event's times, a place).
      if (!RECORD_KINDS.has(n.type)) return head + [n.body, ...savedValues(n).map(line)].filter((part) => part !== '').join('\n\n') + '\n';
      const data = recordOf(n);
      const record = recordRows(n, data || {});
      const lines = record.rows.concat(savedValues(n)).filter((r) => !r.photo).map(line);
      // A body that is not the usual record is written as it is stored.
      if (!data && n.body.trim()) lines.unshift(n.body);
      if (record.files.length) lines.push('**Files:** ' + record.files.map((f) => f.name).join(', '));
      if (record.notes.trim()) lines.push('**Notes:**\n\n' + record.notes);
      return head + lines.join('\n\n') + '\n';
    });
    save([parts.join('\n\n---\n\n')], 'text/markdown', stem() + '-decrypted.md');
  }

  // ---- wiring -------------------------------------------------------------

  // The chosen file is read when Open is pressed, and kept until it opens, so a second try does not read it again.
  let picked = null;
  let fileBytes = null;
  function setStatus(message, bad = false, input = null) {
    const status = $('status');
    status.textContent = message;
    status.className = bad ? 'bad' : '';
    $('retry').hidden = !input;
    $('retry').textContent = input ? (input === 'file' ? 'Go to file' : 'Check phrase') : '';
    $('retry').dataset.target = input || '';
    if (bad && !$('guide').open) {
      status.focus({ preventScroll: true });
      $('response').scrollIntoView({ block: 'nearest' });
    }
  }
  $('retry').addEventListener('click', () => {
    const field = $($('retry').dataset.target);
    if (field) {
      field.focus({ preventScroll: true });
      field.scrollIntoView({ block: 'center' });
    }
  });
  const paint = () => new Promise((done) => setTimeout(done, 30));

  const canMask = CSS.supports('-webkit-text-security', 'disc');
  function maskPhrase(enable) {
    $('phrase').classList.toggle('masked', canMask && enable);
    $('visibility').hidden = !canMask;
    $('unmask').hidden = !enable;
    $('mask').hidden = enable;
    $('visibility').setAttribute('aria-label', enable ? 'Show recovery phrase' : 'Hide recovery phrase');
    if (enable) setStatus('');
  }
  maskPhrase(true);
  $('visibility').addEventListener('click', () => {
    maskPhrase(!$('phrase').classList.contains('masked'));
  });

  const chooserLabel = RFS.reserveLabel($('choose-label'), 'Change file');
  $('file').addEventListener('change', (e) => {
    picked = e.target.files[0] || null;
    fileBytes = null;
    $('file-name').textContent = picked ? picked.name + ' (' + sizeText(picked.size) + ')' : '';
    chooserLabel.textContent = picked ? 'Change file' : 'Choose a file';
    setStatus('');
  });

  function setBusy(busy) {
    for (const id of ['go', 'file', 'phrase', 'visibility']) $(id).disabled = busy;
    $('busy').hidden = !busy;
    $('go').setAttribute('aria-busy', String(busy));
  }

  async function go() {
    if (!lib || $('go').disabled || backup) return;
    if (!picked) { setStatus('Choose your backup file first.', true, 'file'); return; }
    const words = readWords($('phrase').value);
    const problem = phraseProblem(words);
    forgetMatch();
    if (problem) { setStatus(problem, true, 'phrase'); return; }
    setBusy(true);
    const pickedName = picked.name;
    let key = null;
    try {
      if (!fileBytes) {
        setStatus('Reading the file.');
        await paint();
        try { fileBytes = new Uint8Array(await picked.arrayBuffer()); } catch { throw new Error('The browser could not read that file. Choose it again.'); }
      }
      setStatus(fileBytes.length > 5e7 ? 'Opening. A large backup can take a minute.' : 'Opening.');
      await paint();
      key = keyFromWords(words);
      const opened = openBackup(fileBytes, key);
      fileBytes = null;
      setStatus('');
      showBackup(opened, pickedName);
    } catch (err) {
      const hint = /\.(zip|json|md)$/i.test(pickedName) ? '\nAn export is not sealed. Choose the original .pnbackup or .pnbackupz instead.' : '';
      const message = err && err.message ? err.message : 'The file could not be opened.';
      setStatus(message + hint, true, !hint && message === WRONG_PHRASE ? 'phrase' : 'file');
    } finally {
      if (key) key.fill(0);
      forgetMatch();
      setBusy(false);
    }
  }

  $('go').addEventListener('click', go);
  $('open').addEventListener('input', (e) => {
    if (e.target !== $('phrase')) return;
    if (!$('go').disabled) setStatus('');
    phraseHint();
    forgetMatch();
  });
  $('open').addEventListener('keydown', (e) => { if (e.target === $('phrase') && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
  function refreshResults() {
    renderList();
    $('list').scrollTop = 0;
  }
  $('vault').addEventListener('input', (e) => { if (e.target === $('q')) { query = e.target.value; refreshResults(); } });
  $('kind').addEventListener('change', (e) => { kindFilter = e.target.value; refreshResults(); });
  $('trash').addEventListener('change', (e) => { resetFilters(e.target.checked); refreshResults(); });
  $('tags').addEventListener('click', (e) => {
    const button = e.target.closest('[data-tag]');
    if (!button) return;
    tag = button.dataset.tag;
    for (const chip of $('tags').children) chip.setAttribute('aria-pressed', String(button === chip));
    refreshResults();
  });
  $('list').addEventListener('click', (e) => {
    const button = e.target.closest('[data-open]');
    if (button) renderNote(Number(button.dataset.open));
  });
  function backToList() {
    $('vault').classList.remove('reading');
    const row = $('list').querySelector('[aria-current="true"]');
    // A hidden mobile pane must not keep a revealed value or a raw record.
    showEmpty('Choose an item');
    if (row) {
      row.removeAttribute('aria-current');
      row.classList.remove('on');
      row.focus();
    } else $('q').focus();
  }
  $('back').addEventListener('click', backToList);
  $('vault').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && current >= 0 && $('vault').classList.contains('reading') && e.target !== $('q')) {
      backToList();
    }
  });
  $('note').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.goto !== undefined) {
      const i = Number(b.dataset.goto);
      if (!notes[i]) return;
      if (!$('list').querySelector('[data-open="' + i + '"]')) resetFilters(notes[i].trashed === 1);
      renderNote(i);
      $('list').querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const value = cellValues[Number(b.dataset.cell)];
    if (value === undefined) return;
    if (b.classList.contains('copy')) { copy(value, b); return; }
    if (b.classList.contains('reveal')) {
      const span = $('note').querySelector('span.secret[data-cell="' + Number(b.dataset.cell) + '"]');
      const hidden = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(hidden));
      b.setAttribute('aria-label', (hidden ? 'Hide ' : 'Show ') + b.closest('tr').querySelector('th').textContent);
      span.textContent = hidden ? value : '••••••••';
      if (hidden) span.tabIndex = 0;
      else span.removeAttribute('tabindex');
      b.textContent = hidden ? 'Hide' : 'Show';
    }
  });
  $('close').addEventListener('click', closeBackup);
  $('backup-details').addEventListener('click', () => $('details-dialog').showModal());
  $('export').addEventListener('click', () => $('exports').showModal());
  $('help').addEventListener('click', () => $('guide').showModal());
  for (const button of document.querySelectorAll('[data-dismiss]')) {
    button.addEventListener('click', () => button.closest('dialog').close());
  }
  const exportActions = {
    'save-json': saveJson,
    'save-md': saveMarkdown,
    'save-zip': () => save([backup.zipBytes], 'application/zip', stem() + '-decrypted.zip'),
    'save-raw': () => save([backup.plain], 'application/octet-stream', stem() + '-decrypted.' + backup.ext),
  };
  for (const [id, action] of Object.entries(exportActions)) {
    $(id).addEventListener('click', () => {
      if (!backup || $(id).hidden) return;
      action();
      $('exports').close();
    });
  }

  if (/Mac|iPhone|iPad/.test(navigator.platform)) $('modifier').textContent = 'Cmd';
  let light = false;
  $('theme').addEventListener('click', () => {
    light = !light;
    const apply = () => {
      document.documentElement.dataset.theme = light ? 'light' : 'dark';
      document.querySelector('meta[name="theme-color"]').content = light ? '#F5F7F9' : '#050507';
      document.querySelector('meta[name="color-scheme"]').content = light ? 'light' : 'dark';
      const name = light ? 'Switch to dark mode' : 'Switch to light mode';
      $('theme').setAttribute('aria-label', name);
      $('theme').title = name;
    };
    // Never make a transition snapshot of a phrase or an open backup.
    if (!backup && !$('phrase').value && !picked && document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // A second press can cancel the first animation before it is ready.
      document.startViewTransition(apply).ready.catch(error => {
        if (error.name !== 'AbortError') throw error;
      });
    } else apply();
  });

  if (!lib) {
    $('go').disabled = true;
    setStatus('The reader could not load its libraries. Download and verify a fresh copy.', true);
  }
})();
