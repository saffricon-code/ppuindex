// Runs inside each place once an hour. It never sees a code and can't read what it carries.
// 1. Fetches the pieces that belong here this hour. 2. Rebuilds a piece that has gone missing everywhere.
// 3. Lets go of a piece only after seeing a good copy at its next place.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import './rs.js';
const here = dirname(fileURLToPath(import.meta.url)), dir = join(here, 'pieces'), RS = globalThis.RS;
const read = f => JSON.parse(readFileSync(f, 'utf8'));
const me = read(join(here, 'me.json')).place, places = read(join(here, 'places.json')), R = places.length;
const hour = Number(process.env.NOMAD_TICK ?? Math.floor(Date.now() / 36e5)), home = p => (p + hour) % R;
mkdirSync(dir, { recursive: true });
const get = async (i, f) => { for (const base of places[i].at) try { const r = await fetch(base + f + '?t=' + Date.now(), { signal: AbortSignal.timeout(30000) }); if (r.ok) return await r.json(); } catch {} return null; };
const save = j => writeFileSync(join(dir, RS.file(j)), JSON.stringify(j)), log = (...a) => console.log(`[${places[me].name}]`, ...a);

const held = new Map();
for (const f of readdirSync(dir)) { if (!f.endsWith('.json')) continue; let j = null; try { j = read(join(dir, f)); } catch {} if (await RS.check(j) && f === RS.file(j)) held.set(f, j); else { unlinkSync(join(dir, f)); log('threw out a damaged piece', f); } }
const seen = new Map(); // file name -> places that list it
for (let i = 0; i < R; i++) for (const f of i === me ? [...held.keys()] : ((await get(i, 'index.json'))?.pieces || [])) if (/^[0-9a-f]{32}\.\d{1,2}\.json$/.test(f)) seen.set(f, [...(seen.get(f) || []), i]);
const grab = async f => { if (held.has(f)) return held.get(f); for (const i of seen.get(f) || []) if (i !== me) { const j = await get(i, 'pieces/' + f); if (j && RS.file(j) === f && await RS.check(j)) return j; } return null; };

for (const id of new Set([...seen.keys()].map(f => f.split('.')[0]))) {
  let first = null; for (const f of seen.keys()) if (f.startsWith(id) && (first = await grab(f))) break;
  if (!first) continue;
  for (let p = 0; p < first.n; p++) {
    const f = `${id}.${p}.json`; if (home(p) !== me || held.has(f)) continue;
    let j = await grab(f), how = 'fetched';
    if (!j || RS.group(j) !== RS.group(first)) {
      const got = []; for (let q = 0; q < first.n && got.length < first.k; q++) { const x = q === p ? null : await grab(`${id}.${q}.json`); if (x && RS.group(x) === RS.group(first)) got.push([q, RS.unb64(x.b)]); }
      if (got.length < first.k) { log('piece', p, 'is missing and too few are left to rebuild it'); continue; }
      const b = RS.cut(RS.join(got, first.k, first.len), first.n, first.k)[p]; j = { ...first, p, b: RS.b64(b) }; how = 'rebuilt';
      if (!await RS.check(j)) { log('could not rebuild piece', p); continue; }
    }
    save(j); held.set(f, j); log(how, 'piece', p);
  }
}
for (const [f, j] of [...held]) {
  const to = home(j.p); if (to === me) continue;
  const there = await get(to, 'pieces/' + f);
  if (there && RS.group(there) === RS.group(j) && await RS.check(there)) { unlinkSync(join(dir, f)); held.delete(f); log('let go of piece', j.p, 'now at', places[to].name); }
}
const index = JSON.stringify({ place: places[me].name, pieces: [...held.keys()].sort() }), at = join(here, 'index.json');
if (!existsSync(at) || readFileSync(at, 'utf8') !== index) writeFileSync(at, index);
