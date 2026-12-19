import { describe, expect, it } from "vitest";
import { BOT_TEMPLATES, botFolderSlug, botTemplateById, nextBotRun, scheduleLabel } from "./bots";

// Local wall-clock helpers: a schedule means the person's own time, so the
// tests build dates in local time and compare ISO strings.
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);
const hhmm = (iso: string | null) => {
  const d = new Date(iso!);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

describe("nextBotRun", () => {
  it("a one-off fires once, and never again after its time", () => {
    const from = at(2026, 5, 1, 9).getTime();
    expect(nextBotRun({ type: "once", at: at(2026, 5, 1, 10).toISOString() }, from)).toBe(at(2026, 5, 1, 10).toISOString());
    expect(nextBotRun({ type: "once", at: at(2026, 5, 1, 8).toISOString() }, from)).toBeNull();
  });

  it("every N minutes counts from now, not from a stored origin", () => {
    const from = at(2026, 5, 1, 9, 30).getTime();
    expect(nextBotRun({ type: "every", minutes: 90 }, from)).toBe(new Date(from + 90 * 60_000).toISOString());
    // A bad interval still fires: one minute, never a busy loop.
    expect(nextBotRun({ type: "every", minutes: 0 }, from)).toBe(new Date(from + 60_000).toISOString());
  });

  it("daily lands on today when the time is still ahead, else tomorrow", () => {
    expect(hhmm(nextBotRun({ type: "daily", at: "09:00" }, at(2026, 5, 1, 8).getTime()))).toBe("9:00");
    expect(nextBotRun({ type: "daily", at: "09:00" }, at(2026, 5, 1, 8).getTime())!.slice(0, 10)).toBe("2026-05-01");
    expect(nextBotRun({ type: "daily", at: "09:00" }, at(2026, 5, 1, 10).getTime())!.slice(0, 10)).toBe("2026-05-02");
  });

  it("weekdays skips the weekend: Friday after 9 is Monday", () => {
    // 2026-05-01 is a Friday.
    const next = new Date(nextBotRun({ type: "weekdays", at: "09:00" }, at(2026, 5, 1, 10).getTime())!);
    expect(next.getDay()).toBe(1); // Monday
    expect(hhmm(next.toISOString())).toBe("9:00");
  });

  it("a half-typed time falls back to 9:00 instead of midnight", () => {
    expect(hhmm(nextBotRun({ type: "daily", at: "oops" }, at(2026, 5, 1, 8).getTime()))).toBe("9:00");
  });
});

describe("templates", () => {
  it("have unique ids and real content", () => {
    const ids = BOT_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of BOT_TEMPLATES) {
      expect(t.name.trim()).not.toBe("");
      expect(t.purpose.trim().length).toBeGreaterThan(20);
      expect(t.skills.length).toBeGreaterThan(0);
      for (const s of t.skills) {
        expect(s.id.trim()).not.toBe("");
        expect(s.text.trim().length).toBeGreaterThan(20);
      }
    }
    expect(botTemplateById(ids[0]!)?.id).toBe(ids[0]);
    expect(botTemplateById("nope")).toBeUndefined();
  });
});

describe("botFolderSlug", () => {
  it("is a safe folder name, and never empty", () => {
    expect(botFolderSlug("Carlton is Free")).toBe("carlton-is-free");
    expect(botFolderSlug("  Jeff's Inception Free  ")).toBe("jeff-s-inception-free");
    expect(botFolderSlug("###")).toBe("bot");
    expect(botFolderSlug("a".repeat(80))).toHaveLength(40);
  });
});

describe("scheduleLabel", () => {
  it("reads as a person would say it", () => {
    expect(scheduleLabel({ type: "every", minutes: 60 })).toBe("Every 1 h");
    expect(scheduleLabel({ type: "every", minutes: 30 })).toBe("Every 30 min");
    expect(scheduleLabel({ type: "daily", at: "09:00" })).toBe("Daily · 09:00");
    expect(scheduleLabel({ type: "weekdays", at: "09:00" })).toBe("Weekdays · 09:00");
  });
});
