import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  CORE_API_ERROR_KINDS,
  convertCentsToCredits,
  convertCreditsToCents,
} from "@sokosumi/utils";
import { validate as isUuid } from "uuid";
import { unprocessableEntity } from "@/helpers/error";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";

/** The owner's daily credit limit counts the last 24 hours, like the x402 cap. */
export const DAILY_CREDIT_CAP_WINDOW_MS = 24 * 60 * 60 * 1_000;

type RawClient = Pick<Prisma.TransactionClient, "$queryRaw">;

/**
 * What this bot spent since `since`, in cents: its model turns and checks
 * (`SokoBotUsage`), the Jobs it created (x402 calls and hires, refunded ones
 * left out), its charged Task events (their refunded payments left out), what
 * Coworkers charged or hired on the Tasks it created, or assigned from then
 * on, its Contacts lookups, and the media it generated. Media is
 * charged on delivery: until then its quote counts, lettering included, and a
 * job that ended without delivering counts nothing. Once delivered, the
 * lettering is a follow-up job with a key of its own, read through its first
 * image. Raw SQL, so a debit transaction can run it; Soko Bot spends on
 * Mainnet only.
 */
export async function botCreditsSpentSince(
  client: RawClient,
  bot: { id: string; workspaceId: string },
  since: Date,
): Promise<bigint> {
  const scope = createNetworkScope("mainnet");
  const media = sharedTable("project_image_job");
  const [row] = await client.$queryRaw<{ cents: bigint | null }[]>`
    WITH handed AS MATERIALIZED (
      SELECT h."taskId", MIN(h."since") AS "since" FROM (
        SELECT k."id" AS "taskId", k."createdAt" AS "since"
          FROM ${sharedTable("task")} k
          WHERE k."creatorSokoBotId" = ${bot.id}::uuid
        UNION ALL
        SELECT d."taskId", d."createdAt"
          FROM ${sharedTable("soko_bot_turn")} b
          JOIN ${sharedTable("soko_bot_delegation")} d ON d."turnId" = b."id"
          WHERE b."sokoBotId" = ${bot.id}::uuid
            AND d."action" = 'assign_task' AND d."taskId" IS NOT NULL
      ) h GROUP BY h."taskId"
    ), charged AS (
      SELECT e."id" FROM ${sharedTable("taskEvent")} e
        WHERE e."sokoBotId" = ${bot.id}::uuid AND e."createdAt" >= ${since}
      UNION
      SELECT e."id" FROM handed h
        JOIN ${sharedTable("taskEvent")} e ON e."taskId" = h."taskId"
        WHERE e."coworkerId" IS NOT NULL
          AND e."createdAt" >= ${since} AND e."createdAt" >= h."since"
    ), hired AS (
      SELECT j."id" FROM ${scope.networkTable("Job")} j
        WHERE j."creatorSokoBotId" = ${bot.id}::uuid AND j."createdAt" >= ${since}
      UNION
      SELECT j."id" FROM handed h
        JOIN ${scope.networkTable("Job")} j ON j."taskId" = h."taskId"
        WHERE j."creatorCoworkerId" IS NOT NULL
          AND j."createdAt" >= ${since} AND j."createdAt" >= h."since"
    )
    SELECT (
      (SELECT COALESCE(SUM(u."cents"), 0)
        FROM ${scope.networkTable("soko_bot_usage")} u
        WHERE u."sokoBotId" = ${bot.id}::uuid AND u."createdAt" >= ${since})
      + (SELECT COALESCE(SUM(GREATEST(-t."amount", 0)), 0)
        FROM hired
        JOIN ${scope.networkTable("Job")} j ON j."id" = hired."id"
        JOIN ${scope.networkTable("Transaction")} t ON t."id" = j."transactionId"
        WHERE j."refundedTransactionId" IS NULL)
      + (SELECT COALESCE(SUM(GREATEST(-t."amount", 0)), 0)
        FROM charged e
        JOIN ${scope.networkTable("task_event_charge")} l ON l."taskEventId" = e."id"
        JOIN ${scope.networkTable("Transaction")} t ON t."id" = l."transactionId"
        WHERE NOT EXISTS (SELECT 1 FROM ${scope.networkTable("task_x402_payment")} x
            WHERE x."transactionId" = t."id" AND x."refundTransactionId" IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM ${scope.networkTable("task_payment_claim")} m
            WHERE m."transactionId" = t."id" AND m."refundTransactionId" IS NOT NULL))
      + (SELECT COALESCE(SUM(c."chargedCents"), 0)
        FROM ${sharedTable("contact_people_search")} c
        WHERE c."sokoBotId" = ${bot.id}::uuid AND c."createdAt" >= ${since})
      + (SELECT COALESCE(SUM(COALESCE(p."chargedCents", 0) + CASE
          WHEN p."status" <> 'SUCCEEDED' THEN COALESCE(p."letteringQuoteCents", 0)
          ELSE COALESCE((SELECT SUM(f."chargedCents") FROM ${media} f
            WHERE f."projectId" = p."projectId"
              AND f."idempotencyKey" IN ('studio-lettering:' || p."id", 'studio-realistic:' || p."id")
              AND f."status" NOT IN ('FAILED', 'CANCELED', 'ORPHANED')), 0)
          END), 0)
        FROM ${media} p
        WHERE p."workspaceId" = ${bot.workspaceId}::uuid
          AND p."status" NOT IN ('FAILED', 'CANCELED', 'ORPHANED')
          AND p."createdAt" >= ${since}
          AND p."idempotencyKey" LIKE 'soko-bot:%'
          AND split_part(p."idempotencyKey", ':', 2) IN (
            SELECT b."id"::text FROM ${sharedTable("soko_bot_turn")} b
            WHERE b."sokoBotId" = ${bot.id}::uuid
              AND b."createdAt" >= ${new Date(since.getTime() - DAILY_CREDIT_CAP_WINDOW_MS)}
          ))
    )::bigint AS "cents"
  `;
  const cents = row?.cents ?? 0n;
  return cents > 0n ? cents : 0n;
}

