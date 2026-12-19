// Recall over what Imperial Daily actually stored, in code. A question about the past
// must never be answered from the camera or from the model's parameters.
import { activeFact, listChats, readFacts, searchFacts, searchMessages, visibleTo, LOCAL_OWNER, type SearchHit, type Fact } from "@companion/db";

/** A question about earlier turns, a named entity we may have seen, or an exact count. */
const PAST = /\b(did|do|have|has)\s+(?:i|we|you)\s+(?:ever|already|before)?\s*(?:mention|say|said|tell|show|showed|keep|kept|remember|talk|share|shared)\b|\b(did|have|has)\s+(?:i|we|you)\s+(?:ever|already|before)?\s*(?:see|seen|look)\b|\bwhat\s+did\s+(?:i|we|you)\s+(?:say|tell|show|mention|call)\b|\bwhen\s+did\s+(?:i|we)\b|\bwhat\s+was\s+the\s+(?:first|last)\b|\bname\s+(?:any|a|the)\b|\bwhat\s+(?:brand|account|handle|swimsuit|swimwear)\b|\bhow\s+many\b|\bbefore\b|\bearlier\b|\byesterday\b/i;
/** "What was her handle?" / "which account?" / "remember what you said in another chat". */
const ENTITY = /\bwhat(?:'s|\s+is|\s+was|\s+were)?\s+(?:her|his|their)\s+[\w'-]+\b|\bwhich\s+(?:handle|account|name|number|brand)\b|\bwhat(?:'s|\s+is|\s+was)\s+(?:her|his|their)\s+name\b/i;
const CROSS_CHAT = /\b(?:another|other|previous|earlier|past|this|that)\s+(?:chat|tab|conversation|session|thread)s?\b|\bacross\s+(?:chats|tabs|conversations|threads)\b|\bin\s+(?:other|another)\s+(?:chats|tabs|conversations)\b/i;
const VIEW_NOW = /\b(camera|screen|see me|look at me|what do you see|describe|right now|in front of me)\b/i;
const PAST_HINT = /\b(ever|before|earlier|first|last|yesterday|remember|mention|showed|shared|day|date)\b/i;

export const isRecallQuestion = (text: string): boolean => {
  const t = text.trim();
  if (!t) return false;
  if (PAST.test(t)) return true; // an explicit past/entity question wins
  if (ENTITY.test(t) || CROSS_CHAT.test(t)) return true;
  if (VIEW_NOW.test(t) && !PAST_HINT.test(t)) return false; // a live-view question is not recall
  return false;
};

/** Some local models emit their chain of thought into the visible text. Never speak it.
 *  The opener may be dressed up for the eye ("**Thinking Process:**", "## Thinking",
 *  "> Analysis"), and a bare "Thinking:" is just as common as "Thinking Process".
 *  The vocabulary is harvested from real leaks: the same outline keeps growing
 *  new labels ("Execution plan", "Determine the output", "Recall constraints"). */
export const REASONING_OPEN = /^(?:[\s>*_#-]*)(?:(?:here'?s|here is)\s+(?:a\s+|my\s+)?(?:thinking|thought|reasoning|analysis)(?:\s+process)?\b|thinking(?:\s+process\b|\s*[:：]|(?=\s*(?:\n|$)))|thought\s+process|chain\s+of\s+thought|analysis|analy[sz]e\b|reasoning|step\s+\d+\b|the\s+user\s+(?:wants|asks|said|says|is)|i\s+need\s+to|wait,|based\s+on\s+the\s+(?:conversation|context|prompt)|let\s+me\s+(?:think|check|look|analy[sz]e)|since\s+i\s+don't\s+have|however,\s+the\s+prompt|analyze\s+the\s+request|determine\s+(?:context|the\s+information|the\s+(?:output|response|action))|formulate(?:\s+(?:a\s+strategy|the|a|my))?\b|execute\s+step|execution\s+plan|initial\s+draft|self[-\s]correction|final\s+check|construct\s+the\s+output|select\s+the\s+tool|identify\s+the\b|recall\s+constraints|refining\b|final\s+(?:output|response)(?:\s+generation)?\b|final\s+polish\b|final\s+response\s+generation\b)/i;

/** A whole message that is a reasoning plan document: 3+ lines that each
 *  open like reasoning. Mirrors the Rust `is_plan_document`. */
const isPlanDocument = (t: string): boolean =>
  t.split("\n").filter((l) => REASONING_OPEN.test(l.trim())).length >= 3;

/** "A.\n\nA." → "A." — a model that printed its draft and then its final
 *  answer as the same paragraph twice. Only collapses when every paragraph is
 *  identical, so real repetition is untouched. */
function dedupeDraft(s: string): string {
  const parts = s.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return parts.length >= 2 && parts.every((p) => p === parts[0]) ? parts[0]! : s;
}

export function stripReasoning(text: string): string {
  return dedupeDraft(stripReasoningCore(text));
}

function stripReasoningCore(text: string): string {
  const t = text.trim();
  if (!REASONING_OPEN.test(t) && !isPlanDocument(t)) return text;
  // A model that reasoned in the open sometimes still marks the answer it
  // meant to give. Only that marked remainder may be spoken. The mark can be
  // a heading ("Final Output Generation:", "Final Response Generation:", the
  // draft's "Final Polish:") — all of it is the mark, not the answer.
  const marks = [...t.matchAll(/(?:^|\n)\s*final(?:\s+(?:answer|output|response|generation|polish|draft))*\s*[:.]?\s*/gi)];
  const mark = marks.at(-1);
  if (mark?.index !== undefined) {
    const candidate = t.slice(mark.index + mark[0].length).replace(/^[-=\s]+/, "").trim();
    if (candidate && !REASONING_OPEN.test(candidate) && !isPlanDocument(candidate)) return candidate;
  }
  const sections = t.split(/\n\s*(?:-{3,}|={3,})\s*/).map((s) => s.trim()).filter(Boolean);
  const section = [...sections].reverse().find((s) => !REASONING_OPEN.test(s) && !isPlanDocument(s));
  if (sections.length > 1 && section) return section;
  const spoken = t.match(/(?:^|[.!?]\s+)((?:I can|I see|I'm|I'll|You|Okay|Sure|No,|Yes,|From |Looking |Here )[\s\S]*)$/);
  if (spoken?.[1]?.trim()) return spoken[1].trim();
  // A thinking block followed by the real answer ("Thinking:\n\n…\n\nHere it is."):
  // the last paragraph that reads like a finished sentence, not more scaffold.
  // Conservative on purpose: a colon-ended heading, a list item or a plan line
  // is never the answer, so the fallback can only save real speech.
  const paras = t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const isAnswerLike = (p: string) =>
    !REASONING_OPEN.test(p) && !isPlanDocument(p) && !/[:;,\-–—]\s*$/.test(p) && !/^(?:[-*+•]|\d+\.)\s/.test(p) &&
    /[.!?]["')\]]?$/.test(p) && p.length <= 400 && !p.includes("\n");
  const tail = [...paras].reverse().find(isAnswerLike);
  if (paras.length > 1 && tail) return tail;
  return "";
}

export const isFaceRemember = (text: string): boolean =>
  /\b(?:remember|note|keep|memorize)\s+(?:what\s+i\s+look\s+like|my\s+face|the\s+way\s+i\s+look)\b/i.test(text.trim());

const NOT_A_NAME = new Set(["can", "could", "would", "you", "please", "remember", "store", "memorize", "save", "instagram", "database", "memory", "her", "his", "their", "yes", "okay", "the", "this", "that", "and", "but", "so", "human", "person", "enjoy", "right", "left", "yeah", "next", "back", "home", "thanks", "hello", "saved", "every"]);

/** A plain statement of a name — "Her name is avaryana", "That's Avaryana Rose",
 *  "she's Lindsay" — is a memory claim even without "remember": the owner naming
 *  someone is telling us who they are. A question ("Her name is Avaryana?") is a
 *  guess being checked, not a fact being given, so it never saves. */
export function statedName(text: string): string | null {
  const t = text.trim();
  if (!t || /\?\s*$/.test(t)) return null;
  const raw =
    // "our"/"jer" are how speech-to-text hears "her" and "our" — the subject
    // is the tell, so a garbled name still saves while "my name is" never does.
    t.match(/\b(?:her|his|their|our|jer)\s+name(?:'s|\s+(?:is|was))\s+([A-Za-z][\w'’-]{2,})/i)?.[1] ??
    t.match(/\b(?:[Tt]hat|[Tt]his)(?:'s|\s+is)\s+([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/)?.[1] ??
    t.match(/\b(?:[Ss]he|[Hh]e)(?:'s|\s+is)\s+([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/)?.[1];
  if (!raw) return null;
  const first = raw.split(/\s+/)[0]!.toLowerCase();
  if (first.length < 3 || NOT_A_NAME.has(first)) return null;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** A request to keep another human (with the handle that was on screen), or a
 *  plain statement of their name — or null. The write has to happen before
 *  anything like "I've noted it" is said. */
export function personRememberTarget(text: string, recent: readonly string[] = []): { name: string; handle?: string } | null {
  // An instruction, not a word in passing. "remember Jade", "can you save her
  // handle", "Alice, remember…" count; a "save" sitting inside pasted prose
  // does not — lyrics ("…never save Every rule…") once saved a person called
  // Every, with a handle harvested from screen OCR riding along on the turn.
  const ASK_PREFIX = String.raw`(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|(?:i|we)\s+want\s+you\s+to\s+|want\s+you\s+to\s+|need\s+you\s+to\s+|hey\s+(?:alice\s+)?|alice\s*[,.:]?\s*|and\s+|also\s+)?`;
  const IMPERATIVE = new RegExp(String.raw`(?:^|[.!?;\n]\s*|,\s*)${ASK_PREFIX}(?:remember|memorize|store|save)\b`, "i");
  const wants = IMPERATIVE.test(text);
  const about = /\b(?:human|person|instagram|handle|girl|woman|man|name)\b/i.test(text)
    || /\bthat name\b/i.test(text) || /\b[A-Z][a-z]{2,}\b/.test(text);
  const hay = [text, ...recent].join("\n");
  let name: string | undefined;
  if (wants && about) {
    // "Her name is Alva" (often said a turn earlier, handle just above it), or
    // the name sitting NEXT to the ask — "remember Jade". Never the last
    // capitalised word anywhere in a long message: that is how a pasted
    // paragraph ending "Enjoy the call." saved a person called Enjoy.
    const named = hay.match(/\b(?:her|his|their|our|jer)\s+name(?:'s|\s+is)\s+([A-Za-z][\w'-]*)/i)?.[1];
    const askedM = text.match(new RegExp(String.raw`(?:^|[.!?;\n]\s*|,\s*)${ASK_PREFIX}(?:remember|memorize|store|save)(?:\s+(?:this|the|her|his|their))?(?:\s+(?:human|person|girl|woman|man))?\s+([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b`));
    let asked = askedM?.[1];
    if (asked && askedM) {
      // A capitalised word followed by a lowercase word is prose — "save Every
      // rule is only made to break" — not a name being handed over. End of
      // utterance, punctuation, a possessive, or "is/was" after it are fine.
      const after = text.slice((askedM.index ?? 0) + askedM[0].length);
      if (/^\s+[a-z]/.test(after) && !/^\s+(?:is|was)\b/i.test(after)) asked = undefined;
      if (asked && NOT_A_NAME.has(asked.split(/\s+/)[0]!.toLowerCase())) asked = undefined;
    }
    name = (named ? named.charAt(0).toUpperCase() + named.slice(1) : undefined) ?? asked ?? statedName(text) ?? undefined;
  } else {
    name = statedName(text) ?? spelledName(text, recent) ?? undefined; // no "remember" needed: a stated name is a claim
  }
  if (!name) return null;
  // A handle the owner frames as a handle counts from her own words this
  // utterance. A bare @handle counts only inside an actual save instruction
  // ("remember that name" — the handle said a turn earlier is the point);
  // with no instruction, screen OCR riding along on the turn is never
  // harvested into a fact about a person.
  const handle =
    text.match(/["“']([a-z0-9_.]{3,})["”']\s+as part of the Instagram handle/i)?.[1] ??
    text.match(/instagram[^.\n]{0,80}?@([a-z0-9_.]{3,})/i)?.[1] ??
    (wants ? hay.match(/@([a-z0-9_.]{3,})/)?.[1] : undefined) ??
    text.match(/\bhandle[^.\n]{0,40}?["“']?([a-z][a-z0-9_]{2,}(?:\.[a-z0-9_]+)?)["”']?/i)?.[1];
  return { name, handle };
}

/** An exact "what's her name / who is she" question. Answered from the pinned
 *  person in code (turn-runner), never by offering the model every name fact
 *  ever kept and letting it list candidates. */
export const directScreenPersonQuestion = (text: string): boolean =>
  /^\s*(?:what(?:'s|\s+is|\s+was)\s+(?:her|his|their)\s+name|who\s+is\s+(?:she|he|that\s+(?:woman|man|girl|guy)|this\s+(?:woman|man|girl|guy)))\s*[?.!]?\s*$/i.test(text.trim());

/** A name spelled out letter by letter ("A-L-V-A.") in a naming exchange:
 *  speech-to-text hears the pronunciation wrong ("Alba") and the owner
 *  spells it. Only counts when the recent turns were actually about a name,
 *  so an acronym shouted mid-conversation never becomes a person. */
export function spelledName(text: string, recent: readonly string[] = []): string | null {
  const m = text.trim().match(/^([A-Za-z](?:-[A-Za-z]){2,})\.?$/);
  if (!m) return null;
  if (!/\b(?:name|saved|correct|spelling|her|she|handle)\b/i.test(recent.slice(-3).join("\n"))) return null;
  const letters = m[1]!.replace(/-/g, "");
  if (letters.length < 3 || letters.length > 12) return null;
  const lower = letters.toLowerCase();
  if (NOT_A_NAME.has(lower)) return null;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export const NO_RECALL = "I don't have anything about that in what I've kept. I search everything I've saved across all your conversations, plus my notes and files on this machine.";

const SALIENCE_CUE = /\b(loves?|likes?|prefer(?:s|red)?|adore|admire|favourite|favorite|gorgeous|beautiful|stunning|obsessed|crush)\b/i;

/** How warm a fact stays in working memory: recency decaying over days,
 *  boosted for people, for handles/brands, and for anything the owner
 *  reacted to with feeling. Pure and clock-injected for tests. */
export function salienceOf(fact: Fact, now = Date.now()): number {
  const at = fact.at ? Date.parse(fact.at) : NaN;
  const ageDays = Number.isFinite(at) ? Math.max(0, (now - at) / 86_400_000) : 30;
  let score = 0.5 + 0.5 * Math.exp(-ageDays / 3);
  if (fact.kind === "person") score += 0.8;
  if (/@[\w.]+/.test(fact.text) || /\b(?:brand|account|handle)\b/i.test(fact.text)) score += 0.3;
  if (SALIENCE_CUE.test(fact.text)) score += 0.5;
  return score;
}

/** The last person name the owner actually stated, from kept facts: the
 *  newest "<Name> came up when the owner said: her name is <Name>" (or a
 *  spelled-out quote, or "<Name>'s handle is <handle>") that validates.
 *  One name, not every candidate ever kept — a long call's working memory
 *  cap drops the turn itself, so this is what survives it. */
export function latestStatedPerson(facts: readonly Fact[]): { name: string; handle?: string } | null {
  for (let i = facts.length - 1; i >= 0; i--) {
    const f = facts[i]!;
    if (f.kind !== "person") continue;
    const t = f.text.trim();
    const withHandle =
      t.match(/^([A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?)\s+is\s+([\w.]{2,})\s+on Instagram\./) ??
      t.match(/^([A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?)(?:'s|\s+is)\s+handle\s+is\s+@?([\w]+(?:\.[\w]+)*)\.?$/);
    if (withHandle && !NOT_A_NAME.has(withHandle[1]!.split(/\s+/)[0]!.toLowerCase())) {
      return { name: withHandle[1]!, handle: withHandle[2] };
    }
    const came = t.match(/^(.+?)\s+came up when the owner said:\s*(.*)$/s);
    if (!came) continue;
    const name = came[1]!.trim();
    const quote = came[2]!;
    const first = name.split(/\s+/)[0]!.toLowerCase();
    if (name.length < 3 || NOT_A_NAME.has(first)) continue;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stated = new RegExp(`\\b(?:her|his|their|our|jer)\\s+name(?:'s|\\s+is)\\s+${esc}\\b`, "i").test(quote);
    const spelled = quote.replace(/[^A-Za-z]/g, "").toLowerCase() === name.replace(/[^A-Za-z]/g, "").toLowerCase() && /^[\w.\s-]+$/.test(quote.trim());
    if (!stated && !spelled) continue;
    const handle = quote.match(/@([a-z0-9_.]{3,})/i)?.[1];
    return { name, ...(handle ? { handle } : {}) };
  }
  return null;
}

/** The same, from disk. Best effort: no facts, no pin. */
export function latestStatedPersonFromDisk(): { name: string; handle?: string } | null {
  try { return latestStatedPerson(readFacts()); } catch { return null; }
}

/**
 * A compact cross-thread header for ordinary turns: what is already known,
 * most salient first, from every conversation. Never invented; empty when
 * nothing. Keeps a small model from treating this conversation as the only
 * memory.
 */
export function memoryHeader(maxFacts = 10, owner: string = LOCAL_OWNER): string {
  let facts: Fact[] = [];
  try {
    // Things (objects) are not tracked separately, and corrected/expired claims
    // stay on disk as history without taking up live context.
    facts = readFacts().filter((f) => f.kind !== "object" && visibleTo(f, owner) && activeFact(f));
  } catch { return ""; }
  if (!facts.length) return "";
  const now = Date.now();
  const recent = [...facts]
    .sort((a, b) => salienceOf(b, now) - salienceOf(a, now) || (b.at ?? "").localeCompare(a.at ?? ""))
    .slice(0, maxFacts);
  const lines = recent.map((f) => `- [${f.kind}] ${f.text.slice(0, 160)}${f.at ? ` (${f.at.slice(0, 10)})` : ""}`);
  return `\n\n--- WHAT YOU'VE KEPT ABOUT THEM (background context from earlier conversations; use it to understand him, not as a topic to raise unless he brings it up) ---\nToday: ${new Date(now).toISOString()}\n${lines.join("\n").slice(0, 1400)}`;
}

/** Disk evidence, formatted for a turn: date, chat, verbatim words. Nothing invented. */
export function recallBlock(query: string, owner: string = LOCAL_OWNER): { text: string; hits: number } {
  const ownChats = new Set(listChats(owner).map((c) => c.id));
  const titles = new Map(listChats(owner).map((c) => [c.id, c.title]));
  const messages: SearchHit[] = searchMessages(query, { limit: 32 }).filter((m) => ownChats.has(m.chatId)).slice(0, 6);
  let facts: Fact[] = searchFacts(query, 4, owner).filter((f) => f.kind !== "object" && activeFact(f));
  // A name question gets the one last-stated name, not every candidate fact
  // the search happened to surface.
  if (directScreenPersonQuestion(query)) {
    const latest = latestStatedPersonFromDisk();
    facts = latest ? [{ kind: "person", text: `${latest.name}${latest.handle ? ` (@${latest.handle})` : ""} was the last name the owner stated for the person on screen.` }] : [];
  }
  if (!messages.length && !facts.length) return { text: "", hits: 0 };
  const lines: string[] = [
    "--- FROM OPENLIVE'S SAVED FILES (read them; do not guess) ---",
    "Answer only from these records. If the answer is not here, say you don't have it. Never fill a gap with a guess, and never use the live camera for a question about the past.",
  ];
  for (const m of messages) {
    const where = `${m.createdAt.slice(0, 10)} · chat "${titles.get(m.chatId) ?? m.chatId.slice(0, 8)}" · ${m.role}`;
    lines.push(`[${where}] ${m.text.slice(0, 420)}`);
  }
  for (const f of facts) lines.push(`[saved fact · ${f.kind}] ${f.text.slice(0, 240)}`);
  return { text: lines.join("\n"), hits: messages.length + facts.length };
}
