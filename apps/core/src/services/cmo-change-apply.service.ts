import { createHash } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  type CmoApplyLog,
  type CmoApplyOp,
  cmoApplyLogSchema,
  cmoApplyOpSchema,
  type MarketingStrategyPlan,
  socialPostPlanningSchema,
} from "@sokosumi/soko-bot";
import {
  cmoShapedVideoTarget,
  isCmoShapedVideoFormat,
  normalizeCmoChannelFormat,
} from "@sokosumi/utils";
import { jsonInput } from "@/helpers/prisma-json";
import { toLocalDateKey } from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import {
  parseMarketingPlan,
  planTimeZone,
  socialPostProvider,
  UNPUBLISHED_POST_STATUSES,
} from "@/services/marketing-strategy.service";

/**
 * cmo-v25: an owner's change to the running month (design v5, ADR 0085's
 * follow-up). The step's candidate version carries a durable apply log: the
 * base it was written on, then each post change as an intent before Social
 * is called and done or refused after. Once every post change is in, the
 * candidate becomes the approved version: the base's approval is cleared
 * first (the one-approved index is checked at once), the base's unpublished
 * posts follow it. Before that commit, a crash is rolled back; nothing ever
 * finishes a change the owner's month never committed.
 *
 * Every write takes the Project's lock, then the candidate row's, in that
 * order, and reads the candidate only after holding both. One apply runs
 * per Project at a time.
 */

/** An apply whose log has not moved this long crashed with its invocation. */
export const CMO_APPLY_STALE_MS = 10 * 60_000;

/**
 * Statuses on non-base or cross-month history rows that must block duplicate
 * draft creation for the same target month and destination (published, active
 * publisher lease, or a publisher/owner retry back in SCHEDULED).
 */
export const CMO_PROTECTED_HISTORY_POST_STATUSES = [
  "PUBLISHED",
  "PUBLISHING",
  "SCHEDULED",
] as const;

/**
 * Normalized destination key shared by CMO change planning, draft insertion,
 * and apply commit. Main (non-`videoOf`) non-shaped posts match on
 * `(entryId, provider)` so format edits on an already-delivered network post
 * never create a duplicate draft; shaped video formats and `videoOf` copies
 * preserve normalized format discrimination.
 */
export function cmoPostDestinationKey(
  entryId: string,
  provider: string,
  format: string | undefined,
  videoOf?: string | null,
): string {
  const normalizedProvider = provider.toLowerCase();
  const rawFormat = format ?? "post";
  if (!videoOf && !isCmoShapedVideoFormat(normalizedProvider, rawFormat)) {
    return `|${entryId}|${normalizedProvider}`;
  }
  const normalizedFormat = normalizeCmoChannelFormat(
    normalizedProvider,
    rawFormat,
  ).format;
  return `${videoOf ?? ""}|${entryId}|${normalizedProvider}|${normalizedFormat}`;
}

/**
 * Resolves the same-month / target-month strategy history IDs for a project
 * (walking `applyLog.baseVersionId` ancestors within the same month and
 * matching strategies sharing `targetMonth`, excluding `candidateId`).
 */
