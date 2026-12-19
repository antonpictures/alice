import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The clock's own job, without a model or a socket: a due schedule makes one
// run and moves on; a disabled bot makes none. BOT_MAX_ACTIVE=0 keeps the tick
// from trying to execute it, so this stays a unit test of the firing logic.
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "botsched-"));
  process.env.OPENLIVE_HOME = dir;
  process.env.BOT_MAX_ACTIVE = "0";
  vi.resetModules();
});
afterEach(async () => {
  const { closeDbForTests } = await import("@companion/db");
  closeDbForTests();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.OPENLIVE_HOME;
  delete process.env.BOT_MAX_ACTIVE;
});

describe("bot scheduler", () => {
  it("fires a due schedule once, records a run, and moves the trigger on", async () => {
    const db = await import("@companion/db");
    const { tickBots } = await import("./scheduler");
    const bot = await db.createBot({ name: "Scout", purpose: "Triage.", folder: dir }, "alice");
    const t = db.createTrigger(bot.id, { kind: "schedule", schedule: { type: "every", minutes: 60 }, nextRunAt: "2000-01-01T00:00:00.000Z" });

    await tickBots();
    const runs = db.listRuns(bot.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.source).toBe("schedule");
    expect(runs[0]!.triggerId).toBe(t.id);
    expect(runs[0]!.prompt).toBe("Triage.");
    const moved = db.getTrigger(t.id)!;
    expect(moved.nextRunAt).not.toBe("2000-01-01T00:00:00.000Z");
    expect(Date.parse(moved.nextRunAt!)).toBeGreaterThan(Date.now());

    // Not due again: the same trigger never makes a second run on the next tick.
    await tickBots();
    expect(db.listRuns(bot.id)).toHaveLength(1);
  });

  it("never fires a schedule for a disabled bot", async () => {
    const db = await import("@companion/db");
    const { tickBots } = await import("./scheduler");
    const bot = await db.createBot({ name: "Off", purpose: "Rest.", folder: dir }, "alice");
    db.createTrigger(bot.id, { kind: "schedule", schedule: { type: "every", minutes: 60 }, nextRunAt: "2000-01-01T00:00:00.000Z" });
    db.updateBot(bot.id, { enabled: false }, "alice");
    await tickBots();
    expect(db.listRuns(bot.id)).toHaveLength(0);
  });
});
