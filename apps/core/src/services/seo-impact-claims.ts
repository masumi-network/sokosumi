import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@sokosumi/database";
import { getEnv } from "@/config/env";
import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import {
  SEO_IMPACT_FINAL_STATES,
  type SeoImpactInput,
  type SeoImpactResult,
  seoImpactInputSchema,
} from "@/schemas/seo-impact-worker.schema";
import { projectAccount } from "./seo-impact.service";
import { seoQueueWorkspace } from "./seo-queue-access";

/** A claim ends this long after it starts, and another claim can take the change. Not calibrated. */
export const SEO_IMPACT_CLAIM_MS = 30 * 60_000;
/** Claims of one change: after the last one ends without a verdict, the change ends. Not calibrated. */
export const SEO_IMPACT_MAX_CLAIMS = 3;
/** Rows tried when concurrent claims take the oldest first. */
const CLAIM_RACE_ATTEMPTS = 5;
// Retiring a denied row is progress, not a race. Bound cleanup work per request.
const MAX_RETIRED_PER_CLAIM = 25;

const changeSelect = {
  id: true,
  projectId: true,
  changedAt: true,
  changeSource: true,
  pageUrl: true,
  measuredUrl: true,
  property: true,
  updatedAt: true,
  input: true,
} satisfies Prisma.ProjectSeoImpactVerdictSelect;

async function accessibleProject(
  tx: Prisma.TransactionClient,
  vendorId: string,
  projectId: string,
) {
  return tx.project.findUnique({
    where: {
      id: projectId,
      closingAt: null,
      closedAt: null,
      workspace: seoQueueWorkspace(vendorId),
    },
    select: { id: true },
  });
}

async function claimAccess(
  tx: Prisma.TransactionClient,
  vendorId: string,
  row: Prisma.ProjectSeoImpactVerdictGetPayload<{
    select: typeof changeSelect;
  }>,
  input: SeoImpactInput,
) {
  const page = URL.parse(row.measuredUrl ?? row.pageUrl);
  if (!page) return "denied";
  page.hash = "";
  if (
    input.impactId !== row.id ||
    input.property !== row.property ||
    input.pageUrl !== page.href ||
    input.changeSource !== row.changeSource ||
    input.changedAt !== row.changedAt.toISOString() ||
    !gscPropertyCovers(input.property, [page.href])
  )
    return "denied";
  if (!(await accessibleProject(tx, vendorId, row.projectId))) return "denied";
  const account = await projectAccount(row.projectId, tx);
  if (typeof account === "string") return "denied";
  // A new connection can start a fresh measurement, never inherit an old one.
  return account.connectedAt.getTime() > Date.parse(input.readAt)
    ? "refresh"
    : "allowed";
}

const unclaimed = (now: Date): Prisma.ProjectSeoImpactVerdictWhereInput => ({
  state: "ready",
  OR: [{ claimedUntil: null }, { claimedUntil: { lte: now } }],
});
const claimable = (now: Date): Prisma.ProjectSeoImpactVerdictWhereInput => ({
  ...unclaimed(now),
  attempts: { lt: SEO_IMPACT_MAX_CLAIMS },
});

/**
 * Gives the worker the oldest ready change for a time. A claim that ends
 * without a verdict lets a later claim take the change. Its claimId may
 * submit a new verdict only until the lease ends.
 */
