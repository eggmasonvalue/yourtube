// ==UserScript==
// @name         YourTube
// @namespace    yourtube
// @version      0.4.9
// @description  Text-first YouTube: subscriptions sorted into lanes, Keep, typed intent, and Gemini "Ask" per video.
// @author       eggmasonvalue
// @license      MIT
// @homepageURL  https://github.com/eggmasonvalue/yourtube
// @supportURL   https://github.com/eggmasonvalue/yourtube/issues
// @match        https://m.youtube.com/*
// @run-at       document-idle
// @grant        none
// @inject-into  page
// @updateURL    https://raw.githubusercontent.com/eggmasonvalue/yourtube/main/src/yourtube.user.js
// @downloadURL  https://raw.githubusercontent.com/eggmasonvalue/yourtube/main/src/yourtube.user.js
// ==/UserScript==

(() => {
  'use strict';
  window.__yourtube?.destroy();
  const cleanups = [];

  // ── DOM helpers (the page enforces Trusted Types: no innerHTML) ─────────────
  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat().filter(k => k != null && k !== false));
    return el;
  };
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}, ...kids) => {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  };
  const icon = (d, cls = '') => svg('svg', { viewBox: '0 0 24 24', class: `yt-icon ${cls}` }, svg('path', { d }));
  const GEMINI = [['0', '#4285f4'], ['.55', '#9b72cb'], ['1', '#d96570']]; // gradient stops, shared by CSS/SVG/canvas
  const ICONS = {
    spark: 'M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81',
    send: 'M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a1 1 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z',
    close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    play: 'M8 5.14v13.72a1 1 0 001.5.86l11-6.86a1 1 0 000-1.72l-11-6.86A1 1 0 008 5.14z',
    more: 'M12 8a2 2 0 100-4 2 2 0 000 4zm0 2a2 2 0 100 4 2 2 0 000-4zm0 6a2 2 0 100 4 2 2 0 000-4z',
    bookmark: 'M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2zm0 15l-5-2.18L7 18V5h10v13z',
    bookmarked: 'M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z',
    listen: 'M12 3a9 9 0 00-9 9v7c0 1.1.9 2 2 2h4v-8H5v-1a7 7 0 0114 0v1h-4v8h4c1.1 0 2-.9 2-2v-7a9 9 0 00-9-9z',
    check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
    later: 'M12 2a10 10 0 100 20 10 10 0 000-20zm0 18a8 8 0 110-16 8 8 0 010 16zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
    lane: 'M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z',
    not: 'M12 2a10 10 0 100 20 10 10 0 000-20zM4 12a8 8 0 0112.9-6.31L5.69 16.9A7.9 7.9 0 014 12zm8 8a7.9 7.9 0 01-4.9-1.69L18.31 7.1A8 8 0 0112 20z',
    sort: 'M3 18h6v-2H3v2zM3 6v2h18V6H3zm0 7h12v-2H3v2z',
  };

  // ── YouTube data helpers ────────────────────────────────────────────────────
  const text = x => x == null ? '' : typeof x === 'string' ? x
    : x.content ?? x.simpleText ?? x.runs?.map(r => r.text).join('') ?? '';
  const findAll = (o, pred, acc = []) => {
    if (o && typeof o === 'object') {
      if (pred(o)) acc.push(o);
      for (const v of Object.values(o)) findAll(v, pred, acc);
    }
    return acc;
  };
  const isDuration = s => /^(\d+:)?\d{1,2}:\d{2}$/.test(s);
  const seconds = ts => ts.split(':').reduce((acc, n) => acc * 60 + +n, 0);
  // vnd.youtube: is the YouTube app's own scheme. Unlike intent:// URLs, installed web apps (PWA) allow it,
  // and the app accepts any youtube.com path after it: videos (&t=), mixes (&list=), playlist pages.
  // Keep the host empty (vnd.youtube:///path): with a host, installed web apps silently drop the navigation.
  const openInApp = path => {
    location.href = `vnd.youtube://${path}`;
  };

  // Innertube: same-origin calls with the signed-in session. x-goog-authuser picks the signed-in Google account
  // the page uses; without it, requests silently go to account 0 (empty playlists when YouTube runs on another).
  const innertube = async (endpoint, body) => {
    const sapisid = document.cookie.match(/(?:^|; )(?:SAPISID|__Secure-3PAPISID)=([^;]+)/)?.[1];
    const ts = Math.floor(Date.now() / 1000);
    const digest = sapisid && await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${ts} ${sapisid} ${location.origin}`));
    const hash = digest && [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    const res = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        'x-youtube-client-name': String(ytcfg.get('INNERTUBE_CONTEXT_CLIENT_NAME')),
        'x-youtube-client-version': ytcfg.get('INNERTUBE_CLIENT_VERSION'),
        'x-origin': location.origin,
        'x-goog-authuser': ytcfg.get('SESSION_INDEX') ?? '0',
        ...(hash && { authorization: `SAPISIDHASH ${ts}_${hash}` }),
      },
      body: JSON.stringify({ context: ytcfg.get('INNERTUBE_CONTEXT'), ...body }),
    });
    if (!res.ok) throw new Error(`${endpoint}: HTTP ${res.status}`);
    return res.json();
  };
  const nextToken = r => findAll(r, o => o.continuationCommand?.token)[0]?.continuationCommand.token
    ?? findAll(r, o => o.nextContinuationData)[0]?.nextContinuationData.continuation;

  // The Worker: classification, the fresh set, typed intent, corrections. Its token (and optional custom URL)
  // are set once on the device in localStorage, never in this public script; without a token, the script works as before.
  const WORKER = (localStorage.getItem('yourtube.worker') || 'https://yourtube.eggmasonvalue.workers.dev').replace(/\/$/, '');
  const TOKEN = localStorage.getItem('yourtube.token');
  const worker = async (path, body = {}, method = 'POST') => {
    const res = await fetch(WORKER + path, { method, headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
    return json;
  };

  // The Worker classifies uploads from the channels I subscribe to; it learns them from here, at most daily.
  const syncChannels = async () => {
    if (Date.now() - (+localStorage.getItem('yourtube.synced') || 0) < 864e5) return;
    const ids = new Set();
    for (let r = await innertube('browse', { browseId: 'FEchannels' }), k; ; r = await innertube('browse', { continuation: k })) {
      for (const c of findAll(r, o => o.channelListItemRenderer)) ids.add(c.channelListItemRenderer.channelId);
      if (!(k = nextToken(r))) break;
    }
    if (ids.size) await worker('/channels', { ids: [...ids] }, 'PUT');
    localStorage.setItem('yourtube.synced', Date.now());
  };

  // One toast at a time, above the bottom bar; action is [label, fn].
  const toast = (() => {
    let el, timer;
    return (msg, action) => {
      el?.remove();
      clearTimeout(timer);
      el = h('div', { class: 'yt-toast' }, h('span', {}, msg),
        action && h('button', { onclick: () => { el.remove(); action[1](); } }, action[0]));
      document.body.append(el);
      timer = setTimeout(() => el.remove(), 5000);
    };
  })();

  // A bottom sheet sized to its content; tapping outside closes it.
  const sheet = (...kids) => {
    const wrap = h('div', { class: 'yt-sheet-wrap', onclick: e => e.target === wrap && wrap.remove() },
      h('div', { class: 'yt-sheet yt-picker' }, h('div', { class: 'yt-handle' }), ...kids));
    document.body.append(wrap);
    return wrap;
  };
  // The typed-intent box. find(text) → matching ids; show(intent) re-renders with { text, ids?: Set, error? }, or null when cleared.
  const intentBox = (find, show) => {
    let cur = null;
    const set = v => { cur = v; clearBtn.hidden = !v; show(v); };
    const search = async e => {
      e.preventDefault();
      const text = input.value.trim(), it = { text };
      if (!text) return clear();
      input.blur();
      set(it);
      try { it.ids = new Set(await find(text)); } catch (err) { it.error = `Couldn't search: ${err.message}`; }
      if (cur === it) show(it);
    };
    const clear = () => { input.value = ''; set(null); };
    // A textarea (not <input>) so Chromium doesn't overlay its autofill accessory bar above the keyboard.
    const input = h('textarea', { rows: 1, placeholder: 'What are you in the mood for?', enterkeyhint: 'search', autocomplete: 'off',
      onkeydown: e => { if (e.key === 'Enter') search(e); } });
    const clearBtn = h('button', { type: 'button', class: 'yt-icon-btn', 'aria-label': 'Clear', hidden: true, onclick: clear }, icon(ICONS.close));
    return h('form', { class: 'yt-intent', onsubmit: search }, icon(ICONS.spark, 'yt-gemini'), input, clearBtn);
  };
  const ago = ms => {
    const m = (Date.now() - ms) / 6e4;
    for (const [n, unit] of [[525600, 'year'], [43200, 'month'], [10080, 'week'], [1440, 'day'], [60, 'hour'], [1, 'minute']])
      if (m >= n) { const k = Math.floor(m / n); return `${k} ${unit}${k > 1 ? 's' : ''} ago`; }
    return 'just now';
  };

  // ── Feed cards → text rows ──────────────────────────────────────────────────
  // Each adapter maps a card's renderer data to { id, title, channel, channelUrl?, rest[], length, url?, playlist? }.
  // Searches are scoped to small subtrees: the full data includes large menu/command objects.
  const channelUrlOf = (...nodes) => {
    for (const n of nodes) {
      const cmd = findAll(n, o => o.webCommandMetadata?.webPageType === 'WEB_PAGE_TYPE_CHANNEL')[0];
      if (cmd?.webCommandMetadata?.url) return cmd.webCommandMetadata.url.replace(/^https?:\/\/[^/]+/, '');
      const ep = findAll(n, o => o.browseEndpoint?.browseId?.startsWith('UC'))[0];
      if (ep) return ep.browseEndpoint.canonicalBaseUrl || `/channel/${ep.browseEndpoint.browseId}`;
    }
    return null;
  };
  const channelVideosUrl = url => {
    if (!url) return null;
    const clean = url.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\/featured$/, '');
    return /^\/(?:@[^/]+|(?:channel|c|user)\/[^/]+)$/.test(clean) ? `${clean}/videos` : url;
  };
  const lengthOf = d => text(d.lengthText)
    || text(findAll(d.thumbnailOverlays, o => o.thumbnailOverlayTimeStatusRenderer)[0]?.thumbnailOverlayTimeStatusRenderer.text);
  const adapters = {
    'YT-LOCKUP-VIEW-MODEL': d => {
      const playlist = d.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST';
      if (!playlist && d.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
      const meta = d.metadata?.lockupMetadataViewModel;
      const badges = findAll(d.contentImage, o => o.thumbnailBadgeViewModel).map(o => text(o.thumbnailBadgeViewModel.text));
      const rows = findAll(meta?.metadata, o => Array.isArray(o.metadataParts))
        .map(r => r.metadataParts.map(p => text(p.text)).filter(Boolean))
        .filter(r => r.length);
      const parts = rows.flat();
      const channelUrl = channelUrlOf(meta?.image, meta?.metadata);
      // On channel pages, lockups omit the channel row and show only stats (views · age).
      const noChannel = !playlist && !channelUrl && rows.length === 1 && /\b(views?|watching|ago|streamed|premiered)\b/i.test(parts[0] ?? '');
      return {
        id: d.contentId,
        playlist,
        title: text(meta?.title),
        channel: noChannel ? '' : parts[0],
        channelUrl,
        rest: noChannel ? parts : parts.slice(1),
        length: playlist ? badges[0] : badges.find(isDuration), // "Mix" / "25 videos" for playlists
        url: playlist && (d.rendererContext?.commandContext?.onTap?.innertubeCommand?.commandMetadata?.webCommandMetadata?.url
          ?? `/playlist?list=${d.contentId}`),
      };
    },
    'YTM-VIDEO-WITH-CONTEXT-RENDERER': d => ({
      id: d.videoId,
      title: text(d.headline ?? d.title),
      channel: text(d.shortBylineText ?? d.longBylineText),
      channelUrl: channelUrlOf(d.shortBylineText, d.channelThumbnail, d.longBylineText),
      rest: [text(d.shortViewCountText), text(d.publishedTimeText)],
      length: lengthOf(d),
      noMenu: !d.menu,
    }),
    'YTM-VIDEO-CARD-RENDERER': d => {
      const byline = text(d.bylineText);
      const meta = text(d.metadataText);
      const channelUrl = channelUrlOf(d.bylineText);
      const noChannel = !channelUrl && !meta && /\b(views?|watching|ago|streamed|premiered)\b/i.test(byline);
      return {
        id: d.videoId,
        title: text(d.title),
        channel: noChannel ? '' : byline,
        channelUrl,
        rest: (noChannel ? byline : meta).split(/\s*[•·]\s*/),
        length: lengthOf(d),
        noMenu: !d.menu,
      };
    },
    'YTM-PLAYLIST-VIDEO-RENDERER': d => ({
      id: d.videoId,
      title: text(d.title),
      channel: text(d.shortBylineText),
      channelUrl: channelUrlOf(d.shortBylineText),
      rest: text(d.videoInfo).split(/\s*[•·]\s*/),
      length: lengthOf(d),
    }),
  };
  for (const tag of ['YTM-COMPACT-VIDEO-RENDERER', 'YTM-GRID-VIDEO-RENDERER', 'YTM-CHANNEL-FEATURED-VIDEO-RENDERER']) {
    adapters[tag] = adapters['YTM-VIDEO-WITH-CONTEXT-RENDERER'];
  }
  const CARD_SEL = Object.keys(adapters).map(t => t.toLowerCase()).join(',');

  // Progress lives in the thumbnail overlays: contentImage (lockups) or thumbnailOverlays (older renderers).
  const progressOf = d => {
    const p = findAll(d.contentImage ?? d.thumbnailOverlays, o => typeof o.percentDurationWatched === 'number' || typeof o.startPercent === 'number')[0];
    return p ? (p.percentDurationWatched ?? p.startPercent) : 0;
  };

  // Any card's data → a row item. el (the card on the page, if any) is only a fallback for the channel link.
  const toItem = (tag, d, el) => {
    const v = adapters[tag]?.(d);
    if (!v?.id || !v.title) return null;
    const rawChannelUrl = v.channelUrl
      ?? el?.querySelector('a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]')?.getAttribute('href')
      ?? null;
    return {
      ...v,
      channel: v.channel || '',
      channelUrl: channelVideosUrl(rawChannelUrl),
      url: v.url || `/watch?v=${v.id}`,
      meta: [v.length, ...(v.rest ?? [])].filter(Boolean),
      progress: progressOf(d),
    };
  };

  // Watch progress is drawn as a red bar on the row's bottom divider (CSS var --p); finished videos are dimmed.
  // actions: the trailing buttons (⋮ on YouTube's pages, the bookmark on ours).
  const row = (v, ...actions) => h('div', {
    class: ['yt-row', v.progress >= 95 && 'yt-done', v.playlist && 'yt-playlist'].filter(Boolean).join(' '),
    'data-id': v.id,
    style: v.progress > 0 && `--p:${Math.round(v.progress)}%`,
  },
    h('div', { class: 'yt-main', onclick: () => openInApp(v.url) },
      !!v.channel && (v.channelUrl
        ? h('a', { class: 'yt-channel', href: v.channelUrl, onclick: e => e.stopPropagation() }, v.channel)
        : h('span', { class: 'yt-channel' }, v.channel)),
      h('div', { class: 'yt-title' }, v.title),
      v.meta.length > 0 && h('div', { class: 'yt-meta' }, ...v.meta.map(m => h('span', {}, m)),
        v.sorting && h('span', { class: 'yt-sorting' }, 'sorting…'))),
    !v.playlist && h('button', { class: 'yt-ask', 'aria-label': 'Ask Gemini', onclick: () => ask.open(v) }, icon(ICONS.spark, 'yt-gemini')),
    ...actions);

  // Cards render hidden (see CSS) until they become a row; non-video cards are marked native and shown as-is.
  // Each card is processed once per data object, so rescans (every mutation/scroll frame) cost ~nothing.
  const seen = new WeakMap(); // card element → { data it was rendered from, its row }
  const transform = el => {
    const last = seen.get(el);
    if (last?.data === el.data && (last.row ? last.row.parentNode === el : el.classList.contains('yt-native'))) return;
    last?.row?.remove();
    const v = toItem(el.tagName, el.data, el);
    el.classList.toggle('yt-native', !v);
    el.classList.toggle('yt-x', !!v);
    const r = v && el.appendChild(row(v, !v.noMenu && h('button', {
      class: 'yt-more', 'aria-label': 'More actions',
      onclick: () => el.querySelector('button[aria-label*="ction"], button[aria-label*="More"]')?.click(),
    }, icon(ICONS.more))));
    seen.set(el, { data: el.data, row: r });
  };

  // ── Ask sheet: YouTube's own Gemini "Ask about this video", fetched off-page ─
  const ask = (() => {
    const sessions = new Map(); // videoId → { composer, lastId, log: [{role, text, error}], chips, pending }
    let wrap, body, chipsBox, input, current;

    // Timestamps (optionally a range, optionally parenthesised) become one pill that opens the app there.
    const TS = String.raw`(?:\d+:)?\d{1,2}:\d{2}`;
    const TS_RE = new RegExp(String.raw`\(?\b(${TS})(?:\s*[-–]\s*(${TS}))?\b\)?`, 'g');
    const inline = (s, id) => {
      const out = [];
      for (const part of s.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/)) {
        if (/^\*\*.+\*\*$/.test(part)) out.push(h('b', {}, ...inline(part.slice(2, -2), id)));
        else if (/^\*.+\*$/.test(part)) out.push(h('i', {}, ...inline(part.slice(1, -1), id)));
        else {
          let last = 0;
          for (const m of part.matchAll(TS_RE)) {
            out.push(part.slice(last, m.index).replace(/\s+$/, ' '),
              h('a', { class: 'yt-ts', onclick: () => openInApp(`/watch?v=${id}&t=${seconds(m[1])}`) }, icon(ICONS.play), m[2] ? `${m[1]}–${m[2]}` : m[1]));
            last = m.index + m[0].length;
          }
          out.push(part.slice(last));
        }
      }
      return out;
    };
    const markdown = (md, id) => md.split('\n').filter(l => l.trim()).map(line => {
      const heading = line.match(/^#{1,6}\s+(.*)/);
      if (heading) return h('div', { class: 'yt-h' }, ...inline(heading[1], id));
      const bullet = line.match(/^\s*[*-]\s+(.*)/);
      if (bullet) return h('div', { class: 'yt-li' }, ...inline(bullet[1], id));
      return h('p', {}, ...inline(line, id));
    });

    const shimmer = () => h('div', { class: 'yt-shimmer' }, ...[92, 100, 76, 88, 54].map(w => h('i', { style: `width:${w}%` })));

    const render = () => {
      if (!current) return;
      const id = current.id, s = sessions.get(id);
      body.replaceChildren(...s.log.map(m => m.role === 'user'
        ? h('div', { class: 'yt-user' }, m.text)
        : h('div', { class: `yt-bot${m.error ? ' yt-err' : ''}` }, ...markdown(m.text, id))));
      if (s.pending) body.append(shimmer());
      else if (s.log.some(m => m.role === 'bot' && !m.error)) body.append(h('div', { class: 'yt-disclaimer' }, 'AI can make mistakes, so double-check it.'));
      chipsBox.replaceChildren(...(s.pending ? [] : s.chips).map(c =>
        h('button', { class: 'yt-chip', onclick: () => send(id, c.continuation, c.label) }, icon(ICONS.spark, 'yt-gemini'), c.label)));
      const lastUser = [...body.querySelectorAll('.yt-user')].at(-1);
      (lastUser ?? body.firstElementChild)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };

    // Initial PAyouchat cards use suggestedPromptViewModel; get_panel follow-ups still use flat { text, continuation }.
    const chipsIn = o => [
      ...findAll(o, x => x.suggestedPromptViewModel).map(x => {
        const p = x.suggestedPromptViewModel;
        return { label: text(p.text), continuation: nextToken(p) };
      }),
      ...findAll(o, c => typeof c.continuation === 'string' && text(c.text))
        .map(c => ({ label: text(c.text), continuation: c.continuation })),
    ].filter(c => c.label && c.continuation)
      .filter((c, i, all) => all.findIndex(x => x.label === c.label) === i);
    const composerToken = o => findAll(o, x => x.chatInputViewModel)[0]
      ?.chatInputViewModel.sendUserQueryCommand?.innertubeCommand?.continuationCommand?.token;

    const send = async (id, continuation, label, typed = false) => {
      const s = sessions.get(id);
      const clientMessageId = `youchat-${Date.now()}`;
      s.log.push({ role: 'user', text: label });
      s.pending = true;
      if (current?.id === id) render();
      try {
        const res = await innertube('get_panel', {
          continuation,
          formData: { inputComposerFormData: {
            clientMessageId, playerOffsetMs: '0',
            ...(typed && { userInputText: label }),
            ...(s.lastId && { previousClientMessageId: s.lastId }),
          } },
        });
        const answer = findAll(res.onResponseReceivedCommand ?? res, o => o.youChatItemViewModel)
          .map(o => text(o.youChatItemViewModel.text)).filter(Boolean).join('\n\n');
        s.log.push({ role: 'bot', text: answer || 'No answer returned.', error: !answer });
        s.chips = chipsIn(res);
        s.lastId = clientMessageId;
        s.composer = composerToken(res) ?? s.composer;
      } catch (e) {
        s.log.push({ role: 'bot', text: `Failed: ${e.message}`, error: true });
      }
      s.pending = false;
      if (current?.id === id) render();
    };

    const start = async v => {
      const s = { log: [], chips: [], pending: true };
      sessions.set(v.id, s);
      if (current?.id === v.id) render();
      try {
        const next = await innertube('next', { videoId: v.id });
        const panel = findAll(next, o => o.panelIdentifier === 'PAyouchat' && o.content)[0];
        if (!panel) throw new Error('Ask is not available for this video');
        s.chips = chipsIn(panel);
        s.composer = composerToken(panel);
        const summarize = s.chips.find(c => /summar/i.test(c.label));
        if (summarize) return send(v.id, summarize.continuation, summarize.label);
      } catch (e) {
        s.log.push({ role: 'bot', text: `Failed: ${e.message}`, error: true });
      }
      s.pending = false;
      if (current?.id === v.id) render();
    };

    // Vivaldi overlays the keyboard on the layout viewport; pin the sheet to the *visual* viewport instead.
    const fit = () => {
      if (!wrap) return;
      const vv = visualViewport;
      wrap.style.top = `${vv.offsetTop}px`;
      wrap.style.height = `${vv.height}px`;
    };
    visualViewport.addEventListener('resize', fit);
    visualViewport.addEventListener('scroll', fit);
    cleanups.push(() => { visualViewport.removeEventListener('resize', fit); visualViewport.removeEventListener('scroll', fit); });

    const close = () => { wrap?.remove(); wrap = current = null; document.documentElement.classList.remove('yt-locked'); };

    const open = v => {
      close();
      current = v;
      const submit = e => {
        e.preventDefault();
        const q = input.value.trim(), s = sessions.get(v.id);
        if (!q || s.pending) return;
        if (!s.composer) return s.log.push({ role: 'bot', text: 'Follow-up input unavailable for this video.', error: true }), render();
        input.value = '';
        input.style.height = '';
        send(v.id, s.composer, q, true);
      };
      wrap = h('div', { class: 'yt-sheet-wrap', onclick: e => e.target === wrap && close() },
        h('div', { class: 'yt-sheet' },
          h('div', { class: 'yt-handle' }),
          h('div', { class: 'yt-sheet-head' },
            h('div', { class: 'yt-sheet-title' },
              h('div', { class: 'yt-overline' }, icon(ICONS.spark, 'yt-gemini'), 'Ask Gemini'),
              h('div', { class: 'yt-sheet-video' }, v.title),
              h('div', { class: 'yt-meta' }, [v.channel, ...v.meta].filter(Boolean).join(' · '))),
            h('button', { class: 'yt-icon-btn', 'aria-label': 'Close', onclick: close }, icon(ICONS.close))),
          h('button', { class: 'yt-watch', onclick: () => openInApp(v.url) }, icon(ICONS.play), 'Watch on YouTube'),
          body = h('div', { class: 'yt-sheet-body' }),
          chipsBox = h('div', { class: 'yt-chips' }),
          h('form', { class: 'yt-composer', onsubmit: submit },
            // A textarea (not <input>) so Chromium doesn't overlay its autofill accessory bar above the keyboard.
            input = h('textarea', {
              rows: 1, placeholder: 'Ask about this video', enterkeyhint: 'send', maxlength: 500,
              autocomplete: 'off', autocorrect: 'on', spellcheck: 'true',
              oninput: () => { input.style.height = 'auto'; input.style.height = `${input.scrollHeight}px`; },
              onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey) submit(e); },
            }),
            h('button', { type: 'submit', class: 'yt-send', 'aria-label': 'Send' }, icon(ICONS.send)))));
      document.body.append(wrap);
      document.documentElement.classList.add('yt-locked');
      fit();
      sessions.has(v.id) ? render() : start(v);
    };

    return { open, close };
  })();

  // ── Keep: the bookmark, its toast and the lane picker ───────────────────────
  // Writes are the Save menu's own calls; a lane's playlist is created on the first Keep into it. Where a video went is
  // recorded here as I keep it, because the Save menu's own "contains" flag lags recent writes.
  const keep = (() => {
    const WL = 'Watch later';
    const kept = JSON.parse(localStorage.getItem('yourtube.kept') ?? '{}'); // video id → lane or WL
    const lanes = () => JSON.parse(localStorage.getItem('yourtube.lanes') ?? '[]');
    let lists = JSON.parse(localStorage.getItem('yourtube.lists') ?? 'null'); // playlist title → id
    const remember = l => localStorage.setItem('yourtube.lists', JSON.stringify(lists = l));

    const saveMenu = async id => {
      const opts = findAll(await innertube('playlist/get_add_to_playlist', { videoIds: [id] }), o => o.playlistAddToOptionRenderer)
        .map(o => o.playlistAddToOptionRenderer);
      remember(Object.fromEntries(opts.map(o => [text(o.title), o.playlistId])));
      return opts.filter(o => o.containsSelectedVideos === 'ALL').map(o => text(o.title));
    };
    const edit = async (list, ids, add) => {
      if (list !== WL && !lists?.[list]) await saveMenu(ids[0]); // refreshed before ever creating: it may exist already
      const playlistId = list === WL ? 'WL' : lists[list];
      if (!playlistId) {
        if (add) remember({ ...lists, [list]: (await innertube('playlist/create', { title: list, privacyStatus: 'PRIVATE', videoIds: ids })).playlistId });
        return;
      }
      const r = await innertube('browse/edit_playlist', { playlistId, actions: ids.map(id => add
        ? { action: 'ACTION_ADD_VIDEO', addedVideoId: id } : { action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', removedVideoId: id }) });
      if (r.status !== 'STATUS_SUCCEEDED') throw new Error(r.status ?? 'not saved');
    };
    const store = () => localStorage.setItem('yourtube.kept', JSON.stringify(kept));
    const mark = (id, list) => {
      list ? kept[id] = list : delete kept[id];
      store();
      for (const b of document.querySelectorAll(`.yt-keep[data-id="${id}"]`)) {
        b.classList.toggle('on', !!list);
        b.replaceChildren(icon(list ? ICONS.bookmarked : ICONS.bookmark));
      }
      backlog.changed(id, list);
    };
    const machine = id => worker('/classify', { ids: [id], wait: true }).then(r => r[id]).catch(() => null);

    // Move a video between lists; from or to may be null (keep, remove). Add before removing so a failed add never loses the video.
    const move = async (v, d, from, to) => {
      if (from === to) return;
      mark(v.id, to);
      let added = false;
      try {
        if (to) { await edit(to, [v.id], true); added = true; }
        if (from) await edit(from, [v.id], false);
      } catch (e) {
        mark(v.id, added ? to : from);
        return toast(added ? `Saved to ${to}, but couldn't remove from ${from}: ${e.message}` : `Couldn't save: ${e.message}`);
      }
      if (d && to && to !== WL && to !== d.keep) worker('/correct', { id: v.id, kind: 'change', lane: d?.keep ?? null, chose: to }).catch(() => {});
      toast(to ? `Saved to ${to}` : `Removed from ${from}`, to && ['Change', () => picker(v, d)]);
    };
    const not = (v, d, cur) => {
      const lane = d.keep;
      worker('/correct', { id: v.id, kind: 'not', lane }).catch(() => {});
      if (d.lanes) { d.lanes = d.lanes.filter(l => l !== lane); d.unmatched = !d.lanes.length; }
      d.keep = d.lanes?.length === 1 ? d.lanes[0] : null;
      subs.drop(v.id, lane);
      cur === lane ? move(v, d, cur, null) : toast(`Noted: not ${lane}`);
    };

    const picker = (v, d) => {
      const opts = h('div', { class: 'yt-opts' }), acts = h('div', { class: 'yt-acts' }); // lanes scroll; acts stay in reach
      const wrap = sheet(h('div', { class: 'yt-picker-head' }, h('div', { class: 'yt-sheet-video' }, 'Keep in…'), h('div', { class: 'yt-meta' }, v.title)),
        opts, acts);
      const act = f => () => { wrap.remove(); f(); };
      const draw = cur => {
        opts.replaceChildren(...[...lanes(), WL].map(l => h('button', { class: `yt-opt${l === cur ? ' on' : ''}`, onclick: act(() => move(v, d, cur, l)) },
          icon(l === cur ? ICONS.check : l === WL ? ICONS.later : ICONS.lane), l)));
        acts.replaceChildren(...[d?.keep && h('button', { class: 'yt-opt yt-warn', onclick: act(() => not(v, d, cur)) }, icon(ICONS.not), `Not ${d.keep}`),
        cur && h('button', { class: 'yt-opt yt-warn', onclick: act(() => move(v, d, cur, null)) }, icon(ICONS.close), `Remove from ${cur}`)].filter(Boolean));
      };
      draw(kept[v.id]);
      if (!kept[v.id]) saveMenu(v.id).then(has => {
        const cur = has.find(l => l === WL || lanes().includes(l));
        if (cur && wrap.isConnected) { mark(v.id, cur); draw(cur); }
      }).catch(() => {});
    };

    // known(): the video's derived outputs if the page has them; otherwise the Worker classifies it now.
    const button = (v, known) => {
      const b = h('button', {
        class: `yt-keep${kept[v.id] ? ' on' : ''}`, 'data-id': v.id, 'aria-label': 'Keep',
        onclick: async () => {
          b.disabled = true;
          const k = known?.(), d = k === null || (k?.lanes && !k.pending) ? k : await machine(v.id); // null: never classify (Watch Later)
          b.disabled = false;
          if (kept[v.id] || !d?.keep) picker(v, d);
          else move(v, d, null, d.keep);
        },
      }, icon(kept[v.id] ? ICONS.bookmarked : ICONS.bookmark));
      return b;
    };

    // A lane playlist's contents are the truth for what's kept in it.
    const record = (ids, lane) => {
      for (const [id, l] of Object.entries(kept)) if (l === lane) delete kept[id];
      for (const id of ids) kept[id] = lane;
      store();
    };
    const removeAll = async (list, ids) => { await edit(list, ids, false); ids.forEach(id => mark(id, null)); };
    // A lane's playlist may have been created elsewhere (a migration, another device): an id I've never seen refreshes the cache.
    const laneOf = async id => {
      if (!Object.values(lists ?? {}).includes(id)) await saveMenu('jNQXAC9IVRw'); // any video works for listing playlists
      return Object.entries(lists).find(([t, p]) => p === id && lanes().includes(t))?.[0];
    };
    return { button, record, removeAll, laneOf, WL };
  })();

  // ytm-app wipes its SSR children when it hydrates, which can evict a mounted .yt-own page on cold load.
  const own = (() => {
    let cur = null; // { root, onAttach }
    const ensure = () => {
      if (!cur || cur.root.isConnected) return;
      const app = document.querySelector('ytm-app');
      if (app) { app.append(cur.root); cur.onAttach?.(); }
    };
    const mount = (root, onAttach) => {
      cur = { root, onAttach };
      document.documentElement.classList.add('yt-own-on');
      if (!root.isConnected) document.querySelector('ytm-app')?.append(root);
    };
    const unmount = root => {
      if (cur?.root === root) cur = null;
      root?.remove();
      document.documentElement.classList.remove('yt-own-on');
    };
    return { mount, unmount, ensure };
  })();

  // ── Subscriptions: our own list ─────────────────────────────────────────────
  // All is YouTube's own feed, paged as I scroll; rows the Worker hasn't classified are sent to it. Lane, listen, Other
  // and typed intent query the Worker's fresh set (every subscription upload that hasn't gone stale), so they're
  // complete and instant. Music is hidden.
  const subs = (() => {
    const compact = new Intl.NumberFormat('en', { notation: 'compact' });
    const viewsText = n => n == null ? '' : `${compact.format(n)} view${n === 1 ? '' : 's'}`;
    const s = { lanes: new Set(), listen: false, intent: null, order: null }; // empty lanes = All; order: ranked companion lanes
    const info = new Map(), progress = new Map(), views = new Map(), ranks = new Map();
    let root, chips, note, list, more;
    let feed = [], next, busy = false, fresh = { lanes: [], videos: [] }, loaded = 0, polling, rankSeq = 0;

    const freshRow = v => row({ id: v.id, title: v.title, channel: v.channel, channelUrl: `/channel/${v.channelId}/videos`,
      url: `/watch?v=${v.id}`, meta: [v.minutes && (v.minutes < 60 ? `${v.minutes} min` : `${Math.floor(v.minutes / 60)} h ${v.minutes % 60} min`),
        views.get(v.id) ?? viewsText(v.views), ago(v.published)].filter(Boolean), progress: progress.get(v.id) ?? 0 },
    keep.button(v, () => v));
    const feedRow = v => row({ ...v, sorting: !info.get(v.id) || info.get(v.id).pending }, keep.button(v, () => info.get(v.id)));

    const freshView = () => s.lanes.size > 0 || s.listen || !!s.intent;
    const inLane = (v, l) => l === 'Other' ? v.unmatched : v.lanes.includes(l);
    const shown = v => !info.get(v.id)?.music && !info.get(v.id)?.gone;
    const pool = () => s.intent && !s.intent.ids ? []
      : fresh.videos.filter(v => (!s.listen || v.listen) && (!s.intent?.ids || s.intent.ids.has(v.id)));

    const rank = () => {
      const seq = ++rankSeq;
      const picked = [...s.lanes].filter(l => fresh.lanes.includes(l));
      if (!picked.length) return void (s.order = null);
      const key = `${[...picked].sort().join('\0')}|${s.listen ? 1 : 0}`;
      if (ranks.has(key)) return void (s.order = ranks.get(key));
      worker('/related', { lanes: picked, listen: s.listen }).then(order => {
        ranks.set(key, order);
        if (seq === rankSeq) { s.order = order; render(); }
      }).catch(() => {});
    };

    const render = () => {
      const p = pool(), multi = s.lanes.size > 0;
      const rows = multi ? p.filter(v => [...s.lanes].some(l => inLane(v, l))) : p;
      const covered = multi ? new Set(rows.map(v => v.id)) : null;
      const all = [...fresh.lanes, 'Other'];
      const net = l => p.filter(v => !covered.has(v.id) && inLane(v, l)).length;
      const base = s.order ? [...s.order, ...fresh.lanes.filter(l => !s.order.includes(l)), 'Other'] : all;
      const rest = base.filter(l => !s.lanes.has(l));
      // Active lanes float right after All; remaining lanes reorder by companion likelihood, with +0 and Other at the end.
      const ordered = multi
        ? [...[...s.lanes].filter(l => all.includes(l)),
          ...rest.filter(l => l !== 'Other' && net(l) > 0),
          ...rest.filter(l => l !== 'Other' && net(l) === 0),
          ...rest.filter(l => l === 'Other')]
        : all;
      const count = l => {
        if (!multi || s.lanes.has(l)) return String(p.filter(v => inLane(v, l)).length);
        const n = net(l);
        return n ? `+${n}` : '0';
      };
      const toggle = l => {
        const nextLanes = new Set(s.lanes), added = !nextLanes.has(l);
        added ? nextLanes.add(l) : nextLanes.delete(l);
        set({ lanes: nextLanes }, added ? l : null);
      };
      chips.replaceChildren(
        h('button', { class: `yt-chip${s.listen ? ' on' : ''}`, onclick: () => set({ listen: !s.listen }) }, icon(ICONS.listen), 'Listen'),
        h('button', { class: `yt-chip${!multi ? ' on' : ''}`, 'data-lane': 'All', onclick: () => set({ lanes: new Set() }, 'All') }, 'All'),
        ...ordered.map(l => h('button', { class: `yt-chip${s.lanes.has(l) ? ' on' : ''}`, 'data-lane': l, onclick: () => toggle(l) },
          l, h('small', {}, count(l)))));
      note.textContent = !s.intent ? '' : s.intent.error ?? (s.intent.ids ? `${rows.length} matches from subscription uploads still fresh` : 'Looking…');
      list.replaceChildren(...(freshView() ? rows.map(freshRow) : feed.filter(shown).map(feedRow)));
      more.hidden = freshView() || next === null;
    };
    const set = (patch, focus) => {
      Object.assign(s, patch);
      if ('lanes' in patch || 'listen' in patch) rank();
      render();
      if (focus) [...chips.children].find(c => c.dataset.lane === focus)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      fill();
    };

    const classify = async ids => {
      try { for (const [id, d] of Object.entries(await worker('/classify', { ids }))) info.set(id, d); } catch {}
    };
    const load = async () => {
      if (busy || next === null) return;
      busy = true;
      let ok = true;
      try {
        const r = await innertube('browse', next ? { continuation: next } : { browseId: 'FEsubscriptions' });
        next = nextToken(r) ?? null;
        const items = findAll(r, o => o.videoWithContextRenderer)
          .map(o => toItem('YTM-VIDEO-WITH-CONTEXT-RENDERER', o.videoWithContextRenderer)).filter(Boolean);
        for (const v of items) { progress.set(v.id, v.progress); if (v.rest?.[0]) views.set(v.id, v.rest[0]); }
        await classify(items.map(v => v.id));
        feed.push(...items);
        if (!freshView()) list.append(...items.filter(shown).map(feedRow));
        poll();
      } catch (e) { ok = false; toast(`Couldn't load subscriptions: ${e.message}`); }
      busy = false;
      more.hidden = freshView() || next === null;
      if (ok) fill();
    };
    // Keep loading while the end of the list is within two screens.
    const fill = () => { if (root?.isConnected && !freshView() && more.getBoundingClientRect().top < innerHeight * 2) load(); };
    // Rows still being sorted are asked about again each minute; the Worker classifies a few at a time.
    const poll = () => {
      clearTimeout(polling);
      polling = setTimeout(async () => {
        const ids = feed.map(v => v.id).filter(id => !info.get(id) || info.get(id).pending).slice(0, 100);
        if (!ids.length || !root?.isConnected) return;
        await classify(ids);
        if (!freshView()) render();
        poll();
      }, 60e3);
    };
    // "Not <lane>": the video leaves that lane at once.
    const drop = (id, lane) => {
      for (const d of [info.get(id), fresh.videos.find(v => v.id === id)]) {
        if (d?.lanes) {
          d.lanes = d.lanes.filter(l => l !== lane);
          d.unmatched = !d.lanes.length;
          if (d.keep === lane) d.keep = d.lanes.length === 1 ? d.lanes[0] : null;
        }
      }
      if (root?.isConnected) render();
    };

    const refresh = async () => {
      loaded = Date.now();
      feed = [];
      next = undefined;
      const f = worker('/feed').then(r => {
        fresh = r;
        for (const [l, o] of Object.entries(r.related ?? {})) ranks.set(`${l}|0`, o);
        localStorage.setItem('yourtube.lanes', JSON.stringify(r.lanes));
      }).catch(() => {});
      render();
      load();
      await f;
      render();
    };
    const build = () => {
      root = h('div', { class: 'yt-own' },
        intentBox(text => worker('/intent', { text }), intent => set({ intent })),
        chips = h('div', { class: 'yt-chips yt-lanes' }),
        note = h('div', { class: 'yt-note' }),
        list = h('div'),
        more = h('div', { class: 'yt-note yt-more' }, 'Loading…'));
    };
    const mount = () => {
      if (!root) build();
      own.mount(root, fill);
      addEventListener('scroll', fill, { passive: true });
      Date.now() - loaded > 10 * 60e3 ? refresh() : fill();
    };
    const unmount = () => {
      own.unmount(root);
      removeEventListener('scroll', fill);
    };
    return { mount, unmount, drop };
  })();

  // ── Lane playlists: our own list ────────────────────────────────────────────
  // The whole playlist, ordered for watching: soonest to go stale first, evergreen last (oldest saved first). Shelf life
  // never shows on a row; it orders, filters, and finds what has gone stale. Cached on the device, refreshed on open.
  const backlog = (() => {
    const SHELVES = { Weeks: s => s != null && s <= 30, Months: s => s > 30, Evergreen: s => s === null };
    const left = x => x.d?.shelf == null || !x.d.published ? Infinity : x.d.shelf - (Date.now() - x.d.published) / 864e5; // days until stale
    const SORTS = { // pos: place in the playlist, i.e. order saved
      'Soonest stale': (a, b) => left(a) - left(b) || a.pos - b.pos,
      'Recently added': (a, b) => b.pos - a.pos,
      'Oldest added': (a, b) => a.pos - b.pos,
      'Length': (a, b) => a.secs - b.secs,
    };
    const s = { listen: false, shelf: null, sort: 'Soonest stale', menu: false, intent: null }; // intent: Watch Later only, as on Subscriptions
    let root, box, id, lane, plain, items = [], loading = false, loadSeq = 0; // items: { v, d, pos, secs }; plain: Watch Later, YouTube's order, untouched by the machine
    const save = () => localStorage.setItem(`yourtube.lane.${id}`, JSON.stringify(items));

    const render = () => {
      if (!root?.isConnected) return;
      const shown = plain ? items.filter(x => !s.intent || s.intent.ids?.has(x.v.id)) : items.filter(x => (!s.listen || x.d?.listen) && (!s.shelf || SHELVES[s.shelf](x.d?.shelf))).sort(SORTS[s.sort]);
      const stale = plain ? [] : items.filter(x => left(x) < 0 && !x.d.spared); // spared: stale, but I kept it
      root.replaceChildren(...[
        h('div', { class: 'yt-plh' }, h('div', { class: 'yt-plh-title' }, lane),
          h('div', { class: 'yt-meta' }, `${items.length} videos · ${plain ? 'Private' : `${items.filter(x => !(x.v.progress >= 95)).length} to watch`}`)),
        !plain && h('div', { class: 'yt-chips yt-lanes' },
          h('button', { class: `yt-chip${s.listen ? ' on' : ''}`, onclick: () => set({ listen: !s.listen }) }, icon(ICONS.listen), 'Listen'),
          ...Object.keys(SHELVES).map(k => h('button', { class: `yt-chip${s.shelf === k ? ' on' : ''}`, onclick: () => set({ shelf: s.shelf === k ? null : k }) }, k)),
          h('button', { class: 'yt-chip', onclick: () => set({ menu: !s.menu }) }, icon(ICONS.sort), s.sort)),
        s.menu && h('div', { class: 'yt-menu' }, ...Object.keys(SORTS).map(k =>
          h('button', { class: `yt-opt${k === s.sort ? ' on' : ''}`, onclick: () => set({ sort: k, menu: false }) }, icon(k === s.sort ? ICONS.check : ''), k))),
        stale.length > 0 && h('div', { class: 'yt-banner' },
          h('span', {}, `${stale.length} video${stale.length > 1 ? 's have' : ' has'} gone stale`), h('button', { onclick: () => review(stale) }, 'Review')),
        plain && box,
        plain && s.intent && h('div', { class: 'yt-note' }, s.intent.error ?? (s.intent.ids ? `${shown.length} matches in Watch later` : 'Looking…')),
        h('div', {}, ...shown.map(x => row(x.v, keep.button(x.v, () => plain ? null : x.d)))),
        !shown.length && !s.intent && h('div', { class: 'yt-note yt-more' }, loading ? 'Loading…' : items.length ? 'Nothing matches.' : 'Nothing kept here yet.')].filter(Boolean));
    };
    const set = patch => { Object.assign(s, patch); render(); };

    // One sheet, everything ticked. Unticking keeps a video and records that it outlived its shelf life.
    const review = stale => {
      const keepIds = new Set();
      const go = h('button', { class: 'yt-primary', onclick: async () => {
        wrap.remove();
        for (const x of stale) if (keepIds.has(x.v.id)) { x.d.spared = true; worker('/correct', { id: x.v.id, kind: 'stale', lane }).catch(() => {}); }
        save();
        const gone = stale.map(x => x.v.id).filter(v => !keepIds.has(v));
        try { if (gone.length) await keep.removeAll(lane, gone), toast(`Removed ${gone.length} from ${lane}`); }
        catch (e) { toast(`Couldn't remove: ${e.message}`); }
        render();
      } }, `Remove ${stale.length}`);
      const wrap = sheet(
        h('div', { class: 'yt-picker-head' }, h('div', { class: 'yt-sheet-video' }, `Remove ${stale.length} stale video${stale.length > 1 ? 's' : ''}?`),
          h('div', { class: 'yt-meta' }, `From ${lane}. Untick what you still want.`)),
        h('div', { class: 'yt-opts' }, ...stale.map(x => h('label', { class: 'yt-check' },
          h('input', { type: 'checkbox', checked: true, onchange: e => {
            e.target.checked ? keepIds.delete(x.v.id) : keepIds.add(x.v.id);
            go.textContent = `Remove ${stale.length - keepIds.size}`;
          } }),
          h('div', {}, h('div', { class: 'yt-title' }, x.v.title), h('div', { class: 'yt-meta' }, [x.v.channel, ...x.v.meta].join(' · ')))))),
        go);
    };

    const load = async () => {
      const seq = ++loadSeq, at = id, title = lane, isPlain = plain, vs = [], first = !items.length; // first visit: stream rows in as pages arrive
      const cached = Object.fromEntries(items.filter(x => x.d).map(x => [x.v.id, x.d]));
      const entries = (info = {}) => vs.map((v, pos) => ({ v, d: info[v.id], pos, secs: isDuration(v.length) ? seconds(v.length) : 0 }));
      loading = true;
      try {
        for (let r = await innertube('browse', { browseId: `VL${at}` }), k; ; r = await innertube('browse', { continuation: k })) {
          vs.push(...findAll(r, o => o.playlistVideoRenderer).map(o => toItem('YTM-PLAYLIST-VIDEO-RENDERER', o.playlistVideoRenderer)).filter(Boolean));
          if (first && seq === loadSeq) { items = entries(); render(); }
          if (!(k = nextToken(r))) break;
        }
        const info = isPlain || !vs.length ? {} : await worker('/classify', { ids: vs.map(v => v.id) }).catch(() => cached);
        if (seq !== loadSeq) return;
        items = entries(info);
        keep.record(vs.map(v => v.id), title);
        save();
      } catch (e) {
        if (seq !== loadSeq) return;
        toast(`Couldn't load ${title}: ${e.message}`);
      }
      if (seq !== loadSeq) return;
      loading = false;
      render();
    };
    // A video kept elsewhere or removed from this lane (picker, review) leaves the list at once.
    const changed = (vid, list) => {
      if (list === lane || !items.some(x => x.v.id === vid)) return;
      items = items.filter(x => x.v.id !== vid);
      save();
      render();
    };

    const mount = (list, title) => {
      if (id !== list) {
        [id, lane, plain] = [list, title, list === 'WL'];
        Object.assign(s, { listen: false, shelf: null, menu: false, intent: null });
        // Watch Later is searched as it stands: titles, channels and lengths only, nothing stored or classified.
        box = plain && intentBox(text => worker('/intent', { text, videos: items.map(x => ({ id: x.v.id, title: x.v.title, channel: x.v.channel, minutes: Math.round(x.secs / 60) })) }),
          intent => set({ intent }));
        items = JSON.parse(localStorage.getItem(`yourtube.lane.${id}`) ?? '[]');
      }
      root ??= h('div', { class: 'yt-own' });
      own.mount(root, render);
      render();
      load();
    };
    const unmount = () => { loadSeq++; loading = false; own.unmount(root); };
    return { mount, unmount, changed };
  })();

  // ── Installable web app: YouTube ships no manifest, so we provide one ──────
  const installable = () => {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--yt-bg').trim(); // splash + icon tile follow the theme
    // YouTube-like mark (red rounded rect + white play) with a small Gemini spark, drawn in the maskable safe zone.
    const png = size => {
      const c = h('canvas', { width: size, height: size }), g = c.getContext('2d'), u = size / 100;
      g.fillStyle = bg; // tile matches the splash/theme so there is no light square in dark mode
      g.fillRect(0, 0, size, size);
      g.fillStyle = '#ff0033';
      g.beginPath(); g.roundRect(22 * u, 30 * u, 56 * u, 40 * u, 11 * u); g.fill();
      g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineJoin = 'round'; g.lineWidth = 3 * u;
      g.beginPath(); g.moveTo(44 * u, 41 * u); g.lineTo(44 * u, 59 * u); g.lineTo(59 * u, 50 * u); g.closePath(); g.fill(); g.stroke();
      const spark = new Path2D(ICONS.spark), k = (16 * u) / 22;
      const grad = g.createLinearGradient(1, 1, 23, 23); // in the spark's own 24-unit space
      for (const [o, c] of GEMINI) grad.addColorStop(+o, c);
      g.setTransform(k, 0, 0, k, 73 * u - 12 * k, 33 * u - 12 * k);
      g.lineWidth = 5; g.stroke(spark);      // white halo separates the spark from the red
      g.fillStyle = grad;
      g.fill(spark);
      return c.toDataURL('image/png');
    };
    const manifest = {
      name: 'YourTube', short_name: 'YourTube', id: '/?yourtube',
      start_url: `${location.origin}/feed/subscriptions`, scope: `${location.origin}/`,
      display: 'standalone', background_color: bg, theme_color: bg,
      icons: [
        { src: png(192), sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: png(512), sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: 'application/manifest+json' }));
    const link = h('link', { rel: 'manifest', href: url });
    document.querySelectorAll('link[rel=manifest]').forEach(l => l.remove());
    document.head.append(link);
    cleanups.push(() => { link.remove(); URL.revokeObjectURL(url); });
  };

  // ── Styles ──────────────────────────────────────────────────────────────────
  const css = `
    @import url('https://fonts.googleapis.com/css2?family=Google+Sans+Flex:opsz,wdth,wght@6..144,25..151,1..1000&display=swap');
    :root {
      --yt-font: 'Google Sans Flex', 'Google Sans', Roboto, Arial, sans-serif;
      --yt-fg:#1f1f1f; --yt-mute:#5f6368; --yt-bg:#fff; --yt-surface:#f0f4f9; --yt-line:#e3e3e3; --yt-accent:#0b57d0;
      --yt-gemini: linear-gradient(74deg, ${GEMINI.map(([o, c]) => `${c} ${o * 100}%`)});
    }
    /* Follow the system theme live. YouTube's html[dark] lags system changes, and [darker-dark-theme] is a
       palette flag that stays set in light mode, so neither tells us the current theme. */
    @media (prefers-color-scheme: dark) { :root {
      --yt-fg:#e3e3e3; --yt-mute:#9aa0a6; --yt-bg:#131314; --yt-surface:#1e1f20; --yt-line:#2d2f31; --yt-accent:#a8c7fa;
    } }
    html, body, ytm-app, ytm-app * { font-family: var(--yt-font) !important; }

    /* distraction removal */
    ytm-rich-section-renderer, ytm-reel-shelf-renderer, ytm-shorts-lockup-view-model,
    ytm-rich-item-renderer:has(ytm-shorts-lockup-view-model), ytm-backstage-post-thread-renderer,
    mini-game-card-view-model, ytm-statement-banner-renderer,
    ytm-pivot-bar-item-renderer:has(.pivot-shorts) { display:none !important; }
    yt-thumbnail-view-model, .media-item-thumbnail-container, ytm-thumbnail-cover { display:none !important; }

    /* shared */
    .yt-icon { width:20px; height:20px; fill:currentColor; flex:none; }
    .yt-gemini { fill:url(#yt-gemini-grad); }

    /* text rows */
    .yt-x { margin:0 !important; padding:0 !important; }
    ytm-compact-video-renderer.yt-x, ytm-video-card-renderer.yt-x { display:block; }
    /* Hide YouTube's own card from the first frame, so it never flashes before its row is built. */
    :is(${CARD_SEL}):not(.yt-native) > :not(.yt-row) { display:none !important; }
    ytm-rich-item-renderer:has(.yt-x) { margin:0 !important; padding:0 !important; }
    .yt-row { display:flex; gap:4px; align-items:center; padding:11px 8px 11px 16px; white-space:normal;
      border-bottom:1px solid var(--yt-line); color:var(--yt-fg); font:14px/1.35 var(--yt-font);
      background:linear-gradient(#f03, #f03) left bottom / var(--p, 0%) 2px no-repeat border-box; }
    /* Horizontal carousels (e.g. channel Home shelves, Library history) stay scrollable as compact text cards. */
    .horizontal-card-list-cards:has(> .yt-x) { display:flex !important; align-items:stretch; gap:10px;
      padding:0 16px 12px; white-space:normal; scroll-snap-type:x proximity; scroll-padding-inline:16px; }
    .horizontal-card-list-cards > .yt-x { flex:none; width:min(82vw, 310px); scroll-snap-align:start; }
    .rich-shelf-content.scrollable:has(.yt-x) { gap:10px; padding:4px 16px 12px; }
    .rich-shelf-content.scrollable > ytm-rich-item-renderer:has(.yt-x),
    .ytwHorizontalShelfViewModelItems > div:has(> .yt-x) { flex:none; width:min(82vw, 310px) !important; }
    :is(.rich-shelf-content.scrollable, .ytwHorizontalShelfViewModelItems) .yt-x { height:100%; }
    :is(.horizontal-card-list-cards, .rich-shelf-content.scrollable, .ytwHorizontalShelfViewModelItems) .yt-row {
      height:100%; box-sizing:border-box; padding:12px 6px 12px 14px;
      border:1px solid var(--yt-line); border-radius:14px; overflow:hidden; }
    .yt-done .yt-main { opacity:.5; }
    .yt-main { flex:1; min-width:0; }
    .yt-channel { display:block; width:fit-content; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
      color:var(--yt-accent); font-size:13px; font-weight:600; line-height:1.3; letter-spacing:.01em; text-decoration:none; margin-bottom:2px; }
    a.yt-channel:active { opacity:.6; }
    .yt-playlist .yt-channel { color:var(--yt-mute); font-weight:500; }
    .yt-title { font-size:15px; font-weight:450; font-variation-settings:'opsz' 18; letter-spacing:-.005em;
      display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
    .yt-meta { color:var(--yt-mute); font-size:12.5px; margin-top:3px; font-stretch:95%; font-variant-numeric:tabular-nums; }
    .yt-meta span + span::before { content:' · '; }
    .yt-row button { flex:none; border:0; background:none; color:var(--yt-mute); padding:0; display:grid; place-items:center; }
    .yt-row .yt-ask { width:44px; height:44px; border-radius:50%; transition:background .12s ease, transform .1s ease; }
    .yt-row .yt-ask:active { background:var(--yt-surface); transform:scale(.9); }
    .yt-row .yt-ask .yt-icon { width:21px; height:21px; }
    .yt-row .yt-more { width:28px; height:44px; }

    /* ask sheet */
    html.yt-locked, html.yt-locked body { overflow:hidden !important; }
    .yt-sheet-wrap { position:fixed; left:0; right:0; top:0; height:100dvh; z-index:99999; display:flex; align-items:flex-end;
      background:#0008; animation:yt-fade .2s ease; }
    .yt-sheet { width:100%; height:88svh; max-height:calc(100% - 12px); background:var(--yt-bg); color:var(--yt-fg);
      border-radius:28px 28px 0 0; display:flex; flex-direction:column; font:15px/1.6 var(--yt-font);
      animation:yt-up .28s cubic-bezier(.2,.8,.2,1); overflow:hidden; }
    @keyframes yt-up { from { transform:translateY(40%); opacity:.4; } }
    @keyframes yt-fade { from { background:#0000; } }
    .yt-handle { width:32px; height:4px; border-radius:2px; background:var(--yt-mute); opacity:.4; margin:10px auto 2px; flex:none; }
    .yt-sheet-head { display:flex; gap:8px; align-items:flex-start; padding:8px 12px 0 20px; flex:none; }
    .yt-sheet-title { flex:1; min-width:0; }
    .yt-overline { display:flex; align-items:center; gap:6px; font-size:13px; font-weight:600; letter-spacing:.01em;
      background:var(--yt-gemini); -webkit-background-clip:text; background-clip:text; color:transparent; }
    .yt-overline .yt-icon { width:16px; height:16px; }
    .yt-sheet-video { font-size:17px; font-weight:500; line-height:1.3; margin-top:6px;
      display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
    .yt-icon-btn { border:0; background:none; color:var(--yt-mute); width:40px; height:40px; border-radius:50%; display:grid; place-items:center; flex:none; }
    .yt-watch { align-self:flex-start; margin:12px 20px 4px; border:0; border-radius:20px; padding:8px 16px 8px 12px;
      display:flex; align-items:center; gap:6px; background:var(--yt-surface); color:var(--yt-fg); font:500 13.5px var(--yt-font); flex:none; }
    .yt-watch .yt-icon { width:18px; height:18px; }
    .yt-sheet-body { flex:1; overflow-y:auto; padding:4px 20px 20px; overscroll-behavior:contain;
      border-top:1px solid var(--yt-line); margin-top:10px; }
    .yt-user { margin:18px 0 6px auto; width:fit-content; max-width:85%; background:var(--yt-surface);
      padding:10px 16px; border-radius:20px 20px 4px 20px; font-size:14.5px; scroll-margin-top:12px; }
    .yt-bot p { margin:8px 0; }
    .yt-h { font-weight:600; font-size:15.5px; margin:16px 0 4px; }
    .yt-li { padding-left:18px; position:relative; margin:8px 0; }
    .yt-li::before { content:''; position:absolute; left:4px; top:.7em; width:5px; height:5px; border-radius:50%; background:var(--yt-mute); }
    .yt-ts { display:inline-flex; align-items:center; gap:2px; vertical-align:1px; padding:0 8px 0 5px; margin:0 1px;
      border-radius:10px; background:var(--yt-surface); color:var(--yt-accent); font-size:12.5px; font-weight:500;
      line-height:20px; text-decoration:none; font-variant-numeric:tabular-nums; white-space:nowrap; }
    .yt-ts .yt-icon { width:12px; height:12px; }
    .yt-err { color:#d93025; }
    .yt-disclaimer { color:var(--yt-mute); font-size:12px; margin-top:16px; }
    .yt-shimmer { display:grid; gap:10px; margin:18px 0; }
    .yt-shimmer i { height:12px; border-radius:6px; opacity:.35;
      background:linear-gradient(90deg, ${[...GEMINI, GEMINI[0]].map(([, c]) => c)}) 0 0/300% 100%; animation:yt-shim 1.6s linear infinite; }
    @keyframes yt-shim { to { background-position:-300% 0; } }
    .yt-chips { display:flex; gap:8px; overflow-x:auto; padding:10px 16px 2px; flex:none; scrollbar-width:none; }
    .yt-chips:empty { display:none; }
    .yt-chip { flex:none; display:flex; align-items:center; gap:6px; border:1px solid var(--yt-line); background:var(--yt-bg);
      color:var(--yt-fg); border-radius:18px; padding:7px 14px 7px 10px; font:13.5px var(--yt-font); }
    .yt-chip .yt-icon { width:14px; height:14px; }
    .yt-composer { display:flex; align-items:flex-end; gap:4px; margin:10px 12px 12px; padding:4px 4px 4px 18px;
      border-radius:28px; background:var(--yt-surface); flex:none; }
    .yt-composer textarea { flex:1; min-width:0; border:0; outline:0; background:none; color:var(--yt-fg); font:15px/1.4 var(--yt-font);
      padding:10px 0; resize:none; box-sizing:border-box; height:41px; min-height:0 !important; max-height:120px; }
    .yt-send { border:0; width:40px; height:40px; border-radius:50%; background:var(--yt-accent); color:var(--yt-bg); display:grid; place-items:center; }
    .yt-send .yt-icon { width:18px; height:18px; }

    /* our own lists */
    html.yt-own-on ytm-app > .page-container { display:none !important; }
    .yt-own { padding:4px 0 72px; min-height:100vh; box-sizing:border-box; color:var(--yt-fg); font:14px/1.35 var(--yt-font); }
    .yt-intent { display:flex; align-items:center; gap:10px; margin:4px 12px 0; padding:0 4px 0 14px; border-radius:22px; background:var(--yt-surface); }
    .yt-intent .yt-icon { width:18px; height:18px; }
    .yt-intent textarea { flex:1; min-width:0; border:0; outline:0; background:none; color:var(--yt-fg); font:14.5px/1.4 var(--yt-font);
      padding:10px 0; resize:none; height:41px; min-height:0 !important; box-sizing:border-box; }
    .yt-intent .yt-icon-btn[hidden] { display:none; }
    .yt-lanes { padding:10px 12px 8px; }
    .yt-lanes .yt-chip { padding:6px 12px; }
    .yt-lanes .yt-chip:first-child { padding-left:10px; }
    .yt-chip.on { background:var(--yt-fg); color:var(--yt-bg); border-color:var(--yt-fg); }
    .yt-chip small { font-size:11.5px; opacity:.6; }
    .yt-note { color:var(--yt-mute); font-size:12.5px; padding:0 16px 6px; }
    .yt-note:empty, .yt-more[hidden] { display:none; }
    .yt-more { padding:16px; text-align:center; }
    .yt-sorting { font-style:italic; }
    .yt-row .yt-keep { width:36px; height:44px; }
    .yt-row .yt-keep.on { color:var(--yt-accent); }

    /* lane picker, toast */
    .yt-sheet.yt-picker { height:auto; padding-bottom:12px; }
    .yt-picker-head { padding:6px 22px 10px; }
    .yt-opts { overflow-y:auto; min-height:0; flex:0 1 auto; }
    .yt-acts:not(:empty) { border-top:1px solid var(--yt-line); padding-top:4px; }
    .yt-opt { display:flex; align-items:center; gap:16px; width:100%; border:0; background:none; color:var(--yt-fg);
      font:15px var(--yt-font); padding:12px 22px; text-align:left; }
    .yt-opt.on { color:var(--yt-accent); font-weight:600; }
    .yt-opt.yt-warn { color:#d93025; }
    .yt-toast { position:fixed; left:12px; right:12px; bottom:72px; z-index:99998; display:flex; align-items:center; gap:8px;
      min-height:44px; box-sizing:border-box; padding:4px 4px 4px 16px; border-radius:12px; background:#303134; color:#e8eaed;
      font:14px var(--yt-font); box-shadow:0 2px 8px #0004; animation:yt-up .2s ease; }
    .yt-toast span { flex:1; }
    .yt-toast button { border:0; background:none; color:#a8c7fa; font:500 14px var(--yt-font); padding:10px 12px; }

    /* lane playlists */
    html.yt-own-on .topbar-transparent-background { background:var(--yt-bg) !important; }
    html.yt-own-on .topbar-transparent-background :is(svg, path) { fill:var(--yt-fg) !important; }
    .yt-plh { padding:12px 16px 2px; }
    .yt-plh-title { font-size:24px; font-weight:600; letter-spacing:-.01em; }
    .yt-menu { margin:0 12px 8px; border-radius:14px; background:var(--yt-surface); overflow:hidden; }
    .yt-menu .yt-opt { padding:10px 16px; }
    .yt-banner { display:flex; align-items:center; margin:2px 12px 8px; padding:4px 4px 4px 14px; border-radius:12px;
      background:#d930251f; color:var(--yt-fg); font-size:13.5px; }
    .yt-banner span { flex:1; }
    .yt-banner button { border:0; background:none; color:var(--yt-accent); font:600 13.5px var(--yt-font); padding:10px 12px; }
    .yt-check { display:flex; gap:14px; align-items:flex-start; padding:10px 22px; }
    .yt-check input { width:20px; height:20px; margin:2px 0 0; accent-color:var(--yt-accent); flex:none; }
    .yt-check .yt-title { font-size:14.5px; -webkit-line-clamp:2; }
    .yt-primary { margin:12px 16px 4px; border:0; border-radius:22px; padding:12px; background:var(--yt-accent); color:var(--yt-bg);
      font:500 15px var(--yt-font); }
  `;
  const style = h('style', { id: 'yourtube-css' }, css);
  document.head.append(style);

  // One shared gradient definition for every spark icon.
  const defs = svg('svg', { style: 'position:absolute;width:0;height:0' },
    svg('linearGradient', { id: 'yt-gemini-grad', x1: 0.18, y1: 0.14, x2: 0.84, y2: 0.86 },
      ...GEMINI.map(([offset, color]) => svg('stop', { offset, 'stop-color': color }))));
  document.body.append(defs);
  cleanups.push(() => { style.remove(); defs.remove(); });

  // ── Wire-up ─────────────────────────────────────────────────────────────────
  // Safety net: any unadapted /watch link ("Play all", post links, future renderers) still opens in the app.
  const onWatchClick = e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target instanceof Element ? e.target : e.target?.parentElement)?.closest('a[href]');
    if (!a || a.closest('.yt-row, .yt-sheet')) return;
    let u;
    try { u = new URL(a.href, location.origin); } catch { return; }
    if (u.origin !== location.origin || u.pathname !== '/watch' || !u.searchParams.get('v')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    openInApp(u.pathname + u.search);
  };
  document.addEventListener('click', onWatchClick, true);
  let queued = false;
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(scan); } };
  const scan = () => {
    queued = false;
    let waiting = false;
    for (const el of document.querySelectorAll(CARD_SEL)) el.data ? transform(el) : (waiting = true);
    if (waiting) setTimeout(schedule, 100); // YouTube may attach .data after inserting the node (card stays hidden meanwhile)
  };
  const observer = new MutationObserver(() => { own.ensure(); schedule(); });
  observer.observe(document.body, { childList: true, subtree: true });
  addEventListener('scroll', schedule, { passive: true }); // catches recycled cards whose .data changed in place
  cleanups.push(() => {
    document.removeEventListener('click', onWatchClick, true);
    observer.disconnect();
    removeEventListener('scroll', schedule);
    document.querySelectorAll('.yt-row').forEach(r => r.remove());
    document.querySelectorAll('.yt-x, .yt-native').forEach(e => e.classList.remove('yt-x', 'yt-native'));
  });
  scan();
  installable();

  // Our own pages replace YouTube's list where we have one (if this device has the Worker's token):
  // Subscriptions, Watch Later, and lane playlists.
  const route = async () => {
    subs.unmount();
    backlog.unmount();
    if (!TOKEN) return;
    const at = location.href, list = location.pathname === '/playlist' && new URLSearchParams(location.search).get('list');
    const lane = list && list !== 'WL' && await keep.laneOf(list).catch(() => null);
    if (location.href !== at) return; // navigated on meanwhile; that navigation routes itself
    if (location.pathname === '/feed/subscriptions') subs.mount();
    else if (lane || list === 'WL') backlog.mount(list, lane || keep.WL);
  };
  navigation.addEventListener('navigatesuccess', route);
  cleanups.push(() => { navigation.removeEventListener('navigatesuccess', route); subs.unmount(); backlog.unmount(); });
  route();
  if (TOKEN) syncChannels().catch(() => {});

  window.__yourtube = { destroy: () => { ask.close(); cleanups.forEach(f => f()); } };
})();
