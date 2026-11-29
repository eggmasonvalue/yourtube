// Tiny CDP client for the phone's Vivaldi tab. As a module: cdp() and evaluate(). As a CLI:
// usage: node tools/cdp.mjs [--url-match m.youtube.com | --target <id>] [--file x.js | 'expr']
//        node tools/cdp.mjs --method Page.getInstallabilityErrors '{}'   # raw CDP call
const PORT = process.env.CDP_PORT ?? 9333;

export const cdp = async (method, params = {}, { match = 'youtube.com', target } = {}) => {
  const targets = await (await fetch(`http://localhost:${PORT}/json/list`)).json();
  const t = targets.find(t => target ? t.id === target : t.type === 'page' && t.url.includes(match));
  if (!t) throw new Error(`no tab matching ${target ?? match}: ${targets.map(t => `${t.id} ${t.url}`)}`);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  const res = await new Promise(r => { ws.onmessage = e => r(JSON.parse(e.data)); ws.send(JSON.stringify({ id: 1, method, params })); });
  ws.close();
  return res.result ?? res;
};

// Runs expr in the page (awaiting promises) and returns its value; a page exception throws.
export const evaluate = async (expr, opts) => {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, opts);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = k => { const i = args.indexOf(k); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const opts = { match: opt('--url-match'), target: opt('--target') }; // target: exact id from /json/list, when several tabs match
  const file = opt('--file'), method = opt('--method');
  const expr = file ? (await import('node:fs')).readFileSync(file, 'utf8') : args.join(' ');
  const out = method ? await cdp(method, JSON.parse(expr || '{}'), opts) : await evaluate(expr, opts).catch(e => e.message);
  console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
}
