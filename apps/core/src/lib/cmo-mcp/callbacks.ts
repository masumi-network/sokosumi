import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { isValidZernioCallback } from "@sokosumi/utils";
import { Hono } from "hono";
import { z } from "zod";

import { getEnv } from "@/config/env";
import { SocialAccountChoiceRequiredError } from "@/helpers/social-account-choice";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { tikTokPostSettingsSchema } from "@/schemas/social-post.schema";
import { cmoPaidFor } from "@/services/cmo-billing.service";
import {
  requireCuso,
  startCmoProductionForProject,
} from "@/services/cmo-cuso.service";
import { approveCmoDraft } from "@/services/cmo-drafts.service";
import { requireCmoStrategyFitted } from "@/services/cmo-strategy.service";
import { completeComposioCallback } from "@/services/composio-callback-completion.service";
import {
  approveMarketingStrategy,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import { finalizeProjectSocialConnection } from "@/services/project-social-connections.service";
import { scheduleSocialAccountRefresh } from "@/services/social-account-sync";

import { cmoMcpCallbackUrl } from "./resource";

const SOCIAL_CALLBACK_TTL_MS = 15 * 60 * 1_000;
const APPROVAL_LINK_TTL_MS = 15 * 60 * 1_000;
const POLAR_DONE_TTL_MS = 24 * 60 * 60 * 1_000;
const CALLBACK_HMAC_PURPOSE = "cmo-mcp-social-callback-v1";
const APPROVAL_HMAC_PURPOSE = "cmo-mcp-human-approval-v1";
const POLAR_DONE_HMAC_PURPOSE = "cmo-mcp-polar-done-v1";
const APPROVAL_VERIFICATION_PREFIX = "cmo_mcp_approval:";

const polarDoneStateSchema = z.object({
  kind: z.literal("polar_done"),
  projectId: z.string().uuid(),
  exp: z.number().int().positive(),
});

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
  zernioConnectionId: z.string().min(1).optional(),
  exp: z.number().int().positive(),
});

const approvalStrategyPayloadSchema = z.object({
  kind: z.literal("human_approval"),
  action: z.literal("approve_strategy"),
  nonce: z.string().min(16),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  strategyId: z.string().uuid(),
  strategyUpdatedAt: z.string().min(1),
  exp: z.number().int().positive(),
});

const approvalDraftPayloadSchema = z.object({
  kind: z.literal("human_approval"),
  action: z.literal("approve_draft"),
  nonce: z.string().min(16),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  postId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
  textDigest: z.string().length(64),
  tikTokSettings: tikTokPostSettingsSchema.optional(),
  exp: z.number().int().positive(),
});

const humanApprovalPayloadSchema = z.discriminatedUnion("action", [
  approvalStrategyPayloadSchema,
  approvalDraftPayloadSchema,
]);

type TikTokPostSettings = z.infer<typeof tikTokPostSettingsSchema>;

export type CmoPolarDoneState = z.infer<typeof polarDoneStateSchema>;
export type CmoSocialCallbackState = z.infer<typeof socialStateSchema>;
type CmoSocialChoicePayload = z.infer<typeof socialChoiceTokenSchema>;
export type CmoHumanApprovalPayload = z.infer<
  typeof humanApprovalPayloadSchema
>;

function signingKey(purpose: string): Buffer {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET)
    .update(purpose)
    .digest();
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function signPayload(payload: object, purpose = CALLBACK_HMAC_PURPOSE): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", signingKey(purpose))
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyPayload<T>(
  token: string | null | undefined,
  schema: z.ZodType<T>,
  now = Date.now(),
  purpose = CALLBACK_HMAC_PURPOSE,
): T | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const encoded = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const expectedSig = createHmac("sha256", signingKey(purpose))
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

export function hashDraftApprovalText(text: string): string {
  return sha256Hex(text);
}

export function signCmoPolarDoneState(
  input: Omit<CmoPolarDoneState, "kind" | "exp">,
  now = Date.now(),
): string {
  return signPayload(
    {
      kind: "polar_done",
      ...input,
      exp: now + POLAR_DONE_TTL_MS,
    },
    POLAR_DONE_HMAC_PURPOSE,
  );
}

export function verifyCmoPolarDoneState(
  token: string | null | undefined,
  now = Date.now(),
): CmoPolarDoneState | null {
  return verifyPayload(
    token,
    polarDoneStateSchema,
    now,
    POLAR_DONE_HMAC_PURPOSE,
  );
}

/**
 * Builds signed return/cancel callback URLs for Polar checkout so
 * `/callbacks/polar-done` verifies project ownership via an HMAC token rather
 * than trusting an arbitrary raw `projectId` query parameter.
 */
