// Server-side helpers shared by the bot routes: who owns what, and the folder
// a bot works in when none was picked.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { getSetting } from "@companion/db";
import { botFolderSlug } from "@companion/shared";

/** The Files folder from Settings, else the app's cross-platform default,
 *  then the bot's own folder inside it - made now, so every run of the job
 *  has one place its results land. Same value the agent resolves, so a bot's
 *  folder is never a surprise. */
export const defaultBotFolder = (name = ""): string => {
  const root = getSetting("workspaceRoot")?.trim() || path.join(homedir(), "Documents", "Alice");
  const dir = path.join(root, botFolderSlug(name));
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** A webhook trigger's token: long, random, and only ever shown to its owner. */
export const newWebhookToken = (): string =>
  `${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "").slice(0, 16)}`;
