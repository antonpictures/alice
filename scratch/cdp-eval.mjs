// Evaluate an expression in a running Electron page over CDP.
// usage: node scratch/cdp-eval.mjs <url-substring> <expression> [awaitPromise]
const [,, match, expr, awaitStr] = process.argv;
const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const page = list.filter((p) => p.type === "page").find((p) => p.url === match) ?? list.filter((p) => p.type === "page").find((p) => p.url.includes(match));
if (!page) { console.error("no page matching", match, "in", list.filter(p=>p.type==="page").map(p=>p.url)); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
const out = await new Promise((resolve, reject) => {
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: awaitStr === "await" } }));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) resolve(m.result); };
  ws.onerror = reject;
  setTimeout(() => reject(new Error("cdp timeout")), 15000);
});
ws.close();
if (out.exceptionDetails) { console.error("EXCEPTION:", JSON.stringify(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text)); process.exit(2); }
console.log(typeof out.result?.value === "string" ? out.result.value : JSON.stringify(out.result?.value));
