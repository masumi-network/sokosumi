import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import { z } from "zod";
import { isPrismaRecordNotFoundError } from "@/helpers/prisma";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { cmoPaidFor } from "@/services/cmo-billing.service";
import { type CmoCatalog, getCmoCatalog } from "@/services/cmo-catalog.service";
import { startCmoPlanCheckout } from "@/services/cmo-checkout.service";
import {
  mayHireCusoEmail,
  provisionPendingCmoProject,
} from "@/services/cmo-hiring.service";

import { mintCmoAgentToken, parseCmoAgentTokenMetadata } from "./auth";
import { buildCmoPolarDoneUrls } from "./callbacks";
import { checkCmoMcpRateLimit } from "./rate-limit";
import { CMO_MCP_API_KEY_CONFIG_ID } from "./token-prefix";

const IP_REGISTER_MAX_PER_HOUR = 5;
const EMAIL_REGISTER_MAX_PER_HOUR = 3;
const REGISTER_WINDOW_SECONDS = 3_600;

const NEUTRAL_REGISTRATION_UNAVAILABLE_MESSAGE =
  "Unable to start a new registration for this email right now. If this email already has a CMO.xyz account, connect through OAuth at this MCP server so the owner can sign in and authorize your agent. Otherwise wait for any pending checkout to finish and try again.";

const PRIVATE_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
];

function isPrivateOrReservedIpv4Octets(
  a: number,
  b: number,
  c: number,
  _d: number,
): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b, c, d] = parts as [number, number, number, number];
  return isPrivateOrReservedIpv4Octets(a, b, c, d);
}

function expandIpv6Hextets(ip: string): number[] | null {
  if (ip.includes("%")) return null;
  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (isIP(tail) !== 4) return null;
    const octets = tail.split(".").map(Number);
    if (octets.length !== 4) return null;
    const [a, b, c, d] = octets as [number, number, number, number];
    const high = ((a << 8) | b).toString(16);
    const low = ((c << 8) | d).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) {
    return null;
  }
  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right,
  ];
  if (groups.length !== 8) return null;
  const hextets: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    hextets.push(Number.parseInt(group, 16));
  }
  return hextets;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const h = expandIpv6Hextets(ip);
  if (!h) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const prefixZero5 = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
  // Unspecified (::) and loopback (::1)
  if (prefixZero5 && h5 === 0 && h6 === 0 && (h7 === 0 || h7 === 1)) {
    return true;
  }
  // IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), NAT64 (64:ff9b::/96)
  if (
    (prefixZero5 && (h5 === 0xffff || h5 === 0)) ||
    (h0 === 0x0064 &&
      h1 === 0xff9b &&
      h2 === 0 &&
      h3 === 0 &&
      h4 === 0 &&
      h5 === 0)
  ) {
    return isPrivateOrReservedIpv4Octets(
      h6 >> 8,
      h6 & 0xff,
      h7 >> 8,
      h7 & 0xff,
    );
  }
  // 6to4 (2002::/16) embedding an IPv4 address
  if (h0 === 0x2002) {
    return isPrivateOrReservedIpv4Octets(
      h1 >> 8,
      h1 & 0xff,
      h2 >> 8,
      h2 & 0xff,
    );
  }
  // ULA (fc00::/7), link-local (fe80::/10), site-local (fec0::/10), multicast (ff00::/8)
  if (
    (h0 & 0xfe00) === 0xfc00 ||
    (h0 & 0xffc0) === 0xfe80 ||
    (h0 & 0xffc0) === 0xfec0 ||
    (h0 & 0xff00) === 0xff00
  ) {
    return true;
  }
  // Discard (100::/64) and documentation (2001:db8::/32)
  if (
    (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) ||
    (h0 === 0x2001 && h1 === 0x0db8)
  ) {
    return true;
  }
  return false;
}

export interface CmoMcpPlanSummary {
  tier: string;
  name: string;
  interval: "month" | "year";
  credits: number;
  priceAmount: number;
  currency: string;
}

export function formatCmoCatalogPlans(
  catalog: CmoCatalog | null,
  interval?: "month" | "year",
): CmoMcpPlanSummary[] {
  if (!catalog) return [];
  return catalog.plans
    .filter((plan) => (interval ? plan.interval === interval : true))
    .map((plan) => ({
      tier: plan.tier,
      name: plan.name,
      interval: plan.interval,
      credits: plan.credits,
      priceAmount: plan.priceAmount,
      currency: plan.currency,
    }));
}

