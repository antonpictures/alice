import { describe, expect, it } from "vitest";
import { CONNECTOR_PRESETS, presetBody } from "./connectorPresets";

const by = (id: string) => CONNECTOR_PRESETS.find((p) => p.id === id)!;

describe("connector presets", () => {
  it("has unique ids and a usable address for every one", () => {
    expect(new Set(CONNECTOR_PRESETS.map((p) => p.id)).size).toBe(CONNECTOR_PRESETS.length);
    for (const p of CONNECTOR_PRESETS) {
      expect(p.name).toBeTruthy();
      expect(p.blurb).toBeTruthy();
      if (p.transport.type === "http") {
        expect(URL.canParse(p.transport.url)).toBe(true);
        expect(p.transport.url.startsWith("https://")).toBe(true);
      } else {
        expect(p.transport.command).toBeTruthy();
      }
    }
  });

  it("keeps a pasted key out of the URL and in the header", () => {
    const r = presetBody(by("tavily"), "  tvly-secret ");
    expect(r).toEqual({ body: { url: "https://mcp.tavily.com/mcp/", name: "Tavily", headers: { Authorization: "Bearer tvly-secret" } } });
  });

  it("uses the free endpoint when no key is pasted, and the keyed one when it is", () => {
    expect(presetBody(by("you"), "")).toEqual({ body: { url: "https://api.you.com/mcp?profile=free", name: "You.com" } });
    expect(presetBody(by("you"), "k")).toEqual({ body: { url: "https://api.you.com/mcp", name: "You.com", headers: { Authorization: "Bearer k" } } });
  });

  it("adds a keyless server with no auth at all", () => {
    expect(presetBody(by("string"), "")).toEqual({ body: { url: "https://mcp.usestring.ai", name: "String" } });
  });

  it("builds the mcpServers block for a local server, its key as a secret env", () => {
    const r = presetBody(by("brave"), "brave-key");
    expect("body" in r && "json" in r.body).toBe(true);
    const json = JSON.parse((r as { body: { json: string } }).body.json);
    expect(json).toEqual({ mcpServers: { brave: { command: "npx", args: ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"], env: { BRAVE_API_KEY: "brave-key" } } } });
  });

  it("refuses a key a service needs when none was pasted", () => {
    expect(presetBody(by("linkup"), "  ")).toEqual({ error: "Enter the Linkup API key." });
    expect(presetBody(by("brave"), "")).toEqual({ error: "Enter the Brave Search API key." });
  });
});
