# Bots

A bot is a saved teammate: a character with a job, a working folder, a brain
and a way to be reached. It is not a second agent runtime. A run is an
ordinary conversation (`chats` + `messages`) started by a person, a schedule
or a webhook, executed by the agent service over its own `/live` protocol.

## Where it lives

| Layer | File |
| --- | --- |
| Wire types + templates | `packages/shared/src/bots.ts` |
| Storage | `packages/db/src/bots.ts` (tables created in `sqlite.ts`) |
| Run prompt + memory | `services/agent/src/bots/prompt.ts` |
| Execution | `services/agent/src/bots/runner.ts` |
| Schedules / queue | `services/agent/src/bots/scheduler.ts` |
| Answer / stop endpoints | `services/agent/src/bots/routes.ts` |
| Web CRUD + webhook | `apps/web/src/app/api/bots/**` |
| UI | `apps/web/src/components/bots/**` |

## The model

- **Bot** (`bots`): name, purpose, template, character, agent or built-in
  provider/model/effort, folder, approval mode, inline skills, memory,
  avatar, enabled.
- **Trigger** (`bot_triggers`): `schedule` (once / every N minutes / daily /
  weekdays at HH:MM, local time) or `webhook` (a random token; the URL is the
  credential). Disabling a bot disables all of its triggers.
- **Run** (`bot_runs`): one job, one chat. Statuses: `queued` →
  (`waiting_approval`) → `running` → `done` | `failed` | `stopped`.
  A run that was live when the process died is marked failed on boot.

## How a run executes

1. The scheduler (agent process, every 5 s) fires due schedules and picks up
   queued runs, at most `BOT_MAX_ACTIVE` (default 2) at once.
2. `startRun` claims the run with one atomic UPDATE, resolves the folder
   (`bot.folder`, else Settings' Files folder), and for a coding bot creates
   an isolated git worktree under the app data dir with a `bot/<name>-<id>`
   branch. Non-repos fall back to the folder itself.
3. It opens a websocket to the local agent `/live`, binds the bot's agent and
   folder, and sends the job as one typed turn. The session persists the
   transcript exactly as a call does, so History shows it.
4. Permission asks are auto-allowed (`allow_once` preferred, so a bot never
   writes a permanent allow into the person's settings). Elicitations (logins,
   forms) are declined and named at the end of the run.
5. On `done`, the last assistant message becomes the run result and one dated
   line goes into the bot's memory (capped at 4000 chars).

With `approval: "ask"` the run stops at `waiting_approval` and shows in the
home panel's Needs you block; approving flips it back to `queued`.

## Webhooks

`POST /api/bots/webhook/<token>` with any body. A JSON body's `prompt` or
`text` is the job; otherwise the raw body is; otherwise the trigger's prompt
or the bot's purpose. One call per token per 5 s, then 429.

## Environment

- `BOT_TICK_MS` (5000) — scheduler period.
- `BOT_MAX_ACTIVE` (2) — concurrent runs.
- `BOT_RUN_TIMEOUT_MS` (30 min) — hard stop for one run.
