import type { Prisma } from "@sokosumi/database";
import { filterBotPendingDecisions } from "@/helpers/soko-bot-delegation-job";
import prisma from "@/lib/db/prisma";

/** Rows Needs you shows; `total` still counts every waiting decision. */
export const WAITING_DECISIONS_LIMIT = 20;

/**
 * The Soko Bot decisions waiting on the viewer in one workspace: still
 * pending and not expired, on a live bot. On the viewer's own personal bot
 * every one waits on them; on a shared bot only those the viewer asked for,
 * since that is who may answer it besides an admin. Someone else's personal
 * bot never shows, so its asks stay private. Newest first.
 */
export async function listWaitingSokoBotDecisions(
  userId: string,
  workspaceId: string,
  now: Date = new Date(),
) {
  const where = {
    workspaceId,
    status: "PENDING",
    expiresAt: { gt: now },
    sokoBot: { archivedAt: null, deletedAt: null },
    OR: [
      { sokoBot: { userId } },
      { sokoBot: { userId: null }, requestedByUserId: userId },
    ],
  } satisfies Prisma.SokoBotPendingDecisionWhereInput;
  const [rows, total] = await Promise.all([
    prisma.sokoBotPendingDecision.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: WAITING_DECISIONS_LIMIT,
      include: { sokoBot: { select: { id: true, name: true } } },
    }),
    prisma.sokoBotPendingDecision.count({ where }),
  ]);
  const visible = await filterBotPendingDecisions(rows, workspaceId, {
    viewer: { userId },
  });
  return {
    decisions: visible.map(({ sokoBot, ...decision }) => ({
      ...decision,
      sokoBotId: sokoBot.id,
      sokoBotName: sokoBot.name,
    })),
    total: total - (rows.length - visible.length),
  };
}