export async function claimSeoImpact(vendorId: string, now: Date = new Date()) {
  const env = getEnv();
  if (!env.SEO_IMPACT_TRACKING_ENABLED || !env.SEO_IMPACT_DISPATCH_ENABLED)
    return null;
  await prisma.projectSeoImpactVerdict.updateMany({
    where: { ...unclaimed(now), attempts: { gte: SEO_IMPACT_MAX_CLAIMS } },
    data: { state: "not_measurable", reason: "worker_failed" },
  });
  for (
    let attempt = 0, retired = 0;
    attempt < CLAIM_RACE_ATTEMPTS && retired < MAX_RETIRED_PER_CLAIM;
  ) {
    const row = await prisma.projectSeoImpactVerdict.findFirst({
      where: claimable(now),
      orderBy: [{ windowEnd: "asc" }, { id: "asc" }],
      select: { ...changeSelect, attempts: true },
    });
    if (!row) return null;
    const parsed = seoImpactInputSchema.safeParse(row.input);
    if (!parsed.success) {
      // Stored under older rules: the next tick prepares it again, and the
      // queue serves the other changes meanwhile. updatedAt keeps an input
      // prepared since this read, and the ended claim's verdict gets 404.
      const invalid = await prisma.projectSeoImpactVerdict.updateMany({
        where: { id: row.id, state: "ready", updatedAt: row.updatedAt },
        data: {
          state: "waiting_window",
          input: Prisma.DbNull,
          claimId: null,
          claimedUntil: null,
          // The claims of the old input count nothing against the new one.
          attempts: 0,
        },
      });
      if (invalid.count) retired++;
      else attempt++;
      continue;
    }
    const input = parsed.data;
    const claimId = randomUUID();
    const claimedUntil = new Date(now.getTime() + SEO_IMPACT_CLAIM_MS);
    // The attempts this read saw: of two claims at once, one wins the row.
    // updatedAt: an input prepared again since this read is not served.
    const outcome = await serializableTransaction(async (tx) => {
      const access = await claimAccess(tx, vendorId, row, input);
      if (access !== "allowed") {
        const denied = await tx.projectSeoImpactVerdict.updateMany({
          where: { id: row.id, updatedAt: row.updatedAt, ...claimable(now) },
          data: {
            // Even an empty report identifies a property and a crawl. No new
            // measurement can confirm a superseded change, so stop retrying it.
            ...(access === "denied" || input.changeCheck === "not_checked"
              ? { state: "not_measurable", reason: "not_connected" }
              : { state: "waiting_window" }),
            claimId: null,
            claimedUntil: null,
            attempts: 0,
          },
        });
        return denied.count ? "retired" : "race";
      }
      const claimed = await tx.projectSeoImpactVerdict.updateMany({
        where: {
          id: row.id,
          attempts: row.attempts,
          updatedAt: row.updatedAt,
          ...claimable(now),
        },
        data: { claimId, claimedUntil, attempts: { increment: 1 } },
      });
      return claimed.count ? "claimed" : "race";
    }, "The SEO claim changed");
    if (outcome === "claimed")
      return { claimId, claimedUntil: claimedUntil.toISOString(), input };
    if (outcome === "retired") retired++;
    else attempt++;
  }
  return null;
}

const isFinal = (state: SeoImpactResult["state"]) =>
  (SEO_IMPACT_FINAL_STATES as readonly string[]).includes(state);

/**
 * Saves the worker's result for its claim. The same result again gets the
 * same answer, so a worker can retry a post whose reply it lost.
 */
export async function recordSeoImpactVerdict(
  vendorId: string,
  claimId: string,
  result: SeoImpactResult,
  now: Date = new Date(),
) {
  const row = await prisma.projectSeoImpactVerdict.findUnique({
    where: { claimId },
    select: { ...changeSelect, state: true, claimedUntil: true, verdict: true },
  });
  if (!row) throw notFound("No claim has this id. A newer claim took it.");
  const receipt = { impactId: row.id, state: result.state };
  const verdict = jsonInput(result);
  const saved = isFinal(result.state) ? "measured" : "waiting_retry";
  // A replay of the result this claim saved gets its answer, also when the
  // input rules changed since. A change prepared again, or ended, keeps the
  // result of its waiting input: that one is no replay.
  if (row.state === saved && isDeepStrictEqual(row.verdict, verdict)) {
    if (!(await accessibleProject(prisma, vendorId, row.projectId)))
      throw conflict("Access to this SEO input changed");
    return receipt;
  }
  const parsed = seoImpactInputSchema.safeParse(row.input);
  // Stored under older rules: the next claim sends the change back to be prepared.
  if (!parsed.success)
    throw conflict("The change's input changed: claim it again");
  const input = parsed.data;
  if (
    result.impactId !== row.id ||
    result.pageUrl !== input.pageUrl ||
    result.property !== input.property ||
    result.changedAt !== input.changedAt ||
    result.changeSource !== input.changeSource ||
    result.windowCrawl !== input.windowCrawl ||
    result.observedAt !== input.readAt
  )
    throw unprocessableEntity("The result answers another input");
  const env = getEnv();
  if (
    !env.SEO_IMPACT_TRACKING_ENABLED ||
    !env.SEO_IMPACT_DISPATCH_ENABLED ||
    !row.claimedUntil ||
    row.claimedUntil <= now
  )
    throw conflict("The SEO impact claim is no longer active");
  const { count } = await serializableTransaction(async (tx) => {
    if ((await claimAccess(tx, vendorId, row, input)) !== "allowed")
      throw conflict("Access to this SEO input changed");
    return tx.projectSeoImpactVerdict.updateMany({
      where: { id: row.id, updatedAt: row.updatedAt, claimId, state: "ready" },
      data: isFinal(result.state)
        ? { state: "measured", verdict, verdictAt: now, claimedUntil: null }
        : {
            state: "waiting_retry",
            verdict,
            waits: { increment: 1 },
            claimedUntil: null,
          },
    });
  }, "The SEO claim changed");
  if (count) return receipt;
  const stored = await prisma.projectSeoImpactVerdict.findUnique({
    where: {
      id: row.id,
      project: {
        closingAt: null,
        closedAt: null,
        workspace: seoQueueWorkspace(vendorId),
      },
    },
    select: { claimId: true, verdict: true },
  });
  if (stored?.claimId === claimId && isDeepStrictEqual(stored.verdict, verdict))
    return receipt;
  throw conflict("The claim ended, or the change has another result");
}
