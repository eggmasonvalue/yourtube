// Migrate playlists into lanes (context/DECISIONS.md, "Migrations re-triage"). Needs the phone's YouTube tab attached
// (tools/cdp.mjs) and worker/.dev.vars. State lives in scratch/migrate/ (gitignored); every step can be re-run.
//   node tools/migrate.mjs read "Watch later" Info …   read the playlists' videos from the phone
//   node tools/migrate.mjs classify                    classify them through the Worker, paced to Gemini's rate limit; resumable
//   node tools/migrate.mjs plan                        where each video goes; stale and deleted ones are numbered for approval
//   node tools/migrate.mjs apply [n …]                 remove the numbered ones, except n …, which are kept; move the rest
// A video with a lane moves to it; with none it goes to Watch Later. Music and anything unclassified stays put.
// A source left empty is deleted (never Watch Later). Writes add before they remove, and skip what's already done.
import fs from 'node:fs';
import { evaluate } from './cdp.mjs';

const WORKER = 'https://yourtube.eggmasonvalue.workers.dev';
const DIR = 'scratch/migrate', WL = 'Watch later', ANY = 'jNQXAC9IVRw'; // ANY: a video to ask the Save menu about
const TOKEN = fs.readFileSync('worker/.dev.vars', 'utf8').match(/^TOKEN=(.*)$/m)[1].trim();
const load = f => JSON.parse(fs.readFileSync(`${DIR}/${f}.json`, 'utf8'));
const store = (f, x) => (fs.mkdirSync(DIR, { recursive: true }), fs.writeFileSync(`${DIR}/${f}.json`, JSON.stringify(x)));
const wait = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
const worker = async (path, body) => {
  const res = await fetch(WORKER + path, {
    method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
};

// ── YouTube, through the phone's signed-in session ─────────────────────────────
const PAGE_IT = async (endpoint, body) => {
  const sapisid = document.cookie.match(/(?:^|; )(?:SAPISID|__Secure-3PAPISID)=([^;]+)/)?.[1], ts = Math.floor(Date.now() / 1000);
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${ts} ${sapisid} ${location.origin}`));
  const hash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  const r = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, { method: 'POST', credentials: 'include', headers: {
    'content-type': 'application/json', 'x-youtube-client-name': String(ytcfg.get('INNERTUBE_CONTEXT_CLIENT_NAME')),
    'x-youtube-client-version': ytcfg.get('INNERTUBE_CLIENT_VERSION'), 'x-origin': location.origin,
    'x-goog-authuser': ytcfg.get('SESSION_INDEX') ?? '0', authorization: `SAPISIDHASH ${ts}_${hash}` },
    body: JSON.stringify({ context: ytcfg.get('INNERTUBE_CONTEXT'), ...body }) });
  return r.json();
};
const it = (endpoint, body) => evaluate(`(${PAGE_IT})(${JSON.stringify(endpoint)}, ${JSON.stringify(body)})`);
const find = (o, p, acc = []) => {
  if (o && typeof o === 'object') { if (p(o)) acc.push(o); for (const v of Object.values(o)) find(v, p, acc); }
  return acc;
};
const text = t => t?.runs?.map(r => r.text).join('') ?? t?.simpleText;

const playlists = async () => ({ [WL]: 'WL', ...Object.fromEntries(
  find(await it('playlist/get_add_to_playlist', { videoIds: [ANY] }), o => o.playlistAddToOptionRenderer)
    .map(({ playlistAddToOptionRenderer: o }) => [text(o.title), o.playlistId])) });
const videos = async pid => {
  const out = [];
  for (let r = await it('browse', { browseId: `VL${pid}` }), k; ; r = await it('browse', { continuation: k })) {
    out.push(...find(r, o => o.playlistVideoRenderer).map(({ playlistVideoRenderer: v }) =>
      ({ id: v.videoId, title: text(v.title), channel: text(v.shortBylineText) })));
    if (!(k = find(r, o => o.continuationCommand?.token)[0]?.continuationCommand.token)) return out;
  }
};
const edit = async (playlistId, ids, add) => {
  for (let i = 0; i < ids.length; i += 25) { // gently: whether YouTube throttles bursts is untested
    const r = await it('browse/edit_playlist', { playlistId, actions: ids.slice(i, i + 25).map(id => add
      ? { action: 'ACTION_ADD_VIDEO', addedVideoId: id } : { action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', removedVideoId: id }) });
    if (r.status !== 'STATUS_SUCCEEDED') throw new Error(`${playlistId}: ${r.status ?? JSON.stringify(r.error)}`);
    await wait(2000);
  }
};

// ── Steps ──────────────────────────────────────────────────────────────────────
const steps = {
  async read(...names) {
    const ids = await playlists(), sources = {};
    for (const name of names) {
      if (!ids[name]) throw new Error(`no playlist "${name}"; have: ${Object.keys(ids).join(', ')}`);
      sources[name] = { pid: ids[name], videos: await videos(ids[name]) };
      console.log(`${name}: ${sources[name].videos.length}`);
    }
    store('sources', sources);
  },

  // ~2,850 tokens a video against Gemini's 50k/minute: 15 a minute. A video still failing after 5 tries is left unclassified.
  async classify() {
    const ids = [...new Set(Object.values(load('sources')).flatMap(s => s.videos.map(v => v.id)))];
    const state = fs.existsSync(`${DIR}/state.json`) ? load('state') : {}, tries = {};
    const open = () => ids.filter(id => (!state[id] || state[id].pending) && (tries[id] ?? 0) < 5);
    Object.assign(state, await worker('/classify', { ids }));
    while (open().length) {
      const batch = open().slice(0, 15), t0 = Date.now();
      batch.forEach(id => tries[id] = (tries[id] ?? 0) + 1);
      Object.assign(state, await worker('/classify', { ids: batch, wait: true }).catch(e => (console.log(e.message), {})));
      store('state', state);
      console.log(`${new Date().toISOString().slice(11, 19)} ${ids.length - open().length}/${ids.length} settled`);
      await wait(65000 - (Date.now() - t0));
    }
    store('state', Object.assign(state, await worker('/classify', { ids })));
    console.log('done');
  },

  plan() {
    const state = load('state'), now = Date.now(), plan = {};
    for (const [name, { videos }] of Object.entries(load('sources'))) for (const v of videos) (plan[v.id] ??= { ...v, from: [] }).from.push(name);
    let n = 0;
    for (const p of Object.values(plan)) {
      const d = state[p.id] ?? {}, age = (now - d.published) / 864e5;
      p.lane = d.keep;
      [p.to, p.why] = d.gone ? ['remove', 'deleted or private']
        : !d.lanes ? [null, d.music ? 'music' : 'unclassified']
        : d.shelf != null && age > d.shelf ? ['remove', `${d.shelf}-day shelf life, ${Math.round(age)} days old`]
        : [d.keep ?? WL, d.keep ? 'lane' : 'no lane'];
      if (p.to === 'remove') p.n = ++n;
    }
    store('plan', plan);
    const tally = {};
    for (const p of Object.values(plan)) for (const f of p.from) (tally[f] ??= {})[p.to ?? `stays (${p.why})`] = (tally[f][p.to ?? `stays (${p.why})`] ?? 0) + 1;
    for (const [f, t] of Object.entries(tally)) console.log(`${f}:`, Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k} ${c}`).join(', '));
    console.log(`\nTo remove (${n}):`);
    for (const p of Object.values(plan).filter(p => p.n).sort((a, b) => a.n - b.n))
      console.log(`${p.n}. ${p.title} — ${p.channel ?? '?'} · ${p.from.join(', ')} · ${p.why}`);
  },

  async apply(...kept) {
    const rows = Object.values(load('plan')), sources = load('sources'), lists = await playlists();
    for (const p of rows.filter(p => p.to === 'remove' && kept.includes(String(p.n)))) {
      p.to = p.lane ?? WL;
      worker('/correct', { id: p.id, kind: 'stale', lane: p.lane ?? null }).catch(() => {}); // it outlived its shelf life
    }
    const dests = Object.groupBy(rows.filter(p => p.to && p.to !== 'remove'), p => p.to);
    for (const [dest, ps] of Object.entries(dests)) {
      const have = new Set(lists[dest] ? (await videos(lists[dest])).map(v => v.id) : []);
      const add = ps.map(p => p.id).filter(id => !have.has(id)), added = add.length;
      if (add.length && !lists[dest]) lists[dest] = (await it('playlist/create', { title: dest, privacyStatus: 'PRIVATE', videoIds: add.splice(0, 1) })).playlistId;
      await edit(lists[dest], add, true);
      console.log(`${dest}: +${added}`);
    }
    for (const [name, { pid }] of Object.entries(sources)) {
      const have = new Set((await videos(pid)).map(v => v.id));
      const leaving = rows.filter(p => p.from.includes(name) && p.to && p.to !== name && have.has(p.id)).map(p => p.id);
      await edit(pid, leaving, false);
      const empty = leaving.length === have.size;
      if (empty && pid !== 'WL') await it('playlist/delete', { playlistId: pid });
      console.log(`${name}: -${leaving.length}${empty && pid !== 'WL' ? ', deleted' : ''}`);
    }
  },
};

const [step, ...args] = process.argv.slice(2);
if (!steps[step]) console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').match(/^(\/\/.*\n)+/)[0]);
else await steps[step](...args);
