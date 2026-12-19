import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_OWNER, createBot, createRun, createTrigger, getSetting, listBots, listRuns, listTriggers } from "@companion/db";
import { botFolderSlug, isAgentId, nextBotRun, scheduleLabel, type BotSchedule, type BotWire } from "@companion/shared";
import { characterById } from "../characters/catalog.js";
import { newRunChatId, startRun, stopRun } from "../bots/runner.js";
import { resolveWorkspaceRoot } from "../live/workspace.js";
import type { Tool, ToolResult } from "./types.js";

// Jobs for every brain: a saved prompt a line runs by itself in its own
// folder, now or on a schedule. They live in the same table the Cast panel
// wrote before, so a job made by voice shows up wherever the others do.
// None deletes: stopping a run and turning a schedule off are the undo.

type Repeat = "none" | "hourly" | "daily" | "weekdays";
const REPEATS = ["none", "hourly", "daily", "weekdays"] as const satisfies readonly Repeat[];

const result = <D>(text: string, details: D): ToolResult<D> => ({ content: [{ type: "text", text }], details });
const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

/** "HH:MM", else 9:00 - the same fallback the schedules use, so a half-heard
 *  time never fires at midnight. */
const atTime = (at: string | undefined): string =>
  /^\d{1,2}:\d{2}$/.test(at?.trim() ?? "") ? at!.trim() : "09:00";

function scheduleFrom(repeat: Repeat | undefined, at: string | undefined): BotSchedule | null {
  if (repeat === "hourly") return { type: "every", minutes: 60 };
  if (repeat === "daily") return { type: "daily", at: atTime(at) };
  if (repeat === "weekdays") return { type: "weekdays", at: atTime(at) };
  return null;
}

/** The line a job of this speaker runs on: its agent card first, then the
 *  card's own brain, then the saved brain (the local one, whatever is set up). */
function lineFor(characterId: string | undefined): { agentId: string | null; providerId: string | null; model: string | null; effort: string | null } {
  const card = characterId ? characterById(characterId) : undefined;
  if (card && isAgentId(card.id)) return { agentId: card.id, providerId: null, model: null, effort: null };
  const own = !!card?.brainProvider?.trim();
  return {
    agentId: null,
    providerId: card?.brainProvider?.trim() || getSetting("liveProviderId")?.trim() || "ollama",
    model: (own ? card?.brainModel?.trim() : getSetting("liveModel")?.trim()) || null,
    effort: own ? null : getSetting("liveEffort")?.trim() || null,
  };
}

/** The owner's jobs matching a spoken name: exact id or name first, then words
 *  contained in the name. Several matches are never guessed between. */
function matchJobs(bots: BotWire[], wanted: string): BotWire[] {
  const w = wanted.trim().toLowerCase();
  if (!w) return [];
  const exact = bots.filter((b) => b.id === w || b.name.toLowerCase() === w);
  return exact.length ? exact : bots.filter((b) => b.name.toLowerCase().includes(w));
}

const jobLine = (b: BotWire): string => {
  const triggers = listTriggers(b.id);
  const sched = triggers.find((t) => t.kind === "schedule" && t.schedule && t.enabled)?.schedule;
  const last = listRuns(b.id, 1)[0];
  const when = sched ? scheduleLabel(sched) : "no schedule";
  const ran = last ? ` - last run ${last.status}` : "";
  return `- ${b.name} (id ${b.id}): ${when}${ran}. Folder ${b.folder}.`;
};

