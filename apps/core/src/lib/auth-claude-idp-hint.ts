import { createHash } from "node:crypto";
import { isCmoMcpOnlyOAuthScope } from "@sokosumi/utils";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import {
  createAuthMiddleware,
  dispatchAuthEndpoint,
  signInSocial,
} from "better-auth/api";

import { CLAUDE_PROVIDER_ID } from "./auth-x-identity";

/*
 * Claude's connector dialog sends `idp_hint=claude` with its authorization
 * request when the person picks "Continue with Claude" (ADR 0097). Core acts
 * on it only for CMO.xyz's MCP server: the `cmo:mcp` scope and a CMO MCP
 * resource, with the Claude provider on. Then:
 *
 * - With no session, Core starts the Claude sign-in at once instead of
 *   showing the sign-in page, once per Claude request, so a failed sign-in
 *   lands on the normal page instead of looping.
 * - The consent page always shows: the hint proves nothing about who sent
 *   the request, so an earlier consent never answers it.
 *
 * Better Auth keeps the hint in the signed request it sends to the sign-in
 * and consent pages, and resumes `/oauth2/authorize` with it after any
 * sign-in. That resume goes through these hooks again.
 */

export const CLAUDE_IDP_HINT_IDENTIFIER_PREFIX = "claude-idp-hint:";

/** Claude's own request lasts 30 minutes. */
const CLAUDE_REQUEST_TTL_MS = 30 * 60 * 1000;

const AUTHORIZE_PATH = "/oauth2/authorize";

type Params = Record<string, unknown>;

function values(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** Whether Core acts on this authorization request's `idp_hint`. */
export function isClaudeIdpHintRequest(
  params: Params,
  cmoResources: readonly string[],
): boolean {
  const resources = values(params.resource);
  return (
    params.idp_hint === CLAUDE_PROVIDER_ID &&
    typeof params.scope === "string" &&
    isCmoMcpOnlyOAuthScope(params.scope) &&
    resources.length > 0 &&
    resources.every((resource) => cmoResources.includes(resource))
  );
}

function claudeIsOn(ctx: GenericEndpointContext): boolean {
  return ctx.context.socialProviders.some(
    ({ id }) => id === CLAUDE_PROVIDER_ID,
  );
}

function isRecord(value: unknown): value is Params {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Where the authorize parameters are: the body of a form POST to the
 * endpoint itself, otherwise the query (a GET, or a resume after sign-in).
 */
function authorizeParams(
  ctx: GenericEndpointContext,
): { key: "query" | "body"; params: Params } | null {
  const posted =
    ctx.method === "POST" &&
    URL.parse(ctx.request?.url ?? "")?.pathname.endsWith(AUTHORIZE_PATH);
  const key = posted ? "body" : "query";
  const params = ctx[key];
  return isRecord(params) ? { key, params } : null;
}

/**
 * Accepting consent removes `consent` from the prompt and resumes
 * `/oauth2/authorize` through every hook. Asking again there would loop.
 */
function resumesFromConsent(ctx: GenericEndpointContext): boolean {
  return (
    URL.parse(ctx.request?.url ?? "")?.pathname.endsWith("/oauth2/consent") ??
    false
  );
}

const forceConsent = (cmoResources: readonly string[]) =>
  createAuthMiddleware(async (ctx) => {
    const found = authorizeParams(ctx);
    if (
      !found ||
      !claudeIsOn(ctx) ||
      !isClaudeIdpHintRequest(found.params, cmoResources) ||
      resumesFromConsent(ctx)
    ) {
      return;
    }
    const prompt = new Set(
      (typeof found.params.prompt === "string" ? found.params.prompt : "")
        .split(" ")
        .filter(Boolean),
    );
    if (prompt.has("consent") || prompt.has("none")) return;
    prompt.add("consent");
    return {
      context: {
        [found.key]: { ...found.params, prompt: [...prompt].join(" ") },
      },
    };
  });

/** One key per Claude request, from what Claude sends with each. */
function claudeRequestKey(query: URLSearchParams): string {
  const parts = ["client_id", "redirect_uri", "state", "code_challenge"].map(
    (name) => query.get(name) ?? "",
  );
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}

/** True the first time this Claude request starts a Claude sign-in. */
async function takeClaudeRequest(
  ctx: GenericEndpointContext,
  query: URLSearchParams,
): Promise<boolean> {
  const identifier = `${CLAUDE_IDP_HINT_IDENTIFIER_PREFIX}${claudeRequestKey(query)}`;
  const adapter = ctx.context.internalAdapter;
  const taken = await adapter.findVerificationValue(identifier);
  if (taken && taken.expiresAt > new Date()) return false;
  await adapter.createVerificationValue({
    identifier,
    value: "started",
    expiresAt: new Date(Date.now() + CLAUDE_REQUEST_TTL_MS),
  });
  return true;
}

function startClaudeSignIn(loginPage: string, cmoResources: readonly string[]) {
  return createAuthMiddleware(async (ctx) => {
    // A browser navigation only: a fetch caller gets the page as JSON. The
    // provider's redirect error is another module's `APIError` class.
    const returned = ctx.context.returned;
    if (
      !isRecord(returned) ||
      returned.status !== "FOUND" ||
      !(returned.headers instanceof Headers)
    ) {
      return;
    }
    const location = URL.parse(returned.headers.get("location") ?? "");
    if (!location || `${location.origin}${location.pathname}` !== loginPage) {
      return;
    }
    const signed = location.searchParams;
    const params: Params = {
      idp_hint: signed.get("idp_hint"),
      scope: signed.get("scope"),
      resource: signed.getAll("resource"),
    };
    if (
      !claudeIsOn(ctx) ||
      !isClaudeIdpHintRequest(params, cmoResources) ||
      !(await takeClaudeRequest(ctx, signed))
    ) {
      return;
    }
    // Through every hook, as Web's own Claude button would: the OAuth
    // provider checks the signature and carries the request through Claude,
    // so the callback resumes it. A failure lands on the sign-in page.
    const started = await dispatchAuthEndpoint(signInSocial(), {
      context: ctx.context,
      method: "POST",
      headers: ctx.headers,
      body: {
        provider: CLAUDE_PROVIDER_ID,
        callbackURL: location.href,
        errorCallbackURL: location.href,
        oauth_query: signed.toString(),
      },
      asResponse: false,
      returnHeaders: true,
    });
    const answer = isRecord(started) ? started : {};
    const response = isRecord(answer.response) ? answer.response : {};
    if (typeof response.url !== "string") return;
    if (answer.headers instanceof Headers) {
      for (const cookie of answer.headers.getSetCookie()) {
        ctx.context.responseHeaders?.append("set-cookie", cookie);
      }
    }
    throw ctx.redirect(response.url);
  });
}

export function claudeIdpHint({
  loginPage,
  cmoResources,
}: {
  loginPage: string;
  cmoResources: readonly string[];
}) {
  return {
    id: "claude-idp-hint",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === AUTHORIZE_PATH,
          handler: forceConsent(cmoResources),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === AUTHORIZE_PATH,
          handler: startClaudeSignIn(loginPage, cmoResources),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
