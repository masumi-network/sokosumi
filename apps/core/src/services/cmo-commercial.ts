import type { SharedDb } from "@sokosumi/database";
import {
  CMO_SOKO_BOT_VERSION_IDS,
  getSokoBotVersion,
} from "@sokosumi/soko-bot";
import { type CmoVolumeLevel, cmoVolumeLevelForTier } from "@sokosumi/utils";
import { conflict } from "@/helpers/error";
import { databaseNow } from "@/lib/db/database-now";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import { liveCmoSubscriptionWhere } from "@/services/cmo-billing.service";
import { LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";

export const CMO_COMMERCIAL_PREFIX = "cmo-commercial:";

const WEEKLY_ADS: Record<CmoVolumeLevel, number> = {
  steady: 1,
  active: 2,
  all_in: 3,
};

// Monday, Wednesday and Friday UTC. A strategy revision or plan upgrade
// must never reopen an earlier slot, including one that failed or was stopped.
export async function nextCmoCommercial(
  db: SharedDb,
  projectId: string,
  now: Date,
) {
  const day = (now.getUTCDay() + 6) % 7;
  const monday = new Date(now);
  monday.setUTCDate(now.getUTCDate() - day);
  const week = monday.toISOString().slice(0, 10);
  // Only the current window can start. An upgrade never backfills older slots.
  const index = day < 2 ? 0 : day < 4 ? 1 : 2;
  const idempotencyKey = `${CMO_COMMERCIAL_PREFIX}${week}:${index + 1}`;
  const versions = CMO_SOKO_BOT_VERSION_IDS.filter((id) =>
    getSokoBotVersion(id).capabilities?.includes("generate_edited_video"),
  );
  const subscription = await db.polarSubscription.findFirst({
    where: {
      ...liveCmoSubscriptionWhere(projectId, now),
      project: {
        testCopyOfProjectId: null,
        websiteUrl: { not: null },
        marketingStrategies: { some: { approvedAt: { not: null } } },
        sokoBots: {
          some: {
            ...LIVE_CUSO_WHERE,
            versionId: { in: versions },
            status: { in: ["IDLE", "RUNNING"] },
          },
        },
      },
    },
    orderBy: [{ currentPeriodEnd: "desc" }, { id: "desc" }],
    select: {
      tier: true,
      project: {
        select: {
          workspaceId: true,
          imageJobs: {
            where: { idempotencyKey },
            select: { idempotencyKey: true },
          },
        },
      },
    },
  });
  if (!subscription?.project) return null;
  const { workspaceId, imageJobs } = subscription.project;
  const level = cmoVolumeLevelForTier(subscription.tier);
  // Month production treats unknown tiers as Scale. Don't auto-buy on one.
  if (level === "all_in" && subscription.tier.trim().toLowerCase() !== "scale")
    return null;
  if (
    index >= WEEKLY_ADS[level] ||
    imageJobs.some((job) => job.idempotencyKey === idempotencyKey) ||
    (await isEvalWorkspaceNow(db, workspaceId))
  )
    return null;
  return { idempotencyKey, index, week };
}

/** Recheck eligibility inside the serializable studio reservation. */
export async function requireCmoCommercialSlot(
  tx: SharedDb,
  projectId: string,
  idempotencyKey: string,
): Promise<void> {
  const next = await nextCmoCommercial(tx, projectId, await databaseNow(tx));
  if (next?.idempotencyKey !== idempotencyKey)
    throw conflict("This weekly commercial is no longer due.");
}
