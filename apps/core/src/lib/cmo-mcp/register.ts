import { createHash } from "node:crypto";
import { z } from "zod";

import { isPrismaUniqueViolation } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import { getCmoCatalog } from "@/services/cmo-catalog.service";
import { startCmoPlanCheckout } from "@/services/cmo-checkout.service";
import { provisionPendingCmoProject } from "@/services/cmo-hiring.service";

import { mintCmoAgentToken } from "./auth";
import { checkCmoMcpRateLimit } from "./rate-limit";
import { cmoMcpCallbackUrl } from "./resource";

const IP_REGISTER_MAX_PER_HOUR = 5;
const EMAIL_REGISTER_MAX_PER_HOUR = 3;
const REGISTER_WINDOW_SECONDS = 3_600;

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[?::1\]?$/,
];

export const cusoRegisterInputSchema = z.object({
  ownerEmail: z.email("Provide a valid owner email address."),
  websiteUrl: z
    .string()
    .trim()
    .min(3, "Provide the business website URL.")
    .max(2048),
  planTier: z.string().trim().min(1).max(64).optional(),
  billingInterval: z.enum(["month", "year"]).optional(),
  timeZone: z.string().trim().min(1).max(100).optional(),
});

export type CusoRegisterInput = z.infer<typeof cusoRegisterInputSchema>;

export interface CusoRegisterResult {
  agentToken: string;
  tokenType: "Bearer";
  projectId: string;
  businessName: string;
  websiteUrl: string;
  planTier: string | null;
  billingInterval: "month" | "year";
  checkoutUrl: string;
  status: "awaiting_subscription";
  instructions: string;
}

export class CmoMcpRegisterError extends Error {
  constructor(
    message: string,
    readonly code:
      | "rate_limited"
      | "account_exists"
      | "invalid_input"
      | "checkout_unavailable",
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "CmoMcpRegisterError";
  }
}

export function normalizeCmoWebsiteUrl(raw: string): string {
  const trimmed = raw.trim();
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new CmoMcpRegisterError(
      "websiteUrl must be a valid public http(s) website URL.",
      "invalid_input",
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new CmoMcpRegisterError(
      "websiteUrl must use http or https.",
      "invalid_input",
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    !host.includes(".") ||
    PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(host))
  ) {
    throw new CmoMcpRegisterError(
      "websiteUrl must point to a public website domain.",
      "invalid_input",
    );
  }
  parsed.hash = "";
  return parsed.href;
}

function validateTimeZone(timeZone: string | undefined): string | undefined {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    throw new CmoMcpRegisterError(
      "timeZone must be a valid IANA time zone (for example America/New_York or Europe/Berlin).",
      "invalid_input",
    );
  }
}