export async function loadSameMonthHistoryStrategyIds(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    baseVersionId: string;
    candidateId: string;
    targetMonth?: string;
    sameMonth: boolean;
  },
): Promise<{
  historyIds: Set<string>;
  actionablePriorIds: Set<string>;
  targetMonth: string | undefined;
}> {
  const strategies = await tx.marketingStrategy.findMany({
    where: { projectId: input.projectId },
    select: { id: true, plan: true },
  });
  const planById = new Map<string, MarketingStrategyPlan | null>();
  for (const row of strategies) {
    planById.set(row.id, parseMarketingPlan(row.plan));
  }
  const targetMonth =
    input.targetMonth ??
    planById.get(input.candidateId)?.month ??
    (input.sameMonth ? planById.get(input.baseVersionId)?.month : undefined);

  const historyIds = new Set<string>();
  const ancestorIds = new Set<string>();
  if (input.sameMonth) {
    historyIds.add(input.baseVersionId);
    let currentId: string | undefined = input.baseVersionId;
    for (let hops = 0; hops < 64 && currentId; hops += 1) {
      const plan = planById.get(currentId);
      const parentId = plan?.applyLog?.baseVersionId;
      if (
        !parentId ||
        historyIds.has(parentId) ||
        parentId === input.candidateId
      ) {
        break;
      }
      const parentPlan = planById.get(parentId);
      if (
        targetMonth &&
        parentPlan?.month &&
        parentPlan.month !== targetMonth
      ) {
        break;
      }
      historyIds.add(parentId);
      ancestorIds.add(parentId);
      currentId = parentId;
    }
  }
  if (targetMonth) {
    for (const [id, plan] of planById) {
      if (id === input.candidateId) continue;
      if (plan?.month === targetMonth) {
        historyIds.add(id);
      }
    }
  }
  // Actionable prior-strategy rows exclude unapplied/abandoned candidate logs
  // while preserving every same-month ancestor and previously approved version.
  const actionablePriorIds = new Set<string>();
  if (input.sameMonth) {
    for (const id of historyIds) {
      if (id === input.baseVersionId || id === input.candidateId) continue;
      const applyState = planById.get(id)?.applyLog?.state;
      if (
        !ancestorIds.has(id) &&
        (applyState === "applying" ||
          applyState === "undoing" ||
          applyState === "undone")
      ) {
        continue;
      }
      actionablePriorIds.add(id);
    }
  }
  return { historyIds, actionablePriorIds, targetMonth };
}

/**
 * Single unified conflict/delivery lookup shared across planning, draft
 * insertion, and apply commit:
 * - On `sameMonth`, base strategy unpublished mains block by `entryId`, and
 *   base settled/failed/copy rows plus same-month history `PUBLISHED` /
 *   `PUBLISHING` / `SCHEDULED` rows block by destination key.
 * - Across months (`!sameMonth`), any earlier strategy matching `targetMonth`
 *   (e.g. returning to a previous month) OR any other strategy holding a
 *   `PUBLISHED` / `PUBLISHING` / `SCHEDULED` row whose intended occurrence
 *   (`planning.date` or `scheduledAt` in project timezone) falls in
 *   `targetMonth` (e.g. rolling 31-day calendar) still blocks duplicates by
 *   destination key, while a late-published previous-month post (scheduled
 *   April 30 23:59, published May 1 00:00:15) stays in its intended month.
 */
export async function loadBlockedCandidateMonthPosts(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    baseVersionId: string;
    candidateId: string;
    targetMonth?: string;
    sameMonth: boolean;
    timeZone: string;
  },
): Promise<{
  unpublishedEntryIds: Set<string>;
  destinationKeys: Set<string>;
}> {
  const unpublishedEntryIds = new Set<string>();
  const destinationKeys = new Set<string>();
  const { historyIds, targetMonth } = await loadSameMonthHistoryStrategyIds(
    tx,
    input,
  );

  const unpublishedStatuses = UNPUBLISHED_POST_STATUSES as readonly string[];
  const protectedStatuses =
    CMO_PROTECTED_HISTORY_POST_STATUSES as readonly string[];

  if (historyIds.size > 0) {
    const rows = await tx.socialPost.findMany({
      where: {
        projectId: input.projectId,
        marketingStrategyId: { in: [...historyIds] },
        status: { not: "CANCELED" },
      },
      select: {
        marketingStrategyId: true,
        provider: true,
        status: true,
        planning: true,
      },
    });
    for (const row of rows) {
      const planning = socialPostPlanningSchema.safeParse(row.planning).data;
      if (!planning) continue;
      const destKey = cmoPostDestinationKey(
        planning.id,
        row.provider,
        planning.format,
        planning.videoOf,
      );
      if (input.sameMonth && row.marketingStrategyId === input.baseVersionId) {
        if (!planning.videoOf && unpublishedStatuses.includes(row.status)) {
          unpublishedEntryIds.add(planning.id);
        } else {
          destinationKeys.add(destKey);
        }
      } else if (protectedStatuses.includes(row.status)) {
        destinationKeys.add(destKey);
      }
    }
  }

  if (targetMonth) {
    const crossMonthRows = await tx.socialPost.findMany({
      where: {
        projectId: input.projectId,
        marketingStrategyId: {
          not: null,
          notIn: [input.candidateId, ...historyIds],
        },
        status: { in: [...CMO_PROTECTED_HISTORY_POST_STATUSES] },
      },
      select: {
        provider: true,
        publishedAt: true,
        scheduledAt: true,
        planning: true,
      },
    });
    for (const row of crossMonthRows) {
      const planning = socialPostPlanningSchema.safeParse(row.planning).data;
      if (!planning) continue;
      // Establish month membership from the intended occurrence (planning.date
      // when stored on JSON, or scheduledAt in project timezone), NOT
      // publishedAt first, so a late delivery crossing midnight into the next
      // month (e.g. April 30 23:59 -> May 1 00:00:15) stays in its intended
      // month instead of erasing next month's recurrence.
      const rawPlanningDate =
        row.planning && typeof row.planning === "object"
          ? (row.planning as { date?: unknown }).date
          : undefined;
      const intendedDate =
        typeof rawPlanningDate === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(rawPlanningDate)
          ? rawPlanningDate
          : null;
      const fallbackAt = row.scheduledAt ?? row.publishedAt;
      const localMonth = intendedDate
        ? intendedDate.slice(0, 7)
        : fallbackAt
          ? toLocalDateKey(fallbackAt, input.timeZone).slice(0, 7)
          : null;
      if (!localMonth || localMonth !== targetMonth) continue;
      destinationKeys.add(
        cmoPostDestinationKey(
          planning.id,
          row.provider,
          planning.format,
          planning.videoOf,
        ),
      );
    }
  }

  return { unpublishedEntryIds, destinationKeys };
}

