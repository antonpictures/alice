// The filesystem half of memory: plain files a person can read, grep, edit and
// back up. SQLite stays the write-ahead source of truth; these are projections
// written as turns land and facts are consolidated.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DATA_DIR } from "./paths";
import { purgeReasoning } from "./search";
import { getDb } from "./sqlite";
import type { MessageRole } from "@companion/shared";

export const MEMORY_DIR = resolve(DATA_DIR, "memory");
const CHATS = resolve(MEMORY_DIR, "chats");
const PEOPLE = resolve(MEMORY_DIR, "people");
const PROPS = resolve(MEMORY_DIR, "props");

const dir = (p: string) => mkdirSync(p, { recursive: true });
const stamp = (at: string | number) => new Date(at).toISOString();
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "item";
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

export const transcriptPath = (chatId: string): string => resolve(CHATS, `${slug(chatId)}.md`);

/** One chat per file, in chronological order — `grep -n "bikini" data/memory/chats/*.md`. */
export function appendTranscript(chatId: string, seq: number, role: MessageRole, text: string, createdAt: string): void {
  const body = clean(text);
  if (!body) return;
  dir(CHATS);
  appendFileSync(transcriptPath(chatId), `\n## ${seq} · ${role} · ${stamp(createdAt)}\n${body}\n`, "utf8");
}

export interface Fact {
  kind: "person" | "object" | "event" | "preference" | "fact";
  text: string;
  /** When the claim became true / was learned. Also the dossier's valid_from. */
  at?: string;
  /** When the claim stopped being current. Absent = still active. */
  validTo?: string;
  /** Last time the owner confirmed it. */
  lastVerified?: string;
  chatId?: string;
  seq?: number;
  source?: string;
  /** Whose fact this is. Unset = written before owners existed: the machine owner's. */
  owner?: string;
}

/** A fact that is still current at `now`: corrected/expired records stay on
 *  disk as history but never enter live context. */
export const activeFact = (f: Fact, now = Date.now()): boolean => {
  if (!f.validTo) return true;
  const until = Date.parse(f.validTo);
  return !Number.isFinite(until) || until > now;
};

/** A saved fact is visible to its owner — and legacy (unstamped) facts belong
 *  to the machine owner only, never to visitors. */
export function visibleTo(f: Fact, owner: string): boolean {
  return f.owner === undefined ? owner === "local" : f.owner === owner;
}

/** Rebuild the human-readable index from the append-only JSONL. Cheap: called
 *  only by the background consolidator, never on the reply path. */
