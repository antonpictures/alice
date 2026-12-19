import { randomUUID } from "node:crypto";
import { readdirSync, rmSync, statSync } from "node:fs";
import type {
  Provider, ChatSummary, ChatMessage,
  ProviderKind, MessageBlock, MessageRole,
} from "@companion/shared";
import { dirname, join, resolve } from "node:path";
import { SECRET_SETTINGS } from "@companion/shared/home";
import { readJson, updateJson } from "./store";
import { encryptSecret, decryptSecret } from "./crypto";
import { getDb, scrubDeleted, withBusyRetry } from "./sqlite";
import { indexMessage, purgeChatIndex } from "./search";
import { appendTranscript, purgeChatMemory } from "./memory-files";
import { PATHS } from "./paths";

// Stored shapes. Providers/settings/voice-profiles live in tiny JSON files;
// chats + messages live in SQLite (append-shaped, growing — see sqlite.ts).
interface ProviderRow { id: string; name: string; kind: string; apiKeyCiphertext: string | null; keyLast4: string | null; isDefault: boolean }
interface ChatDbRow { id: string; title: string; created_at: string; updated_at: string | null; agent_id: string | null; cwd: string | null; agent_session_id: string | null; owner: string | null; models: string | null }

/** The machine owner's namespace: pre-owner rows, desktop runs, scripts, and
 *  direct (secrethead-less dev) connections all live here. */
export const LOCAL_OWNER = "local";

const PROVIDERS = PATHS.providers;
const SETTINGS = PATHS.settings;

const readProviders = () => readJson<ProviderRow[]>(PROVIDERS, []);

// ─── Providers ─────────────────────────────────────────────────────────────
function toProvider(r: ProviderRow): Provider {
  return { id: r.id, name: r.name, kind: r.kind, keyLast4: r.keyLast4, hasKey: !!r.apiKeyCiphertext, isDefault: !!r.isDefault };
}

export function listProviders(): Provider[] {
  return readProviders()
    .map(toProvider)
    .sort((a, b) => (Number(b.isDefault) - Number(a.isDefault)) || a.name.localeCompare(b.name));
}

export async function createProvider(p: {
  name: string; kind: ProviderKind; apiKey?: string | null; isDefault?: boolean;
}): Promise<Provider> {
  const key = p.apiKey?.trim() || null; // trim: pasted keys often carry a stray space/newline → 401
  const row: ProviderRow = {
    id: randomUUID(), name: p.name, kind: p.kind,
    apiKeyCiphertext: key ? encryptSecret(key) : null, keyLast4: key ? key.slice(-4) : null,
    isDefault: !!p.isDefault,
  };
  await updateJson<ProviderRow[]>(PROVIDERS, [], (rows) => {
    if (p.isDefault) rows.forEach((r) => (r.isDefault = false));
    rows.push(row);
    return rows;
  });
  return toProvider(row);
}

/** Upsert a provider's key by registry kind, ATOMICALLY. The find-or-create runs
 *  inside the single write transaction, so two concurrent first-time POSTs for the
 *  same kind can't each create a row (the second sees the first's row). */
export async function upsertProviderByKind(kind: ProviderKind, name: string, apiKey?: string | null): Promise<Provider> {
  const key = apiKey?.trim() || null;
  let out!: Provider;
  await updateJson<ProviderRow[]>(PROVIDERS, [], (rows) => {
    let row = rows.find((r) => r.kind === kind);
    if (!row) {
      row = { id: randomUUID(), name, kind, apiKeyCiphertext: null, keyLast4: null, isDefault: rows.length === 0 };
      rows.push(row);
    }
    if (key) { row.apiKeyCiphertext = encryptSecret(key); row.keyLast4 = key.slice(-4); }
    out = toProvider(row);
    return rows;
  });
  return out;
}