/** Applies still running: no other may start on the Project meanwhile. */
const OPEN_STATES = ["applying", "undoing"] as const;

interface LockedCandidate {
  id: string;
  projectId: string;
  approvedAt: Date | null;
  plan: MarketingStrategyPlan;
}

/**
 * The candidate under the Project's lock and its own row lock, read after
 * both are held, so no write races another on a stale copy.
 */
async function lockCandidate(
  tx: Prisma.TransactionClient,
  candidateId: string,
): Promise<LockedCandidate | null> {
  const owner = await tx.marketingStrategy.findUnique({
    where: { id: candidateId },
    select: { projectId: true },
  });
  if (!owner) return null;
  await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${owner.projectId}::uuid FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE id = ${candidateId}::uuid FOR UPDATE`;
  const row = await tx.marketingStrategy.findUnique({
    where: { id: candidateId },
    select: { id: true, projectId: true, approvedAt: true, plan: true },
  });
  const plan = parseMarketingPlan(row?.plan);
  return row && plan ? { ...row, plan } : null;
}

async function writeLog(
  tx: Prisma.TransactionClient,
  candidate: LockedCandidate,
  log: CmoApplyLog,
  now: Date,
  extra: Prisma.MarketingStrategyUncheckedUpdateInput = {},
) {
  const validated = cmoApplyLogSchema.parse({
    ...log,
    updatedAt: now.toISOString(),
  });
  await tx.marketingStrategy.update({
    where: { id: candidate.id },
    data: {
      ...extra,
      plan: jsonInput({
        ...candidate.plan,
        applyLog: validated,
      }),
    },
  });
}

/** Deterministic JSON serialization (sorted keys) so digests match across Postgres jsonb round-trips. */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : stableJson(item))).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}

/** SHA-256 of the candidate plan content (excluding applyLog), checked at begin and commit. */
export function candidatePlanDigest(plan: MarketingStrategyPlan): string {
  const { applyLog: _applyLog, ...content } = plan;
  return createHash("sha256").update(stableJson(content)).digest("hex");
}

/**
 * Whether the pending candidate carries a "no" owner answer that was not
 * already accepted on the approved base version (a new rejection or changed note).
 */
export function hasRejectedCandidateDecision(
  candidate: MarketingStrategyPlan,
  base: MarketingStrategyPlan | null,
): boolean {
  const baseNo = new Map(
    (base?.questions ?? [])
      .filter((question) => question.answer === "no")
      .map((question) => [question.id, question.note ?? ""] as const),
  );
  return candidate.questions.some(
    (question) =>
      question.answer === "no" &&
      baseNo.get(question.id) !== (question.note ?? ""),
  );
}

/** The approved version a change was written on, locked FOR UPDATE and unchanged since. */
async function baseStillApproved(
  tx: Prisma.TransactionClient,
  projectId: string,
  base: { id: string; updatedAt: string },
): Promise<{ plan: MarketingStrategyPlan | null } | null> {
  // Lock the base strategy row (after project + candidate) so a concurrent
  // answerMarketingStrategyQuestion on the base cannot commit between this
  // freshness check and the demotion update.
  await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE id = ${base.id}::uuid FOR UPDATE`;
  const approved = await tx.marketingStrategy.findFirst({
    where: { projectId, approvedAt: { not: null } },
    select: { id: true, updatedAt: true, plan: true },
  });
  if (
    approved?.id !== base.id ||
    approved.updatedAt.toISOString() !== base.updatedAt
  ) {
    return null;
  }
  return { plan: parseMarketingPlan(approved.plan) };
}

