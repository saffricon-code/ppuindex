// Runs inside each place every 15 minutes. It never sees a code and can't read what it carries.
// 1. Fetches the pieces that belong here this quarter of an hour, always from the newest copy that is complete enough.
// 2. Rebuilds a piece that has gone missing everywhere. 3. Lets go of a piece only after seeing a good copy
// further along its way. The place furthest along never lets go, so two places can't both drop the same piece.
// Places marked "outside" (Cloudflare) don't take turns. They are asked only when the others are short of pieces.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import './rs.js';
const here = dirname(fileURLToPath(import.meta.url)), dir = join(here, 'pieces'), RS = globalThis.RS;
const read = f => JSON.parse(readFileSync(f, 'utf8'));
const me = read(join(here, 'me.json')).place, places = read(join(here, 'places.json')), ring = places.filter(p => !p.outside).length;
const slot = Number(process.env.NOMAD_TICK ?? Math.floor(Date.now() / 9e5)), home = p => (p + slot) % ring, NAME = /^[0-9a-f]{32}\.\d{1,2}\.json$/;
mkdirSync(dir, { recursive: true });
const get = async (i, f) => { for (const base of places[i].at) try { const r = await fetch(base + f + '?t=' + Date.now(), { signal: AbortSignal.timeout(30000) }); if (r.ok) return await r.json(); } catch {} return null; };
const log = (...a) => console.log(`[${places[me].name}]`, ...a), good = async (j, f) => j && await RS.check(j) && RS.file(j) === f;

const held = new Map(), drop = f => { unlinkSync(join(dir, f)); held.delete(f); };
for (const f of readdirSync(dir)) { if (!f.endsWith('.json')) continue; let j = null; try { j = read(join(dir, f)); } catch {} if (await good(j, f)) held.set(f, j); else { unlinkSync(join(dir, f)); log('threw out a damaged piece', f); } }
const lists = await Promise.all(places.map(async (_, i) => i === me ? [...held.keys()] : ((await get(i, 'index.json'))?.pieces || []).filter(f => NAME.test(f))));

for (const id of new Set(lists.flat().map(f => f.split('.')[0]))) {
  const pile = RS.pile(), ask = async is => { await Promise.all(is.flatMap(i => lists[i].filter(f => f.startsWith(id + '.')).map(async f => { const j = i === me ? held.get(f) : await get(i, 'pieces/' + f); if (i === me || await good(j, f)) pile.add(j, i); }))); };
  await ask([...places.keys()].filter(i => !places[i].outside)); let s = pile.best();
  if (!s || s.got.size < s.n) { await ask([...places.keys()].filter(i => places[i].outside)); s = pile.best(); }
  if (!s) continue; if (s.got.size < s.k) { log('too few pieces of', id.slice(0, 8), 'are left to put it together'); continue; }
  for (let p = 0; p < s.n; p++) {
    const f = `${id}.${p}.json`; if (home(p) !== me || held.has(f) && RS.group(held.get(f)) === s.g) continue;
    let j = s.got.get(p), how = 'fetched';
    if (!j) { const one = [...s.got.values()][0]; j = { ...one, p, b: RS.b64(RS.cut(RS.whole(s), s.n, s.k)[p]) }; how = 'rebuilt'; if (!await RS.check(j)) { log('could not rebuild piece', p); continue; } }
    writeFileSync(join(dir, f), JSON.stringify(j)); held.set(f, j); log(how, 'piece', p, 'of', id.slice(0, 8));
  }
  for (const [f, j] of [...held]) {
    if (j.id !== id || home(j.p) === me) continue; const far = i => (home(j.p) - i + ring) % ring, to = (s.at.get(j.p) || []).find(i => i < ring && far(i) < far(me));
    if (RS.group(j) !== s.g) { drop(f); log('dropped an older piece', j.p, 'of', id.slice(0, 8)); }
    else if (to !== undefined) { drop(f); log('let go of piece', j.p, 'of', id.slice(0, 8), 'now at', places[to].name); }
  }
}
const pieces = [...held.keys()].sort(), index = JSON.stringify({ place: places[me].name, pieces, t: Object.fromEntries(pieces.filter(f => held.get(f).t).map(f => [f, held.get(f).t])) }), at = join(here, 'index.json');
if (!existsSync(at) || readFileSync(at, 'utf8') !== index) writeFileSync(at, index);
