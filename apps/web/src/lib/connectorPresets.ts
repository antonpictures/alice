// Ready-made connectors: the address each service publishes, and how a key the
// person pastes rides along. Pure data and one builder, so it tests without
// React. A key always goes in a header or an env variable, never the URL: the
// URL is stored in mcp.json in the clear and comes back to the page, while a
// header is encrypted and write-only.

export interface ConnectorPreset {
  id: string;
  name: string;
  /** One line under the name: what its tools do. */
  blurb: string;
  /** Where to make a key. Opened in the browser, never fetched. */
  keyPage?: string;
  transport:
    | { type: "http"; url: string; /** Used when no key is pasted (its free endpoint). */ freeUrl?: string }
    | { type: "stdio"; command: string; args: string[] };
  /** How a pasted key is sent. */
  key:
    | { kind: "none" }
    | { kind: "header"; header: string; prefix?: string }
    | { kind: "env"; name: string };
  /** Its free tier works with no key at all. */
  keyless?: boolean;
  /** Says what the key buys, after "API key". */
  keyHint?: string;
}

// Checked against each service's own docs (Dec 2026). They change their
// endpoints; the custom form is the way out when one does.
export const CONNECTOR_PRESETS: readonly ConnectorPreset[] = [
  {
    id: "tavily", name: "Tavily", blurb: "Web search, extract, crawl and map.",
    keyPage: "https://app.tavily.com/home",
    transport: { type: "http", url: "https://mcp.tavily.com/mcp/" },
    key: { kind: "header", header: "Authorization", prefix: "Bearer " },
    keyless: true, keyHint: "optional: lifts the free limit",
  },
  {
    id: "parallel", name: "Parallel", blurb: "Search, fetch, decisions and cited research.",
    keyPage: "https://platform.parallel.ai",
    transport: { type: "http", url: "https://mcp.parallel.ai/mcp" },
    key: { kind: "header", header: "Authorization", prefix: "Bearer " },
    keyless: true, keyHint: "optional: unlocks research; you can also sign in from its row",
  },
  {
    id: "firecrawl", name: "Firecrawl", blurb: "Search, scrape and parse whole sites.",
    keyPage: "https://docs.firecrawl.dev/mcp-server",
    transport: { type: "http", url: "https://mcp.firecrawl.dev/v2/mcp" },
    key: { kind: "header", header: "Authorization", prefix: "Bearer " },
    keyless: true, keyHint: "optional: lifts the rate limit",
  },
  {
    id: "linkup", name: "Linkup", blurb: "Sourced facts and structured answers.",
    keyPage: "https://app.linkup.so",
    transport: { type: "http", url: "https://mcp.linkup.so/mcp" },
    key: { kind: "header", header: "Authorization", prefix: "Bearer " },
  },
  {
    id: "perplexity", name: "Perplexity", blurb: "Search, context, ask and deep research.",
    keyPage: "https://www.perplexity.ai/settings/api",
    transport: { type: "http", url: "https://api.perplexity.ai/mcp" },
    key: { kind: "header", header: "Authorization", prefix: "Bearer " },
    keyless: true, keyHint: "optional: you can also sign in from its row",
  },
  {
    id: "you", name: "You.com", blurb: "Web search, extraction and discovery.",
    keyPage: "https://you.com/platform/api-keys",
    transport: { type: "http", url: "https://api.you.com/mcp", freeUrl: "https://api.you.com/mcp?profile=free" },
    key: { kind: "header", header: "Authorization", prefix: "Bearer " },
    keyless: true, keyHint: "optional: more tools and higher limits",
  },
  {
    id: "jina", name: "Jina Reader", blurb: "Search, read a page as Markdown, rerank.",
    keyPage: "https://jina.ai",
    transport: { type: "http", url: "https://mcp.jina.ai/v1" },
    key: { kind: "header", header: "Authorization", prefix: "Bearer " },
    keyless: true, keyHint: "optional: higher rate limit",
  },
  {
    id: "string", name: "String", blurb: "Web search and fetch, Markdown out.",
    transport: { type: "http", url: "https://mcp.usestring.ai" },
    key: { kind: "none" },
  },
  {
    id: "brave", name: "Brave Search", blurb: "Independent index: web, news and local.",
    keyPage: "https://brave.com/search/api/",
    transport: { type: "stdio", command: "npx", args: ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"] },
    key: { kind: "env", name: "BRAVE_API_KEY" },
  },
];

/** What Add sends for a preset. */
export type PresetBody =
  | { url: string; name: string; headers?: Record<string, string> }
  | { json: string };

/**
 * The add request for a preset and a pasted key, or why it can't be made yet.
 * A key the service needs but nobody pasted is an error, never an empty header
 * (which would connect anonymously and look like the key was ignored).
 */
export function presetBody(p: ConnectorPreset, pasted: string): { body: PresetBody } | { error: string } {
  const key = pasted.trim();
  if (p.key.kind !== "none" && !key && !p.keyless) return { error: `Enter the ${p.name} API key.` };
  if (p.transport.type === "stdio") {
    const env = p.key.kind === "env" && key ? { [p.key.name]: key } : {};
    return { body: { json: JSON.stringify({ mcpServers: { [p.id]: { command: p.transport.command, args: p.transport.args, env } } }) } };
  }
  const headers = p.key.kind === "header" && key ? { [p.key.header]: `${p.key.prefix ?? ""}${key}` } : undefined;
  const url = !key && p.transport.freeUrl ? p.transport.freeUrl : p.transport.url;
  return { body: { url, name: p.name, ...(headers && { headers }) } };
}