/** Whether any strategy change apply/undo is currently open on the Project. */
export async function hasOpenCmoApply(
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<boolean> {
  const open = await tx.marketingStrategy.findFirst({
    where: {
      projectId,
      OR: OPEN_STATES.map((state) => ({
        plan: { path: ["applyLog", "state"], equals: state },
      })),
    },
    select: { id: true },
  });
  return open !== null;
}

/** Another version of the Project with an apply still running. */
async function otherOpenApply(
  tx: Prisma.TransactionClient,
  projectId: string,
  candidateId: string,
): Promise<boolean> {
  const open = await tx.marketingStrategy.findFirst({
    where: {
      projectId,
      id: { not: candidateId },
      OR: OPEN_STATES.map((state) => ({
        plan: { path: ["applyLog", "state"], equals: state },
      })),
    },
    select: { id: true },
  });
  return open !== null;
}

export type CmoApplyStart =
  | { started: true }
  | { started: false; reason: string };

/**
 * Opens an apply on the candidate: an unapproved version other than its
 * base, on the approved version the change was written on, still
 * unchanged, while no other apply runs on the Project. A stale base leaves
 * the candidate a proposal (`left`).
 */
export async function beginCmoChangeApply(input: {
  candidateId: string;
  baseVersionId: string;
  baseUpdatedAt: string;
  expectedCandidateDigest?: string;
  actorUserId?: string;
  now?: Date;
}): Promise<CmoApplyStart> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const candidate = await lockCandidate(tx, input.candidateId);
    if (!candidate) return { started: false, reason: "no candidate version" };
    if (candidate.approvedAt || candidate.id === input.baseVersionId)
      return { started: false, reason: "the candidate is already approved" };
    if (candidate.plan.applyLog)
      return { started: false, reason: "this change was applied before" };
    if (await otherOpenApply(tx, candidate.projectId, candidate.id))
      return {
        started: false,
        reason: "another change is being applied to the month",
      };
    const digest = candidatePlanDigest(candidate.plan);
    if (
      input.expectedCandidateDigest &&
      input.expectedCandidateDigest !== digest
    ) {
      return {
        started: false,
        reason: "the candidate changed before applying",
      };
    }
    const log: CmoApplyLog = {
      baseVersionId: input.baseVersionId,
      baseUpdatedAt: input.baseUpdatedAt,
      candidateDigest: digest,
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      state: "applying",
      startedAt: now.toISOString(),
      updatedAt: now.toISOString(),
      ops: [],
    };
    const fresh = await baseStillApproved(tx, candidate.projectId, {
      id: input.baseVersionId,
      updatedAt: input.baseUpdatedAt,
    });
    if (!fresh) {
      await writeLog(
        tx,
        candidate,
        { ...log, state: "left", endedAt: now.toISOString() },
        now,
      );
      return {
        started: false,
        reason: "the month changed since the change was written",
      };
    }
    if (hasRejectedCandidateDecision(candidate.plan, fresh.plan)) {
      return {
        started: false,
        reason: "the candidate has a rejected owner decision",
      };
    }
    await writeLog(tx, candidate, log, now);
    return { started: true };
  });
}

/**
 * Writes one op into a running apply's log, by its id: as an intent before
 * Social is called, then done or refused (and while undoing, the undo's
 * outcome). A settled log takes no op.
 */
export async function recordCmoApplyOp(
  candidateId: string,
  op: CmoApplyOp,
  now: Date = new Date(),
): Promise<void> {
  const validatedOp = cmoApplyOpSchema.parse(op);
  await prisma.$transaction(async (tx) => {
    const candidate = await lockCandidate(tx, candidateId);
    const log = candidate?.plan.applyLog;
    if (!candidate || !log) throw new Error("No apply is open on that version");
    if (!(OPEN_STATES as readonly string[]).includes(log.state))
      throw new Error(`The apply is ${log.state}; it takes no more ops`);
    const ops = log.ops.some((item) => item.opId === validatedOp.opId)
      ? log.ops.map((item) =>
          item.opId === validatedOp.opId ? validatedOp : item,
        )
      : [...log.ops, validatedOp];
    await writeLog(tx, candidate, { ...log, ops }, now);
  });
}