export const JOB_TOOLS: Tool[] = [
  {
    name: "add_job",
    group: "jobs",
    description: "Save a job for this line: a prompt it runs on its own, in its own folder, now or on a schedule. Use it when the person wants something saved or repeated (\"every morning do X\", \"keep that as a job\"); for a one-off ask, just do the work instead. The result names the job: say it back in a few words.",
    promptGuidelines: [
      "A job runs by itself later, in its own folder - before adding a scheduled one, say the schedule back in their words.",
    ],
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "A short name for the job, as they would say it: \"oil brief\"." },
        job: { type: "string", description: "What the job does, written as an instruction to yourself: the whole prompt a later run starts from." },
        repeat: { type: "string", enum: [...REPEATS], description: "Whether it comes back: none (only when asked), hourly, daily or weekdays. Defaults to none." },
        at: { type: "string", description: "For daily or weekdays: the local time, HH:MM. Defaults to 09:00." },
      },
      required: ["name", "job"],
    },
    async execute({ name, job, repeat, at }, ctx) {
      const owner = ctx.owner ?? LOCAL_OWNER;
      const label = clean(name).slice(0, 80) || "job";
      const prompt = String(job ?? "").trim().slice(0, 2000);
      if (!prompt) throw new Error("Say what the job should do.");
      if (listBots(owner).some((b) => b.name.toLowerCase() === label.toLowerCase())) {
        throw new Error(`A job named "${label}" already exists - run it with run_job, or pick another name.`);
      }
      const characterId = ctx.speakerId;
      const folder = join(resolveWorkspaceRoot(), botFolderSlug(label));
      mkdirSync(folder, { recursive: true });
      const bot = await createBot({ name: label, purpose: prompt, characterId, folder, ...lineFor(characterId) }, owner);
      const schedule = scheduleFrom(repeat, at);
      if (schedule) createTrigger(bot.id, { kind: "schedule", schedule, nextRunAt: nextBotRun(schedule) });
      return result(
        `Job "${bot.name}" saved${schedule ? ` - ${scheduleLabel(schedule)}` : ""}. It works in ${folder}${schedule ? "; say run_job to start it now." : ". Say run_job to start it."}`,
        { bot },
      );
    },
  },
  {
    name: "run_job",
    group: "jobs",
    description: "Start one of this line's saved jobs now, by its name or id. The run happens in the background, in the job's own folder - tell the person it started and where the results land.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "The job's name as they said it (\"oil brief\"), or its id." },
      },
      required: ["name"],
    },
    async execute({ name }, ctx) {
      const owner = ctx.owner ?? LOCAL_OWNER;
      const matches = matchJobs(listBots(owner), clean(name));
      if (!matches.length) throw new Error(`No job matches "${name}". Add one with add_job first.`);
      if (matches.length > 1) throw new Error(`Several jobs match: ${matches.map((b) => b.name).join(", ")}. Which one?`);
      const bot = matches[0]!;
      if (!bot.enabled) throw new Error(`"${bot.name}" is turned off.`);
      const run = createRun({ botId: bot.id, chatId: newRunChatId(), source: "manual", prompt: bot.purpose || "Do your job." });
      void startRun(run.id);
      return result(`Started "${bot.name}". Its results land in ${bot.folder}.`, { run });
    },
  },
  {
    name: "list_jobs",
    group: "jobs",
    readOnly: true,
    description: "List this line's saved jobs with their schedules, last run and folder.",
    parameters: { type: "object", properties: {} },
    async execute(_args, ctx) {
      const bots = listBots(ctx.owner ?? LOCAL_OWNER);
      return result(bots.length ? bots.map(jobLine).join("\n") : "No jobs yet.", { bots });
    },
  },
  {
    name: "stop_job",
    group: "jobs",
    description: "Stop a job's running or queued run, by the job's name or id.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "The job's name as they said it, or its id." },
      },
      required: ["name"],
    },
    async execute({ name }, ctx) {
      const owner = ctx.owner ?? LOCAL_OWNER;
      const matches = matchJobs(listBots(owner), clean(name));
      if (!matches.length) throw new Error(`No job matches "${name}".`);
      if (matches.length > 1) throw new Error(`Several jobs match: ${matches.map((b) => b.name).join(", ")}. Which one?`);
      const bot = matches[0]!;
      const live = listRuns(bot.id, 20).find((r) => ["running", "queued", "waiting_approval", "needs_you"].includes(r.status));
      if (!live) throw new Error(`"${bot.name}" has nothing running to stop.`);
      stopRun(live.id);
      return result(`Stopped "${bot.name}" (${live.status} run).`, { run: live });
    },
  },
];