export const cusoRegisterInputSchema = z.object({
  ownerEmail: z
    .email("Provide a valid owner email address.")
    .describe(
      "Business owner's email address for the new CMO.xyz account and Polar billing receipt.",
    ),
  websiteUrl: z
    .string()
    .trim()
    .min(3, "Provide the business website URL.")
    .max(2048)
    .describe(
      "Public http(s) URL of the business website Cuso will research (for example https://acme.io).",
    ),
  planTier: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Optional CMO.xyz plan tier (defaults to the starter tier for the chosen billingInterval).",
    ),
  billingInterval: z
    .enum(["month", "year"])
    .optional()
    .describe(
      "Polar subscription billing cadence: 'month' (default) or 'year'.",
    ),
  timeZone: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Optional IANA time zone for Cuso's publishing calendar and routines (for example America/New_York or Europe/Berlin).",
    ),
});

export type CusoRegisterInput = z.infer<typeof cusoRegisterInputSchema>;

export interface CusoRegisterResult {
  agentToken: string;
  tokenType: "Bearer";
  tokenStatus: "pending_payment";
  tokenExpiresAt: string;
  projectId: string;
  businessName: string;
  websiteUrl: string;
  planTier: string | null;
  billingInterval: "month" | "year";
  availablePlans: CmoMcpPlanSummary[];
  checkoutUrl: string;
  status: "awaiting_subscription";
  instructions: string;
}

export class CmoMcpRegisterError extends Error {
  constructor(
    message: string,
    readonly code:
      | "rate_limited"
      | "rate_limit_unavailable"
      | "invite_required"
      | "registration_unavailable"
      | "invalid_input"
      | "checkout_unavailable"
      | "cleanup_failed",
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
  if (parsed.username || parsed.password) {
    throw new CmoMcpRegisterError(
      "websiteUrl must not contain credentials.",
      "invalid_input",
    );
  }
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.replace(/\.+$/, "");
  const ipCandidate =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const ipVersion = isIP(ipCandidate);
  const isBlocked =
    !host ||
    rawHost.includes("..") ||
    (ipVersion === 4
      ? isPrivateOrReservedIpv4(ipCandidate)
      : ipVersion === 6
        ? isPrivateOrReservedIpv6(ipCandidate)
        : !host.includes(".") ||
          host === "localhost" ||
          PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)));
  if (isBlocked) {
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

interface CreatedRegistrationIds {
  userId: string;
  organizationId?: string;
  projectId?: string;
  sharedRoomId?: string;
  apiKeyId?: string;
}

/**
 * Compensates ONLY the exact IDs created by this registration attempt.
 * Never queries `member.findMany` for the user (avoiding deletion of concurrent
 * unrelated organizations), and surfaces any non-P2025 deletion failure instead
 * of silently swallowing partial rollback errors.
 */
async function cleanupFailedRegistration(
  ids: CreatedRegistrationIds,
): Promise<{ failedSteps: string[]; firstError: unknown }> {
  const failedSteps: string[] = [];
  let firstError: unknown = null;

  const runDelete = async (step: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      if (isPrismaRecordNotFoundError(error)) {
        return;
      }
      failedSteps.push(step);
      if (firstError === null) {
        firstError = error;
      }
    }
  };

  if (ids.apiKeyId) {
    await runDelete("apikey", () =>
      prisma.apikey.delete({ where: { id: ids.apiKeyId } }),
    );
  }
  if (ids.sharedRoomId) {
    await runDelete("chatRoom", () =>
      prisma.chatRoom.delete({ where: { id: ids.sharedRoomId } }),
    );
  }
  if (ids.projectId) {
    await runDelete("project", () =>
      prisma.project.delete({ where: { id: ids.projectId } }),
    );
  }
  if (ids.organizationId) {
    await runDelete("organization", () =>
      prisma.organization.delete({ where: { id: ids.organizationId } }),
    );
  }
  await runDelete("user", () =>
    prisma.user.delete({ where: { id: ids.userId } }),
  );

  if (failedSteps.length > 0) {
    recordCoreWarning(
      { operation: "cmo_mcp_register_rollback", user: { id: ids.userId } },
      {
        message:
          "Failed to roll back all records from a failed CMO MCP registration",
        why: `Cleanup failed on step(s): ${failedSteps.join(", ")}`,
        fix: "Inspect warnings[].failure and remove any remaining pending records for this registration.",
      },
      { failure: messageSafeErrorFields(firstError) },
    );
  }

  return { failedSteps, firstError };
}

