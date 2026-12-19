import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Same discipline as queries.test.ts: DATA_DIR is resolved at import time, so
// each test points OPENLIVE_HOME at a fresh temp dir and re-imports.
let dir: string;

async function fresh() {
  const { closeDbForTests } = await import("./sqlite");
  closeDbForTests();
  return import("./bots");
}

describe("bots store", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bots-"));
    process.env.OPENLIVE_HOME = dir;
    vi.resetModules();
  });
  afterEach(async () => {
    const { closeDbForTests } = await import("./sqlite");
    closeDbForTests();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.OPENLIVE_HOME;
  });

  it("creates, lists and scopes a bot to its owner", async () => {
    const q = await fresh();
    const bot = await q.createBot({ name: "Scout", purpose: "triage", folder: "/tmp/x" }, "alice");
    expect(bot.name).toBe("Scout");
    expect(bot.enabled).toBe(true);
    expect(bot.skills).toEqual([]);
    expect(q.listBots("alice").map((b) => b.id)).toEqual([bot.id]);
    expect(q.listBots("bob")).toEqual([]);
    expect(q.getOwnedBot(bot.id, "alice")?.id).toBe(bot.id);
    expect(q.getOwnedBot(bot.id, "bob")).toBeUndefined();
  });

  it("updates a bot without letting another owner touch it", async () => {
    const q = await fresh();
    const bot = await q.createBot({ name: "A" }, "alice");
    expect(q.updateBot(bot.id, { name: "B" }, "bob")).toBeUndefined();
    const next = q.updateBot(bot.id, { name: "B", memory: "learned", enabled: false, skills: [{ id: "s", name: "S", text: "do" }] }, "alice")!;
    expect(next.name).toBe("B");
    expect(next.memory).toBe("learned");
    expect(next.enabled).toBe(false);
    expect(next.skills).toHaveLength(1);
    expect(q.getBot(bot.id)?.name).toBe("B");
  });

  it("deleting a bot takes its triggers and runs with it", async () => {
    const q = await fresh();
    const bot = await q.createBot({ name: "A" }, "alice");
    const t = q.createTrigger(bot.id, { kind: "webhook", token: "tok" });
    q.createRun({ botId: bot.id, chatId: "c1", triggerId: t.id, source: "webhook", prompt: "go" });
    expect(q.deleteBot(bot.id, "bob")).toBe(false);
    expect(q.deleteBot(bot.id, "alice")).toBe(true);
    expect(q.listTriggers(bot.id)).toEqual([]);
    expect(q.listRuns(bot.id)).toEqual([]);
  });

  it("a schedule trigger fires when due, then moves on or turns off", async () => {
    const q = await fresh();
    const bot = await q.createBot({ name: "A" }, "alice");
    const t = q.createTrigger(bot.id, { kind: "schedule", schedule: { type: "every", minutes: 60 }, nextRunAt: "2020-01-01T00:00:00.000Z" });
    const due = q.dueTriggers("2020-01-01T00:01:00.000Z");
    expect(due.map((x) => x.id)).toEqual([t.id]);
    expect(due[0]!.bot.id).toBe(bot.id);
    // Disabled bots never fire, whatever their trigger says.
    q.updateBot(bot.id, { enabled: false }, "alice");
    expect(q.dueTriggers("2020-01-01T00:01:00.000Z")).toEqual([]);
    q.updateBot(bot.id, { enabled: true }, "alice");
    q.markTriggerFired(t.id, "2020-01-01T01:00:00.000Z");
    expect(q.getTrigger(t.id)?.nextRunAt).toBe("2020-01-01T01:00:00.000Z");
    // A one-off with no next time turns itself off instead of firing forever.
    q.markTriggerFired(t.id, null);
    expect(q.getTrigger(t.id)?.enabled).toBe(false);
  });

  it("finds a webhook by its token, and only while enabled", async () => {
    const q = await fresh();
    const bot = await q.createBot({ name: "A" }, "alice");
    const t = q.createTrigger(bot.id, { kind: "webhook", token: "secret-token" });
    expect(q.triggerByToken("secret-token")?.id).toBe(t.id);
    expect(q.triggerByToken("nope")).toBeUndefined();
    q.updateTrigger(t.id, { enabled: false });
    expect(q.triggerByToken("secret-token")).toBeUndefined();
  });

  it("a run is claimed exactly once, approved once, and listed per owner", async () => {
    const q = await fresh();
    const bot = await q.createBot({ name: "A" }, "alice");
    const run = q.createRun({ botId: bot.id, chatId: "chat-1", source: "manual", prompt: "do it" });
    expect(run.status).toBe("queued");
    expect(q.claimRun(run.id)?.status).toBe("running");
    expect(q.claimRun(run.id)).toBeUndefined(); // never two runners on one job
    const waiting = q.createRun({ botId: bot.id, chatId: "chat-2", source: "manual", prompt: "later" });
    q.updateRun(waiting.id, { status: "waiting_approval", pendingAsk: { kind: "approval", question: "Run?" } });
    expect(q.runApproved(waiting.id)).toBe(false);
    expect(q.approveRun(waiting.id)?.status).toBe("queued");
    expect(q.runApproved(waiting.id)).toBe(true);
    expect(q.listRunsForOwner("alice").length).toBe(2);
    expect(q.listRunsForOwner("bob")).toEqual([]);
  });

  it("marks runs from a dead process as failed on boot", async () => {
    const q = await fresh();
    const bot = await q.createBot({ name: "A" }, "alice");
    const r1 = q.createRun({ botId: bot.id, chatId: "c1", source: "manual", prompt: "x" });
    q.claimRun(r1.id);
    const r2 = q.createRun({ botId: bot.id, chatId: "c2", source: "manual", prompt: "y" });
    q.updateRun(r2.id, { status: "needs_you" });
    expect(q.interruptStaleRuns()).toBe(2);
    expect(q.getRun(r1.id)?.status).toBe("failed");
    expect(q.getRun(r2.id)?.error).toMatch(/restarted/);
  });
});