function renderFacts(facts: Fact[]): void {
  dir(MEMORY_DIR);
  const byKind = new Map<Fact["kind"], Fact[]>();
  for (const f of facts) byKind.set(f.kind, [...(byKind.get(f.kind) ?? []), f]);
  const out = ["# What Imperial Daily remembers", "", "One fact per line in `facts.jsonl`. This file is a readable view of it.", ""];
  for (const [kind, list] of byKind) {
    out.push(`## ${kind}`, ...list.map((f) => `- ${f.text}${f.at ? `  \`${stamp(f.at)}\`` : ""}${f.validTo ? ` → \`${stamp(f.validTo)}\`` : ""}`), "");
  }
  writeFileSync(resolve(MEMORY_DIR, "facts.md"), out.join("\n"), "utf8");
}

/** A fact worth keeping: a whole sentence about someone or something, not a
 *  fragment, a clock reading, or filler the model happened to emit. */
export const durableFact = (f: Fact): boolean => {
  const t = clean(f.text);
  if (t.length < 15) return false;
  if (f.kind === "object") return false; // things belong to people; never their own dossier
  if (/^\d{1,2}:\d{2}/.test(t)) return false; // a clock reading is not a memory
  if (!/^[A-Z]/.test(t)) return false; // "the facts from the memory." is a fragment
  if (/\blike right when like\b|\bthe facts from\b/i.test(t)) return false;
  // Junk the consolidator used to keep: questions filed as people, facts about
  // the assistant filed as facts about the owner, and "came up" records whose
  // quote never actually states the name ("Enjoy came up when the owner said:
  // That's the receipt I wanted…"). Arunva/Alba-style records pass — the quote
  // really does say "her name is X", spelled-out quotes pass too.
  if (f.kind === "person" && /\?\s*$/.test(t)) return false;
  if (f.kind === "person" && !personSubject(t)) return false; // "Ensures the children…" is not a human
  if (/^the subject\b/i.test(t)) return false;
  if (/\bspeaker of\s*["“]/i.test(t)) return false;
  const came = t.match(/^(.+?)\s+came up when the owner said:\s*(.*)$/s);
  if (came) {
    const name = came[1]!.trim();
    const quote = came[2]!;
    const first = name.split(/\s+/)[0]!.toLowerCase();
    if (NO_PERSON_WORDS.has(first)) return false;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stated = new RegExp(`\\b(?:her|his|their|our|jer)\\s+name(?:'s|\\s+is)\\s+${esc}\\b`, "i").test(quote);
    const spelled = quote.replace(/[^A-Za-z]/g, "").toLowerCase() === name.replace(/[^A-Za-z]/g, "").toLowerCase() && /^[\w.\s-]+$/.test(quote.trim());
    if (!stated && !spelled) return false;
  }
  return true;
};

function writeFacts(facts: Fact[]): void {
  dir(MEMORY_DIR);
  writeFileSync(resolve(MEMORY_DIR, "facts.jsonl"), facts.map((f) => JSON.stringify(f)).join("\n") + (facts.length ? "\n" : ""), "utf8");
  renderFacts(facts);
}

/** Remove one chat's contributions from people/. What it added is withdrawn;
 *  what other facts still name stays. Rebuilt, never patched halfway. Things
 *  (props) are no longer tracked: they belong to people, not beside them. */
function rebuildDerived(kept: Fact[], removed: Fact[]): void {
  const touched = new Map<string, { slug: string; name: string }>();
  for (const f of removed) {
    if (f.kind === "person") {
      const s = personSubject(f.text);
      if (s) touched.set(s.slug, s);
      // Old profiles may predate the structured renderer: strip the exact line.
      if (existsSync(PEOPLE)) {
        const line = `- ${clean(f.text)}`;
        for (const name of readdirSync(PEOPLE).filter((n) => n.endsWith(".md"))) {
          const file = resolve(PEOPLE, name);
          const body = readFileSync(file, "utf8");
          const lines = body.split("\n");
          const filtered = lines.filter((l) => l.trimEnd() !== line);
          if (filtered.length !== lines.length) writeFileSync(file, filtered.join("\n").replace(/\n+$/, "\n"), "utf8");
        }
      }
    }
    if (f.kind === "object") {
      try { rmSync(resolve(PROPS, `${slug(clean(f.text))}.md`), { force: true }); } catch { /* */ }
    }
  }
  if (touched.size) rebuildPersonFiles(kept, touched);
}

/**
 * A conversation deleted is its memory deleted. The per-chat transcript, its
 * facts, any person/prop lines it added, its consolidator watermark, its saved
 * files on disk. What was learned elsewhere, or before, stays.
 */
export function purgeChatMemory(chatId: string): void {
  if (!chatId) return;
  try { rmSync(transcriptPath(chatId), { force: true }); } catch { /* */ }
  const facts = readFacts();
  const removed = facts.filter((f) => f.chatId === chatId);
  const kept = facts.filter((f) => f.chatId !== chatId);
  if (removed.length) { writeFacts(kept); rebuildDerived(kept, removed); }
  // A remembered face contributed by this conversation goes with it; one
  // recorded before attribution, or by no conversation, stays.
  const face = resolve(PEOPLE, "owner-face.md");
  if (existsSync(face)) {
    try { if (readFileSync(face, "utf8").includes(`- Conversation: ${chatId}`)) rmSync(face, { force: true }); } catch { /* */ }
  }
  purgeJournalAndPrints(chatId);
  // The idle consolidator's watermark for this chat.
  const watermarks = resolve(MEMORY_DIR, "consolidated.json");
  if (existsSync(watermarks)) {
    try {
      const seen = JSON.parse(readFileSync(watermarks, "utf8")) as Record<string, number>;
      if (chatId in seen) { delete seen[chatId]; writeFileSync(watermarks, JSON.stringify(seen), "utf8"); }
    } catch { /* */ }
  }
}

// ─── People roster + explorer journal ──────────────────────────────────────
// The roster is who Imperial Daily knows a human by: name, handles, works, local
// face prints, sightings. Plain JSON a person can read, grep and delete.

export type PersonKind = "owner" | "named" | "public";

export interface FacePrint { feature: number[]; chatId?: string; at: string }

export interface PersonEntry {
  slug: string;
  name: string;
  kind: PersonKind;
  aliases: string[];
  handles: string[];
  works: string[];
  prints: FacePrint[];
  sightings: number;
  firstSeen?: string;
  lastSeen?: string;
  /** Private count of the owner's admiration cues. Never read out unasked. */
  admiredByOwner: number;
  sourceChatIds: string[];
}

const PEOPLE_INDEX = resolve(PEOPLE, "index.json");
export const journalPath = (): string => resolve(MEMORY_DIR, "explorer-journal.md");

export function readPeopleIndex(): PersonEntry[] {
  if (!existsSync(PEOPLE_INDEX)) return [];
  try {
    const raw = JSON.parse(readFileSync(PEOPLE_INDEX, "utf8")) as PersonEntry[];
    return Array.isArray(raw) ? raw.filter((p) => p && typeof p.slug === "string" && typeof p.name === "string") : [];
  } catch { return []; }
}

export function writePeopleIndex(entries: PersonEntry[]): void {
  dir(PEOPLE);
  writeFileSync(PEOPLE_INDEX, JSON.stringify(entries, null, 2) + "\n", "utf8");
}

const union = (a: string[] = [], b: string[] = []): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of [...a, ...b]) {
    const t = clean(s);
    const k = t.toLowerCase();
    if (t && !seen.has(k)) { seen.add(k); out.push(t); }
  }
  return out;
};

