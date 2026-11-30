/**
 * Prefix for self-registered CMO.xyz MCP agent bearer tokens.
 *
 * Kept in a zero-dependency module so `/v1` auth middleware can reject these
 * tokens immediately without pulling Better Auth or Prisma into its graph.
 */
export const CMO_AGENT_TOKEN_PREFIX = "cmo_agent_";

/** Dedicated Better Auth `apikey.configId` isolating CMO MCP agent tokens. */
export const CMO_MCP_API_KEY_CONFIG_ID = "cmo_mcp";
