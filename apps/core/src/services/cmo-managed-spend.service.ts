import { randomUUID } from "node:crypto";
import type { CmoAdReservation, CmoManagedAds } from "@sokosumi/database";
import { z } from "zod";
import { waitForZernioJob, zernioRequest } from "@/clients/zernio.client";
import prisma from "@/lib/db/prisma";
import { CmoConflictError } from "./cmo-cuso.service";
import { setManagedMonthlyCap } from "./cmo-managed-campaign.service";
import { syncLockService } from "./sync-lock.service";

const cents = z.int().nonnegative();
const budgetSchema = z.object({
  currency: z.enum(["USD", "usd"]),
  feeBps: z.literal(0),
  balanceCents: z.int(),
  owedCents: cents,
  state: z.string(),
  accounts: z.array(
    z.object({
      id: z.string(),
      profileId: z.string(),
      enrollmentId: z.string().nullable(),
      platform: z.string(),
      platformAdAccountId: z.string().nullable(),
      accountId: z.string().nullable(),
      status: z.string(),
      transition: z.string().nullable(),
      state: z.string(),
      monthlyCapCents: cents.nullable(),
      spendMonthCents: cents,
    }),
  ),
});
const statementSchema = z.object({
  currency: z.literal("usd"),
  feeBps: z.literal(0),
  accounts: z.array(
    z.object({
      managedAdAccountId: z.string(),
      enrollmentId: z.string().nullable(),
      spendCents: cents,
      feeCents: cents,
      days: z.array(
        z.object({ day: z.iso.date(), spendCents: cents, final: z.boolean() }),
      ),
    }),
  ),
});
type Account = CmoManagedAds;
const dayMs = 86400000;
function isoDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

export async function stopManagedSpend(projectId: string) {
  const account = await prisma.cmoManagedAds.findUnique({
    where: { projectId },
  });
  if (!account?.platformAdAccountId) return;
  const job = await zernioRequest(
    `/ad-accounts/${encodeURIComponent(account.platformAdAccountId)}/spend-stops`,
    { method: "POST", idempotencyKey: randomUUID() },
  );
  await waitForZernioJob(job);
}

export async function readBudget(account: Account) {
  const parsed = budgetSchema.safeParse(
    await zernioRequest("/ads/managed-budget"),
  );
  if (!parsed.success)
    throw new CmoConflictError(
      "Could not confirm USD billing with a 0% ad fee. Contact support.",
    );
  const pool = parsed.data;
  const remote = pool.accounts.find(
    (row) => row.id === account.managedAccountId,
  );
  if (
    !remote ||
    remote.platform !== "googleads" ||
    remote.accountId !== account.accountId ||
    remote.enrollmentId !== account.enrollmentId ||
    remote.profileId !== account.profileId ||
    !account.platformAdAccountId ||
    remote.platformAdAccountId !== account.platformAdAccountId
  )
    throw new CmoConflictError(
      "We could not confirm this project's Google Ads account.",
    );
  return { pool, remote };
}

// UTC is fixed when opening the account. Hold all of this month's reservations
// until its last day has settled, including paused and timed-out creations.
export function adFunds(input: {
  now: Date;
  paidCents: number;
  capCents: number;
  spendCents: number;
  monthSpendCents: number;
  reservations: Pick<CmoAdReservation, "reservedCents" | "endDate">[];
}) {
  const month = isoDay(input.now).slice(0, 7);
  const held = input.reservations.reduce(
    (total, row) =>
      row.endDate.startsWith(month) ? total + row.reservedCents : total,
    0,
  );
  const balanceCents = Math.max(0, input.paidCents - input.spendCents);
  const reservedCents = Math.max(0, held - input.monthSpendCents);
  return {
    balanceCents,
    reservedCents,
    availableCents: Math.max(
      0,
      Math.min(
        balanceCents - reservedCents,
        input.capCents - Math.max(held, input.monthSpendCents),
      ),
    ),
  };
}

export function fundedPeriod(
  now: Date,
  availableCents: number,
  dailyCents: number,
) {
  const monthEnd = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
  );
  const maximum = 2 * dailyCents;
  const days = Math.min(
    monthEnd.getUTCDate() - now.getUTCDate() + 1,
    Math.floor(availableCents / maximum),
  );
  if (
    !Number.isSafeInteger(dailyCents) ||
    dailyCents <= 0 ||
    !Number.isSafeInteger(days) ||
    days < 1
  )
    throw new CmoConflictError(
      "Add money or raise your Google limit to cover at least twice the daily budget.",
    );
  return {
    endDate: isoDay(new Date(now.getTime() + (days - 1) * dayMs)),
    reservedCents: days * maximum,
  };
}

