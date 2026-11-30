import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";

import { getEnv } from "@/config/env";
import { SocialAccountChoiceRequiredError } from "@/helpers/social-account-choice";
import { requireCuso } from "@/services/cmo-cuso.service";
import { finalizeProjectSocialConnection } from "@/services/project-social-connections.service";
import { scheduleSocialAccountRefresh } from "@/services/social-account-sync";

const SOCIAL_CALLBACK_TTL_MS = 15 * 60 * 1_000;
const CALLBACK_HMAC_PURPOSE = "cmo-mcp-social-callback-v1";

const socialStateSchema = z.object({
  kind: z.literal("social_init"),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  provider: z.string().min(1),
  exp: z.number().int().positive(),
});

const socialChoiceTokenSchema = z.object({
  kind: z.literal("social_choice"),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  provider: z.string().min(1),
  connectionId: z.string().min(1),
  callbackProof: z.string().min(1).optional(),
  pendingDataToken: z.string().min(1).optional(),
  connectToken: z.string().min(1).optional(),
  exp: z.number().int().positive(),
});

export type CmoSocialCallbackState = z.infer<typeof socialStateSchema>;
type CmoSocialChoicePayload = z.infer<typeof socialChoiceTokenSchema>;

function signingKey(): Buffer {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET)
    .update(CALLBACK_HMAC_PURPOSE)
    .digest();
}

function signPayload(payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", signingKey())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyPayload<T>(
  token: string | null | undefined,
  schema: z.ZodType<T>,
  now = Date.now(),
): T | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const encoded = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const expectedSig = createHmac("sha256", signingKey())
    .update(encoded)
    .digest("base64url");
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const json = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as unknown;
    const parsed = schema.safeParse(json);
    if (!parsed.success) return null;
    const data = parsed.data as { exp?: number };
    if (typeof data.exp !== "number" || data.exp <= now) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function signCmoSocialCallbackState(
  input: Omit<CmoSocialCallbackState, "kind" | "exp">,
  now = Date.now(),
): string {
  return signPayload({
    kind: "social_init",
    ...input,
    exp: now + SOCIAL_CALLBACK_TTL_MS,
  });
}

export function verifyCmoSocialCallbackState(
  token: string | null | undefined,
  now = Date.now(),
): CmoSocialCallbackState | null {
  return verifyPayload(token, socialStateSchema, now);
}

function signSocialChoiceToken(
  input: Omit<CmoSocialChoicePayload, "kind" | "exp">,
  now = Date.now(),
): string {
  return signPayload({
    kind: "social_choice",
    ...input,
    exp: now + SOCIAL_CALLBACK_TTL_MS,
  });
}

