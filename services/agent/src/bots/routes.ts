// The bot endpoints only the agent can serve: answering a waiting run and
// stopping a live one. The web app owns the CRUD in Next routes and proxies
// these two here, where the session sockets live.
import { Hono } from "hono";
import { getRun } from "@companion/db";
import { answerRun, stopRun } from "./runner.js";

export const botRoutes = new Hono();

botRoutes.post("/runs/:id/answer", async (c) => {
  const run = getRun(c.req.param("id"));
  if (!run) return c.json({ error: "No run has that id." }, 404);
  const body = await c.req.json<{ optionId?: string }>().catch(() => ({} as { optionId?: string }));
  const optionId = String(body.optionId ?? "").trim();
  if (!optionId) return c.json({ error: "optionId is required." }, 400);
  return c.json(answerRun(run.id, optionId));
});

botRoutes.post("/runs/:id/stop", (c) => {
  const run = getRun(c.req.param("id"));
  if (!run) return c.json({ error: "No run has that id." }, 404);
  return c.json(stopRun(run.id));
});
