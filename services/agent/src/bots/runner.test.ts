import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";

// The runner speaks the same /live protocol the app does, so the app is the
// perfect test peer: a real ws server here answers bind + turn, asks for a
// permission, writes the reply where a session would, and ends the turn.
let dir: string;
let wss: WebSocketServer;
let db: typeof import("@companion/db");
let runner: typeof import("./runner");

const waitFor = async <T>(fn: () => T | undefined, ms = 4000): Promise<T> => {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
};

interface Seen { t: string; [k: string]: unknown }

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "botrun-"));
  process.env.OPENLIVE_HOME = dir;
  vi.resetModules();
  wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  process.env.AGENT_PORT = String((wss.address() as AddressInfo).port);
  db = await import("@companion/db");
  runner = await import("./runner");
});

afterEach(async () => {
  await new Promise<void>((r) => wss.close(() => r()));
  const { closeDbForTests } = await import("@companion/db");
  closeDbForTests();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.OPENLIVE_HOME;
  delete process.env.AGENT_PORT;
});

/** Answer like a session: one permission ask, then a saved reply and done. */
function sessionPeer(reply: string, onSeen?: (m: Seen) => void): void {
  wss.on("connection", (ws) => {
    ws.on("message", async (raw) => {
      const m = JSON.parse(String(raw)) as Seen;
      onSeen?.(m);
      if (m.t === "user_text") {
        ws.send(JSON.stringify({
          t: "permission", reqId: "p1", question: "Run the tests?",
          options: [{ id: "allow_once", label: "Allow", kind: "allow_once" }, { id: "deny", label: "Deny", kind: "reject_once" }],
        }));
      } else if (m.t === "permission_response") {
        const run = db.listRunsForOwner("alice")[0]!;
        await db.addMessage(run.chatId, "assistant", [{ type: "text", text: reply }]);
        ws.send(JSON.stringify({ t: "sse", event: { type: "done" }, turn: 1 }));
      }
    });
  });
}

describe("bot runner", () => {
  it("runs a job over /live, allows the ask once, saves the reply and learns from it", async () => {
    const seen: Seen[] = [];
    sessionPeer("Fixed the parser.", (m) => seen.push(m));
    const bot = await db.createBot({ name: "Scout", purpose: "Fix bugs.", folder: dir }, "alice");
    const run = db.createRun({ botId: bot.id, chatId: "chat-run-1", source: "manual", prompt: "Fix the parser." });

    await runner.startRun(run.id);
    const done = await waitFor(() => (db.getRun(run.id)?.status === "done" ? db.getRun(run.id) : undefined));

    expect(done.result).toBe("Fixed the parser.");
    expect(seen.find((m) => m.t === "bind")).toMatchObject({ agentId: null, cwd: dir });
    expect(seen.find((m) => m.t === "permission_response")).toMatchObject({ reqId: "p1", optionId: "allow_once" });
    // The prompt carries the bot's job and the folder.
    const turn = seen.find((m) => m.t === "user_text") as { text: string };
    expect(turn.text).toContain("Fix the parser.");
    expect(turn.text).toContain(`Working folder: ${dir}`);
    // What it did is now part of what it knows.
    expect(db.getBot(bot.id)?.memory).toContain("Fixed the parser.");
    // The chat is a real conversation, filed under the bot's folder.
    expect(db.listChats("alice").find((c) => c.id === "chat-run-1")?.cwd).toBe(dir);
    expect(db.listMessages("chat-run-1").some((m) => m.role === "assistant")).toBe(true);
  });

  it("holds a run for approval when the bot asks first, and a refusal stops it", async () => {
    const bot = await db.createBot({ name: "Careful", purpose: "Check things.", folder: dir, approval: "ask" }, "alice");
    const run = db.createRun({ botId: bot.id, chatId: "chat-run-2", source: "schedule", prompt: "Look around." });

    await runner.startRun(run.id);
    const held = db.getRun(run.id)!;
    expect(held.status).toBe("waiting_approval");
    expect(held.pendingAsk?.kind).toBe("approval");
    expect(held.pendingAsk?.prompt).toBe("Look around.");

    runner.answerRun(run.id, "deny");
    expect(db.getRun(run.id)?.status).toBe("stopped");
  });

  it("fails a run whose session closes before the turn ends", async () => {
    wss.on("connection", (ws) => { ws.on("message", () => ws.close()); });
    const bot = await db.createBot({ name: "Lost", purpose: "Try.", folder: dir }, "alice");
    const run = db.createRun({ botId: bot.id, chatId: "chat-run-3", source: "manual", prompt: "Go." });
    await runner.startRun(run.id);
    const failed = await waitFor(() => (db.getRun(run.id)?.status === "failed" ? db.getRun(run.id) : undefined));
    expect(failed.error).toMatch(/closed before it finished/);
  });
});
