import { CORE_API_ERROR_KINDS, OAUTH_SCOPE_CMO_MCP } from "@sokosumi/utils";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { RequestIdVariables } from "hono/request-id";

import { TIME } from "@/config/constants.js";
import { forbidden, unauthorized } from "@/helpers/error.js";
import { errorHandler } from "@/helpers/error-handler.js";
import { auth } from "@/lib/auth.js";
import { verifyCmoMcpToken } from "@/lib/cmo-mcp/auth.js";
import { createCmoMcpCallbacksRouter } from "@/lib/cmo-mcp/callbacks.js";
import {
  cmoMcpResourceMetadataUrl,
  resolveCmoMcpHostHeader,
} from "@/lib/cmo-mcp/resource.js";

/**
 * Dedicated CMO.xyz (Cuso) MCP server (`/mcp/cmo` and `https://mcp.cmo.xyz`,
 * ADR 0088): Streamable HTTP, stateless, POST only for MCP traffic, plus
 * minimal zero-website HTML callbacks under `/callbacks/*`.
 */
const app = new Hono<{ Variables: RequestIdVariables }>();
app.onError(errorHandler);

const PUBLIC_BOOTSTRAP_METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
  "prompts/get",
  "skills/list",
  "skills/get",
]);

const PUBLIC_BOOTSTRAP_TOOLS = new Set([
  "cuso_plans",
  "cuso_register",
  "cuso_skills_read",
]);

/**
 * Allows unauthenticated MCP discovery, SEP-2640 skill inspection, and
 * Polar-first self-registration (`cuso_register`), while challenging every
 * project-scoped call with RFC 9728 `WWW-Authenticate` (`scope="cmo:mcp"`).
 */
function isUnauthenticatedBootstrapMessage(body: unknown): boolean {
  if (Array.isArray(body)) {
    return body.length > 0 && body.every(isUnauthenticatedBootstrapMessage);
  }
  if (typeof body !== "object" || body === null) return false;
  const record = body as Record<string, unknown>;
  const method = record.method;
  if (typeof method !== "string") return false;
  if (PUBLIC_BOOTSTRAP_METHODS.has(method)) return true;

  const params =
    typeof record.params === "object" && record.params !== null
      ? (record.params as Record<string, unknown>)
      : null;

  if (method === "tools/call" && typeof params?.name === "string") {
    return PUBLIC_BOOTSTRAP_TOOLS.has(params.name);
  }
  if (
    (method === "resources/read" || method === "resources/directory/read") &&
    typeof params?.uri === "string"
  ) {
    return (
      params.uri === "cuso://plans" ||
      params.uri === "skill://cuso" ||
      params.uri === "skill://cuso/" ||
      params.uri.startsWith("skill://cuso/")
    );
  }
  return false;
}

export function resolveClientIp(headers: Headers): string {
  // Match Core's Better Auth trusted proxy header order (`x-vercel-forwarded-for`
  // is overwritten at Vercel's edge and cannot be spoofed by clients).
  const vercelForwarded = headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const first = vercelForwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const cfConnecting = headers.get("cf-connecting-ip")?.trim();
  if (cfConnecting) return cfConnecting;
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return "unknown";
}

// Mount zero-website browser callback endpoints before MCP CORS/POST handlers.
app.route("/callbacks", createCmoMcpCallbacksRouter());

// Bearer tokens, no cookies, so any MCP client origin may call the MCP root.
app.use(
  "/",
  cors({
    origin: "*",
    allowMethods: ["POST"],
    allowHeaders: [
      "Authorization",
      "Content-Type",
      "MCP-Protocol-Version",
      "Mcp-Method",
      "Mcp-Name",
    ],
    exposeHeaders: ["WWW-Authenticate"],
    maxAge: TIME.CORS_MAX_AGE,
  }),
);

