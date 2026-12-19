// Domain types shared across the web app and agent service.

// A provider id from the harness registry (BUILTIN_PROVIDERS): "anthropic",
// "openai", "minimax".
export type ProviderKind = string;
export type MessageRole = "user" | "assistant" | "tool";

export interface Provider {
  id: string;
  name: string;
  kind: ProviderKind;
  /** Masked for display — never the plaintext key. */
  keyLast4: string | null;
  hasKey: boolean;
  isDefault: boolean;
}

/** One file in an owner's folder on the server, as the file browser lists it.
 *  Metadata only: no server path, no contents. The url is the owner-checked
 *  download route, which they can also open or delete through. */
export interface FileEntry {
  token: string;
  name: string;
  mime: string;
  bytes: number;
  createdAt: string;
  url: string;
  /** Where it sits inside your folder: "" for the top, "january/reports" below. */
  folder: string;
}

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
  /** Which agent this session talks to (null = the built-in Imperial Daily assistant). */
  agentId?: string | null;
  /** The workspace (project folder) this session belongs to. */
  cwd?: string;
  /** Last activity (for ordering); falls back to createdAt. */
  updatedAt?: string;
  /** The agent's OWN ACP session id (e.g. `claude --resume <uuid>`), captured on
   *  connect. Links an Imperial Daily chat to its on-disk agent session so History can
   *  dedup the two and "continue in the CLI" is possible. */
  agentSessionId?: string;
  /** Every model that answered a turn here, first use first (a call may switch
   *  characters/models mid-talk). Absent when nothing was recorded yet. */
  models?: string[];
}

/** History grouped workspace → chat for the left History sidebar. All agents'
 *  chats for the same (realpath'd) workspace live together; each chat carries its
 *  agent so the row can show the right mark. `source` distinguishes chats started
 *  in Imperial Daily from an agent's own external sessions discovered on disk (which
 *  resume via ACP loadSession). */
export interface HistoryChat {
  id: string;               // Imperial Daily chatId, or the agent's ACP sessionId (external)
  title: string;
  updatedAt: string;
  createdAt?: string;       // Imperial Daily chats only; an agent's own session files don't say
  agentId: string | null;   // null = built-in Imperial Daily assistant
  source: "openlive" | "external";
  resumeSessionId?: string; // agent ACP sessionId to loadSession (external), if any
  /** Imperial Daily chats: every model that answered, first use first. */
  models?: string[];
}
export interface HistoryWorkspace {
  cwd: string;              // "" = no folder (legacy/none) — always sorted last
  chats: HistoryChat[];
}

/** A persisted/transported message. `content` is an array of blocks (below). */
export interface ChatMessage {
  id: string;
  chatId: string;
  role: MessageRole;
  content: MessageBlock[];
  live?: boolean;
  createdAt: string;
}

import type { ToolCallState } from "./tool-call";

export type MessageBlock =
  // `wordsAt`: a spoken user turn's word onsets, `speaker` who said it (voiceprint:
  // "you"/"other N"), `typed` a turn typed in the call instead, `pasted` text
  // pasted into the composer rather than written — as the user_text that sent
  // it (live-events.ts). `speakerName` is the display name
  // stamped at persist time for the transcript prefix ("Ledger:", your own
  // name) — unlike `speaker`, it survives reloads and renames don't rewrite it.
  | { type: "text"; text: string; wordsAt?: number[]; speaker?: string; typed?: boolean; pasted?: boolean; speakerName?: string }
  | { type: "reasoning"; text: string }
  | { type: "tool"; id?: string; tool: string; summary?: string; detail?: string; status: "running" | "done" }
  // A downloadable file delivered in this turn: rendered as a visible link
  // under the reply, outside the collapsed work block.
  | { type: "file"; url: string; name: string; mime?: string; bytes?: number }
  // Rich ACP tool call (coding agents) — the final merged state, with terminal
  // output snapshotted in at persist time so old transcripts are self-contained.
  | { type: "acp_tool"; call: ToolCallState };

/** Dictate's rewrite (/dictate/rewrite): the longest text or selection it takes, and the largest body. */
export const DICTATE_TEXT_MAX = 20_000;
export const DICTATE_BODY_MAX = 64 * 1024;
/** What a rewrite may be told of the field it types into: the text before the cursor, and the last few dictations there, in characters. */
export const DICTATE_CONTEXT_BEFORE_MAX = 320;
export const DICTATE_CONTEXT_RECENT_MAX = 5;
export const DICTATE_CONTEXT_RECENT_CHARS = 1200;