/**
 * Attempts to reclaim an expired, abandoned, unpaid pending CMO MCP
 * registration so an unauthenticated caller cannot permanently squat on a
 * victim's email address before email verification or Polar payment.
 *
 * Returns `true` ONLY when the existing user was verified to be an expired,
 * unverified, unpaid pending MCP registration and was cleanly deleted.
 */
async function tryReclaimExpiredPendingRegistration(
  userId: string,
  now: Date,
): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      emailVerified: true,
      termsAccepted: true,
      accounts: { select: { id: true }, take: 1 },
      sessions: { select: { id: true }, take: 1 },
      members: { select: { organizationId: true }, take: 2 },
    },
  });
  if (!user) return true;
  if (
    user.emailVerified ||
    user.termsAccepted ||
    user.accounts.length > 0 ||
    user.sessions.length > 0 ||
    user.members.length > 1
  ) {
    return false;
  }

  const keys = await prisma.apikey.findMany({
    where: { referenceId: user.id },
    select: { id: true, configId: true, expiresAt: true, metadata: true },
  });
  if (keys.length === 0) {
    return false;
  }

  const pendingProjectIds = new Set<string>();
  for (const key of keys) {
    if (key.configId !== CMO_MCP_API_KEY_CONFIG_ID) {
      return false;
    }
    const meta = parseCmoAgentTokenMetadata(key.metadata);
    if (!meta || meta.status !== "pending_payment") {
      return false;
    }
    if (!key.expiresAt || key.expiresAt.getTime() > now.getTime()) {
      return false;
    }
    pendingProjectIds.add(meta.projectId);
  }
  if (pendingProjectIds.size !== 1) {
    return false;
  }
  const [pendingProjectId] = [...pendingProjectIds];
  if (!pendingProjectId) return false;

  const project = await prisma.project.findUnique({
    where: { id: pendingProjectId },
    select: {
      id: true,
      workspace: { select: { organizationId: true } },
    },
  });
  const pendingOrgId = project?.workspace.organizationId ?? undefined;
  if (
    user.members.length === 1 &&
    user.members[0]?.organizationId !== pendingOrgId
  ) {
    return false;
  }

  const [subscription, paid, bot] = await Promise.all([
    prisma.polarSubscription.findFirst({
      where: { projectId: pendingProjectId },
      select: { id: true },
    }),
    cmoPaidFor(pendingProjectId, now, createNetworkScope("mainnet")).catch(
      () => ({ subscribed: true, tier: null, testerCreditsLeft: true }),
    ),
    prisma.sokoBot.findFirst({
      where: { projectId: pendingProjectId },
      select: { id: true, sharedRoomId: true },
    }),
  ]);
  if (subscription || paid.subscribed || paid.testerCreditsLeft) {
    return false;
  }

  for (const key of keys) {
    await prisma.apikey.delete({ where: { id: key.id } }).catch((error) => {
      if (!isPrismaRecordNotFoundError(error)) throw error;
    });
  }
  const cleanup = await cleanupFailedRegistration({
    userId: user.id,
    organizationId: pendingOrgId,
    projectId: project?.id,
    sharedRoomId: bot?.sharedRoomId ?? undefined,
  });
  return cleanup.failedSteps.length === 0;
}