/**
 * Runs one op's undo write(s) and records its durable `op.undone` receipt in
 * the same PostgreSQL transaction under the Project + candidate lock, so a
 * crash can never commit a post restore without its undo receipt.
 */
export async function runCmoApplyUndoStep(
  candidateId: string,
  opId: string,
  execute: (
    tx: Prisma.TransactionClient,
    op: CmoApplyOp,
  ) => Promise<NonNullable<CmoApplyOp["undone"]>>,
  now: Date = new Date(),
): Promise<NonNullable<CmoApplyOp["undone"]> | null> {
  return prisma.$transaction(async (tx) => {
    const candidate = await lockCandidate(tx, candidateId);
    const log = candidate?.plan.applyLog;
    if (!candidate || !log) throw new Error("No apply is open on that version");
    if (!(OPEN_STATES as readonly string[]).includes(log.state))
      throw new Error(`The apply is ${log.state}; it cannot undo ops`);
    const liveOp = log.ops.find((item) => item.opId === opId);
    if (!liveOp || liveOp.state === "refused") return null;
    if (liveOp.undone) return liveOp.undone;
    const undone = await execute(tx, liveOp);
    const ops = log.ops.map((item) =>
      item.opId === opId ? { ...liveOp, undone } : item,
    );
    await writeLog(tx, candidate, { ...log, ops }, now);
    return undone;
  });
}

export type CmoApplyCommit =
  | "applied"
  | "base_changed"
  | "candidate_changed"
  | "candidate_rejected"
  | "not_applying"
  | "ops_open";

/**
 * Makes the candidate the approved version once its post changes are in:
 * only while it is still applying and the base is still the approved
 * version, unchanged, and the candidate itself still matches its authorized
 * digest with no rejected owner decision. The base's approval is cleared
 * before the candidate's is set, since the one-approved index is checked at
 * once; the base's unpublished posts follow the candidate, and its written
 * files for the entries the candidate still has.
 */
