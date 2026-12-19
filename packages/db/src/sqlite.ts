import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR } from "./paths";
import { migrateConversationsJson } from "./migrate-conversations";

// Chats + messages live in SQLite (node:sqlite — built into Node ≥22.13, no
// native dependency, so desktop universal builds stay
// pure-JS). The other stores (providers/settings/voice-profiles) remain tiny
// JSON files — they're small, rarely written, and not append-shaped.
//
// TWO processes open this database (the Next web server and the agent service).
// WAL + busy_timeout serializes their writes; each process holds one lazy
// singleton connection.

export const DB_FILE = () => resolve(DATA_DIR, "openlive.db");

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;
  mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_FILE());
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA secure_delete = ON;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chats (
      id               TEXT PRIMARY KEY,
      title            TEXT NOT NULL,
      created_at       TEXT NOT NULL,
      updated_at       TEXT,
      agent_id         TEXT,
      cwd              TEXT,
      agent_session_id TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      seq        INTEGER PRIMARY KEY AUTOINCREMENT, -- append order == chronological order
      id         TEXT NOT NULL UNIQUE,
      chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role       TEXT NOT NULL,
      content    TEXT NOT NULL,  -- JSON-serialized MessageBlock[]
      live       INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, seq);
    CREATE TABLE IF NOT EXISTS files (
      token      TEXT PRIMARY KEY,
      owner      TEXT NOT NULL,
      path       TEXT NOT NULL,
      name       TEXT NOT NULL,
      mime       TEXT NOT NULL DEFAULT 'application/octet-stream',
      bytes      INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_files_owner ON files(owner, created_at);
    -- A key a visitor made to reopen their folder from another browser. Only
    -- its hash is kept, and the lookup half is public so a check is one row read.
    CREATE TABLE IF NOT EXISTS file_keys (
      lookup      TEXT PRIMARY KEY,
      owner       TEXT NOT NULL,
      key_hash    TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      last_used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_file_keys_owner ON file_keys(owner);
  `);
  // Owner-scoped chats (anonymous visitors, Google-linked accounts): who may
  // list, open, rename or delete a conversation. Pre-owner rows predate the
  // distinction and belong to the machine's owner ("local").
  const cols = db.prepare("PRAGMA table_info(chats)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "owner")) {
    db.exec(`ALTER TABLE chats ADD COLUMN owner TEXT NOT NULL DEFAULT 'local'`);
  }
  // Every model that answered a turn in the chat, as a JSON array: a call may
  // switch characters (and so models) mid-talk, and the history row keeps them all.
  if (!cols.some((c) => c.name === "models")) {
    db.exec(`ALTER TABLE chats ADD COLUMN models TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_chats_owner ON chats(owner, COALESCE(updated_at, created_at))`);
  // Bots: saved teammates with a job, a folder and triggers. A run is one
  // conversation started by a person, a schedule or a webhook; its chat row
  // keeps the transcript, so History shows bot work like any other call.
  db.exec(`
    CREATE TABLE IF NOT EXISTS bots (
      id           TEXT PRIMARY KEY,
      owner        TEXT NOT NULL DEFAULT 'local',
      name         TEXT NOT NULL,
      purpose      TEXT NOT NULL DEFAULT '',
      template_id  TEXT,
      character_id TEXT,
      agent_id     TEXT,
      provider_id  TEXT,
      model        TEXT,
      effort       TEXT,
      folder       TEXT NOT NULL DEFAULT '',
      approval     TEXT NOT NULL DEFAULT 'auto',
      skills       TEXT NOT NULL DEFAULT '[]',
      memory       TEXT NOT NULL DEFAULT '',
      avatar       TEXT,
      enabled      INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL,
      updated_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bots_owner ON bots(owner, created_at);
    CREATE TABLE IF NOT EXISTS bot_triggers (
      id          TEXT PRIMARY KEY,
      bot_id      TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL,
      enabled     INTEGER NOT NULL DEFAULT 1,
      schedule    TEXT,
      prompt      TEXT,
      token       TEXT,
      next_run_at TEXT,
      last_run_at TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_triggers_due ON bot_triggers(enabled, next_run_at);
    CREATE INDEX IF NOT EXISTS idx_bot_triggers_bot ON bot_triggers(bot_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_triggers_token ON bot_triggers(token) WHERE token IS NOT NULL;
    CREATE TABLE IF NOT EXISTS bot_runs (
      id          TEXT PRIMARY KEY,
      bot_id      TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      chat_id     TEXT NOT NULL,
      trigger_id  TEXT,
      source      TEXT NOT NULL,
      prompt      TEXT NOT NULL,
      status      TEXT NOT NULL,
      approved    INTEGER NOT NULL DEFAULT 0,
      pending_ask TEXT,
      result      TEXT,
      error       TEXT,
      worktree    TEXT,
      branch      TEXT,
      created_at  TEXT NOT NULL,
      started_at  TEXT,
      ended_at    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bot_runs_bot ON bot_runs(bot_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_bot_runs_status ON bot_runs(status);
  `);
  migrateConversationsJson(db);
  return db;
}

/** Retry a write once past a stray SQLITE_BUSY — belt-and-braces on top of
 *  busy_timeout (which already waits 5s inside SQLite before erroring). */
export function withBusyRetry<T>(fn: () => T): T {
  try { return fn(); }
  catch (e) {
    if (e instanceof Error && /SQLITE_BUSY/.test(e.message)) return fn();
    throw e;
  }
}

/** Deleted means gone from disk: secure_delete zeroes the freed pages, and this
 *  empties the WAL, which still holds earlier copies of them. Best effort: a
 *  reader in the other process makes it wait for the next delete. */
export function scrubDeleted(): void {
  try { getDb().exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* busy: the next delete tries again */ }
}

/** Test hook: close and forget the singleton so a fresh open re-runs setup. */
export function closeDbForTests(): void {
  try { db?.close(); } catch { /* */ }
  db = null;
}
