import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';

const data = new URL('../../../data/datasets/', import.meta.url);
const out = new URL('../public/food/', import.meta.url);
mkdirSync(out, { recursive: true });

const names = [...new Set(['restaurants', 'cafes_bakeries'].flatMap((f) =>
  JSON.parse(readFileSync(new URL(`pocketloop_${f}_v2.json`, data), 'utf8')).venues.flatMap((v) => v.menu.map((m) => m.name))))];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const creditsFile = new URL('credits.json', out);
const credits = existsSync(creditsFile) ? JSON.parse(readFileSync(creditsFile, 'utf8')) : {};
const used = new Set(Object.values(credits));
const headers = { 'User-Agent': 'PocketLoopStudentProject/1.0 (campus prototype)' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  for (let i = 1; i <= 4; i++) {
    const res = await fetch(url, { headers });
    if (res.ok) return res;
    await wait(5000 * i);
  }
  throw new Error('request failed');
}

async function search(q) {
  const params = new URLSearchParams({ action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: '30', gsrsearch: `filemime:image/jpeg ${q}`, prop: 'imageinfo', iiprop: 'url', iiurlwidth: '640' });
  const json = await (await get(`https://commons.wikimedia.org/w/api.php?${params}`)).json();
  return Object.values(json.query?.pages ?? {}).sort((a, b) => a.index - b.index).map((p) => p.imageinfo[0]);
}

const missing = [];
for (const name of names) {
  const file = new URL(`${slug(name)}.jpg`, out);
  if (existsSync(file)) continue;
  const clean = name.replace(/eggless|single|family|platter|party|box|bucket|for \d+|quarter|half|full|slice|\bpack\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const words = clean.split(' ');
  try {
    let pick;
    for (const q of [clean, `${clean} food`, words.slice(-2).join(' '), `${words.at(-1)} food`]) {
      pick = (await search(q)).find((i) => !used.has(i.descriptionurl));
      if (pick) break;
    }
    if (!pick) throw new Error('no photo');
    writeFileSync(file, Buffer.from(await (await get(pick.thumburl)).arrayBuffer()));
    used.add(pick.descriptionurl);
    credits[slug(name)] = pick.descriptionurl;
    writeFileSync(creditsFile, JSON.stringify(credits, null, 2));
    console.log('saved', name);
  } catch {
    missing.push(name);
  }
  await wait(1000);
}
console.log(missing.length ? `Missing (run again): ${missing.join(', ')}` : 'All dishes have a photo.');