export async function commitCmoChangeApply(input: {
  candidateId: string;
  approverUserId: string;
  now?: Date;
}): Promise<CmoApplyCommit> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const candidate = await lockCandidate(tx, input.candidateId);
    const log = candidate?.plan.applyLog;
    if (!candidate || log?.state !== "applying") return "not_applying";
    // Recovery passes over an applied version, so an op still an intent
    // would never be settled: every op is done or refused first.
    if (log.ops.some((item) => item.state === "intent")) return "ops_open";
    const fresh = await baseStillApproved(tx, candidate.projectId, {
      id: log.baseVersionId,
      updatedAt: log.baseUpdatedAt,
    });
    if (!fresh) return "base_changed";
    if (hasRejectedCandidateDecision(candidate.plan, fresh.plan))
      return "candidate_rejected";
    if (
      log.candidateDigest &&
      candidatePlanDigest(candidate.plan) !== log.candidateDigest
    )
      return "candidate_changed";
    const candidatePosts = await tx.socialPost.findMany({
      where: {
        marketingStrategyId: input.candidateId,
        status: { not: "CANCELED" },
      },
      select: { provider: true, planning: true },
    });
    const candidateMainEntryIds = new Set<string>();
    const candidateDestKeys = new Set<string>();
    for (const row of candidatePosts) {
      const planning = socialPostPlanningSchema.safeParse(row.planning).data;
      if (!planning) continue;
      if (!planning.videoOf) candidateMainEntryIds.add(planning.id);
      candidateDestKeys.add(
        cmoPostDestinationKey(
          planning.id,
          row.provider,
          planning.format,
          planning.videoOf,
        ),
      );
    }
    const sameMonth =
      !fresh.plan?.month ||
      !candidate.plan.month ||
      fresh.plan.month === candidate.plan.month;
    if (candidateDestKeys.size > 0) {
      const timeZone = await planTimeZone(candidate.projectId, tx);
      const blocked = await loadBlockedCandidateMonthPosts(tx, {
        projectId: candidate.projectId,
        baseVersionId: log.baseVersionId,
        candidateId: input.candidateId,
        targetMonth:
          candidate.plan.month ?? (sameMonth ? fresh.plan?.month : undefined),
        sameMonth,
        timeZone,
      });
      const overlaps =
        [...candidateMainEntryIds].some((id) =>
          blocked.unpublishedEntryIds.has(id),
        ) ||
        [...candidateDestKeys].some((key) => blocked.destinationKeys.has(key));
      if (overlaps) return "base_changed";
    }
    const demoted = await tx.marketingStrategy.updateMany({
      where: {
        id: log.baseVersionId,
        approvedAt: { not: null },
        updatedAt: new Date(log.baseUpdatedAt),
      },
      data: { approvedAt: null, approvedByUserId: null },
    });
    if (demoted.count !== 1) return "base_changed";
    await writeLog(
      tx,
      candidate,
      { ...log, state: "applied", endedAt: now.toISOString() },
      now,
      { approvedAt: now, approvedByUserId: input.approverUserId },
    );
    // A previous month's drafts and files belong to that previous month; only
    // same-month edits carry the base strategy's unpublished posts and files
    // (plus any recovered same-month retry rows edited or kept active).
    if (sameMonth) {
      await tx.socialPost.updateMany({
        where: {
          marketingStrategyId: log.baseVersionId,
          status: { in: [...UNPUBLISHED_POST_STATUSES] },
        },
        data: { marketingStrategyId: input.candidateId },
      });
      const { actionablePriorIds } = await loadSameMonthHistoryStrategyIds(tx, {
        projectId: candidate.projectId,
        baseVersionId: log.baseVersionId,
        candidateId: input.candidateId,
        targetMonth: candidate.plan.month ?? fresh.plan?.month,
        sameMonth: true,
      });
      if (actionablePriorIds.size > 0) {
        const priorIds = [...actionablePriorIds];
        const activeMainDestKeys = new Set<string>();
        const activeCopyDestKeys = new Set<string>();
        for (const entry of candidate.plan.calendar) {
          if (entry.status === "skipped") continue;
          const provider = socialPostProvider(entry.channel);
          if (provider) {
            activeMainDestKeys.add(
              cmoPostDestinationKey(entry.id, provider, entry.format),
            );
          }
          for (const target of entry.alsoOn ?? []) {
            const normalized = target.trim().toLowerCase();
            if (!normalized) continue;
            const shaped = cmoShapedVideoTarget(normalized);
            const copyProvider = socialPostProvider(
              shaped?.channel ?? normalized,
            );
            if (copyProvider) {
              activeCopyDestKeys.add(
                `${entry.id}|${copyProvider.toLowerCase()}`,
              );
            }
          }
        }
        const existingCandidateRows = await tx.socialPost.findMany({
          where: {
            marketingStrategyId: input.candidateId,
            status: { not: "CANCELED" },
          },
          select: { provider: true, planning: true },
        });
        const ownedMainDestKeys = new Set<string>();
        const ownedCopyDestKeys = new Set<string>();
        for (const row of existingCandidateRows) {
          const p = socialPostPlanningSchema.safeParse(row.planning).data;
          if (!p) continue;
          if (p.videoOf) {
            ownedCopyDestKeys.add(`${p.videoOf}|${row.provider.toLowerCase()}`);
          } else {
            ownedMainDestKeys.add(
              cmoPostDestinationKey(p.id, row.provider, p.format),
            );
          }
        }
        const matchesActiveCandidateDestination = (row: {
          provider: string;
          planning: unknown;
        }): boolean => {
          const p = socialPostPlanningSchema.safeParse(row.planning).data;
          if (!p) return false;
          if (p.videoOf) {
            const copyKey = `${p.videoOf}|${row.provider.toLowerCase()}`;
            return (
              activeCopyDestKeys.has(copyKey) && !ownedCopyDestKeys.has(copyKey)
            );
          }
          const mainKey = cmoPostDestinationKey(p.id, row.provider, p.format);
          return (
            activeMainDestKeys.has(mainKey) && !ownedMainDestKeys.has(mainKey)
          );
        };
        const touchedIds = [
          ...new Set(
            log.ops.flatMap((op) => {
              if (op.state !== "done") return [];
              const ids: string[] = [];
              if (op.postId) ids.push(op.postId);
              for (const copy of op.after?.copies ?? []) {
                if (copy.postId) ids.push(copy.postId);
              }
              return ids;
            }),
          ),
        ];
        if (touchedIds.length > 0) {
          const touchedRows = await tx.socialPost.findMany({
            where: {
              id: { in: touchedIds },
              marketingStrategyId: { in: priorIds },
              status: { in: [...UNPUBLISHED_POST_STATUSES] },
            },
            select: { id: true, provider: true, planning: true },
          });
          const validTouchedIds = touchedRows
            .filter(matchesActiveCandidateDestination)
            .map((row) => row.id);
          if (validTouchedIds.length > 0) {
            await tx.socialPost.updateMany({
              where: {
                id: { in: validTouchedIds },
                marketingStrategyId: { in: priorIds },
                status: { in: [...UNPUBLISHED_POST_STATUSES] },
              },
              data: { marketingStrategyId: input.candidateId },
            });
            for (const row of touchedRows) {
              if (!validTouchedIds.includes(row.id)) continue;
              const p = socialPostPlanningSchema.safeParse(row.planning).data;
              if (!p) continue;
              if (p.videoOf) {
                ownedCopyDestKeys.add(
                  `${p.videoOf}|${row.provider.toLowerCase()}`,
                );
              } else {
                ownedMainDestKeys.add(
                  cmoPostDestinationKey(p.id, row.provider, p.format),
                );
              }
            }
          }
        }
        if (activeMainDestKeys.size > 0 || activeCopyDestKeys.size > 0) {
          const retryRows = await tx.socialPost.findMany({
            where: {
              projectId: candidate.projectId,
              marketingStrategyId: { in: priorIds },
              status: "SCHEDULED",
              leaseToken: null,
            },
            select: { id: true, provider: true, planning: true },
          });
          const retryIdsToTransfer = retryRows
            .filter(matchesActiveCandidateDestination)
            .map((row) => row.id);
          if (retryIdsToTransfer.length > 0) {
            await tx.socialPost.updateMany({
              where: {
                id: { in: retryIdsToTransfer },
                marketingStrategyId: { in: priorIds },
                status: "SCHEDULED",
              },
              data: { marketingStrategyId: input.candidateId },
            });
          }
        }
      }
      const entries = candidate.plan.calendar.map((entry) => entry.id);
      const files = await tx.marketingStrategyFile.findMany({
        where: {
          marketingStrategyId: log.baseVersionId,
          entryId: { in: entries },
        },
        select: { entryId: true, fileResourceId: true, mediaFileIds: true },
      });
      if (files.length > 0)
        await tx.marketingStrategyFile.createMany({
          data: files.map((file) => ({
            ...file,
            marketingStrategyId: input.candidateId,
          })),
          skipDuplicates: true,
        });
    }
    return "applied";
  });
}

