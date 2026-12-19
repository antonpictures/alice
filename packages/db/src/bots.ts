// Bots, their triggers and their runs, in SQLite beside the conversations
// they start. The web app writes from a person's actions; the agent service
// reads due triggers and updates runs as they execute. Both share this file.
import { randomUUID } from "node:crypto";
import type {
  BotApproval, BotPatch, BotPendingAsk, BotRunSource, BotRunStatus, BotRunWire, BotSchedule,
  BotSkill, BotTriggerKind, BotTriggerWire, BotWire,
} from "@companion/shared";
import { getDb, withBusyRetry } from "./sqlite";
import { LOCAL_OWNER } from "./queries";

interface BotRow {
  id: string; owner: string; name: string; purpose: string; template_id: string | null;
  character_id: string | null; agent_id: string | null; provider_id: string | null;
  model: string | null; effort: string | null; folder: string; approval: string;
  skills: string; memory: string; avatar: string | null; enabled: number;
  created_at: string; updated_at: string | null;
}
interface TriggerRow {
  id: string; bot_id: string; kind: string; enabled: number; schedule: string | null;
  prompt: string | null; token: string | null; next_run_at: string | null;
  last_run_at: string | null; created_at: string;
}
interface RunRow {
  id: string; bot_id: string; chat_id: string; trigger_id: string | null; source: string;
  prompt: string; status: string; approved: number; pending_ask: string | null; result: string | null;
  error: string | null; worktree: string | null; branch: string | null;
  created_at: string; started_at: string | null; ended_at: string | null;
}

const nowIso = () => new Date().toISOString();
const json = <T>(s: string | null, fallback: T): T => {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};
function toBot(r: BotRow): BotWire {
  return {
    id: r.id, name: r.name, purpose: r.purpose, templateId: r.template_id ?? undefined,
    characterId: r.character_id ?? undefined, agentId: r.agent_id ?? undefined,
    providerId: r.provider_id ?? undefined, model: r.model ?? undefined, effort: r.effort ?? undefined,
    folder: r.folder, approval: (r.approval === "ask" ? "ask" : "auto") as BotApproval,
    skills: json<BotSkill[]>(r.skills, []), memory: r.memory, avatar: r.avatar ?? undefined,
    enabled: !!r.enabled, createdAt: r.created_at, updatedAt: r.updated_at ?? undefined,
  };
}
function toTrigger(r: TriggerRow): BotTriggerWire {
  return {
    id: r.id, botId: r.bot_id, kind: r.kind as BotTriggerKind, enabled: !!r.enabled,
    schedule: json<BotSchedule | undefined>(r.schedule, undefined), prompt: r.prompt ?? undefined,
    token: r.token ?? undefined, nextRunAt: r.next_run_at, lastRunAt: r.last_run_at,
    createdAt: r.created_at,
  };
}
function toRun(r: RunRow): BotRunWire {
  return {
    id: r.id, botId: r.bot_id, chatId: r.chat_id, triggerId: r.trigger_id ?? undefined,
    source: r.source as BotRunSource, prompt: r.prompt, status: r.status as BotRunStatus,
    pendingAsk: json<BotPendingAsk | undefined>(r.pending_ask, undefined),
    result: r.result ?? undefined, error: r.error ?? undefined,
    worktree: r.worktree ?? undefined, branch: r.branch ?? undefined,
    createdAt: r.created_at, startedAt: r.started_at ?? undefined, endedAt: r.ended_at ?? undefined,
  };
}

// ─── Bots ──────────────────────────────────────────────────────────────────
export interface NewBot {
  name: string; purpose?: string; templateId?: string; characterId?: string;
  agentId?: string | null; providerId?: string | null; model?: string | null; effort?: string | null;
  folder?: string; approval?: BotApproval; skills?: BotSkill[]; avatar?: string;
}
export type { BotPatch };

export async function createBot(b: NewBot, owner = LOCAL_OWNER): Promise<BotWire> {
  const id = randomUUID();
  const created = nowIso();
  withBusyRetry(() => getDb().prepare(
    `INSERT INTO bots (id, owner, name, purpose, template_id, character_id, agent_id, provider_id, model, effort, folder, approval, skills, memory, avatar, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, 1, ?)`,
  ).run(
    id, owner, b.name.trim() || "New bot", b.purpose?.trim() ?? "", b.templateId ?? null,
    b.characterId ?? null, b.agentId ?? null, b.providerId ?? null, b.model ?? null, b.effort ?? null,
    b.folder?.trim() ?? "", b.approval === "ask" ? "ask" : "auto", JSON.stringify(b.skills ?? []),
    b.avatar ?? null, created,
  ));
  return toBot(getDb().prepare("SELECT * FROM bots WHERE id = ?").get(id) as unknown as BotRow);
}

