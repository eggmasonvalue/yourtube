# YourTube

**Keep your intent between opening YouTube and pressing play.**

You open YouTube for something specific; seconds later the thumbnails and the algorithm have chosen for you.
YourTube is a userscript for `m.youtube.com` that turns your feeds into calm, text-only lists you triage by
*reading*. A small Worker sorts your subscriptions' uploads into your own lanes as they're published, and **Keep**
files a video into the right lane playlist with one tap. Watching always happens in the official YouTube app, so
Premium (no ads, Jump Ahead) keeps working.

It is personal software: built for one person's routine, shared as-is.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/demo-light.png">
  <img
    alt="YourTube surfaces: Subscriptions sorted into lanes, a lane playlist with stale review, and the Ask Gemini sheet"
    src="docs/demo-light.png">
</picture>

## Why

- **Triage is slow and hostile.** Two videos per screen, each behind a thumbnail engineered to be clicked.
- **Feeds are a hodgepodge.** Podcasts, music, sports, AI, markets and gadgets, in one list.
- **Self-sorting fails.** Saving while distracted collapses every playlist into "info", and the back of a long
  playlist never gets watched.

So: use YouTube where it's aligned with you (recommendations, search, Ask), pay for Premium where it isn't (ads), and
build only the calm layer. *I decide what's worth my time; the machine decides where it goes.* The reasoning behind
each choice is in [context/DECISIONS.md](context/DECISIONS.md).

## What it does

- **Subscriptions, sorted.** Multi-select lane chips with counts (and net-new `+N` overlap counts when filtering), plus
  **Other** (no lane fits) and **Listen** (works as audio). Music is hidden. Videos not classified yet say "sorting…".
- **Typed intent.** "Something light while I eat" filters every fresh subscription upload, not just the loaded rows.
- **Keep** (the bookmark) saves a video to its lane's playlist and says where: "Saved to Markets & money · Change".
  If no lane fits, you pick. The picker also offers Watch Later, `Not <lane>` and `Remove from <lane>`.
- **Lane playlists** list soonest-to-go-stale first, with Listen, Weeks, Months and Evergreen filters and other sorts.
  A banner offers stale videos for removal in one reviewed batch. Nothing is removed for being watched.
- **Watch Later** stays yours: plain rows in YouTube's order, never sorted by the machine, with typed intent to find
  something in it.
- **Everywhere else** (Home, other playlists, channels): cards become text rows with YouTube's ⋮ menu; thumbnails,
  Shorts, posts and promo shelves are hidden.
- **✦ Ask** on every row opens YouTube's Gemini summary, suggested follow-ups and free-text questions, without
  starting the player. Timestamps in answers open the app at that moment.
- **Watch progress** as a thin red bar; finished videos are dimmed.
- Tapping a title opens it in the official app. Google Sans Flex, system light/dark theme, installable as a
  home-screen web app that starts on Subscriptions.

## How it works

- **In the page:** everything that needs your signed-in session (reading and editing playlists, Ask, rendering) uses
  the same internal calls YouTube's own pages make. No OAuth, no keys.
- **In the Worker** (Cloudflare, free tier): your subscription list is sent once a day; the Worker subscribes to each
  channel's upload notifications (WebSub), fetches each new upload's metadata from the YouTube Data API, and asks
  Gemini Decision a set of yes/no questions (topics, timeliness, listening cues). Code turns the answers into lanes,
  shelf life and listen. Answers are cached in D1.
- Without the Worker, the script still gives you text rows and Ask everywhere.

## Install (Android)

1. A Chromium browser with extension support. Developed on **Vivaldi**; Chrome for Android has no extensions.
2. Install **[Tampermonkey](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)**
   and, on recent Chromium, enable *Allow user scripts* in its extension details.