/**
 * The moves an apply's state may make: applying → undoing (rolled back),
 * applied → undoing (Go back), undoing → undone. Undoing opens a change
 * on the Project, so it waits while another one is open there.
 */
const NEXT_STATES: Partial<
  Record<CmoApplyLog["state"], readonly CmoApplyLog["state"][]>
> = {
  applying: ["undoing"],
  applied: ["undoing"],
  undoing: ["undone"],
};

/** Moves a candidate's apply to its next state; false when it may not. */
export async function setCmoApplyState(
  candidateId: string,
  state: CmoApplyLog["state"],
  now: Date = new Date(),
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const candidate = await lockCandidate(tx, candidateId);
    const log = candidate?.plan.applyLog;
    if (!candidate || !log || !NEXT_STATES[log.state]?.includes(state))
      return false;
    if (
      state === "undoing" &&
      (await otherOpenApply(tx, candidate.projectId, candidate.id))
    )
      return false;
    await writeLog(
      tx,
      candidate,
      {
        ...log,
        state,
        ...(state === "undone" ? { endedAt: now.toISOString() } : {}),
      },
      now,
    );
    return true;
  });
}

export type CmoUndoStart =
  | { started: true; baseVersionId: string }
  | { started: false; reason: string };

/**
 * Atomically opens a 1-click Undo under the Project + candidate row locks:
 * verifies the candidate is still approved, has an `"applied"` applyLog (or a
 * stale crashed `"undoing"` log), no other apply/undo is open on the Project,
 * and `log.baseVersionId` still exists before transitioning to `"undoing"`.
 */
