import { Hono } from "hono";
import { cors } from "hono/cors";

import { auth } from "@/lib/auth.js";
import { handleOAuthAuthServerMetadata } from "@/lib/auth-issuer-metadata.js";
import {
  cmoMcpProtectedResourceMetadata,
  isCmoMcpHost,
  resolveCmoMcpHostHeader,
} from "@/lib/cmo-mcp/resource.js";
import { mcpProtectedResourceMetadata } from "@/lib/sokosumi-mcp/resource.js";

const app = new Hono();

// RFC 8414 path for issuer `{baseURL}/auth` (root-level; not under /auth mount).
app.get("/.well-known/oauth-authorization-server/auth", (c) =>
  handleOAuthAuthServerMetadata(c.req.raw),
);
// RFC 8414 path for path-based CMO.xyz MCP (`/mcp/cmo`) issuer `{baseURL}/auth/cmo`.
app.get("/.well-known/oauth-authorization-server/auth/cmo", (c) =>
  handleOAuthAuthServerMetadata(c.req.raw, { cmoMcp: true }),
);

// RFC 9728 metadata for Core's `/mcp` server (ADR 0076) and CMO.xyz's
// dedicated `/mcp/cmo` / `mcp.cmo.xyz` server (ADR 0088).
// Public, so browser-based MCP clients may read it from any origin.
for (const path of [
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-protected-resource/mcp/cmo",
  "/.well-known/oauth-protected-resource",
]) {
  app.use(path, cors({ allowHeaders: ["MCP-Protocol-Version"] }));
}

app.get("/.well-known/oauth-protected-resource/mcp", async (c) =>
  c.json(mcpProtectedResourceMetadata((await auth.$context).baseURL)),
);

app.get("/.well-known/oauth-protected-resource/mcp/cmo", async (c) =>
  c.json(cmoMcpProtectedResourceMetadata((await auth.$context).baseURL)),
);

app.get("/.well-known/oauth-protected-resource", async (c) => {
  const issuer = (await auth.$context).baseURL;
  if (isCmoMcpHost(resolveCmoMcpHostHeader(c.req.raw.headers))) {
    return c.json(
      cmoMcpProtectedResourceMetadata(issuer, { customHost: true }),
    );
  }
  return c.json(mcpProtectedResourceMetadata(issuer));
});

export default app;
