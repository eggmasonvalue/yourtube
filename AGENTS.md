# AGENTS.md

YourTube: a userscript (`src/yourtube.user.js`) that re-renders m.youtube.com as calm text lists, plus a Cloudflare
Worker (`worker/`) that classifies subscription uploads into lanes with a decision model. Personal software for one
owner; see [README.md](README.md).

Docs principle: document only what an agent cannot quickly recover from the code. Code is the truth for what it does;
[context/MAP.md](context/MAP.md) says where things live; [context/DECISIONS.md](context/DECISIONS.md) says why.

## Guardrails

- Don't commit to `main` directly: work on a branch and merge after the phone test. Every installed copy
  auto-updates from `main`.
- Ask before pushing or merging.
- Keep changes scoped to the task; don't invent scope.
- Verify behaviour on the device before documenting or claiming it.
- Never put personal content in this public repo: it belongs in `personal/` (a separate private repo).
- Never print, commit or embed keys or the Worker token (`worker/.dev.vars`, `scratch/*-key.txt`).
- Protect the Google account: only requests the owner triggers, at human pace; pace bulk writes.
- Never run destructive actions on the owner's real playlists in tests.
- Playback stays in the official YouTube app; no ad-blocking, patched clients or third-party frontends.
- Don't contradict a recorded decision silently: raise it, or supersede it in DECISIONS.

## Read routing

- [context/MAP.md](context/MAP.md) before changing layout, routes, storage or data flow.
- [context/DECISIONS.md](context/DECISIONS.md) before changing behaviour a decision covers.
- [context/CONVENTIONS.md](context/CONVENTIONS.md) while writing code.
- `todo list` at task start; `todo claim <id>` before editing an orchestrated todo.

## Write triggers

- MAP: a module, route, storage key, table or data flow is added, moved or removed.
- DECISIONS: only for choices that pass the decision-log bar.
- CONVENTIONS: a repeatable code or workflow rule emerges.
- README: setup, install or user-visible behaviour changes.

## Decision-log bar

DECISIONS is a curated ADR file, not a worklog. Append only for durable choices about architecture, public behaviour,
data shape, dependency ownership or an expensive migration path, whose rejected alternative a future agent would
plausibly pick without the rationale. Amend or supersede an existing entry before appending a new one.

Never record: bug fixes, cleanup, dead-code removal, renames, mechanical refactors, implementation tactics inside one
feature, routine test or lint chores, changelogs, status lists, or behaviour obvious from the code.

## CONVENTIONS vs DECISIONS

CONVENTIONS holds terse imperatives with no rationale. If a rule needs a "because", the reason goes to DECISIONS only
if it passes the bar; otherwise keep the rule terse and drop the reason.

## Todos ↔ Decisions

Todos hold live working context. Before closing a todo, graduate its rationale to DECISIONS only if it passes the bar.

## Definition of Done

- Code, checks (`npm run lint`, `npm run lint:md`) and durable docs agree.
- Tested on the phone where behaviour changed; `@version` bumped if it reaches `main`.
- A choice that passes the decision-log bar and isn't recorded means the task isn't done.
