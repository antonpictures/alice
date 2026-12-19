import { NextResponse } from "next/server";
import { deleteTrigger, getOwnedBot, getTrigger, updateTrigger } from "@companion/db";
import { nextBotRun, type BotSchedule } from "@companion/shared";
import { sessionOwner } from "@/lib/sessionOwner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; triggerId: string }> };

async function owned(req: Request, params: Params["params"]) {
  const { id, triggerId } = await params;
  if (!getOwnedBot(id, sessionOwner(req).id)) return undefined;
  const t = getTrigger(triggerId);
  return t && t.botId === id ? t : undefined;
}

export async function PATCH(req: Request, { params }: Params) {
  const t = await owned(req, params);
  if (!t) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { enabled?: boolean; schedule?: BotSchedule; prompt?: string };
  const schedule = body.schedule ?? t.schedule;
  const next = updateTrigger(t.id, {
    enabled: body.enabled,
    schedule: body.schedule,
    prompt: body.prompt,
    // A changed schedule (or re-enabling one) gets a fresh next time; a past
    // one-off would otherwise never fire again.
    nextRunAt: schedule ? nextBotRun(schedule) : null,
  });
  return NextResponse.json({ trigger: next });
}

export async function DELETE(req: Request, { params }: Params) {
  const t = await owned(req, params);
  if (!t) return NextResponse.json({ error: "not found" }, { status: 404 });
  return deleteTrigger(t.id) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not found" }, { status: 404 });
}