3. Open **[`src/yourtube.user.js`](https://raw.githubusercontent.com/eggmasonvalue/yourtube/main/src/yourtube.user.js)**
   and tap **Install**. It updates itself from `main`.
4. Sign in on `m.youtube.com` and reload.
5. Optional: browser menu → **Add to home screen**.

Ask needs an account where YouTube's Ask feature is available (look for ✦ Ask under any video).

## The Worker (lanes, Keep, typed intent)

To run your own Worker, you don't need to fork or edit the userscript—install it from `main` above, then deploy your
own Worker and point your device at it.

1. **Define your topics and lanes** in `personal/topics.mjs` (gitignored; not in this repo). Each topic is a yes/no
   question `{ ask, yes, no }` for the decision model; `lanes` maps each lane/playlist name to its topic keys; optional
   `unless` suppresses a topic when another fires:

   ```js
   export const topics = {
     cooking: {
       ask: 'Is it about cooking, recipes or food technique?',
       yes: 'A recipe, cooking technique, kitchen gear or restaurant review.',
       no: 'Not about cooking or food.',
     },
     science: {
       ask: 'Is it about science or engineering?',
       yes: 'Physics, biology, math, space or how things are engineered.',
       no: 'Not about science or engineering.',
     },
   };

   export const lanes = {
     Cooking: ['cooking'],
     Science: ['science'],
   };

   export const unless = {};
   ```

2. **Deploy to Cloudflare** (free tier). After `d1 create`, put your `database_id` and your Worker's `ORIGIN` URL into
   `worker/wrangler.jsonc`:

   ```sh
   cd worker
   npx wrangler@4 login
   npx wrangler@4 d1 create yourtube                  # put the id and your ORIGIN in wrangler.jsonc
   npx wrangler@4 d1 execute yourtube --remote --file schema.sql
   npx wrangler@4 secret put YT_KEY                   # YouTube Data API v3 key
   npx wrangler@4 secret put GEMINI_KEY               # Gemini API key (Decisions API)
   npx wrangler@4 secret put TOKEN                    # any random string; each device sends it
   npx wrangler@4 deploy
   ```

3. **Connect each device** once, in the browser's console on `m.youtube.com` (or with `tools/cdp.mjs`):

   ```js
   localStorage.setItem('yourtube.worker', 'https://<your-worker>.workers.dev')
   localStorage.setItem('yourtube.token', '<TOKEN>')
   ```

Local run: `npx wrangler@4 dev --test-scheduled` with secrets in `worker/.dev.vars`; trigger the cron at
`/__scheduled`.

## Migrating existing playlists

`tools/migrate.mjs` moves a playlist's videos into lanes through your session: lane → that lane's playlist, no lane →
Watch Later, stale or deleted → proposed for removal; you approve by number. It needs the phone attached (below) and
`worker/.dev.vars`.

```sh
node tools/migrate.mjs read "Watch later" Info   # read playlists from the phone
node tools/migrate.mjs classify                   # ~15 videos a minute; resumable
node tools/migrate.mjs plan                       # writes nothing; numbers the removals
node tools/migrate.mjs apply 12 40                # remove the numbered ones except 12 and 40; move the rest
```

## Development

Drive the phone's browser over the Chrome DevTools Protocol (`adb` + Node ≥ 22):

```sh
adb forward tcp:9333 localabstract:chrome_devtools_remote_$(adb shell pidof com.vivaldi.browser)
node tools/cdp.mjs --file src/yourtube.user.js               # hot-inject the script into the open tab
node tools/cdp.mjs 'document.title'                          # evaluate anything in the page
node tools/cdp.mjs --method Page.getInstallabilityErrors '{}' # raw CDP call
node tools/cdp-net.mjs 15 out.json '<expr>'                  # run expr and capture /youtubei traffic
node tools/serve.mjs                                         # serve src/ to the phone over adb reverse
npm install && npm run lint && npm run lint:md               # ESLint and markdownlint
```

Agent and contributor docs: [AGENTS.md](AGENTS.md) and [context/](context/).

## Caveats

- Built on YouTube's **internal, undocumented** web API and page structure. It will break when they change; fixes are
  usually small.
- It only makes requests you trigger, as the signed-in you, at human pace. Keep it that way: the account matters more
  than the script.
- Not affiliated with or endorsed by YouTube or Google.

## License

[MIT](LICENSE)