export function getBot(id: string): BotWire | undefined {
  const r = getDb().prepare("SELECT * FROM bots WHERE id = ?").get(id) as unknown as BotRow | undefined;
  return r ? toBot(r) : undefined;
}

/** The bot, only if this owner may see it. Every web route goes through this. */
export function getOwnedBot(id: string, owner: string): BotWire | undefined {
  const r = getDb().prepare("SELECT * FROM bots WHERE id = ? AND owner = ?").get(id, owner) as unknown as BotRow | undefined;
  return r ? toBot(r) : undefined;
}

export function botOwner(id: string): string | null {
  const r = getDb().prepare("SELECT owner FROM bots WHERE id = ?").get(id) as { owner: string } | undefined;
  return r?.owner ?? null;
}

export function listBots(owner = LOCAL_OWNER): BotWire[] {
  return (getDb().prepare("SELECT * FROM bots WHERE owner = ? ORDER BY created_at DESC").all(owner) as unknown as BotRow[]).map(toBot);
}

export function enabledBots(): BotWire[] {
  return (getDb().prepare("SELECT * FROM bots WHERE enabled = 1").all() as unknown as BotRow[]).map(toBot);
}

/** Merge a patch over the stored row and write it back whole: a bot is small,
 *  and a field-by-field UPDATE for every combination is more places to drift. */
export function updateBot(id: string, patch: BotPatch, owner?: string): BotWire | undefined {
  const db = getDb();
  const row = (owner === undefined
    ? db.prepare("SELECT * FROM bots WHERE id = ?").get(id)
    : db.prepare("SELECT * FROM bots WHERE id = ? AND owner = ?").get(id, owner)) as unknown as BotRow | undefined;
  if (!row) return undefined;
  const cur = toBot(row);
  const next: BotWire = {
    ...cur,
    name: patch.name?.trim() || cur.name,
    purpose: patch.purpose ?? cur.purpose,
    characterId: patch.characterId === undefined ? cur.characterId : (patch.characterId || undefined),
    agentId: patch.agentId === undefined ? cur.agentId : (patch.agentId || undefined),
    providerId: patch.providerId === undefined ? cur.providerId : (patch.providerId || undefined),
    model: patch.model === undefined ? cur.model : (patch.model || undefined),
    effort: patch.effort === undefined ? cur.effort : (patch.effort || undefined),
    folder: patch.folder === undefined ? cur.folder : patch.folder.trim(),
    approval: patch.approval ?? cur.approval,
    skills: patch.skills ?? cur.skills,
    memory: patch.memory ?? cur.memory,
    avatar: patch.avatar === undefined ? cur.avatar : (patch.avatar || undefined),
    enabled: patch.enabled ?? cur.enabled,
    updatedAt: nowIso(),
  };
  withBusyRetry(() => db.prepare(
    `UPDATE bots SET name=?, purpose=?, character_id=?, agent_id=?, provider_id=?, model=?, effort=?, folder=?, approval=?, skills=?, memory=?, avatar=?, enabled=?, updated_at=? WHERE id=?`,
  ).run(
    next.name, next.purpose, next.characterId ?? null, next.agentId ?? null, next.providerId ?? null,
    next.model ?? null, next.effort ?? null, next.folder, next.approval, JSON.stringify(next.skills),
    next.memory, next.avatar ?? null, next.enabled ? 1 : 0, next.updatedAt!, id,
  ));
  return next;
}

export function deleteBot(id: string, owner?: string): boolean {
  const db = getDb();
  const res = owner === undefined
    ? db.prepare("DELETE FROM bots WHERE id = ?").run(id)
    : db.prepare("DELETE FROM bots WHERE id = ? AND owner = ?").run(id, owner);
  return Number(res.changes) > 0;
}

// ─── Triggers ─────────────────────────────────────────────────────────────
export interface NewTrigger {
  kind: BotTriggerKind; schedule?: BotSchedule; prompt?: string; token?: string;
  nextRunAt?: string | null;
}

export function createTrigger(botId: string, t: NewTrigger): BotTriggerWire {
  const id = randomUUID();
  withBusyRetry(() => getDb().prepare(
    `INSERT INTO bot_triggers (id, bot_id, kind, enabled, schedule, prompt, token, next_run_at, created_at)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`,
  ).run(id, botId, t.kind, t.schedule ? JSON.stringify(t.schedule) : null, t.prompt ?? null,
    t.token ?? null, t.nextRunAt ?? null, nowIso()));
  return toTrigger(getDb().prepare("SELECT * FROM bot_triggers WHERE id = ?").get(id) as unknown as TriggerRow);
}

