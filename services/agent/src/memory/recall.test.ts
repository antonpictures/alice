// Recall is a code path. Trigger on real phrasing, always say memory spans
// every conversation, and pre-fill ordinary turns with what's already kept.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

test("recall questions fire on entity, pronoun and cross-chat phrasing", async () => {
  const { isRecallQuestion } = await import("./recall.js");
  expect(isRecallQuestion("what was her handle?")).toBe(true);
  expect(isRecallQuestion("What was her Instagram?")).toBe(true);
  expect(isRecallQuestion("which folder did she use?")).toBe(false);
  expect(isRecallQuestion("which account was shown?")).toBe(true);
  expect(isRecallQuestion("Did I mention Instagram in another chat?")).toBe(true);
  expect(isRecallQuestion("what did we talk about in a previous conversation?")).toBe(true);
  expect(isRecallQuestion("What can you see right now?")).toBe(false);
  expect(isRecallQuestion("hello")).toBe(false);
});

test("a live-view question is not recall: 'do you see' is present tense, not past", async () => {
  const { isRecallQuestion } = await import("./recall.js");
  expect(isRecallQuestion("what do you see?")).toBe(false);
  expect(isRecallQuestion("do you see me?")).toBe(false);
  expect(isRecallQuestion("what do you see on my screen?")).toBe(false);
  // An explicit past hint makes it a question about the past, even about a screen.
  expect(isRecallQuestion("what brand was on my screen?")).toBe(true);
  expect(isRecallQuestion("what did you see on my screen before?")).toBe(true);
  expect(isRecallQuestion("do you remember what I showed you?")).toBe(true);
  expect(isRecallQuestion("what did I show you yesterday?")).toBe(true);
});

test("local chain-of-thought headers are reasoning, never a spoken answer", async () => {
  const { REASONING_OPEN, stripReasoning } = await import("./recall.js");
  for (const text of [
    "Thinking Process:\n\nAnalyze the Request: the user is asking what I see.",
    "Analyze the Camera View:\nSubject: the same woman.",
    "The user is saying, \"She looks amazing, doesn't she?\"",
    "Step 1: look at both pictures.",
  ]) {
    expect(REASONING_OPEN.test(text)).toBe(true);
    expect(stripReasoning(text)).toBe("");
  }
  expect(stripReasoning("Thinking Process:\nAnalyze the Request: decide.\nFinal answer: She is on the shared screen, not the webcam.")).toBe("She is on the shared screen, not the webcam.");
  expect(stripReasoning("I can see the shared screen.")).toBe("I can see the shared screen.");
});

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ol-recall-")); process.env.OPENLIVE_HOME = dir; vi.resetModules(); });
afterEach(() => { delete process.env.OPENLIVE_HOME; rmSync(dir, { recursive: true, force: true }); });

test("memoryHeader lists recent kept facts, nothing invented; empty when none", async () => {
  const { appendFacts } = await import("@companion/db");
  const { memoryHeader } = await import("./recall.js");
  expect(memoryHeader()).toBe("");
  appendFacts([
    { kind: "person", text: "Jade is jade.syret on Instagram.", chatId: "c1" },
    { kind: "preference", text: "The user likes tea.", chatId: "c2" },
  ]);
  const header = memoryHeader();
  expect(header).toContain("Jade is jade.syret on Instagram.");
  expect(header).toContain("The user likes tea.");
  expect(header).toContain("[person]");
});

test("memoryHeader anchors time and omits things and expired claims", async () => {
  const { appendFacts } = await import("@companion/db");
  const { memoryHeader } = await import("./recall.js");
  const old = "2026-01-01T00:00:00.000Z";
  appendFacts([
    { kind: "person", text: "Jade is jade.syret on Instagram." },
    { kind: "fact", text: "The owner is travelling to Rome next week.", at: old, validTo: "2026-01-08T00:00:00.000Z" },
  ]);
  const header = memoryHeader();
  expect(header).toContain("Today:");
  expect(header).toContain("Jade is jade.syret on Instagram.");
  expect(header).not.toContain("travelling to Rome");
});

test("remember that name picks up the name and handle said a turn earlier", async () => {
  const { personRememberTarget } = await import("./recall.js");
  const recent = ["read the comments again -- her name is alva -- @alvainga 2,415 likes"];
  expect(personRememberTarget("Yes, I want you to remember that name.", recent)).toEqual({ name: "Alva", handle: "alvainga" });
  expect(personRememberTarget("remember Jade, jade.syret", [])).toMatchObject({ name: "Jade" });
  expect(personRememberTarget("hello there", recent)).toBeNull();
});

test("salience keeps people and reacted-to facts warm over newer trivia", async () => {
  const { appendFacts } = await import("@companion/db");
  const { memoryHeader, salienceOf } = await import("./recall.js");
  const now = Date.now();
  const day = 86_400_000;
  const old = new Date(now - 10 * day).toISOString();
  appendFacts([
    { kind: "person", text: "Jade is jade.syret on Instagram.", at: old },
    { kind: "fact", text: "The owner mentioned a bus timetable.", at: new Date(now).toISOString() },
    { kind: "preference", text: "The owner loves black tea.", at: new Date(now - day).toISOString() },
  ]);
  const facts = (await import("@companion/db")).readFacts();
  const byText = (t: string) => facts.find((f) => f.text.includes(t))!;
  expect(salienceOf(byText("Jade"), now)).toBeGreaterThan(salienceOf(byText("bus timetable"), now));
  expect(salienceOf(byText("loves black tea"), now)).toBeGreaterThan(salienceOf(byText("bus timetable"), now));
  const header = memoryHeader();
  expect(header.indexOf("Jade")).toBeLessThan(header.indexOf("bus timetable"));
});

