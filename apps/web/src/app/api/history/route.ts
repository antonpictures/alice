import { homedir } from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import { listChats, chatMessageCounts, deleteChatsBefore, getSetting, backfillEmptyChatFolders } from "@companion/db";
import { sessionOwner } from "@/lib/sessionOwner";
import { historyKeep, KEEP_MS } from "@companion/flow-store";
import { AGENT_LIST, type HistoryChat, type HistoryWorkspace } from "@companion/shared";
import { mergeListed, readExternalAgentSessions, readListedAgentSessions } from "./agentSessions";
import { historyHeaders } from "./conditional";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Agents toggled off in Settings disappear from History too (their sessions stay
// on disk / in the DB — un-hiding restores everything).
const isHidden = (id: string | null) => !!id && getSetting(`agentHidden:${id}`) === "1";

// History grouped workspace → chats: all agents' chats for the same project live
// together, newest first; each chat carries its agent for the row's brand mark.
// Merges Imperial Daily's own sessions (from our DB) with each coding agent's OWN
// external sessions read from disk (source:"external", resumable via ACP
// loadSession). Only truly empty chats (never spoken in) are hidden — folderless
// conversations show under a "No folder" workspace, always sorted last.
// Imperial Daily's own chats are pruned to what Settings > Chat keeps on every read,
// as Dictate's history is. `?open=` is the conversation on screen, never pruned.
const openOf = (req: Request) => new URL(req.url).searchParams.get("open") ?? "";

export async function GET(req: Request) {
  const { id: owner, kind } = sessionOwner(req);
  const keep = historyKeep(getSetting("chatHistory"));
  if (keep !== "forever") await deleteChatsBefore(new Date(Date.now() - KEEP_MS[keep]).toISOString(), openOf(req), owner);
  // Folderless conversations get the default working folder so History shows a
  // real folder (and the agent can start in it) instead of "No folder".
  const defaultFolder = (getSetting("workspaceRoot")?.trim() || path.join(homedir(), "Documents", "Alice"));
  backfillEmptyChatFolders(defaultFolder, owner);
  const byCwd = new Map<string, HistoryWorkspace>();
  const add = (cwd: string, c: HistoryChat) => {
    const ws = byCwd.get(cwd) ?? { cwd, chats: [] };
    ws.chats.push(c);
    byCwd.set(cwd, ws);
  };

  // Imperial Daily's own sessions (folderless ones grouped under "" → "No folder").
  // Anonymous visitors see only their own chats, never anyone's CLI sessions.
  const counts = chatMessageCounts();
  for (const c of listChats(owner)) {
    if ((counts[c.id] ?? 0) === 0) continue; // hide empty (a lobby connect never spoken in)
    if (isHidden(c.agentId ?? null)) continue;
    // Carry the agent's own session id so this Imperial Daily chat dedups against its
    // on-disk agent session (below) — and so the UI can "continue in the CLI".
    add(c.cwd || defaultFolder, { id: c.id, title: c.title || "Conversation", updatedAt: c.updatedAt ?? c.createdAt, createdAt: c.createdAt, agentId: c.agentId ?? null, source: "openlive", resumeSessionId: c.agentSessionId, ...(c.models?.length && { models: c.models }) });
  }

  // Each agent's own external sessions: from disk, overlaid with the agent's own
  // ACP session/list where it has one. Hidden agents are skipped entirely (no
  // discovery work either). Anonymous visitors never see the machine's CLI
  // sessions — nothing they could resume, and binding is refused anyway.
  if (kind !== "anon") {
  const seen = new Set([...byCwd.values()].flatMap((w) => w.chats.map((s) => s.resumeSessionId ?? s.id)));
  const shown = AGENT_LIST.filter((a) => !isHidden(a.id));
  const disk = new Map(readExternalAgentSessions().map((a) => [a.agentId, a.sessions]));
  const listed = new Map((await readListedAgentSessions(shown.map((a) => a.id))).map((a) => [a.agentId, a.sessions]));
  for (const a of shown) {
    const l = listed.get(a.id);
    const sessions = l ? mergeListed(disk.get(a.id) ?? [], l, `${a.label} session`) : disk.get(a.id) ?? [];
    for (const s of sessions) {
      if (seen.has(s.id)) continue; // already surfaced as an Imperial Daily resume of this session
      add(s.cwd, { id: s.id, title: s.title, updatedAt: s.updatedAt, agentId: a.id, source: "external", resumeSessionId: s.id });
    }
  }

  } // end non-anon external sessions

  const recent = (ws: HistoryWorkspace) => ws.chats.reduce((m, s) => (s.updatedAt > m ? s.updatedAt : m), "");
  const workspaces: HistoryWorkspace[] = [...byCwd.values()]
    .map((ws) => ({ ...ws, chats: ws.chats.sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : -1)) }))
    // Most-recent workspace first; the folderless bucket always last.
    .sort((x, y) => (x.cwd === "" ? 1 : y.cwd === "" ? -1 : recent(x) < recent(y) ? 1 : -1));

  // The 5s title poll re-reads the same list; a validator lets it pay for
  // headers only when nothing has changed. Pruning/discovery still run above.
  const { notModified, headers } = historyHeaders(workspaces, req.headers.get("if-none-match"));
  if (notModified) return new Response(null, { status: 304, headers });
  return NextResponse.json(workspaces, { headers });
}

/** Clear all: every Imperial Daily chat but the open one. Agents' own CLI sessions stay. */
export async function DELETE(req: Request) {
  const { id: owner } = sessionOwner(req);
  return NextResponse.json({ deleted: await deleteChatsBefore(new Date(Date.now() + 1000).toISOString(), openOf(req), owner) });
}
