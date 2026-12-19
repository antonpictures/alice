import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createRun, getOwnedBot, listRuns } from "@companion/db";
import { sessionOwner } from "@/lib/sessionOwner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  if (!getOwnedBot(id, sessionOwner(req).id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ runs: listRuns(id) });
}

/** Start one job by hand. It is queued, and the agent's scheduler starts it
 *  within a few seconds (or holds it for approval when the bot asks first). */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const bot = getOwnedBot(id, sessionOwner(req).id);
  if (!bot) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (!bot.enabled) return NextResponse.json({ error: "This bot is turned off." }, { status: 409 });
  const body = (await req.json().catch(() => ({}))) as { prompt?: string };
  const prompt = (body.prompt ?? "").trim().slice(0, 20_000) || bot.purpose || "Do your job.";
  const run = createRun({ botId: bot.id, chatId: randomUUID(), source: "manual", prompt });
  return NextResponse.json({ run }, { status: 201 });
}
