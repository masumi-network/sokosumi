import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  buildMcpStarterPrompt,
  CMO_MCP_ENDPOINT,
  CMO_MCP_GUIDE_URL,
  MCP_CLIENT_CONFIGS,
} from "./mcp-connect";

describe("mcp-connect helpers", () => {
  it("provides the canonical endpoint, guide URL, and all 5 client configs", () => {
    expect(CMO_MCP_ENDPOINT).toBe("https://mcp.cmo.xyz");
    expect(CMO_MCP_GUIDE_URL).toBe("https://www.cmo.xyz/connect");
    expect(MCP_CLIENT_CONFIGS.map((c) => c.id)).toEqual([
      "claude-code",
      "cursor",
      "claude-desktop",
      "codex",
      "other",
    ]);

    for (const config of MCP_CLIENT_CONFIGS) {
      expect(config.snippet).toContain(CMO_MCP_ENDPOINT);
      expect(cmoJargonIn(config.label)).toEqual([]);
      expect(cmoJargonIn(config.hint)).toEqual([]);
      expect(config.hint).not.toContain("\u2014");
      expect(config.hint).not.toContain("\u2013");
    }
  });

  it("builds plain-English starter prompts with or without a brand name", () => {
    const named = buildMcpStarterPrompt("  Acme  ");
    expect(named).toContain("Acme");
    expect(named).toContain("scheduled this week");
    expect(cmoJargonIn(named)).toEqual([]);

    const unnamed = buildMcpStarterPrompt(null);
    expect(unnamed).not.toContain("  ");
    expect(unnamed).toContain("Check my Cuso status");
    expect(cmoJargonIn(unnamed)).toEqual([]);
  });
});
