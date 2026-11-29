# Conventions

## Code

- Write plain modern JavaScript: no build step, no runtime dependencies, no frameworks.
- Keep the userscript one file and one IIFE; add features as a section with a `// ── Name ──` header.
- Write thin, elegant code; prefer deleting to adding.
- Comment why, not what; keep comments to one or two lines.
- Build DOM with `h()` and `svg()`; never use `innerHTML`.
- Filter `null`/`false` out of arrays before `replaceChildren`.
- Call YouTube through `innertube()`; follow continuations with `nextToken()`.
- Send `x-goog-authuser` on every innertube call.
- Read the Worker through `worker()`; return JSON errors with CORS headers from every Worker route.
- Write model questions as `{ ask, yes, no }`; describe only what is visible in the inputs; never refer to other
  questions.
- Put derived outputs in `derive()`; never store lanes, shelf life or listen.
- Keep personal topics, lanes, data and notes in `personal/`; never in this repo.
- Never put the Worker token or any key in the script, the repo or command output.

## Testing

- Test on the phone: inject with `node tools/cdp.mjs --file src/yourtube.user.js` and measure before claiming a fix.
- Navigate with `location.href = …`, wait for the load, then re-inject.
- Keep test writes to real playlists net-zero; never run destructive actions on real data.
- Use the real decision model in evals; never an LLM standing in for it.
- Bump `// @version` for every change that reaches `main`.

## Commands

- Put a timeout on every `adb`, `curl` and network command.
- Attach: `adb forward tcp:9333 localabstract:chrome_devtools_remote_$(adb shell pidof com.vivaldi.browser)`.
- Deploy the Worker: `cd worker && npx wrangler@4 deploy`.
- Query D1: `cd worker && npx wrangler@4 d1 execute yourtube --remote --command "…"` (add `--json` to parse).
- Lint JavaScript: `npm run lint`.
- Lint Markdown: `npm run lint:md`.
- Syntax-check a file: `node --check <file>`.
