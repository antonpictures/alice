// Runs one bot job by speaking the SAME /live protocol the app speaks: open a
// session for the run's chat, bind it to the bot's agent + folder, send the job
// as a turn, and relay any permission ask. That way a bot reuses every tool,
// prompt and persistence path a person's call already has, and there is no
// second agent runtime to keep in sync.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import WebSocket from "ws";
import {
  approveRun, botOwner, claimRun, createChat, getBot, getRun, listMessages, PATHS, runApproved,
  updateBot, updateRun,
} from "@companion/db";
import type { BotPendingAsk, BotRunWire, BotWire } from "@companion/shared";
import { log } from "../log.js";
import { resolveWorkspaceRoot } from "../live/workspace.js";
import { characterById } from "../characters/catalog.js";
import { botChatTitle, buildBotPrompt, memoryAfterRun } from "./prompt.js";

/** Hard stop for one run: an agent that never settles must not hold a slot. */
const RUN_TIMEOUT_MS = Number(process.env.BOT_RUN_TIMEOUT_MS ?? 30 * 60_000);
const RESULT_MAX = 2000;

interface Active {
  ws: WebSocket;
  runId: string;
  stopped: boolean;
  finished: boolean;
  timer: ReturnType<typeof setTimeout>;
  notes: string[];
}

const active = new Map<string, Active>();
export const activeRunIds = (): string[] => [...active.keys()];

const agentPort = (): number => Number(process.env.AGENT_PORT ?? 8787);
const agentSecret = (): string => process.env.OPENLIVE_AGENT_SECRET?.trim() ?? "";

/** The last thing the bot said, from the persisted transcript (not from the
 *  stream: the DB is what History will show, so it is what the row reports). */
function finalText(chatId: string): string {
  const msgs = listMessages(chatId);
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]!;
    if (m.role !== "assistant") continue;
    const text = m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n").trim();
    if (text) return text;
  }
  return "";
}

/** An isolated checkout for a coding bot, so its changes stay out of the
 *  person's working folder. Best effort: anything unexpected (not a repo, no
 *  git, a locked worktree) falls back to the folder itself rather than
 *  failing the run. */
