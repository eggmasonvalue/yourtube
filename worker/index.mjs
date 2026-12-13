// YourTube Worker: classifies my subscriptions' uploads as they're published, and serves the results to the userscript.
//   YouTube push (WebSub)  GET/POST /hub: a subscribed channel uploads → enrich from the Data API → ask the decision model
//   PUT  /channels {ids}   the subscription list, sent by the userscript
//   POST /classify {ids, wait?} → { id: derived outputs }; ids never seen are classified on the spot (wait: before replying)
//   POST /feed             → { lanes, videos }: subscription uploads that haven't gone stale, newest first
//   POST /intent {text, videos?}    → ids that fit a typed intent, from the fresh set or the videos given
//   POST /related {lanes, listen?}  → unselected lanes ordered by companion likelihood for the current selection
//   POST /correct {id, kind, lane, chose}  → records a correction from normal use
//   cron, every 10 min     renew push subscriptions; retry videos the model couldn't answer
// Answers are cached per video; lanes, shelf life and listen are derived on every read, so a logic change applies at once.
import { providers } from './decide.mjs';
import { questions, sig, fromApi, about, seconds, state, lanes, keepTarget, shelfLife, listen } from './classify.mjs';
import * as config from '../personal/topics.mjs'; // the owner's topics and lanes: private, bring your own

const HOUR = 36e5, DAY = 24 * HOUR;
const HUB = 'https://pubsubhubbub.appspot.com/subscribe';
const LEASE = 10 * DAY;  // asked of the hub; it may grant less, and the verification says how much
const RENEWALS = 30;     // per cron run: 1,422 channels take ~8 h to subscribe, then renewals trickle
const RETRIES = 12;      // videos re-asked per cron run
const SHORT = 180;       // seconds: Shorts and clips are left out of the feed, so aren't asked unless the page asks
const VIEWS_TTL = 2 * HOUR;

const QS = questions(config);
const SIGS = Object.fromEntries(Object.entries(QS).map(([id, q]) => [id, sig(q)]));
const SET = sig(SIGS);

