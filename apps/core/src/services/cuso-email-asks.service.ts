import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import {
  CMO_SOKO_BOT_VERSION_IDS,
  cmoWriteOwnerEmailInputSchema,
  cmoWritesRecoveryEmails,
  getSokoBotVersion,
} from "@sokosumi/soko-bot";
import {
  CMO_CHANNELS,
  CMO_RECOVERY_STAGES,
  type CmoRecoveryStage,
  type CusoRecoveryStage,
  OAUTH_SCOPE_CMO_MCP,
} from "@sokosumi/utils";
import { z } from "zod";
import { sendEmail, startInboxThread } from "@/clients/email.client";
import { getBetterAuthPublicBaseUrl, getEnv } from "@/config/env";
import { CMO_MCP_API_KEY_CONFIG_ID } from "@/lib/cmo-mcp/token-prefix";
import {
  type CusoEmailConfig,
  cmoEmailFrom,
  cusoEmailConfig,
} from "@/lib/cuso-email/config";
import { claimAskEmail, releaseAskEmail } from "@/lib/cuso-email/limits";
import {
  checkOwnerEmail,
  type OwnerEmailDraft,
} from "@/lib/cuso-email/owner-email";
import {
  CMO_RECOVERY_DELAYS_MS,
  CMO_RECOVERY_EMAIL_EVENT,
  CMO_RECOVERY_IDLE_MS,
  CMO_RECOVERY_LAUNCH_AT,
  CMO_RECOVERY_TURN_PREFIX,
  type CmoRecoveryExclusion,
  type CmoRecoveryState,
  cmoRecoveryEmailDue,
  cmoRecoveryStepStart,
  cmoSignupRecoveryState,
  isCmoRecoveryDaytime,
} from "@/lib/cuso-email/recovery";
import {
  signCmoRecoveryUnsubscribeToken,
  verifyCmoRecoveryUnsubscribeToken,
} from "@/lib/cuso-email/unsubscribe-token";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isEvalCusoProject } from "@/lib/evals/eval-guard";
import {
  createCoreLogger,
  emitCoreWarning,
  tryUseLiveLogger,
} from "@/lib/evlog";
import { getRedisClient } from "@/lib/redis";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type { StartSokoBotTurnInput } from "@/lib/soko-bot/turn-start";
import {
  brandBrainPromise,
  parseBrandBrain,
} from "@/services/brand-brain.service";
import {
  CUSO_BOT_WHERE,
  type CusoListItem,
  type CusoTarget,
  cmoBusinessNameFromUrl,
  listCusosForUser,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { cmoDraftsWhere } from "@/services/cmo-drafts.service";
import { mayHireCuso } from "@/services/cmo-hiring.service";
import {
  approvedMarketingStrategy,
  mayApproveMarketingStrategy,
  newestMarketingStrategy,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";

/**
 * Cuso's "Needs you" asks by email (SOKD-706, ADR 0093 decision 6). A member
 * who turned them on in CMO's Settings gets each open ask once, as an email
 * that starts a thread in Cuso's Resend Inbox: its row is ROUTED to that
 * Cuso, so a reply goes through the inbound path like any email to him, and
 * tells Core the thread (ADR 0094). Off by default, and nothing is sent while
 * the email channel is off.
 */

/** What an ask is about, as its email says it. */
type AskSubject = { kind: "strategy" } | { kind: "drafts"; count: number };

interface CusoAsk {
  /** Names what the ask is about, so each goes to a member once. */
  key: string;
  subject: AskSubject;
  /** Only the members who may approve the strategy get it. */
  approversOnly: boolean;
}

/** Where each ask is done in CMO. */
const ASK_PATH: Record<AskSubject["kind"], string> = {
  strategy: "/strategy",
  drafts: "/calendar",
};

/** Cuso makes posts over several minutes: the batch is asked about once. */
const DRAFTS_SETTLE_MS = 20 * 60_000;
/** A send that keeps failing (a dead address) stops being retried. */
const ASK_RETRY_MS = 24 * 3_600_000;
/** Enough to say how many posts wait. */
const DRAFTS_COUNTED = 100;

/**
 * What the Cuso waits on a member for now: a strategy he said is ready that
 * nobody approved, and the posts he made that wait for an OK. The posts are
 * one ask until the oldest of them is handled, so new posts beside it send
 * nothing new.
 */
async function openCusoAsks(cuso: CusoListItem, now: Date): Promise<CusoAsk[]> {
  const [bot, strategy, drafts] = await Promise.all([
    prisma.sokoBot.findUnique({
      where: { id: cuso.sokoBotId },
      select: { sharedRoomId: true },
    }),
    newestMarketingStrategy(cuso.projectId),
    prisma.socialPost.findMany({
      where: cmoDraftsWhere(cuso.projectId),
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: DRAFTS_COUNTED,
      select: { id: true, createdAt: true },
    }),
  ]);
  const asks: CusoAsk[] = [];
  if (strategy && !strategy.approvedAt && bot?.sharedRoomId) {
    const { cmoStrategyAnnouncedReady } = await import(
      "@/services/cmo-strategy.service"
    );
    if (await cmoStrategyAnnouncedReady(bot.sharedRoomId, strategy.id))
      asks.push({
        key: `strategy:${strategy.id}`,
        subject: { kind: "strategy" },
        approversOnly: true,
      });
  }
  const [oldest] = drafts;
  const newest = drafts.at(-1);
  if (
    oldest &&
    newest &&
    now.getTime() - newest.createdAt.getTime() >= DRAFTS_SETTLE_MS
  )
    asks.push({
      key: `drafts:${oldest.id}`,
      subject: { kind: "drafts", count: drafts.length },
      approversOnly: false,
    });
  return asks;
}

/** As for approving the strategy in CMO (ADR 0061, ADR 0073). */
async function mayApprove(userId: string, cuso: CusoListItem) {
  const project = await prisma.project.findUnique({
    where: { id: cuso.projectId },
    select: {
      testCopyOfProjectId: true,
      workspace: { select: { id: true, userId: true, organizationId: true } },
    },
  });
  if (!project) return false;
  return mayApproveMarketingStrategy(
    userId,
    project.workspace,
    prisma,
    project.testCopyOfProjectId === null ? undefined : cuso.projectId,
  );
}

type AskOutcome = "sent" | "already" | "capped";

/**
 * Emails one ask to one member, once: the unique `(userId, askKey)` row comes
 * first, made only after the day's cap allows it. A row whose send failed is
 * sent again on later sweeps for a day, with the same Resend idempotency keys
 * and without taking another of the day's asks. Throws when Resend refuses.
 */
async function emailAsk(input: {
  ask: CusoAsk;
  cuso: CusoListItem;
  userId: string;
  to: string;
  config: CusoEmailConfig;
  now: Date;
}): Promise<AskOutcome> {
  const { ask, cuso, userId, config } = input;
  const existing = await prisma.cusoEmailThread.findUnique({
    where: { userId_askKey: { userId, askKey: ask.key } },
    select: { id: true, createdAt: true, askEmailId: true },
  });
  if (
    existing &&
    (existing.askEmailId !== null ||
      input.now.getTime() - existing.createdAt.getTime() > ASK_RETRY_MS)
  )
    return "already";

  const appUrl = new URL(ASK_PATH[ask.subject.kind], getEnv().CMO_APP_BASE_URL);
  appUrl.searchParams.set("project", cuso.projectId);
  const { renderCusoAskEmail } = await import("@sokosumi/email");
  const rendered = await renderCusoAskEmail({
    ...ask.subject,
    appUrl: appUrl.toString(),
    business: cuso.businessName,
  });

  let threadId = existing?.id;
  if (!threadId) {
    if (!(await claimAskEmail(userId))) return "capped";
    try {
      ({ id: threadId } = await prisma.cusoEmailThread.create({
        data: {
          resendInboxId: config.inboxId,
          userId,
          sokoBotId: cuso.sokoBotId,
          state: "ROUTED",
          askKey: ask.key,
        },
        select: { id: true },
      }));
    } catch (error) {
      // Another sweep made it first and sends it.
      if (isPrismaUniqueViolation(error)) return "already";
      throw error;
    }
  }

  const { id } = await startInboxThread({
    inboxId: config.inboxId,
    to: input.to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    headers: {
      "Auto-Submitted": "auto-generated",
      "X-Auto-Response-Suppress": "OOF, AutoReply",
    },
    idempotencyKey: `cuso-ask:${threadId}`,
  });
  await prisma.cusoEmailThread.update({
    where: { id: threadId },
    data: { askEmailId: id },
  });
  return "sent";
}

export interface CusoEmailAsksResult {
  sent: number;
  /** Asks the daily cap, or Redis being down, held back for a later sweep. */
  capped: number;
  failed: number;
}

/**
 * Emails every open ask to the members who opted in. Runs on the Cuso email
 * sync; a member who left the business, or whose email is not confirmed (a
 * reply from it would be refused), gets nothing.
 */
export async function sendCusoEmailAsks(
  options: { shouldContinue?: () => boolean; now?: Date } = {},
): Promise<CusoEmailAsksResult> {
  const result: CusoEmailAsksResult = { sent: 0, capped: 0, failed: 0 };
  const config = cusoEmailConfig(getEnv());
  if (!config) return result;
  const now = options.now ?? new Date();
  const optIns = await prisma.cusoEmailAskOptIn.findMany({
    orderBy: [{ createdAt: "asc" }, { userId: "asc" }, { sokoBotId: "asc" }],
    select: {
      userId: true,
      sokoBotId: true,
      user: {
        select: {
          email: true,
          emailVerified: true,
          cmoRecoveryEmailsOptIn: true,
        },
      },
    },
  });
  const asksByCuso = new Map<string, Promise<CusoAsk[]>>();
  for (const optIn of optIns) {
    if (options.shouldContinue && !options.shouldContinue()) break;
    if (!optIn.user.emailVerified) continue;
    const cuso = (await listCusosForUser(optIn.userId)).find(
      (candidate) => candidate.sokoBotId === optIn.sokoBotId,
    );
    if (!cuso) continue;
    let asks = asksByCuso.get(cuso.sokoBotId);
    if (!asks) {
      asks = openCusoAsks(cuso, now);
      asksByCuso.set(cuso.sokoBotId, asks);
    }
    const open = await asks;
    const approver =
      open.some((ask) => ask.approversOnly) &&
      (await mayApprove(optIn.userId, cuso));
    // Recovery email C replaces "strategy ready" for the hirer: never both,
    // and never neither (a C its own rules hold back leaves the ask).
    const recoveryReplacesStrategy =
      open.some((ask) => ask.subject.kind === "strategy") &&
      (await recoveryWaitsAtStrategy(optIn.userId, optIn.user, cuso, now));
    for (const ask of open) {
      if (ask.approversOnly && !approver) continue;
      if (ask.subject.kind === "strategy" && recoveryReplacesStrategy) continue;
      try {
        const outcome = await emailAsk({
          ask,
          cuso,
          userId: optIn.userId,
          to: optIn.user.email,
          config,
          now,
        });
        if (outcome === "sent") result.sent += 1;
        if (outcome === "capped") result.capped += 1;
      } catch (error) {
        result.failed += 1;
        emitCoreWarning(
          {
            operation: "cuso_email_ask",
            cusoEmail: { sokoBotId: cuso.sokoBotId, askKind: ask.subject.kind },
          },
          {
            message: "Could not email one of Cuso's asks",
            why: "Making its thread or sending it through Resend failed",
            fix: "Later Cuso email syncs send it again for a day while the ask is open.",
          },
          { failure: messageSafeErrorFields(error) },
        );
      }
    }
  }
  return result;
}

/** A member's emails from one Cuso, and whether CMO offers the choice. */
export interface CusoEmailAsks {
  /** The email channel is on, so the asks can be sent. */
  available: boolean;
  enabled: boolean;
  /** Reminders about unfinished hiring steps; the person's, on by default. */
  recoveryEmails: boolean;
}

export async function readCusoEmailAsks(
  userId: string,
  sokoBotId: string,
): Promise<CusoEmailAsks> {
  const [row, person] = await Promise.all([
    prisma.cusoEmailAskOptIn.findUnique({
      where: { userId_sokoBotId: { userId, sokoBotId } },
      select: { userId: true },
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { cmoRecoveryEmailsOptIn: true },
    }),
  ]);
  return {
    available: cusoEmailConfig(getEnv()) !== null,
    enabled: row !== null,
    recoveryEmails: person?.cmoRecoveryEmailsOptIn ?? true,
  };
}

/**
 * Turns a member's asks by email from this Cuso on or off, and their
 * recovery emails, which hold for every Cuso they hired.
 */
export async function setCusoEmailAsks(
  target: CusoTarget,
  choice: { enabled?: boolean; recoveryEmails?: boolean },
): Promise<{ enabled: boolean; recoveryEmails: boolean }> {
  const { sokoBotId } = await requireCuso(target);
  const { userId } = target;
  if (choice.enabled === true) {
    await prisma.cusoEmailAskOptIn.upsert({
      where: { userId_sokoBotId: { userId, sokoBotId } },
      create: { userId, sokoBotId },
      update: {},
    });
  } else if (choice.enabled === false) {
    await prisma.cusoEmailAskOptIn.deleteMany({
      where: { userId, sokoBotId },
    });
  }
  if (choice.recoveryEmails !== undefined) {
    await prisma.user.update({
      where: { id: userId },
      data: { cmoRecoveryEmailsOptIn: choice.recoveryEmails },
      select: { id: true },
    });
  }
  const { enabled, recoveryEmails } = await readCusoEmailAsks(
    userId,
    sokoBotId,
  );
  return { enabled, recoveryEmails };
}

// ---------------------------------------------------------------------------
// Recovery emails (docs/features/cmo-recovery-emails.md, phase 1: C, D, E).
// A founder whose hiring stopped at a step gets a few emails from Cuso. On
// by default for the person who hired him; the decider in
// `lib/cuso-email/recovery.ts` holds every timing rule.
// ---------------------------------------------------------------------------

/** What each stage's email must say, and an example subject (intent only). */
const RECOVERY_BRIEFS: Record<
  CusoRecoveryStage,
  {
    step: string;
    mustSay: string;
    /** What the step's last email says instead, when it differs. */
    lastMustSay?: string;
    button: string;
    example: string;
  }
> = {
  b: {
    step: "you read their website and wrote their Brand Brain, and it waits for them to check it",
    mustSay:
      "what you found on their site: what they promise, who buys, and how many competitors you found; at most one open question; the strategy comes next once they check it",
    button: "opens the Brand Brain to check",
    example: "I read {business}. Is this you?",
  },
  c: {
    step: "the marketing strategy you wrote waits for their approval",
    mustSay:
      "the strategy in one sentence; nothing goes out until they approve it",
    button: "opens the strategy to approve",
    example: "Your marketing strategy for {business} is ready",
  },
  d: {
    step: "the strategy is approved, and the month starts once they choose a plan",
    mustSay: "choosing a plan starts the month",
    lastMustSay:
      "choosing a plan starts the month; ask plainly what stopped them, and say a reply to this email reaches you",
    button: "opens the plans to choose from",
    example: "Your first month is ready to make",
  },
  e: {
    step: "the plan is paid, and the posts wait for a social account to go out on",
    mustSay: "the posts are written and wait for one sign-in to a network",
    button: "opens the accounts to connect",
    example: "12 posts are waiting for LinkedIn",
  },
  f: {
    step: "you are hired and their posts go out, but they have not opened CMO in two weeks or more",
    mustSay:
      "what went out in the last two weeks and what worked best; what needs them only when the facts' needsYou names something, and nothing to do when it is null",
    button: "opens CMO, where they see everything",
    example: "What I did for {business} in the last two weeks",
  },
};

/** The brief Core writes with a recovery turn, as its runtime event. */
const recoveryBriefSchema = z.object({
  threadId: z.uuid(),
  userId: z.string().min(1),
  stage: z.enum(CMO_RECOVERY_STAGES).exclude(["a"]),
  number: z.number().int().min(1),
  stepStartId: z.string().min(1),
  facts: z.record(z.string(), z.unknown()),
});
export type CmoRecoveryBrief = z.infer<typeof recoveryBriefSchema>;

interface RecoveryCuso {
  sokoBotId: string;
  projectId: string;
  workspaceId: string;
  sharedRoomId: string | null;
  timeZone: string;
  websiteUrl: string;
  archived: boolean;
  testCopy: boolean;
  /** `savedAt` is when the essentials were last saved: null while unshown. */
  brandBrain: { id: string; savedAt: Date | null; confirmed: boolean } | null;
  /** The person who hired him: F reads when they last opened CMO. */
  hirerId: string;
}

/** What the recovery emails read of the person who hired Cuso. */
const RECOVERY_PERSON_SELECT = {
  email: true,
  emailVerified: true,
  cmoRecoveryEmailsOptIn: true,
} as const;

interface RecoveryPerson {
  email: string;
  emailVerified: boolean;
  cmoRecoveryEmailsOptIn: boolean;
}

/**
 * The Cusos `userId` hired, archived ones too, in organizations they are
 * still in. Only versions that write recovery emails, never an eval lane's.
 */
async function hirerCusos(
  userId: string,
  sokoBotId?: string,
): Promise<RecoveryCuso[]> {
  const bots = await prisma.sokoBot.findMany({
    where: {
      ...CUSO_BOT_WHERE,
      deletedAt: null,
      createdByUserId: userId,
      ...(sokoBotId ? { id: sokoBotId } : {}),
      project: {
        workspace: { organization: { members: { some: { userId } } } },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      versionId: true,
      sharedRoomId: true,
      ingestTimezone: true,
      archivedAt: true,
      project: {
        select: {
          id: true,
          workspaceId: true,
          websiteUrl: true,
          testCopyOfProjectId: true,
          brandBrain: {
            select: { id: true, updatedAt: true, confirmedAt: true },
          },
        },
      },
    },
  });
  const cusos: RecoveryCuso[] = [];
  for (const bot of bots) {
    if (!bot.project) continue;
    if (!cmoWritesRecoveryEmails(getSokoBotVersion(bot.versionId ?? "")))
      continue;
    if (await isEvalCusoProject(bot.project.id)) continue;
    cusos.push({
      sokoBotId: bot.id,
      projectId: bot.project.id,
      workspaceId: bot.project.workspaceId,
      sharedRoomId: bot.sharedRoomId,
      timeZone: bot.ingestTimezone,
      websiteUrl: bot.project.websiteUrl ?? "",
      archived: bot.archivedAt !== null,
      testCopy: bot.project.testCopyOfProjectId !== null,
      brandBrain: bot.project.brandBrain
        ? {
            id: bot.project.brandBrain.id,
            savedAt: bot.project.brandBrain.updatedAt,
            confirmed: bot.project.brandBrain.confirmedAt !== null,
          }
        : null,
      hirerId: userId,
    });
  }
  return cusos;
}

/**
 * The step a Cuso waits at, read as `cmoOnboardingStep` reads it, and when
 * it started. Null for a step with no recovery email in this phase.
 */
async function readRecoveryStep(
  cuso: RecoveryCuso,
  now: Date,
): Promise<{
  stage: CusoRecoveryStage;
  stepStartedAt: Date;
  stepStartId: string;
  paused: boolean;
  postsOut?: number;
  lastMcpUse?: { id: string; at: Date } | null;
} | null> {
  const [approved, newest] = await Promise.all([
    approvedMarketingStrategy(cuso.projectId),
    newestMarketingStrategy(cuso.projectId),
  ]);
  if (!approved) {
    // Before approval the step is the Brand Brain until it is confirmed;
    // approval itself never needs it (`cmoOnboardingStep`).
    const brain = cuso.brandBrain;
    if (!brain?.confirmed) {
      // Research finished when the essentials were saved: CMO shows it
      // then. A later save moves the clock, never the key.
      if (!brain?.savedAt) return null;
      return {
        stage: "b",
        stepStartedAt: brain.savedAt,
        stepStartId: brain.id,
        paused: false,
      };
    }
    if (!newest || newest.approvedAt || !cuso.sharedRoomId) return null;
    const { cmoStrategyAnnouncedReady } = await import(
      "@/services/cmo-strategy.service"
    );
    if (!(await cmoStrategyAnnouncedReady(cuso.sharedRoomId, newest.id)))
      return null;
    return {
      stage: "c",
      stepStartedAt: newest.createdAt,
      stepStartId: newest.id,
      paused: false,
    };
  }
  const approvedAt = approved.approvedAt ?? approved.createdAt;
  const scope = createNetworkScope("mainnet");
  const { readCmoBillingAndPaid } = await import(
    "@/services/cmo-billing.service"
  );
  const { billing, paid } = await readCmoBillingAndPaid(
    cuso.projectId,
    now,
    scope,
  );
  if (billing.status === null && !billing.hasTesterCredits) {
    // A subscription that ended (churned, or a failed payment) is no
    // checkout: Polar's emails cover it (decision 8).
    const everSubscribed = await scope.sharedDb.polarSubscription.findFirst({
      where: { projectId: cuso.projectId },
      select: { id: true },
    });
    if (everSubscribed) return null;
    return {
      stage: "d",
      stepStartedAt: approvedAt,
      stepStartId: approved.id,
      paused: false,
    };
  }
  // Once a network was connected hiring is over (`cmoOnboardingStep`).
  const connections = await prisma.projectSocialConnection.count({
    where: { projectId: cuso.projectId },
  });
  const subscription = await scope.sharedDb.polarSubscription.findFirst({
    where: { projectId: cuso.projectId, endedAt: null },
    select: { id: true, createdAt: true },
  });
  // Nothing pays for his turn (a failed payment, or Tester credits used
  // up): it would be refused, so no email is due. Polar emails about a
  // failed payment, Cuso does not.
  const paused = !paid.subscribed && !paid.testerCreditsLeft;
  const planStart = subscription ?? { id: approved.id, createdAt: approvedAt };
  if (connections > 0) {
    // Hired: F, while he runs. Unpaid, nothing is read: no visits, no Results.
    if (paused) return null;
    const idle = await readIdleStep(cuso, planStart, now);
    return idle && { ...idle, paused: false };
  }
  return {
    stage: "e",
    stepStartedAt: planStart.createdAt,
    stepStartId: planStart.id,
    paused,
  };
}

/**
 * When the hirer last opened CMO: the newest access token CMO's client holds
 * for them. CMO renews one only on a visit, at most two hours after the last
 * (`accessTokenExpiresIn`); a revoked one still marks the visit.
 */
function lastCmoVisit(userId: string, clientId: string) {
  return prisma.oauthAccessToken.findFirst({
    where: { userId, clientId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, createdAt: true },
  });
}

/**
 * When the hirer last used Cuso through a CMO MCP client. OAuth clients get
 * 15-minute access tokens that Core never stores, so this reads the refresh
 * token they rotate on coming back; agent tokens (`cmo_agent_`) stamp their
 * `lastRequest` on use.
 */
async function lastCmoMcpUse(
  userId: string,
): Promise<{ id: string; at: Date } | null> {
  const [refresh, agentKey] = await Promise.all([
    prisma.oauthRefreshToken.findFirst({
      where: { userId, scopes: { has: OAUTH_SCOPE_CMO_MCP } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, createdAt: true },
    }),
    prisma.apikey.findFirst({
      where: {
        configId: CMO_MCP_API_KEY_CONFIG_ID,
        referenceId: userId,
        lastRequest: { not: null },
      },
      orderBy: { lastRequest: "desc" },
      select: { id: true, lastRequest: true },
    }),
  ]);
  const uses = [
    ...(refresh ? [{ id: refresh.id, at: refresh.createdAt }] : []),
    ...(agentKey?.lastRequest
      ? [
          {
            id: `${agentKey.id}@${agentKey.lastRequest.getTime()}`,
            at: agentKey.lastRequest,
          },
        ]
      : []),
  ];
  return uses.sort((a, b) => b.at.getTime() - a.at.getTime())[0] ?? null;
}

function postsOutWhere(projectId: string, now: Date) {
  return {
    projectId,
    status: "PUBLISHED",
    publishedAt: {
      gte: new Date(now.getTime() - CMO_RECOVERY_IDLE_MS),
      lte: now,
    },
  } as const;
}

/**
 * F's step starts at the hirer's last CMO visit, or at the plan's start when
 * that came later or they never opened CMO; the decider moves it to their
 * last MCP use when that came later still. Posts out are counted only once
 * two weeks passed, when F can be due. Without CMO's client id there is no
 * visit to read, so no F.
 */
async function readIdleStep(
  cuso: RecoveryCuso,
  planStart: { id: string; createdAt: Date },
  now: Date,
): Promise<{
  stage: "f";
  stepStartedAt: Date;
  stepStartId: string;
  lastMcpUse: { id: string; at: Date } | null;
  postsOut?: number;
} | null> {
  const clientId = getEnv().CMO_OAUTH_CLIENT_ID;
  if (!clientId) return null;
  const [visit, lastMcpUse] = await Promise.all([
    lastCmoVisit(cuso.hirerId, clientId),
    lastCmoMcpUse(cuso.hirerId),
  ]);
  const start =
    visit && visit.createdAt > planStart.createdAt ? visit : planStart;
  const step = {
    stage: "f" as const,
    stepStartedAt: start.createdAt,
    stepStartId: start.id,
    lastMcpUse,
  };
  const { stepStartedAt } = cmoRecoveryStepStart(step);
  if (now.getTime() - stepStartedAt.getTime() < CMO_RECOVERY_IDLE_MS)
    return step;
  const postsOut = await prisma.socialPost.count({
    where: postsOutWhere(cuso.projectId, now),
  });
  return { ...step, postsOut };
}

/** The decider's view of one Cuso; steps of excluded Cusos are not read. */
async function recoveryState(
  cuso: RecoveryCuso,
  person: RecoveryPerson,
  now: Date,
): Promise<CmoRecoveryState> {
  const exclusion: CmoRecoveryExclusion | null = cuso.archived
    ? "archived"
    : cuso.testCopy
      ? "test_copy"
      : !person.emailVerified
        ? "unverified_email"
        : !person.cmoRecoveryEmailsOptIn
          ? "turned_off"
          : null;
  const base = {
    sokoBotId: cuso.sokoBotId,
    timeZone: cuso.timeZone,
    stage: null,
    stepStartedAt: now,
    stepStartId: "",
    exclusion,
  };
  if (exclusion) return base;
  const step = await readRecoveryStep(cuso, now);
  if (!step) return base;
  return {
    ...base,
    stage: step.stage,
    stepStartedAt: step.stepStartedAt,
    stepStartId: step.stepStartId,
    exclusion: step.paused ? "paused_for_payment" : null,
    ...(step.postsOut !== undefined ? { postsOut: step.postsOut } : {}),
    ...(step.lastMcpUse !== undefined ? { lastMcpUse: step.lastMcpUse } : {}),
  };
}

/** The hirer's recovery emails cover this Cuso's strategy step (stage C). */
async function recoveryWaitsAtStrategy(
  userId: string,
  person: RecoveryPerson,
  cuso: CusoListItem,
  now: Date,
): Promise<boolean> {
  if (!person.cmoRecoveryEmailsOptIn) return false;
  const [hired] = await hirerCusos(userId, cuso.sokoBotId);
  if (!hired) return false;
  const state = await recoveryState(hired, person, now);
  // A strategy announced before launch gets no C, so it keeps the ask.
  return (
    state.stage === "c" &&
    state.exclusion === null &&
    state.stepStartedAt >= CMO_RECOVERY_LAUNCH_AT
  );
}

function channelName(key: string): string {
  return CMO_CHANNELS[key as keyof typeof CMO_CHANNELS]?.name ?? key;
}

function isSocialChannel(key: string): boolean {
  return CMO_CHANNELS[key as keyof typeof CMO_CHANNELS]?.group === "social";
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** A calendar date carries no zone, so it is read at noon UTC. */
const DUE_DAY = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

/** "Thursday 18 December" for a calendar date (YYYY-MM-DD). */
function dueDay(date: string): string {
  return DUE_DAY.format(new Date(`${date}T12:00:00Z`));
}

/** The facts Cuso writes from, per stage; every number he may use is here. */
async function recoveryFacts(
  cuso: RecoveryCuso,
  stage: CusoRecoveryStage,
  now: Date,
): Promise<Record<string, unknown>> {
  if (stage === "f") return idleFacts(cuso, now);
  const business = cmoBusinessNameFromUrl(cuso.websiteUrl);
  if (stage === "b") return brandBrainFacts(cuso, business);
  const strategy =
    stage === "c"
      ? await newestMarketingStrategy(cuso.projectId)
      : await approvedMarketingStrategy(cuso.projectId);
  const plan = strategy ? parseMarketingPlan(strategy.plan) : null;
  if (!plan) return { business };
  if (stage === "c")
    return {
      business,
      strategy: clip(plan.summary, 300),
      postsPerNetwork: plan.channels
        .filter((channel) => isSocialChannel(channel.channel))
        .map((channel) => ({
          network: channelName(channel.channel),
          cadence: channel.cadence,
        })),
      goals: plan.goals,
    };
  const pieces = plan.calendar
    .filter((entry) => entry.status !== "skipped")
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  if (stage === "d")
    return {
      business,
      networks: plan.channels
        .filter((channel) => isSocialChannel(channel.channel))
        .map((channel) => channelName(channel.channel)),
      cadence: plan.channels.map((channel) => ({
        channel: channelName(channel.channel),
        cadence: channel.cadence,
      })),
      firstPieces: pieces.slice(0, 3).map((entry) => entry.title),
    };
  const today = now.toISOString().slice(0, 10);
  const waiting = new Map<string, string[]>();
  for (const entry of pieces) {
    if (!isSocialChannel(entry.channel) || entry.date < today) continue;
    waiting.set(entry.channel, [
      ...(waiting.get(entry.channel) ?? []),
      entry.date,
    ]);
  }
  const [top] = [...waiting.entries()].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
  );
  if (!top) return { business };
  return {
    business,
    network: channelName(top[0]),
    waitingPosts: top[1].length,
    firstDue: dueDay(top[1][0] ?? today),
  };
}

/**
 * F's facts: the posts out in the last two weeks, the best of them as the
 * Results page ranks them (with the demand numbers it ranks by), and the first thing in "Needs you" Cuso can name
 * (posts to approve, then posts that didn't go out), or null. "Out of
 * credits" never shows: the Project's credits pay for this turn.
 */
async function idleFacts(
  cuso: RecoveryCuso,
  now: Date,
): Promise<Record<string, unknown>> {
  const since = new Date(now.getTime() - CMO_RECOVERY_IDLE_MS);
  const { getCmoResults } = await import("@/services/cmo-results.service");
  const [postsOut, results, toApprove, notSent] = await Promise.all([
    prisma.socialPost.count({ where: postsOutWhere(cuso.projectId, now) }),
    getCmoResults({ userId: cuso.hirerId, projectId: cuso.projectId }, now),
    prisma.socialPost.count({ where: cmoDraftsWhere(cuso.projectId) }),
    prisma.socialPost.count({
      where: {
        projectId: cuso.projectId,
        status: { in: ["FAILED", "MISSED"] },
        scheduledAt: { gte: since, lte: now },
      },
    }),
  ]);
  const best = (results.social.posts ?? results.social.topPosts).find(
    (post) => new Date(post.publishedAt) >= since,
  );
  return {
    business: cmoBusinessNameFromUrl(cuso.websiteUrl),
    postsOut,
    bestPost: best
      ? Object.fromEntries(
          Object.entries({
            title: clip(best.title, 120),
            network: channelName(best.provider),
            // Results ranks by these first, so Cuso can say why it won.
            revenue: best.revenue,
            currency: best.revenue == null ? undefined : best.currency,
            orders: best.orders,
            qualifiedLeads: best.qualifiedLeads,
            signups: best.signups,
            leads: best.leads,
            clicks: best.clicks,
            views: best.views,
            reactions: best.reactions,
          }).filter(([, value]) => value != null),
        )
      : null,
    needsYou:
      toApprove > 0
        ? { postsToApprove: toApprove }
        : notSent > 0
          ? { postsNotSent: notSent }
          : null,
  };
}

/**
 * B's facts: what Cuso found on the site, from the Brand Brain shown. The
 * business is the site's host already, with no scheme the check refuses.
 */
async function brandBrainFacts(
  cuso: RecoveryCuso,
  business: string,
): Promise<Record<string, unknown>> {
  const stored = await prisma.brandBrain.findUnique({
    where: { projectId: cuso.projectId },
    select: { body: true },
  });
  const brain = parseBrandBrain(stored?.body);
  if (!brain) return { business };
  const promise = brandBrainPromise(brain);
  const buyer = brain.reveal?.buyers?.[0]?.role ?? brain.audience[0];
  return {
    business,
    ...(promise ? { promise: clip(promise, 200) } : {}),
    ...(buyer ? { buyer: clip(buyer, 120) } : {}),
    competitors: brain.competitors.length,
    openQuestions: brain.questions
      .filter((question) => !question.answer)
      .slice(0, 3)
      .map((question) => question.question),
  };
}

/** The subjects already sent for this step, so a later email takes another angle. */
async function earlierRecoverySubjects(
  userId: string,
  stage: CusoRecoveryStage,
  stepStartId: string,
): Promise<string[]> {
  const threads = await prisma.cusoEmailThread.findMany({
    where: {
      userId,
      askKey: { startsWith: `recovery:${stage}:`, endsWith: `:${stepStartId}` },
      askEmailId: { not: null },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  if (threads.length === 0) return [];
  const turns = await prisma.sokoBotTurn.findMany({
    where: {
      clientTurnId: {
        in: threads.map(({ id }) => `${CMO_RECOVERY_TURN_PREFIX}${id}`),
      },
    },
    select: { id: true },
  });
  const calls = await prisma.sokoBotToolCall.findMany({
    where: {
      turnId: { in: turns.map(({ id }) => id) },
      capability: "write_owner_email",
      status: "COMPLETED",
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { input: true },
  });
  return calls.flatMap((call) => {
    const parsed = cmoWriteOwnerEmailInputSchema.safeParse(call.input);
    return parsed.success ? [parsed.data.subject] : [];
  });
}

/** The turn's message: what to write, from the brief. */
function recoveryMessage(
  brief: CmoRecoveryBrief,
  earlierSubjects: readonly string[],
): string {
  const text = RECOVERY_BRIEFS[brief.stage];
  const total = CMO_RECOVERY_DELAYS_MS[brief.stage].length;
  const business =
    typeof brief.facts.business === "string" ? brief.facts.business : "";
  return [
    `Write recovery email ${brief.number} of ${total} to the founder who hired you for ${business}, with write_owner_email.`,
    `The step that waits: ${text.step}.`,
    `Must say: ${(brief.number === total && text.lastMustSay) || text.mustSay}.`,
    `The button Core adds under your words ${text.button}.`,
    `Example subject (intent only, never copy it): ${text.example.replace("{business}", business)}`,
    earlierSubjects.length
      ? `Earlier emails for this step had these subjects; take another angle: ${earlierSubjects.map((subject) => `"${subject}"`).join(", ")}.`
      : "This is the first email for this step.",
    `Facts: ${JSON.stringify(brief.facts)}`,
  ].join("\n");
}

/** What a recovery turn starts with, here and in the evals. */
export function cmoRecoveryTurn(
  brief: CmoRecoveryBrief,
  earlierSubjects: readonly string[],
): Pick<
  StartSokoBotTurnInput,
  | "message"
  | "source"
  | "presetRoute"
  | "cmoRecoveryEmail"
  | "initialRuntimeEvents"
> {
  return {
    message: recoveryMessage(brief, earlierSubjects),
    // No chat message carries it: EVENT answers in Cuso's shared room.
    source: "EVENT",
    presetRoute: {
      route: "DIRECT_RESPONSE",
      reason: "CMO recovery email: write one email to the founder.",
      sandbox: false,
      capabilities: ["write_owner_email"],
    },
    cmoRecoveryEmail: true,
    initialRuntimeEvents: [{ type: CMO_RECOVERY_EMAIL_EVENT, data: brief }],
  };
}

function logRecovery(fields: {
  stage: CmoRecoveryStage;
  number: number;
  projectId?: string;
  /** None for stage A: no Cuso yet. */
  sokoBotId?: string;
  outcome: "sent" | "dropped";
  reason?: string;
}): void {
  // Written by write_owner_email: on its request's event while it is live.
  const live = tryUseLiveLogger();
  if (live) {
    live.set({ cusoEmailRecovery: fields });
    return;
  }
  const log = createCoreLogger({ operation: "cuso_email_recovery" });
  log.set({ cusoEmailRecovery: fields });
  log.emit();
}

type RecoveryOutcome = "started" | "capped" | "already" | "none";

/** Claims and starts the one recovery email due for this person, if any. */
async function recoverHirer(
  userId: string,
  config: CusoEmailConfig,
  now: Date,
): Promise<RecoveryOutcome> {
  const person = await prisma.user.findUnique({
    where: { id: userId },
    select: RECOVERY_PERSON_SELECT,
  });
  if (!person) return "none";
  const cusos = await hirerCusos(userId);
  // Nothing goes out at night: skip the step reads until one Cuso's morning.
  if (!cusos.some((cuso) => isCmoRecoveryDaytime(now, cuso.timeZone)))
    return "none";
  const states: CmoRecoveryState[] = [];
  for (const cuso of cusos) states.push(await recoveryState(cuso, person, now));
  const sent = await prisma.cusoEmailThread.findMany({
    where: { userId, askKey: { startsWith: "recovery:" } },
    select: { askKey: true, createdAt: true },
  });
  const due = cmoRecoveryEmailDue(
    states,
    sent.flatMap(({ askKey, createdAt }) =>
      askKey ? [{ askKey, createdAt }] : [],
    ),
    now,
  );
  const cuso = due && cusos.find((c) => c.sokoBotId === due.sokoBotId);
  const state = due && states.find((s) => s.sokoBotId === due.sokoBotId);
  // Stage A has no Cuso, so it never matches one here.
  if (!due || due.stage === "a" || !cuso || !state) return "none";
  if (!(await claimAskEmail(userId))) return "capped";
  const { sokoBotControlPlane } = await import(
    "@/services/soko-bot-control-plane.service"
  );

  let threadId: string;
  try {
    ({ id: threadId } = await prisma.cusoEmailThread.create({
      data: {
        resendInboxId: config.inboxId,
        userId,
        sokoBotId: cuso.sokoBotId,
        state: "ROUTED",
        askKey: due.askKey,
      },
      select: { id: true },
    }));
  } catch (error) {
    await releaseAskEmail(userId);
    // Another sweep claimed it first.
    if (isPrismaUniqueViolation(error)) return "already";
    throw error;
  }
  // F's step may start at the hirer's last MCP use (the decider's input).
  const { stepStartId } = cmoRecoveryStepStart(state);
  try {
    const brief: CmoRecoveryBrief = {
      threadId,
      userId,
      stage: due.stage,
      number: due.number,
      stepStartId,
      facts: await recoveryFacts(cuso, due.stage, now),
    };
    const earlier = await earlierRecoverySubjects(
      userId,
      due.stage,
      stepStartId,
    );
    await sokoBotControlPlane.startTurn({
      network: "mainnet",
      userId,
      workspaceId: cuso.workspaceId,
      sokoBotId: cuso.sokoBotId,
      clientTurnId: `${CMO_RECOVERY_TURN_PREFIX}${threadId}`,
      ...cmoRecoveryTurn(brief, earlier),
    });
  } catch (error) {
    // Not started (Cuso busy, out of credits): a later sweep claims it
    // again, so neither the row nor the day's ask stays taken.
    await prisma.cusoEmailThread
      .delete({ where: { id: threadId } })
      .catch(() => undefined);
    await releaseAskEmail(userId);
    throw error;
  }
  return "started";
}

export interface CusoRecoveryEmailsResult {
  /** Turns started, each writing one email. */
  started: number;
  /** Due emails the daily ask cap, or Redis being down, held back. */
  capped: number;
  failed: number;
}

/**
 * Starts the recovery email due for each person who hired a Cuso, at most
 * one a person a run. Runs on the Cuso email sync, after the asks. The
 * order turns from run to run, so a run cut at the deadline never keeps
 * the same people waiting.
 */
export async function sendCusoRecoveryEmails(options: {
  shouldContinue: () => boolean;
  now?: Date;
}): Promise<CusoRecoveryEmailsResult> {
  const result: CusoRecoveryEmailsResult = { started: 0, capped: 0, failed: 0 };
  const config = cusoEmailConfig(getEnv());
  if (!config) return result;
  const now = options.now ?? new Date();
  const rows = await prisma.sokoBot.findMany({
    where: {
      ...CUSO_BOT_WHERE,
      versionId: { in: RECOVERY_VERSION_IDS },
      deletedAt: null,
      createdByUserId: { not: null },
    },
    distinct: ["createdByUserId"],
    orderBy: { createdByUserId: "asc" },
    select: { createdByUserId: true },
  });
  const hirers = rows.flatMap(({ createdByUserId }) =>
    createdByUserId ? [createdByUserId] : [],
  );
  // A run cut by the deadline leaves the rest for the next run, which starts
  // with the first person this one did not reach.
  const cursor = await readRecoveryCursor();
  const start = Math.max(
    0,
    cursor ? hirers.findIndex((userId) => userId >= cursor) : 0,
  );
  const order = [...hirers.slice(start), ...hirers.slice(0, start)];
  let next: string | null = null;
  for (const userId of order) {
    if (!options.shouldContinue()) {
      next = userId;
      break;
    }
    try {
      const outcome = await recoverHirer(userId, config, now);
      if (outcome === "started") result.started += 1;
      if (outcome === "capped") result.capped += 1;
    } catch (error) {
      result.failed += 1;
      emitCoreWarning(
        { operation: "cuso_email_recovery", cusoEmail: { userId } },
        {
          message: "Could not start a recovery email",
          why: "Reading the Cuso's step or starting his turn failed",
          fix: "A later Cuso email sync tries again while the email is due.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }
  await writeRecoveryCursor(next);
  return result;
}

/** The Cuso versions that write recovery emails. */
const RECOVERY_VERSION_IDS = CMO_SOKO_BOT_VERSION_IDS.filter((id) =>
  cmoWritesRecoveryEmails(getSokoBotVersion(id)),
);

/** The first hirer the last cut run did not reach. */
const RECOVERY_CURSOR_KEY = "cuso-email:recovery:next-hirer";

/** Without Redis no email is claimed either, so starting over is fine. */
async function readRecoveryCursor(): Promise<string | null> {
  try {
    return (await getRedisClient()?.get(RECOVERY_CURSOR_KEY)) ?? null;
  } catch {
    return null;
  }
}

async function writeRecoveryCursor(next: string | null): Promise<void> {
  try {
    const redis = getRedisClient();
    if (!redis) return;
    if (next) await redis.set(RECOVERY_CURSOR_KEY, next, "EX", 86_400);
    else await redis.del(RECOVERY_CURSOR_KEY);
  } catch {
    // The next run starts from the first hirer: slower, never wrong.
  }
}

/**
 * How a reminder email is turned off: the page its footer links to, and the
 * `List-Unsubscribe` headers a mail app's one click posts to. Recovery emails
 * and the morning list of posts to share share the one choice; `about` picks
 * the page's words.
 */
export function recoveryOffLinks(
  userId: string,
  about?: "posts",
): {
  page: string;
  headers: Record<string, string>;
} {
  const env = getEnv();
  const token = signCmoRecoveryUnsubscribeToken(userId, env.BETTER_AUTH_SECRET);
  const page = new URL("/unsubscribe", env.CMO_APP_BASE_URL);
  page.searchParams.set("token", token);
  if (about) page.searchParams.set("about", about);
  const oneClick = new URL(
    "/v1/public/cmo-recovery-emails/unsubscribe",
    getBetterAuthPublicBaseUrl(),
  );
  oneClick.searchParams.set("token", token);
  return {
    page: page.toString(),
    headers: {
      "List-Unsubscribe": `<${oneClick.toString()}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

/** A's emails go to sign-ups of the last week: its 2nd is due at 3 days. */
const SIGNUP_RECOVERY_WINDOW_MS = 7 * 24 * 60 * 60_000;

export interface CmoSignupRecoveryEmailsResult {
  sent: number;
  /** Due emails the daily ask cap, or Redis being down, held back. */
  capped: number;
  failed: number;
}

/**
 * Recovery email A: a person who signed up through CMO and never hired
 * Cuso gets a fixed email from no-reply, 2 hours and 3 days after sign-up,
 * with one button to the hire form. It starts no thread, so its row is
 * NO_REPLY. Runs on the Cuso email sync beside Cuso's recovery emails, and
 * like them only while the email channel is on.
 */
export async function sendCmoSignupRecoveryEmails(options: {
  shouldContinue: () => boolean;
  now?: Date;
}): Promise<CmoSignupRecoveryEmailsResult> {
  const result: CmoSignupRecoveryEmailsResult = {
    sent: 0,
    capped: 0,
    failed: 0,
  };
  if (!cusoEmailConfig(getEnv())) return result;
  const now = options.now ?? new Date();
  // No Cuso, so no time zone: A goes out in UTC daytime only.
  if (!isCmoRecoveryDaytime(now, "UTC")) return result;
  // The last week's sign-ups, none from before launch (the decider skips
  // those too).
  const since = Math.max(
    now.getTime() - SIGNUP_RECOVERY_WINDOW_MS,
    CMO_RECOVERY_LAUNCH_AT.getTime(),
  );
  const signUps = await prisma.signUpContext.findMany({
    where: { origin: "cmo", createdAt: { gte: new Date(since) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, userId: true, createdAt: true },
  });
  for (const signUp of signUps) {
    if (!options.shouldContinue()) break;
    try {
      const outcome = await recoverSignUp(signUp, now);
      if (outcome === "sent") result.sent += 1;
      if (outcome === "capped") result.capped += 1;
    } catch (error) {
      result.failed += 1;
      emitCoreWarning(
        {
          operation: "cuso_email_recovery",
          cusoEmail: { userId: signUp.userId },
        },
        {
          message: "Could not send recovery email A",
          why: "Reading the person or sending the email failed",
          fix: "A later Cuso email sync tries again while the email is due.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }
  return result;
}

async function recoverSignUp(
  signUp: { id: string; userId: string; createdAt: Date },
  now: Date,
): Promise<"sent" | "capped" | "already" | "none"> {
  const { userId } = signUp;
  const person = await prisma.user.findUnique({
    where: { id: userId },
    select: RECOVERY_PERSON_SELECT,
  });
  if (!person) return "none";
  const [mayHire, created, cusos, sent] = await Promise.all([
    mayHireCuso(userId),
    // Archived and deleted ones too: hiring once is enough.
    prisma.sokoBot.count({
      where: { ...CUSO_BOT_WHERE, createdByUserId: userId },
    }),
    listCusosForUser(userId),
    prisma.cusoEmailThread.findMany({
      where: { userId, askKey: { startsWith: "recovery:" } },
      select: { askKey: true, createdAt: true },
    }),
  ]);
  const state = cmoSignupRecoveryState({
    signUpId: signUp.id,
    signedUpAt: signUp.createdAt,
    mayHire,
    hiredCuso: created > 0,
    worksWithCuso: cusos.length > 0,
    emailVerified: person.emailVerified,
    recoveryEmailsOn: person.cmoRecoveryEmailsOptIn,
  });
  const due = cmoRecoveryEmailDue(
    [state],
    sent.flatMap(({ askKey, createdAt }) =>
      askKey ? [{ askKey, createdAt }] : [],
    ),
    now,
  );
  if (!due) return "none";
  const { renderCmoSignupRecoveryEmail } = await import("@sokosumi/email");
  if (!(await claimAskEmail(userId))) return "capped";

  let rowId: string;
  try {
    ({ id: rowId } = await prisma.cusoEmailThread.create({
      data: { userId, state: "NO_REPLY", askKey: due.askKey },
      select: { id: true },
    }));
  } catch (error) {
    await releaseAskEmail(userId);
    // Another sweep claimed it first.
    if (isPrismaUniqueViolation(error)) return "already";
    throw error;
  }
  try {
    const env = getEnv();
    const hire = new URL("/", env.CMO_APP_BASE_URL);
    hire.searchParams.set("hire", "1");
    hire.searchParams.set("utm_source", "email");
    hire.searchParams.set("utm_campaign", "cmo-recovery");
    hire.searchParams.set("utm_content", `a-${due.number}`);
    const off = recoveryOffLinks(userId);
    const rendered = await renderCmoSignupRecoveryEmail({
      // A has two emails.
      number: due.number === 1 ? 1 : 2,
      buttonUrl: hire.toString(),
      unsubscribeUrl: off.page,
      locale: "en",
    });
    const { id } = await sendEmail({
      from: cmoEmailFrom(env),
      to: person.email,
      tag: "cmo-recovery",
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      headers: { "Auto-Submitted": "auto-generated", ...off.headers },
      // Keyed on the email, not the row: if Resend took it but the answer was
      // lost, the next sweep's new row sends under the same key, not twice.
      idempotencyKey: `cmo-recovery:${userId}:${due.askKey}`,
    });
    await prisma.cusoEmailThread.update({
      where: { id: rowId },
      data: { askEmailId: id },
    });
  } catch (error) {
    // Not sent: a later sweep claims it again, so neither the row nor the
    // day's ask stays taken.
    await prisma.cusoEmailThread
      .delete({ where: { id: rowId } })
      .catch(() => undefined);
    await releaseAskEmail(userId);
    throw error;
  }
  logRecovery({ stage: "a", number: due.number, outcome: "sent" });
  return "sent";
}

export type OwnerEmailOutcome =
  | { kind: "sent" }
  | { kind: "refused"; reason: string }
  | { kind: "dropped"; reason: string };

/**
 * `write_owner_email`: checks the email Cuso wrote on a recovery turn, reads
 * the step again, and sends it from his inbox with the one button. A first
 * refusal goes back to him; a second drops the email.
 */
export async function sendOwnerEmail(input: {
  turnId: string;
  sokoBotId: string;
  draft: OwnerEmailDraft;
  now?: Date;
}): Promise<OwnerEmailOutcome> {
  const event = await prisma.sokoBotRuntimeEvent.findFirst({
    where: { turnId: input.turnId, type: CMO_RECOVERY_EMAIL_EVENT },
    select: { data: true },
  });
  const parsed = recoveryBriefSchema.safeParse(event?.data);
  if (!parsed.success)
    return {
      kind: "refused",
      reason: "Only a recovery email turn writes to the owner by email.",
    };
  const brief = parsed.data;
  const project = await prisma.sokoBot.findUnique({
    where: { id: input.sokoBotId },
    select: { projectId: true },
  });
  const base = {
    stage: brief.stage,
    number: brief.number,
    sokoBotId: input.sokoBotId,
    ...(project?.projectId ? { projectId: project.projectId } : {}),
  };
  const drop = (reason: string): OwnerEmailOutcome => {
    logRecovery({ ...base, outcome: "dropped", reason });
    return { kind: "dropped", reason };
  };
  // This call's own row is among them, still pending. A completed one sent
  // the email or dropped it: either way this turn's email is done.
  const calls = await prisma.sokoBotToolCall.findMany({
    where: { turnId: input.turnId, capability: "write_owner_email" },
    select: { status: true },
  });
  if (calls.some((call) => call.status === "COMPLETED"))
    return {
      kind: "refused",
      reason:
        "This turn's email is done. Answer with one short line; do not call write_owner_email again.",
    };
  const check = checkOwnerEmail(input.draft, brief.facts);
  if (!check.ok)
    return calls.length >= 2
      ? drop(`refused_twice: ${check.reason}`)
      : { kind: "refused", reason: check.reason };

  const config = cusoEmailConfig(getEnv());
  if (!config) return drop("email_channel_off");
  const thread = await prisma.cusoEmailThread.findUnique({
    where: { id: brief.threadId },
    select: { askEmailId: true, sokoBotId: true },
  });
  if (!thread || thread.sokoBotId !== input.sokoBotId)
    return drop("thread_gone");
  if (thread.askEmailId) return { kind: "sent" };

  // The step may have moved, or the person turned the emails off.
  const now = input.now ?? new Date();
  const person = await prisma.user.findUnique({
    where: { id: brief.userId },
    select: RECOVERY_PERSON_SELECT,
  });
  const [cuso] = await hirerCusos(brief.userId, input.sokoBotId);
  if (!person || !cuso) return drop("cuso_gone");
  const state = await recoveryState(cuso, person, now);
  if (state.exclusion) return drop(state.exclusion);
  if (
    state.stage !== brief.stage ||
    cmoRecoveryStepStart(state).stepStartId !== brief.stepStartId
  )
    return drop("step_moved");

  const env = getEnv();
  const buttonUrl = new URL("/", env.CMO_APP_BASE_URL);
  buttonUrl.searchParams.set("project", cuso.projectId);
  buttonUrl.searchParams.set("utm_source", "email");
  buttonUrl.searchParams.set("utm_campaign", "cmo-recovery");
  buttonUrl.searchParams.set("utm_content", `${brief.stage}-${brief.number}`);
  const off = recoveryOffLinks(brief.userId);
  const { renderCusoRecoveryEmail } = await import("@sokosumi/email");
  const rendered = await renderCusoRecoveryEmail({
    subject: input.draft.subject,
    body: input.draft.body,
    stage: brief.stage,
    buttonUrl: buttonUrl.toString(),
    unsubscribeUrl: off.page,
  });
  const { id } = await startInboxThread({
    inboxId: config.inboxId,
    to: person.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    headers: {
      "Auto-Submitted": "auto-generated",
      "X-Auto-Response-Suppress": "OOF, AutoReply",
      ...off.headers,
    },
    idempotencyKey: `cuso-recovery:${brief.threadId}`,
  });
  await prisma.cusoEmailThread.update({
    where: { id: brief.threadId },
    data: { askEmailId: id },
  });
  logRecovery({ ...base, outcome: "sent" });
  return { kind: "sent" };
}

/**
 * A recovery turn that ended without sending or dropping its email (Cuso
 * never called `write_owner_email`, or only had it refused) is logged as
 * dropped, so no email is lost unseen. Runs once, as the turn settles.
 */
export async function logUnwrittenRecoveryEmail(
  turnId: string,
  sokoBotId: string,
): Promise<void> {
  const event = await prisma.sokoBotRuntimeEvent.findFirst({
    where: { turnId, type: CMO_RECOVERY_EMAIL_EVENT },
    select: { data: true },
  });
  const brief = recoveryBriefSchema.safeParse(event?.data).data;
  if (!brief) return;
  const done = await prisma.sokoBotToolCall.count({
    where: { turnId, capability: "write_owner_email", status: "COMPLETED" },
  });
  if (done > 0) return;
  const bot = await prisma.sokoBot.findUnique({
    where: { id: sokoBotId },
    select: { projectId: true },
  });
  logRecovery({
    stage: brief.stage,
    number: brief.number,
    sokoBotId,
    ...(bot?.projectId ? { projectId: bot.projectId } : {}),
    outcome: "dropped",
    reason: "not_written",
  });
}

/**
 * The unsubscribe link and `List-Unsubscribe`: turns the person's recovery
 * emails off (or back on, the page's undo). Null for a token Core did not
 * sign.
 */
export async function setCmoRecoveryEmailsByToken(
  token: string,
  enabled: boolean,
): Promise<{ enabled: boolean } | null> {
  const userId = verifyCmoRecoveryUnsubscribeToken(
    token,
    getEnv().BETTER_AUTH_SECRET,
  );
  if (!userId) return null;
  await prisma.user.updateMany({
    where: { id: userId },
    data: { cmoRecoveryEmailsOptIn: enabled },
  });
  return { enabled };
}
