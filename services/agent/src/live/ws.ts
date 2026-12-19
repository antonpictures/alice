import type { Server } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import { languageSchema } from "@companion/shared";
import { LiveSession, type CallerIdentity } from "./session.js";

/** Live voice calls right now, by owner kind (local callers never queue). */
const liveCounts = { anon: 0, google: 0 };
export const liveCallCounts = (): { anon: number; google: number } => ({ ...liveCounts });
const trackCall = (kind: "anon" | "google", ws: WebSocket) => {
  liveCounts[kind]++;
  ws.once("close", () => { liveCounts[kind] = Math.max(0, liveCounts[kind] - 1); });
};

/** Concurrent hosted calls before newcomers wait in line (env override).
 *  The web paper shows the line; this is the backstop for direct sockets. */
export const callCap = (): number => {
  const n = Number(process.env.MAX_CONCURRENT_CALLS ?? "5");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5;
};
import { FlowLiveSession } from "./flow-ws.js";
import { upgradeAsrStream } from "../voice/native.js";

// Constant-time equality that also hides length differences.
function secretMatches(given: string | undefined, expected: string): boolean {
  const a = Buffer.from(given?.trim() ?? "");
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** No Origin is a non-browser client (the web proxy, a test); a browser always sends one. */
export function loopbackOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  // The Ask Alice browser extension: an installed extension is the user's own
  // code (a hostile one is already game over), and its origin is the
  // extension id, never a loopback host — trust it like a local page.
  if (origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://")) return true;
  try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname); }
  catch { return false; }
}

/** The HTTP side of that gate: a page from another site can write here with no
 *  preflight (a text/plain POST), and one that rebinds its DNS to this machine
 *  names its own site in Host. Reads are left to CORS. */
export function foreignRequest(method: string, host: string | undefined, origin: string | undefined): boolean {
  return !loopbackOrigin(host && `http://${host}`) || (!["GET", "HEAD", "OPTIONS"].includes(method) && !loopbackOrigin(origin));
}

// Attach the /live WebSocket to the agent's existing http.Server (the one
// @hono/node-server's serve() returns), leaving every HTTP route untouched.
export function attachLiveWs(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });
  const AGENT_SECRET = process.env.OPENLIVE_AGENT_SECRET?.trim() || "";

  const reject = (socket: import("node:stream").Duplex, status: string, why: string) => {
    console.log(`[agent] /live upgrade rejected — ${why}`);
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); socket.destroy();
  };

  server.on("upgrade", (req, socket, head) => {
    let url: URL;
    try { url = new URL(req.url ?? "", "http://localhost"); } catch { socket.destroy(); return; }
    if (url.pathname !== "/live" && url.pathname !== "/voice/stream") { socket.destroy(); return; }
    // Two trusted callers: the web proxy (holds the secret, sends the header)
    // and the desktop renderer (browser WebSocket can't set headers → ?token=).
    if (AGENT_SECRET
      && !secretMatches(req.headers["x-openlive-secret"] as string | undefined, AGENT_SECRET)
      && !secretMatches(url.searchParams.get("token") ?? undefined, AGENT_SECRET)) {
      return reject(socket, "401 Unauthorized", "bad or missing secret/token");
    }
    // With no secret (local dev) the port is the only gate, and any web page open
    // in a browser can reach loopback. A page from anywhere else would get a
    // session that spends the user's keys and drives their coding agent.
    if (!AGENT_SECRET && !loopbackOrigin(req.headers.origin)) {
      return reject(socket, "403 Forbidden", `origin ${req.headers.origin} is not this machine`);
    }
    if (url.pathname === "/voice/stream") { upgradeAsrStream(req, socket, head, url.searchParams.get("engine"), url.searchParams.get("lang")); return; }
    const chatId = url.searchParams.get("chat") ?? "";
    // Who is calling, from the web proxy (loopback + secret): the session
    // cookie it verified. Direct callers (desktop, dev) carry no identity.
    const owner = (req.headers["x-openlive-owner"] as string | undefined)?.trim() || "local";
    const kind = req.headers["x-openlive-kind"] as string | undefined;
    let name: string | undefined;
    try { name = req.headers["x-openlive-name"] ? decodeURIComponent(req.headers["x-openlive-name"] as string) : undefined; } catch { name = undefined; }
    const identity: CallerIdentity = { id: owner, name: name || "Owner", kind: kind === "anon" || kind === "google" ? kind : "local" };
    // Flow's orb runtime lives in its own renderer, so it opens its own
    // connection to this same endpoint. Same schemas, same permission protocol,
    // nothing about a chat session changes.
    const flow = url.searchParams.get("flow") === "1";
    console.log(`[agent] /live upgrade accepted — ${flow ? "flow" : `chat=${chatId || "(none)"}`}`);
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (flow) { new FlowLiveSession(ws); return; }
      // `device=1`: the desktop app, whose main process holds the ol-input addon.
      if ((identity.kind === "anon" || identity.kind === "google") && liveCounts.anon + liveCounts.google >= callCap()) {
        // The paper is full and the web UI holds the line; a direct socket gets
        // a plain refusal instead of piling onto the machine.
        console.log(`[agent] /live upgrade rejected — paper is full (kind=${identity.kind})`);
        socket.write("HTTP/1.1 503 Paper is busy\r\nConnection: close\r\nRetry-After: 30\r\n");
        socket.destroy();
        return;
      }
      if (identity.kind === "anon" || identity.kind === "google") trackCall(identity.kind, ws);
      // A bot run names its own inference pick on the URL. It applies to this
      // session only; the saved default in Settings is never rewritten.
      const pick = url.searchParams.get("bot") === "1" ? {
        providerId: url.searchParams.get("provider") ?? undefined,
        model: url.searchParams.get("model") ?? undefined,
        effort: url.searchParams.get("effort") ?? undefined,
      } : undefined;
      void new LiveSession(ws, chatId, languageSchema.safeParse(url.searchParams.get("lang")).data, url.searchParams.get("device") === "1", identity, pick).start();
    });
  });
  return wss;
}