/** Two names for the same human: equal, or one's first name a prefix of the
 *  other's ("avaryana" and "Avaryana Rose"). The fuller name becomes the
 *  canonical one; the shorter stays as an alias, so one person is never two. */
export function samePersonName(a: string, b: string): boolean {
  const k = (s: string) => clean(s).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
  const x = k(a), y = k(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xt = x.split(" "), yt = y.split(" ");
  const wx = xt[0]!, wy = yt[0]!;
  if (Math.min(wx.length, wy.length) < 4) return false; // "Al" matches too much
  // A stated short name merges into the fuller kept one ("avaryana" →
  // "Avaryana Rose"). Two full names that merely share a first name are
  // two people ("Chris Evans" is not "Chris Hemsworth").
  if (xt.length === 1 || yt.length === 1) return wx === wy || wx.startsWith(wy) || wy.startsWith(wx);
  const [shorter, longer] = xt.length <= yt.length ? [xt, yt] : [yt, xt];
  return shorter.every((tok, i) => tok === longer[i] || longer[i]!.startsWith(tok));
}

/** Add or update one human by name. A sighting bumps the count and stamps. */
export function upsertPerson(
  incoming: Partial<PersonEntry> & { name: string },
  sighting?: { chatId?: string; at?: string },
): PersonEntry {
  const entries = readPeopleIndex();
  const id = slug(incoming.slug ?? incoming.name);
  const at = sighting?.at ?? new Date().toISOString();
  const incomingName = clean(incoming.name);
  let entry = entries.find((p) => p.slug === id);
  // A name that only differs from a kept one by fullness merges into that
  // person: "Her name is avaryana" attaches to Avaryana Rose, not a third soul.
  if (!entry) {
    const near = entries.find((p) => samePersonName(p.name, incomingName) || p.aliases.some((al) => samePersonName(al, incomingName)));
    if (near) entry = near;
  }
  const merged = !!entry && entry.slug !== id;
  if (!entry) {
    entry = {
      slug: id, name: incomingName, kind: incoming.kind ?? "named",
      aliases: [], handles: [], works: [], prints: [], sightings: 0,
      admiredByOwner: 0, sourceChatIds: [],
    };
    entries.push(entry);
  }
  if (merged) {
    // Canonical name is the fuller one; the shorter form becomes an alias.
    if (incomingName.length > entry.name.length) {
      entry.aliases = union(entry.aliases, [entry.name]);
      entry.name = incomingName;
    } else if (incomingName && incomingName.toLowerCase() !== entry.name.toLowerCase()) {
      entry.aliases = union(entry.aliases, [incomingName]);
    }
  } else {
    entry.name = incomingName || entry.name;
  }
  if (incoming.kind) entry.kind = incoming.kind;
  entry.aliases = union(entry.aliases, incoming.aliases);
  entry.handles = union(entry.handles, incoming.handles);
  entry.works = union(entry.works, incoming.works);
  for (const print of incoming.prints ?? []) {
    if (print.feature.length >= 10) entry.prints.push({ ...print, feature: print.feature.map((n) => Math.round(n * 1e6) / 1e6) });
  }
  if (entry.prints.length > 5) entry.prints = entry.prints.slice(-5);
  entry.admiredByOwner = Math.max(entry.admiredByOwner, incoming.admiredByOwner ?? 0);
  if (sighting) {
    entry.sightings += 1;
    entry.firstSeen ??= at;
    entry.lastSeen = at;
    if (sighting.chatId && !entry.sourceChatIds.includes(sighting.chatId)) entry.sourceChatIds.push(sighting.chatId);
  }
  writePeopleIndex(entries);
  return entry;
}

/** One private admiration cue from the owner, counted on their profile. */
export function bumpAdmiration(slugId: string): void {
  const entries = readPeopleIndex();
  const entry = entries.find((p) => p.slug === slugId);
  if (!entry) return;
  entry.admiredByOwner += 1;
  writePeopleIndex(entries);
}

/** Delete a human everywhere: index entry, profile file, journal lines. */
export function deletePersonProfile(slugId: string): void {
  const id = slug(slugId);
  writePeopleIndex(readPeopleIndex().filter((p) => p.slug !== id));
  try { rmSync(resolve(PEOPLE, `${id}.md`), { force: true }); } catch { /* */ }
  const file = journalPath();
  if (existsSync(file)) {
    const kept = readFileSync(file, "utf8").split("\n").filter((l) => !l.includes(`person:${id} `) && !l.trimEnd().endsWith(`person:${id}`));
    writeFileSync(file, kept.join("\n"), "utf8");
  }
}

/** Append one timestamped sighting. Timestamps are for later calculation and
 *  recall ("who did I see Friday?"), never read out unless asked. */
export function recordSighting(input: { who: string; slug?: string; evidence: string; chatId?: string; at?: string }): void {
  dir(MEMORY_DIR);
  const file = journalPath();
  if (!existsSync(file)) writeFileSync(file, "# Explorer journal\n\nOne line per sighting: when, which conversation, who, and the evidence. Private, on this machine.\n", "utf8");
  const at = input.at ?? new Date().toISOString();
  appendFileSync(file, `- ${at} · chat:${input.chatId ?? "-"} · person:${input.slug ?? "unknown"} · ${clean(input.who)} — ${clean(input.evidence).slice(0, 200)}\n`, "utf8");
  if (input.slug) upsertPerson({ name: input.who, slug: input.slug }, { chatId: input.chatId, at });
}

function purgeJournalAndPrints(chatId: string): void {
  const file = journalPath();
  if (existsSync(file)) {
    const lines = readFileSync(file, "utf8").split("\n");
    const kept = lines.filter((l) => !l.includes(`chat:${chatId} ·`));
    if (kept.length !== lines.length) writeFileSync(file, kept.join("\n"), "utf8");
  }
  const entries = readPeopleIndex();
  let changed = false;
  for (const entry of entries) {
    const prints = entry.prints.filter((p) => p.chatId !== chatId);
    if (prints.length !== entry.prints.length) { entry.prints = prints; changed = true; }
    if (entry.sourceChatIds.includes(chatId)) { entry.sourceChatIds = entry.sourceChatIds.filter((c) => c !== chatId); changed = true; }
  }
  // Sightings are recountable from what journal lines remain.
  if (existsSync(file)) {
    const remaining = readFileSync(file, "utf8").split("\n");
    for (const entry of entries) {
      const hits = remaining.filter((l) => l.includes(`person:${entry.slug} ·`));
      if (hits.length !== entry.sightings) {
        entry.sightings = hits.length;
        entry.firstSeen = hits[0]?.slice(2, 26);
        entry.lastSeen = hits.at(-1)?.slice(2, 26);
        changed = true;
      }
    }
  }
  if (changed) writePeopleIndex(entries);
}

/** Drop facts that never should have been kept, and rebuild the readable view. */
export function compactFacts(): number {
  const facts = readFacts();
  const kept = facts.filter(durableFact);
  if (kept.length === facts.length) return 0;
  // The derived people/props lines a dropped fact added go with it, so a
  // pruned junk person does not linger as an orphan profile file.
  rebuildDerived(kept, facts.filter((f) => !durableFact(f)));
  writeFileSync(resolve(MEMORY_DIR, "facts.jsonl"), kept.map((f) => JSON.stringify(f)).join("\n") + (kept.length ? "\n" : ""), "utf8");
  renderFacts(kept);
  rebuildAllPersonFiles(kept);
  return facts.length - kept.length;
}

/** Forget one exact fact — a correction, or one that never should have been
 *  kept — and rebuild the readable view and derived person/prop lines.
 *  A person profile left with no fact lines at all goes with it (the owner's
 *  own profile never does). Returns how many facts were removed. */
export function forgetFact(text: string): number {
  const facts = readFacts();
  const target = clean(text).toLowerCase();
  const removed = facts.filter((f) => clean(f.text).toLowerCase() === target);
  if (!removed.length) return 0;
  const kept = facts.filter((f) => !removed.includes(f));
  writeFacts(kept);
  rebuildDerived(kept, removed);
  for (const f of removed) {
    if (f.kind !== "person") continue;
    const who = personOf(f.text);
    if (who === "owner") continue;
    const file = resolve(PEOPLE, `${who}.md`);
    if (existsSync(file) && !readFileSync(file, "utf8").split("\n").some((l) => l.startsWith("- "))) {
      try { rmSync(file, { force: true }); } catch { /* */ }
    }
  }
  return removed.length;
}

export function readFacts(): Fact[] {
  const file = resolve(MEMORY_DIR, "facts.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line) as Fact]; } catch { return []; }
  });
}