/** The bot's daily limit and what it spent in the last 24 hours, in cents. */
async function capAndSpent(
  client: RawClient,
  sokoBotId: string,
  now: Date,
): Promise<{ capCredits: number; cap: bigint; spent: bigint } | null> {
  const [bot] = await client.$queryRaw<
    { workspaceId: string; dailyCreditCap: number | null }[]
  >`
    SELECT "workspaceId", "dailyCreditCap" FROM ${sharedTable("soko_bot")}
    WHERE "id" = ${sokoBotId}::uuid
  `;
  if (!bot || bot.dailyCreditCap === null) return null;
  const spent = await botCreditsSpentSince(
    client,
    { id: sokoBotId, workspaceId: bot.workspaceId },
    new Date(now.getTime() - DAILY_CREDIT_CAP_WINDOW_MS),
  );
  return {
    capCredits: bot.dailyCreditCap,
    cap: convertCreditsToCents(bot.dailyCreditCap),
    spent,
  };
}

/**
 * Why this bot may not spend `cents` more now, or null when it may. A bot
 * without a limit always may. `cents` 0 asks whether anything is left.
 */
export async function dailyCreditCapRefusal(
  client: RawClient,
  sokoBotId: string,
  cents: bigint,
  now = new Date(),
): Promise<string | null> {
  const found = await capAndSpent(client, sokoBotId, now);
  if (!found) return null;
  const { capCredits, cap, spent } = found;
  if (cents === 0n ? spent < cap : spent + cents <= cap) return null;
  const left = spent < cap ? credits(cap - spent) : 0;
  return `This Soko Bot's daily credit limit is ${capCredits} credits; it spent ${credits(spent)} in the last 24 hours, so ${left} are left. Nothing was charged. The owner can raise the limit in the bot's settings.`;
}

/**
 * Refuses a spend of `cents` over the bot's daily limit. Run it in the
 * Serializable transaction that writes the spend: two spends then conflict,
 * and the later one counts the first. No bot, or a price of 0, always passes.
 */
export async function requireDailyCredits(
  tx: RawClient,
  sokoBotId: string | null | undefined,
  cents: bigint,
): Promise<void> {
  if (!sokoBotId || cents <= 0n) return;
  const refusal = await dailyCreditCapRefusal(tx, sokoBotId, cents);
  if (refusal) throw unprocessableEntity(refusal);
}

/**
 * What a Coworker is told when its charge is over the limit. It names no
 * amount: the Task's readers, a third-party vendor among them, may not know
 * what the bot spends.
 */
const COWORKER_OVER_LIMIT =
  "This charge is over the daily credit limit of the Soko Bot that created or assigned this Task. Nothing was charged.";

/**
 * The comment on a Task that such a charge paused. `tasksPausedByDailyLimit`
 * knows the pause by this exact text: after a change, Tasks paused before it
 * count as paused for a short balance.
 */
export const DAILY_LIMIT_PAUSE_COMMENT = `${COWORKER_OVER_LIMIT} The Task stays paused. Once the limit has room again, or the bot's owner raises it, set the Task to Ready to continue.`;