export function listTriggers(botId: string): BotTriggerWire[] {
  return (getDb().prepare("SELECT * FROM bot_triggers WHERE bot_id = ? ORDER BY created_at").all(botId) as unknown as TriggerRow[]).map(toTrigger);
}

export function getTrigger(id: string): BotTriggerWire | undefined {
  const r = getDb().prepare("SELECT * FROM bot_triggers WHERE id = ?").get(id) as unknown as TriggerRow | undefined;
  return r ? toTrigger(r) : undefined;
}

export function triggerByToken(token: string): BotTriggerWire | undefined {
  if (!token) return undefined;
  const r = getDb().prepare("SELECT * FROM bot_triggers WHERE token = ? AND enabled = 1").get(token) as unknown as TriggerRow | undefined;
  return r ? toTrigger(r) : undefined;
}

export function updateTrigger(id: string, patch: { enabled?: boolean; schedule?: BotSchedule | null; prompt?: string | null; nextRunAt?: string | null }): BotTriggerWire | undefined {
  const db = getDb();
  const row = db.prepare("SELECT * FROM bot_triggers WHERE id = ?").get(id) as unknown as TriggerRow | undefined;
  if (!row) return undefined;
  const cur = toTrigger(row);
  const schedule = patch.schedule === undefined ? cur.schedule : (patch.schedule ?? undefined);
  withBusyRetry(() => db.prepare(
    "UPDATE bot_triggers SET enabled=?, schedule=?, prompt=?, next_run_at=? WHERE id=?",
  ).run(
    (patch.enabled ?? cur.enabled) ? 1 : 0,
    schedule ? JSON.stringify(schedule) : null,
    patch.prompt === undefined ? (cur.prompt ?? null) : patch.prompt,
    patch.nextRunAt === undefined ? (cur.nextRunAt ?? null) : patch.nextRunAt,
    id,
  ));
  return getTrigger(id);
}

/** A webhook call was accepted: the row can say when it was last reached. */
export function touchTrigger(id: string): void {
  withBusyRetry(() => getDb().prepare("UPDATE bot_triggers SET last_run_at = ? WHERE id = ?").run(nowIso(), id));
}

export function deleteTrigger(id: string): boolean {
  return Number(getDb().prepare("DELETE FROM bot_triggers WHERE id = ?").run(id).changes) > 0;
}

/** Schedule triggers that are due, with their bot, newest due first. Disabled
 *  triggers and triggers of a disabled bot never fire. */
export function dueTriggers(now: string = nowIso(), limit = 20): (BotTriggerWire & { bot: BotWire })[] {
  const rows = getDb().prepare(
    `SELECT t.* FROM bot_triggers t JOIN bots b ON b.id = t.bot_id
     WHERE t.enabled = 1 AND b.enabled = 1 AND t.kind = 'schedule' AND t.next_run_at IS NOT NULL AND t.next_run_at <= ?
     ORDER BY t.next_run_at LIMIT ?`,
  ).all(now, limit) as unknown as TriggerRow[];
  return rows.map((r) => ({ ...toTrigger(r), bot: toBot(getDb().prepare("SELECT * FROM bots WHERE id = ?").get(r.bot_id) as unknown as BotRow) }));
}

/** Move a schedule trigger on: record this firing and the next time, or turn
 *  it off when a one-off has no next time. */
export function markTriggerFired(id: string, nextRunAt: string | null): void {
  withBusyRetry(() => getDb().prepare(
    "UPDATE bot_triggers SET last_run_at = ?, next_run_at = ?, enabled = CASE WHEN ? IS NULL THEN 0 ELSE enabled END WHERE id = ?",
  ).run(nowIso(), nextRunAt, nextRunAt, id));
}

// ─── Runs ────────────────────────────────────────────────────────────────
export interface NewRun {
  botId: string; chatId: string; triggerId?: string; source: BotRunSource; prompt: string;
  status?: BotRunStatus; pendingAsk?: BotPendingAsk;
}

