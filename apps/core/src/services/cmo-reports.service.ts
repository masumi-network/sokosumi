import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import {
  CMO_SOKO_BOT_VERSION_IDS,
  type CmoReportUpdateInput,
  cmoReportUpdateInputSchema,
} from "@sokosumi/soko-bot";
import { z } from "zod";
import { RESULT_SNAPSHOTS_KEY } from "@/helpers/chat-result-metadata";
import {
  CMO_REPORT_KEY,
  CMO_REPORT_MESSAGE_PREFIX,
  type CmoReport,
  cmoReportCard,
  cmoReportMarkdown,
  cmoReportMessageWhere,
  cmoReportTitle,
  readCmoReport,
} from "@/helpers/cmo-report-card";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { sanitizePersistedValue } from "@/lib/soko-bot/persisted-value";
import {
  chatResultAvailableSchema,
  chatResultSnapshotSchema,
} from "@/schemas/chat-result-preview.schema";
import { undoAppliedCmoChange } from "@/services/cmo-apply-changes.service";
import { cmoApplyLogOf } from "@/services/cmo-change-apply.service";
import {
  CmoConflictError,
  CmoNotFoundError,
  type CusoTarget,
  requireCuso,
  startCmoProduction,
} from "@/services/cmo-cuso.service";
import { readCmoReportAttachmentsRevision } from "@/services/cmo-drafts.service";
import {
  approvedMarketingStrategy,
  approveMarketingStrategy,
  discardMarketingStrategy,
} from "@/services/marketing-strategy.service";
import { setProjectLatestUpdate } from "@/services/project-latest-update";

/** A report as CMO reads it: its card's message id and when it was posted. */
export type CmoUpdateRecord = CmoReport & {
  id: string;
  at: string;
  /** The turn that filed it; null for a card from before turns were kept. */
  turnId: string | null;
};

const reportTurnSchema = z.object({
  soko_bot: z.object({ turn_id: z.string() }),
});

function toRecord(message: {
  id: string;
  createdAt: Date;
  metadata: unknown;
}): CmoUpdateRecord | null {
  const report = readCmoReport(message.metadata);
  return report
    ? {
        ...report,
        id: message.id,
        at: message.createdAt.toISOString(),
        turnId:
          reportTurnSchema.safeParse(message.metadata).data?.soko_bot.turn_id ??
          null,
      }
    : null;
}