const WORD_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
};

/** A number as digits or as spoken ("22", "eighteen", "twenty-two", "twenty two"). */
function numberOf(s: string): number | null {
  const t = s.toLowerCase().trim();
  if (/^\d{1,3}$/.test(t)) return Number(t);
  let n = 0;
  for (const w of t.split(/[\s-]+/).filter(Boolean)) {
    if (w === "hundred") { n = (n || 1) * 100; continue; }
    if (WORD_NUM[w] === undefined) return null;
    n += WORD_NUM[w]!;
  }
  return n || null;
}

const AGE_CLAIM = /\b([\p{L}][\p{L}'\u2019 -]{0,40}?)\s+(?:is|was)\s+(\d{1,3}|[a-z]+(?:[\s-][a-z]+){0,2})\s+years?\s+old\b/iu;

/** Who a fact ages, and at what age: "Alva was eighteen years old…" →
 *  { who: "alva", age: 18 }. Null when the fact states no age. Two facts on
 *  the same who cannot both be true, so the newer one replaces the older. */
export function ageClaim(text: string): { who: string; age: number } | null {
  const m = clean(text).match(AGE_CLAIM);
  const age = m && numberOf(m[2]!);
  if (!m || !age || age > 120) return null;
  const who = m[1]!.toLowerCase().replace(/^(?:the|a)\s+/, "").replace(/[^\p{L}\p{N} ]/gu, " ")
    .split(/\s+/).filter(Boolean).slice(-2).join(" ");
  return who ? { who, age } : null;
}

/** Append durable facts, de-duplicated by their text and one age per subject.
 *  Returns how many were new. */
export function appendFacts(incoming: Fact[]): number {
  const facts = readFacts();
  const seen = new Set(facts.map((f) => clean(f.text).toLowerCase()));
  const written: Fact[] = [];
  const replaced: Fact[] = [];
  for (const f of incoming) {
    const text = clean(f.text);
    if (!text || seen.has(text.toLowerCase()) || !durableFact({ ...f, text })) continue;
    seen.add(text.toLowerCase());
    // Owner rides with the fact: a fact from a visitor's chat is stamped with
    // their id (chatOwner reads the chats table); unstamped facts predate
    // owners and stay visible to the machine owner only (see visibleTo).
    let owner = f.owner;
    try {
      // Local lookup (not via queries.ts: that module imports this one).
      owner ??= f.chatId ? (getDb().prepare("SELECT owner FROM chats WHERE id = ?").get(f.chatId) as { owner?: string } | undefined)?.owner ?? undefined : undefined;
    } catch { /* bookkeeping never breaks a turn */ }
    const at = f.at ?? new Date().toISOString();
    const fact: Fact = { ...f, text, at, lastVerified: f.lastVerified ?? at, ...(owner ? { owner } : {}) };
    // One subject, one age: a newer claim replaces older ones instead of
    // stacking a contradiction beside them ("Alva is 6" next to "Alva is 22").
    const claim = fact.kind === "person" ? ageClaim(text) : null;
    if (claim) {
      for (let i = facts.length - 1; i >= 0; i--) {
        const old = facts[i]!;
        const oc = old.kind === "person" ? ageClaim(old.text) : null;
        if (oc && oc.who === claim.who && oc.age !== claim.age) {
          seen.delete(clean(old.text).toLowerCase());
          replaced.push(...facts.splice(i, 1));
        }
      }
    }
    facts.push(fact);
    written.push(fact);
  }
  if (written.length) {
    dir(MEMORY_DIR);
    if (replaced.length) {
      writeFacts(facts);
      rebuildDerived(facts, replaced);
    } else {
      appendFileSync(resolve(MEMORY_DIR, "facts.jsonl"), written.map((f) => JSON.stringify(f)).join("\n") + "\n", "utf8");
      renderFacts(facts);
    }
    const touched = new Map<string, { slug: string; name: string }>();
    for (const f of written) {
      if (f.kind !== "person") continue;
      const s = personSubject(f.text);
      if (s) touched.set(s.slug, s);
    }
    if (touched.size) rebuildPersonFiles(facts, touched);
  }
  return written.length;
}

/** Words that open a sentence but never name a human. The old extractor
 *  turned "Ensures the children learn something on the computer" into a
 *  person called Ensures; the shape check below stops that class of bug. */
const NO_PERSON_WORDS = new Set([
  "the", "this", "that", "these", "those", "you", "your", "my", "we", "our", "they", "their",
  "he", "she", "it", "its", "i", "yes", "no", "okay", "ok", "fast", "ensures", "ensure", "has",
  "have", "cooks", "cook", "tests", "test", "picks", "pick", "reduced", "reduce", "changed",
  "change", "enjoy", "right", "left", "saved", "hello", "thanks", "human", "person", "user",
  "owner", "ai", "artificial", "system", "speaker", "reaction", "professional",
]);

/** The human a fact is about, or null when the sentence is not about a
 *  person at all. Owner self-facts map to "owner"; a named human needs a
 *  proper name followed by a person-claim verb ("Gigi is…", "Jade's handle…",
 *  "Alice likes…"). */
export function personSubject(text: string): { slug: string; name: string } | null {
  const t = clean(text);
  if (/^\s*(?:the\s+)?(?:user|owner)\b/i.test(t)) return { slug: "owner", name: "Owner" };
  if (/^\s*I\b/.test(t)) return { slug: "owner", name: "Owner" };
  const selfNamed = t.match(/^My\s+name\s+is\s+([A-Z][\p{L}'’-]*)/u)?.[1];
  if (selfNamed && !NO_PERSON_WORDS.has(selfNamed.toLowerCase())) {
    return { slug: slug(selfNamed), name: selfNamed };
  }
  const m = t.match(/^([A-Z][\p{L}-]*(?:\s+[A-Z][\p{L}-]*)?)(.*)$/u);
  if (!m) return null;
  const name = m[1]!.trim();
  const rest = m[2]!;
  if (NO_PERSON_WORDS.has(name.split(/\s+/)[0]!.toLowerCase())) return null;
  const claim =
    /^(?:['’]s\b|\s+(?:is|was|were|has|had|likes?|loves?|prefers?|wants?|works?|lives?|came up|was introduced|told|said|knows?|plays?|studies|teaches?|made|wrote|went|grew|became|seems?|feels?|thinks?|believes?|remembers?|mentioned|described|addresses|uses?|keeps?|needs?|helps?|takes?|gives?|makes?|writes?|reads?|watches?|listens?|enjoys?|hates?|misses?|will|can|does|did|speaks?|owns?|turned|turns?|met|married|divorced|dating|expects?|graduated|retired|cares?)\b)/i;
  if (!claim.test(rest)) return null;
  return { slug: slug(name), name };
}

/** Legacy name helper: the subject slug, or "owner" when unreadable. */
export function personOf(text: string): string {
  return personSubject(text)?.slug ?? "owner";
}

/** Render one person's file from their active and expired facts. The file is
 *  a living dossier: current claims first, dated history below. */
function rebuildPersonFiles(facts: readonly Fact[], touched: Map<string, { slug: string; name: string }>): void {
  dir(PEOPLE);
  for (const { slug: who, name } of touched.values()) {
    const file = resolve(PEOPLE, `${who}.md`);
    const mine = facts.filter((f) => f.kind === "person" && personSubject(f.text)?.slug === who);
    if (!mine.length) {
      if (who !== "owner") { try { rmSync(file, { force: true }); } catch { /* */ } }
      continue;
    }
    const display = who === "owner" ? "Owner" : name || who;
    const current = mine.filter((f) => activeFact(f)).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
    const past = mine.filter((f) => !activeFact(f)).sort((a, b) => (b.validTo ?? "").localeCompare(a.validTo ?? ""));
    const line = (f: Fact, historical: boolean) => {
      const from = f.at ? stamp(f.at).slice(0, 10) : "unknown";
      const to = historical && f.validTo ? ` → ${stamp(f.validTo).slice(0, 10)}` : "";
      const verified = f.lastVerified && f.lastVerified !== f.at ? ` · verified ${stamp(f.lastVerified).slice(0, 10)}` : "";
      return `- ${clean(f.text)}  \`${from}${to}${verified}\``;
    };
    const out = [`# ${display}`, "", "Living dossier — current claims first, dated history below.", "", "## Current"];
    if (current.length) out.push(...current.map((f) => line(f, false)));
    else out.push("_No current claims._");
    if (past.length) out.push("", "## Earlier", ...past.map((f) => line(f, true)));
    writeFileSync(file, out.join("\n") + "\n", "utf8");
  }
}

/** Rebuild every profile that has facts after a compaction pass. */
function rebuildAllPersonFiles(facts: readonly Fact[]): void {
  const touched = new Map<string, { slug: string; name: string }>();
  for (const f of facts) {
    if (f.kind !== "person") continue;
    const s = personSubject(f.text);
    if (s) touched.set(s.slug, s);
  }
  if (touched.size) rebuildPersonFiles(facts, touched);
}

/** A human the owner named, with the handle the owner gave. A real
 *  write, so "I have noted this information" is only said when it is true.
 *  The handle fact asserts no platform: the owner may never have named one,
 *  and a template that adds "on Instagram" invents a fact of its own. */
export function rememberPerson(name: string, handle?: string, note?: string, chatId?: string): void {
  const facts: Fact[] = [];
  if (handle) facts.push({ kind: "person", text: `${name}'s handle is ${handle}.`, ...(chatId ? { chatId } : {}) });
  const said = note ? clean(note) : "";
  if (said) facts.push({ kind: "person", text: `${name} came up when the owner said: ${said.slice(0, 160)}`, ...(chatId ? { chatId } : {}) });
  if (!facts.length) facts.push({ kind: "person", text: `${name} was introduced by the owner.`, ...(chatId ? { chatId } : {}) });
  appendFacts(facts);
}

/** The human-readable people profile files, by name. */
export function listPeopleFiles(): { name: string; body: string }[] {
  if (!existsSync(PEOPLE)) return [];
  return readdirSync(PEOPLE).filter((f) => f.endsWith(".md")).map((f) => ({
    name: f.replace(/\.md$/, ""),
    body: readFileSync(resolve(PEOPLE, f), "utf8").trim(),
  }));
}

/** What is on disk about a human, by name or handle, or null. */
export function findPerson(query: string): string | null {
  if (!existsSync(PEOPLE)) return null;
  const q = clean(query).toLowerCase();
  for (const f of readdirSync(PEOPLE)) {
    if (!f.endsWith(".md")) continue;
    const body = readFileSync(resolve(PEOPLE, f), "utf8");
    if (f.toLowerCase().includes(q) || body.toLowerCase().includes(q)) return body;
  }
  return null;
}

/** A face memory is only a memory once it has actually been written. */
export function rememberOwnerFace(description: string, source: string, chatId?: string): void {
  dir(PEOPLE);
  const file = resolve(PEOPLE, "owner-face.md");
  const from = chatId ? `- Conversation: ${clean(chatId)}\n` : "";
  writeFileSync(file, `# Owner's face\n\n- ${clean(description)}\n- Source: ${clean(source)}\n- Recorded: ${new Date().toISOString()}\n${from}`, "utf8");
}

export function ownerFaceRemembered(): boolean {
  return existsSync(resolve(PEOPLE, "owner-face.md"));
}

/** Substring/word search over consolidated facts. No FTS needed for hundreds of lines. */
export function searchFacts(query: string, limit = 6, owner?: string): Fact[] {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!terms.length) return [];
  const all = owner === undefined ? readFacts() : readFacts().filter((f) => visibleTo(f, owner));
  return all
    .map((f) => ({ f, score: terms.filter((t) => f.text.toLowerCase().includes(t)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.f);
}

/** Forget everything learned about people and the world: the facts file and
 *  its readable view, the people roster with their profiles and prints, props,
 *  the explorer journal, the per-chat memory transcripts — and every stored
 *  reasoning trace: the reasoning blocks inside SQLite messages, the harness
 *  shadow-trace file, and the legacy Ollama CLI history where sessions run
 *  direct against Ollama left their thinking. Conversation text itself stays
 *  in SQLite; the caller clears notes and seals the consolidator's watermark,
 *  or the next idle pass re-learns what was just forgotten. */
export function resetLearnedMemory(): void {
  writeFacts([]);
  for (const sub of [CHATS, PEOPLE, PROPS]) rmSync(sub, { recursive: true, force: true });
  try { rmSync(journalPath(), { force: true }); } catch { /* */ }
  try { purgeReasoning(); } catch { /* no database yet: nothing to strip */ }
  // The harness trace env points at the home root's alice-traces.jsonl (the
  // parent of the data dir in the dev layout); sweep both spellings.
  for (const traces of [resolve(DATA_DIR, "..", "alice-traces.jsonl"), resolve(DATA_DIR, "alice-traces.jsonl")]) {
    try { rmSync(traces, { force: true }); } catch { /* */ }
  }
  // $HOME wins when set: os.homedir() ignores it on Windows (USERPROFILE),
  // which would sweep the real profile instead of the configured home.
  try { rmSync(join(process.env.HOME?.trim() ? process.env.HOME : homedir(), ".ollama", "history"), { force: true }); } catch { /* legacy store absent */ }
}
