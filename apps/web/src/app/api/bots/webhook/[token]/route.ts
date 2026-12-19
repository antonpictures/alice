import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createRun, getBot, touchTrigger, triggerByToken } from "@companion/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Anyone with the URL can start this automation: the token IS the credential,
// which is why it is long, random, and shown only to the bot's owner. The
// response says as little as possible: an unknown token and a disabled bot
// look the same from outside.
const BODY_MAX = 256 * 1024;
const lastCall = new Map<string, number>();
const COOLDOWN_MS = 5000;

function promptOf(raw: string): string {
  if (!raw.trim()) return "";
  try {
    const j = JSON.parse(raw) as { prompt?: unknown; text?: unknown };
    if (typeof j.prompt === "string") return j.prompt;
    if (typeof j.text === "string") return j.text;
    return "";
  } catch {
    return raw; // a plain-text body is the prompt itself
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const trigger = triggerByToken(token);
  if (!trigger) return NextResponse.json({ error: "not found" }, { status: 404 });
  const bot = getBot(trigger.botId);
  if (!bot?.enabled) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (Number(req.headers.get("content-length") ?? 0) > BODY_MAX) return NextResponse.json({ error: "too large" }, { status: 413 });
  // A flood on one token would spend the owner's model budget: one run per
  // few seconds is enough for a webhook, and the real queue caps concurrency.
  const now = Date.now();
  if (now - (lastCall.get(token) ?? 0) < COOLDOWN_MS) return NextResponse.json({ error: "too many calls" }, { status: 429 });
  lastCall.set(token, now);
  const prompt = promptOf(await req.text()).trim().slice(0, 20_000)
    || trigger.prompt?.trim() || bot.purpose || "Do your job.";
  const run = createRun({ botId: bot.id, chatId: randomUUID(), triggerId: trigger.id, source: "webhook", prompt });
  touchTrigger(trigger.id);
  return NextResponse.json({ ok: true, runId: run.id }, { status: 202 });
}
