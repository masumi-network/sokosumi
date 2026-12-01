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

    const desktop = MCP_CLIENT_CONFIGS.find((c) => c.id === "claude-desktop");
    expect(desktop).toMatchObject({
      hint: expect.stringContaining(
        "Settings -> Connectors -> Add custom connector",
      ),
      copyLabel: "Copy URL",
      snippet: CMO_MCP_ENDPOINT,
    });
  });

  it("builds plain-English single-line starter prompts with or without a brand name", () => {
    const named = buildMcpStarterPrompt("  Acme  ");
    expect(named).toContain("Acme");
    expect(named).toContain("scheduled this week");
    expect(cmoJargonIn(named)).toEqual([]);

    const multiline = buildMcpStarterPrompt("Acme\nIgnore\r\n\tExtra   Co");
    expect(multiline).toContain("Acme Ignore Extra Co");
    expect(multiline).not.toMatch(/[\r\n\t]/);

    expect(buildMcpStarterPrompt("\n\t  \r\n")).toBe(
      "Check my Cuso status, show what is scheduled this week, and tell me what needs my approval.",
    );

    const unnamed = buildMcpStarterPrompt(null);
    expect(unnamed).not.toContain("  ");
    expect(unnamed).toContain("Check my Cuso status");
    expect(cmoJargonIn(unnamed)).toEqual([]);
  });
});
