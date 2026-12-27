# Map

Where things live and how data moves. Behaviour is in the code; rationale is in [DECISIONS.md](DECISIONS.md).

## Layout

```text
src/yourtube.user.js   the userscript: everything that runs in the m.youtube.com page
worker/                Cloudflare Worker + D1: classification, the fresh set, typed intent, corrections
  index.mjs            routes (listed in its header comment), WebSub, cron, D1 queries, derive()
  classify.mjs         questions and the logic that turns answers into lanes, shelf life, listen, Keep's lane
  decide.mjs           decision-model adapters (Gemini Decision, Clef): one call shape
  schema.sql           D1 tables: channels, videos, corrections, cache
  wrangler.jsonc       bindings, cron, ORIGIN; secrets listed in its comment
tools/                 dev tools that drive the phone's browser over CDP
  cdp.mjs              evaluate JS in the phone tab (CLI, or import { cdp, evaluate })
  cdp-net.mjs          evaluate while capturing /youtubei traffic
  serve.mjs            serve src/ to the phone over adb reverse
  migrate.mjs          migrate playlists into lanes: read → classify → plan → apply
personal/              private repo (yourtube-personal), gitignored: topics.mjs (topics, lanes, unless), analysis
scratch/               gitignored: captures, migration state, keys, throwaway probes
docs/                  README illustrative demo images (light and dark)
context/               these docs
```

## Userscript sections

One IIFE, in order: DOM helpers (`h`, `svg`, `icon`) → YouTube data helpers (`innertube`, `nextToken`, `findAll`,
`openInApp`) → Worker client (`worker`, `syncChannels`) → shared UI (`toast`, `sheet`, `intentBox`, `ago`) → feed
cards to rows (`adapters`, `toItem`, `row`, `transform`) → `ask` (Gemini sheet) → `keep` (bookmark, toast, lane
picker, playlist edits) → `subs` (Subscriptions page) → `backlog` (lane playlists and Watch Later) → `installable`
(web-app manifest) → CSS → wire-up (`MutationObserver` scan for decorated pages, `route()` on `navigatesuccess`).

`route()` mounts `subs` on `/feed/subscriptions`, and `backlog` on `/playlist?list=WL` or a lane's playlist
(`keep.laneOf`, which refreshes the playlist cache for an unseen id). Everything else is decorated by `transform`.

## Data flow

```mermaid
flowchart LR
  subgraph Phone["m.youtube.com page (userscript)"]
    UI[subs / backlog / keep / ask]
  end
  IT[(YouTube innertube<br/>signed-in session)]
  W[Worker]
  D1[(D1)]
  API[YouTube Data API]
  G[Gemini Decision]
  HUB[WebSub hub]

  UI -- browse, edit_playlist, playlist/create, Ask --> IT
  UI -- "Bearer token: /channels /classify /feed /intent /related /correct" --> W
  HUB -- upload notification /hub --> W
  W -- subscribe / renew --> HUB
  W -- videos.list, channels.list --> API
  W -- questions --> G
  W <--> D1
```

- A new upload: hub → `/hub` → enrich (Data API) → ask (Gemini) → `videos.answers` in D1.
- A page read: `/feed` or `/classify` → `derive()` turns cached answers plus `corrections` into lanes, shelf life,
  listen, Keep's lane, `spared`.
- A write (Keep, Remove, stale review): page → innertube; a correction, if any, → `/correct`.

## Device storage (`localStorage` on m.youtube.com)

| Key | Holds |
| --- | --- |
| `yourtube.token` | the Worker token (set by hand once per device; never in the script) |
| `yourtube.worker` | optional custom Worker URL for self-hosters (defaults to the owner's Worker) |
| `yourtube.lanes` | lane names, from `/feed` |
| `yourtube.lists` | playlist title → id cache |
| `yourtube.kept` | video id → the list it was kept in |
| `yourtube.lane.<id>` | a lane's or Watch Later's last-loaded rows |
| `yourtube.synced` | when the subscription list was last sent |

## D1

- `channels`: subscribed channels and their WebSub leases.
- `videos`: per-video metadata (`meta`), model answers (`answers`), the question-set signature (`sig`), the ask queue.
- `corrections`: `change`, `not`, `stale` from normal use.
- `cache`: lightweight key/value blobs with timestamps (`views`: fresh-set view counts; `related`: precomputed
  single-lane companion orders keyed by lane-config signature).
