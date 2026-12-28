import { CMO_CHANNELS } from "@sokosumi/utils";
import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { postWritten } from "@/helpers/cmo-post-plan";
import { getLocalTimeParts, toLocalDateKey } from "@/helpers/task-schedule";
import { cmoEmailFrom } from "@/lib/cuso-email/config";
import prisma from "@/lib/db/prisma";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import { type Cuso, cmoRunnerUserId } from "@/services/cmo-cuso.service";
import { recoveryOffLinks } from "@/services/cuso-email-asks.service";
import {
  parseSocialPostPlanning,
  planTimeZone,
} from "@/services/marketing-strategy.service";

/** The owner's local hours in which the morning list may go out: 07:00 to 10:00. */
export const CMO_POST_TODAY_EMAIL_HOUR = 7;
const CMO_POST_TODAY_EMAIL_UNTIL = 10;
const DAY_MS = 24 * 60 * 60 * 1_000;

function networkName(provider: string): string {
  const channel = CMO_CHANNELS[provider as keyof typeof CMO_CHANNELS];
  return channel?.name ?? provider;
}

/**
 * Today's posts of an owner who posts by hand, written and not yet marked:
 * network, local time and title, in time order.
 */
export async function cmoPostsToShareToday(
  projectId: string,
  timeZone: string,
  now: Date,
): Promise<{ network: string; time: string; title: string }[]> {
  const today = toLocalDateKey(now, timeZone);
  const rows = await prisma.socialPost.findMany({
    where: {
      projectId,
      status: { in: ["DRAFT", "NEEDS_APPROVAL"] },
      scheduledAt: {
        gte: new Date(now.getTime() - DAY_MS),
        lt: new Date(now.getTime() + DAY_MS),
      },
    },
    select: { text: true, provider: true, scheduledAt: true, planning: true },
    orderBy: { scheduledAt: "asc" },
  });
  return rows.flatMap((row) => {
    if (!row.scheduledAt || toLocalDateKey(row.scheduledAt, timeZone) !== today)
      return [];
    const planning = parseSocialPostPlanning(row.planning);
    if (!postWritten(row, planning)) return [];
    const { hour, minute } = getLocalTimeParts(row.scheduledAt, timeZone);
    return [
      {
        network: networkName(row.provider),
        time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
        title: planning?.title ?? row.text.slice(0, 80),
      },
    ];
  });
}

/**
 * Each morning, the owner who posts by hand gets the list of today's posts.
 * Claimed per local day on the Project row, so two syncs never both send it.
 * It goes out only in the morning of the plan's time zone, and never on a day
 * without posts, to someone who turned reminders off, or for an eval or test
 * copy.
 */
export async function emailCmoPostsForToday(
  cuso: Pick<
    Cuso,
    | "projectId"
    | "workspaceId"
    | "sokoBotId"
    | "businessName"
    | "postsByHandSince"
  >,
  now: Date,
): Promise<boolean> {
  if (!cuso.postsByHandSince) return false;
  const timeZone = await planTimeZone(cuso.projectId);
  const { hour } = getLocalTimeParts(now, timeZone);
  if (hour < CMO_POST_TODAY_EMAIL_HOUR || hour >= CMO_POST_TODAY_EMAIL_UNTIL)
    return false;
  const today = toLocalDateKey(now, timeZone);
  const project = await prisma.project.findUnique({
    where: { id: cuso.projectId },
    select: { cmoPostByHandEmailedOn: true, testCopyOfProjectId: true },
  });
  if (
    !project ||
    project.testCopyOfProjectId ||
    project.cmoPostByHandEmailedOn === today
  )
    return false;
  const posts = await cmoPostsToShareToday(cuso.projectId, timeZone, now);
  if (posts.length === 0) return false;
  if (await isEvalWorkspaceNow(prisma, cuso.workspaceId)) return false;
  const recipientId = await cmoRunnerUserId(cuso);
  if (!recipientId) return false;
  const user = await prisma.user.findUnique({
    where: { id: recipientId },
    select: { email: true, name: true, cmoRecoveryEmailsOptIn: true },
  });
  if (!user?.email || !user.cmoRecoveryEmailsOptIn) return false;
  const claimed = await prisma.project.updateMany({
    where: {
      id: cuso.projectId,
      cmoPostsByHandSince: { not: null },
      OR: [
        { cmoPostByHandEmailedOn: null },
        { cmoPostByHandEmailedOn: { not: today } },
      ],
    },
    data: { cmoPostByHandEmailedOn: today },
  });
  if (claimed.count === 0) return false;
  const { renderCmoPostTodayEmail } = await import("@sokosumi/email");
  const off = recoveryOffLinks(recipientId, "posts");
  const rendered = await renderCmoPostTodayEmail({
    actionUrl: `${getEnv().CMO_APP_BASE_URL.replace(/\/+$/, "")}/?project=${encodeURIComponent(cuso.projectId)}`,
    businessName: cuso.businessName,
    locale: "en",
    posts,
    recipientName: user.name,
    unsubscribeUrl: off.page,
  });
  await sendEmail({
    from: cmoEmailFrom(getEnv()),
    to: user.email,
    tag: "cmo-post-today",
    subject: rendered.subject,
    html: rendered.html,
    headers: { "Auto-Submitted": "auto-generated", ...off.headers },
  });
  return true;
}
