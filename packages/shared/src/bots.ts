// Bots: a character with a job, a folder and a way to be reached.
//
// A bot is not another brain: it is a saved teammate that runs ordinary turns
// (built-in inference or a bound coding agent) when something asks it to work
// — you, a schedule, or a webhook. These are the wire shapes both sides use;
// the agent's runner and the web UI read the same ones.
//
// Template ideas are adapted from Orca (github.com/stablyai/orca, MIT). The
// text here is written for Imperial Daily and is not copied.

export type BotApproval = "auto" | "ask";
export type BotTriggerKind = "schedule" | "webhook";
export type BotRunSource = "manual" | "schedule" | "webhook";

/** A bot run is queued first, then may wait on a person, run, and settle. */
export type BotRunStatus = "queued" | "waiting_approval" | "running" | "needs_you" | "done" | "failed" | "stopped";

export interface BotSkill {
  id: string;
  name: string;
  /** What this skill tells the bot to do, in its own words. Injected into the run prompt. */
  text: string;
}

/** When a scheduled trigger next fires. Kept small on purpose: a person writes
 *  these in a form, and local wall-clock time is what they mean ("9:00"). */
export type BotSchedule =
  | { type: "once"; at: string }
  | { type: "every"; minutes: number }
  | { type: "daily"; at: string }
  | { type: "weekdays"; at: string };

export interface BotTriggerWire {
  id: string;
  botId: string;
  kind: BotTriggerKind;
  enabled: boolean;
  /** schedule triggers only */
  schedule?: BotSchedule;
  /** What this trigger asks the bot to do; empty means the bot's own purpose. */
  prompt?: string;
  /** webhook triggers only: the path token. Never shown to anyone else. */
  token?: string;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  createdAt: string;
}