function prepareFolder(bot: BotWire, runId: string): { cwd: string; worktree?: string; branch?: string } {
  const folder = bot.folder.trim() || resolveWorkspaceRoot();
  if (!bot.agentId) return { cwd: folder };
  try {
    const root = execFileSync("git", ["-C", folder, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    if (!root) return { cwd: folder };
    const slug = bot.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "bot";
    const branch = `bot/${slug}-${runId.slice(0, 8)}`;
    const dir = path.join(PATHS.data, "worktrees", runId.slice(0, 8));
    mkdirSync(path.dirname(dir), { recursive: true });
    execFileSync("git", ["-C", root, "worktree", "add", "-b", branch, dir, "HEAD"], { stdio: "pipe" });
    return { cwd: dir, worktree: dir, branch };
  } catch (e) {
    log.warn("bots", "no worktree, using the folder itself:", e instanceof Error ? e.message : e);
    return { cwd: folder };
  }
}

function finish(runId: string, status: "done" | "failed" | "stopped", patch: { result?: string; error?: string } = {}): void {
  const a = active.get(runId);
  if (a) { a.finished = true; clearTimeout(a.timer); try { a.ws.close(); } catch { /* already closed */ } active.delete(runId); }
  const run = getRun(runId);
  if (!run || ["done", "failed", "stopped"].includes(run.status)) return;
  const notes = a?.notes.length ? `\n\n[needs a person: ${a.notes.join(" · ")}]` : "";
  const result = patch.result ? `${patch.result}${notes}` : undefined;
  updateRun(runId, { status, result: result?.slice(0, RESULT_MAX), error: patch.error, pendingAsk: null, endedAt: new Date().toISOString() });
  const bot = getBot(run.botId);
  if (bot && status === "done" && result) updateBot(bot.id, { memory: memoryAfterRun(bot.memory, runId, result) });
  log.debug("bots", `${runId.slice(0, 8)} ${status}${patch.error ? `: ${patch.error}` : ""}`);
}

/** The option that lets the bot keep working: once before always (a bot must
 *  not write a permanent allow into the person's settings), reject last. */
function allowOption(options: { id: string; kind?: string }[]): string {
  return options.find((o) => o.kind === "allow_once")?.id
    ?? options.find((o) => o.kind === "allow_always")?.id
    ?? options.find((o) => /allow|approve|accept/i.test(o.id))?.id
    ?? options.find((o) => o.kind === "reject_once")?.id
    ?? options[0]?.id ?? "deny";
}

/** Start a queued run, or stop early when its bot asks before running. Never
 *  throws: the scheduler calls this fire-and-forget. */
export async function startRun(runId: string): Promise<void> {
  if (active.has(runId)) return;
  const run = getRun(runId);
  if (!run || run.status !== "queued") return;
  const bot = getBot(run.botId);
  if (!bot) { finishWithoutSession(runId, "failed", "This bot was deleted."); return; }
  if (!bot.enabled) { finishWithoutSession(runId, "stopped", "This bot is turned off."); return; }
  // Asking first: a run waits for the person instead of starting. The answer
  // route flips it back to queued with approved = 1.
  if (bot.approval === "ask" && !runApproved(runId)) {
    const ask: BotPendingAsk = { kind: "approval", question: `Let ${bot.name} run this job?`, prompt: run.prompt };
    updateRun(runId, { status: "waiting_approval", pendingAsk: ask });
    return;
  }
  const claimed = claimRun(runId);
  if (!claimed) return;

  const owner = botOwner(bot.id) ?? "local";
  const { cwd, worktree, branch } = prepareFolder(bot, runId);
  updateRun(runId, { worktree: worktree ?? null, branch: branch ?? null });
  // The chat exists before the session can persist a word into it.
  try { await createChat(run.chatId, botChatTitle(bot, run.prompt), owner, cwd); }
  catch (e) { finishWithoutSession(runId, "failed", e instanceof Error ? e.message : String(e)); return; }

  const card = bot.characterId ? characterById(bot.characterId) : undefined;
  const prompt = buildBotPrompt({
    bot, run, folder: cwd,
    ...(card && { character: { name: card.name, description: card.description, desk: card.desk } }),
  });

  const params = new URLSearchParams({ chat: run.chatId, bot: "1" });
  if (agentSecret()) params.set("token", agentSecret());
  if (bot.providerId) params.set("provider", bot.providerId);
  if (bot.model) params.set("model", bot.model);
  if (bot.effort) params.set("effort", bot.effort);
  const url = `ws://127.0.0.1:${agentPort()}/live?${params}`;

  const ws = new WebSocket(url, { headers: { "x-openlive-owner": owner } });
  const entry: Active = { ws, runId, stopped: false, finished: false, notes: [], timer: setTimeout(() => finish(runId, "failed", { error: "The run took too long and was stopped." }), RUN_TIMEOUT_MS) };
  entry.timer.unref?.();
  active.set(runId, entry);
  let turn = 0;

  ws.on("open", () => {
    ws.send(JSON.stringify({ t: "bind", agentId: bot.agentId ?? null, cwd }));
    turn = 1;
    ws.send(JSON.stringify({ t: "user_text", text: prompt, turn, typed: true }));
  });
  ws.on("message", (data: Buffer) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (msg.t === "permission") {
      const options = (msg.options as { id: string; kind?: string }[] | undefined) ?? [];
      ws.send(JSON.stringify({ t: "permission_response", reqId: msg.reqId, optionId: allowOption(options) }));
      return;
    }
    if (msg.t === "elicitation") {
      // A login or a form cannot be filled by nobody. Decline it, remember why,
      // and let the turn end with a report that names what is needed.
      entry.notes.push(String(msg.message ?? "a sign-in or answer is needed"));
      ws.send(JSON.stringify({ t: "elicitation_response", reqId: msg.reqId, action: "decline" }));
      return;
    }
    if (msg.t === "error") { finish(runId, "failed", { error: String(msg.message ?? "the bot run failed") }); return; }
    if (msg.t !== "sse") return;
    const ev = msg.event as { type?: string; message?: string } | undefined;
    if ((msg.turn !== undefined && msg.turn !== turn)) return;
    if (ev?.type === "error") { finish(runId, "failed", { error: String(ev.message ?? "the bot run failed") }); return; }
    if (ev?.type === "done") {
      const text = finalText(run.chatId);
      finish(runId, "done", { result: text || "(the bot finished with no reply)" });
    }
  });
  ws.on("error", (e) => finish(runId, "failed", { error: e instanceof Error ? e.message : String(e) }));
  ws.on("close", () => {
    if (entry.finished) return;
    // The session went away mid-turn (a restart, a crash): say so, don't hang.
    finish(runId, entry.stopped ? "stopped" : "failed", entry.stopped ? {} : { error: "The connection to the bot's session closed before it finished." });
  });
}

function finishWithoutSession(runId: string, status: "failed" | "stopped", error: string): void {
  updateRun(runId, { status, error, pendingAsk: null, endedAt: new Date().toISOString() });
}

/** A person answered a waiting run. Approval starts it; a refusal stops it. */
export function answerRun(runId: string, optionId: string): BotRunWire | undefined {
  const run = getRun(runId);
  if (!run) return undefined;
  if (run.status === "waiting_approval") {
    if (optionId === "deny" || optionId === "reject") {
      updateRun(runId, { status: "stopped", pendingAsk: null, endedAt: new Date().toISOString() });
    } else {
      approveRun(runId);
    }
    return getRun(runId);
  }
  // A mid-run ask (a permission held open) would be answered on the live socket;
  // v1 runs auto-answer those, so nothing else can be waiting here.
  return run;
}

/** Stop a run: waiting ones settle at once, running ones get a cancel and a
 *  hard close, so the slot frees even if the agent ignores the cancel. */
export function stopRun(runId: string): BotRunWire | undefined {
  const run = getRun(runId);
  if (!run) return undefined;
  if (["done", "failed", "stopped"].includes(run.status)) return run;
  const a = active.get(runId);
  if (a) {
    a.stopped = true;
    try { a.ws.send(JSON.stringify({ t: "cancel" })); } catch { /* already closing */ }
    setTimeout(() => finish(runId, "stopped"), 1500).unref?.();
  } else {
    finishWithoutSession(runId, "stopped", "Stopped.");
  }
  return getRun(runId);
}

/** A fresh id for a run's conversation, made where the run is made. */
export const newRunChatId = (): string => randomUUID();
