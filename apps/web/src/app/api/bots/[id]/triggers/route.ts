import { NextResponse } from "next/server";
import { createTrigger, getOwnedBot, listTriggers } from "@companion/db";
import { nextBotRun, type BotSchedule } from "@companion/shared";
import { sessionOwner } from "@/lib/sessionOwner";
import { newWebhookToken } from "@/lib/bots/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  if (!getOwnedBot(id, sessionOwner(req).id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ triggers: listTriggers(id) });
}

/** Add a way to reach the bot: a schedule, or a webhook (whose token is
 *  returned once here and shown in the bot's panel). */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!getOwnedBot(id, sessionOwner(req).id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { kind?: string; schedule?: BotSchedule; prompt?: string };
  const prompt = (body.prompt ?? "").trim().slice(0, 2000) || undefined;
  if (body.kind === "schedule") {
    if (!body.schedule) return NextResponse.json({ error: "A schedule needs a time." }, { status: 400 });
    const t = createTrigger(id, { kind: "schedule", schedule: body.schedule, prompt, nextRunAt: nextBotRun(body.schedule) });
    return NextResponse.json({ trigger: t }, { status: 201 });
  }
  if (body.kind === "webhook") {
    const t = createTrigger(id, { kind: "webhook", prompt, token: newWebhookToken() });
    return NextResponse.json({ trigger: t }, { status: 201 });
  }
  return NextResponse.json({ error: 'kind must be "schedule" or "webhook".' }, { status: 400 });
}
