// The bots' clock. One tick in the agent process does three things: fire due
// schedules, pick up queued runs (from a person, a schedule or a webhook), and
// cap how many run at once. Everything it touches is in SQLite, so the web app
// can enqueue a run without knowing this process exists.
import { createRun, dueTriggers, interruptStaleRuns, markTriggerFired, queuedRuns } from "@companion/db";
import { nextBotRun } from "@companion/shared";
import { log } from "../log.js";
import { activeRunIds, newRunChatId, startRun } from "./runner.js";

const TICK_MS = Number(process.env.BOT_TICK_MS ?? 5000);
/** Runs executing at once. Each one is a full agent session; more would
 *  compete for the same model and the same machine. */
const MAX_ACTIVE = Number(process.env.BOT_MAX_ACTIVE ?? 2);

let timer: ReturnType<typeof setInterval> | undefined;
let ticking = false;

/** One pass, exported so a test can drive the clock instead of waiting for it. */
export async function tickBots(): Promise<void> {
  if (ticking) return; // a slow run's start must not stack ticks
  ticking = true;
  try {
    for (const t of dueTriggers(undefined, 10)) {
      if (!t.schedule) continue;
      // Move the trigger on BEFORE the run exists: a crash between the two
      // loses one firing, while the other order would fire it again forever.
      markTriggerFired(t.id, nextBotRun(t.schedule));
      createRun({
        botId: t.botId, chatId: newRunChatId(), triggerId: t.id, source: "schedule",
        prompt: t.prompt?.trim() || t.bot.purpose || "Do your job.",
      });
    }
    const slots = Math.max(0, MAX_ACTIVE - activeRunIds().length);
    for (const r of queuedRuns(10).slice(0, slots)) void startRun(r.id);
  } catch (e) {
    log.warn("bots", "tick:", e);
  } finally {
    ticking = false;
  }
}

export function startBotScheduler(): () => void {
  const interrupted = interruptStaleRuns();
  if (interrupted) log.warn("bots", `${interrupted} run(s) from the last session could not resume and were marked failed`);
  timer = setInterval(() => void tickBots(), TICK_MS);
  timer.unref?.();
  void tickBots();
  return () => { if (timer) clearInterval(timer); timer = undefined; };
}