export function buildCmoPolarDoneUrls(input: {
  projectId: string;
  requestUrl: string;
  hostHeader?: string | null;
  now?: number;
}): { returnUrl: string; backUrl: string } {
  const state = signCmoPolarDoneState(
    { projectId: input.projectId },
    input.now,
  );
  const doneBase = cmoMcpCallbackUrl(
    "/callbacks/polar-done",
    input.requestUrl,
    input.hostHeader,
  );
  const returnUrl = new URL(doneBase);
  returnUrl.searchParams.set("state", state);
  const backUrl = new URL(doneBase);
  backUrl.searchParams.set("state", state);
  backUrl.searchParams.set("cancelled", "1");
  return { returnUrl: returnUrl.href, backUrl: backUrl.href };
}

export function signCmoSocialCallbackState(
  input: Omit<CmoSocialCallbackState, "kind" | "exp">,
  now = Date.now(),
): string {
  return signPayload(
    {
      kind: "social_init",
      ...input,
      exp: now + SOCIAL_CALLBACK_TTL_MS,
    },
    CALLBACK_HMAC_PURPOSE,
  );
}

export function verifyCmoSocialCallbackState(
  token: string | null | undefined,
  now = Date.now(),
): CmoSocialCallbackState | null {
  return verifyPayload(token, socialStateSchema, now, CALLBACK_HMAC_PURPOSE);
}

function signSocialChoiceToken(
  input: Omit<CmoSocialChoicePayload, "kind" | "exp">,
  now = Date.now(),
): string {
  return signPayload(
    {
      kind: "social_choice",
      ...input,
      exp: now + SOCIAL_CALLBACK_TTL_MS,
    },
    CALLBACK_HMAC_PURPOSE,
  );
}

function verifySocialChoiceToken(
  token: string | null | undefined,
  now = Date.now(),
): CmoSocialChoicePayload | null {
  return verifyPayload(
    token,
    socialChoiceTokenSchema,
    now,
    CALLBACK_HMAC_PURPOSE,
  );
}

export function verifyCmoHumanApprovalToken(
  token: string | null | undefined,
  now = Date.now(),
): CmoHumanApprovalPayload | null {
  return verifyPayload(
    token,
    humanApprovalPayloadSchema,
    now,
    APPROVAL_HMAC_PURPOSE,
  );
}

export type CreateCmoApprovalLinkInput =
  | {
      action: "approve_strategy";
      userId: string;
      projectId: string;
      workspaceId: string;
      strategyId: string;
      strategyUpdatedAt: string;
      requestUrl: string;
      hostHeader: string | null;
    }
  | {
      action: "approve_draft";
      userId: string;
      projectId: string;
      workspaceId: string;
      postId: string;
      expectedRevision: number;
      text: string;
      tikTokSettings?: TikTokPostSettings;
      requestUrl: string;
      hostHeader: string | null;
    };

/**
 * Mints a single-use, short-lived, HMAC-signed human approval link bound to an
 * exact project, action, and target version/revision (ADR 0077 / ADR 0088).
 *
 * Persists a single-use nonce in `verification` (zero DB migration) so `POST
 * /callbacks/approve` can atomically consume the link exactly once across
 * stateless serverless instances.
 */
