# Decisions

Curated record of durable, non-obvious choices and why. Not a changelog: git history is that.
Append only when a choice passes the bar in [AGENTS.md](../AGENTS.md#decision-log-bar); amend or supersede before
appending.

Format:

```text
## YYYY-MM-DD — <short decision title>
- Context: what forced the choice
- Decision: what we chose
- Tradeoff: what we gave up / what we rejected and why
- Status: active | superseded by <date/title> | deferred
```

## 2026-11-15 — Use YouTube, pay for Premium, build only the calm layer

- Context: YouTube serves many stakeholders. Where its interests align with mine (recommendations, catalog search,
  Ask) it is better than anything I could build; where they don't (ads, watch-time optimisation) I need another answer.
- Decision: use YouTube for discovery, search and Ask; pay for Premium to remove ads; build only a distraction-free
  feed and filtering by intent. Playback always happens in the official app. Build thin where YouTube might build it
  later (the classifier), so ours is cheap to throw away.
- Tradeoff: rejected yt-dlp, third-party frontends and patched clients: they lose Premium (Jump Ahead) or risk the
  Google account. YourTube is not a player, recommender, chat product, bait detector (only the transcript can tell
  bait, which is Ask's job) or habit blocker.
- Status: active

## 2026-11-15 — The surface is a userscript on m.youtube.com

- Context: Ask, reading Watch Later and private playlists, and playlist writes all need the signed-in session.
- Decision: a userscript (Vivaldi + Tampermonkey on Android, installable as a home-screen web app). Only what needs
  the session runs in the page; everything else (metadata, classification, cache) lives in the Worker, which the
  page can call because `m.youtube.com` sets no `connect-src` CSP. Fallback if userscripts stop working: the same code
  as an MV3 content script.
- Tradeoff: depends on YouTube's undocumented internal API and page structure. Rejected: a separate site or native
  app (can't call Ask or read Watch Later), ReVanced-style clients (ban risk), YouTube Lite (no Jump Ahead), WebView
  wrappers (Google blocks sign-in), Chrome for Android (no extensions).
- Status: active

## 2026-11-29 — Every YouTube write goes through the page session; no OAuth

- Context: Data API writes need an OAuth client and cost 50 units per insert (~200 a day on the free quota), and the
  API cannot touch Watch Later at all.
- Decision: reads for classification use the Data API with an API key, never the session. Every write (Keep, Change,
  Remove, creating a lane playlist, the stale review, migrations) uses the innertube calls YouTube's own Save menu
  makes. Bulk edits put many videos in one `browse/edit_playlist` call and are paced (25 per call, 2 s apart). Only
  requests I trigger, at human pace.
- Tradeoff: undocumented endpoints that can change. Whether YouTube throttles bursts is unknown; the first migration
  (479 adds, 729 removes) went through without errors.
- Status: active; supersedes the plan to do bulk writes via the official API with OAuth.

## 2026-11-19 — A decision model answers atomic questions; reasoning lives in code

- Context: lanes, shelf life and "works as audio" are composite judgements. Decision models (Gemini Decision, Clef,
  Jev) return calibrated probabilities in one pass but don't reason.
- Decision: ask independent `noul` questions (one per topic, timeliness cues, listening cues), cached per video
  forever; code derives lanes, shelf life and listen on every read (`worker/classify.mjs`). A question exists only if
  a behaviour reads its answer, metadata can't answer it, and it is answerable at a glance. Lanes are code over topic
  questions, so redefining a lane replays cached answers instantly; only a new subject needs a new question. Shelf
  life is derived from timeless cues and compared with the video's age at render time, never asked as "is it stale?".
  Music comes from metadata (category 10), not the model.
- Tradeoff: more questions per video (~2,850 input tokens) than one composite question. A single `choice` was
  rejected: topics overlap, and a `choice` forces probabilities to sum to one, blurring "clearly both" into "unsure".
  Not asked: format, quality or bait, "worth my time" (my call), mental effort (typed intent covers it).
- Status: active

## 2026-11-20 — Gemini Decision 2 is the default model; providers stay swappable

- Context: several models share the System One request shape (a `state` plus typed questions).
- Decision: Gemini Decision 2 by default (`worker/decide.mjs` adapts each provider; migrated from Gemini Decision 1
  on 2026-12-21). On 25 reviewed videos, Gemini Decision 1 was fully right on 22 against Clef's 9, and less often
  unsure (6% of answers between 0.3 and 0.7 against 10–11%).
- Tradeoff: the free tier allows 50k tokens a minute, so bulk jobs are throttled to ~15 videos a minute. Clef
  (Workers AI binding, no extra key, 64 questions per request) stays a drop-in alternative. On-device Gemini Nano is
  unreachable from a web page.
- Status: active

## 2026-11-19 — The classifier sees text only

- Context: the model needs enough to answer topic and timeliness questions at a glance.
- Decision: title, channel, duration, the description's start, tags, and the channel's one-line about, all from the
  Data API (1 unit per 50 videos). A Data API survey (Nov 2026) found nothing else worth adding: topic categories are
  coarse and often wrong. YouTube's own category is creator-chosen and coarse: an input, never the classifier.
- Tradeoff: no thumbnails: they add image tokens and seconds of latency for little the text doesn't carry. Revisit
  only if accuracy measurably suffers.
- Status: active

## 2026-11-28 — Classify on upload via WebSub push, in a free-tier Cloudflare Worker

- Context: the feed must be sorted the moment I open it, without polling 1,400+ channels.
- Decision: the userscript sends my subscription list (`PUT /channels`, daily); the Worker subscribes to each
  channel's WebSub upload notifications, enriches each new upload from the Data API and asks the model. Answers live
  in D1. A cron every 10 minutes renews 30 leases and retries 12 failed videos. Uploads of 180 s or less and music
  are skipped unless a page asks. No backfill: rows the page sees unclassified go through `/classify` as they scroll
  in (20 per call; the cron takes the rest). Saved playlists are classified on the way in (Keep, migrations).
- Tradeoff: free tier: 50 subrequests and 10 ms CPU per run, so bulk classification runs from `tools/migrate.mjs`
  instead. Edited titles of already-classified videos are ignored.
- Status: active

## 2026-11-19 — We render list pages ourselves; other pages are decorated

- Context: the backlog needs its own order and filters over whole 100+ item playlists. On YouTube's page, hiding rows
  only makes its infinite scroll load more on its own schedule.
- Decision: Subscriptions, Watch Later and lane playlists are our own lists, fetched with `innertube('browse')` plus
  continuations and mounted on the Navigation API's `navigatesuccess` (before YouTube's own navigation end). Other
  pages (Home, other playlists, channels) keep YouTube's page with cards re-rendered as text rows and YouTube's ⋮
  menu. Home stays out of scope: YouTube already filters it with topic chips.
- Tradeoff: playlists page at 20 items (~330 ms each, sequential), so rows stream in and each list is cached on the
  device. The native ⋮ menu is lost on our pages (Keep replaces it; Hide is dropped).
- Status: active

## 2026-11-19 — Lists stay minimal

- Context: the point is triage by reading, not by images or labels.
- Decision: no thumbnails, avatar strips or header thumbnails; rows don't show their lane (it repeats the chip and
  wraps a line) or their shelf life. Music is hidden from Subscriptions. Chips show counts, overlap (a video appears
  under every lane it fits), multi-select into one deduplicated list (selected chips float right after All; unselected
  chips show net-new `+N` / `0` counts), and an **Other** chip holds what no lane matched. Unclassified rows say
  "sorting…" and appear under All only.
- Tradeoff: the lane is visible only in Keep's toast and picker. Rejected per-row colour-coded overlap pills: palettes
  don't scale cleanly to ~10–12 lanes across themes, and multi-select removes duplicate scanning at the source.
- Status: active

## 2026-11-28 — Keep saves to the machine's lane, never the chip's

- Context: "I decide what is worth my time; the machine decides where it goes." My in-the-moment sorting collapsed
  every playlist into "info".
- Decision: Keep (a bookmark replacing ⋮ on our pages) saves to the lane whose strongest topic is most probable, and
  toasts `Saved to <lane> · Change`. It opens the lane picker only when no lane fits or the video is already kept. The
  picker lists lanes and Watch Later, then `Not <lane>` and `Remove from <lane>`. A lane's playlist is created private,
  named after the lane, on its first Keep. The machine never chooses Watch Later.
- Tradeoff: saving to the selected chip's lane was tried and reverted (2026-11-29): it hides classifier mistakes
  instead of surfacing them as corrections. Whether probabilities from separate questions compare well enough to
  pick a lane is untested.
- Status: active

## 2026-11-20 — Corrections come from normal use, and the Worker owns them

- Context: the classifier must improve without review chores.
- Decision: Change records `change`, `Not <lane>` records `not` (that lane is dropped on every read), and unticking a
  stale proposal records `stale` (the video is `spared` from future stale reviews). All live in the D1 `corrections`
  table, read by the Worker, never device storage. When corrections pile up, or on request, an LLM session looks for a
  pattern, adjusts a question or the logic, and backtests against every past correction plus the 25 launch cases.
- Tradeoff: no scheduled review; a single miss waits until it's a pattern. If I never correct anything, conservative
  defaults (the picker when unsure, the 6-month cap on fast-moving subjects) carry it.
- Status: active

## 2026-11-28 — Shelf life orders the backlog; nothing is removed without me

- Context: lane playlists will grow too; the back of a long playlist never gets watched.
- Decision: lane pages sort soonest-stale first by default (shelf life minus age; evergreen last), with filters
  (Listen, Weeks, Months, Evergreen) and other sorts. Stale videos are offered by a banner that opens one review
  sheet, everything ticked. Nothing is hidden or removed for being watched (progress isn't proof: I fall asleep with
  videos playing); finished rows are only dimmed.
- Tradeoff: shelf life never routes: a gate at Keep time would contradict itself as the video ages.
- Status: active

## 2026-11-28 — Watch Later is a manual escape hatch

- Context: putting something in Watch Later means overruling the classifier.
- Decision: the machine never classifies, orders or chooses Watch Later. It renders as plain rows in YouTube's
  order, no chips, no stale review. Typed intent works there as a one-off filter: the page sends titles, channels
  and lengths, and nothing is stored.
- Tradeoff: Watch Later can grow unsorted; that is the point of it.
- Status: active

## 2026-11-19 — Typed intent: one request per search, strictness in the shared input

- Context: "something light while I eat" is a passing situation, not a lane.
- Decision: asked per search, never cached: one `noul` per video over the fresh set (every classified subscription
  upload not yet stale, at most 1,000 per request) or over the rows the page sends (Watch Later). The strictness
  ("plainly matches in subject and in mood or effort") is stated once in the shared input; a video fits at ≥ 0.5.
  Results combine with the chips. A repeated intent is a candidate for a topic or lane.
- Tradeoff: measured 2026-11-29 on 600 videos: per-question yes/no criteria doubled the tokens (84k, over the
  per-minute limit); the shared input cut "something light" from 168 matches to 90 at the same cost, but stays noisy
  near 0.5 for narrow requests.
- Status: active

## 2026-11-29 — Migrations re-triage through the same gate, via `tools/migrate.mjs`

- Context: Watch Later and the legacy playlists (Info, Entertainment, Infotainment) were sorted in the compromised
  state; I may want to migrate other playlists later.
- Decision: a reusable tool: read → classify (paced to the model's rate limit, resumable) → plan → apply. A video
  with a lane moves to it without asking; with none it goes to Watch Later; stale and deleted videos are proposed for
  removal in one list I approve; music and unclassified videos stay; a source left empty is deleted. Apply adds
  before it removes and skips what is already done.
- Tradeoff: the stale call is the classifier's: long-lived talks with a 180-day shelf life were proposed for removal
  and had to be kept by hand.
- Status: active

## 2026-11-19 — Lanes are personal, drafted from data, and stable

- Context: lanes encode one person's interests; the repo is public.
- Decision: topics and lanes live in `personal/topics.mjs` (the private `yourtube-personal` repo, gitignored here),
  imported by the Worker; this repo holds only the method. Drafting: subscriptions show supply (uploads over a fixed
  window), watch history shows persistence and completion (never volume), saved playlists only test coverage. Label
  topics, group them into families, split lanes by the choice made in the moment (building vs following an industry),
  about a dozen at most, covering ~85% of feed and history. A family concentrated in a month or two is a phase for
  typed intent, not a lane. An LLM drafts; I decide. When the unmatched share passes ~15%, the LLM proposes a topic.
- Tradeoff: lanes become playlist names, so renaming or splitting one is a rare, deliberate event. Forks bring their
  own topics and infrastructure.
- Status: active

## 2026-11-19 — Suggestions: auto-fill with a human in the loop

- Context: Keep is the main way into the backlog; videos triage never reached are never considered.
- Decision: a weekly batch I approve: only from my subscriptions, same gate as Keep (long shelf life, confident
  lane), only what triage never showed me. If lanes outgrow my watching, cap each lane's suggestions at what I
  watched from it since the last review.
- Tradeoff: candidates are uploads triage never loaded, which means classifying roughly everything my subscriptions
  post; how to find them cheaply is unresolved.
- Status: deferred (Nov 2026), until Keep has been in use for a while
