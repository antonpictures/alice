// One human, one roster entry: a stated short name merges into the kept full
// one instead of becoming a second person ("avaryana" → Avaryana Rose).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

let dir: string;
const realHome = process.env.HOME;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ol-merge-")); process.env.OPENLIVE_HOME = dir; process.env.HOME = dir; vi.resetModules(); });
afterEach(async () => {
  // Windows cannot unlink a database another handle holds open.
  try { const { closeDbForTests } = await import("./sqlite"); closeDbForTests(); } catch { /* never opened */ }
  delete process.env.OPENLIVE_HOME;
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(dir, { recursive: true, force: true });
});

test("samePersonName: equal, fuller, or one first name a prefix of the other — never a 2-letter match", async () => {
  const { samePersonName } = await import("./memory-files");
  expect(samePersonName("Avaryana Rose", "avaryana")).toBe(true);
  expect(samePersonName("Lindsay Lora", "Lindsay")).toBe(true);
  expect(samePersonName("Taylor Swift", "taylor")).toBe(true);
  expect(samePersonName("avaryana", "Avaryana Rose")).toBe(true);
  expect(samePersonName("Al", "Alva")).toBe(false);   // min length: "Al" would match everything
  expect(samePersonName("Chris Evans", "Chris Hemsworth")).toBe(false); // shared first name, two people
  expect(samePersonName("Robert Downey Jr.", "Robert Downey")).toBe(true); // fuller name of the same man
  expect(samePersonName("Lindsay Lora", "Maisie Williams")).toBe(false);
  expect(samePersonName("", "avaryana")).toBe(false);
});

test("a stated short name merges into the kept person instead of opening a third", async () => {
  const { upsertPerson, readPeopleIndex } = await import("./memory-files");
  upsertPerson({ name: "Avaryana Rose" });
  const merged = upsertPerson({ name: "avaryana", slug: "avaryana" });
  const entries = readPeopleIndex();
  expect(entries).toHaveLength(1);
  expect(merged.slug).toBe("avaryana-rose");       // the kept slug, stable for prints and journal
  expect(merged.name).toBe("Avaryana Rose");       // the fuller name stays canonical
  expect(merged.aliases.map((a) => a.toLowerCase())).toContain("avaryana");
});

test("the fuller name becomes canonical when it arrives second", async () => {
  const { upsertPerson, readPeopleIndex } = await import("./memory-files");
  upsertPerson({ name: "avaryana" });
  const full = upsertPerson({ name: "Avaryana Rose", slug: "avaryana-rose" });
  expect(readPeopleIndex()).toHaveLength(1);
  expect(full.name).toBe("Avaryana Rose");
  expect(full.aliases.map((a) => a.toLowerCase())).toContain("avaryana");
  // Sightings and prints still land on the one entry.
  upsertPerson({ name: "avaryana" }, { chatId: "c1" });
  expect(readPeopleIndex()[0]!.sightings).toBe(1);
});

test("durableFact rejects junk person records, keeps real stated-name ones", async () => {
  const { durableFact } = await import("./memory-files");
  expect(durableFact({ kind: "person", text: "Enjoy came up when the owner said: That's the receipt I wanted. Enjoy the call." })).toBe(false);
  expect(durableFact({ kind: "person", text: "Would you be able to tell of how hard I am?" })).toBe(false);
  expect(durableFact({ kind: "fact", text: "The subject sometimes slips from participant into narrator." })).toBe(false);
  expect(durableFact({ kind: "person", text: "Arunva came up when the owner said: Her name is Arunva." })).toBe(true);
  expect(durableFact({ kind: "person", text: "Alva came up when the owner said: A-L-V-A." })).toBe(true);
  expect(durableFact({ kind: "person", text: "Jade is jade.syret on Instagram." })).toBe(true);
  expect(durableFact({ kind: "person", text: "The user's name is George." })).toBe(true);
});

test("compactFacts drops junk facts and their derived people lines", async () => {  const { appendFacts, compactFacts, readFacts, findPerson } = await import("./memory-files");
  // Written straight to disk the way the old, looser gate allowed.
  appendFacts([{ kind: "person", text: "Arunva came up when the owner said: Her name is Arunva." }]);
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { DATA_DIR } = await import("./paths");
  mkdirSync(join(DATA_DIR, "memory", "people"), { recursive: true });
  writeFileSync(join(DATA_DIR, "memory", "people", "owner.md"), "# Owner\n\nThe human who owns this computer.\n- Enjoy came up when the owner said: That's the receipt I wanted. Enjoy the call.\n");
  // The junk fact on disk (appendFacts would reject it now, so seed directly).
  const { appendFileSync } = await import("node:fs");
  appendFileSync(join(DATA_DIR, "memory", "facts.jsonl"), JSON.stringify({ kind: "person", text: "Enjoy came up when the owner said: That's the receipt I wanted. Enjoy the call." }) + "\n", "utf8");
  expect(compactFacts()).toBeGreaterThan(0);
  expect(readFacts().map((f) => f.text)).not.toContain("Enjoy came up when the owner said: That's the receipt I wanted. Enjoy the call.");
  expect(readFacts().map((f) => f.text)).toContain("Arunva came up when the owner said: Her name is Arunva.");
  expect(findPerson("Enjoy") ?? "").not.toContain("Enjoy came up");
});