export interface BotWire {
  id: string;
  name: string;
  /** One sentence: who it is and what it does. Rides every run's prompt. */
  purpose: string;
  templateId?: string;
  /** Which inference character answers as this bot (a bundled card id). */
  characterId?: string;
  /** A bound coding agent, or absent for the built-in brain. */
  agentId?: string;
  /** Built-in brain pick. Absent: the app's saved default. */
  providerId?: string;
  model?: string;
  effort?: string;
  /** Working folder. Empty means the app's Files folder. */
  folder: string;
  approval: BotApproval;
  skills: BotSkill[];
  /** What it learned across runs, carried into the next one. */
  memory: string;
  /** A short face: emoji or a couple of letters. */
  avatar?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface BotAskOption { id: string; label: string; kind?: string }

/** What a paused run is waiting on a person for. `approval` is asked before
 *  the run starts; the others come from the agent mid-turn. */
export interface BotPendingAsk {
  kind: "approval" | "permission" | "elicitation";
  reqId?: string;
  question: string;
  options?: BotAskOption[];
  /** The turn's prompt, shown when the ask is about starting it. */
  prompt?: string;
}

export interface BotRunWire {
  id: string;
  botId: string;
  /** The conversation this run writes into (History shows it like any chat). */
  chatId: string;
  triggerId?: string;
  source: BotRunSource;
  prompt: string;
  status: BotRunStatus;
  pendingAsk?: BotPendingAsk;
  /** The last answer, shortened, so the row can say what came back. */
  result?: string;
  error?: string;
  /** A coding run's isolated checkout, when one was made. */
  worktree?: string;
  branch?: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
}

/** A change to a bot: any field the edit form may send. */
export interface BotPatch {
  name?: string; purpose?: string; characterId?: string; agentId?: string | null;
  providerId?: string | null; model?: string | null; effort?: string | null;
  folder?: string; approval?: BotApproval; skills?: BotSkill[]; memory?: string;
  avatar?: string; enabled?: boolean;
}

/** Everything the home panel needs in one read: the bots, their triggers and
 *  the newest runs across all of them. */
export interface BotsWire {
  bots: BotWire[];
  triggers: BotTriggerWire[];
  runs: BotRunWire[];
}

export interface BotTemplate {
  id: string;
  name: string;
  emoji: string;
  purpose: string;
  skills: BotSkill[];
  /** Connectors that make this job more useful, by connector slug. */
  connectors?: string[];
  /** A schedule to offer (turned off until the person picks a folder). */
  schedule?: BotSchedule;
}

const skill = (id: string, name: string, text: string): BotSkill => ({ id, name, text });

export const BOT_TEMPLATES: BotTemplate[] = [
  {
    id: "bug-investigation", name: "Bug investigation", emoji: "🐞",
    purpose: "Reproduce a reported bug, find where it starts, and propose a fix before changing anything.",
    skills: [
      skill("repro", "Reproduce first", "Reproduce the bug with the smallest steps you can, and write the exact steps down. Never guess a cause before you have seen the failure."),
      skill("locate", "Locate the cause", "Find the first place where the actual behavior diverges from the promised one. Name the file and line, and explain why it is the cause, not a symptom."),
      skill("fix-gate", "Ask before fixing", "Stop after diagnosing and ask whether to fix it. If approved, make the smallest fix, run the nearest tests, and summarize the diff."),
    ],
    connectors: ["github"],
  },
  {
    id: "pr-review", name: "PR review", emoji: "🔍",
    purpose: "Review a pull request for real problems: correctness, edge cases, security, and tests that would catch a regression.",
    skills: [
      skill("read-diff", "Read the whole diff", "Read every changed file, plus the callers of what changed. A patch that looks fine alone can break a caller."),
      skill("find-issues", "Find issues, not style", "Prioritize real bugs, missing edge cases, unsafe input handling and missing tests. Skip formatting nits."),
      skill("verdict", "Give a verdict", "End with one line: approve, approve with comments, or request changes, and the single most important reason."),
    ],
    connectors: ["github"],
  },
  {
    id: "ci-triage", name: "CI failure triage", emoji: "🧪",
    purpose: "When a check fails, decide whether it is flaky or real, find the cause, and say what to do next.",
    skills: [
      skill("classify", "Flaky or real", "Look at the failure history and the error. If it is timing or environment, say flaky and show the evidence. Otherwise treat it as real."),
      skill("cause", "Trace the failure", "Read the failing job's log, then the test and the code it touches. Quote the first real error line, not the last cascade."),
      skill("next", "One clear next step", "End with either a fix you made, or the exact command and file a person should look at."),
    ],
    connectors: ["github"],
  },
  {
    id: "issue-triage", name: "Issue triage", emoji: "🗂️",
    purpose: "Read new issues, remove duplicates, label them, and say what each one actually needs.",
    skills: [
      skill("read", "Read and restate", "Restate the issue in one line. If it is unclear, name exactly what is missing (version, steps, expected result)."),
      skill("classify", "Sort it", "Check for duplicates first. Then label by kind (bug, feature, docs, question) and urgency, with a one-line reason."),
      skill("reply", "Draft a reply", "Draft a short, kind reply that asks for what is missing or says what will happen next. Do not promise a timeline."),
    ],
    connectors: ["linear", "github"],
  },
  {
    id: "release-notes", name: "Release notes", emoji: "📣",
    purpose: "Turn what changed into release notes a person wants to read: what is new, what got better, what broke.",
    skills: [
      skill("collect", "Collect the changes", "Gather merged changes since the last release. Group them by what they mean to a user, not by commit."),
      skill("write", "Write for the reader", "Lead with the user-visible change. Name the old behavior and the new one. Skip internal refactors unless they change something."),
      skill("shape", "Keep one shape", "Sections: New, Improved, Fixed. One line each, no marketing adjectives, no emoji unless the project already uses them."),
    ],
    connectors: ["github"],
  },
  {
    id: "dependency-upgrade", name: "Dependency upgrade", emoji: "📦",
    purpose: "Upgrade one dependency safely: read the changelog, change the version, fix the fallout, run the tests.",
    skills: [
      skill("read-notes", "Read breaking changes", "Read the changelog between the installed and newest version. List breaking changes before touching anything."),
      skill("upgrade", "Upgrade one at a time", "Change one dependency, install, typecheck and test. If something breaks, fix call sites instead of pinning back unless the fix is out of scope."),
      skill("report", "Report honestly", "Say which version moved, what broke, what you changed, and what still fails. Never hide a red test."),
    ],
  },
  {
    id: "incident-timeline", name: "Incident timeline", emoji: "🚨",
    purpose: "Build a clean timeline of an incident from logs, alerts and chat, and name the contributing causes without blaming people.",
    skills: [
      skill("timeline", "Timeline first", "Order what happened with timestamps and sources: first signal, detection, action, recovery. Mark what is confirmed vs inferred."),
      skill("cause", "Contributing causes", "Name each contributing factor and the evidence for it. Distinguish the trigger from what made it worse."),
      skill("followups", "Follow-ups", "End with concrete, owner-sized follow-ups, each tied to a cause. No vague 'improve monitoring'."),
    ],
  },
  {
    id: "security-review", name: "Security review", emoji: "🛡️",
    purpose: "Review a change or surface for security problems: authz gaps, injection, secrets, unsafe defaults.",
    skills: [
      skill("surface", "Map the surface", "List every entry point that takes outside input, and what it reaches (files, shell, SQL, network, another user's data)."),
      skill("abuse", "Think like an attacker", "For each one, try the obvious abuses: missing authz, id confusion, path traversal, injection, SSRF, leaked secrets. Only report what you can explain as reachable."),
      skill("severity", "Rate by impact", "Rate each finding by what an attacker actually gets, with the precondition. Suggest the smallest fix."),
    ],
  },
  {
    id: "docs-sync", name: "Docs sync", emoji: "📝",
    purpose: "Keep docs true: find where the docs and the code disagree and fix the docs (or flag the code).",
    skills: [
      skill("diff", "Compare docs to code", "Pick the changed code and the docs that describe it. List every disagreement: names, defaults, removed features, wrong examples."),
      skill("fix", "Fix the docs", "Rewrite only what is wrong, in the docs' own voice. Never document something the code does not do."),
      skill("small", "Keep the diff small", "One doc change per real disagreement. No wholesale rewrites, no reordering for taste."),
    ],
  },
  {
    id: "standup-digest", name: "Standup digest", emoji: "☀️",
    purpose: "A weekday morning digest: what changed yesterday, what is in review, and what is blocked.",
    skills: [
      skill("gather", "Gather what moved", "Merged work, open PRs, failing checks, and anything waiting on a person. Attribute to the person who did it."),
      skill("blocked", "Lead with blocked", "Anything blocked or waiting goes first, with who it is waiting on. Then what is in progress, then what landed."),
      skill("short", "Keep it short", "A digest is read in a minute. At most ten bullets, each one line, no preamble."),
    ],
    connectors: ["github"],
    schedule: { type: "weekdays", at: "09:00" },
  },
  {
    id: "feedback-themes", name: "Feedback themes", emoji: "💬",
    purpose: "Read a batch of user feedback and say what keeps coming up, with quotes and a suggested priority.",
    skills: [
      skill("cluster", "Cluster by meaning", "Group feedback by the underlying problem, not by wording. One item may belong to two themes; say so."),
      skill("evidence", "Show the evidence", "For each theme: how many mentions, two short quotes, and who it affects. Never invent a quote."),
      skill("priority", "Suggest priority", "Rank by frequency × pain. Say what would change your mind."),
    ],
  },
  {
    id: "workspace-hygiene", name: "Workspace hygiene", emoji: "🧹",
    purpose: "Keep the working folder clean: find stale branches and worktrees, big forgotten files, and leftovers worth removing.",
    skills: [
      skill("inspect", "Look before cleaning", "List what is actually there. For each candidate, show why it looks stale: no commits in N days, merged branch, unreferenced file."),
      skill("safe", "Never delete unasked", "Propose removals in a table with the reason. Delete only what the person confirms, and prefer moving to a backup over deleting."),
      skill("summary", "Say what stayed", "End with what you kept and why, so the next run starts from a known state."),
    ],
  },
];

export const botTemplateById = (id: string): BotTemplate | undefined => BOT_TEMPLATES.find((t) => t.id === id);

/** A bot's own folder name: lowercase, dashes, never empty. The form previews
 *  the path from it and the server creates that same folder, so what is shown
 *  is what the job writes into. */
export const botFolderSlug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "bot";

/** "HH:MM" on a day, in local time. Invalid input falls back to 9:00 so a
 *  half-typed schedule never fires at midnight. */
function atTime(day: Date, hhmm: string): Date {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  const h = m ? Math.min(23, Number(m[1])) : 9;
  const min = m ? Math.min(59, Number(m[2])) : 0;
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, min, 0, 0);
  return d;
}

