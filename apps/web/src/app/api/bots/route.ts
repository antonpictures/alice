import { NextResponse } from "next/server";
import { createBot, createTrigger, listBots, listRunsForOwner, listTriggers, type NewBot } from "@companion/db";
import { botTemplateById, nextBotRun, type BotApproval, type BotSchedule, type BotSkill, type BotsWire } from "@companion/shared";
import { sessionOwner } from "@/lib/sessionOwner";
import { defaultBotFolder } from "@/lib/bots/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every bot this person has, with its triggers and newest runs. One read for
 *  the home panel, polled while it is open. */
export async function GET(req: Request) {
  const owner = sessionOwner(req).id;
  const bots = listBots(owner);
  const wire: BotsWire = {
    bots,
    triggers: bots.flatMap((b) => listTriggers(b.id)),
    runs: listRunsForOwner(owner, 60),
  };
  return NextResponse.json(wire);
}

interface CreateBody {
  name?: string; purpose?: string; templateId?: string; characterId?: string;
  agentId?: string | null; providerId?: string | null; model?: string | null; effort?: string | null;
  folder?: string; approval?: BotApproval; skills?: BotSkill[]; avatar?: string;
  /** Offer a schedule at creation (the template's, or one the person set). */
  schedule?: BotSchedule | null;
}

export async function POST(req: Request) {
  const owner = sessionOwner(req).id;
  const body = (await req.json().catch(() => ({}))) as CreateBody;
  const template = body.templateId ? botTemplateById(body.templateId) : undefined;
  const name = (body.name ?? template?.name ?? "").trim();
  if (!name) return NextResponse.json({ error: "A bot needs a name." }, { status: 400 });
  if (name.length > 80) return NextResponse.json({ error: "That name is too long (80 characters max)." }, { status: 400 });
  const purpose = (body.purpose ?? template?.purpose ?? "").trim().slice(0, 2000);
  const input: NewBot = {
    name, purpose,
    templateId: body.templateId,
    characterId: body.characterId || undefined,
    agentId: body.agentId || null,
    providerId: body.providerId || null,
    model: body.model || null,
    effort: body.effort || null,
    folder: (body.folder ?? "").trim() || defaultBotFolder(name),
    approval: body.approval === "ask" ? "ask" : "auto",
    skills: body.skills ?? template?.skills ?? [],
    avatar: body.avatar ?? template?.emoji,
  };
  const bot = await createBot(input, owner);
  const schedule = body.schedule ?? template?.schedule ?? null;
  if (schedule) {
    createTrigger(bot.id, { kind: "schedule", schedule, nextRunAt: nextBotRun(schedule) });
  }
  return NextResponse.json({ bot }, { status: 201 });
}