/**
 * Polar-first agent self-registration (`cuso_register`, ADR 0088).
 *
 * Provisions a pending owner account (`emailVerified: false`, `termsAccepted: false`),
 * organization workspace, Project, and PAUSED Cuso without running any LLM
 * research turn, generates a direct Polar checkout link pointing back to CMO MCP's
 * confirmation page, and mints a short-lived `pending_payment` `cmo_agent_...`
 * token limited to checkout/status/wait until Polar confirms payment.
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
  if (ipLimit.unavailable || emailLimit.unavailable) {
    throw new CmoMcpRegisterError(
      "Registration is temporarily unavailable while rate limiting is offline. Please try again shortly.",
      "rate_limit_unavailable",
      Math.max(ipLimit.retryAfterSeconds, emailLimit.retryAfterSeconds),
    );
  }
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

  // Enforce the same invite-only / waitlist gate as web onboarding so CLI and
  // MCP callers cannot bypass the waitlist before provisioning or checkout.
  if (!(await mayHireCusoEmail(normalizedEmail))) {
    throw new CmoMcpRegisterError(
      "CMO.xyz is currently invite-only. Join the waitlist at https://www.cmo.xyz and try again once you are invited.",
      "invite_required",
    );
  }

  const now = new Date();

  // Anti-takeover & anti-enumeration guard: reclaim expired unpaid pending
  // registrations, otherwise return a neutral response without leaking
  // whether the email already belongs to an active account.
  const existingUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true },
  });
  if (existingUser) {
    const reclaimed = await tryReclaimExpiredPendingRegistration(
      existingUser.id,
      now,
    ).catch(() => false);
    if (!reclaimed) {
      throw new CmoMcpRegisterError(
        NEUTRAL_REGISTRATION_UNAVAILABLE_MESSAGE,
        "registration_unavailable",
      );
    }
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

  const createdIds: Partial<CreatedRegistrationIds> = {};
  try {
    const user = await prisma.user.create({
      data: {
        email: normalizedEmail,
        name: deriveOwnerName(normalizedEmail),
        emailVerified: false,
        termsAccepted: false,
        createdAt: now,
        updatedAt: now,
      },
      select: { id: true },
    });
    createdIds.userId = user.id;

    const provisioned = await provisionPendingCmoProject({
      userId: user.id,
      websiteUrl: normalizedWebsiteUrl,
      timeZone,
    });
    createdIds.organizationId = provisioned.organizationId;
    createdIds.projectId = provisioned.projectId;
    createdIds.sharedRoomId = provisioned.sharedRoomId ?? undefined;

    const { cuso } = provisioned;
    const { returnUrl, backUrl } = buildCmoPolarDoneUrls({
      projectId: cuso.projectId,
      requestUrl: input.requestUrl,
      hostHeader: input.hostHeader,
    });

    const checkout = await startCmoPlanCheckout({
      userId: user.id,
      projectId: cuso.projectId,
      interval: billingInterval,
      ...(selectedTier ? { tier: selectedTier } : {}),
      returnUrl,
      backUrl,
    });

    const { token, keyId, expiresAt } = await mintCmoAgentToken({
      userId: user.id,
      projectId: cuso.projectId,
      source: "cmo_mcp_register",
      status: "pending_payment",
    });
    createdIds.apiKeyId = keyId;

    return {
      agentToken: token,
      tokenType: "Bearer",
      tokenStatus: "pending_payment",
      tokenExpiresAt: expiresAt.toISOString(),
      projectId: cuso.projectId,
      businessName: cuso.businessName,
      websiteUrl: cuso.websiteUrl,
      planTier: selectedTier ?? null,
      billingInterval,
      availablePlans: formatCmoCatalogPlans(catalog, billingInterval),
      checkoutUrl: checkout.url,
      status: "awaiting_subscription",
      instructions: [
        "1. Save agentToken securely and send it as Authorization: Bearer <agentToken>. Until Polar confirms payment, this token expires in 30 minutes and can only check subscription status or generate a fresh checkout link.",
        "2. Share checkoutUrl directly with the owner so they can subscribe via Polar. No website login is required.",
        "3. Call cuso_wait with projectId and target='subscription' to wait for payment confirmation. Once Polar confirms payment, this token upgrades to active access and Cuso starts Brand Brain research automatically.",
      ].join("\n"),
    };
  } catch (error) {
    if (createdIds.userId) {
      const cleanup = await cleanupFailedRegistration({
        userId: createdIds.userId,
        organizationId: createdIds.organizationId,
        projectId: createdIds.projectId,
        sharedRoomId: createdIds.sharedRoomId,
        apiKeyId: createdIds.apiKeyId,
      });
      if (cleanup.failedSteps.length > 0) {
        throw new CmoMcpRegisterError(
          "Registration failed and could not finish rolling back all pending records. Please retry later.",
          "cleanup_failed",
        );
      }
    }
    if (error instanceof CmoMcpRegisterError) {
      throw error;
    }
    if (isPrismaUniqueViolation(error)) {
      throw new CmoMcpRegisterError(
        NEUTRAL_REGISTRATION_UNAVAILABLE_MESSAGE,
        "registration_unavailable",
      );
    }
    throw new CmoMcpRegisterError(
      "Could not start CMO.xyz plan checkout right now. Please try again shortly.",
      "checkout_unavailable",
    );
  }
}