/**
 * Which of these OUT_OF_CREDITS Tasks a bot's daily limit paused, not a short
 * balance: their latest pause carries `DAILY_LIMIT_PAUSE_COMMENT` after it.
 */
export async function tasksPausedByDailyLimit(
  client: RawClient,
  taskIds: string[],
): Promise<Set<string>> {
  if (taskIds.length === 0) return new Set();
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT p."taskId" AS "id" FROM (
      SELECT DISTINCT ON (e."taskId") e."taskId", e."status"
      FROM ${sharedTable("taskEvent")} e
      WHERE e."taskId" = ANY(${taskIds}::text[])
        AND (e."status" = 'OUT_OF_CREDITS' OR (
          e."comment" = ${DAILY_LIMIT_PAUSE_COMMENT} AND e."status" IS NULL
          AND e."userId" IS NULL AND e."coworkerId" IS NULL AND e."sokoBotId" IS NULL))
      ORDER BY e."taskId", e."createdAt" DESC, e."id" DESC
    ) p WHERE p."status" IS NULL
  `;
  return new Set(rows.map(({ id }) => id));
}

/**
 * The bot whose daily limit refuses a Coworker's charge of `cents` on this
 * Task, or null when none does. A Task counts for the bot that created it and
 * for each bot that assigned it, as `botCreditsSpentSince` counts it. Run it
 * in the Serializable transaction that writes the charge.
 */
export async function botRefusingTaskCharge(
  client: RawClient,
  taskId: string,
  cents: bigint,
): Promise<string | null> {
  if (cents <= 0n) return null;
  const bots = await client.$queryRaw<{ id: string }[]>`
    SELECT b."id" FROM ${sharedTable("soko_bot")} b
    WHERE b."dailyCreditCap" IS NOT NULL AND b."archivedAt" IS NULL
      AND b."id" IN (
        SELECT k."creatorSokoBotId" FROM ${sharedTable("task")} k
          WHERE k."id" = ${taskId}
        UNION
        SELECT t."sokoBotId" FROM ${sharedTable("soko_bot_delegation")} d
          JOIN ${sharedTable("soko_bot_turn")} t ON t."id" = d."turnId"
          WHERE d."taskId" = ${taskId} AND d."action" = 'assign_task')
    ORDER BY b."id"
  `;
  for (const { id } of bots)
    if (await dailyCreditCapRefusal(client, id, cents)) return id;
  return null;
}

/** The 422 for a Coworker's charge over the limit, answered like a short balance. */
export function coworkerOverLimit() {
  return unprocessableEntity(COWORKER_OVER_LIMIT, {
    kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE,
  });
}

/** Refuses a Coworker's Agent hire on a Task over the limit of its bots. */
export async function requireTaskDailyCredits(
  client: RawClient,
  taskId: string,
  cents: bigint,
): Promise<void> {
  if (await botRefusingTaskCharge(client, taskId, cents))
    throw coworkerOverLimit();
}

/**
 * `requireDailyCredits` for a media job, whose key names the turn that asked
 * for it (`soko-bot:<turnId>:…`), as `botCreditsSpentSince` reads it.
 */
export async function requireDailyCreditsForMedia(
  tx: Prisma.TransactionClient,
  job: { workspaceId: string; idempotencyKey: string },
  cents: bigint,
): Promise<void> {
  const [prefix, turnId] = job.idempotencyKey.split(":");
  // Members choose their own keys over HTTP: not every one names a turn.
  if (cents <= 0n || prefix !== "soko-bot" || !isUuid(turnId)) return;
  const turn = await tx.sokoBotTurn.findFirst({
    where: { id: turnId, workspaceId: job.workspaceId },
    select: { sokoBotId: true },
  });
  await requireDailyCredits(tx, turn?.sokoBotId, cents);
}

/** Credits for a message, to two decimals. */
function credits(cents: bigint): number {
  return Math.round(convertCentsToCredits(cents) * 100) / 100;
}

/** Cents the bot may still spend under its daily limit; null: no limit. */
export async function dailyCreditCentsLeft(
  sokoBotId: string,
  now = new Date(),
): Promise<bigint | null> {
  const found = await capAndSpent(prisma, sokoBotId, now);
  if (!found) return null;
  return found.spent < found.cap ? found.cap - found.spent : 0n;
}

/** `dailyCreditCapRefusal` outside a transaction. */
export function dailyCreditCapRefusalNow(
  sokoBotId: string,
  cents: bigint,
): Promise<string | null> {
  return dailyCreditCapRefusal(prisma, sokoBotId, cents);
}