export async function updateProvider(id: string, p: {
  name?: string; apiKey?: string | null; isDefault?: boolean;
}): Promise<Provider | undefined> {
  let out: Provider | undefined;
  await updateJson<ProviderRow[]>(PROVIDERS, [], (rows) => {
    const row = rows.find((r) => r.id === id);
    if (!row) return rows;
    if (p.name !== undefined) row.name = p.name;
    const key = p.apiKey?.trim();
    if (key) { row.apiKeyCiphertext = encryptSecret(key); row.keyLast4 = key.slice(-4); }
    if (p.isDefault) { rows.forEach((r) => (r.isDefault = false)); row.isDefault = true; }
    out = toProvider(row);
    return rows;
  });
  return out;
}

/** Remove a provider's stored key (so a wrong/stale one can be cleared). */
export async function clearProviderKey(id: string): Promise<Provider | undefined> {
  let out: Provider | undefined;
  await updateJson<ProviderRow[]>(PROVIDERS, [], (rows) => {
    const row = rows.find((r) => r.id === id);
    if (!row) return rows;
    row.apiKeyCiphertext = null; row.keyLast4 = null;
    out = toProvider(row);
    return rows;
  });
  return out;
}

/** Server-only: decrypt a provider's API key. Never exposed over HTTP. Tolerant
 *  of a decrypt failure (e.g. the enc-key changed) — returns null. */
export function getProviderApiKey(id: string): string | null {
  const row = readProviders().find((r) => r.id === id);
  if (!row?.apiKeyCiphertext) return null;
  try { return decryptSecret(row.apiKeyCiphertext); } catch { return null; }
}

// ─── Chats + messages (SQLite) ─────────────────────────────────────────────
const toSummary = (c: ChatDbRow): ChatSummary => ({
  id: c.id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at ?? c.created_at,
  agentId: c.agent_id ?? null, cwd: c.cwd ?? "", agentSessionId: c.agent_session_id ?? undefined,
  ...(c.models && { models: modelsOf(c.models) }),
});

/** The models column as a list; a broken value reads as none rather than failing History. */
function modelsOf(raw: string | null): string[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
}

export async function createChat(id?: string, title = "Live conversation", owner = LOCAL_OWNER, cwd?: string): Promise<ChatSummary> {
  const chatId = id ?? randomUUID();
  const db = getDb();
  withBusyRetry(() => db.prepare(
    "INSERT OR IGNORE INTO chats (id, title, created_at, owner, cwd) VALUES (?, ?, ?, ?, ?)"
  ).run(chatId, title, new Date().toISOString(), owner, cwd?.trim() ? cwd : null));
  const row = db.prepare("SELECT * FROM chats WHERE id = ?").get(chatId) as unknown as ChatDbRow;
  return toSummary(row);
}

/** Conversations one owner may see. No owner = every conversation (local and
 *  desktop runs, where the machine has a single user). The website always
 *  passes its session's owner. */
export function listChats(owner?: string): ChatSummary[] {
  const rows = (owner === undefined
    ? getDb().prepare("SELECT * FROM chats ORDER BY COALESCE(updated_at, created_at) DESC").all()
    : getDb().prepare("SELECT * FROM chats WHERE owner = ? ORDER BY COALESCE(updated_at, created_at) DESC").all(owner)
  ) as unknown as ChatDbRow[];
  return rows.map(toSummary);
}

/** Who owns a conversation, or null when it does not exist. */
export function chatOwner(id: string): string | null {
  const row = getDb().prepare("SELECT owner FROM chats WHERE id = ?").get(id) as unknown as { owner: string | null } | undefined;
  return row?.owner ?? null;
}

/** Refuse cross-owner access: a visitor's chat id is unguessable, but guessing
 *  must still fail closed. Throws when the chat is missing or owned by another. */
export function requireChatOwner(id: string, owner: string): void {
  if (chatOwner(id) !== owner) throw new Error("not found");
}