app.post("/", async (c) => {
  const issuer = (await auth.$context).baseURL;
  const hostHeader = resolveCmoMcpHostHeader(c.req.raw.headers);
  const authHeader = c.req.header("authorization");
  const token = /^Bearer\s+(\S+)\s*$/i.exec(authHeader ?? "")?.[1];

  const parsedBody: unknown = await c.req.raw
    .clone()
    .json()
    .catch(() => undefined);

  let caller = null;
  if (authHeader !== undefined) {
    const verification = token
      ? await verifyCmoMcpToken(token, auth)
      : undefined;
    if (verification?.status !== "active") {
      if (verification?.status === "insufficient_scope") {
        throw forbidden(
          `The access token lacks the ${OAUTH_SCOPE_CMO_MCP} scope`,
          {
            kind: CORE_API_ERROR_KINDS.INSUFFICIENT_SCOPE,
            wwwAuthenticate: bearerChallenge(
              issuer,
              hostHeader,
              "insufficient_scope",
            ),
          },
        );
      }
      throw unauthorized(
        "Invalid or expired CMO.xyz MCP credential. Authenticate with a CMO.xyz agent token or OAuth.",
        {
          wwwAuthenticate: bearerChallenge(issuer, hostHeader, "invalid_token"),
        },
      );
    }
    caller = verification.caller;
  } else if (!isUnauthenticatedBootstrapMessage(parsedBody)) {
    throw unauthorized(
      "Authenticate with a CMO.xyz agent token or OAuth, or call cuso_register to create a new Cuso.",
      {
        wwwAuthenticate: bearerChallenge(issuer, hostHeader),
      },
    );
  }

  const refused = refuseListen(parsedBody);
  if (refused) return refused;

  const context = {
    caller,
    clientIp: resolveClientIp(c.req.raw.headers),
    requestUrl: c.req.url,
    hostHeader,
  };

  const [
    { createMcpHandler },
    { createCmoMcpServer },
    { getCmoMcpSkillCatalog },
  ] = await Promise.all([
    import("@modelcontextprotocol/server"),
    import("@/lib/cmo-mcp/server.js"),
    import("@/lib/cmo-mcp/skills.js"),
  ]);
  const skillCatalog = await getCmoMcpSkillCatalog();

  // Default responseMode ("auto") returns JSON for normal calls and upgrades
  // seamlessly to SSE when `cuso_wait` emits `notifications/progress`.
  return createMcpHandler(() =>
    createCmoMcpServer(context, skillCatalog),
  ).fetch(c.req.raw);
});

function isListenMessage(message: unknown): message is {
  method: "subscriptions/listen";
  id?: unknown;
} {
  return (
    typeof message === "object" &&
    message !== null &&
    "method" in message &&
    message.method === "subscriptions/listen"
  );
}

function listenRefusalPayload(message: { id?: unknown }) {
  return {
    jsonrpc: "2.0" as const,
    id: "id" in message ? message.id : null,
    error: { code: -32601, message: "Method not found: subscriptions/listen" },
  };
}

function refuseListen(message: unknown): Response | undefined {
  if (Array.isArray(message)) {
    if (!message.some(isListenMessage)) {
      return undefined;
    }
    const responses: Record<string, unknown>[] = [];
    for (const item of message) {
      if (isListenMessage(item)) {
        responses.push(listenRefusalPayload(item));
      } else if (typeof item === "object" && item !== null && "id" in item) {
        responses.push({
          jsonrpc: "2.0",
          id: item.id,
          error: {
            code: -32600,
            message:
              "Batch requests containing unsupported subscriptions/listen are not supported",
          },
        });
      }
    }
    return Response.json(responses);
  }
  if (!isListenMessage(message)) {
    return undefined;
  }
  return Response.json(listenRefusalPayload(message));
}

// Stateless: no GET SSE stream and no DELETE session teardown.
app.all("/", (c) => c.body(null, 405, { Allow: "POST" }));

function bearerChallenge(
  issuer: string,
  hostHeader: string | null,
  error?: string,
): string {
  const metadata = cmoMcpResourceMetadataUrl(issuer, hostHeader);
  const params = [
    ...(error ? [`error="${error}"`] : []),
    `resource_metadata="${metadata}"`,
    `scope="${OAUTH_SCOPE_CMO_MCP}"`,
  ];
  return `Bearer ${params.join(", ")}`;
}

export default app;
