import type { CusoAskEmailProps } from "@sokosumi/email";

import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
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
import { listCmoDrafts } from "@/services/cmo-drafts.service";
import { newestMarketingStrategy } from "@/services/marketing-strategy.service";

/**
 * Cuso's "Needs you" asks by email (SOKD-706, ADR 0093 decision 6). A member
 * who turned them on in CMO's Settings gets each open ask once, as an email
 * that starts an Email thread: the thread is ROUTED to that Cuso, so a reply
 * goes through the inbound path like any email to him. Off by default, and
 * nothing is sent while the email channel is off.
 */

type CusoAsk = { key: string } & (
  | { kind: "strategy" }
  | { kind: "drafts"; count: number }
);

/** Where each ask is done in CMO. */
const ASK_PATH: Record<CusoAsk["kind"], string> = {
  strategy: "/strategy",
  drafts: "/calendar",
};

/**
 * What the Cuso waits on a member for now: a strategy he said is ready that
 * nobody approved (owners and admins only), and the posts he made that wait
 * for an OK. Each ask's key names what it is about, so a new strategy or a
 * newer post is a new ask.
 */
async function openCusoAsks(cuso: CusoListItem): Promise<CusoAsk[]> {
  const [bot, strategy, drafts] = await Promise.all([
    prisma.sokoBot.findUnique({
      where: { id: cuso.sokoBotId },
      select: { sharedRoomId: true },
    }),
    newestMarketingStrategy(cuso.projectId),
    listCmoDrafts(cuso.projectId),
  ]);
  const asks: CusoAsk[] = [];
  if (strategy && !strategy.approvedAt && bot?.sharedRoomId) {
    const [{ cmoStrategyReadyNoticeKey }, { sokoBotNoticeClientMessageId }] =
      await Promise.all([
        import("@/services/cmo-strategy.service"),
        import("@/services/soko-bot-chat.service"),
      ]);
    const ready = await prisma.chatRoomMessage.findUnique({
      where: {
        roomId_clientMessageId: {
          roomId: bot.sharedRoomId,
          clientMessageId: sokoBotNoticeClientMessageId(
            cmoStrategyReadyNoticeKey(strategy),
          ),
        },
      },
      select: { deletedAt: true },
    });
    if (ready && !ready.deletedAt)
      asks.push({ key: `strategy:${strategy.id}`, kind: "strategy" });
  }
  const [newestDraft] = drafts;
  if (newestDraft)
    asks.push({
      key: `drafts:${newestDraft.id}`,
      kind: "drafts",
      count: drafts.length,
    });
  return asks;
}

async function mayApprove(userId: string, organizationId: string) {
  const member = await prisma.member.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
    select: { role: true },
  });
  return member ? isOrganizationOwnerOrAdmin(member.role) : false;
}

type AskOutcome = "sent" | "already" | "capped";

/**
 * Emails one ask to one member, once. The thread is made only after the day's
 * cap allows it; a thread whose send failed is sent again on the next sweep,
 * with the same Resend idempotency key and without taking another of the
 * day's asks. Throws when Resend refuses.
 */
async function emailAsk(input: {
  ask: CusoAsk;
  cuso: CusoListItem;
  userId: string;
  to: string;
  config: CusoEmailConfig;
}): Promise<AskOutcome> {
  const { ask, cuso, userId, config } = input;
  const env = getEnv();
  const appUrl = new URL(ASK_PATH[ask.kind], env.CMO_APP_BASE_URL);
  appUrl.searchParams.set("project", cuso.projectId);
  const props: CusoAskEmailProps = {
    ...(ask.kind === "drafts"
      ? { kind: "drafts", count: ask.count }
      : { kind: "strategy" }),
    appUrl: appUrl.toString(),
    business: cuso.businessName,
  };
  const { renderCusoAskEmail } = await import("@sokosumi/email");
  const rendered = await renderCusoAskEmail(props);

  const existing = await prisma.cusoEmailThread.findUnique({
    where: { userId_askKey: { userId, askKey: ask.key } },
    select: {
      id: true,
      messages: { where: { direction: "OUT" }, select: { id: true }, take: 1 },
    },
  });
  if (existing && existing.messages.length > 0) return "already";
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

  const messageIdHeader = `<cuso-ask.${threadId}@${config.replyDomain}>`;
  const { id } = await sendEmail({
    // The sender and Reply-To are the one place the sokosumi.com domain
    // shows until the address moves to cmo.xyz (SOKD-719); both come from env.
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
      "Message-ID": messageIdHeader,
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
      messageIdHeader,
      fromAddress: config.fromAddress,
      status: "SENT",
    },
    update: {},
  });
  return "sent";
}

export interface CusoEmailAsksResult {
  sent: number;
  /** Asks the daily cap held back; they go out once it allows. */
  capped: number;
  failed: number;
}

/**
 * Emails every open ask to the members who opted in. Runs on the Cuso email
 * sync; a member who left the business, or whose email is not confirmed (a
 * reply from it would be refused), gets nothing.
 */
export async function sendCusoEmailAsks(
  options: { shouldContinue?: () => boolean } = {},
): Promise<CusoEmailAsksResult> {
  const result: CusoEmailAsksResult = { sent: 0, capped: 0, failed: 0 };
  const config = cusoEmailConfig(getEnv());
  if (!config) return result;
  const optIns = await prisma.cusoEmailAskOptIn.findMany({
    orderBy: [{ createdAt: "asc" }, { userId: "asc" }],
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
      asks = openCusoAsks(cuso);
      asksByCuso.set(cuso.sokoBotId, asks);
    }
    const open = await asks;
    const approver =
      open.some((ask) => ask.kind === "strategy") &&
      (await mayApprove(optIn.userId, cuso.organizationId));
    for (const ask of open) {
      if (ask.kind === "strategy" && !approver) continue;
      try {
        const outcome = await emailAsk({
          ask,
          cuso,
          userId: optIn.userId,
          to: optIn.user.email,
          config,
        });
        if (outcome === "sent") result.sent += 1;
        if (outcome === "capped") result.capped += 1;
      } catch (error) {
        result.failed += 1;
        emitCoreWarning(
          {
            operation: "cuso_email_ask",
            cusoEmail: { sokoBotId: cuso.sokoBotId, askKind: ask.kind },
          },
          {
            message: "Could not email one of Cuso's asks",
            why: "Making its thread or sending it through Resend failed",
            fix: "The next Cuso email sync sends it again while the ask is open.",
          },
          { failure: messageSafeErrorFields(error) },
        );
      }
    }
  }
  return result;
}

/**
 * Whether the member gets this Cuso's asks by email, and whether CMO offers
 * the choice: only while the email channel is on.
 */
export async function readCusoEmailAsks(
  userId: string,
  sokoBotId: string,
): Promise<{ available: boolean; enabled: boolean }> {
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