export async function beginCmoChangeUndo(input: {
  candidateId: string;
  now?: Date;
}): Promise<CmoUndoStart> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const candidate = await lockCandidate(tx, input.candidateId);
    if (!candidate) return { started: false, reason: "no such version" };
    if (!candidate.approvedAt) {
      return { started: false, reason: "version is no longer approved" };
    }
    const log = candidate.plan.applyLog;
    if (!log) {
      return { started: false, reason: "no applied change log to undo" };
    }
    if (log.state === "undoing") {
      const updatedAt = Date.parse(log.updatedAt);
      if (
        Number.isFinite(updatedAt) &&
        updatedAt >= now.getTime() - CMO_APPLY_STALE_MS
      ) {
        return {
          started: false,
          reason: "this change is already being undone",
        };
      }
    } else if (log.state !== "applied") {
      return { started: false, reason: "no applied change log to undo" };
    }
    if (await otherOpenApply(tx, candidate.projectId, candidate.id)) {
      return {
        started: false,
        reason: "another change is currently being applied to this strategy",
      };
    }
    const base = await tx.marketingStrategy.findFirst({
      where: { id: log.baseVersionId, projectId: candidate.projectId },
      select: { id: true },
    });
    if (!base) {
      return {
        started: false,
        reason: "previous strategy version no longer exists",
      };
    }
    await writeLog(tx, candidate, { ...log, state: "undoing" }, now);
    return { started: true, baseVersionId: log.baseVersionId };
  });
}

export type CmoUndoCommit =
  | "undone"
  | "not_undoing"
  | "not_approved"
  | "base_missing";

/**
 * Finishes a 1-click Undo of an applied mid-month strategy once every applyLog
 * op has been rolled back: demotes the candidate, marks its applyLog undone,
 * restores approval on `baseVersionId`, and returns unpublished posts owned by
 * the candidate back to `baseVersionId` in one locked transaction.
 */
export async function commitCmoChangeUndo(input: {
  candidateId: string;
  userId: string | null;
  now?: Date;
}): Promise<CmoUndoCommit> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const candidate = await lockCandidate(tx, input.candidateId);
    const log = candidate?.plan.applyLog;
    if (!candidate || log?.state !== "undoing") return "not_undoing";
    if (!candidate.approvedAt) return "not_approved";
    const base = await tx.marketingStrategy.findFirst({
      where: { id: log.baseVersionId, projectId: candidate.projectId },
      select: { id: true },
    });
    if (!base) return "base_missing";
    await writeLog(
      tx,
      candidate,
      { ...log, state: "undone", endedAt: now.toISOString() },
      now,
      { approvedAt: null, approvedByUserId: null },
    );
    await tx.marketingStrategy.update({
      where: { id: base.id },
      data: { approvedAt: now, approvedByUserId: input.userId },
    });
    await tx.socialPost.updateMany({
      where: {
        marketingStrategyId: candidate.id,
        status: { in: [...UNPUBLISHED_POST_STATUSES] },
      },
      data: { marketingStrategyId: base.id },
    });
    return "undone";
  });
}

/**
 * Versions whose apply is still applying or undoing but whose log has not
 * moved past its limit: a change or a Go back (whose version is still
 * approved while it undoes) that crashed with its invocation.
 */
export async function staleCmoApplies(
  now: Date = new Date(),
): Promise<string[]> {
  const rows = await prisma.marketingStrategy.findMany({
    where: {
      OR: OPEN_STATES.map((state) => ({
        plan: { path: ["applyLog", "state"], equals: state },
      })),
    },
    select: { id: true, plan: true },
  });
  return rows
    .filter((row) => {
      const updatedAt = Date.parse(cmoApplyLogOf(row.plan)?.updatedAt ?? "");
      return updatedAt < now.getTime() - CMO_APPLY_STALE_MS;
    })
    .map((row) => row.id);
}

/** The apply log a stored plan carries, if any. */
export function cmoApplyLogOf(plan: unknown): CmoApplyLog | null {
  const parsed = cmoApplyLogSchema.safeParse(
    (plan as { applyLog?: unknown } | null)?.applyLog,
  );
  return parsed.success ? parsed.data : null;
}