function deriveOwnerName(email: string): string {
  const local = email.split("@")[0] ?? "Owner";
  const cleaned = local
    .replace(/[._+-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "Owner").slice(0, 60);
}

function hashRateLimitKey(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

async function cleanupFailedRegistration(input: {
  userId: string;
  projectId?: string;
}): Promise<void> {
  if (input.projectId) {
    const bot = await prisma.sokoBot
      .findFirst({
        where: { projectId: input.projectId },
        select: { sharedRoomId: true },
      })
      .catch(() => null);
    if (bot?.sharedRoomId) {
      await prisma.chatRoom
        .delete({ where: { id: bot.sharedRoomId } })
        .catch(() => undefined);
    }
    await prisma.project
      .delete({ where: { id: input.projectId } })
      .catch(() => undefined);
  }
  const memberships = await prisma.member
    .findMany({
      where: { userId: input.userId },
      select: { organizationId: true },
    })
    .catch(() => []);
  for (const membership of memberships) {
    await prisma.organization
      .delete({ where: { id: membership.organizationId } })
      .catch(() => undefined);
  }
  await prisma.user
    .delete({ where: { id: input.userId } })
    .catch(() => undefined);
}

/**
 * Polar-first agent self-registration (`cuso_register`, ADR 0088).
 *
 * Provisions a pending owner account, organization workspace, Project, and
 * PAUSED Cuso without running any LLM research turn, generates a direct Polar
 * checkout link pointing back to CMO MCP's confirmation page, and mints a
 * scoped `cmo_agent_...` bearer token pinned to that Project.
 */
export async function registerCusoForAgent(input: {
  args: CusoRegisterInput;
  clientIp: string;
  requestUrl: string;
  hostHeader?: string | null;
}): Promise<CusoRegisterResult> {
  const parsed = cusoRegisterInputSchema.safeParse(input.args);
  if (!parsed.success) {
    throw new CmoMcpRegisterError(
      parsed.error.issues[0]?.message ?? "Invalid registration input.",
      "invalid_input",
    );
  }

  const normalizedEmail = parsed.data.ownerEmail.trim().toLowerCase();
  const normalizedWebsiteUrl = normalizeCmoWebsiteUrl(parsed.data.websiteUrl);
  const timeZone = validateTimeZone(parsed.data.timeZone);
  const billingInterval = parsed.data.billingInterval ?? "month";

  const [ipLimit, emailLimit] = await Promise.all([
    checkCmoMcpRateLimit({
      key: `cmo_mcp:register:ip:${hashRateLimitKey(input.clientIp)}`,
      max: IP_REGISTER_MAX_PER_HOUR,
      windowSeconds: REGISTER_WINDOW_SECONDS,
    }),
    checkCmoMcpRateLimit({
      key: `cmo_mcp:register:email:${hashRateLimitKey(normalizedEmail)}`,
      max: EMAIL_REGISTER_MAX_PER_HOUR,
      windowSeconds: REGISTER_WINDOW_SECONDS,
    }),
  ]);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    const retryAfterSeconds = Math.max(
      ipLimit.retryAfterSeconds,
      emailLimit.retryAfterSeconds,
    );
    throw new CmoMcpRegisterError(
      `Too many registration attempts. Try again in ${retryAfterSeconds} seconds.`,
      "rate_limited",
      retryAfterSeconds,
    );
  }

  // Anti-takeover guard: never mint an agent token for an existing account
  // from an unauthenticated call. Existing owners connect through OAuth 2.1.
  const existingUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true },
  });
  if (existingUser) {
    throw new CmoMcpRegisterError(
      "An account with this email already exists. Connect through OAuth at this CMO.xyz MCP server so the account owner can sign in and authorize your agent.",
      "account_exists",
    );
  }

  const catalog = await getCmoCatalog().catch(() => null);
  const matchingPlans =
    catalog?.plans.filter((plan) => plan.interval === billingInterval) ?? [];
  let selectedTier: string | undefined = parsed.data.planTier;
  if (parsed.data.planTier && matchingPlans.length > 0) {
    const match = matchingPlans.find(
      (plan) => plan.tier.toLowerCase() === parsed.data.planTier?.toLowerCase(),
    );
    if (!match) {
      const available = [...new Set(matchingPlans.map((plan) => plan.tier))];
      throw new CmoMcpRegisterError(
        `Unknown planTier "${parsed.data.planTier}". Available ${billingInterval}ly tiers: ${available.join(", ")}.`,
        "invalid_input",
      );
    }
    selectedTier = match.tier;
  } else if (!selectedTier && matchingPlans.length > 0) {
    selectedTier = matchingPlans[0]?.tier;
  }

  const now = new Date();
  let createdUserId: string | undefined;
  let createdProjectId: string | undefined;
  try {
    const user = await prisma.user.create({
      data: {
        email: normalizedEmail,
        name: deriveOwnerName(normalizedEmail),
        emailVerified: false,
        termsAccepted: true,
        createdAt: now,
        updatedAt: now,
      },
      select: { id: true },
    });
    createdUserId = user.id;

    const cuso = await provisionPendingCmoProject({
      userId: user.id,
      websiteUrl: normalizedWebsiteUrl,
      timeZone,
    });
    createdProjectId = cuso.projectId;

    const doneBase = cmoMcpCallbackUrl(
      "/callbacks/polar-done",
      input.requestUrl,
      input.hostHeader,
    );
    const returnUrl = new URL(doneBase);
    returnUrl.searchParams.set("projectId", cuso.projectId);
    const backUrl = new URL(doneBase);
    backUrl.searchParams.set("projectId", cuso.projectId);
    backUrl.searchParams.set("cancelled", "1");

    const checkout = await startCmoPlanCheckout({
      userId: user.id,
      projectId: cuso.projectId,
      interval: billingInterval,
      ...(selectedTier ? { tier: selectedTier } : {}),
      returnUrl: returnUrl.href,
      backUrl: backUrl.href,
    });

    const { token } = await mintCmoAgentToken({
      userId: user.id,
      projectId: cuso.projectId,
      source: "cmo_mcp_register",
    });

    return {
      agentToken: token,
      tokenType: "Bearer",
      projectId: cuso.projectId,
      businessName: cuso.businessName,
      websiteUrl: cuso.websiteUrl,
      planTier: selectedTier ?? null,
      billingInterval,
      checkoutUrl: checkout.url,
      status: "awaiting_subscription",
      instructions: [
        "1. Save agentToken securely and send it as Authorization: Bearer <agentToken> on all subsequent requests to this CMO.xyz MCP server.",
        "2. Share checkoutUrl directly with the owner so they can subscribe via Polar. No website login is required.",
        "3. Call cuso_wait with projectId and target='subscription' to wait for payment confirmation. Once Polar confirms payment, Cuso starts Brand Brain research automatically.",
      ].join("\n"),
    };
  } catch (error) {
    if (createdUserId) {
      await cleanupFailedRegistration({
        userId: createdUserId,
        projectId: createdProjectId,
      });
    }
    if (error instanceof CmoMcpRegisterError) {
      throw error;
    }
    if (isPrismaUniqueViolation(error)) {
      throw new CmoMcpRegisterError(
        "An account with this email already exists. Connect through OAuth at this CMO.xyz MCP server so the account owner can sign in and authorize your agent.",
        "account_exists",
      );
    }
    throw new CmoMcpRegisterError(
      "Could not start CMO.xyz plan checkout right now. Please try again shortly.",
      "checkout_unavailable",
    );
  }
}