export async function readAdFunds(account: Account, now = new Date()) {
  const from = new Date(account.createdAt);
  from.setUTCHours(0, 0, 0, 0);
  const query = new URLSearchParams({
    from: from.toISOString(),
    to: now.toISOString(),
    currency: "usd",
  });
  const [payments, reservations, statement, { pool, remote }] =
    await Promise.all([
      prisma.cmoAdPayment.findMany({
        where: { projectId: account.projectId },
        select: { amountCents: true, paidAt: true, reversedAt: true },
      }),
      prisma.cmoAdReservation.findMany({
        where: { accountId: account.id },
        select: { endDate: true, reservedCents: true },
      }),
      zernioRequest(`/ads/managed-spend-statement?${query}`).then((data) =>
        statementSchema.parse(data),
      ),
      readBudget(account),
    ]);
  const row = statement.accounts.find(
    (item) => item.managedAdAccountId === account.managedAccountId,
  );
  const month = isoDay(now).slice(0, 7);
  if (
    row &&
    (row.enrollmentId !== account.enrollmentId ||
      row.feeCents !== 0 ||
      row.spendCents !== row.days.reduce((sum, d) => sum + d.spendCents, 0))
  )
    throw new CmoConflictError("Ad spend needs review. Contact support.");
  const priorPending =
    reservations.some(
      (r) =>
        r.endDate.slice(0, 7) < month &&
        now.getTime() < Date.parse(r.endDate) + 5 * dayMs,
    ) || row?.days.some((d) => !d.final && d.day.slice(0, 7) < month);
  const blocked = payments.some((p) => p.reversedAt !== null);
  const paidCents = payments.reduce(
    (sum, p) => (p.paidAt && !p.reversedAt ? sum + p.amountCents : sum),
    0,
  );
  const reportedMonth =
    row?.days.reduce(
      (sum, d) => (d.day.startsWith(month) ? sum + d.spendCents : sum),
      0,
    ) ?? 0;
  const monthSpendCents = Math.max(remote.spendMonthCents, reportedMonth);
  const spendCents = (row?.spendCents ?? 0) + monthSpendCents - reportedMonth;
  const funds = adFunds({
    now,
    paidCents,
    capCents: account.monthlyCapCents ?? 0,
    spendCents,
    monthSpendCents,
    reservations,
  });
  const holdReason = blocked
    ? "A payment was reversed. Contact support before spending again."
    : priorPending
      ? "Google is still settling last month's spend. Check again in a few days."
      : null;
  return {
    pool,
    remote,
    monthSpendCents,
    paymentReversed: blocked,
    funding: {
      ...funds,
      availableCents: holdReason ? 0 : funds.availableCents,
      holdReason,
      spendCents,
      updatedAt: now.toISOString(),
    },
  };
}

export async function requireNoReversal(projectId: string) {
  if (
    await prisma.cmoAdPayment.findFirst({
      where: { projectId, reversedAt: { not: null } },
      select: { id: true },
    })
  )
    throw new CmoConflictError("A payment was reversed. Contact support.");
}

export async function reserveAd(input: {
  account: Account;
  strategyId: string;
  entryId: string;
  dailyCents: number;
}) {
  const { account, strategyId, entryId, dailyCents } = input;
  const platformId = account.platformAdAccountId;
  if (!platformId || !account.monthlyCapCents)
    throw new CmoConflictError("Set a monthly Google Ads limit first.");
  // One workspace balance backs every project. Serialize only admission to
  // that pool. Project locks still cover campaign creation and activation.
  const lock = await syncLockService
    .acquireLock("cmo:managed-ad-reservations")
    .catch((error) => {
      if (error instanceof Error && error.message === "LOCK_IS_LOCKED")
        throw new CmoConflictError(
          "Another campaign is reserving funds. Try again shortly.",
        );
      throw error;
    });
  try {
    const now = new Date();
    const key = { accountId: account.id, strategyId, entryId };
    const [existing, { pool, remote, funding, monthSpendCents }, holds] =
      await Promise.all([
        prisma.cmoAdReservation.findUnique({
          where: { accountId_strategyId_entryId: key },
        }),
        readAdFunds(account, now),
        prisma.cmoAdReservation.aggregate({
          where: {
            endDate: { gte: isoDay(new Date(now.getTime() - 4 * dayMs)) },
          },
          _sum: { reservedCents: true },
        }),
      ]);
    if (funding.holdReason) throw new CmoConflictError(funding.holdReason);
    if (
      remote.status !== "active" ||
      remote.state !== "open" ||
      remote.transition ||
      !["active", "low"].includes(pool.state) ||
      pool.owedCents
    )
      throw new CmoConflictError(
        "Google Ads is paused or waiting for billing. Refresh setup before launching.",
      );
    if (
      existing &&
      (existing.endDate < isoDay(now) || existing.dailyCents !== dailyCents)
    )
      throw new CmoConflictError(
        "This ad's funded dates or budget changed. Use a new draft.",
      );
    const period =
      existing ?? fundedPeriod(now, funding.availableCents, dailyCents);
    const total =
      (holds._sum.reservedCents ?? 0) + (existing ? 0 : period.reservedCents);
    if (pool.balanceCents < total)
      throw new CmoConflictError(
        "Ad funding is waiting for confirmation. Try again later.",
      );
    const cap = Math.min(
      account.monthlyCapCents,
      monthSpendCents + funding.balanceCents,
    );
    if (
      cap < 100 ||
      monthSpendCents >= cap ||
      funding.reservedCents > funding.balanceCents ||
      funding.reservedCents + monthSpendCents > cap
    )
      throw new CmoConflictError(
        "No ad balance is available under this month's limit.",
      );
    if (remote.monthlyCapCents !== cap) {
      await setManagedMonthlyCap(platformId, cap);
      const confirmed = await readBudget(account);
      if (
        confirmed.remote.monthlyCapCents !== cap ||
        confirmed.remote.status !== "active" ||
        confirmed.remote.transition
      )
        throw new CmoConflictError(
          "Waiting for Google Ads to confirm your limit. Try again shortly.",
        );
    }
    if (isoDay(now) !== isoDay(new Date()))
      throw new CmoConflictError("The billing day changed. Try again.");
    return (
      existing ??
      (await prisma.cmoAdReservation.create({
        data: {
          ...key,
          dailyCents,
          reservedCents: period.reservedCents,
          endDate: period.endDate,
        },
      }))
    );
  } finally {
    await syncLockService.releaseLock(lock.key, lock.ownerToken);
  }
}
