import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { convertCentsToCredits } from "@sokosumi/utils";
import { REFUND_PART_SEPARATOR } from "@/helpers/compensating-refund";
import { refundParts, turnCharges } from "@/lib/credits/commercial-funding";
import {
  createNetworkScope,
  type MainnetScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { labTurnTree } from "@/lib/soko-bot/lab-turns";
import {
  roundCredits,
  splitTaskChargeUnits,
  taskCreditsCharged,
} from "@/lib/soko-bot/task-charges";

/**
 * What one bot has spent since it was created.
 *
 * Three separate model calls make up a turn — the agent loop, the classifier
 * that routes it and the judge that scores it — and only the first is billed.
 * `costUsd` is therefore what the tokens cost, `credits` is what the
 * owner actually paid, and they do not match: `sokoBotUsageCents` applies a
 * per-turn floor, so a turn costing a hundredth of a cent still bills the
 * minimum.
 */
export interface SokoBotUsageTotals {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Every token the bot has spent, cache reads included. */
  totalTokens: number;
  /** What those tokens cost, agent loop plus classifier plus judge. */
  costUsd: number;
  /** The billed share of `costUsd` — the agent loop alone. */
  billableCostUsd: number;
  /**
   * What the owner was actually charged for the bot's own turns, from the
   * usage ledger. Credits, not cents: cents are the stored unit and never
   * cross the API boundary.
   */
  credits: number;
  /** Charged on Coworker Tasks the bot created or assigned and Agents it hired. */
  delegatedCredits: number;
  /** `credits` plus `delegatedCredits`: everything the bot spent. */
  totalCredits: number;
}

/** Delegation actions that hand work to someone who charges for it. */
const SPENDING_TASK_ACTIONS = ["create_task", "assign_task"];

async function additionalRefunds(
  scope: MainnetScope,
  refundedJobIds: string[],
) {
  const otherRefundParts = new Map<string, bigint>();
  if (refundedJobIds.length > 0) {
    const parts = await refundParts(scope, refundedJobIds);
    for (const { referenceId, amount } of parts) {
      const jobId = referenceId?.split(REFUND_PART_SEPARATOR)[0] ?? "";
      otherRefundParts.set(jobId, (otherRefundParts.get(jobId) ?? 0n) + amount);
    }
  }
  return otherRefundParts;
}

async function splitDelegatedUnits(scope: MainnetScope, sokoBotId: string) {
  const delegations = await scope.networkDb.$queryRaw<
    {
      taskId: string | null;
      jobId: string | null;
      charge: bigint | null;
      refund: bigint | null;
    }[]
  >`
    SELECT d."taskId", job.id AS "jobId",
      (SELECT amount FROM ${scope.networkTable("Transaction")} WHERE id = job."transactionId") AS charge,
      (SELECT amount FROM ${scope.networkTable("Transaction")} WHERE id = job."refundedTransactionId") AS refund
    FROM ${sharedTable("soko_bot_delegation")} d
    LEFT JOIN ${scope.networkTable("soko_bot_delegation_job")} l ON l."delegationId" = d.id AND l.network = d.network
    LEFT JOIN ${scope.networkTable("Job")} job ON job.id = l."jobId"
    WHERE d."turnId" = ANY(ARRAY(
      SELECT id FROM ${sharedTable("soko_bot_turn")} WHERE "sokoBotId" = ${sokoBotId}::uuid
    ))
      AND ((d."taskId" IS NOT NULL AND d.action = ANY(${SPENDING_TASK_ACTIONS}::text[]))
        OR (l."jobId" IS NOT NULL AND d.action = 'hire_agent'))
  `;
  const taskIds = [
    ...new Set(delegations.flatMap(({ taskId }) => (taskId ? [taskId] : []))),
  ];
  let units = 0n;
  for (const charged of (await splitTaskChargeUnits(taskIds)).values())
    units += charged;
  const parts = await additionalRefunds(
    scope,
    delegations.flatMap(({ jobId, refund }) =>
      jobId !== null && refund !== null ? [jobId] : [],
    ),
  );
  for (const { jobId, charge, refund } of delegations) {
    if (jobId === null) continue;
    const net = -(charge ?? 0n) - (refund ?? 0n) - (parts.get(jobId) ?? 0n);
    if (net > 0n) units += net;
  }
  return units;
}

async function delegatedCreditsSpent(
  scope: MainnetScope,
  sokoBotId: string,
): Promise<number> {
  const delegations = await prisma.sokoBotDelegation
    .findMany({
      where: {
        turn: { sokoBotId },
        OR: [
          { taskId: { not: null }, action: { in: SPENDING_TASK_ACTIONS } },
          { jobLink: { isNot: null }, action: "hire_agent" },
        ],
      },
      select: {
        taskId: true,
        jobLink: {
          select: {
            job: {
              select: {
                id: true,
                transaction: { select: { amount: true } },
                refundedTransaction: { select: { amount: true } },
              },
            },
          },
        },
      },
    })
    .then((rows) =>
      rows.map(({ taskId, jobLink }) => ({
        taskId,
        job: jobLink?.job ?? null,
      })),
    );
  const taskIds = [
    ...new Set(delegations.flatMap((d) => (d.taskId ? [d.taskId] : []))),
  ];
  let credits = 0;
  for (const charged of (await taskCreditsCharged(taskIds)).values())
    credits += charged;
  // A split refund links one part to the Job; the others carry the Job id
  // in their bucket's referenceId (`createCompensatingRefund`).
  const refundedJobIds = delegations.flatMap(({ job }) =>
    job?.refundedTransaction ? [job.id] : [],
  );
  const otherRefundParts = await additionalRefunds(scope, refundedJobIds);
  for (const { job } of delegations) {
    const net =
      -(job?.transaction?.amount ?? 0n) -
      (job?.refundedTransaction?.amount ?? 0n) -
      (job ? (otherRefundParts.get(job.id) ?? 0n) : 0n);
    if (net > 0n) credits += convertCentsToCredits(net);
  }
  return credits;
}

interface UsageRow {
  turns: bigint;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsdMicros: bigint | null;
  overheadCostUsdMicros: bigint | null;
}

function asNumber(value: number | bigint | null): number {
  return value === null ? 0 : Number(value);
}

/**
 * Summed in SQL rather than in memory: a bot accumulates turns for as long as
 * it exists, and this is read on a page load.
 *
 * The token counts live inside the `usage` JSON because that column is the
 * per-turn record the API already returns, and duplicating them into scalar
 * columns would leave two things to keep in step. Postgres sums them directly.
 */
export async function sokoBotUsageTotals(
  sokoBotId: string,
): Promise<SokoBotUsageTotals> {
  const [row] = await prisma.$queryRaw<UsageRow[]>`
    SELECT
      COUNT(*)                                                          AS "turns",
      SUM(COALESCE(("usage" ->> 'inputTokens')::numeric, 0))::bigint    AS "inputTokens",
      SUM(COALESCE(("usage" ->> 'outputTokens')::numeric, 0))::bigint   AS "outputTokens",
      SUM(COALESCE(("usage" ->> 'cacheReadTokens')::numeric, 0))::bigint  AS "cacheReadTokens",
      SUM(COALESCE(("usage" ->> 'cacheWriteTokens')::numeric, 0))::bigint AS "cacheWriteTokens",
      SUM(COALESCE("costUsdMicros", 0))                                 AS "costUsdMicros",
      SUM(COALESCE("overheadCostUsdMicros", 0))                         AS "overheadCostUsdMicros"
    FROM ${sharedTable("soko_bot_turn")}
    WHERE "sokoBotId" = ${sokoBotId}::uuid
  `;

  const scope = createNetworkScope("mainnet");
  const charged = await turnCharges(scope, sokoBotId);

  const ownUnits = charged._sum.cents ?? 0n;
  let creditTotals: Pick<
    SokoBotUsageTotals,
    "credits" | "delegatedCredits" | "totalCredits"
  >;
  // Converted here rather than in the response producer so the only number
  // that leaves this service is already the user-facing one.
  if (networkUsesSharedSchema()) {
    const ownCredits = convertCentsToCredits(ownUnits);
    const delegatedCredits = await delegatedCreditsSpent(scope, sokoBotId);
    creditTotals = {
      credits: roundCredits(ownCredits),
      delegatedCredits: roundCredits(delegatedCredits),
      totalCredits: roundCredits(ownCredits + delegatedCredits),
    };
  } else {
    const delegatedUnits = await splitDelegatedUnits(scope, sokoBotId);
    creditTotals = {
      credits: roundCredits(convertCentsToCredits(ownUnits)),
      delegatedCredits: roundCredits(convertCentsToCredits(delegatedUnits)),
      totalCredits: roundCredits(
        convertCentsToCredits(ownUnits + delegatedUnits),
      ),
    };
  }

  const inputTokens = asNumber(row?.inputTokens ?? null);
  const outputTokens = asNumber(row?.outputTokens ?? null);
  const cacheReadTokens = asNumber(row?.cacheReadTokens ?? null);
  const cacheWriteTokens = asNumber(row?.cacheWriteTokens ?? null);
  const billableMicros = asNumber(row?.costUsdMicros ?? null);
  const overheadMicros = asNumber(row?.overheadCostUsdMicros ?? null);

  return {
    turns: asNumber(row?.turns ?? null),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens:
      inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    costUsd: (billableMicros + overheadMicros) / 1e6,
    billableCostUsd: billableMicros / 1e6,
    ...creditTotals,
  };
}

/**
 * One UTC day of the fleet: who wrote to a bot, and what the turns cost.
 * CMO.xyz bots (Cuso) are left out of every count and add up in `cmoCostUsd`.
 */
export interface SokoBotFleetDay {
  /** YYYY-MM-DD, UTC. */
  day: string;
  /** People whose own chat message started a turn; bot hops and lab runs excluded. */
  users: number;
  /** Turns those messages started. */
  messages: number;
  /** Every customer turn that day, background work included. */
  turns: number;
  totalTokens: number;
  /**
   * Turn cost (agent loop, classifier, judge and in-turn checks) of
   * customers' Soko Bots. Work outside a turn is not in it: Cuso's style,
   * industry and picture checks, the month writer, image and video jobs.
   */
  costUsd: number;
  /** The same for customers' CMO.xyz bots (Cuso). */
  cmoCostUsd: number;
  /** Turn cost of eval lanes and behaviour-lab runs, both lines. */
  evalCostUsd: number;
}

interface FleetDayRow {
  day: string;
  users: bigint;
  messages: bigint;
  turns: bigint;
  totalTokens: bigint | null;
  costUsdMicros: bigint | null;
  cmoCostUsdMicros: bigint | null;
  evalCostUsdMicros: bigint | null;
}

/** The last `days` UTC days, oldest first, with empty days as zeros. */
export async function sokoBotFleetDays(
  days: number,
): Promise<SokoBotFleetDay[]> {
  const start = Prisma.sql`date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => ${days - 1})`;
  const rows = await prisma.$queryRaw<FleetDayRow[]>`
    WITH RECURSIVE ${labTurnTree(Prisma.sql`t."createdAt" >= ${start}`)},
    days AS (
      SELECT generate_series(
        ${start},
        date_trunc('day', now() AT TIME ZONE 'UTC'),
        interval '1 day'
      ) AS day
    ),
    turns AS (
      SELECT
        date_trunc('day', t."createdAt") AS day,
        t."requestedByUserId",
        -- Lab turns, the runs they started, and eval lanes are ours, not a
        -- customer's.
        (
          EXISTS (SELECT 1 FROM lab_tree l WHERE l."id" = t."id")
          OR EXISTS (
            SELECT 1 FROM ${sharedTable("eval_lane")} e WHERE e."workspaceId" = b."workspaceId"
          )
        ) AS "ours",
        t."source" = 'CHAT'
          AND t."chainDepth" = 0
          AND t."parentTurnId" IS NULL
          AND t."requestedByUserId" IS NOT NULL
          AS "chat",
        COALESCE((t."usage" ->> 'inputTokens')::numeric, 0)
          + COALESCE((t."usage" ->> 'outputTokens')::numeric, 0)
          + COALESCE((t."usage" ->> 'cacheReadTokens')::numeric, 0)
          + COALESCE((t."usage" ->> 'cacheWriteTokens')::numeric, 0) AS tokens,
        COALESCE(t."costUsdMicros", 0) + t."overheadCostUsdMicros" AS micros,
        COALESCE(b."versionId" = ANY(${[...CMO_SOKO_BOT_VERSION_IDS]}), false) AS "cmo"
      FROM ${sharedTable("soko_bot_turn")} t
      JOIN ${sharedTable("soko_bot")} b ON b."id" = t."sokoBotId"
      WHERE t."createdAt" >= ${start}
    )
    SELECT
      to_char(d.day, 'YYYY-MM-DD') AS "day",
      COUNT(DISTINCT t."requestedByUserId") FILTER (WHERE t."chat" AND NOT t."ours" AND NOT t."cmo") AS "users",
      COUNT(t.day) FILTER (WHERE t."chat" AND NOT t."ours" AND NOT t."cmo") AS "messages",
      COUNT(t.day) FILTER (WHERE NOT t."ours" AND NOT t."cmo") AS "turns",
      SUM(t.tokens) FILTER (WHERE NOT t."ours" AND NOT t."cmo")::bigint AS "totalTokens",
      SUM(t.micros) FILTER (WHERE NOT t."ours" AND NOT t."cmo")::bigint AS "costUsdMicros",
      SUM(t.micros) FILTER (WHERE NOT t."ours" AND t."cmo")::bigint AS "cmoCostUsdMicros",
      SUM(t.micros) FILTER (WHERE t."ours")::bigint AS "evalCostUsdMicros"
    FROM days d
    LEFT JOIN turns t ON t.day = d.day
    GROUP BY d.day
    ORDER BY d.day
  `;
  return rows.map((row) => ({
    day: row.day,
    users: Number(row.users),
    messages: Number(row.messages),
    turns: Number(row.turns),
    totalTokens: asNumber(row.totalTokens),
    costUsd: asNumber(row.costUsdMicros) / 1e6,
    cmoCostUsd: asNumber(row.cmoCostUsdMicros) / 1e6,
    evalCostUsd: asNumber(row.evalCostUsdMicros) / 1e6,
  }));
}
