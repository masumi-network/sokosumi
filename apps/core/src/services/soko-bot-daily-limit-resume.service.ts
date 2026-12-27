import { sharedTable } from "@sokosumi/database/sql-tables";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  botRefusingTaskCharge,
  DAILY_LIMIT_PAUSE_COMMENT,
} from "@/lib/soko-bot/daily-credit-cap";
import { markTaskAsToppedUp } from "@/services/task-topup.service";

const RESUMED_COMMENT =
  "The Soko Bot's daily credit limit has room again, so this Task continues.";

/**
 * Lets Tasks go on that a bot's daily limit paused, once the refused charge
 * fits: time passed, or the owner raised or removed the limit. The Coworker
 * then charges again, as after a top-up. A Task paused for a short balance
 * carries no limit comment after its pause and waits for its top-up.
 */
export async function resumeTasksPausedByLimit(
  shouldContinue: () => boolean = () => true,
): Promise<number> {
  const paused = await prisma.$queryRaw<
    { taskId: string; bot: string | null; cents: bigint }[]
  >`
    SELECT k."id" AS "taskId", p."cents",
      COALESCE(k."creatorSokoBotId", (
        SELECT t."sokoBotId" FROM ${sharedTable("soko_bot_delegation")} d
          JOIN ${sharedTable("soko_bot_turn")} t ON t."id" = d."turnId"
          WHERE d."taskId" = k."id" AND d."action" = 'assign_task'
          ORDER BY d."createdAt", d."id" LIMIT 1))::text AS "bot"
    FROM ${sharedTable("task")} k
    JOIN LATERAL (
      SELECT e."createdAt", COALESCE(e."cents", 0)::bigint AS "cents"
      FROM ${sharedTable("taskEvent")} e
      WHERE e."taskId" = k."id" AND e."status" = 'OUT_OF_CREDITS'
      ORDER BY e."createdAt" DESC, e."id" DESC LIMIT 1
    ) p ON TRUE
    WHERE k."status" = 'OUT_OF_CREDITS' AND k."archivedAt" IS NULL
      AND EXISTS (SELECT 1 FROM ${sharedTable("taskEvent")} m
        WHERE m."taskId" = k."id" AND m."createdAt" > p."createdAt"
          AND m."comment" = ${DAILY_LIMIT_PAUSE_COMMENT}
          AND m."userId" IS NULL AND m."coworkerId" IS NULL AND m."sokoBotId" IS NULL)
    ORDER BY p."createdAt", k."id"
  `;
  // Tasks resumed in this pass have not charged yet: the next one of the same
  // bot must fit beside them, or it would only pause again.
  const promised = new Map<string | null, bigint>();
  let resumed = 0;
  for (const { taskId, bot, cents } of paused) {
    if (!shouldContinue()) break;
    const needed = cents + (promised.get(bot) ?? 0n);
    try {
      const done = await serializableTransaction(
        async (tx) =>
          !(await botRefusingTaskCharge(tx, taskId, needed)) &&
          (await markTaskAsToppedUp(tx, taskId, {
            userId: null,
            comment: RESUMED_COMMENT,
          })),
        "The Task changed while it was resumed",
      );
      if (!done) continue;
      promised.set(bot, needed);
      resumed += 1;
    } catch (error) {
      // The next tick tries this Task again; the others must not wait for it.
      emitCoreWarning(
        { operation: "soko_bot_daily_limit_resume", taskId },
        {
          message: "Could not resume a Task paused by a daily credit limit",
          why: "Reading the limit or writing the Task failed",
          fix: "The next soko-bot-events sync tries the Task again.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }
  return resumed;
}
