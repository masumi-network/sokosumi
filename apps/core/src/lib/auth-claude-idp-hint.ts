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
 * - Claude's request lasts 30 minutes from when Core first saw it. After
 *   that, Core sends the person to its error page instead of back to Claude.
 *
 * Better Auth keeps the hint in the signed request it sends to the sign-in
 * and consent pages, and resumes `/oauth2/authorize` with it after any
 * sign-in. That resume goes through these hooks again.
 */

export const CLAUDE_IDP_HINT_IDENTIFIER_PREFIX = "claude-idp-hint:";

/** Claude's own request lasts 30 minutes. */
const CLAUDE_REQUEST_TTL_MS = 30 * 60 * 1000;
/** The rows outlive the window, so a late request still reads as late. */
const CLAUDE_REQUEST_ROW_TTL_MS = 24 * 60 * 60 * 1000;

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

function requestPathEndsWith(ctx: GenericEndpointContext, path: string) {
  return URL.parse(ctx.request?.url ?? "")?.pathname.endsWith(path) ?? false;
}

/**
 * Where the authorize parameters are: the body of a form POST to the
 * endpoint itself, otherwise the query (a GET, or a resume after sign-in).
 */
function authorizeParams(
  ctx: GenericEndpointContext,
): { key: "query" | "body"; params: Params } | null {
  const key =
    ctx.method === "POST" && requestPathEndsWith(ctx, AUTHORIZE_PATH)
      ? "body"
      : "query";
  const params = ctx[key];
  return isRecord(params) ? { key, params } : null;
}

/** One key per Claude request, from what Claude sends with each. */
function claudeRequestKey(params: Params): string {
  const parts = ["client_id", "redirect_uri", "state", "code_challenge"].map(
    (name) => (typeof params[name] === "string" ? params[name] : ""),
  );
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}

/**
 * Reserves `step` for this Claude request: true for the first caller only,
 * atomically. The `seen` row's creation time starts Claude's 30 minutes.
 */
async function reserve(
  ctx: GenericEndpointContext,
  step: "seen" | "started",
  params: Params,
): Promise<boolean> {
  const identifier = `${CLAUDE_IDP_HINT_IDENTIFIER_PREFIX}${step}:${claudeRequestKey(params)}`;
  const adapter = ctx.context.internalAdapter;
  // The lookup spares a write; the reservation's primary key decides a race.
  if (await adapter.findVerificationValue(identifier)) return false;
  return adapter.reserveVerificationValue({
    identifier,
    value: new Date().toISOString(),
    expiresAt: new Date(Date.now() + CLAUDE_REQUEST_ROW_TTL_MS),
  });
}

async function firstSeen(
  ctx: GenericEndpointContext,
  params: Params,
): Promise<Date | null> {
  const row = await ctx.context.internalAdapter.findVerificationValue(
    `${CLAUDE_IDP_HINT_IDENTIFIER_PREFIX}seen:${claudeRequestKey(params)}`,
  );
  return row ? new Date(row.value) : null;
}

/**
 * Before `/oauth2/authorize`: refuses a Claude request older than 30
 * minutes, and asks for consent. Accepting consent removes `consent` from
 * the prompt and resumes `/oauth2/authorize` through every hook, so that
 * resume is not asked again, or the page would loop. With `prompt=none` the
 * added `consent` makes Better Auth refuse the request, never answer it
 * silently.
 */
function guardClaudeRequest(cmoResources: readonly string[]) {
  return createAuthMiddleware(async (ctx) => {
    const found = authorizeParams(ctx);
    if (
      !found ||
      !claudeIsOn(ctx) ||
      !isClaudeIdpHintRequest(found.params, cmoResources)
    ) {
      return;
    }
    if (!(await reserve(ctx, "seen", found.params))) {
      const seen = await firstSeen(ctx, found.params);
      if (seen && Date.now() - seen.getTime() > CLAUDE_REQUEST_TTL_MS) {
        const errorURL = new URL(
          ctx.context.options.onAPIError?.errorURL ??
            `${ctx.context.baseURL}/error`,
        );
        errorURL.searchParams.set("error", "claude_request_expired");
        // A resume after a fetch sign-in answers as the provider does.
        if (ctx.headers?.get("accept")?.includes("application/json")) {
          return ctx.json({ redirect: true, url: errorURL.href });
        }
        throw ctx.redirect(errorURL.href);
      }
    }
    if (requestPathEndsWith(ctx, "/oauth2/consent")) return;
    const prompt = new Set(
      (typeof found.params.prompt === "string" ? found.params.prompt : "")
        .split(" ")
        .filter(Boolean),
    );
    if (prompt.has("consent")) return;
    prompt.add("consent");
    return {
      context: {
        [found.key]: { ...found.params, prompt: [...prompt].join(" ") },
      },
    };
  });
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
      ...Object.fromEntries(signed),
      resource: signed.getAll("resource"),
    };
    if (
      !claudeIsOn(ctx) ||
      !isClaudeIdpHintRequest(params, cmoResources) ||
      !(await reserve(ctx, "started", params))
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
          handler: guardClaudeRequest(cmoResources),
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