/** A published file: content the visitor may download. Tokens are unguessable;
 *  the download route re-checks the owner, so a token alone never opens
 *  another visitor's file (defense in depth with the unguessability). */
export interface PublishedFile { token: string; owner: string; path: string; name: string; mime: string; bytes: number; created_at: string }

export function registerFile(f: Omit<PublishedFile, "created_at">): void {
  withBusyRetry(() => getDb().prepare(
    "INSERT OR REPLACE INTO files (token, owner, path, name, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(f.token, f.owner, f.path, f.name, f.mime, f.bytes, new Date().toISOString()));
}

/** The file a download token names, or null. Ownership is checked by the caller. */
export function fileByToken(token: string): PublishedFile | null {
  const row = getDb().prepare("SELECT token, owner, path, name, mime, bytes, created_at FROM files WHERE token = ?").get(token) as unknown as PublishedFile | undefined;
  return row ?? null;
}

/** Drop one owner's published files (account for account deletion / retention). Returns paths to unlink. */
export function deleteOwnerFiles(owner: string): string[] {
  const rows = getDb().prepare("SELECT path FROM files WHERE owner = ?").all(owner) as unknown as { path: string }[];
  withBusyRetry(() => getDb().prepare("DELETE FROM files WHERE owner = ?").run(owner));
  return rows.map((r) => r.path);
}

/** One owner's files, newest first, metadata only: what their folder holds. */
export function listFilesForOwner(owner: string = LOCAL_OWNER, limit = 200): PublishedFile[] {
  return getDb().prepare(
    "SELECT token, owner, path, name, mime, bytes, created_at FROM files WHERE owner = ? ORDER BY created_at DESC LIMIT ?",
  ).all(owner, Math.max(1, Math.min(1_000, limit))) as unknown as PublishedFile[];
}

/** Drop one file of one owner by token. Returns its stored path, or null when
 *  the token is unknown or another owner's (which the caller must not reveal). */
export function deleteFileForOwner(owner: string, token: string): string | null {
  const row = getDb().prepare("SELECT path FROM files WHERE owner = ? AND token = ?").get(owner, token) as unknown as { path: string } | undefined;
  if (!row) return null;
  withBusyRetry(() => getDb().prepare("DELETE FROM files WHERE owner = ? AND token = ?").run(owner, token));
  return row.path;
}

// ─── File keys: reopening an anonymous folder from another browser ──────────
// A key is `<lookup>-<secret>`: the lookup is public and indexed, the secret is
// never stored, only its hash. One key per owner; saving a new one rotates it.

export interface FileKey { lookup: string; owner: string; keyHash: string; createdAt: string; lastUsedAt: string | null }

/** Save, or rotate, the one key an owner may have. */
export function saveFileKey(owner: string, lookup: string, keyHash: string): void {
  const db = getDb();
  withBusyRetry(() => {
    db.prepare("DELETE FROM file_keys WHERE owner = ?").run(owner);
    db.prepare("INSERT INTO file_keys (lookup, owner, key_hash, created_at) VALUES (?, ?, ?, ?)").run(lookup, owner, keyHash, new Date().toISOString());
  });
}

/** The row a key names, or null. The caller checks the secret against its hash. */
export function fileKeyByLookup(lookup: string): FileKey | null {
  const r = getDb().prepare("SELECT lookup, owner, key_hash AS keyHash, created_at AS createdAt, last_used_at AS lastUsedAt FROM file_keys WHERE lookup = ?").get(lookup) as unknown as FileKey | undefined;
  return r ?? null;
}

/** Whether this owner has a key, and when it was made. Never the key itself. */
export function fileKeyForOwner(owner: string): { createdAt: string; lastUsedAt: string | null } | null {
  const r = getDb().prepare("SELECT created_at AS createdAt, last_used_at AS lastUsedAt FROM file_keys WHERE owner = ?").get(owner) as unknown as { createdAt: string; lastUsedAt: string | null } | undefined;
  return r ?? null;
}

/** Record that a key opened something, so an unused one can be told apart. */
export function touchFileKey(lookup: string): void {
  withBusyRetry(() => getDb().prepare("UPDATE file_keys SET last_used_at = ? WHERE lookup = ?").run(new Date().toISOString(), lookup));
}

/** Forget an owner's key: it can no longer reopen the folder. Returns whether one went. */
export function deleteFileKeyForOwner(owner: string): boolean {
  const had = !!fileKeyForOwner(owner);
  withBusyRetry(() => getDb().prepare("DELETE FROM file_keys WHERE owner = ?").run(owner));
  return had;
}

/** Forget an anonymous visitor wholesale: chats (+their settings keys and
 *  search/transcript traces, via deleteChatsBefore), published files on disk,
 *  their memory file, and their quota counter. Google accounts and the machine
 *  owner are never touched by this. Returns what went away. */
export async function forgetVisitor(owner: string): Promise<{ chats: number; files: string[] }> {
  const paths = deleteOwnerFiles(owner);
  deleteFileKeyForOwner(owner);
  for (const f of paths) { try { rmSync(f, { force: true }); } catch { /* best effort */ } }
  try { rmSync(memoryPathFor(owner), { force: true }); } catch { /* best effort */ }
  const chats = await deleteChatsBefore(new Date(Date.now() + 1000).toISOString(), "", owner);
  await updateJson(SETTINGS, {}, (st) => Object.fromEntries(Object.entries(st).filter(([k]) => k !== `quota:${owner}`)));
  return { chats, files: paths };
}

const ownersDir = (): string => join(dirname(PATHS.memory), "owners");

/** Anonymous owners idle since `before` (ISO time): last chat activity, else
 *  last file publish, else their memory file's mtime. */
export function idleAnonOwners(before: string): string[] {
  const latest = new Map<string, string>();
  const rows = getDb().prepare("SELECT owner, MAX(COALESCE(updated_at, created_at)) AS at FROM chats WHERE owner LIKE 'anon-%' GROUP BY owner").all() as { owner: string; at: string }[];
  for (const r of rows) latest.set(r.owner, r.at);
  const frows = getDb().prepare("SELECT owner, MAX(created_at) AS at FROM files WHERE owner LIKE 'anon-%' GROUP BY owner").all() as { owner: string; at: string }[];
  for (const r of frows) if (!latest.has(r.owner) || r.at > latest.get(r.owner)!) latest.set(r.owner, r.at);
  let memOwners: string[] = [];
  try {
    const dir = ownersDir();
    // Filenames ARE owner ids (ownerSlug only strips path separators).
    memOwners = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  } catch { /* no owners dir yet */ }
  const out: string[] = [];
  const seen = new Set<string>();
  const consider = (owner: string, at: string | undefined) => {
    if (seen.has(owner)) return;
    seen.add(owner);
    if (!at || at < before) out.push(owner);
  };
  for (const [owner, at] of latest) if (owner.startsWith("anon-")) consider(owner, at);
  for (const owner of memOwners) {
    if (!owner.startsWith("anon-") || seen.has(owner)) continue;
    try {
      const st = statSync(join(ownersDir(), `${owner}.json`));
      consider(owner, new Date(st.mtimeMs).toISOString());
    } catch { consider(owner, undefined); }
  }
  return out;
}

/** Google sign-in links a visitor: their anonymous chats become the account's.
 *  Returns how many moved. Memory files merge separately (see linkOwnerMemory). */
/** Daily free turns per owner kind (website paper). Anonymous visitors get a
 *  taste; signed-in accounts get room; the machine owner is unbounded. */
export const FREE_TURNS_PER_DAY: Record<string, number> = { anon: 20, google: 200 };

/** Today's usage for an owner: {day, turns}. Day rolls over in local time. */
export function quotaFor(owner: string): { day: string; turns: number } {
  const day = new Date().toLocaleDateString("en-CA");
  try {
    const v = JSON.parse(getSetting(`quota:${owner}`) ?? "null") as { day?: unknown; turns?: unknown } | null;
    if (v && v.day === day && typeof v.turns === "number") return { day, turns: v.turns };
  } catch { /* corrupted entry resets below */ }
  return { day, turns: 0 };
}

/** Consume one turn. Returns the turns used including this one. Awaited by
 *  the caller so two quick turns cannot spend the same count twice. */
export async function spendTurn(owner: string): Promise<number> {
  const q = quotaFor(owner);
  const next = q.turns + 1;
  await setSetting(`quota:${owner}`, JSON.stringify({ day: q.day, turns: next }));
  return next;
}

/** Turns left today, or null when unbounded (the machine owner, or the
 *  launch-period `unlimitedTurns` setting: no visitor cap for anyone). */
export function turnsLeft(owner: string, kind: string): number | null {
  if (owner === LOCAL_OWNER || kind === "local" || getSetting("unlimitedTurns") === "1") return null;
  const cap = FREE_TURNS_PER_DAY[kind] ?? FREE_TURNS_PER_DAY.anon!;
  return Math.max(0, cap - quotaFor(owner).turns);
}

export function reownChats(fromOwner: string, toOwner: string): number {
  if (!fromOwner || fromOwner === toOwner) return 0;
  const r = withBusyRetry(() => getDb().prepare(
    "UPDATE chats SET owner = ? WHERE owner = ?"
  ).run(toOwner, fromOwner));
  return Number(r.changes ?? 0);
}

/** Whether a chat is saved. O(log chats): the id is the primary key. */
export function chatExists(id: string): boolean {
  return !!getDb().prepare("SELECT 1 FROM chats WHERE id = ?").get(id);
}

/** Stamp a session's agent + workspace so history groups it agent→workspace→session.
 *  Called when a conversation binds (built-in or a coding agent) in the lobby/call.
 *  `agentChanged` (the caller's decision) drops the old agent's session id: it means
 *  nothing to the new one, and History would hide that on-disk session behind this chat. */
export async function setChatContext(chatId: string, agentId: string | null, cwd: string, agentChanged: boolean): Promise<void> {
  withBusyRetry(() => getDb().prepare(
    "UPDATE chats SET agent_session_id = CASE WHEN ? THEN NULL ELSE agent_session_id END, agent_id = ?, cwd = ? WHERE id = ?",
  ).run(agentChanged ? 1 : 0, agentId, cwd, chatId));
}

/** Link this chat to the agent's OWN ACP session id (captured on connect). This is
 *  what makes the round-trip work: History dedups the Imperial Daily chat against the
 *  agent's on-disk session by this id, and it's the id `claude --resume` reopens. */
export async function setChatAgentSession(chatId: string, agentSessionId: string): Promise<void> {
  withBusyRetry(() => getDb().prepare(
    "UPDATE chats SET agent_session_id = ? WHERE id = ? AND (agent_session_id IS NOT ? )",
  ).run(agentSessionId, chatId, agentSessionId));
}

/** Per-chat message counts (for hiding empty sessions — e.g. a lobby connect the
 *  user never actually talked in). */
export function chatMessageCounts(): Record<string, number> {
  const rows = getDb().prepare(
    "SELECT chat_id, COUNT(*) AS n FROM messages GROUP BY chat_id",
  ).all() as unknown as { chat_id: string; n: number }[];
  const out: Record<string, number> = {};
  for (const r of rows) out[r.chat_id] = Number(r.n);
  return out;
}

export async function renameChat(id: string, title: string): Promise<void> {
  withBusyRetry(() => getDb().prepare("UPDATE chats SET title = ? WHERE id = ?").run(title, id));
}

export async function deleteChat(id: string): Promise<void> {
  withBusyRetry(() => getDb().prepare("DELETE FROM chats WHERE id = ?").run(id)); // messages cascade
  scrubDeleted();
  // Everything else the conversation contributed: search index, transcript,
  // facts, people/props lines, watermark. Deleted means gone, not hidden.
  purgeChatIndex(id);
  purgeChatMemory(id);
  // Its settings too (bind:, agentCwd:, agentCut:, acpSession:), each keyed `<name>:<chat id>`. O(settings).
  await updateJson<Record<string, string>>(SETTINGS, {}, (s) => Object.fromEntries(Object.entries(s).filter(([k]) => !k.endsWith(`:${id}`))));
}

/** Deletes Imperial Daily's own chats last active before `before` (an ISO time), all
 *  but `except` (the one open now), with their settings. Agents' own CLI
 *  sessions never live here, so they are never touched. Returns how many went.
 *  O(chats + settings): one delete, one settings pass with a set lookup per key. */
export async function deleteChatsBefore(before: string, except = "", owner?: string): Promise<number> {
  const rows = withBusyRetry(() => owner === undefined
    ? getDb().prepare(
      "DELETE FROM chats WHERE COALESCE(updated_at, created_at) < ? AND id != ? RETURNING id", // messages cascade
    ).all(before, except)
    : getDb().prepare(
      "DELETE FROM chats WHERE COALESCE(updated_at, created_at) < ? AND id != ? AND owner = ? RETURNING id",
    ).all(before, except, owner)) as unknown as { id: string }[];
  if (!rows.length) return 0;
  scrubDeleted();
  const gone = new Set(rows.map((r) => r.id));
  for (const id of gone) { purgeChatIndex(id); purgeChatMemory(id); }
  await updateJson<Record<string, string>>(SETTINGS, {}, (s) => Object.fromEntries(Object.entries(s).filter(([k]) => !gone.has(k.slice(k.indexOf(":") + 1)))));
  return rows.length;
}

// ─── Voice profiles (cloned-voice metadata; wavs live in DATA_DIR/voices) ───
export interface VoiceProfile { id: string; name: string; transcript: string; wavFile: string; createdAt: string; seconds?: number }
const VOICES = join(PATHS.data, "voice-profiles.json");

export function listVoiceProfiles(): VoiceProfile[] {
  return readJson<VoiceProfile[]>(VOICES, []);
}

export async function createVoiceProfile(p: { name: string; transcript: string; wavFile: string; seconds?: number }): Promise<VoiceProfile> {
  const row: VoiceProfile = { id: randomUUID(), createdAt: new Date().toISOString(), ...p };
  await updateJson<VoiceProfile[]>(VOICES, [], (rows) => { rows.push(row); return rows; });
  return row;
}

export async function renameVoiceProfile(id: string, name: string): Promise<VoiceProfile | undefined> {
  let out: VoiceProfile | undefined;
  await updateJson<VoiceProfile[]>(VOICES, [], (rows) => {
    const row = rows.find((r) => r.id === id);
    if (row) { row.name = name; out = row; }
    return rows;
  });
  return out;
}

export async function deleteVoiceProfile(id: string): Promise<VoiceProfile | undefined> {
  let removed: VoiceProfile | undefined;
  await updateJson<VoiceProfile[]>(VOICES, [], (rows) => {
    removed = rows.find((r) => r.id === id);
    return rows.filter((r) => r.id !== id);
  });
  return removed;
}

// ─── Settings (key/value) ──────────────────────────────────────────────────
// settings.json is plain and edited by hand, so a secret setting (SECRET_SETTINGS)
// is kept encrypted in secrets/settings.json instead, behind the same calls.
const secret = (key: string) => SECRET_SETTINGS.includes(key);

function open(sealed: string | undefined): string | undefined {
  if (sealed === undefined) return undefined;
  try { return decryptSecret(sealed); } catch { return undefined; } // the enc-key changed; it is set again
}

export function getSetting(key: string): string | undefined {
  if (secret(key)) return open(readJson<Record<string, string>>(PATHS.settingSecrets, {})[key]);
  return readJson<Record<string, string>>(SETTINGS, {})[key];
}

export const setSetting = (key: string, value: string): Promise<void> => updateSetting(key, () => value);

/** One setting's read-modify-write, under the store's lock, so two processes changing it never lose each other's write. */
export async function updateSetting(key: string, fn: (cur: string | undefined) => string): Promise<void> {
  if (secret(key)) {
    await updateJson<Record<string, string>>(PATHS.settingSecrets, {}, (s) => {
      const next = fn(open(s[key]));
      if (next) s[key] = encryptSecret(next); else delete s[key];
      return s;
    });
    return;
  }
  await updateJson<Record<string, string>>(SETTINGS, {}, (s) => {
    s[key] = fn(s[key]);
    return s;
  });
}

/** The plain settings. Secret ones are only ever read by name. */
export function getAllSettings(): Record<string, string> {
  return readJson<Record<string, string>>(SETTINGS, {});
}

// ─── Memory (memory.json: the notes `remember` keeps, oldest first) ───────────
// Per owner: the machine owner's notes stay in memory.json; every other owner
// (an anonymous visitor, a linked Google account) gets owners/<id>.json next
// to it.
// A visitor's notes never enter another visitor's prompt, and legacy notes
// (written before owners existed) belong to LOCAL_OWNER.
// File-safe owner key. Deliberately reversible (only path separators and NUL
// are stripped): retention maps a memory file or folder straight back to the
// exact owner id, so memory-only visitors are forgettable too.
const ownerSlug = (owner: string): string => owner.replace(/[/\\\0]+/g, "-").slice(0, 120) || "owner";

export const memoryPathFor = (owner: string = LOCAL_OWNER): string =>
  owner === LOCAL_OWNER ? PATHS.memory : resolve(dirname(PATHS.memory), "owners", `${ownerSlug(owner)}.json`);

/** Where an owner's published files live: one folder per owner, never shared. */
export const filesDirFor = (owner: string = LOCAL_OWNER): string =>
  owner === LOCAL_OWNER ? resolve(PATHS.data, "files") : resolve(PATHS.data, "files", ownerSlug(owner));

export const getMemory = (owner: string = LOCAL_OWNER): unknown => readJson<unknown>(memoryPathFor(owner), []);

/** Fold one owner's notes into another's (Google sign-in keeping an
 *  anonymous visitor's memory): text-deduped, target keeps its ids, source
 *  file removed. Returns how many notes the target gained. */
export async function linkOwnerMemory(fromOwner: string, toOwner: string): Promise<number> {
  if (!fromOwner || fromOwner === toOwner || fromOwner === LOCAL_OWNER) return 0;
  const norm = (t: unknown): string => typeof t === "string" ? t.trim().toLowerCase().replace(/\s+/g, " ") : "";
  const textOf = (n: unknown): string => typeof n === "string" ? n.trim() : (n as { text?: unknown })?.text && typeof (n as { text: unknown }).text === "string" ? ((n as { text: string }).text as string).trim() : "";
  const from = (Array.isArray(getMemory(fromOwner)) ? (getMemory(fromOwner) as unknown[]) : []).filter((n) => textOf(n));
  if (!from.length) return 0;
  const to = (Array.isArray(getMemory(toOwner)) ? (getMemory(toOwner) as unknown[]) : []).slice();
  const seen = new Set(to.map((n) => norm(textOf(n))));
  let gained = 0;
  for (const n of from) {
    if (seen.has(norm(textOf(n)))) continue;
    seen.add(norm(textOf(n)));
    to.push(n);
    gained++;
  }
  if (gained) await updateJson(memoryPathFor(toOwner), [], () => to);
  try {
    rmSync(memoryPathFor(fromOwner), { force: true });
  } catch { /* an orphaned anon file is pruned by retention; never fail sign-in */ }
  return gained;
}

/** Read, change and write the notes under the store's lock, as updateSetting does for a setting. */
export async function updateMemory(fn: (cur: unknown) => unknown, owner: string = LOCAL_OWNER): Promise<void> {
  await updateJson<unknown>(memoryPathFor(owner), [], fn);
}

// ─── Messages ────────────────────────────────────────────────────────────────
// AUTOINCREMENT seq == chronological order (append-only), so listMessages
// preserves user→assistant ordering without a separate tiebreaker.
export async function addMessage(chatId: string, role: MessageRole, content: MessageBlock[], live = false): Promise<ChatMessage> {
  const now = new Date().toISOString();
  const id = randomUUID();
  const db = getDb();
  let seq = 0;
  withBusyRetry(() => {
    const written = db.prepare(
      "INSERT INTO messages (id, chat_id, role, content, live, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(id, chatId, role, JSON.stringify(content), live ? 1 : 0, now);
    seq = Number(written.lastInsertRowid);
    db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?").run(now, chatId); // last-activity, for history ordering
  });
  indexMessage(seq, chatId, role, JSON.stringify(content), now);
  try {
    const said = content.filter((b) => b.type === "text").map((b) => String((b as { text?: string }).text ?? "")).join(" ");
    appendTranscript(chatId, seq, role, said, now);
  } catch { /* the readable copy is a view; never fail a message over it */ }
  return { id, chatId, role, content, live, createdAt: now };
}

/** Fill in a default folder for chats that never had one. Only touches empty
 *  folders (NULL or ""), never overwrites a folder someone picked, and never
 *  touches another owner's chats. Idempotent and safe to call on every read. */
export function backfillEmptyChatFolders(defaultFolder: string, owner?: string): number {
  const folder = defaultFolder.trim();
  if (!folder) return 0;
  const db = getDb();
  let changed = 0;
  withBusyRetry(() => {
    const stmt = owner === undefined
      ? db.prepare("UPDATE chats SET cwd = ? WHERE (cwd IS NULL OR trim(cwd) = '')")
      : db.prepare("UPDATE chats SET cwd = ? WHERE (cwd IS NULL OR trim(cwd) = '') AND owner = ?");
    const res = owner === undefined ? stmt.run(folder) : stmt.run(folder, owner);
    changed = Number(res.changes);
  });
  return changed;
}

/** Record one model that answered in this chat, once. A call can switch
 *  characters mid-talk, so the row keeps every distinct model in first-use
 *  order (capped: a row is a label, not a log). */
export function noteChatModel(chatId: string, model: string): void {
  const m = model.trim().slice(0, 80);
  if (!m) return;
  const db = getDb();
  withBusyRetry(() => {
    const row = db.prepare("SELECT models FROM chats WHERE id = ?").get(chatId) as { models: string | null } | undefined;
    if (!row) return;
    const list = modelsOf(row.models);
    if (list.includes(m) || list.length >= 8) return;
    db.prepare("UPDATE chats SET models = ? WHERE id = ?").run(JSON.stringify([...list, m]), chatId);
  });
}

/** Rewrites a saved message's blocks: a live reply cut back to what was voiced. */
export function updateMessageContent(id: string, content: MessageBlock[]): void {
  const db = getDb();
  withBusyRetry(() => { db.prepare("UPDATE messages SET content = ? WHERE id = ?").run(JSON.stringify(content), id); });
}

export function listMessages(chatId: string): ChatMessage[] {
  const rows = getDb().prepare(
    "SELECT id, chat_id, role, content, live, created_at FROM messages WHERE chat_id = ? ORDER BY seq",
  ).all(chatId) as unknown as { id: string; chat_id: string; role: MessageRole; content: string; live: number; created_at: string }[];
  return rows.map((m) => ({
    id: m.id, chatId: m.chat_id, role: m.role,
    content: JSON.parse(m.content) as MessageBlock[], live: !!m.live, createdAt: m.created_at,
  }));
}