function verifySocialChoiceToken(
  token: string | null | undefined,
  now = Date.now(),
): CmoSocialChoicePayload | null {
  return verifyPayload(token, socialChoiceTokenSchema, now);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderCallbackHtml(input: {
  title: string;
  badge: string;
  heading: string;
  message: string;
  bodyHtml?: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)} | CMO.xyz</title>
  <style>
    :root { color-scheme: light; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #fafafa;
      color: #171717;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 24px;
    }
    main {
      width: 100%;
      max-width: 440px;
      background: #ffffff;
      border: 1px solid #e5e5e5;
      border-radius: 14px;
      padding: 28px 24px;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
    }
    .badge {
      display: inline-block;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: uppercase;
      color: #404040;
      background: #f5f5f5;
      border-radius: 999px;
      padding: 4px 10px;
      margin-bottom: 14px;
    }
    h1 { font-size: 20px; line-height: 1.3; margin: 0 0 10px; }
    p { font-size: 15px; line-height: 1.5; color: #525252; margin: 0 0 16px; }
    .choice {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px;
      border: 1px solid #e5e5e5;
      border-radius: 10px;
      margin-bottom: 10px;
      cursor: pointer;
    }
    .choice strong { display: block; font-size: 14px; color: #171717; }
    .choice span { font-size: 12px; color: #737373; }
    button {
      width: 100%;
      margin-top: 8px;
      padding: 11px 16px;
      font-size: 14px;
      font-weight: 600;
      color: #ffffff;
      background: #171717;
      border: 0;
      border-radius: 10px;
      cursor: pointer;
    }
    footer {
      margin-top: 20px;
      padding-top: 14px;
      border-top: 1px solid #f0f0f0;
      font-size: 12px;
      color: #737373;
    }
  </style>
</head>
<body>
  <main>
    <div class="badge">${escapeHtml(input.badge)}</div>
    <h1>${escapeHtml(input.heading)}</h1>
    <p>${escapeHtml(input.message)}</p>
    ${input.bodyHtml ?? ""}
    <footer>CMO.xyz by Sumico, Inc.</footer>
  </main>
</body>
</html>`;
}

function htmlResponse(html: string, status: 200 | 400 | 409 | 500 = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function providerLabel(provider: string): string {
  const labels: Record<string, string> = {
    x: "X",
    linkedin: "LinkedIn",
    instagram: "Instagram",
    facebook: "Facebook",
    youtube: "YouTube",
    tiktok: "TikTok",
  };
  return labels[provider.toLowerCase()] ?? provider;
}

/**
 * Minimal zero-website browser callback endpoints for CMO.xyz MCP handoffs:
 * - `GET /callbacks/polar-done`: Polar checkout completion landing page
 * - `GET /callbacks/social`: Signed social OAuth completion callback
 * - `POST /callbacks/social/choose`: Account picker completion for multi-account logins
 */
export function createCmoMcpCallbacksRouter(): Hono {
  const callbacks = new Hono();

  callbacks.get("/polar-done", (c) => {
    const cancelled =
      c.req.query("cancelled") === "1" || c.req.query("cancelled") === "true";
    if (cancelled) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Checkout cancelled",
          badge: "CMO.xyz",
          heading: "Checkout cancelled",
          message:
            "No charge was made. Close this tab and return to your agent whenever you are ready to subscribe.",
        }),
      );
    }
    return htmlResponse(
      renderCallbackHtml({
        title: "Subscribed",
        badge: "CMO.xyz",
        heading: "Subscribed",
        message:
          "Your CMO.xyz plan is confirmed and Cuso is starting Brand Brain research now. Close this tab and return to your agent.",
      }),
    );
  });

  callbacks.get("/social", async (c) => {
    const state = verifyCmoSocialCallbackState(c.req.query("state"));
    if (!state) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Link expired",
          badge: "CMO.xyz",
          heading: "Connection link expired",
          message:
            "This connection link is invalid or has expired. Close this tab and ask your agent for a fresh connection link.",
        }),
        400,
      );
    }

    const failed =
      /fail|error|cancel/i.test(c.req.query("status") ?? "") ||
      c.req.query("error") !== undefined;
    const connectionId =
      c.req.query("connectedAccountId") ??
      c.req.query("connected_account_id") ??
      c.req.query("connectionId") ??
      c.req.query("connection");

    if (failed || !connectionId) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Connection not finished",
          badge: "CMO.xyz",
          heading: `${providerLabel(state.provider)} was not connected`,
          message:
            "The sign-in was cancelled or did not return an account. Close this tab and return to your agent to try again.",
        }),
        400,
      );
    }

    const callbackProof = c.req.query("proof") ?? undefined;
    const pendingDataToken = c.req.query("pendingDataToken") ?? undefined;
    const connectToken = c.req.query("connect_token") ?? undefined;

    try {
      const cuso = await requireCuso({
        userId: state.userId,
        projectId: state.projectId,
      });
      if (cuso.workspaceId !== state.workspaceId) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Invalid connection",
            badge: "CMO.xyz",
            heading: "Connection could not be verified",
            message:
              "This link does not match your Cuso workspace. Close this tab and ask your agent for a new link.",
          }),
          400,
        );
      }
      const connection = await finalizeProjectSocialConnection({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        userId: state.userId,
        connectionId,
        ...(callbackProof ? { callbackProof } : {}),
        ...(pendingDataToken ? { pendingDataToken } : {}),
        ...(connectToken ? { connectToken } : {}),
        offerChoice: true,
      });
      await scheduleSocialAccountRefresh({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        connectionId: connection.id,
        trigger: "connect",
      }).catch(() => undefined);

      return htmlResponse(
        renderCallbackHtml({
          title: "Connected",
          badge: "CMO.xyz",
          heading: `${providerLabel(state.provider)} connected`,
          message:
            "Your account is now connected to Cuso. Close this tab and return to your agent.",
        }),
      );
    } catch (error) {
      if (error instanceof SocialAccountChoiceRequiredError) {
        const choiceToken = signSocialChoiceToken({
          userId: state.userId,
          projectId: state.projectId,
          workspaceId: state.workspaceId,
          provider: state.provider,
          connectionId,
          ...(callbackProof ? { callbackProof } : {}),
          ...(pendingDataToken ? { pendingDataToken } : {}),
          ...(connectToken ? { connectToken } : {}),
        });
        const actionPath = new URL(c.req.url).pathname.replace(
          /\/social\/?$/,
          "/social/choose",
        );
        const optionsHtml = error.choices
          .map((choice, index) => {
            const detail = [
              choice.handle ? `@${choice.handle}` : null,
              choice.kind === "page" ? "Page" : "Profile",
            ]
              .filter(Boolean)
              .join(" · ");
            return `<label class="choice">
              <input type="radio" name="accountChoiceId" value="${escapeHtml(choice.id)}"${index === 0 ? " checked" : ""} required />
              <div>
                <strong>${escapeHtml(choice.name)}</strong>
                <span>${escapeHtml(detail)}</span>
              </div>
            </label>`;
          })
          .join("");
        const formHtml = `<form method="post" action="${escapeHtml(actionPath)}">
          <input type="hidden" name="choiceToken" value="${escapeHtml(choiceToken)}" />
          ${optionsHtml}
          <button type="submit">Connect selected account</button>
        </form>`;
        return htmlResponse(
          renderCallbackHtml({
            title: "Choose account",
            badge: "CMO.xyz",
            heading: `Choose which ${providerLabel(state.provider)} account to connect`,
            message: "Pick the account Cuso should post to.",
            bodyHtml: formHtml,
          }),
        );
      }

      return htmlResponse(
        renderCallbackHtml({
          title: "Connection failed",
          badge: "CMO.xyz",
          heading: `Could not finish connecting ${providerLabel(state.provider)}`,
          message:
            "Close this tab and ask your agent to start the connection again.",
        }),
        409,
      );
    }
  });

  callbacks.post("/social/choose", async (c) => {
    const form = await c.req.parseBody();
    const choiceToken =
      typeof form.choiceToken === "string" ? form.choiceToken : null;
    const accountChoiceId =
      typeof form.accountChoiceId === "string"
        ? form.accountChoiceId.trim()
        : "";
    const payload = verifySocialChoiceToken(choiceToken);
    if (!payload || !accountChoiceId) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Link expired",
          badge: "CMO.xyz",
          heading: "Selection expired",
          message:
            "This account picker has expired. Close this tab and ask your agent for a fresh connection link.",
        }),
        400,
      );
    }

    try {
      const cuso = await requireCuso({
        userId: payload.userId,
        projectId: payload.projectId,
      });
      if (cuso.workspaceId !== payload.workspaceId) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Invalid selection",
            badge: "CMO.xyz",
            heading: "Selection could not be verified",
            message:
              "Close this tab and ask your agent for a fresh connection link.",
          }),
          400,
        );
      }
      const connection = await finalizeProjectSocialConnection({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        userId: payload.userId,
        connectionId: payload.connectionId,
        ...(payload.callbackProof
          ? { callbackProof: payload.callbackProof }
          : {}),
        ...(payload.pendingDataToken
          ? { pendingDataToken: payload.pendingDataToken }
          : {}),
        ...(payload.connectToken ? { connectToken: payload.connectToken } : {}),
        accountChoiceId,
        offerChoice: true,
      });
      await scheduleSocialAccountRefresh({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        connectionId: connection.id,
        trigger: "connect",
      }).catch(() => undefined);

      return htmlResponse(
        renderCallbackHtml({
          title: "Connected",
          badge: "CMO.xyz",
          heading: `${providerLabel(payload.provider)} connected`,
          message:
            "Your account is now connected to Cuso. Close this tab and return to your agent.",
        }),
      );
    } catch {
      return htmlResponse(
        renderCallbackHtml({
          title: "Connection failed",
          badge: "CMO.xyz",
          heading: `Could not connect ${providerLabel(payload.provider)}`,
          message:
            "Close this tab and ask your agent to start the connection again.",
        }),
        409,
      );
    }
  });

  return callbacks;
}
