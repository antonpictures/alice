// Screenshot a running Electron page over CDP.
// usage: node scratch/cdp-shot.mjs <url-substring> <out.png>
const [,, match, out] = process.argv;
const list = await (await fetch("http://127.0.0.1:9333/json/list")).json();
const page = list.filter((p) => p.type === "page").find((p) => p.url.includes(match));
if (!page) { console.error("no page matching", match); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
const fs = await import("node:fs");
const png = await new Promise((resolve, reject) => {
  let id = 0;
  ws.onopen = () => ws.send(JSON.stringify({ id: ++id, method: "Page.captureScreenshot", params: { format: "png" } }));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) resolve(Buffer.from(m.result.data, "base64")); };
  ws.onerror = reject;
  setTimeout(() => reject(new Error("cdp timeout")), 15000);
});
ws.close();
fs.writeFileSync(out, png);
console.log(out, png.length, "bytes");
