import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { isPrismaUniqueViolation } from "@/helpers/prisma";
import { type CusoEmailConfig, cusoEmailConfig } from "@/lib/cuso-email/config";
import { claimAskEmail } from "@/lib/cuso-email/limits";
import { replyAddress } from "@/lib/cuso-email/reply-token";
import prisma from "@/lib/db/prisma";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  type CusoListItem,
  type CusoTarget,
  listCusosForUser,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { cmoDraftsWhere } from "@/services/cmo-drafts.service";
import {
  mayApproveMarketingStrategy,
  newestMarketingStrategy,
} from "@/services/marketing-strategy.service";

/**
 * Cuso's "Needs you" asks by email (SOKD-706, ADR 0093 decision 6). A member
 * who turned them on in CMO's Settings gets each open ask once, as an email
 * that starts an Email thread: the thread is ROUTED to that Cuso, so a reply
 * goes through the inbound path like any email to him. Off by default, and
 * nothing is sent while the email channel is off.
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
 * Emails one ask to one member, once. The thread is made only after the day's
 * cap allows it; a thread whose send failed is sent again on later sweeps for
 * a day, with the same Resend idempotency key and without taking another of
 * the day's asks. Throws when Resend refuses.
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
    select: {
      id: true,
      createdAt: true,
      messages: { where: { direction: "OUT" }, select: { id: true }, take: 1 },
    },
  });
  if (
    existing &&
    (existing.messages.length > 0 ||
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
          userId,
          sokoBotId: cuso.sokoBotId,
          subject: rendered.subject,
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

  const { id } = await sendEmail({
    // The sender and Reply-To come from env: `cuso@sandbox.cmo.xyz` for
    // now, `cuso@cmo.xyz` after the move (SOKD-719).
    from: `Cuso <${config.fromAddress}>`,
    to: input.to,
    replyTo: replyAddress(threadId, {
      domain: config.replyDomain,
      secret: config.replySecret,
    }),
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    headers: {
      "Auto-Submitted": "auto-generated",
      "X-Auto-Response-Suppress": "OOF, AutoReply",
    },
    tag: "cuso_email_ask",
    idempotencyKey: `cuso-ask:${threadId}`,
  });
  await prisma.cusoEmailMessage.upsert({
    where: { providerEmailId: id },
    create: {
      threadId,
      direction: "OUT",
      providerEmailId: id,
      // Resend replaces any Message-ID Core sets with its own, which the send
      // response does not return. Replies find their thread by the signed
      // Reply-To.
      messageIdHeader: null,
      fromAddress: config.fromAddress,
      status: "SENT",
    },
    update: {},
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
      user: { select: { email: true, emailVerified: true } },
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
    for (const ask of open) {
      if (ask.approversOnly && !approver) continue;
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

/** A member's asks by email from one Cuso, and whether CMO offers the choice. */
export interface CusoEmailAsks {
  /** The email channel is on, so the asks can be sent. */
  available: boolean;
  enabled: boolean;
}

export async function readCusoEmailAsks(
  userId: string,
  sokoBotId: string,
): Promise<CusoEmailAsks> {
  const row = await prisma.cusoEmailAskOptIn.findUnique({
    where: { userId_sokoBotId: { userId, sokoBotId } },
    select: { userId: true },
  });
  return {
    available: cusoEmailConfig(getEnv()) !== null,
    enabled: row !== null,
  };
}

/** Turns a member's asks by email from this Cuso on or off. */
export async function setCusoEmailAsks(
  target: CusoTarget,
  enabled: boolean,
): Promise<{ enabled: boolean }> {
  const { sokoBotId } = await requireCuso(target);
  const { userId } = target;
  if (enabled) {
    await prisma.cusoEmailAskOptIn.upsert({
      where: { userId_sokoBotId: { userId, sokoBotId } },
      create: { userId, sokoBotId },
      update: {},
    });
  } else {
    await prisma.cusoEmailAskOptIn.deleteMany({
      where: { userId, sokoBotId },
    });
  }
  return { enabled };
}
