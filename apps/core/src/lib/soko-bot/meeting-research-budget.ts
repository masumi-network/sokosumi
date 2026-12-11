import type { Prisma } from "@sokosumi/database";
import type { NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";

/**
 * The paid x402 research call of a brief sends a guest's name, company,
 * role and LinkedIn URL. A longer request carries more than that, which mail
 * or a calendar title could have written.
 */
export const X402_RESEARCH_MAX_REQUEST_CHARS = 500;

/**
 * What x402 Jobs this bot created since `since` charged, and how many there
 * are. Refunded ones count too: overcounting keeps a brief under its budget.
 * Raw SQL on the Network tables, so a debit transaction reads them in both
 * schema layouts.
 */
export async function botX402ChargedSince(
  client: Pick<Prisma.TransactionClient, "$queryRaw">,
  scope: NetworkScope,
  sokoBotId: string,
  since: Date,
): Promise<{ cents: bigint; jobs: number }> {
  const [row] = await client.$queryRaw<
    { cents: bigint | null; jobs: number | null }[]
  >`
    SELECT COALESCE(SUM(-t."amount"), 0)::bigint AS "cents",
      COUNT(j."id")::int AS "jobs"
    FROM ${scope.networkTable("Job")} j
    LEFT JOIN ${scope.networkTable("Transaction")} t ON t."id" = j."transactionId"
    WHERE j."creatorSokoBotId" = ${sokoBotId}::uuid
      AND j."x402IdempotencyKey" IS NOT NULL
      AND j."createdAt" >= ${since}
  `;
  const cents = row?.cents ?? 0n;
  return { cents: cents > 0n ? cents : 0n, jobs: row?.jobs ?? 0 };
}

/**
 * What one-person Contacts web lookups in this workspace charged since
 * `since`, whoever asked: more than the brief spent, never less.
 */
export async function enrichChargedSince(
  workspaceId: string,
  since: Date,
): Promise<bigint> {
  const sum = await prisma.contactPeopleSearch.aggregate({
    where: { workspaceId, contactId: { not: null }, createdAt: { gte: since } },
    _sum: { chargedCents: true },
  });
  return sum._sum.chargedCents ?? 0n;
}