test("a plain statement of a name is a memory claim — \"Her name is avaryana\" saves, a question does not", async () => {
  const { personRememberTarget, statedName } = await import("./recall.js");
  expect(personRememberTarget("Her name is avaryana.", [])).toEqual({ name: "Avaryana", handle: undefined });
  expect(personRememberTarget("That's Avaryana Rose.", [])).toEqual({ name: "Avaryana Rose", handle: undefined });
  expect(personRememberTarget("she's Lindsay", [])).toEqual({ name: "Lindsay", handle: undefined });
  // The handle said on screen rides along, as with an explicit remember.
  expect(personRememberTarget("Her name is alva, the handle is @alvainga", [])).toMatchObject({ name: "Alva", handle: "alvainga" });
  // A question is a guess being checked, not a fact being given.
  expect(statedName("Her name is Avaryana?")).toBeNull();
  // Adjectives, platforms and the owner himself are never a new person.
  expect(statedName("That's Instagram.")).toBeNull();
  expect(statedName("she's beautiful")).toBeNull();
  expect(statedName("my name is George")).toBeNull();
  expect(statedName("hello there")).toBeNull();
  // The explicit-remember path is unchanged.
  expect(personRememberTarget("remember Jade, jade.syret", [])).toMatchObject({ name: "Jade" });
  expect(personRememberTarget("hello there", [])).toBeNull();
});

test("past prose verbs and screen handles never mint a person", async () => {
  const { personRememberTarget, latestStatedPerson } = await import("./recall.js");
  // The incident: lyrics pasted with screen OCR riding along. "save" sits
  // mid-sentence, "Every" is followed by a lowercase word, and the handle
  // came from the screen — none of it may become a person.
  const lyrics =
    "Two fierce hearts that he can never save Every rule is only made to break Wide awake through the static";
  expect(personRememberTarget(lyrics, ["@cmssisin\n‘Wal raver res veal"])).toBeNull();
  expect(personRememberTarget(lyrics, [])).toBeNull();
  expect(personRememberTarget("Two hearts beating, never save Every rule is made to break", [])).toBeNull();
  // A handle in quoted-back text is not the owner's to save with the name.
  expect(personRememberTarget("remember Jade", ["she said her handle is 'jade.x'"])).toEqual({ name: "Jade", handle: undefined });
  // The platform-neutral handle fact parses back to name + handle.
  expect(latestStatedPerson([{ kind: "person", text: "Jade's handle is jade.syret." }])).toEqual({ name: "Jade", handle: "jade.syret" });
});

test("the last stated person wins; invalid came-up records are skipped", async () => {
  const { latestStatedPerson, directScreenPersonQuestion, spelledName, personRememberTarget } = await import("./recall.js");
  const facts = [
    { kind: "person" as const, text: "Arunva came up when the owner said: Her name is Arunva.", at: "2026-12-09T01:00:00Z" },
    { kind: "person" as const, text: "Enjoy came up when the owner said: That's the receipt I wanted. Enjoy the call.", at: "2026-12-09T02:00:00Z" },
    { kind: "person" as const, text: "Alba came up when the owner said: Her name is Alba.", at: "2026-12-09T03:00:00Z" },
  ];
  expect(latestStatedPerson(facts)).toEqual({ name: "Alba" });
  expect(latestStatedPerson([{ kind: "person", text: "Alva came up when the owner said: A-L-V-A." }])).toEqual({ name: "Alva" });
  expect(latestStatedPerson([{ kind: "person", text: "Jade is jade.syret on Instagram." }])).toEqual({ name: "Jade", handle: "jade.syret" });
  expect(latestStatedPerson([])).toBeNull();
  expect(directScreenPersonQuestion("What's her name?")).toBe(true);
  expect(directScreenPersonQuestion("who is she")).toBe(true);
  expect(directScreenPersonQuestion("what is she wearing?")).toBe(false);
  expect(directScreenPersonQuestion("what's my name?")).toBe(false);
  // Spelled out in a naming exchange, after a mis-hearing was saved.
  expect(spelledName("A-L-V-A.", ["Her name is Alba.", "Saved Alba to my notes."])).toBe("Alva");
  expect(spelledName("U-S-A.", ["nice day today"])).toBeNull();
  expect(personRememberTarget("A-L-V-A.", ["Her name is Alba.", "Saved Alba to my notes."])).toMatchObject({ name: "Alva" });
});

test("a dressed-up or bare thinking header is still reasoning, and a real answer after it survives", async () => {
  const { REASONING_OPEN, stripReasoning } = await import("./recall.js");
  for (const text of [
    "**Thinking Process:**\n\nAnalyze the request.",
    "## Thinking\n\nAnalyze the request.",
    "Thinking:\n\nAnalyze the user's request.",
  ]) expect(REASONING_OPEN.test(text)).toBe(true);
  expect(stripReasoning("**Thinking Process:**\n\nAnalyze the request.\n\nYeah, let me look that up.")).toBe("Yeah, let me look that up.");
  expect(stripReasoning("Thinking:\n\nActually the price is 46000.\n\nHere it is.")).toBe("Here it is.");
  // An ordinary sentence that starts with the verb is speech, not a scaffold.
  expect(REASONING_OPEN.test("Thinking about it, I think that works.")).toBe(false);
  expect(stripReasoning("Thinking about it, I think that works.")).toBe("Thinking about it, I think that works.");
});
