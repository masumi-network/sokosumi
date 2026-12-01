import { AGENT_NAME } from "./agent";

export const CMO_MCP_ENDPOINT = "https://mcp.cmo.xyz";
export const CMO_MCP_GUIDE_URL = "https://www.cmo.xyz/connect";

export type McpClientId =
  | "claude-code"
  | "cursor"
  | "claude-desktop"
  | "codex"
  | "other";

export interface McpClientConfig {
  id: McpClientId;
  label: string;
  hint: string;
  copyLabel: string;
  snippet: string;
}

export const MCP_CLIENT_CONFIGS: readonly McpClientConfig[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    hint: "Run this command in your terminal:",
    copyLabel: "Copy command",
    snippet: `claude mcp add --transport http cmo-xyz ${CMO_MCP_ENDPOINT}`,
  },
  {
    id: "cursor",
    label: "Cursor",
    hint: "Add this to .cursor/mcp.json:",
    copyLabel: "Copy config",
    snippet: JSON.stringify(
      {
        mcpServers: {
          "cmo-xyz": {
            url: CMO_MCP_ENDPOINT,
          },
        },
      },
      null,
      2,
    ),
  },
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    hint: "Add this to your MCP JSON config:",
    copyLabel: "Copy config",
    snippet: JSON.stringify(
      {
        mcpServers: {
          "cmo-xyz": {
            url: CMO_MCP_ENDPOINT,
          },
        },
      },
      null,
      2,
    ),
  },
  {
    id: "codex",
    label: "Codex",
    hint: "Run this command in your terminal:",
    copyLabel: "Copy command",
    snippet: `codex mcp add cmo-xyz --url ${CMO_MCP_ENDPOINT}`,
  },
  {
    id: "other",
    label: "Other MCP",
    hint: "Use Streamable HTTP with OAuth sign-in:",
    copyLabel: "Copy config",
    snippet: JSON.stringify(
      {
        url: CMO_MCP_ENDPOINT,
        transport: "streamable-http",
        auth: "OAuth 2.1 (cmo:mcp)",
      },
      null,
      2,
    ),
  },
];

/** Builds a starter prompt for the owner's MCP agent, tailored to their brand when present. */
export function buildMcpStarterPrompt(businessName?: string | null): string {
  const trimmed = businessName?.trim();
  if (trimmed) {
    return `Check my ${AGENT_NAME} status for ${trimmed}, show what is scheduled this week, and tell me what needs my approval.`;
  }
  return `Check my ${AGENT_NAME} status, show what is scheduled this week, and tell me what needs my approval.`;
}
