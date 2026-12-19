import { NextResponse } from "next/server";
import { deleteBot, getOwnedBot, listRuns, listTriggers, updateBot, type BotPatch } from "@companion/db";
import { sessionOwner } from "@/lib/sessionOwner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  const bot = getOwnedBot(id, sessionOwner(req).id);
  if (!bot) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ bot, triggers: listTriggers(id), runs: listRuns(id) });
}

export async function PATCH(req: Request, { params }: Params) {
  const { id } = await params;
  const owner = sessionOwner(req).id;
  if (!getOwnedBot(id, owner)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as BotPatch;
  const bot = updateBot(id, body, owner);
  return bot ? NextResponse.json({ bot }) : NextResponse.json({ error: "not found" }, { status: 404 });
}

/** Removing a bot takes its triggers and run records with it (cascade). The
 *  conversations its runs wrote stay in History, as any deleted agent's do. */
export async function DELETE(req: Request, { params }: Params) {
  const { id } = await params;
  return deleteBot(id, sessionOwner(req).id)
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "not found" }, { status: 404 });
}