/** The next "HH:MM" after `from`, local time, optionally skipping weekends. */
function nextAt(hhmm: string, from: number, weekdaysOnly: boolean): string {
  let day = new Date(from);
  let d = atTime(day, hhmm);
  if (d.getTime() <= from) { day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1); d = atTime(day, hhmm); }
  while (weekdaysOnly && (d.getDay() === 0 || d.getDay() === 6)) {
    day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    d = atTime(day, hhmm);
  }
  return d.toISOString();
}

/** The next time this schedule fires after `from`, or null when it never fires
 *  again (a one-off in the past). Local wall-clock time, same on every OS. */
export function nextBotRun(schedule: BotSchedule, from: number = Date.now()): string | null {
  switch (schedule.type) {
    case "once": {
      const at = Date.parse(schedule.at);
      return Number.isFinite(at) && at > from ? new Date(at).toISOString() : null;
    }
    case "every": return new Date(from + Math.max(1, Math.floor(schedule.minutes)) * 60_000).toISOString();
    case "daily": return nextAt(schedule.at, from, false);
    case "weekdays": return nextAt(schedule.at, from, true);
  }
}

/** One-line description of a schedule for a list row. */
export function scheduleLabel(s: BotSchedule): string {
  switch (s.type) {
    case "once": return `Once · ${new Date(s.at).toLocaleString()}`;
    case "every": return s.minutes % 60 === 0 ? `Every ${s.minutes / 60} h` : `Every ${s.minutes} min`;
    case "daily": return `Daily · ${s.at}`;
    case "weekdays": return `Weekdays · ${s.at}`;
  }
}
