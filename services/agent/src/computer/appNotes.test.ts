import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appNote, appNoteLine, BUILT_IN_NOTES, loadUserNotes } from "./appNotes.js";

const dirs: string[] = [];
const fileWith = (contents: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "appnotes-"));
  dirs.push(dir);
  const file = join(dir, "AppNotes.json");
  writeFileSync(file, contents);
  return file;
};
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("app notes", () => {
  it("gives the app in front its own tip, and nothing to an app without one", () => {
    expect(appNote("com.apple.Safari")).toContain("address bar");
    expect(appNote("com.example.nothing")).toBe("");
    expect(appNote(undefined)).toBe("");
    expect(appNoteLine("Safari", "com.apple.Safari")).toMatch(/^Safari: /);
    expect(appNoteLine("Safari", "com.example.nothing")).toBe("");
  });

  it("lets a person replace a built-in note, or hide it with an empty string", () => {
    expect(appNote("com.apple.Safari", { "com.apple.Safari": "I keep work tabs pinned." })).toBe("I keep work tabs pinned.");
    expect(appNote("com.apple.Safari", { "com.apple.Safari": "" })).toBe("");
    expect(appNote("com.example.mine", { "com.example.mine": "Use the left pane." })).toBe("Use the left pane.");
  });

  it("reads AppNotes.json, and treats a broken file as no notes", () => {
    const good = fileWith(JSON.stringify({ "com.example.a": "Tip A", "com.example.b": 7 }));
    expect(loadUserNotes(good)).toEqual({ "com.example.a": "Tip A" });
    const broken = fileWith("{ not json");
    expect(loadUserNotes(broken)).toEqual({});
    const missing = join(tmpdir(), "does-not-exist-appnotes.json");
    expect(loadUserNotes(missing)).toEqual({});
  });

  it("keeps every built-in note short: one line the model pays for", () => {
    for (const [id, note] of Object.entries(BUILT_IN_NOTES)) {
      expect(note, id).not.toContain("\n");
      expect(note.length, id).toBeLessThan(140);
    }
  });
});
