import { NextResponse } from "next/server";
import { botOwner, getRun } from "@companion/db";
import { sessionOwner } from "@/lib/sessionOwner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AGENT = `http://localhost:${process.env.AGENT_PORT || 8787}`;
const SECRET = process.env.OPENLIVE_AGENT_SECRET?.trim() || "";

/** Stop a run. Waiting runs settle in the DB; live ones are cancelled on the
 *  socket held by the agent. */
export async function POST(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  const run = getRun(runId);
  if (!run || botOwner(run.botId) !== sessionOwner(req).id) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    const res = await fetch(`${AGENT}/bots/runs/${encodeURIComponent(runId)}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(SECRET ? { "x-openlive-secret": SECRET } : {}) },
      cache: "no-store",
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(8000)]),
    });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "The agent service isn't reachable." }, { status: 503 });
  }
}
