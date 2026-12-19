import { describe, expect, it } from "vitest";
import type { BotWire } from "@companion/shared";
import { botChatTitle, buildBotPrompt, memoryAfterRun } from "./prompt";

const bot = (over: Partial<BotWire> = {}): BotWire => ({
  id: "b1", name: "Scout", purpose: "Triage incoming bugs.", folder: "/work",
  approval: "auto", skills: [], memory: "", enabled: true, createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

describe("buildBotPrompt", () => {
  it("carries the job, the skills, the memory and the folder", () => {
    const p = buildBotPrompt({
      bot: bot({ skills: [{ id: "s1", name: "Repro first", text: "Reproduce before guessing." }], memory: "- saw a crash in auth" }),
      run: { source: "schedule", prompt: "Look at issue 42." },
      folder: "/work/repo",
    });
    expect(p).toContain('You are "Scout"');
    expect(p).toContain("Triage incoming bugs.");
    expect(p).toContain("## Repro first");
    expect(p).toContain("Reproduce before guessing.");
    expect(p).toContain("saw a crash in auth");
    expect(p).toContain("Working folder: /work/repo");
    expect(p).toContain("Look at issue 42.");
    expect(p).toContain("no person is watching");
  });

  it("names a character as the voice, not the host", () => {
    const p = buildBotPrompt({
      bot: bot(), run: { source: "manual", prompt: "hi" }, folder: "/w",
      character: { name: "Nora", description: "A calm editor.", desk: "Editor" },
    });
    expect(p).toContain("You answer as Nora (Editor): A calm editor.");
  });

  it("an empty job falls back to the bot's purpose", () => {
    const p = buildBotPrompt({ bot: bot(), run: { source: "manual", prompt: "  " }, folder: "/w" });
    expect(p).toContain("This run's job:\nTriage incoming bugs.");
  });
});

describe("memoryAfterRun", () => {
  it("appends one dated line", () => {
    const m = memoryAfterRun("", "run-12345678", "Fixed the parser.", new Date("2026-05-01T10:00:00Z"));
    expect(m).toBe("- 2026-05-01 (run-1234): Fixed the parser.");
  });

  it("keeps the newest lines under the cap, dropping whole old ones", () => {
    const old = Array.from({ length: 40 }, (_, i) => `- old line ${i} ${"x".repeat(100)}`).join("\n");
    const m = memoryAfterRun(old, "r", "newest", new Date("2026-05-01T10:00:00Z"));
    expect(m.length).toBeLessThanOrEqual(4100);
    expect(m.endsWith("newest")).toBe(true);
    expect(m.split("\n").length).toBeLessThan(40);
  });

  it("an empty result leaves memory alone", () => {
    expect(memoryAfterRun("kept", "r", "   ")).toBe("kept");
  });
});

describe("botChatTitle", () => {
  it("names the bot and shortens a long ask", () => {
    expect(botChatTitle({ name: "Scout" }, "")).toBe("Scout");
    expect(botChatTitle({ name: "Scout" }, "short ask")).toBe("Scout · short ask");
    const long = botChatTitle({ name: "Scout" }, "x".repeat(200));
    expect(long.length).toBeLessThanOrEqual(70);
    expect(long.endsWith("…")).toBe(true);
  });
});
