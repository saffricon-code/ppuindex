// Runs just before the hourly move. When this website has changed, it locks, cuts and stores a new spare copy.
// A change must be a day old first, so a mistake or a break-in on the real site doesn't reach the spare copy straight away.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import './rs.js'; import './engine.js';
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..'), { RS, AIN } = globalThis;
const read = (f, or) => existsSync(join(here, f)) ? JSON.parse(readFileSync(join(here, f), 'utf8')) : or, put = (f, x) => writeFileSync(join(here, f), JSON.stringify(x));
const site = read('site.json'), stop = t => { console.log('[spare copy]', t); process.exit(0); }; if (!site) stop('nothing to copy here');
const now = Number(process.env.NOMAD_NOW || Date.now()), sha = b => createHash('sha256').update(b).digest('hex');

const names = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 1e8 }).toString().split('\0').filter(f => f && existsSync(join(root, f)) && !/^(nomad|\.github)\//.test(f) && !/^(README|LICEN[CS]E)/i.test(f) && !(site.skip || []).includes(f));
const { files, warn } = AIN.sort(names.map(f => [f, new Uint8Array(readFileSync(join(root, f)))]));
for (const [f, why] of warn) { files.delete(f); console.log('[spare copy] left out', f + ':', why); }
if (!files.has('index.html')) stop('no front page found, so the last good copy stays');
if ([...files.values()].reduce((a, f) => a + f.bytes.length, 0) > 4e7) stop('more than 40 MB, so the last good copy stays');
const mark = sha(JSON.stringify([[...files].map(([p, f]) => [p, sha(f.bytes)]).sort((a, b) => a[0] < b[0] ? -1 : 1), site])), old = read('saved.json', {});
if (old.mark === mark) { if (old.next) put('saved.json', { mark, made: old.made }); stop('up to date'); }
if (old.mark && process.env.NOMAD_FORCE !== 'true') {
  if (old.next?.mark !== mark) { put('saved.json', { ...old, next: { mark, at: now } }); stop('the site changed; it will be copied once the change is a day old'); }
  if (now - old.next.at < 864e5) stop('waiting for the change to be a day old');
}

const enc = new TextEncoder(), dec = new TextDecoder(), remote = new Map(), [n, k] = site.spread || [3, 2], made = new Date(now).toISOString();
for (const [u, mime] of site.remote || []) { const r = await fetch(u, { signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error(u + ' answered ' + r.status); remote.set(u, { mime, bytes: new Uint8Array(await r.arrayBuffer()) }); }
const store = async (id, iv, body) => { const blob = new Uint8Array(12 + body.length); blob.set(iv); blob.set(body, 12); mkdirSync(join(here, 'pieces'), { recursive: true }); for (const j of await RS.make(id, blob, n, k, now)) put('pieces/' + RS.file(j), j); };
const box = await AIN.seal({ host: site.host, name: site.name, made, files, remote }, site.code); await store(box.id, AIN.unb64(box.iv), box.body);

// The site's words, as their own small locked copy, for Claude to answer from.
const E = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', bull: '•', times: '×', deg: '°', euro: '€', pound: '£', rarr: '→', larr: '←', eacute: 'é', euml: 'ë', ecirc: 'ê' };
const plain = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => { try { return e[0] === '#' ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1)) : E[e] ?? E[e.toLowerCase()] ?? m; } catch { return m; } });
function words(h) {
  h = h.replace(/<!--[\s\S]*?-->|<!doctype[^>]*>/gi, ' '); const title = plain((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim(), meta = (h.match(/<meta\b[^>]*\bname=["']description["'][^>]*>/i) || [''])[0], about = plain((meta.match(/\bcontent=(["'])([\s\S]*?)\1/i) || [])[2] || '');
  const t = h.replace(/<(script|style|svg|noscript|template|title)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<br\b[^>]*>|<\/?(p|div|li|h[1-6]|tr|td|th|section|article|header|footer|main|nav|button|option|summary|dt|dd|label)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi, '\n').replace(/<\/?[a-z](?:"[^"]*"|'[^']*'|[^>"'])*>/gi, '');
  return { t: title, x: (about + '\n' + plain(t)).replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim() };
}
if (site.words) {
  const pages = AIN.pages({ files }).filter(p => !/^(home|404|share)\.html$/.test(p)).map(p => { const w = words(dec.decode(files.get(p).bytes)); return { p, t: w.t || p, x: w.x }; });
  if (site.notes?.length) pages.push({ p: 'notes', t: 'Notes about ' + site.host, x: site.notes.map(x => x[0] + '\n' + x[1]).join('\n\n') });
  const iv = crypto.getRandomValues(new Uint8Array(12)), key = await crypto.subtle.importKey('raw', RS.unb64(site.words.key), 'AES-GCM', false, ['encrypt']);
  const z = await new Response(new Blob([JSON.stringify({ host: site.host, made, pages })]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  await store(site.words.id, iv, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(site.words.id) }, key, z)));
}
put('saved.json', { mark, made }); console.log('[spare copy] saved', files.size, 'files');
