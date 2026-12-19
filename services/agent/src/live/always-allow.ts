// "Always allow" means always: the tools the owner has permanently allowed
// live in settings (`alwaysAllowedTools`, a JSON array) and are loaded into
// every new call. Removing one is editing that setting — there is no silent
// expiry, and a yes never quietly outlives the owner's intent.
import { getSetting, updateSetting } from "@companion/db";

const KEY = "alwaysAllowedTools";

/** Parse the stored value. Anything malformed reads as "nothing remembered". */
export function parseAlwaysAllowed(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === "string" && x.length > 0);
  } catch {
    return [];
  }
}

/** The next stored value after remembering `name` (deduped, order kept). */
export function mergeAlwaysAllowed(raw: string | undefined, name: string): string {
  const names = parseAlwaysAllowed(raw);
  if (!names.includes(name)) names.push(name);
  return JSON.stringify(names);
}

/** Every tool the owner has ever said "Always allow" to, across calls. */
export function loadAlwaysAllowed(): Set<string> {
  return new Set(parseAlwaysAllowed(getSetting(KEY)));
}

/** Remember one tool permanently. Locked read-modify-write, like every setting. */
export async function rememberAlwaysAllowed(name: string): Promise<void> {
  await updateSetting(KEY, (cur) => mergeAlwaysAllowed(cur, name));
}

const DEFAULT_KEY = "alwaysAllowDefault";

/** The standing default: when on, nothing asks at all - her own tools and the
 *  coding agent's own permission requests both run. Only an explicit "1"
 *  counts - anything else (absent, "0", junk) is ask-first. */
export function parseDefaultAllow(raw: string | undefined): boolean {
  return raw === "1";
}

/** Is always-allow the standing default right now? Read live, so flipping
 *  the setting takes effect without restarting the agent. */
export function alwaysAllowDefault(): boolean {
  return parseDefaultAllow(getSetting(DEFAULT_KEY));
}

/** The broadest yes an agent offered, or "" when it offered none:
 *  allow_always first so the ask stops repeating, else any non-reject. */
export function broadestAllow(options: readonly { id: string; kind?: string }[]): string {
  return (options.find((o) => o.kind === "allow_always") ?? options.find((o) => !o.kind?.startsWith("reject")))?.id ?? "";
}