/** Cuso's reports, newest first, read from the cards in his shared room. */
export async function listCmoReports(
  sokoBotId: string,
  take: number,
  db: Prisma.TransactionClient = prisma,
  options?: { before?: Date; beforeId?: string },
): Promise<CmoUpdateRecord[]> {
  const beforeWhere = options?.before
    ? options.beforeId
      ? {
          OR: [
            { createdAt: { lt: options.before } },
            { createdAt: options.before, id: { lt: options.beforeId } },
          ],
        }
      : { createdAt: { lt: options.before } }
    : {};
  const messages = await db.chatRoomMessage.findMany({
    where: {
      ...cmoReportMessageWhere(sokoBotId),
      ...beforeWhere,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: { id: true, createdAt: true, metadata: true },
  });
  return messages.flatMap((message) => toRecord(message) ?? []);
}

/** Cheap revision token for Cuso's report cards without loading attachments. */
export async function readCmoUpdatesRevision(
  sokoBotId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<string> {
  const where = cmoReportMessageWhere(sokoBotId);
  const [count, latest, latestEdited, attachments] = await Promise.all([
    db.chatRoomMessage.count({ where }),
    db.chatRoomMessage.findFirst({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, createdAt: true },
    }),
    db.chatRoomMessage.findFirst({
      where: { ...where, editedAt: { not: null } },
      orderBy: [{ editedAt: "desc" }, { id: "desc" }],
      select: { id: true, editedAt: true },
    }),
    readCmoReportAttachmentsRevision(sokoBotId, db),
  ]);
  return `${count}:${latest?.id ?? ""}:${latest?.createdAt.toISOString() ?? ""}:${latestEdited?.id ?? ""}:${latestEdited?.editedAt?.toISOString() ?? ""}:${attachments}`;
}

/**
 * Posts Cuso's report as a result card in his shared room and makes it the
 * Project's latest update. A weekly or monthly report that wrote a new
 * strategy version keeps the version approved before it, so the owner can
 * revert the whole review from the card in one step.
 */
export async function reportCmoUpdate(
  input: {
    sokoBotId: string;
    turnId: string;
    toolCallId: string;
    update: CmoReportUpdateInput;
    /** The turn makes the month: its report is production, whatever its kind. */
    production?: boolean;
  },
  db: Prisma.TransactionClient = prisma,
): Promise<CmoUpdateRecord> {
  const bot = await db.sokoBot.findUnique({
    where: { id: input.sokoBotId },
    select: {
      workspaceId: true,
      projectId: true,
      sharedRoomId: true,
      versionId: true,
    },
  });
  if (!bot?.versionId || !CMO_SOKO_BOT_VERSION_IDS.includes(bot.versionId)) {
    throw new CmoNotFoundError("Cuso is not hired yet");
  }
  const { sharedRoomId: roomId, projectId } = bot;
  if (!roomId || !projectId) {
    throw new CmoNotFoundError("Cuso has no shared room in a Project");
  }
  const parsed = cmoReportUpdateInputSchema.parse(input.update);
  // CMO shows a production run's reports as one progress card.
  const update: CmoReportUpdateInput = input.production
    ? { ...parsed, kind: "production" }
    : parsed;
  // One card per turn and kind: a turn that reports again (a run nudged to
  // check its work) rewrites its card instead of posting the news twice.
  // A background run this turn started already carded the same work: the
  // turn rewrites that card rather than relaying it as a second one.
  const runs = await db.sokoBotTurn.findMany({
    where: { parentTurnId: input.turnId },
    select: { id: true },
  });
  const turnIds = [input.turnId, ...runs.map((run) => run.id)];
  const [wroteThisTurn, approved] =
    update.kind === "weekly" || update.kind === "monthly"
      ? await Promise.all([
          db.marketingStrategy.findFirst({
            where: { projectId, authorTurnId: input.turnId },
            select: { id: true },
          }),
          approvedMarketingStrategy(projectId, db),
        ])
      : [null, null];
  // A chat change either waits for owner approval (pending -> awaitsApproval)
  // or applied a mid-month change directly through the apply log (revertible).
  const requestStrategy =
    update.kind === "request"
      ? await db.marketingStrategy.findFirst({
          where: {
            projectId,
            authorTurnId: { in: turnIds },
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true, approvedAt: true, plan: true },
        })
      : null;
  const pending = requestStrategy && !requestStrategy.approvedAt;
  const appliedRequestLog = requestStrategy?.approvedAt
    ? cmoApplyLogOf(requestStrategy.plan)
    : null;
  const appliedRequestRevert =
    requestStrategy &&
    appliedRequestLog?.state === "applied" &&
    appliedRequestLog.baseVersionId &&
    appliedRequestLog.baseVersionId !== requestStrategy.id
      ? {
          previousVersionId: appliedRequestLog.baseVersionId,
          versionId: requestStrategy.id,
        }
      : null;
  const report: CmoReport = {
    ...update,
    ...(wroteThisTurn && approved && approved.id !== wroteThisTurn.id
      ? { previousVersionId: approved.id, versionId: wroteThisTurn.id }
      : {}),
    ...(appliedRequestRevert ?? {}),
    ...(pending ? { awaitsApproval: true } : {}),
  };
  const clientMessageId = `${CMO_REPORT_MESSAGE_PREFIX}${input.turnId}:${input.toolCallId}`;
  const runPrefixes = runs.map(
    (run) => `${CMO_REPORT_MESSAGE_PREFIX}${run.id}:`,
  );
  const earlier = (
    await db.chatRoomMessage.findMany({
      where: {
        roomId,
        deletedAt: null,
        OR: [input.turnId, ...runs.map((run) => run.id)].map((turnId) => ({
          clientMessageId: {
            startsWith: `${CMO_REPORT_MESSAGE_PREFIX}${turnId}:`,
          },
        })),
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, clientMessageId: true, metadata: true },
    })
  ).find(
    (message) =>
      message.clientMessageId !== clientMessageId &&
      (runPrefixes.some((prefix) =>
        message.clientMessageId?.startsWith(prefix),
      ) ||
        readCmoReport(message.metadata)?.kind === update.kind),
  );
  const id = earlier?.id ?? randomUUID();
  const at = new Date();
  const snapshot = chatResultSnapshotSchema.parse({
    workspaceId: bot.workspaceId,
    reference: { kind: "cmo_report", id },
    data: chatResultAvailableSchema.parse({
      id: randomUUID(),
      state: "available",
      capturedAt: at,
      kind: "cmo_report",
      ...cmoReportCard(report, projectId),
    }),
  });
  const written = {
    content: cmoReportTitle(report),
    metadata: {
      [CMO_REPORT_KEY]: jsonInput(report),
      [RESULT_SNAPSHOTS_KEY]: sanitizePersistedValue([snapshot]),
      soko_bot: { turn_id: input.turnId },
    },
  };
  const select = { id: true, createdAt: true, metadata: true } as const;
  const message = earlier
    ? await db.chatRoomMessage.update({
        where: { id: earlier.id },
        data: { ...written, editedAt: at },
        select,
      })
    : await db.chatRoomMessage.upsert({
        where: { roomId_clientMessageId: { roomId, clientMessageId } },
        create: {
          id,
          roomId,
          clientMessageId,
          senderSokoBotId: input.sokoBotId,
          createdAt: at,
          ...written,
        },
        update: {},
        select,
      });
  await db.chatRoom.update({
    where: { id: roomId },
    data: { updatedAt: at },
  });
  await setProjectLatestUpdate(
    { projectId, markdown: cmoReportMarkdown(report), at },
    db,
  );
  const record = toRecord(message);
  if (!record) throw new CmoNotFoundError("The report card is unreadable");
  return record;
}

/**
 * Puts back the strategy a weekly review or monthly strategy replaced, from
 * its card: a version it wrote that still waits for approval is discarded;
 * an approved one gives way to the version that ran before it. The card is
 * marked reverted only when one of the two happened.
 */
export async function revertCmoUpdate(
  input: CusoTarget & {
    updateId: string;
  },
): Promise<void> {
  const cuso = await requireCuso(input);
  const message = await prisma.chatRoomMessage.findFirst({
    where: { id: input.updateId, ...cmoReportMessageWhere(cuso.sokoBotId) },
    select: { id: true, createdAt: true, metadata: true },
  });
  const target = message ? readCmoReport(message.metadata) : null;
  if (!message || !target?.previousVersionId || !target.versionId) {
    throw new CmoNotFoundError("Nothing to revert for this update");
  }
  if (target.revertedAt) return;
  const written = await prisma.marketingStrategy.findFirst({
    where: { id: target.versionId, projectId: cuso.projectId },
    select: { approvedAt: true, plan: true },
  });
  if (!written) {
    throw new CmoNotFoundError("Nothing to revert for this update");
  }
  const applyLog = cmoApplyLogOf(written.plan);
  if (written.approvedAt) {
    if (
      applyLog &&
      (applyLog.state === "applied" || applyLog.state === "undoing") &&
      applyLog.baseVersionId === target.previousVersionId
    ) {
      const undone = await undoAppliedCmoChange({
        candidateId: target.versionId,
        userId: input.userId,
      });
      if (!undone.undone) {
        throw new CmoConflictError(undone.reason);
      }
    } else if (applyLog && applyLog.state !== "undone") {
      throw new CmoConflictError(
        "Another change is currently in progress for this strategy",
      );
    } else {
      await approveMarketingStrategy({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        userId: input.userId,
        strategyId: target.previousVersionId,
      });
      // Already paying: the month put back is made right away.
      await startCmoProduction(cuso.sokoBotId);
    }
  } else if (applyLog && applyLog.state !== "undone") {
    throw new CmoConflictError(
      applyLog.state === "applied"
        ? "A newer strategy is already active; revert that change first"
        : "This strategy change is currently in progress and cannot be discarded",
    );
  } else if (!applyLog) {
    await discardMarketingStrategy({
      projectId: cuso.projectId,
      workspaceId: cuso.workspaceId,
      userId: input.userId,
      strategyId: target.versionId,
    });
  }
  const revertedAt = new Date();
  await prisma.chatRoomMessage.update({
    where: { id: message.id },
    data: {
      editedAt: revertedAt,
      metadata: jsonInput({
        ...(message.metadata as Record<string, unknown>),
        [CMO_REPORT_KEY]: { ...target, revertedAt: revertedAt.toISOString() },
      }),
    },
  });
}
