import type { Prisma } from "@sokosumi/database";
import { cmoWhatsNew } from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import { type CusoTarget, requireCuso } from "@/services/cmo-cuso.service";

/** What CMO's one-time dialog shows a member: a version move, or a team note with its own title. */
export interface CmoUpgrade {
  versionId: string;
  title?: string;
  lines: string[];
}

export interface CmoTeamNotice {
  title: string;
  lines: string[];
}

const NOTICE_SHOWN_FOR_MS = 30 * 24 * 60 * 60 * 1000;

function noticeKey(actionId: string): string {
  return `note:${actionId}`;
}

function versionOf(snapshot: Prisma.JsonValue | null): string | null {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return null;
  }
  const versionId = snapshot.versionId;
  return typeof versionId === "string" ? versionId : null;
}

function noticeOf(snapshot: Prisma.JsonValue | null): CmoTeamNotice | null {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return null;
  }
  const notice = snapshot.notice;
  if (!notice || typeof notice !== "object" || Array.isArray(notice)) {
    return null;
  }
  const { title, lines } = notice;
  if (typeof title !== "string" || !Array.isArray(lines)) return null;
  return {
    title,
    lines: lines.filter((line): line is string => typeof line === "string"),
  };
}

/** The newest note an administrator sent this Cuso's members, until this member closes it. */
async function cmoTeamNoticeFor(
  sokoBotId: string,
  userId: string,
): Promise<CmoUpgrade | null> {
  const sent = await prisma.sokoBotAdminAction.findFirst({
    where: {
      sokoBotId,
      action: "NOTIFY_OWNER",
      status: "SUCCEEDED",
      createdAt: { gte: new Date(Date.now() - NOTICE_SHOWN_FOR_MS) },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, after: true },
  });
  const notice = sent && noticeOf(sent.after);
  if (!notice) return null;
  const versionId = noticeKey(sent.id);
  const seen = await prisma.cmoUpgradeSeen.findUnique({
    where: { userId_sokoBotId_versionId: { userId, sokoBotId, versionId } },
    select: { seenAt: true },
  });
  return seen ? null : { versionId, ...notice };
}

/**
 * A note from the team first. Otherwise the newest administrator move of this
 * Cuso, when it put him on the version he runs now, made him newer, and this
 * member has not closed its dialog.
 */
export async function cmoUpgradeFor(input: {
  sokoBotId: string;
  versionId: string | null;
  userId: string;
}): Promise<CmoUpgrade | null> {
  const { sokoBotId, versionId, userId } = input;
  if (!versionId) return null;
  const [notice, move, seen] = await Promise.all([
    cmoTeamNoticeFor(sokoBotId, userId),
    prisma.sokoBotAdminAction.findFirst({
      where: { sokoBotId, action: "SET_VERSION", status: "SUCCEEDED" },
      orderBy: { createdAt: "desc" },
      select: { before: true, after: true },
    }),
    prisma.cmoUpgradeSeen.findUnique({
      where: { userId_sokoBotId_versionId: { userId, sokoBotId, versionId } },
      select: { seenAt: true },
    }),
  ]);
  if (notice) return notice;
  if (!move || seen || versionOf(move.after) !== versionId) return null;
  const lines = cmoWhatsNew(versionOf(move.before), versionId);
  return lines.length > 0 ? { versionId, lines } : null;
}

/** The member closed the dialog for the Cuso's move onto this version, or for this note. */
export async function markCmoUpgradeSeen(
  target: CusoTarget,
  versionId: string,
): Promise<void> {
  const { sokoBotId } = await requireCuso(target);
  await prisma.cmoUpgradeSeen.upsert({
    where: {
      userId_sokoBotId_versionId: {
        userId: target.userId,
        sokoBotId,
        versionId,
      },
    },
    create: { userId: target.userId, sokoBotId, versionId },
    update: {},
  });
}