export async function createCmoHumanApprovalLink(
  input: CreateCmoApprovalLinkInput,
  now = Date.now(),
): Promise<{ approvalUrl: string; token: string; expiresAt: string }> {
  const nonce = randomBytes(24).toString("base64url");
  const exp = now + APPROVAL_LINK_TTL_MS;
  const payload: CmoHumanApprovalPayload =
    input.action === "approve_strategy"
      ? {
          kind: "human_approval",
          action: "approve_strategy",
          nonce,
          userId: input.userId,
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          strategyId: input.strategyId,
          strategyUpdatedAt: input.strategyUpdatedAt,
          exp,
        }
      : {
          kind: "human_approval",
          action: "approve_draft",
          nonce,
          userId: input.userId,
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          postId: input.postId,
          expectedRevision: input.expectedRevision,
          textDigest: hashDraftApprovalText(input.text),
          ...(input.tikTokSettings
            ? { tikTokSettings: input.tikTokSettings }
            : {}),
          exp,
        };

  const token = signPayload(payload, APPROVAL_HMAC_PURPOSE);
  const nowDate = new Date(now);
  const expiresAtDate = new Date(exp);
  await prisma.verification.create({
    data: {
      identifier: `${APPROVAL_VERIFICATION_PREFIX}${nonce}`,
      value: sha256Hex(token),
      expiresAt: expiresAtDate,
      createdAt: nowDate,
      updatedAt: nowDate,
    },
  });

  const base = cmoMcpCallbackUrl(
    "/callbacks/approve",
    input.requestUrl,
    input.hostHeader,
  );
  const url = new URL(base);
  url.searchParams.set("token", token);
  return {
    approvalUrl: url.href,
    token,
    expiresAt: expiresAtDate.toISOString(),
  };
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
      max-width: 480px;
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
    .preview {
      background: #f8f8f8;
      border: 1px solid #e5e5e5;
      border-radius: 10px;
      padding: 12px 14px;
      margin: 0 0 16px;
      font-size: 14px;
      line-height: 1.5;
      color: #262626;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .meta {
      font-size: 12px;
      color: #737373;
      margin: 0 0 12px;
    }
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
      "Referrer-Policy": "no-referrer",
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
 * - `GET /callbacks/polar-done`: Honest Polar checkout completion landing page
 * - `GET /callbacks/approve` + `POST /callbacks/approve`: Single-use signed human approval confirmation (ADR 0077)
 * - `GET /callbacks/social`: Signed social OAuth completion callback (Composio redemption + Zernio)
 * - `POST /callbacks/social/choose`: Account picker completion for multi-account logins
 */
export function createCmoMcpCallbacksRouter(): Hono {
  const callbacks = new Hono();

  callbacks.get("/polar-done", async (c) => {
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

    const state = verifyCmoPolarDoneState(c.req.query("state"));
    const paid = state
      ? await cmoPaidFor(
          state.projectId,
          new Date(),
          createNetworkScope("mainnet"),
        ).catch(() => null)
      : null;

    if (paid?.subscribed || paid?.testerCreditsLeft) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Subscription active",
          badge: "CMO.xyz",
          heading: "Subscription active",
          message:
            "Your CMO.xyz plan is active. Close this tab and return to your agent to follow Cuso's progress.",
        }),
      );
    }

    return htmlResponse(
      renderCallbackHtml({
        title: "Payment received",
        badge: "CMO.xyz",
        heading: "Payment received, activating now",
        message:
          "Checkout finished and Polar is confirming your subscription. Close this tab and let your agent wait for confirmation.",
      }),
    );
  });

  // Read-only preview for human approval (never mutates on GET so link
  // previewers and scanners cannot trigger strategy or draft approvals).
  callbacks.get("/approve", async (c) => {
    const token = c.req.query("token");
    const payload = verifyCmoHumanApprovalToken(token);
    if (!token || !payload) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval link expired",
          badge: "CMO.xyz",
          heading: "Approval link expired or invalid",
          message:
            "This approval link is invalid or has expired. Close this tab and ask your agent for a fresh approval link.",
        }),
        400,
      );
    }

    const pendingRecord = await prisma.verification.findFirst({
      where: {
        identifier: `${APPROVAL_VERIFICATION_PREFIX}${payload.nonce}`,
        value: sha256Hex(token),
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (!pendingRecord) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval already used",
          badge: "CMO.xyz",
          heading: "Approval link already used or expired",
          message:
            "This single-use link is no longer active. Close this tab and ask your agent if you still need to approve.",
        }),
        409,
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
            title: "Invalid approval",
            badge: "CMO.xyz",
            heading: "Approval link could not be verified",
            message:
              "This link does not match your Cuso workspace. Close this tab and ask your agent for a new link.",
          }),
          400,
        );
      }

      const actionPath = new URL(c.req.url).pathname;

      if (payload.action === "approve_strategy") {
        const strategy = await prisma.marketingStrategy.findFirst({
          where: { id: payload.strategyId, projectId: cuso.projectId },
          select: { id: true, plan: true, updatedAt: true, approvedAt: true },
        });
        if (
          !strategy ||
          strategy.updatedAt.toISOString() !== payload.strategyUpdatedAt
        ) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Strategy changed",
              badge: "CMO.xyz",
              heading: "Strategy changed since this link was created",
              message:
                "A newer revision exists. Close this tab and ask your agent to review the latest strategy and create a fresh approval link.",
            }),
            409,
          );
        }
        if (strategy.approvedAt) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Strategy already approved",
              badge: "CMO.xyz",
              heading: "Strategy already approved",
              message:
                "This marketing strategy version was already approved. Close this tab and return to your agent to follow production.",
            }),
            409,
          );
        }
        const plan = parseMarketingPlan(strategy.plan);
        const calendarCount = plan?.calendar.length ?? 0;
        const summaryLines = [
          `Business: ${cuso.businessName}`,
          `Strategy ID: ${strategy.id}`,
          plan?.idea?.sentence ? `Summary: ${plan.idea.sentence}` : null,
          `Planned calendar entries: ${calendarCount}`,
        ]
          .filter(Boolean)
          .join("\n");

        const formHtml = `<div class="preview">${escapeHtml(summaryLines)}</div>
          <form method="post" action="${escapeHtml(actionPath)}">
            <input type="hidden" name="token" value="${escapeHtml(token)}" />
            <button type="submit">Approve strategy and start production</button>
          </form>`;
        return htmlResponse(
          renderCallbackHtml({
            title: "Approve strategy",
            badge: "CMO.xyz Approval",
            heading: `Approve ${cuso.businessName} strategy`,
            message:
              "Confirm that Cuso should lock in this exact 4-week marketing strategy and begin monthly content production.",
            bodyHtml: formHtml,
          }),
        );
      }

      const post = await prisma.socialPost.findFirst({
        where: { id: payload.postId, projectId: cuso.projectId },
        select: {
          id: true,
          provider: true,
          status: true,
          revision: true,
          text: true,
          scheduledAt: true,
        },
      });
      if (
        !post ||
        post.status !== "NEEDS_APPROVAL" ||
        post.revision !== payload.expectedRevision ||
        hashDraftApprovalText(post.text) !== payload.textDigest
      ) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Draft changed",
            badge: "CMO.xyz",
            heading: "Draft changed since this link was created",
            message:
              "The post text or revision changed, or it is no longer waiting for approval. Close this tab and ask your agent for a fresh approval link.",
          }),
          409,
        );
      }

      const scheduleNote = post.scheduledAt
        ? `Scheduled for ${post.scheduledAt.toISOString()}`
        : "Scheduled at next open slot";
      const formHtml = `<div class="meta">${escapeHtml(`${providerLabel(post.provider)} · Revision ${post.revision} · ${scheduleNote}`)}</div>
        <div class="preview">${escapeHtml(post.text)}</div>
        <form method="post" action="${escapeHtml(actionPath)}">
          <input type="hidden" name="token" value="${escapeHtml(token)}" />
          <button type="submit">Approve and schedule post</button>
        </form>`;
      return htmlResponse(
        renderCallbackHtml({
          title: "Approve post",
          badge: "CMO.xyz Approval",
          heading: `Approve ${providerLabel(post.provider)} post for ${cuso.businessName}`,
          message:
            "Review the exact copy below before scheduling it to publish.",
          bodyHtml: formHtml,
        }),
      );
    } catch {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval unavailable",
          badge: "CMO.xyz",
          heading: "Could not load approval details",
          message:
            "Close this tab and ask your agent to verify the item and create a new approval link.",
        }),
        409,
      );
    }
  });

  // Single-use POST confirmation: atomically consumes the verification nonce
  // and executes the exact bound strategy or draft approval.
  callbacks.post("/approve", async (c) => {
    const form = await c.req.parseBody();
    const token = typeof form.token === "string" ? form.token : null;
    const payload = verifyCmoHumanApprovalToken(token);
    if (!token || !payload) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval link expired",
          badge: "CMO.xyz",
          heading: "Approval link expired or invalid",
          message:
            "This approval link is invalid or has expired. Close this tab and ask your agent for a fresh link.",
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
            title: "Invalid approval",
            badge: "CMO.xyz",
            heading: "Approval could not be verified",
            message:
              "This link does not match your Cuso workspace. Close this tab and ask your agent for a new link.",
          }),
          400,
        );
      }

      // Verify live target matches the signed fingerprint BEFORE consuming.
      if (payload.action === "approve_strategy") {
        const strategy = await prisma.marketingStrategy.findFirst({
          where: { id: payload.strategyId, projectId: cuso.projectId },
          select: { id: true, updatedAt: true, approvedAt: true },
        });
        if (
          !strategy ||
          strategy.updatedAt.toISOString() !== payload.strategyUpdatedAt
        ) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Strategy changed",
              badge: "CMO.xyz",
              heading: "Strategy changed before approval",
              message:
                "The strategy was updated after this link was issued. Close this tab and ask your agent for a fresh approval link.",
            }),
            409,
          );
        }
        if (strategy.approvedAt) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Strategy already approved",
              badge: "CMO.xyz",
              heading: "Strategy already approved",
              message:
                "This marketing strategy version was already approved. Close this tab and return to your agent to follow production.",
            }),
            409,
          );
        }
      } else {
        const post = await prisma.socialPost.findFirst({
          where: { id: payload.postId, projectId: cuso.projectId },
          select: { id: true, status: true, revision: true, text: true },
        });
        if (
          !post ||
          post.status !== "NEEDS_APPROVAL" ||
          post.revision !== payload.expectedRevision ||
          hashDraftApprovalText(post.text) !== payload.textDigest
        ) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Draft changed",
              badge: "CMO.xyz",
              heading: "Draft changed before approval",
              message:
                "The post changed or is no longer awaiting approval. Close this tab and ask your agent for a fresh approval link.",
            }),
            409,
          );
        }
      }

      // Atomically consume single-use nonce so replay / double-click cannot run twice.
      const consumed = await prisma.verification.deleteMany({
        where: {
          identifier: `${APPROVAL_VERIFICATION_PREFIX}${payload.nonce}`,
          value: sha256Hex(token),
          expiresAt: { gt: new Date() },
        },
      });
      if (consumed.count !== 1) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Approval already used",
            badge: "CMO.xyz",
            heading: "Approval link already used or expired",
            message:
              "This single-use approval link has already been used or expired. Close this tab and return to your agent.",
          }),
          409,
        );
      }

      if (payload.action === "approve_strategy") {
        await requireCmoStrategyFitted(cuso, payload.strategyId);
        await approveMarketingStrategy({
          userId: payload.userId,
          projectId: cuso.projectId,
          workspaceId: cuso.workspaceId,
          strategyId: payload.strategyId,
        });
        await startCmoProductionForProject(cuso.projectId);
        return htmlResponse(
          renderCallbackHtml({
            title: "Strategy approved",
            badge: "CMO.xyz",
            heading: "Strategy approved",
            message:
              "Your 4-week marketing strategy is approved and Cuso is starting monthly production now. Close this tab and return to your agent.",
          }),
        );
      }

      await approveCmoDraft({
        userId: payload.userId,
        projectId: cuso.projectId,
        postId: payload.postId,
        revision: payload.expectedRevision,
        ...(payload.tikTokSettings
          ? { tikTokSettings: payload.tikTokSettings }
          : {}),
      });
      return htmlResponse(
        renderCallbackHtml({
          title: "Post approved",
          badge: "CMO.xyz",
          heading: "Post approved",
          message:
            "The post has been approved and scheduled to publish. Close this tab and return to your agent.",
        }),
      );
    } catch {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval failed",
          badge: "CMO.xyz",
          heading: "Could not complete approval",
          message:
            "Close this tab and ask your agent to inspect the current status and issue a fresh approval link if needed.",
        }),
        409,
      );
    }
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
    // A Zernio sign-in waiting for a pick also carries Zernio's own `connectionId`.
    const ownZernioConnection = c.req.query("connection");
    const connectionId = ownZernioConnection?.startsWith("zernio:")
      ? ownZernioConnection
      : (c.req.query("connectedAccountId") ??
        c.req.query("connected_account_id") ??
        c.req.query("connectionId") ??
        ownZernioConnection);

    if (
      failed ||
      !connectionId ||
      (connectionId.startsWith("zernio:") &&
        ((state.provider !== "linkedin" && state.provider !== "tiktok") ||
          (c.req.query("connected") !== undefined &&
            c.req.query("connected") !== state.provider) ||
          !isValidZernioCallback(new URL(c.req.url).searchParams)))
    ) {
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

    const isZernio = connectionId.startsWith("zernio:");
    const sessionUri =
      c.req.query("session_uri") ?? c.req.query("sessionUri") ?? undefined;
    const callbackProof = isZernio ? c.req.query("proof") : undefined;
    // Zernio names its connection only when the sign-in waits for a pick.
    // Hosted selections can also include it on completion.
    const zernioConnectionId = isZernio
      ? (c.req.query("connectionId") ?? undefined)
      : undefined;

    if (!isZernio && !sessionUri) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Connection incomplete",
          badge: "CMO.xyz",
          heading: `${providerLabel(state.provider)} callback was incomplete`,
          message:
            "The provider callback did not include a session reference. Close this tab and ask your agent for a fresh connection link.",
        }),
        400,
      );
    }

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

      if (!isZernio && sessionUri) {
        await completeComposioCallback({
          connectionId,
          sessionUri,
          userId: state.userId,
        });
      }

      const connection = await finalizeProjectSocialConnection({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        userId: state.userId,
        connectionId,
        ...(callbackProof ? { callbackProof } : {}),
        ...(zernioConnectionId ? { zernioConnectionId } : {}),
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
          ...(zernioConnectionId ? { zernioConnectionId } : {}),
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
        ...(payload.zernioConnectionId
          ? { zernioConnectionId: payload.zernioConnectionId }
          : {}),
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