const yt = (env, path, params) =>
  fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams({ ...params, key: env.YT_KEY })}`).then(r => r.json());
const IN = 'IN (SELECT value FROM json_each(?1))';
const topic = channel => `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channel}`;

// ── Classification ─────────────────────────────────────────────────────────────
// Fetch what the model sees for videos not yet enriched, plus the about line of channels not seen before.
// Music is never asked; nor are short uploads, unless the page asked. Premieres and lives wait for the notification
// YouTube sends once they become a video.
const enrich = async (env, list) => {
  const { results } = await env.DB.prepare(`SELECT id FROM videos WHERE meta IS NULL AND id ${IN}`).bind(JSON.stringify(list)).all();
  if (!results.length) return;
  const r = await yt(env, 'videos', { part: 'snippet,contentDetails', id: results.map(v => v.id).join(','),
    fields: 'items(id,snippet(publishedAt,channelId,title,description,channelTitle,tags,categoryId,liveBroadcastContent),contentDetails/duration)' });
  if (r.error) return console.log('enrich', r.error.message);
  const found = r.items ?? [], ready = found.filter(v => v.snippet.liveBroadcastContent === 'none');
  const chans = [...new Set(ready.map(v => v.snippet.channelId))];
  const known = (await env.DB.prepare(`SELECT id, about FROM channels WHERE about IS NOT NULL AND id ${IN}`).bind(JSON.stringify(chans)).all()).results;
  const abouts = Object.fromEntries(known.map(c => [c.id, c.about]));
  const fresh = chans.filter(c => !(c in abouts));
  const fetched = fresh.length ? (await yt(env, 'channels', { part: 'snippet', id: fresh.join(','), fields: 'items(id,snippet/description)' })).items ?? [] : [];
  for (const c of fetched) abouts[c.id] = about(c);
  const gone = results.filter(v => !found.some(f => f.id === v.id));
  await env.DB.batch([
    ...fetched.map(c => env.DB.prepare('INSERT INTO channels (id, about) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET about = ?2').bind(c.id, abouts[c.id])),
    ...ready.map(v => env.DB.prepare(`UPDATE videos SET channel = ?2, published = ?3, category = ?4, meta = ?5,
        ask = CASE WHEN ?4 = 10 OR (ask = 1 AND ?6) THEN NULL ELSE ask END WHERE id = ?1`)
      .bind(v.id, v.snippet.channelId, Date.parse(v.snippet.publishedAt), +v.snippet.categoryId,
        JSON.stringify(fromApi(v, abouts[v.snippet.channelId] ?? '')), +(seconds(v.contentDetails.duration) <= SHORT))),
    ...found.filter(v => !ready.includes(v)).map(v => env.DB.prepare('UPDATE videos SET ask = NULL WHERE id = ?').bind(v.id)),
    ...gone.map(v => env.DB.prepare(`UPDATE videos SET meta = '{}', ask = NULL WHERE id = ?`).bind(v.id)), // private or deleted
  ]);
};

// Ask the decision model the questions each video hasn't been asked in their current wording. No retries here:
// a failure stays pending for the cron, so a request never waits on Gemini's rate limit.
const ask = async (env, list) => {
  const { results } = await env.DB.prepare(`SELECT id, meta, asked FROM videos WHERE ask AND meta IS NOT NULL AND meta != '{}' AND id ${IN}`)
    .bind(JSON.stringify(list)).all();
  const decide = providers.gemini({ key: env.GEMINI_KEY, retries: 0 });
  const writes = await Promise.all(results.map(async row => {
    const asked = JSON.parse(row.asked), { video, channel } = JSON.parse(row.meta);
    const missing = Object.fromEntries(Object.entries(QS).filter(([id]) => asked[id] !== SIGS[id]));
    if (!Object.keys(missing).length) return env.DB.prepare('UPDATE videos SET sig = ?2, ask = NULL WHERE id = ?1').bind(row.id, SET);
    try {
      const { answers } = await decide(state(video, channel), missing);
      return env.DB.prepare('UPDATE videos SET answers = json_patch(answers, ?2), asked = json_patch(asked, ?3), sig = ?4, ask = NULL WHERE id = ?1')
        .bind(row.id, JSON.stringify(answers), JSON.stringify(SIGS), SET);
    } catch (e) {
      console.log('ask', row.id, e.message.slice(0, 200));
      if (/^4(?!29)/.test(e.message)) return env.DB.prepare('UPDATE videos SET ask = 0 WHERE id = ?').bind(row.id); // rejected: don't retry
    }
  }));
  const done = writes.filter(Boolean);
  if (done.length) await env.DB.batch(done);
};

const classify = async (env, list) => { await enrich(env, list); await ask(env, list); };

// What the page reads. Evergreen shelf life is null (JSON has no Infinity). A lane I said a video isn't in is dropped;
// spared: it went stale and I kept it anyway.
const MINE = `(SELECT json_group_array(lane) FROM corrections WHERE video = v.id AND kind = 'not') nots,
  EXISTS (SELECT 1 FROM corrections WHERE video = v.id AND kind = 'stale') spared`;
const derive = row => {
  if (!row?.meta) return { pending: true };
  if (row.meta === '{}') return { gone: true };
  if (row.category === 10) return { music: true };
  const a = JSON.parse(row.answers);
  if (!Object.keys(a).length) return row.ask ? { pending: true } : {}; // a short upload nobody asked about
  const shelf = shelfLife(a), not = JSON.parse(row.nots ?? '[]'), fit = lanes(a, config).filter(l => !not.includes(l));
  return {
    lanes: fit, keep: keepTarget(a, config, not), shelf: shelf === Infinity ? null : shelf, published: row.published,
    listen: listen(a, JSON.parse(row.meta)), unmatched: !fit.length,
    ...(row.spared && { spared: true }),
    ...(row.sig !== SET && row.ask !== 0 && { pending: true }), // some questions are new since it was asked
  };
};

// ── Push notifications (WebSub) ────────────────────────────────────────────────
// The hub confirms a subscription by asking for the challenge back; the lease it grants is recorded.
const verify = async (env, url) => {
  const p = url.searchParams, channel = new URL(p.get('hub.topic') ?? 'x:').searchParams.get('channel_id');
  if (p.get('hub.mode') === 'subscribe') {
    const ok = await env.DB.prepare('UPDATE channels SET lease = ? WHERE id = ? AND subscribed')
      .bind(Date.now() + +p.get('hub.lease_seconds') * 1000, channel).run();
    if (!ok.meta.changes) return new Response(null, { status: 404 });
  }
  return new Response(p.get('hub.challenge'));
};

const signed = async (env, body, header) => {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.TOKEN), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))].map(b => b.toString(16).padStart(2, '0')).join('');
  return header === `sha1=${mac}`;
};

// An upload, or a title or description edit. Only new uploads from subscribed channels are taken; an edit of an
// older video carries its old publish date.
const notified = async (env, req, ctx) => {
  const body = await req.text();
  if (!await signed(env, body, req.headers.get('x-hub-signature'))) return new Response(null, { status: 403 });
  const tag = t => body.match(new RegExp(`<${t}>([^<]+)</${t}>`))?.[1];
  const [id, channel, published] = [tag('yt:videoId'), tag('yt:channelId'), Date.parse(tag('published'))];
  if (id && published > Date.now() - 2 * DAY) {
    const r = await env.DB.prepare(`INSERT INTO videos (id, channel, published, ask) SELECT ?1, ?2, ?3, 1
        WHERE EXISTS (SELECT 1 FROM channels WHERE id = ?2 AND subscribed)
        ON CONFLICT (id) DO UPDATE SET ask = 1 WHERE meta IS NULL`).bind(id, channel, published).run(); // a premiere, now a video
    if (r.meta.changes) ctx.waitUntil(classify(env, [id]));
  }
  return new Response(null, { status: 204 });
};

// Subscribe channels whose lease is missing or ends within a day. The hub verifies asynchronously (and sets the real
// lease); until then the channel's lease is parked so it comes up again in an hour.
const renew = async (env, now = Date.now()) => {
  const { results } = await env.DB.prepare('SELECT id FROM channels WHERE subscribed AND lease < ? ORDER BY lease LIMIT ?').bind(now + DAY, RENEWALS).all();
  if (!results.length) return;
  await Promise.all(results.map(({ id }) => fetch(HUB, { method: 'POST', body: new URLSearchParams({
    'hub.mode': 'subscribe', 'hub.topic': topic(id), 'hub.callback': `${env.ORIGIN}/hub`, 'hub.verify': 'async',
    'hub.secret': env.TOKEN, 'hub.lease_seconds': String(LEASE / 1000) }) })
    .then(r => r.ok || console.log('renew', id, r.status))));
  const park = now + DAY + HOUR;
  await env.DB.prepare(`UPDATE channels SET lease = ?2 WHERE lease < ?2 AND id ${IN}`).bind(JSON.stringify(results.map(c => c.id)), park).run();
};

// ── The fresh set: what lane chips, listen and typed intent query ────────────────────
// Classified uploads from subscribed channels, music excluded, younger than their shelf life; newest first.
const fresh = async env => {
  const { results } = await env.DB.prepare(`SELECT v.*, ${MINE} FROM videos v JOIN channels c ON c.id = v.channel
      WHERE c.subscribed AND v.sig IS NOT NULL AND v.category IS NOT 10 ORDER BY v.published DESC LIMIT 3000`).all();
  const now = Date.now();
  return results.filter(r => (now - r.published) / DAY < shelfLife(JSON.parse(r.answers))).slice(0, 1000);
};

// Typed intent, in one request: the intent is the input, each fresh video one yes/no question (the API takes up to 1,000).
// Typed intent over the fresh set, or over videos the page sends (Watch Later: asked about, never stored).
// The strictness lives in the shared input: put in each question it doubled the tokens; put here it halved loose matches.
const intent = async (env, { text, videos }) => {
  const list = (videos ?? (await fresh(env)).map(r => {
    const { video, minutes } = JSON.parse(r.meta);
    return { id: r.id, title: video.title, channel: video.channelName, minutes };
  })).slice(0, 1000); // the most one request takes
  if (!list.length) return [];
  const qs = Object.fromEntries(list.map(v => [v.id, { ask: `Is this video a good pick for it? "${v.title}" by ${v.channel}${v.minutes ? `, ${v.minutes} min` : ''}.` }]));
  const { answers } = await providers.gemini({ key: env.GEMINI_KEY, retries: 0 })(`What I want to watch right now: ${text}. ` +
    "A video only fits if it plainly matches in subject and in mood or effort; a stretch, a loosely related topic, or a different mood doesn't count.", qs);
  return list.filter(v => answers[v.id] >= 0.5).map(v => v.id);
};

// View counts for the fresh set, cached in one D1 row (1 write per refresh) so lane views match All without burning quota.
const fetchViews = async (env, ids) => {
  const out = {}, chunks = [];
  for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
  const pages = await Promise.all(chunks.map(c => yt(env, 'videos', { part: 'statistics', id: c.join(','), fields: 'items(id,statistics/viewCount)' })));
  pages.forEach((r, i) => {
    if (r.error) return;
    for (const id of chunks[i]) out[id] = null; // remember fetched IDs without a viewCount until TTL
    for (const v of r.items ?? []) if (v.statistics?.viewCount != null) out[v.id] = +v.statistics.viewCount;
  });
  return out;
};
const views = async (env, ids, ctx) => {
  if (!ids.length) return {};
  const row = await env.DB.prepare("SELECT value, at FROM cache WHERE key = 'views'").first();
  const map = row ? JSON.parse(row.value) : {}, at = row?.at ?? 0;
  const save = (v, t) => env.DB.prepare("INSERT INTO cache (key, value, at) VALUES ('views', ?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?1, at = ?2")
    .bind(JSON.stringify(v), t).run();
  if (Date.now() - at > VIEWS_TTL) {
    const refresh = async () => { const m = await fetchViews(env, ids); if (Object.keys(m).length) await save(m, Date.now()); return m; };
    if (!at) return refresh(); // first run: wait so the response already has counts
    ctx.waitUntil(refresh());
    return map;
  }
  const missing = ids.filter(id => !(id in map)).slice(0, 500);
  if (missing.length) {
    const fetched = await fetchViews(env, missing);
    if (Object.keys(fetched).length) {
      Object.assign(map, fetched);
      await save(map, at);
    }
  }
  return map;
};

// Companion-lane ranking for multi-select: asks the decision model which remaining lanes pair best with what's selected now.
const laneDesc = l => {
  const cues = config.lanes[l].map(t => config.topics[t]?.yes).filter(Boolean).join(' ');
  return cues ? `${l} (${cues})` : l;
};
const LANE_SIG = sig(Object.fromEntries(Object.keys(config.lanes).map(l => [l, laneDesc(l)])));
// Precomputed single-lane companion orders, cached per lane-config signature so the first tap is instant (0 ms).
const relatedMap = async env => {
  const all = Object.keys(config.lanes);
  if (all.length <= 1) return {};
  const row = await env.DB.prepare("SELECT value FROM cache WHERE key = 'related'").first();
  const cached = row && JSON.parse(row.value);
  if (cached?.sig === LANE_SIG) return cached.order;
  const qs = {};
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) qs[`p${i}_${j}`] = {
    ask: `Are "${all[i]}" and "${all[j]}" natural companion lanes to browse together in the same sitting?`,
    yes: 'Close in subject matter, mood, or browsing intent.',
    no: 'Unrelated subjects or a jarring shift in mood.',
  };
  const state = `A user is combining YouTube feed lanes in one sitting.\n${all.map(laneDesc).join('\n')}`;
  const { answers } = await providers.gemini({ key: env.GEMINI_KEY, retries: 1 })(state, qs);
  const score = (i, j) => answers[i < j ? `p${i}_${j}` : `p${j}_${i}`] ?? 0;
  const order = Object.fromEntries(all.map((l, i) => [l, all.map((o, j) => [o, j]).filter(([, j]) => j !== i)
    .sort((a, b) => score(i, b[1]) - score(i, a[1])).map(([o]) => o)]));
  await env.DB.prepare("INSERT INTO cache (key, value, at) VALUES ('related', ?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?1, at = ?2")
    .bind(JSON.stringify({ sig: LANE_SIG, order }), Date.now()).run();
  return order;
};
const related = async (env, { lanes: picked = [], listen: audio = false }) => {
  const selected = picked.filter(l => l in config.lanes);
  const rest = Object.keys(config.lanes).filter(l => !selected.includes(l));
  if (!selected.length || rest.length <= 1) return rest;
  const qs = Object.fromEntries(rest.map((l, i) => [`l${i}`, {
    ask: `Would someone browsing the selected lanes likely add "${laneDesc(l)}" to the same session?`,
    yes: 'Close in subject matter, mood, or browsing intent — a natural companion lane to combine right now.',
    no: 'An unrelated subject or a jarring shift in mood for this session.',
  }]));
  const state = `Currently browsing these YouTube feed lanes together: ${selected.map(laneDesc).join('; ')}.` +
    (audio ? ' Looking for videos that work as audio (listening only).' : '');
  const { answers } = await providers.gemini({ key: env.GEMINI_KEY, retries: 0 })(state, qs);
  return rest.map((l, i) => [l, answers[`l${i}`] ?? 0]).sort((a, b) => b[1] - a[1]).map(([l]) => l);
};

// ── Routes ─────────────────────────────────────────────────────────────────────
const routes = {
  'POST /feed': async (env, _, ctx) => {
    const rows = await fresh(env);
    const [counts, rel] = await Promise.all([
      views(env, rows.map(r => r.id), ctx).catch(() => ({})),
      relatedMap(env).catch(() => ({})),
    ]);
    return {
      lanes: Object.keys(config.lanes),
      related: rel,
      videos: rows.map(r => {
        const { video, minutes } = JSON.parse(r.meta);
        return { id: r.id, title: video.title, channel: video.channelName, channelId: r.channel, minutes, published: r.published,
          ...(counts[r.id] != null && { views: counts[r.id] }), ...derive(r) };
      }),
    };
  },
  'POST /intent': intent,
  'POST /related': related,
  'POST /correct': async (env, { id, kind, lane = null, chose = null }) => {
    await env.DB.prepare('INSERT INTO corrections (video, at, kind, lane, chose) VALUES (?, ?, ?, ?, ?)').bind(id, Date.now(), kind, lane, chose).run();
    return { ok: true };
  },
  'POST /classify': async (env, { ids: list, wait = false }, ctx) => {
    const set = JSON.stringify(list), db = env.DB;
    const read = () => db.prepare(`SELECT v.id, v.published, v.meta, v.category, v.answers, v.sig, v.ask, ${MINE} FROM videos v WHERE v.id ${IN}`).bind(set).all();
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO videos (id, ask) SELECT value, 2 FROM json_each(?1)`).bind(set),
      db.prepare(`UPDATE videos SET ask = 2 WHERE id ${IN} AND sig IS NOT ?2 AND meta IS NOT '{}' AND category IS NOT 10 AND ask IS NOT 0`).bind(set, SET),
    ]);
    let { results } = await read();
    const todo = results.filter(r => r.ask).map(r => r.id).slice(0, 20); // the rest wait for the cron
    if (todo.length) {
      const job = classify(env, todo);
      if (wait) { await job; ({ results } = await read()); } else ctx.waitUntil(job); // wait: Keep needs the lane now
    }
    const rows = Object.fromEntries(results.map(r => [r.id, r]));
    return Object.fromEntries(list.map(id => [id, derive(rows[id])]));
  },
  'PUT /channels': async (env, { ids: list }) => {
    const set = JSON.stringify(list);
    await env.DB.batch([
      env.DB.prepare(`UPDATE channels SET subscribed = 0 WHERE subscribed AND id NOT ${IN}`).bind(set),
      env.DB.prepare(`INSERT INTO channels (id, subscribed) SELECT value, 1 FROM json_each(?1) WHERE true
        ON CONFLICT (id) DO UPDATE SET subscribed = 1 WHERE NOT subscribed`).bind(set),
    ]);
    return { channels: list.length };
  },
};

const CORS = {
  'access-control-allow-origin': 'https://m.youtube.com',
  'access-control-allow-methods': 'POST, PUT',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400',
};
const reply = (body, status = 200) => Response.json(body, { status, headers: CORS });

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/hub') return req.method === 'GET' ? verify(env, url) : notified(env, req, ctx);
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (req.headers.get('authorization') !== `Bearer ${env.TOKEN}`) return reply({ error: 'unauthorized' }, 401);
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return reply({ error: 'not found' }, 404);
    try { return reply(await route(env, await req.json(), ctx)); }
    catch (e) { console.log(url.pathname, e.message); return reply({ error: e.message }, 500); } // readable by the page (CORS)
  },
  async scheduled(_, env) {
    await renew(env);
    const { results } = await env.DB.prepare('SELECT id FROM videos WHERE ask ORDER BY ask DESC, published DESC LIMIT ?').bind(RETRIES).all();
    if (results.length) await classify(env, results.map(r => r.id));
  },
};
