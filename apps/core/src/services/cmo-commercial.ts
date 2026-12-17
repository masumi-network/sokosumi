import type { SharedDb } from "@sokosumi/database";
import {
  CMO_SOKO_BOT_VERSION_IDS,
  getSokoBotVersion,
} from "@sokosumi/soko-bot";
import { type CmoVolumeLevel, cmoVolumeLevelForTier } from "@sokosumi/utils";
import { conflict } from "@/helpers/error";
import { databaseNow } from "@/lib/db/database-now";
import { createNetworkScope } from "@/lib/db/network-scope";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import {
  hasCmoTesterCreditsLeft,
  liveCmoSubscriptionWhere,
} from "@/services/cmo-billing.service";
import { LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";

export const CMO_COMMERCIAL_PREFIX = "cmo-commercial:";
export const CMO_COMMERCIAL_RETIRED_PREFIX = `retired:${CMO_COMMERCIAL_PREFIX}`;

const COMMERCIAL_KEY_RE = /^cmo-commercial:(\d{4}-\d{2}-\d{2}):([123])$/;
const DAY_MS = 86_400_000;

export type CmoCommercialStatus =
  | "QUEUED"
  | "RUNNING"
  | "CHECKING"
  | "UNAVAILABLE"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export interface ParsedCmoCommercialKey {
  week: string;
  slotIndex: 0 | 1 | 2;
  /** YYYY-MM-DD in UTC: Monday (slot 0), Wednesday (slot 1), Friday (slot 2). */
  scheduledDate: string;
}

/**
 * Parses `cmo-commercial:YYYY-MM-DD:1|2|3` into its Monday week key,
 * zero-based slot index, and Mon/Wed/Fri UTC scheduled date.
 */
export function parseCmoCommercialKey(
  idempotencyKey: string,
): ParsedCmoCommercialKey | null {
  const match = COMMERCIAL_KEY_RE.exec(idempotencyKey);
  if (!match) return null;
  const week = match[1];
  const slot = Number(match[2]);
  const parsedWeek = Date.parse(`${week}T00:00:00Z`);
  if (!Number.isFinite(parsedWeek)) return null;
  const slotIndex = (slot - 1) as 0 | 1 | 2;
  const scheduledDate = new Date(parsedWeek + slotIndex * 2 * DAY_MS)
    .toISOString()
    .slice(0, 10);
  return { week, slotIndex, scheduledDate };
}

/** Extracts the pillar/focus, angle, duration, and aspect ratio from a commercial job. */
export function summarizeCmoCommercialJob(job: {
  prompt: string;
  settings: unknown;
  assetDurationSeconds?: number | null;
}): {
  title: string;
  pillar: string | null;
  angle: string | null;
  durationSeconds: number | null;
  aspectRatio: string | null;
} {
  const settings =
    job.settings && typeof job.settings === "object"
      ? (job.settings as Record<string, unknown>)
      : null;
  const brief =
    settings?.commercialBrief && typeof settings.commercialBrief === "object"
      ? (settings.commercialBrief as Record<string, unknown>)
      : null;

  const focusMatch = /(?:^|\n)Focus on ([^\n.]+)\.?/i.exec(job.prompt);
  const pillar = focusMatch?.[1]?.trim() || null;
  const angle =
    typeof brief?.angle === "string" && brief.angle.trim().length > 0
      ? brief.angle.trim()
      : null;

  const durationCandidate =
    typeof job.assetDurationSeconds === "number" && job.assetDurationSeconds > 0
      ? job.assetDurationSeconds
      : typeof brief?.durationSeconds === "number" && brief.durationSeconds > 0
        ? brief.durationSeconds
        : typeof settings?.durationSeconds === "number" &&
            settings.durationSeconds > 0
          ? settings.durationSeconds
          : null;

  const aspectCandidate =
    typeof brief?.aspectRatio === "string" &&
    brief.aspectRatio.trim().length > 0
      ? brief.aspectRatio.trim()
      : typeof settings?.aspectRatio === "string" &&
          settings.aspectRatio.trim().length > 0
        ? settings.aspectRatio.trim()
        : typeof settings?.shape === "string" &&
            settings.shape.trim().length > 0
          ? settings.shape.trim()
          : null;

  const product =
    typeof brief?.product === "string" && brief.product.trim().length > 0
      ? brief.product.trim()
      : null;

  const title = pillar
    ? `Commercial: ${pillar}`
    : product
      ? `Commercial: ${product}`
      : "Weekly commercial";
  return {
    title,
    pillar,
    angle,
    durationSeconds:
      durationCandidate !== null ? Math.round(durationCandidate) : null,
    aspectRatio: aspectCandidate,
  };
}

const WEEKLY_ADS: Record<CmoVolumeLevel, number> = {
  steady: 1,
  active: 2,
  all_in: 3,
};

/**
 * Active commercial window for the current UTC day of week (`0 = Mon .. 6 = Sun`).
 * Every day maps to an eligible window for the plan's cadence (Starter: 1/wk all week,
 * Growth: Mon-Tue slot 1 and Wed-Sun slot 2, Scale: Mon-Tue / Wed-Thu / Fri-Sun),
 * so mid-week hires still get a commercial while upgrades never backfill earlier slots.
 */
function slotIndexForLevel(level: CmoVolumeLevel, day: number): 0 | 1 | 2 {
  if (level === "steady") return 0;
  if (level === "active") return day < 2 ? 0 : 1;
  return day < 2 ? 0 : day < 4 ? 1 : 2;
}

async function commercialWeek(db: SharedDb, projectId: string, now: Date) {
  const day = (now.getUTCDay() + 6) % 7;
  const monday = new Date(now);
  monday.setUTCDate(now.getUTCDate() - day);
  const week = monday.toISOString().slice(0, 10);
  const weekPrefix = `${CMO_COMMERCIAL_PREFIX}${week}:`;
  const versions = CMO_SOKO_BOT_VERSION_IDS.filter((id) =>
    getSokoBotVersion(id).capabilities?.includes("generate_edited_video"),
  );
  const eligibleProjectWhere = {
    testCopyOfProjectId: null,
    websiteUrl: { not: null },
    marketingStrategies: { some: { approvedAt: { not: null } } },
    sokoBots: {
      some: {
        ...LIVE_CUSO_WHERE,
        versionId: { in: versions },
        status: { in: ["IDLE", "RUNNING"] as ("IDLE" | "RUNNING")[] },
      },
    },
  };
  const subscription = await db.polarSubscription.findFirst({
    where: {
      ...liveCmoSubscriptionWhere(projectId, now),
      project: eligibleProjectWhere,
    },
    orderBy: [{ currentPeriodEnd: "desc" }, { id: "desc" }],
    select: {
      tier: true,
      project: {
        select: {
          workspaceId: true,
          imageJobs: {
            where: { idempotencyKey: { startsWith: weekPrefix } },
            select: { idempotencyKey: true },
          },
        },
      },
    },
  });

  let workspaceId: string;
  let imageJobs: Array<{ idempotencyKey: string | null }>;
  let level: CmoVolumeLevel;

  if (subscription?.project) {
    workspaceId = subscription.project.workspaceId;
    imageJobs = subscription.project.imageJobs;
    level = cmoVolumeLevelForTier(subscription.tier);
    // Month production treats unknown tiers as Scale. Don't auto-buy on one.
    if (
      level === "all_in" &&
      subscription.tier.trim().toLowerCase() !== "scale"
    )
      return null;
  } else {
    // Allow skipped-subscription / Tester-credit projects to auto-generate
    // weekly commercials at Scale (`all_in`) cadence, matching `cmoPlanLevel`.
    const testerProject = db.project
      ? await db.project.findFirst({
          where: { id: projectId, ...eligibleProjectWhere },
          select: {
            workspaceId: true,
            imageJobs: {
              where: { idempotencyKey: { startsWith: weekPrefix } },
              select: { idempotencyKey: true },
            },
          },
        })
      : null;
    if (!testerProject) return null;
    const testerCreditsLeft = await hasCmoTesterCreditsLeft(
      projectId,
      now,
      createNetworkScope("mainnet"),
      db,
    );
    if (!testerCreditsLeft) return null;
    workspaceId = testerProject.workspaceId;
    imageJobs = testerProject.imageJobs;
    level = "all_in";
  }

  if (await isEvalWorkspaceNow(db, workspaceId)) return null;
  return { level, day, week, weekPrefix, imageJobs };
}

// Monday, Wednesday and Friday UTC. A strategy revision or plan upgrade
// must never reopen an earlier slot, including one that failed or was stopped.
export async function nextCmoCommercial(
  db: SharedDb,
  projectId: string,
  now: Date,
) {
  const eligible = await commercialWeek(db, projectId, now);
  if (!eligible) return null;
  const { level, day, week, weekPrefix, imageJobs } = eligible;
  const index = slotIndexForLevel(level, day);
  const idempotencyKey = `${weekPrefix}${index + 1}`;
  const weekSlotsUsed = imageJobs.filter(
    (job) =>
      typeof job.idempotencyKey === "string" &&
      job.idempotencyKey.startsWith(weekPrefix),
  );
  if (
    index >= WEEKLY_ADS[level] ||
    weekSlotsUsed.length >= WEEKLY_ADS[level] ||
    weekSlotsUsed.some((job) => {
      if (job.idempotencyKey === idempotencyKey) return true;
      const parsed =
        typeof job.idempotencyKey === "string"
          ? parseCmoCommercialKey(job.idempotencyKey)
          : null;
      return parsed !== null && parsed.slotIndex >= index;
    })
  )
    return null;
  return { idempotencyKey, index, week };
}

/** Recheck eligibility inside the serializable studio reservation. */
export async function requireCmoCommercialSlot(
  tx: SharedDb,
  projectId: string,
  idempotencyKey: string,
  retryJobId?: string,
): Promise<void> {
  const now = await databaseNow(tx);
  if (retryJobId) {
    const slot = parseCmoCommercialKey(idempotencyKey);
    const eligible = await commercialWeek(tx, projectId, now);
    if (!slot || !eligible || slot.slotIndex >= WEEKLY_ADS[eligible.level])
      throw conflict(
        "Your current plan does not cover this weekly commercial.",
      );

    // Release the slot only inside the replacement's reservation. A failed
    // balance check rolls this back, and two clicks cannot buy two attempts.
    const retired = await tx.projectImageJob.updateMany({
      where: {
        id: retryJobId,
        projectId,
        idempotencyKey,
        kind: "TALKING_VIDEO",
        status: { in: ["FAILED", "CANCELED"] },
      },
      data: {
        idempotencyKey: `${CMO_COMMERCIAL_RETIRED_PREFIX}${retryJobId}:${idempotencyKey}`,
      },
    });
    if (!retired.count)
      throw conflict("This commercial has already changed. Refresh Calendar.");
    return;
  }
  const next = await nextCmoCommercial(tx, projectId, now);
  if (next?.idempotencyKey !== idempotencyKey)
    throw conflict("This weekly commercial is no longer due.");
}
