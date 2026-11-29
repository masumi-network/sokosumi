import {
  type MarketingStrategy,
  type Prisma,
  type SocialPostStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  type CmoBrandAnswer,
  type CmoCalendarEntry,
  type CmoSearchAd,
  cmoPostsVideoShapes,
  cmoSearchAdSchema,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  marketingStrategyPlanSchema,
  type SocialPostPlanning,
  socialPostPlanningSchema,
} from "@sokosumi/soko-bot";
import {
  CMO_CHANNELS,
  CMO_SHAPED_VIDEO_TARGETS,
  CMO_SHORT_VIDEO_FORMATS,
  cmoShapedVideoTarget,
  cmoShortVideoFormat,
  isCmoChannelFormat,
  isCmoShapedVideoFormat,
  isCmoShortVideoFormat,
  isCmoTalkingFormat,
  normalizeCmoChannelFormat,
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostMediaRef,
  type SocialPostProvider,
  socialPostProviderLabel,
} from "@sokosumi/utils";
import {
  clipText,
  mediaInputsChanged,
  placeholderText,
  postWritten,
} from "@/helpers/cmo-post-plan";
import {
  conflict,
  forbidden,
  internalServerError,
  notFound,
  unprocessableEntity,
} from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { jsonInput } from "@/helpers/prisma-json";
import { answerNote, changesAfterPlanAnswer } from "@/helpers/question-answers";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import { organizationRoleInWorkspace } from "@/helpers/soko-bot-management";
import {
  getLocalTimeParts,
  toLocalDateKey,
  zonedDateTimeLocalToUtc,
} from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import { CmoConflictError, LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";
import { madeTestCopy } from "@/services/project-test-copy";
import {
  settledTurnStatus,
  TURN_ROW_SELECT,
} from "@/services/soko-bot-turn-progress.service";

/**
 * A Project's Marketing strategy (ADR 0062): one row per version. A write
 * adds a version and never changes another; the Workspace's owners or
 * admins approve one, and only that one is carried out. Reverting approves
 * an older version again.
 */

export function parseMarketingPlan(
  value: unknown,
): MarketingStrategyPlan | null {
  const parsed = marketingStrategyPlanSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * `clientTurnId` prefix of a bot turn writing a new strategy version: a
 * plan (`cmo:strategy:<bot>:<time>`), a patch (`…:patch:<time>`) or a Brand
 * Brain fix (`…:fix:<time>`).
 */
export const STRATEGY_TURN_PREFIX = "cmo:strategy:";

/** What a plan turn is for, from its id: a fix, a patch, or null for a (re)plan. */
export function cmoChangeKind(
  clientTurnId: string | null,
): "fix" | "patch" | null {
  if (!clientTurnId?.startsWith(STRATEGY_TURN_PREFIX)) return null;
  const kind = clientTurnId.split(":")[3];
  return kind === "fix" || kind === "patch" ? kind : null;
}

/** The id segment of a strategy turn whose strategy Core writes in one step (cmo-v25). */
const STEP_SEGMENT = "step";

/** Whether Core writes this strategy turn's strategy in one step (`write_strategy`). */
export function cmoStrategyStepTurn(clientTurnId: string | null): boolean {
  return (
    clientTurnId?.startsWith(STRATEGY_TURN_PREFIX) === true &&
    clientTurnId.split(":").includes(STEP_SEGMENT)
  );
}

/** A step turn's id: `cmo:strategy:<bot>:step:<time>`, or `…:patch:step:<time>`. */
export function cmoStrategyStepTurnId(
  sokoBotId: string,
  kind: "plan" | "patch",
  now: number = Date.now(),
): string {
  return `${STRATEGY_TURN_PREFIX}${sokoBotId}:${kind === "patch" ? "patch:" : ""}${STEP_SEGMENT}:${now}`;
}

/** The line after which a step turn's message holds the brief Core writes from. */
export const CMO_STRATEGY_BRIEF_MARK = "The brief:";

/** The brief of a step turn's message; null for any other message. */
export function cmoStrategyBrief(message: string): string | null {
  const at = message.indexOf(`\n${CMO_STRATEGY_BRIEF_MARK}\n`);
  return at < 0
    ? null
    : message.slice(at + CMO_STRATEGY_BRIEF_MARK.length + 2).trim();
}

/** Every column but the plan: what a list of versions shows. */
export const MARKETING_STRATEGY_VERSION_SELECT = {
  id: true,
  projectId: true,
  createdAt: true,
  updatedAt: true,
  authorSokoBotId: true,
  authorUserId: true,
  authorTurnId: true,
  approvedAt: true,
  approvedByUserId: true,
} as const satisfies Prisma.MarketingStrategySelect;

export type MarketingStrategyVersion = Prisma.MarketingStrategyGetPayload<{
  select: typeof MARKETING_STRATEGY_VERSION_SELECT;
}>;

const NEWEST_FIRST = [
  { createdAt: "desc" },
  { id: "desc" },
] as const satisfies Prisma.MarketingStrategyOrderByWithRelationInput[];

/** The version being carried out, or null before any approval. */
export function approvedMarketingStrategy(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<MarketingStrategy | null> {
  return db.marketingStrategy.findFirst({
    where: { projectId, approvedAt: { not: null } },
  });
}

/** The latest version, approved or not. */
export function newestMarketingStrategy(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<MarketingStrategy | null> {
  return db.marketingStrategy.findFirst({
    where: { projectId },
    orderBy: [...NEWEST_FIRST],
  });
}

/** A page of versions, newest first, and how many the Project has. */
export async function listMarketingStrategies(
  projectId: string,
  page: { cursor: string | undefined; take: number; skip: number | undefined },
): Promise<[MarketingStrategyVersion[], number]> {
  return Promise.all([
    prisma.marketingStrategy.findMany({
      where: { projectId },
      orderBy: [...NEWEST_FIRST],
      select: MARKETING_STRATEGY_VERSION_SELECT,
      take: page.take,
      ...(page.skip !== undefined ? { skip: page.skip } : {}),
      ...(page.cursor ? { cursor: { id: page.cursor } } : {}),
    }),
    prisma.marketingStrategy.count({ where: { projectId } }),
  ]);
}

/** A member's own version: unapproved until an owner or admin approves it. */
export function createMarketingStrategy(input: {
  projectId: string;
  userId: string;
  plan: MarketingStrategyPlan;
}): Promise<MarketingStrategy> {
  return prisma.marketingStrategy.create({
    data: {
      projectId: input.projectId,
      authorUserId: input.userId,
      plan: jsonInput(input.plan),
    },
  });
}

export async function getMarketingStrategy(
  projectId: string,
  strategyId: string,
): Promise<MarketingStrategy> {
  const version = await prisma.marketingStrategy.findFirst({
    where: { id: strategyId, projectId },
  });
  if (!version) throw notFound("Marketing strategy version not found");
  return version;
}

/**
 * Approving commits the business: the Workspace's organization owners and
 * admins, or a personal Workspace's owner. A CMO test copy commits nothing
 * (it never publishes or spends), so whoever made it approves its strategy
 * too (ADR 0073); pass `testCopyProjectId` where that applies.
 */
export async function mayApproveMarketingStrategy(
  userId: string,
  workspace: {
    id: string;
    userId: string | null;
    organizationId: string | null;
  },
  db: Prisma.TransactionClient = prisma,
  testCopyProjectId?: string,
): Promise<boolean> {
  if (!workspace.organizationId) return workspace.userId === userId;
  const role = await organizationRoleInWorkspace(userId, workspace.id, db);
  if (role !== null && isOrganizationOwnerOrAdmin(role)) return true;
  return (
    testCopyProjectId !== undefined &&
    (await madeTestCopy(userId, testCopyProjectId, db))
  );
}

/** A strategy turn of the Project's bot still running: its version is not done. */
async function strategyBeingWritten(projectId: string): Promise<boolean> {
  const writing = await prisma.sokoBotTurn.findFirst({
    where: {
      sokoBot: { projectId },
      clientTurnId: { startsWith: STRATEGY_TURN_PREFIX },
    },
    orderBy: { createdAt: "desc" },
    select: TURN_ROW_SELECT,
  });
  if (!writing) return false;
  return (await settledTurnStatus(writing)) === "running";
}

interface VersionChange {
  projectId: string;
  workspaceId: string;
  userId: string;
  strategyId: string;
}

async function requireApprover(input: VersionChange): Promise<void> {
  const project = await prisma.project.findFirst({
    where: { id: input.projectId, workspaceId: input.workspaceId },
    select: {
      workspace: { select: { id: true, userId: true, organizationId: true } },
    },
  });
  if (!project) throw notFound("Project not found");
  if (
    !(await mayApproveMarketingStrategy(
      input.userId,
      project.workspace,
      prisma,
      input.projectId,
    ))
  ) {
    throw forbidden(
      "Only the Workspace's owners and admins approve a Marketing strategy",
    );
  }
}

/**
 * Deletes a version nobody approved, as approving decides what runs: the
 * Workspace's owners and admins only. An approved version is never deleted.
 */
export async function discardMarketingStrategy(
  input: VersionChange,
): Promise<void> {
  await requireApprover(input);
  const { count } = await prisma.marketingStrategy.deleteMany({
    where: {
      id: input.strategyId,
      projectId: input.projectId,
      approvedAt: null,
    },
  });
  if (count === 0) {
    throw conflict("That version is approved or gone; nothing was discarded");
  }
}

/**
 * Approves one version and withdraws the approval of any other, so the
 * Project carries out exactly this one. Approving an older version reverts.
 */
export async function approveMarketingStrategy(
  input: VersionChange,
): Promise<MarketingStrategy> {
  await requireApprover(input);
  if (await strategyBeingWritten(input.projectId)) {
    throw conflict(
      "A new version of the strategy is being written; approve when it is ready",
    );
  }
  return prisma.$transaction(async (tx) => {
    // One approval at a time per Project, so two never race the unique index.
    await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${input.projectId}::uuid FOR UPDATE`;
    const versionStub = await tx.marketingStrategy.findFirst({
      where: { id: input.strategyId, projectId: input.projectId },
      select: { id: true, approvedAt: true },
    });
    if (!versionStub) throw notFound("Marketing strategy version not found");
    if (versionStub.approvedAt) {
      const existing = await tx.marketingStrategy.findUnique({
        where: { id: versionStub.id },
      });
      if (!existing) throw notFound("Marketing strategy version not found");
      return existing;
    }
    const replacedStub = await tx.marketingStrategy.findFirst({
      where: { projectId: input.projectId, approvedAt: { not: null } },
      select: { id: true },
    });
    // Lock strategy rows in deterministic id order before social_post locks and
    // reread the candidate afterward so a concurrent answerStrategyQuestion
    // cannot be overwritten by a stale pre-lock plan snapshot.
    const strategyIdsToLock = [
      ...new Set([versionStub.id, ...(replacedStub ? [replacedStub.id] : [])]),
    ].sort();
    for (const strategyId of strategyIdsToLock) {
      await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE id = ${strategyId}::uuid FOR UPDATE`;
    }
    if (replacedStub) {
      await tx.$executeRaw`SELECT "id" FROM ${sharedTable("social_post")} WHERE "marketingStrategyId" = ${replacedStub.id}::uuid ORDER BY "id" ASC FOR UPDATE`;
    }
    const version = await tx.marketingStrategy.findFirst({
      where: { id: input.strategyId, projectId: input.projectId },
    });
    if (!version) throw notFound("Marketing strategy version not found");
    if (version.approvedAt) return version;
    const replaced = replacedStub
      ? await tx.marketingStrategy.findUnique({
          where: { id: replacedStub.id },
          select: { id: true, plan: true },
        })
      : null;
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const parsedVersionPlan = parseMarketingPlan(version.plan);
    const parsedReplacedPlan = parseMarketingPlan(replaced?.plan);
    const sameMonth =
      !parsedVersionPlan?.month ||
      !parsedReplacedPlan?.month ||
      parsedVersionPlan.month === parsedReplacedPlan.month;
    const publishedDelivery = await loadScopedPublishedDelivery(tx, {
      projectId: input.projectId,
      targetStrategyId: version.id,
      targetPlan: parsedVersionPlan,
      replacedStrategy: replaced,
    });
    const approvedCalendar =
      parsedVersionPlan && publishedDelivery.primaryKeys.size > 0
        ? parsedVersionPlan.calendar.map((entry) =>
            isEntryPublishedInDelivery(entry, publishedDelivery)
              ? { ...entry, status: "published" as const }
              : entry,
          )
        : (parsedVersionPlan?.calendar ?? []);
    const planToApprove =
      parsedVersionPlan &&
      publishedDelivery.primaryKeys.size > 0 &&
      parsedVersionPlan.calendar.some(
        (entry) =>
          entry.status !== "published" &&
          isEntryPublishedInDelivery(entry, publishedDelivery),
      )
        ? jsonInput({
            ...parsedVersionPlan,
            calendar: approvedCalendar,
          })
        : undefined;
    // Keep upcoming published primaries with `alsoOn` destinations so newly
    // added linked copies still get planned while the delivered primary itself
    // is skipped inside `planMarketingStrategyPosts`. Compute this BEFORE
    // `carryOverMadePieces` so removed unsent `alsoOn` copies on already-
    // published primaries are canceled instead of carried over and orphaned.
    const entriesToPlan = approvedCalendar.filter(
      (entry) =>
        entry.date >= today &&
        entry.status !== "skipped" &&
        (entry.status !== "published" || (entry.alsoOn?.length ?? 0) > 0),
    );
    if (replaced) {
      await carryOverMadePieces(tx, {
        from: replaced,
        toId: version.id,
        projectId: input.projectId,
        entries: entriesToPlan,
        sameMonth,
      });
    }
    await tx.marketingStrategy.updateMany({
      where: { projectId: input.projectId, approvedAt: { not: null } },
      data: { approvedAt: null, approvedByUserId: null },
    });
    const approved = await tx.marketingStrategy.update({
      where: { id: version.id },
      data: {
        approvedAt: now,
        approvedByUserId: input.userId,
        ...(planToApprove ? { plan: planToApprove } : {}),
      },
    });
    // Two plans never publish side by side: a revert too cancels the
    // replaced version's posts that have not gone out.
    await tx.socialPost.updateMany({
      where: {
        projectId: input.projectId,
        status: { in: [...UNPUBLISHED_POST_STATUSES] },
        marketingStrategy: { id: { not: version.id } },
      },
      data: canceledPost(now),
    });
    await planMarketingStrategyPosts(tx, {
      version: approved,
      workspaceId: input.workspaceId,
      entries: entriesToPlan,
      publishedDelivery,
      reconcileScheduled: true,
      ...(parsedReplacedPlan?.calendar
        ? { replacedCalendar: parsedReplacedPlan.calendar }
        : {}),
      creator: version.authorSokoBotId
        ? { sokoBotId: version.authorSokoBotId }
        : { userId: input.userId },
    });
    return approved;
  });
}

export type CarryOverEntry = Pick<CmoCalendarEntry, "id" | "title"> &
  Partial<Pick<CmoCalendarEntry, "channel" | "format" | "alsoOn">>;

function normalizedCarryFormat(channel: string, format: string): string {
  return isCmoShapedVideoFormat(channel, format)
    ? normalizeCmoChannelFormat(channel, format).format
    : format;
}

export interface ScopedPublishedDelivery {
  /** Primary pieces already delivered in related strategies: `${entryId}\0${provider}\0${normalizedFormat}`. */
  primaryKeys: Set<string>;
  /** Linked video copies already delivered in related strategies: `${videoOf}\0${copyId}\0${provider}\0${normalizedFormat}`. */
  copyKeys: Set<string>;
}

export function publishedPrimaryKey(
  entryId: string,
  provider: string,
  format: string,
): string {
  return `${entryId}\0${provider}\0${normalizedCarryFormat(provider, format)}`;
}

export function publishedCopyKey(
  videoOf: string,
  copyId: string,
  provider: string,
  format: string,
): string {
  return `${videoOf}\0${copyId}\0${provider}\0${normalizedCarryFormat(provider, format)}`;
}

export function isEntryPublishedInDelivery(
  entry: Pick<CmoCalendarEntry, "id" | "channel" | "format">,
  delivery: ScopedPublishedDelivery,
): boolean {
  const provider = socialPostProvider(entry.channel);
  if (!provider) return false;
  return delivery.primaryKeys.has(
    publishedPrimaryKey(entry.id, provider, entry.format),
  );
}

/**
 * Symmetric, shape-safe delivery check for derived `videoOf` copies:
 * matches explicit `copyKeys` AND, for non-shaped destinations (e.g. YouTube
 * Short, Instagram Reel, TikTok video), also matches `primaryKeys` when a
 * primary and copy swap roles. Shaped copies (`instagram feed_video`,
 * `youtube video`, `facebook feed_video`, `linkedin wide_video`) never collide
 * with primary keys.
 */
export function isCopyPublishedInDelivery(
  videoOf: string,
  copyId: string,
  provider: string,
  format: string,
  delivery: ScopedPublishedDelivery,
): boolean {
  if (
    delivery.copyKeys.has(publishedCopyKey(videoOf, copyId, provider, format))
  ) {
    return true;
  }
  return (
    !isCmoShapedVideoFormat(provider, format) &&
    delivery.primaryKeys.has(publishedPrimaryKey(videoOf, provider, format))
  );
}

/**
 * Records one `PUBLISHED` or same-month `PUBLISHING` post into a
 * `ScopedPublishedDelivery` key set symmetrically across primary <-> non-shaped
 * copy destinations (while keeping shaped video copies isolated).
 */
export function recordScopedDeliveryRow(
  delivery: ScopedPublishedDelivery,
  row: { provider: string; planning: Prisma.JsonValue },
): void {
  const planning = parseSocialPostPlanning(row.planning);
  if (!planning?.id) return;
  if (planning.videoOf) {
    const copyFormat = planning.format ?? "video";
    delivery.copyKeys.add(
      publishedCopyKey(planning.videoOf, planning.id, row.provider, copyFormat),
    );
    if (!isCmoShapedVideoFormat(row.provider, copyFormat)) {
      delivery.primaryKeys.add(
        publishedPrimaryKey(planning.videoOf, row.provider, copyFormat),
      );
    }
  } else {
    delivery.primaryKeys.add(
      publishedPrimaryKey(planning.id, row.provider, planning.format ?? "post"),
    );
  }
}

/**
 * Loads published delivery evidence strictly scoped to the same piece
 * (`entryId` + destination `provider` + normalized `format`, or linked
 * `videoOf` copy key) across related strategy versions of the same plan month /
 * apply lineage. An unrelated earlier month or different destination sharing
 * a planning ID never suppresses a new piece.
 */
export async function loadScopedPublishedDelivery(
  db: Prisma.TransactionClient,
  input: {
    projectId: string;
    targetStrategyId: string;
    targetPlan?: MarketingStrategyPlan | null;
    replacedStrategy?: { id: string; plan: unknown } | null;
  },
): Promise<ScopedPublishedDelivery> {
  const primaryKeys = new Set<string>();
  const copyKeys = new Set<string>();
  const seedFromPlan = (plan: MarketingStrategyPlan | null | undefined) => {
    for (const entry of plan?.calendar ?? []) {
      if (entry.status !== "published") continue;
      const provider = socialPostProvider(entry.channel);
      if (!provider) continue;
      primaryKeys.add(publishedPrimaryKey(entry.id, provider, entry.format));
    }
  };
  let targetPlan = input.targetPlan ?? null;
  const relatedIds = new Set<string>([input.targetStrategyId]);
  const strategyTable = (
    db as {
      marketingStrategy?: {
        findMany?: Prisma.TransactionClient["marketingStrategy"]["findMany"];
      };
    }
  ).marketingStrategy;
  if (typeof strategyTable?.findMany === "function") {
    const allStrategies = await strategyTable.findMany({
      where: { projectId: input.projectId },
      select: { id: true, plan: true },
    });
    const parsedById = new Map<string, MarketingStrategyPlan | null>();
    for (const row of allStrategies) {
      parsedById.set(row.id, parseMarketingPlan(row.plan));
    }
    if (!targetPlan) {
      targetPlan = parsedById.get(input.targetStrategyId) ?? null;
    }
    const targetMonth = targetPlan?.month ?? null;
    const sameMonthOrUnknown = (
      plan: MarketingStrategyPlan | null | undefined,
    ) => !targetMonth || !plan?.month || plan.month === targetMonth;
    if (targetMonth) {
      for (const [id, parsed] of parsedById) {
        if (parsed?.month === targetMonth) {
          relatedIds.add(id);
        }
      }
    }
    const replacedPlan = input.replacedStrategy
      ? (parseMarketingPlan(input.replacedStrategy.plan) ??
        parsedById.get(input.replacedStrategy.id) ??
        null)
      : null;
    if (input.replacedStrategy && sameMonthOrUnknown(replacedPlan)) {
      relatedIds.add(input.replacedStrategy.id);
    }
    // Walk applyLog.baseVersionId ancestors for the same plan month so
    // multi-hop apply chains preserve delivery even if an intermediate version
    // omitted the entry.
    const queue = [...relatedIds];
    while (queue.length > 0) {
      const currentId = queue.pop()!;
      const baseId = parsedById.get(currentId)?.applyLog?.baseVersionId;
      if (!baseId || relatedIds.has(baseId)) continue;
      const basePlan = parsedById.get(baseId);
      if (sameMonthOrUnknown(basePlan)) {
        relatedIds.add(baseId);
        queue.push(baseId);
      }
    }
    seedFromPlan(targetPlan);
    if (input.replacedStrategy && relatedIds.has(input.replacedStrategy.id)) {
      seedFromPlan(replacedPlan);
    }
    const publishedRows = await db.socialPost.findMany({
      where: {
        projectId: input.projectId,
        marketingStrategyId: { in: [...relatedIds] },
        status: "PUBLISHED",
      },
      select: { status: true, provider: true, planning: true },
    });
    const delivery: ScopedPublishedDelivery = { primaryKeys, copyKeys };
    for (const row of publishedRows) {
      if (row.status !== "PUBLISHED") continue;
      recordScopedDeliveryRow(delivery, row);
    }
  } else {
    seedFromPlan(targetPlan);
    if (input.replacedStrategy) {
      const replacedPlan = parseMarketingPlan(input.replacedStrategy.plan);
      if (
        !targetPlan?.month ||
        !replacedPlan?.month ||
        replacedPlan.month === targetPlan.month
      ) {
        seedFromPlan(replacedPlan);
      }
    }
  }
  return { primaryKeys, copyKeys };
}

/**
 * Whether a settled `FAILED`/`MISSED` post still describes the same delivery
 * destination (provider + normalized format) as a target calendar entry or one
 * of its derived `alsoOn` video copies.
 */
export function failedOrMissedPostMatchesEntries(
  post: { provider?: string | null; planning: Prisma.JsonValue },
  entries: readonly CarryOverEntry[],
  shapes: boolean,
): boolean {
  const planning = parseSocialPostPlanning(post.planning);
  if (!planning?.id) return false;
  const target = entries.find(
    (entry) => entry.id === (planning.videoOf ?? planning.id),
  );
  if (!target) return false;
  if (target.channel === undefined) return true;
  const targetProvider = socialPostProvider(target.channel);
  if (!targetProvider) return false;
  if (planning.videoOf) {
    const parentFormat = target.format
      ? normalizedCarryFormat(targetProvider, target.format)
      : "";
    const wanted = cmoVideoCopies(
      { channel: targetProvider, format: parentFormat, alsoOn: target.alsoOn },
      shapes,
    );
    return wanted.some(
      (copy) =>
        (!post.provider || copy.channel === post.provider) &&
        (!planning.format || copy.format === planning.format) &&
        videoCopyId(planning.videoOf!, copy.name) === planning.id,
    );
  }
  if (post.provider && post.provider !== targetProvider) return false;
  if (target.format === undefined) return true;
  const expectedFormat = normalizedCarryFormat(targetProvider, target.format);
  const actualFormat = planning.format
    ? normalizedCarryFormat(targetProvider, planning.format)
    : "post";
  return actualFormat === expectedFormat;
}

/**
 * Hands what the replaced version already made to the version being approved,
 * entry by entry: its Social posts not gone out yet and its written files. A
 * changed strategy keeps the month's words, pictures and files; a piece it
 * adds, drops or gives another title is made or canceled.
 */
export async function carryOverMadePieces(
  tx: Prisma.TransactionClient,
  input: {
    from: Pick<MarketingStrategy, "id" | "plan">;
    toId: string;
    projectId?: string;
    entries: CarryOverEntry[];
    sameMonth?: boolean;
  },
): Promise<void> {
  if (input.from.id === input.toId) return;
  const sameMonth = input.sameMonth ?? true;
  // Never carry outgoing-month posts (SCHEDULED/DRAFT/PUBLISHING/FAILED) or
  // files onto a brand-new plan month even when a recurring entry reuses an ID.
  if (!sameMonth) return;
  const titles = new Map(input.entries.map((entry) => [entry.id, entry.title]));
  const same = (entryId: string, title: string | undefined) => {
    const kept = titles.get(entryId);
    return kept !== undefined && title !== undefined && sameTitle(kept, title);
  };
  const posts = await tx.socialPost.findMany({
    where: {
      marketingStrategyId: input.from.id,
      status: {
        in: [...UNPUBLISHED_POST_STATUSES, "PUBLISHING", "FAILED", "MISSED"],
      },
    },
    select: { id: true, status: true, provider: true, planning: true },
  });
  let shapes: boolean | undefined;
  const resolveShapes = async (): Promise<boolean> => {
    if (shapes !== undefined) return shapes;
    shapes =
      input.projectId &&
      input.entries.some((entry) => (entry.alsoOn?.length ?? 0) > 0)
        ? await cusoPostsVideoShapes(input.projectId, tx)
        : false;
    return shapes;
  };
  const movedUnpublished: string[] = [];
  const movedInFlightOrSettled: string[] = [];
  for (const post of posts) {
    const planning = parseSocialPostPlanning(post.planning);
    const rootEntryId = planning?.videoOf ?? planning?.id ?? post.id;
    if (post.status === "PUBLISHING") {
      // Only carry actively leased posts within the same plan month; an
      // outgoing month's in-flight publish stays on its own month.
      if (sameMonth) {
        movedInFlightOrSettled.push(post.id);
      }
      continue;
    }
    if (post.status === "FAILED" || post.status === "MISSED") {
      if (
        sameMonth &&
        failedOrMissedPostMatchesEntries(
          post,
          input.entries,
          planning?.videoOf ? await resolveShapes() : false,
        )
      ) {
        movedInFlightOrSettled.push(post.id);
      }
      continue;
    }
    // A talking video's post on another network moves with its entry, as does
    // an editable non-shaped copy whose destination is being promoted to primary.
    if (same(rootEntryId, planning?.title)) {
      const target = input.entries.find((entry) => entry.id === rootEntryId);
      const targetProvider = target?.channel
        ? socialPostProvider(target.channel)
        : null;
      if (target && targetProvider && target.format && planning) {
        const expectedPrimaryFormat = normalizedCarryFormat(
          targetProvider,
          target.format,
        );
        const postFormat = planning.format ?? "post";
        const matchesPrimary =
          post.provider === targetProvider &&
          (!planning.videoOf ||
            (!isCmoShapedVideoFormat(post.provider, postFormat) &&
              normalizedCarryFormat(post.provider, postFormat) ===
                expectedPrimaryFormat));
        const matchesCopy = cmoVideoCopies(
          {
            channel: targetProvider,
            format: expectedPrimaryFormat,
            alsoOn: target.alsoOn,
          },
          await resolveShapes(),
        ).some((copy) =>
          planning.videoOf
            ? copy.channel === post.provider &&
              copy.format === postFormat &&
              videoCopyId(planning.videoOf, copy.name) === planning.id
            : copy.channel === post.provider &&
              !isCmoShapedVideoFormat(post.provider, postFormat) &&
              !isCmoShapedVideoFormat(copy.channel, copy.format) &&
              normalizedCarryFormat(post.provider, postFormat) ===
                normalizedCarryFormat(copy.channel, copy.format),
        );
        if (!matchesPrimary && !matchesCopy) {
          continue;
        }
      }
      movedUnpublished.push(post.id);
    }
  }
  if (movedUnpublished.length > 0) {
    await tx.socialPost.updateMany({
      where: { id: { in: movedUnpublished } },
      data: { marketingStrategyId: input.toId, revision: { increment: 1 } },
    });
  }
  if (movedInFlightOrSettled.length > 0) {
    await tx.socialPost.updateMany({
      where: { id: { in: movedInFlightOrSettled } },
      data: { marketingStrategyId: input.toId },
    });
  }
  if (input.entries.length === 0) return;
  const before = new Map(
    (parseMarketingPlan(input.from.plan)?.calendar ?? []).map((entry) => [
      entry.id,
      entry.title,
    ]),
  );
  const files = (
    await tx.marketingStrategyFile.findMany({
      where: {
        marketingStrategyId: input.from.id,
        entryId: { in: [...titles.keys()] },
      },
      select: { entryId: true, fileResourceId: true, mediaFileIds: true },
    })
  ).filter((file) => same(file.entryId, before.get(file.entryId)));
  if (files.length > 0) {
    await tx.marketingStrategyFile.createMany({
      data: files.map((file) => ({ ...file, marketingStrategyId: input.toId })),
      skipDuplicates: true,
    });
  }
}

/** Two titles name the same piece when only case, spaces or marks differ. */
export function sameTitle(left: string, right: string): boolean {
  const squash = (text: string) => text.toLowerCase().replace(/\W+/g, "");
  return squash(left) === squash(right);
}

/** A version's posts a newer approval cancels: planned, not gone out yet. */
export const UNPUBLISHED_POST_STATUSES = [
  "DRAFT",
  "NEEDS_APPROVAL",
  "SCHEDULED",
] as const satisfies readonly SocialPostStatus[];

/** What canceling a planned Social post writes. */
function canceledPost(now: Date) {
  return {
    status: "CANCELED",
    canceledAt: now,
    revision: { increment: 1 },
  } satisfies Prisma.SocialPostUpdateManyMutationInput;
}

/** Only live social networks become Social posts; other channels stay in the plan. */
export function socialPostProvider(channel: string): SocialPostProvider | null {
  const entry = (
    CMO_CHANNELS as Record<string, { group: string; status: string }>
  )[channel];
  return entry?.group === "social" &&
    entry.status === "live" &&
    channel in SOCIAL_POST_TEXT_LIMITS
    ? (channel as SocialPostProvider)
    : null;
}

export function parseSocialPostPlanning(
  value: unknown,
): SocialPostPlanning | null {
  const parsed = socialPostPlanningSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** `planTimeZone` for many Projects at once; a Project without bot rhythms is left out (UTC). */
export async function planTimeZones(
  projectIds: string[],
  db: Prisma.TransactionClient = prisma,
): Promise<Map<string, string>> {
  const schedules = await db.sokoBotSchedule.findMany({
    where: {
      sokoBot: { projectId: { in: projectIds } },
      systemKey: { not: null },
    },
    select: { timezone: true, sokoBot: { select: { projectId: true } } },
  });
  const zones = new Map<string, string>();
  for (const { timezone, sokoBot } of schedules) {
    if (sokoBot.projectId && !zones.has(sokoBot.projectId)) {
      zones.set(sokoBot.projectId, timezone);
    }
  }
  return zones;
}

/** The zone calendar times are in: the Project's bot rhythms', else UTC. */
export async function planTimeZone(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<string> {
  return (await planTimeZones([projectId], db)).get(projectId) ?? "UTC";
}

export function plannedAt(
  entry: CmoCalendarEntry,
  timeZone: string,
): Date | null {
  return zonedDateTimeLocalToUtc(
    `${entry.date}T${entry.time ?? "09:00"}`,
    timeZone,
  );
}

/** One more post of a video: the `alsoOn` name, its network and format. */
interface VideoCopy {
  name: string;
  channel: SocialPostProvider;
  format: string;
}

/**
 * The posts a video's `alsoOn` adds. A talking video goes to the other live
 * networks with a talking video format; a short video (a TikTok, a Reel, a
 * YouTube Short) to the other short-video networks (owner, 2026-11-22: one
 * file on TikTok, Reels and Shorts), never the entry's own. And, for a
 * version that posts other shapes (`cmo-video-shapes`), one per shaped-video
 * target (an X or YouTube video in 16:9, an Instagram or Facebook feed video
 * in 4:5, a LinkedIn widescreen video), which Core cuts from the same video.
 */
export function cmoVideoCopies(
  entry: Pick<CmoCalendarEntry, "channel" | "format" | "alsoOn">,
  shapes: boolean,
): VideoCopy[] {
  const talking = isCmoTalkingFormat(entry.channel, entry.format);
  const short = isCmoShortVideoFormat(entry.channel, entry.format);
  if (!talking && !short) return [];
  const copies = new Map<string, VideoCopy>();
  for (const name of entry.alsoOn ?? []) {
    const provider = socialPostProvider(name);
    if (
      provider &&
      provider !== entry.channel &&
      (talking
        ? isCmoTalkingFormat(provider, entry.format)
        : cmoShortVideoFormat(provider) !== null)
    ) {
      copies.set(name, {
        name,
        channel: provider,
        format: short
          ? (cmoShortVideoFormat(provider) ?? entry.format)
          : entry.format,
      });
      continue;
    }
    const target = shapes ? cmoShapedVideoTarget(name) : null;
    const channel = target && socialPostProvider(target.channel);
    if (target && channel)
      copies.set(name, { name, channel, format: target.format });
  }
  return [...copies.values()];
}

/** Whether the Project's live Cuso posts its videos in other shapes. */
export async function cusoPostsVideoShapes(
  projectId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  const bot = await db.sokoBot.findFirst({
    where: { ...LIVE_CUSO_WHERE, projectId },
    select: { versionId: true },
  });
  return (
    bot?.versionId != null &&
    cmoPostsVideoShapes(getSokoBotVersion(bot.versionId).skills)
  );
}

/** Why an entry's `alsoOn` cannot be carried out, or null. */
export function cmoAlsoOnProblem(
  entry: Pick<CmoCalendarEntry, "id" | "channel" | "format" | "alsoOn">,
  shapes = false,
): string | null {
  if (!entry.alsoOn?.length) return null;
  const talking = isCmoTalkingFormat(entry.channel, entry.format);
  if (!talking && !isCmoShortVideoFormat(entry.channel, entry.format))
    return `${entry.id} lists alsoOn, which only a video takes: a talking_video, or a short video (a TikTok, a Reel, a YouTube Short) shown on the other short-video networks. Remove alsoOn or make it one.`;
  const allowed = cmoVideoCopies(entry, shapes).map((copy) => copy.name);
  const refused = entry.alsoOn.filter((network) => !allowed.includes(network));
  const offered = [
    ...(talking
      ? Object.keys(CMO_CHANNELS).filter(
          (key) =>
            key !== entry.channel &&
            socialPostProvider(key) &&
            isCmoTalkingFormat(key, entry.format),
        )
      : Object.keys(CMO_SHORT_VIDEO_FORMATS).filter(
          (key) => key !== entry.channel,
        )),
    ...(shapes ? Object.keys(CMO_SHAPED_VIDEO_TARGETS) : []),
  ];
  return refused.length > 0
    ? `${entry.id} cannot also go out on ${refused.join(", ")}: alsoOn takes ${offered.join(", ")}, never its own channel.`
    : null;
}

/** The planning id of a talking video's post on another network. */
export function videoCopyId(entryId: string, network: string): string {
  return `${entryId.slice(0, 63 - network.length)}@${network}`;
}

/**
 * The format a piece of its own takes for what the entry names. A video's
 * other shape (an X video, a feed video) is a post Core makes from the
 * video's alsoOn: named on anything else it maps to the plan's format ("a
 * YouTube video" is a Short), or is refused when none fits.
 */
export function planEntryFormat(
  entry: Pick<CmoCalendarEntry, "id" | "channel" | "format" | "status">,
): string {
  if (!isCmoShapedVideoFormat(entry.channel, entry.format)) return entry.format;
  const { format } = normalizeCmoChannelFormat(entry.channel, entry.format);
  if (entry.status !== "skipped" && !isCmoChannelFormat(entry.channel, format))
    throw unprocessableEntity(
      `${entry.id}: "${entry.channel}" / "${entry.format}" is a video's other shape, which Core posts from the video's alsoOn. Plan the video on its own network and list the shape in its alsoOn.`,
    );
  return format;
}

function withoutUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as Partial<T>;
}

/**
 * Writes calendar entries on live social networks as the version's Social
 * posts: a new entry (or one whose post was canceled) becomes a draft with
 * its planning record, the connection set when the Project has one for that
 * network; an entry with a post updates its plan, and its words and time
 * while it is a draft; a skipped one cancels it. Entries on other channels
 * are not produced. A talking video with `alsoOn` gets one more post per
 * network listed, planned as its entry with `videoOf`; a network taken off
 * the list cancels its post.
 */
export async function planMarketingStrategyPosts(
  db: Prisma.TransactionClient,
  input: {
    version: Pick<MarketingStrategy, "id" | "projectId"> &
      Partial<Pick<MarketingStrategy, "plan">>;
    workspaceId: string;
    entries: CmoCalendarEntry[];
    creator: { sokoBotId: string } | { userId: string };
    /**
     * Expected post revisions captured when production read the approved month
     * (keyed by post id or calendar entry id). Checked atomically before and
     * inside every Social write so late production saves never overwrite
     * intervening edits or moves.
     */
    expectedPostRevisions?: Readonly<Record<string, number>>;
    /**
     * When true (full start-of-turn production snapshot), any existing
     * non-canceled post absent from `expectedPostRevisions` was materialized
     * after the snapshot without being observed by this turn and must conflict.
     */
    forbidUnexpectedExistingPosts?: boolean;
    /**
     * Fallback timestamp guard for direct production saves that have no explicit
     * per-post revision snapshot: refuses any existing post modified after the
     * turn's last observation (`defaultAt`, overridden per post/entry id).
     */
    expectedPostUnchangedSince?: {
      defaultAt: Date;
      byPostId?: ReadonlyMap<string, Date>;
    };
    /**
     * Preloaded scoped published delivery evidence across related strategy
     * versions. When omitted, loaded automatically inside this call.
     */
    publishedDelivery?: ScopedPublishedDelivery;
    /**
     * Optional replaced strategy calendar, used when promoting an editable
     * `videoOf` copy to primary so an inherited primary draft caption never
     * overwrites the copy's authored caption.
     */
    replacedCalendar?: readonly CmoCalendarEntry[];
    /**
     * True during manual `approveMarketingStrategy`: reconciles carried-over
     * `SCHEDULED` posts whose approved caption or scheduled date/time changed
     * by returning them to `DRAFT` with the requested text and time.
     */
    reconcileScheduled?: boolean;
    /**
     * Called with ONLY the post/entry revisions written, canceled, or created by
     * this save so direct production turns advance their own written receipts
     * without ever adopting unread revisions for untouched posts.
     */
    onWrittenPostRevisions?: (written: {
      revisions: Record<string, number>;
      writtenAt: Date;
    }) => void;
  },
): Promise<void> {
  const { version } = input;
  if (!input.entries.some((entry) => socialPostProvider(entry.channel))) {
    return;
  }
  const posts = await db.socialPost.findMany({
    where: { marketingStrategyId: version.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      status: true,
      provider: true,
      revision: true,
      updatedAt: true,
      scheduledAt: true,
      text: true,
      socialConnectionId: true,
      socialConnection: { select: { subscriptionType: true } },
      planning: true,
      media: true,
    },
  });
  const publishedDelivery =
    input.publishedDelivery ??
    (await loadScopedPublishedDelivery(db, {
      projectId: version.projectId,
      targetStrategyId: version.id,
      targetPlan:
        version.plan !== undefined ? parseMarketingPlan(version.plan) : null,
    }));
  // Reserve actively PUBLISHING same-month rows symmetrically across primary
  // <-> non-shaped copy destinations without stamping them as confirmed published.
  const inFlightDelivery: ScopedPublishedDelivery = {
    primaryKeys: new Set<string>(),
    copyKeys: new Set<string>(),
  };
  for (const row of posts) {
    if (row.status === "PUBLISHING") {
      recordScopedDeliveryRow(inFlightDelivery, row);
    }
  }
  const connections = await db.projectSocialConnection.findMany({
    where: { projectId: version.projectId, status: "active" },
    orderBy: { createdAt: "asc" },
    select: { id: true, provider: true, subscriptionType: true },
  });
  const connectionById = new Map(connections.map((item) => [item.id, item]));
  const timeZone = await planTimeZone(version.projectId, db);
  // Separate exact UUIDs, standalone entries (no `videoOf`), and derived
  // `videoOf` copies so a derived copy can never hijack an independent
  // standalone post sharing its planning id, and a CANCELED row never shadows
  // an active non-CANCELED row for the same key.
  type PlannedPostRow = (typeof posts)[number];
  const byPostId = new Map<string, PlannedPostRow>();
  const byStandaloneEntry = new Map<string, PlannedPostRow>();
  const byVideoCopy = new Map<string, PlannedPostRow>();
  const byAnyCopyId = new Map<string, PlannedPostRow>();
  const setPreferred = (
    map: Map<string, PlannedPostRow>,
    key: string,
    post: PlannedPostRow,
  ) => {
    const existing = map.get(key);
    if (
      !existing ||
      existing.status === "CANCELED" ||
      post.status !== "CANCELED"
    ) {
      map.set(key, post);
    }
  };
  for (const post of posts) {
    byPostId.set(post.id, post);
    const postPlanning = parseSocialPostPlanning(post.planning);
    if (!postPlanning?.id) continue;
    if (postPlanning.videoOf) {
      setPreferred(
        byVideoCopy,
        `${postPlanning.videoOf}\0${postPlanning.id}`,
        post,
      );
      setPreferred(byAnyCopyId, postPlanning.id, post);
    } else {
      setPreferred(byStandaloneEntry, postPlanning.id, post);
    }
  }
  const resolveTargetPost = (
    entry: CmoCalendarEntry,
    isDerivedCopy: boolean,
  ): PlannedPostRow | undefined => {
    if (isDerivedCopy) {
      return entry.videoOf
        ? byVideoCopy.get(`${entry.videoOf}\0${entry.id}`)
        : undefined;
    }
    return (
      byPostId.get(entry.id) ??
      (entry.videoOf
        ? byVideoCopy.get(`${entry.videoOf}\0${entry.id}`)
        : undefined) ??
      byStandaloneEntry.get(entry.id) ??
      byAnyCopyId.get(entry.id)
    );
  };
  const expectedRevisionFor = (
    entryId: string,
    post: PlannedPostRow | undefined,
    stored: ReturnType<typeof parseSocialPostPlanning>,
  ): number | undefined => {
    if (!input.expectedPostRevisions) return undefined;
    return (
      (post ? input.expectedPostRevisions[post.id] : undefined) ??
      input.expectedPostRevisions[entryId] ??
      (stored?.id ? input.expectedPostRevisions[stored.id] : undefined)
    );
  };
  const unchangedSinceFor = (
    entryId: string,
    post: PlannedPostRow | undefined,
    stored: ReturnType<typeof parseSocialPostPlanning>,
  ): Date | undefined => {
    if (!input.expectedPostUnchangedSince) return undefined;
    const byPost = input.expectedPostUnchangedSince.byPostId;
    return (
      (post ? byPost?.get(post.id) : undefined) ??
      byPost?.get(entryId) ??
      (stored?.id ? byPost?.get(stored.id) : undefined) ??
      input.expectedPostUnchangedSince.defaultAt
    );
  };
  const hasRevisionGuards = Boolean(
    input.expectedPostRevisions ||
      input.expectedPostUnchangedSince ||
      input.forbidUnexpectedExistingPosts,
  );
  const assertPostObserved = (
    labelId: string,
    post: PlannedPostRow | undefined,
    stored: ReturnType<typeof parseSocialPostPlanning>,
  ) => {
    if (!hasRevisionGuards) return;
    const expected = expectedRevisionFor(labelId, post, stored);
    if (expected !== undefined && (!post || post.revision !== expected)) {
      throw new CmoConflictError(
        `Post ${labelId} changed while pieces were being written; reread the latest month before saving pieces`,
      );
    }
    if (
      input.forbidUnexpectedExistingPosts &&
      post &&
      input.expectedPostRevisions?.[post.id] === undefined
    ) {
      throw new CmoConflictError(
        `Post ${labelId} changed while pieces were being written; reread the latest month before saving pieces`,
      );
    }
    const unchangedSince = unchangedSinceFor(labelId, post, stored);
    if (
      expected === undefined &&
      unchangedSince &&
      post?.updatedAt &&
      post.updatedAt.getTime() > unchangedSince.getTime()
    ) {
      throw new CmoConflictError(
        `Post ${labelId} changed while pieces were being written; reread the latest month before saving pieces`,
      );
    }
  };
  if (hasRevisionGuards) {
    const touchedParentIds = new Set<string>();
    for (const entry of input.entries) {
      if (!socialPostProvider(entry.channel)) continue;
      const post = resolveTargetPost(entry, false);
      const stored = parseSocialPostPlanning(post?.planning);
      assertPostObserved(entry.id, post, stored);
      if (!stored?.videoOf) {
        touchedParentIds.add(stored?.id ?? entry.id);
      }
    }
    for (const post of posts) {
      const copyPlanning = parseSocialPostPlanning(post.planning);
      if (
        !copyPlanning?.videoOf ||
        !touchedParentIds.has(copyPlanning.videoOf)
      ) {
        continue;
      }
      assertPostObserved(post.id, post, copyPlanning);
    }
  }
  const now = new Date();
  const drafts: Prisma.SocialPostCreateManyInput[] = [];
  const updatedInBatch = new Set<string>();
  const writtenRevisions: Record<string, number> = {};
  const recordWritten = (
    postId: string | undefined,
    revision: number | undefined,
    ...entryIds: Array<string | undefined>
  ) => {
    if (revision === undefined) return;
    if (postId) writtenRevisions[postId] = revision;
    for (const id of entryIds) {
      if (id) writtenRevisions[id] = revision;
    }
  };
  const unpublished = (status: SocialPostStatus) =>
    (UNPUBLISHED_POST_STATUSES as readonly SocialPostStatus[]).includes(status);
  const replacedEntryById = new Map(
    (input.replacedCalendar ?? []).map((item) => [item.id, item] as const),
  );
  const findPromotableCopy = (
    entry: CmoCalendarEntry,
    provider: string,
    sentFormat: string,
  ): PlannedPostRow | undefined =>
    posts.find((candidate) => {
      if (!unpublished(candidate.status)) return false;
      if (candidate.provider !== provider) return false;
      const candidatePlanning = parseSocialPostPlanning(candidate.planning);
      if (!candidatePlanning || candidatePlanning.videoOf !== entry.id) {
        return false;
      }
      const copyFormat = candidatePlanning.format ?? "video";
      if (isCmoShapedVideoFormat(candidate.provider, copyFormat)) {
        return false;
      }
      return (
        normalizedCarryFormat(candidate.provider, copyFormat) ===
        normalizedCarryFormat(provider, sentFormat)
      );
    });
  const findDemotablePrimary = (
    entry: CmoCalendarEntry,
    provider: string,
  ): PlannedPostRow | undefined => {
    if (!entry.videoOf || isCmoShapedVideoFormat(provider, entry.format)) {
      return undefined;
    }
    const candidate = byStandaloneEntry.get(entry.videoOf);
    if (!candidate || !unpublished(candidate.status)) return undefined;
    if (candidate.provider !== provider) return undefined;
    const candidatePlanning = parseSocialPostPlanning(candidate.planning);
    if (!candidatePlanning || candidatePlanning.videoOf) return undefined;
    const candidateFormat = candidatePlanning.format ?? "post";
    if (isCmoShapedVideoFormat(candidate.provider, candidateFormat)) {
      return undefined;
    }
    return normalizedCarryFormat(candidate.provider, candidateFormat) ===
      normalizedCarryFormat(provider, entry.format)
      ? candidate
      : undefined;
  };
  const entries = [...input.entries];
  // The posts Core plans here for a talking video's other networks.
  const copies = new Set<CmoCalendarEntry>();
  // Read once, on the first video with alsoOn.
  let shapes: boolean | undefined;
  for (const entry of entries) {
    const provider = socialPostProvider(entry.channel);
    if (!provider) continue;
    const isDerivedCopy = copies.has(entry);
    let post = resolveTargetPost(entry, isDerivedCopy);
    let isPromotedCopy = false;
    let isDemotedPrimary = false;
    if (!isDerivedCopy && !entry.videoOf) {
      if (post && post.provider !== provider && post.id !== entry.id) {
        post = undefined;
      }
      if (!post || post.status === "CANCELED") {
        const promoted = findPromotableCopy(
          entry,
          provider,
          planEntryFormat({ ...entry, channel: provider }),
        );
        if (promoted) {
          post = promoted;
          isPromotedCopy = true;
        }
      }
    } else if (isDerivedCopy && (!post || post.status === "CANCELED")) {
      const demoted = findDemotablePrimary(entry, provider);
      if (demoted) {
        post = demoted;
        isDemotedPrimary = true;
      }
    }
    const stored = parseSocialPostPlanning(post?.planning);
    if (post && !updatedInBatch.has(post.id)) {
      assertPostObserved(
        isDerivedCopy || isPromotedCopy ? post.id : entry.id,
        post,
        stored,
      );
    }
    // A video's other shape stands only on the post Core made for it, found
    // by its post id or plan id; anywhere else it is held to the plan's
    // formats, as a plan save is.
    const sentFormat =
      copies.has(entry) ||
      (!isPromotedCopy && stored?.videoOf && stored.format === entry.format)
        ? entry.format
        : planEntryFormat({ ...entry, channel: provider });
    const planning = {
      ...withoutUndefined({
        ...stored,
        ...withoutUndefined(
          socialPostPlanningSchema.parse({ ...entry, format: sentFormat }),
        ),
        // Promoting an editable videoOf copy to primary clears its copy-link
        // metadata in place so its channel, media, firstComment, and authored
        // caption survive intact; demoting a primary to a non-shaped copy does
        // the symmetric update in place.
        ...(isPromotedCopy
          ? {
              alsoOn: entry.alsoOn,
              videoOf: undefined,
              videoOfTalking: undefined,
            }
          : isDemotedPrimary
            ? {
                alsoOn: undefined,
                videoOf: entry.videoOf,
                videoOfTalking: entry.videoOfTalking,
              }
            : stored?.videoOf && !copies.has(entry)
              ? {
                  // What a copy speaks is its entry's: a save of the copy changes
                  // its own caption and plan only.
                  // Core chose the copy's format (its network's shape).
                  format: stored.format,
                  // A short video's copy is the same file: its picture plan too.
                  visual: stored.visual,
                  visualFileIds: stored.visualFileIds,
                  script: stored.script,
                  presenter: stored.presenter,
                  voice: stored.voice,
                  shortFormat: stored.shortFormat,
                  hookLine: stored.hookLine,
                  languageCode: stored.languageCode,
                  alsoOn: undefined,
                  videoOf: stored.videoOf,
                  videoOfTalking: stored.videoOfTalking,
                }
              : {}),
      }),
      id:
        isPromotedCopy || isDemotedPrimary
          ? entry.id
          : (stored?.id ?? entry.id),
    };
    if (!planning.videoOf) {
      const wanted = cmoVideoCopies(
        {
          channel: provider,
          format: planning.format ?? entry.format,
          alsoOn: planning.alsoOn,
        },
        planning.alsoOn?.length
          ? (shapes ??= await cusoPostsVideoShapes(version.projectId, db))
          : false,
      );
      const wantedIds = new Set<string>();
      for (const target of wanted) {
        const copy = {
          ...entry,
          ...planning,
          id: videoCopyId(planning.id, target.name),
          channel: target.channel,
          format: target.format,
          // A linked copy's own delivery status is tracked in
          // `publishedDelivery.copyKeys`, never inherited from a published primary.
          status:
            entry.status === "skipped"
              ? ("skipped" as const)
              : entry.status === "published"
                ? ("idea" as const)
                : entry.status,
          alsoOn: undefined,
          // The marks of the owner's change ops belong to the post they made.
          applyOpId: undefined,
          applyCreateOpId: undefined,
          textAuthored: undefined,
          videoOf: planning.id,
          videoOfTalking: isCmoShapedVideoFormat(target.channel, target.format)
            ? isCmoTalkingFormat(provider, planning.format ?? entry.format)
            : undefined,
          draft: undefined,
          socialPostId: undefined,
        };
        wantedIds.add(copy.id);
        copies.add(copy);
        entries.push(copy);
      }
      // A copy is its planning id: a network can carry two (a Reel and a
      // feed video), and taking one off the list cancels only that one.
      for (const copy of posts) {
        if (copy.id === post?.id) continue;
        const copyPlanning = parseSocialPostPlanning(copy.planning);
        if (
          copyPlanning?.videoOf === planning.id &&
          !wantedIds.has(copyPlanning.id ?? "") &&
          unpublished(copy.status)
        ) {
          const copyExpectedRev = expectedRevisionFor(
            copyPlanning.id,
            copy,
            copyPlanning,
          );
          const copyUnchangedSince =
            copyExpectedRev === undefined
              ? unchangedSinceFor(copyPlanning.id, copy, copyPlanning)
              : undefined;
          const copyTargetRevision = copyExpectedRev ?? copy.revision;
          const canceled = await db.socialPost.updateMany({
            where: {
              id: copy.id,
              marketingStrategyId: version.id,
              ...(copyTargetRevision !== undefined
                ? { revision: copyTargetRevision }
                : {}),
              ...(copyUnchangedSince
                ? { updatedAt: { lte: copyUnchangedSince } }
                : {}),
            },
            data: canceledPost(now),
          });
          if (canceled.count !== 1) {
            throw new CmoConflictError(
              `Post ${copy.id} changed while pieces were being written; reread the latest month before saving pieces`,
            );
          }
          copy.status = "CANCELED";
          if (copyTargetRevision !== undefined) {
            copy.revision = copyTargetRevision + 1;
            recordWritten(copy.id, copy.revision);
          }
        }
      }
    }
    const connection = connections.find((item) => item.provider === provider);
    const entryDraft = entry.draft?.trim();
    if (!post || post.status === "CANCELED") {
      if (entry.status === "skipped" || entry.status === "published") continue;
      if (isDerivedCopy && entry.videoOf) {
        if (
          isCopyPublishedInDelivery(
            entry.videoOf,
            entry.id,
            provider,
            planning.format ?? entry.format,
            publishedDelivery,
          ) ||
          isCopyPublishedInDelivery(
            entry.videoOf,
            entry.id,
            provider,
            planning.format ?? entry.format,
            inFlightDelivery,
          )
        ) {
          continue;
        }
      } else {
        const primaryKey = publishedPrimaryKey(
          planning.id,
          provider,
          planning.format ?? entry.format,
        );
        if (
          publishedDelivery.primaryKeys.has(primaryKey) ||
          inFlightDelivery.primaryKeys.has(primaryKey)
        ) {
          continue;
        }
      }
      const { textAuthored: _ignored, ...draftPlanning } = planning;
      drafts.push({
        projectId: version.projectId,
        workspaceId: input.workspaceId,
        marketingStrategyId: version.id,
        provider,
        socialConnectionId: connection?.id ?? null,
        text: entryDraft
          ? clipText(entryDraft, provider, connection?.subscriptionType)
          : placeholderText(entry, provider),
        status: "DRAFT",
        scheduledAt: plannedAt(entry, timeZone),
        timezone: timeZone,
        ...("sokoBotId" in input.creator
          ? { creatorSokoBotId: input.creator.sokoBotId }
          : { creatorUserId: input.creator.userId }),
        planning: entryDraft
          ? { ...draftPlanning, textAuthored: true }
          : draftPlanning,
      });
      continue;
    }
    if (!unpublished(post.status)) continue;
    // A piece whose render inputs changed loses stale rendered media so Core
    // regenerates it before scheduling.
    const remake =
      mediaInputsChanged(stored, planning) &&
      parseSocialPostMedia(post.media, post.id).length > 0;
    const existingWritten = postWritten(
      { text: post.text ?? "", provider: post.provider },
      stored,
    );
    const replacedDraft = replacedEntryById.get(entry.id)?.draft?.trim();
    const effectiveEntryDraft =
      isPromotedCopy && existingWritten && entryDraft === replacedDraft
        ? undefined
        : entryDraft;
    const postSubscriptionType = post.socialConnectionId
      ? (connectionById.get(post.socialConnectionId)?.subscriptionType ??
        post.socialConnection?.subscriptionType ??
        null)
      : null;
    const clippedEffectiveDraft = effectiveEntryDraft
      ? clipText(effectiveEntryDraft, post.provider, postSubscriptionType)
      : undefined;
    const nextScheduledAt = plannedAt(entry, timeZone);
    const scheduledCaptionChanged =
      post.status === "SCHEDULED" &&
      Boolean(clippedEffectiveDraft) &&
      clippedEffectiveDraft !== (post.text ?? "").trim();
    const scheduledTimeChanged =
      post.status === "SCHEDULED" &&
      post.scheduledAt != null &&
      nextScheduledAt != null &&
      post.scheduledAt.getTime() !== nextScheduledAt.getTime();
    // During manual strategy approval, a scheduled post whose approved caption
    // or planned time changed returns to DRAFT with the requested wording/time
    // so stale scheduled copy or timing never stays live (while preserving
    // uploaded media when render inputs did not change).
    const unschedule =
      remake ||
      (input.reconcileScheduled === true &&
        (scheduledCaptionChanged || scheduledTimeChanged));
    // A scheduled post's words and time change through Social, which checks them.
    const draft = post.status !== "SCHEDULED" || unschedule;
    const { textAuthored: _ignoredAuthored, ...cleanPlanning } = planning;
    const updatedPlanning =
      (draft && Boolean(effectiveEntryDraft)) || existingWritten
        ? { ...cleanPlanning, textAuthored: true }
        : cleanPlanning;
    const postExpectedRev = updatedInBatch.has(post.id)
      ? undefined
      : expectedRevisionFor(entry.id, post, stored);
    const postUnchangedSince =
      updatedInBatch.has(post.id) || postExpectedRev !== undefined
        ? undefined
        : unchangedSinceFor(entry.id, post, stored);
    const postTargetRevision = postExpectedRev ?? post.revision;
    const nextText =
      draft && clippedEffectiveDraft
        ? clippedEffectiveDraft
        : draft && !existingWritten
          ? placeholderText(
              {
                brief: cleanPlanning.brief,
                title: cleanPlanning.title ?? entry.title,
              },
              post.provider,
            )
          : undefined;
    const updateData =
      entry.status === "skipped"
        ? canceledPost(now)
        : {
            planning: updatedPlanning,
            ...(unschedule
              ? {
                  status: "DRAFT" as const,
                  scheduledByUserId: null,
                  scheduledByCoworkerId: null,
                  nextAttemptAt: null,
                }
              : {}),
            ...(remake ? { media: [] } : {}),
            ...(draft
              ? {
                  scheduledAt: nextScheduledAt,
                  ...(nextText !== undefined ? { text: nextText } : {}),
                }
              : {}),
            revision: { increment: 1 },
          };
    const updated = await db.socialPost.updateMany({
      where: {
        id: post.id,
        marketingStrategyId: version.id,
        ...(postTargetRevision !== undefined
          ? { revision: postTargetRevision }
          : {}),
        ...(postUnchangedSince
          ? { updatedAt: { lte: postUnchangedSince } }
          : {}),
      },
      data: updateData,
    });
    if (updated.count !== 1) {
      throw new CmoConflictError(
        `Post ${entry.id} changed while pieces were being written; reread the latest month before saving pieces`,
      );
    }
    // Keep the in-memory row aligned so a later entry in the same batch (e.g.
    // a video's generated copy after an explicit copy save) reads fresh state.
    if (entry.status === "skipped") {
      post.status = "CANCELED";
    } else {
      post.planning = updatedPlanning;
      if (remake) {
        post.media = [];
        post.status = "DRAFT";
      }
      if (nextText !== undefined) {
        post.text = nextText;
      }
    }
    if (postTargetRevision !== undefined) {
      post.revision = postTargetRevision + 1;
      const writtenEntryIds =
        stored?.videoOf || planning.videoOf ? [] : [stored?.id, planning.id];
      recordWritten(post.id, post.revision, ...writtenEntryIds);
    }
    post.updatedAt = now;
    updatedInBatch.add(post.id);
  }
  if (drafts.length > 0) {
    await db.socialPost.createMany({ data: drafts });
    if (input.onWrittenPostRevisions) {
      const existingIds = posts.map((post) => post.id);
      const createdRows = await db.socialPost.findMany({
        where: {
          marketingStrategyId: version.id,
          ...(existingIds.length > 0 ? { id: { notIn: existingIds } } : {}),
        },
        select: { id: true, revision: true, planning: true },
      });
      for (const created of createdRows) {
        const createdPlanning = parseSocialPostPlanning(created.planning);
        recordWritten(
          created.id,
          created.revision,
          createdPlanning?.videoOf ? undefined : createdPlanning?.id,
        );
      }
      for (const draft of drafts) {
        const draftPlanning = parseSocialPostPlanning(draft.planning);
        if (
          draftPlanning?.id &&
          !draftPlanning.videoOf &&
          writtenRevisions[draftPlanning.id] === undefined
        ) {
          writtenRevisions[draftPlanning.id] = 0;
        }
      }
    }
  }
  if (
    input.onWrittenPostRevisions &&
    Object.keys(writtenRevisions).length > 0
  ) {
    input.onWrittenPostRevisions({
      revisions: writtenRevisions,
      writtenAt: new Date(),
    });
  }
}

/** A version's Social post, as a calendar entry and the media it carries. */
export interface MarketingStrategyPost {
  entry: CmoCalendarEntry;
  /** The plan's entry it was made from, if any. */
  entryId: string | null;
  /** Non-empty first comment attached to the post, if any. */
  firstComment?: string;
  media: SocialPostMediaRef[];
  /** The post's revision, which an edit of its words names. */
  revision: number;
}

const CALENDAR_STATUS: Record<SocialPostStatus, CmoCalendarEntry["status"]> = {
  DRAFT: "draft",
  NEEDS_APPROVAL: "draft",
  FAILED: "draft",
  MISSED: "draft",
  SCHEDULED: "scheduled",
  PUBLISHING: "scheduled",
  PUBLISHED: "published",
  CANCELED: "skipped",
};

const RECONNECT_ERROR = /reconnect|revoked|authoriz/i;
/**
 * A network pausing our app's posting: our words from Core's publisher, or the
 * network's own cap error on posts from before. Never the owner's to fix.
 */
const PAUSED_ERROR =
  /paused our posting|spend.?cap|usage.?cap|UsageCapExceeded/i;

/**
 * Why a post did not go out, as the owner reads it on the Calendar and
 * Today; null for a post that has not failed or missed its time. A post the
 * network's pause moved on stays scheduled and says it waits.
 */
export function socialPostNotSent(post: {
  status: SocialPostStatus;
  provider: string;
  lastError: string | null;
}): string | null {
  const provider = post.provider.toLowerCase() as SocialPostProvider;
  const network = socialPostProviderLabel(provider) ?? post.provider;
  const error = post.lastError ?? "";
  if (post.status === "SCHEDULED" && PAUSED_ERROR.test(error)) {
    return `${network} paused our posting for now; Cuso will try again.`;
  }
  if (post.status === "MISSED") return "It missed its time.";
  if (post.status !== "FAILED") return null;
  if (PAUSED_ERROR.test(error)) {
    return `${network} paused our posting for a day. Ask Cuso to post it again.`;
  }
  if (RECONNECT_ERROR.test(error)) {
    return `${network} needs reconnecting in Channels.`;
  }
  // Networks answer with JSON; its "detail" is the one human sentence.
  const detail = /"detail"\s*:\s*"([^"]{1,200})"/.exec(error)?.[1]?.trim();
  return detail
    ? `${network} refused it: ${detail.replace(/\.?$/, ".")}`
    : `${network} refused it.`;
}

/** The Social posts a version's calendar became, oldest first. */
export async function listMarketingStrategyPosts(
  version: Pick<MarketingStrategy, "id" | "projectId">,
  db: Prisma.TransactionClient = prisma,
): Promise<MarketingStrategyPost[]> {
  const posts = await db.socialPost.findMany({
    where: { marketingStrategyId: version.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      provider: true,
      text: true,
      firstComment: true,
      media: true,
      status: true,
      lastError: true,
      revision: true,
      scheduledAt: true,
      createdAt: true,
      planning: true,
    },
  });
  if (posts.length === 0) return [];
  const timeZone = await planTimeZone(version.projectId, db);
  // Entries read under their post's id, so a talking video's copies name
  // its post too: by its plan id they never found it and were never made.
  // Skip `videoOf` copies so a linked copy sharing a planning id never shadows
  // an independent standalone post.
  const postIds = new Map<string, string>();
  for (const post of posts) {
    const planning = parseSocialPostPlanning(post.planning);
    if (!planning?.id || planning.videoOf) continue;
    if (!postIds.has(planning.id) || post.status !== "CANCELED") {
      postIds.set(planning.id, post.id);
    }
  }
  return posts.map((post) => {
    const planning = parseSocialPostPlanning(post.planning);
    const videoOf = planning?.videoOf
      ? (postIds.get(planning.videoOf) ?? planning.videoOf)
      : undefined;
    const at = post.scheduledAt ?? post.createdAt;
    const { hour, minute } = getLocalTimeParts(at, timeZone);
    const title = planning?.title ?? post.text.slice(0, 80);
    const written = postWritten(post, planning);
    const status = CALENDAR_STATUS[post.status];
    const notSent = socialPostNotSent(post);
    const firstComment = post.firstComment?.trim() || undefined;
    return {
      entry: {
        ...planning,
        id: post.id,
        socialPostId: post.id,
        ...(videoOf ? { videoOf } : {}),
        channel: post.provider,
        title,
        format: planning?.format ?? "post",
        date: toLocalDateKey(at, timeZone),
        time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
        status: status === "draft" && !written ? "idea" : status,
        ...(written ? { draft: post.text } : {}),
        ...(notSent ? { notSent } : {}),
      },
      entryId: planning?.id ?? null,
      ...(firstComment ? { firstComment } : {}),
      media: parseSocialPostMedia(post.media, post.id),
      revision: post.revision,
    };
  });
}

/**
 * The calendar as carried out: each entry that became a Social post reads
 * from it (under the post's id), and posts added since join the plan's
 * other entries.
 */
export function withSocialPostCalendar(
  plan: MarketingStrategyPlan,
  posts: MarketingStrategyPost[],
): MarketingStrategyPlan {
  if (posts.length === 0) return plan;
  const standalone = new Map<string, CmoCalendarEntry>();
  const copies = new Map<string, CmoCalendarEntry>();
  const extras: CmoCalendarEntry[] = [];
  const put = (
    map: Map<string, CmoCalendarEntry>,
    key: string,
    entry: CmoCalendarEntry,
  ) => {
    const existing = map.get(key);
    if (!existing || existing.status === "skipped") {
      map.set(key, entry);
      return;
    }
    if (entry.status === "skipped") return;
    if (existing.id !== entry.id) {
      extras.push(entry);
    } else {
      map.set(key, entry);
    }
  };
  for (const post of posts) {
    if (post.entry.videoOf) {
      put(
        copies,
        `${post.entry.videoOf}\0${post.entryId ?? post.entry.id}`,
        post.entry,
      );
    } else {
      put(standalone, post.entryId ?? post.entry.id, post.entry);
    }
  }
  const planned = plan.calendar.map((entry) => {
    const post = standalone.get(entry.id);
    if (post) {
      standalone.delete(entry.id);
      return post;
    }
    return entry;
  });
  return {
    ...plan,
    calendar: [
      ...planned,
      ...standalone.values(),
      ...copies.values(),
      ...extras,
    ].sort((left, right) =>
      left.date === right.date
        ? (left.time ?? "").localeCompare(right.time ?? "")
        : left.date.localeCompare(right.date),
    ),
  };
}

/** Whether a calendar entry is written as a Project file. */
export function isMarketingFilePiece(
  entry: Pick<CmoCalendarEntry, "channel">,
): boolean {
  return socialPostProvider(entry.channel) === null;
}

/** The pictures an entry names, the cover first, each once. */
export function entryMedia(
  entry: Pick<CmoCalendarEntry, "imageFileId" | "slideFileIds">,
): string[] {
  return [
    ...new Set([
      ...(entry.imageFileId ? [entry.imageFileId] : []),
      ...(entry.slideFileIds ?? []),
    ]),
  ];
}

/** A written piece that is not a Social post: its file and its pictures. */
export interface MarketingStrategyFilePiece {
  fileId: string;
  /** Picture file ids, the cover first. */
  media: string[];
  /** Timestamp of the MarketingStrategyFile row when read, for atomic media updates. */
  updatedAt?: Date;
  /** A Google search ad's parts, when the piece is one. */
  searchAd: CmoSearchAd | null;
  /** The Google Ads campaign the owner launched from it. */
  adCampaign: { accountId: string; campaignId: string } | null;
}

/** The version's written pieces that are Project files, by calendar entry id. */
export async function listMarketingStrategyFiles(
  version: Pick<MarketingStrategy, "id">,
  db: Prisma.TransactionClient = prisma,
): Promise<Map<string, MarketingStrategyFilePiece>> {
  const links = await db.marketingStrategyFile.findMany({
    where: {
      marketingStrategyId: version.id,
      fileResource: { lifecycle: "ACTIVE" },
    },
    select: {
      entryId: true,
      fileResourceId: true,
      mediaFileIds: true,
      updatedAt: true,
      searchAd: true,
      adAccountId: true,
      adCampaignId: true,
    },
  });
  return new Map(
    links.map((link) => {
      const searchAd = cmoSearchAdSchema.safeParse(link.searchAd);
      return [
        link.entryId,
        {
          fileId: link.fileResourceId,
          media: link.mediaFileIds,
          updatedAt: link.updatedAt,
          searchAd: searchAd.success ? searchAd.data : null,
          adCampaign:
            link.adAccountId && link.adCampaignId
              ? { accountId: link.adAccountId, campaignId: link.adCampaignId }
              : null,
        },
      ];
    }),
  );
}

/** The plan with each written piece's file and pictures: drafts that live in Files. */
export function withMarketingFiles(
  plan: MarketingStrategyPlan,
  files: ReadonlyMap<string, MarketingStrategyFilePiece>,
): MarketingStrategyPlan {
  if (files.size === 0) return plan;
  return {
    ...plan,
    calendar: plan.calendar.map((entry) => {
      const piece = files.get(entry.id);
      if (!piece || !isMarketingFilePiece(entry)) return entry;
      const [cover] = piece.media;
      return {
        ...entry,
        fileId: piece.fileId,
        ...(cover ? { imageFileId: cover } : {}),
        ...(piece.media.length > 1 ? { slideFileIds: piece.media } : {}),
        ...(piece.searchAd ? { searchAd: piece.searchAd } : {}),
        ...(piece.adCampaign ? { adCampaign: piece.adCampaign } : {}),
        status: entry.status === "idea" ? "draft" : entry.status,
      };
    }),
  };
}

/**
 * A version's plan as its readers see it: once approved, its social
 * entries are the Project's Social posts and its other written pieces the
 * Project's Files.
 */
export async function readMarketingPlan(
  version: MarketingStrategy | null,
  db: Prisma.TransactionClient = prisma,
): Promise<MarketingStrategyPlan | null> {
  const plan = parseMarketingPlan(version?.plan);
  if (!plan || !version?.approvedAt) return plan;
  return withMarketingFiles(
    withSocialPostCalendar(plan, await listMarketingStrategyPosts(version, db)),
    await listMarketingStrategyFiles(version, db),
  );
}

/**
 * Answers one of a version's yes/no questions. Answers belong to their
 * version, so answering an older one never touches the current plan.
 */
export async function answerMarketingStrategyQuestion(input: {
  projectId: string;
  strategyId: string;
  questionId: string;
  answer: CmoBrandAnswer;
  note?: string;
}): Promise<MarketingStrategy> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE id = ${input.strategyId}::uuid FOR UPDATE`;
    const version = await tx.marketingStrategy.findFirst({
      where: { id: input.strategyId, projectId: input.projectId },
    });
    if (!version) throw notFound("Marketing strategy version not found");
    const plan = parseMarketingPlan(version.plan);
    if (!plan) {
      throw internalServerError("Marketing strategy version has no valid plan");
    }
    const previous = plan.questions.find(
      (question) => question.id === input.questionId,
    );
    if (!previous) {
      throw notFound("That question is not in the strategy");
    }
    const note = answerNote(input.answer, input.note);
    return tx.marketingStrategy.update({
      where: { id: version.id },
      data: {
        plan: jsonInput({
          ...plan,
          changes: changesAfterPlanAnswer({
            changes: plan.changes,
            previous,
            answer: input.answer,
            note,
          }),
          questions: plan.questions.map((question) => {
            if (question.id !== input.questionId) return question;
            const { note: _previousNote, ...fields } = question;
            return {
              ...fields,
              answer: input.answer,
              ...(note !== undefined ? { note } : {}),
            };
          }),
        }),
      },
    });
  });
}