export function createRun(r: NewRun): BotRunWire {
  const id = randomUUID();
  withBusyRetry(() => getDb().prepare(
    `INSERT INTO bot_runs (id, bot_id, chat_id, trigger_id, source, prompt, status, pending_ask, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, r.botId, r.chatId, r.triggerId ?? null, r.source, r.prompt,
    r.status ?? "queued", r.pendingAsk ? JSON.stringify(r.pendingAsk) : null, nowIso()));
  return getRun(id)!;
}

export function getRun(id: string): BotRunWire | undefined {
  const r = getDb().prepare("SELECT * FROM bot_runs WHERE id = ?").get(id) as unknown as RunRow | undefined;
  return r ? toRun(r) : undefined;
}

export function listRuns(botId: string, limit = 50): BotRunWire[] {
  return (getDb().prepare("SELECT * FROM bot_runs WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?").all(botId, limit) as unknown as RunRow[]).map(toRun);
}

/** Runs across every bot this owner has, newest first, for the home panel. */
export function listRunsForOwner(owner: string, limit = 50): BotRunWire[] {
  return (getDb().prepare(
    `SELECT r.* FROM bot_runs r JOIN bots b ON b.id = r.bot_id WHERE b.owner = ? ORDER BY r.created_at DESC LIMIT ?`,
  ).all(owner, limit) as unknown as RunRow[]).map(toRun);
}

export function updateRun(id: string, patch: {
  status?: BotRunStatus; pendingAsk?: BotPendingAsk | null; result?: string | null; error?: string | null;
  worktree?: string | null; branch?: string | null; startedAt?: string | null; endedAt?: string | null;
}): BotRunWire | undefined {
  const db = getDb();
  const row = db.prepare("SELECT * FROM bot_runs WHERE id = ?").get(id) as unknown as RunRow | undefined;
  if (!row) return undefined;
  const cur = toRun(row);
  const next: BotRunWire = {
    ...cur,
    status: patch.status ?? cur.status,
    pendingAsk: patch.pendingAsk === undefined ? cur.pendingAsk : (patch.pendingAsk ?? undefined),
    result: patch.result === undefined ? cur.result : (patch.result ?? undefined),
    error: patch.error === undefined ? cur.error : (patch.error ?? undefined),
    worktree: patch.worktree === undefined ? cur.worktree : (patch.worktree ?? undefined),
    branch: patch.branch === undefined ? cur.branch : (patch.branch ?? undefined),
    startedAt: patch.startedAt === undefined ? cur.startedAt : (patch.startedAt ?? undefined),
    endedAt: patch.endedAt === undefined ? cur.endedAt : (patch.endedAt ?? undefined),
  };
  withBusyRetry(() => db.prepare(
    `UPDATE bot_runs SET status=?, pending_ask=?, result=?, error=?, worktree=?, branch=?, started_at=?, ended_at=? WHERE id=?`,
  ).run(
    next.status, next.pendingAsk ? JSON.stringify(next.pendingAsk) : null, next.result ?? null,
    next.error ?? null, next.worktree ?? null, next.branch ?? null, next.startedAt ?? null,
    next.endedAt ?? null, id,
  ));
  return getRun(id);
}

/** Take a queued run for execution. One UPDATE decides it, so two processes
 *  (or a restart racing the scheduler) can never both start the same run. */
export function claimRun(id: string): BotRunWire | undefined {
  const res = getDb().prepare(
    "UPDATE bot_runs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'",
  ).run(nowIso(), id);
  return Number(res.changes) ? getRun(id) : undefined;
}

/** A person said yes to a run that was waiting for them: it may start. */
export function approveRun(id: string): BotRunWire | undefined {
  getDb().prepare("UPDATE bot_runs SET approved = 1, status = 'queued', pending_ask = NULL WHERE id = ? AND status = 'waiting_approval'").run(id);
  return getRun(id);
}

/** Whether this run's bot asks before starting. */
export function runApproved(id: string): boolean {
  const r = getDb().prepare("SELECT approved FROM bot_runs WHERE id = ?").get(id) as { approved: number } | undefined;
  return !!r?.approved;
}

export function queuedRuns(limit = 10): BotRunWire[] {
  return (getDb().prepare(
    "SELECT * FROM bot_runs WHERE status = 'queued' ORDER BY created_at LIMIT ?",
  ).all(limit) as unknown as RunRow[]).map(toRun);
}

/** On boot: a run whose process is gone can never resume (its pending ask lived
 *  in memory), so say that plainly instead of leaving it "running" forever. */
export function interruptStaleRuns(): number {
  const res = getDb().prepare(
    "UPDATE bot_runs SET status = 'failed', error = 'Imperial Daily restarted during this run.', ended_at = ? WHERE status IN ('running','needs_you')",
  ).run(nowIso());
  return Number(res.changes);
}
