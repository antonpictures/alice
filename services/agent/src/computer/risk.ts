import { irreversibleShell } from "../capabilities/risk.js";

// What a computer-use action is about to do that cannot be taken back, in the
// terms a person would use. The model's own care is not enough: after Flow's
// one consent for acting on the machine, a click on "Send" or "Delete" would
// otherwise run unasked. This is a floor, not a classifier: it reads the
// accessibility tree the model acted on, and it only ever adds a question.
//
// The label lists and the dialog reasoning are adapted from Glide's RiskGate
// (https://github.com/kendrekaran/glide, MIT, Copyright (c) Karan Kendre).

export interface RiskElement {
  index: number;
  /** The rendered role, lowercase ("button", "menu item", "text area"). */
  role: string;
  label: string;
  enabled: boolean;
}

/** What the model last saw: enough to judge the target of the next action. */
export interface RiskScreen {
  appName?: string;
  bundleId?: string;
  treeText?: string;
  focusedElement?: number;
}

// ── reading the tree ────────────────────────────────────────────────────────

/** Longest first, so "menu item" wins over "menu" and "text area" over "text". */
const ROLE_PREFIXES = [
  "menu bar item", "menu item", "menu button", "text entry area", "text area", "text field",
  "scroll area", "pop up button", "radio button", "check box", "disclosure triangle",
  "outline row", "tab group", "combo box", "color well", "value indicator", "progress indicator",
  "split group", "html content", "static text", "menu", "button", "link", "row", "cell", "tab",
  "window", "sheet", "dialog", "popover", "group", "container", "text",
];
const SECTION = /, (?:Description|Value|Placeholder|Secondary Actions|Text):/;

/** One element per numbered line of the helper's tree text. */
export function parseElements(treeText: string): RiskElement[] {
  const out: RiskElement[] = [];
  for (const line of treeText.split("\n")) {
    const m = /^\t*(\d+) (.*)$/.exec(line);
    if (!m) continue;
    const rest = m[2]!;
    const lower = rest.toLowerCase();
    const role = ROLE_PREFIXES.find((r) => lower === r || lower.startsWith(`${r} `) || lower.startsWith(`${r}(`) || lower.startsWith(`${r},`)) ?? lower.split(/[ ,(]/, 1)[0]!;
    let after = rest.slice(role.length);
    let traits = "";
    const t = /^\s*\(([^)]*)\)/.exec(after);
    if (t) { traits = t[1]!; after = after.slice(t[0].length); }
    const label = after.split(SECTION)[0]!.trim();
    out.push({ index: Number(m[1]), role, label, enabled: !/\bdisabled\b/.test(traits) });
  }
  return out;
}

export function elementAt(screen: RiskScreen | null, index: number | undefined): RiskElement | undefined {
  if (!screen?.treeText || index === undefined) return undefined;
  return parseElements(screen.treeText).find((e) => e.index === index);
}

/** The focused element's number: the snapshot's own field, else the tree's closing line. */
export function focusedElement(screen: RiskScreen | null): RiskElement | undefined {
  if (!screen?.treeText) return undefined;
  const index = screen.focusedElement ?? Number(/^Focused: (\d+) /m.exec(screen.treeText)?.[1]);
  return elementAt(screen, Number.isFinite(index) ? index : undefined);
}

// ── words ──────────────────────────────────────────────────────────────────