test("verb phrases and things never become people; a person dossier is dated", async () => {
  const { appendFacts, durableFact, findPerson, listPeopleFiles } = await import("./memory-files");
  expect(durableFact({ kind: "person", text: "Ensures the children learn something on the computer." })).toBe(false);
  expect(durableFact({ kind: "person", text: "Has a friend named Chad." })).toBe(false);
  expect(durableFact({ kind: "object", text: "The owner touched a blue ceramic mug on the desk." })).toBe(false);
  expect(appendFacts([
    { kind: "person", text: "Ensures the children learn something on the computer." },
    { kind: "object", text: "The owner touched a blue ceramic mug on the desk." },
  ])).toBe(0);
  expect(listPeopleFiles().some((p) => p.name === "ensures")).toBe(false);
  appendFacts([{ kind: "person", text: "Gigi is George's ex-girlfriend.", at: "2026-12-17T10:00:00.000Z" }]);
  const body = findPerson("gigi")!;
  expect(body).toContain("## Current");
  expect(body).toContain("Gigi is George's ex-girlfriend.");
  expect(body).toContain("2026-12-17");
  expect(body).toContain("Living dossier");
});

test("rememberPerson's handle fact names no platform", async () => {
  const { rememberPerson, readFacts } = await import("./memory-files");
  rememberPerson("Jade", "jade.syret", "store this human in your memory");
  const texts = readFacts().map((f) => f.text);
  expect(texts).toContain("Jade's handle is jade.syret.");
  expect(texts.join("\n")).not.toContain("Instagram");
});

test("forgetFact removes one fact, its derived line, and its orphaned profile", async () => {
  const { appendFacts, forgetFact, readFacts } = await import("./memory-files");
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { DATA_DIR } = await import("./paths");
  appendFacts([{ kind: "person", text: "Jade's handle is jade.syret." }]);
  const profile = join(DATA_DIR, "memory", "people", "jade.md");
  expect(existsSync(profile)).toBe(true);
  expect(forgetFact("Jade's handle is jade.syret.")).toBe(1);
  expect(readFacts()).toHaveLength(0);
  expect(existsSync(profile)).toBe(false);
  expect(forgetFact("Jade's handle is jade.syret.")).toBe(0);
});

test("one subject keeps one age: a newer claim replaces the older, other subjects stay", async () => {
  const { appendFacts, readFacts } = await import("./memory-files");
  appendFacts([{ kind: "person", text: "Alva was eighteen years old in the photo from 2021." }]);
  appendFacts([{ kind: "person", text: "Jade is 30 years old." }]);
  appendFacts([{ kind: "person", text: "Alva is 6 years old." }]);
  const texts = () => readFacts().map((f) => f.text);
  expect(texts()).not.toContain("Alva was eighteen years old in the photo from 2021.");
  expect(texts()).toContain("Alva is 6 years old.");
  expect(texts()).toContain("Jade is 30 years old.");
  appendFacts([{ kind: "person", text: "Alva is 22 years old." }]);
  expect(texts().filter((t) => t.startsWith("Alva"))).toEqual(["Alva is 22 years old."]);
});

test("resetLearnedMemory also strips stored reasoning, harness traces and the legacy Ollama history", async () => {
  const q = await import("./queries");
  const { resetLearnedMemory } = await import("./memory-files");
  const { getDb } = await import("./sqlite");
  const { DATA_DIR } = await import("./paths");
  const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { join: pathJoin, resolve } = await import("node:path");
  const chat = await q.createChat("reasoning-chat", "Reasoning");
  await q.addMessage(chat.id, "assistant", [
    { type: "reasoning", text: "secret zarquon reasoning" },
    { type: "text", text: "visible answer" },
  ]);
  const ollamaHistory = pathJoin(process.env.HOME!, ".ollama", "history");
  mkdirSync(pathJoin(process.env.HOME!, ".ollama"), { recursive: true });
  writeFileSync(ollamaHistory, "legacy reasoning\n", "utf8");
  const traces = resolve(DATA_DIR, "..", "alice-traces.jsonl");
  writeFileSync(traces, '{"text":"shadow draft"}\n', "utf8");

  resetLearnedMemory();

  const row = getDb().prepare("SELECT content FROM messages WHERE chat_id = ?").get(chat.id) as unknown as { content: string };
  expect(row.content).not.toContain("zarquon reasoning");
  expect(row.content).toContain("visible answer");
  expect(existsSync(ollamaHistory)).toBe(false);
  expect(existsSync(traces)).toBe(false);
});

test("resetLearnedMemory empties facts and people, and leaves the seedable roster names gone", async () => {
  const { appendFacts, upsertPerson, readFacts, readPeopleIndex, resetLearnedMemory } = await import("./memory-files");
  appendFacts([{ kind: "person", text: "Alva is 22 years old." }]);
  upsertPerson({ name: "Alva" }, { chatId: "c1" });
  expect(readFacts().length).toBeGreaterThan(0);
  expect(readPeopleIndex().length).toBeGreaterThan(0);
  resetLearnedMemory();
  expect(readFacts()).toEqual([]);
  expect(readPeopleIndex()).toEqual([]);
});