/** Lowercased words, with invisible characters gone: "Se\u200Bnd" is "send". */
export function words(label: string): string[] {
  return label.replace(/\p{Cf}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

const startsWith = (w: string[], phrase: string[]) => phrase.every((p, i) => w[i] === p);

// ── risky controls ─────────────────────────────────────────────────────────

const COMMITTING_ROLES = new Set(["button", "menu item", "menu button", "link"]);

/** Label beginnings (whole words) of controls that send, publish, pay or delete. */
const RISKY_PHRASES: string[][] = [
  ["send"], ["post"], ["publish"], ["submit"], ["reply"], ["tweet"],
  ["buy"], ["purchase"], ["pay"], ["place", "order"], ["place", "your", "order"], ["order", "now"],
  ["checkout"], ["check", "out"], ["proceed", "to", "checkout"], ["transfer"],
  ["delete"], ["remove"], ["erase"], ["discard"], ["empty", "trash"], ["empty", "bin"],
  ["move", "to", "trash"], ["move", "to", "bin"], ["uninstall"], ["sign", "out"], ["log", "out"],
];

const isTextInput = (e: RiskElement) => /text field|text area|text entry|search field/.test(e.role);

/** The element's label when acting on it looks outward-facing or destructive. */
export function riskyLabel(e: RiskElement): string | null {
  if (!COMMITTING_ROLES.has(e.role) || !e.enabled || isTextInput(e)) return null;
  const w = words(e.label);
  // Short labels only: a long link that merely mentions "delete" is not a Delete button.
  if (!w.length || w.length > 4 || !RISKY_PHRASES.some((p) => startsWith(w, p))) return null;
  return e.label.slice(0, 40);
}

// ── confirmation dialogs ───────────────────────────────────────────────────

const CONFIRM_LABELS = new Set(["ok", "yes", "continue", "confirm", "proceed", "agree", "allow", "i understand"]);
const CONFIRM_WORDS = new Set(["yes", "ok", "continue", "confirm", "proceed"]);
const COMMITTING_VERBS = new Set(["delete", "erase", "remove", "discard", "replace", "overwrite", "empty", "uninstall", "send", "pay", "purchase"]);
const BACK_OUT = [["cancel"], ["no"], ["not", "now"], ["close"], ["back"], ["dismiss"], ["keep"], ["don", "t"], ["do", "not"]];

const WARNING_PHRASES = [
  "delete", "erase", "permanently", "cannot be undone", "can't be undone", "can not be undone",
  "remove", "discard", "overwrite", "replace the existing", "replace it", "will be lost", "send",
  "purchase", "pay", "empty the trash", "uninstall", "factory reset", "sign out", "log out",
];

/** Whether a button label in a warning dialog accepts the warning. */
export function acceptsDialogWarning(label: string): boolean {
  const w = words(label);
  if (!w.length || BACK_OUT.some((p) => startsWith(w, p))) return false;
  if (CONFIRM_LABELS.has(w.join(" "))) return true;
  if (CONFIRM_WORDS.has(w[0]!)) return true;
  return w.length <= 5 && w.some((x) => COMMITTING_VERBS.has(x));
}

/** The part of `text` that warns of deleting, sending or paying, shortened. */
export function warningIn(text: string): string | null {
  const lowered = text.toLowerCase();
  const hit = WARNING_PHRASES.find((p) => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lowered));
  if (!hit) return null;
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 60 ? `${clean.slice(0, 59)}…` : clean;
}

const hasLayer = (treeText: string) => /^\t*\d+ (sheet|dialog|alert)\b/m.test(treeText);

/**
 * The warning a click on `e` would accept, or null.
 *
 * A dialog's own text is judged when the tree shows a layer: any button that
 * accepts it asks ("Yes, delete it" under "Delete 3 items?" asks; OK in
 * "Software Update is available" does not). Without a layer only a generic
 * confirm button asks, and only when some visible text warns.
 */
export function confirmsWarning(e: RiskElement, treeText: string): string | null {
  if (!COMMITTING_ROLES.has(e.role) || !e.enabled || isTextInput(e)) return null;
  if (!hasLayer(treeText)) return null;
  const w = words(e.label);
  const generic = CONFIRM_LABELS.has(w.join(" ")) || CONFIRM_WORDS.has(w[0]!) || (w.length <= 5 && w.some((x) => COMMITTING_VERBS.has(x)));
  if (!generic) return null;
  // The element's own line is not a warning about itself.
  const others = parseElements(treeText).filter((x) => x.index !== e.index).map((x) => x.label);
  const title = /^Window: "(.*)"$/m.exec(treeText)?.[1] ?? "";
  for (const text of [...others, title]) {
    const warning = warningIn(text);
    if (warning) return warning;
  }
  return null;
}

// ── typed text ────────────────────────────────────────────────────────────

const EXTRA_DANGER: { re: RegExp; what: string }[] = [
  { re: /(^|[\s;&|(])sudo\s/, what: "run a command as administrator" },
  { re: /(curl|wget)[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, what: "run a downloaded script" },
  { re: /chmod\s+-R\s|chown\s+-R\s/, what: "change permissions for a whole tree" },
  { re: /:\(\)\s*\{/, what: "fork-bomb the machine" },
];

/** What typed text could do that cannot be taken back, or null. */
export function dangerousTypedText(text: string): string | null {
  const line = String(text ?? "");
  const known = irreversibleShell(line);
  if (known) return known;
  for (const { re, what } of EXTRA_DANGER) if (re.test(line)) return `${what} by typing: ${line.trim().slice(0, 100)}`;
  return null;
}

// ── apps (Return sends) ───────────────────────────────────────────────────

const MESSAGING_BUNDLES = new Set([
  "com.apple.MobileSMS", "com.apple.iChat", "com.tinyspeck.slackmacgap", "com.hnc.Discord",
  "net.whatsapp.WhatsApp", "desktop.WhatsApp", "ru.keepcoder.Telegram", "org.telegram.desktop",
  "com.microsoft.teams", "com.microsoft.teams2", "org.whispersystems.signal-desktop",
  "com.facebook.archon.developerID", "jp.naver.line.mac", "com.tencent.xinWeChat", "com.skype.skype",
]);
const MESSAGING_NAMES = new Set([
  "messages", "slack", "discord", "whatsapp", "telegram", "microsoft teams", "teams", "signal",
  "messenger", "line", "wechat", "skype",
]);

export function isMessagingApp(screen: RiskScreen | null): boolean {
  if (!screen) return false;
  if (screen.bundleId && MESSAGING_BUNDLES.has(screen.bundleId)) return true;
  const name = (screen.appName ?? "").trim().toLowerCase().replace(/\.app$/, "");
  return MESSAGING_NAMES.has(name);
}

// ── keys ──────────────────────────────────────────────────────────────────

const MODIFIERS: Record<string, string> = {
  cmd: "cmd", command: "cmd", meta: "cmd", super: "cmd", cmdorctrl: "cmd",
  ctrl: "ctrl", control: "ctrl", shift: "shift", alt: "alt", option: "alt", opt: "alt",
};
const RETURN_KEYS = new Set(["return", "enter", "keypadenter", "\n", "\r"]);

/** The keys of one press, split and normalized: modifiers first, the key last. */
export function parseKeys(keys: unknown): { mods: Set<string>; key: string } {
  const raw = (Array.isArray(keys) ? keys : [keys]).flatMap((k) => String(k ?? "").toLowerCase().split("+")).map((k) => k.trim()).filter(Boolean);
  const mods = new Set<string>();
  let key = "";
  for (const k of raw) {
    if (MODIFIERS[k]) mods.add(MODIFIERS[k]!);
    else key = k;
  }
  return { mods, key };
}

// ── the question ─────────────────────────────────────────────────────────

export interface RiskCall { tool: string; args: Record<string, unknown> }

const elementOf = (a: Record<string, unknown>) => (a.element !== undefined ? Number(a.element) : undefined);

/**
 * What cannot be taken back about this call, or null. The caller turns it into
 * "Before I do that: …". Pure and cheap: it reads the screen the model acted on
 * and nothing else, so it never adds a round trip or a wait.
 */
export function riskQuestion(call: RiskCall, screen: RiskScreen | null): string | null {
  const app = screen?.appName || "the app";
  const a = call.args ?? {};
  switch (call.tool) {
    case "click":
    case "mouse_down":
    case "perform_action": {
      const e = elementAt(screen, elementOf(a));
      if (!e) return null;
      const risky = riskyLabel(e);
      if (risky) return `click “${risky}” in ${app}`;
      const warning = screen?.treeText ? confirmsWarning(e, screen.treeText) : null;
      return warning ? `click “${e.label.slice(0, 40)}” in ${app}, where the dialog says “${warning}”` : null;
    }
    case "drag": {
      const e = elementAt(screen, a.to_element !== undefined ? Number(a.to_element) : undefined);
      if (!e) return null;
      const w = words(e.label);
      return w.some((x) => x === "trash" || x === "bin") ? `drag to “${e.label.slice(0, 40)}” in ${app}, which deletes what it drops` : null;
    }
    case "set_value": {
      const danger = dangerousTypedText(String(a.value ?? ""));
      return danger ? `type into ${app}: ${danger}` : null;
    }
    case "type": {
      const text = String(a.text ?? "");
      const danger = dangerousTypedText(text);
      if (danger) return `type in ${app}: ${danger}`;
      if (/[\r\n]/.test(text) && isMessagingApp(screen)) return `type “${text.replace(/\s+/g, " ").trim().slice(0, 60)}” in ${app}; Return sends the message`;
      return null;
    }
    case "keypress": {
      const { mods, key } = parseKeys(a.keys);
      if (!RETURN_KEYS.has(key)) return null;
      if (mods.has("cmd") || mods.has("ctrl")) return `press ${mods.has("cmd") ? "⌘" : "Ctrl+"}Return in ${app}; it usually sends or submits`;
      const focused = focusedElement(screen);
      const risky = focused && riskyLabel(focused);
      if (risky) return `press “${risky}” in ${app}, the focused button`;
      if (!mods.has("shift") && !mods.has("alt") && isMessagingApp(screen)) return `press Return in ${app}; it sends the message`;
      return null;
    }
    default:
      return null;
  }
}
