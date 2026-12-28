import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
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
  CMO_MEDIA_HOLD_PREFIX,
  cleanCmoFormatChange,
  clipText,
  cmoFormatInvalidatesMedia,
  cmoPostMediaProblem,
  cmoSlideLimitProblem,
  placeholderText,
  postWritten,
  spokenChanged,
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
import { changesAfterPlanAnswer } from "@/helpers/question-answers";
import { parseSocialPostMedia } from "@/helpers/social-post-media";
import {
  CMO_PLAN_PAUSED_HOLD,
  YOUTUBE_DAILY_LIMIT_SUMMARY,
} from "@/helpers/social-post-publish-errors";
import { organizationRoleInWorkspace } from "@/helpers/soko-bot-management";
import {
  getLocalTimeParts,
  toLocalDateKey,
  zonedDateTimeLocalToUtc,
} from "@/helpers/task-schedule";
import {
  createNetworkScope,
  type NetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { postLinkTagger, trackedPostLinks } from "@/lib/social-post-writing";
import { hasOpenCmoApply } from "@/services/cmo-change-apply.service";
import { CmoConflictError, LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";
import { madeTestCopy } from "@/services/project-test-copy";
import {
  settledTurnStatus,
  TURN_ROW_SELECT,
} from "@/services/soko-bot-turn-progress.service";
import { cmoLinkSite } from "./cmo-link-site";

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

interface OverviewStrategyRow extends MarketingStrategyVersion {
  plan: Prisma.JsonValue | null;
  monthReview: Prisma.JsonValue | null;
  isNewest: boolean;
  inPage: boolean;
}

/**
 * Single-snapshot read of the CMO overview's strategy data: the newest `take`
 * version headers plus the full `plan` and `monthReview` for the newest and
 * approved versions (transferred once when they are the same row).
 */
export async function readOverviewMarketingStrategies(
  projectId: string,
  take: number,
  db: Prisma.TransactionClient = prisma,
): Promise<{
  approved: MarketingStrategy | null;
  newest: MarketingStrategy | null;
  strategyVersions: MarketingStrategyVersion[];
}> {
  const rows = await db.$queryRaw<OverviewStrategyRow[]>`
    WITH versions AS (
      SELECT
        "id",
        "projectId",
        "createdAt",
        "updatedAt",
        "authorSokoBotId",
        "authorUserId",
        "authorTurnId",
        "approvedAt",
        "approvedByUserId",
        ROW_NUMBER() OVER (ORDER BY "createdAt" DESC, "id" DESC) AS rn
      FROM ${sharedTable("marketing_strategy")}
      WHERE "projectId" = ${projectId}::uuid
    )
    SELECT
      v."id",
      v."projectId",
      v."createdAt",
      v."updatedAt",
      v."authorSokoBotId",
      v."authorUserId",
      v."authorTurnId",
      v."approvedAt",
      v."approvedByUserId",
      CASE WHEN v.rn = 1 OR v."approvedAt" IS NOT NULL THEN ms."plan" ELSE NULL END AS "plan",
      CASE WHEN v.rn = 1 OR v."approvedAt" IS NOT NULL THEN ms."monthReview" ELSE NULL END AS "monthReview",
      (v.rn = 1) AS "isNewest",
      (v.rn <= ${take}) AS "inPage"
    FROM versions AS v
    INNER JOIN ${sharedTable("marketing_strategy")} AS ms ON ms."id" = v."id"
    WHERE v.rn <= ${take} OR v."approvedAt" IS NOT NULL
    ORDER BY v.rn ASC
  `;
  const toStrategy = (row: OverviewStrategyRow): MarketingStrategy => ({
    id: row.id,
    projectId: row.projectId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    authorSokoBotId: row.authorSokoBotId,
    authorUserId: row.authorUserId,
    authorTurnId: row.authorTurnId,
    approvedAt: row.approvedAt,
    approvedByUserId: row.approvedByUserId,
    plan: row.plan,
    monthReview: row.monthReview,
  });
  let approved: MarketingStrategy | null = null;
  let newest: MarketingStrategy | null = null;
  const strategyVersions: MarketingStrategyVersion[] = [];
  for (const row of rows) {
    if (row.inPage) {
      strategyVersions.push({
        id: row.id,
        projectId: row.projectId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        authorSokoBotId: row.authorSokoBotId,
        authorUserId: row.authorUserId,
        authorTurnId: row.authorTurnId,
        approvedAt: row.approvedAt,
        approvedByUserId: row.approvedByUserId,
      });
    }
    if (row.isNewest || row.approvedAt !== null) {
      const full = toStrategy(row);
      if (row.isNewest) newest = full;
      if (row.approvedAt !== null) approved = full;
    }
  }
  return { approved, newest, strategyVersions };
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
    if (await hasOpenCmoApply(tx, input.projectId)) {
      throw conflict(
        "A strategy change is currently being applied or undone; try again in a moment",
      );
    }
    const version = await tx.marketingStrategy.findFirst({
      where: { id: input.strategyId, projectId: input.projectId },
    });
    if (!version) throw notFound("Marketing strategy version not found");
    if (version.approvedAt) return version;
    const replaced = await tx.marketingStrategy.findFirst({
      where: { projectId: input.projectId, approvedAt: { not: null } },
      select: { id: true, plan: true },
    });
    const now = new Date();
    const timeZone = await planTimeZone(input.projectId, tx);
    const today = toLocalDateKey(now, timeZone);
    const entries = (parseMarketingPlan(version.plan)?.calendar ?? []).filter(
      (entry) =>
        entry.date >= today &&
        entry.status !== "published" &&
        entry.status !== "skipped",
    );
    const publishedSince = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    const alreadyPublished = await tx.socialPost.findMany({
      where: {
        projectId: input.projectId,
        status: { in: ["PUBLISHED", "PUBLISHING"] },
        OR: [
          { scheduledAt: { gte: publishedSince } },
          { publishedAt: { gte: publishedSince } },
        ],
      },
      select: { id: true, provider: true, scheduledAt: true, planning: true },
    });
    if (replaced) {
      await carryOverMadePieces(tx, {
        from: replaced,
        projectId: input.projectId,
        timeZone,
        toId: version.id,
        entries,
      });
    }
    await tx.marketingStrategy.updateMany({
      where: { projectId: input.projectId, approvedAt: { not: null } },
      data: { approvedAt: null, approvedByUserId: null },
    });
    const approved = await tx.marketingStrategy.update({
      where: { id: version.id },
      data: { approvedAt: now, approvedByUserId: input.userId },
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
      version,
      workspaceId: input.workspaceId,
      // Approval supplies the full calendar. An omitted list removes the last copy.
      entries: entries.map((entry) =>
        !entry.videoOf &&
        !entry.alsoOn &&
        (isCmoTalkingFormat(entry.channel, entry.format) ||
          isCmoShortVideoFormat(entry.channel, entry.format))
          ? { ...entry, alsoOn: [] }
          : entry,
      ),
      alreadyPublished,
      creator: version.authorSokoBotId
        ? { sokoBotId: version.authorSokoBotId }
        : { userId: input.userId },
    });
    return approved;
  });
}

function planConnections(db: Prisma.TransactionClient, projectId: string) {
  return db.projectSocialConnection.findMany({
    where: { projectId, status: "active" },
    orderBy: { createdAt: "asc" },
    select: { id: true, provider: true, subscriptionType: true },
  });
}

async function draftLinkTagger(
  db: Prisma.TransactionClient,
  projectId: string,
  entries: readonly CmoCalendarEntry[],
) {
  const site = entries.some((entry) => entry.draft?.includes("://"))
    ? await cmoLinkSite(db, projectId)
    : null;
  return (text: string, id: string, provider: string, at: Date) =>
    postLinkTagger(site?.siteUrl, id, provider, at, site?.offers)(text);
}

const pieceIntent = socialPostPlanningSchema.omit({
  id: true,
  title: true,
  brief: true,
  format: true,
  videoOf: true,
  videoOfTalking: true,
  alsoOn: true,
  textAuthored: true,
  applyOpId: true,
  applyCreateOpId: true,
});

function samePieceExceptCopy(
  previous: CmoCalendarEntry,
  next: CmoCalendarEntry,
): boolean {
  return (
    previous.channel === next.channel &&
    previous.videoOf === next.videoOf &&
    previous.videoOfTalking === next.videoOfTalking &&
    previous.format === next.format &&
    sameTitle(previous.title, next.title) &&
    previous.imageFileId === next.imageFileId &&
    isDeepStrictEqual(previous.slideFileIds, next.slideFileIds) &&
    isDeepStrictEqual(
      withoutUndefined(pieceIntent.parse(previous)),
      withoutUndefined(pieceIntent.parse(next)),
    )
  );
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
    projectId: string;
    timeZone: string;
    entries: CmoCalendarEntry[];
  },
): Promise<void> {
  if (input.from.id === input.toId || input.entries.length === 0) return;
  const before = new Map(
    (parseMarketingPlan(input.from.plan)?.calendar ?? []).map((entry) => [
      entry.id,
      entry,
    ]),
  );
  const drafts = new Map<string, CmoCalendarEntry>();
  const unchanged = new Map<string, CmoCalendarEntry>();
  for (const entry of input.entries) {
    const previous = before.get(entry.id);
    if (previous) {
      if (!samePieceExceptCopy(previous, entry)) continue;
      // The planner preserves omitted fields, so removals need a fresh draft.
      if ((previous.draft && !entry.draft) || (previous.brief && !entry.brief))
        continue;
      if (previous.draft === entry.draft && previous.brief === entry.brief)
        unchanged.set(entry.id, entry);
    } else if (entry.imageFileId || entry.slideFileIds?.length) {
      // A Social-only draft has no calendar file IDs to compare.
      continue;
    }
    drafts.set(entry.id, entry);
  }
  if (!drafts.size) return;
  const posts = await tx.socialPost.findMany({
    where: {
      marketingStrategyId: input.from.id,
      status: { in: [...UNPUBLISHED_POST_STATUSES] },
    },
    select: {
      id: true,
      planning: true,
      provider: true,
      status: true,
      socialConnectionId: true,
      scheduledAt: true,
      text: true,
      revision: true,
    },
  });
  const connections = await planConnections(tx, input.projectId);
  const shapes = input.entries.some((entry) => entry.alsoOn?.length)
    ? await cusoPostsVideoShapes(input.projectId, tx)
    : false;
  const tagDraft = await draftLinkTagger(tx, input.projectId, [
    ...unchanged.values(),
  ]);
  const moved = posts.filter((post) => {
    const planning = parseSocialPostPlanning(post.planning);
    if (!planning) return false;
    // The planner can rewrite a draft's caption and brief in place after transfer.
    const draft = post.status === "DRAFT";
    const candidates = draft ? drafts : unchanged;
    const parent = candidates.get(planning.videoOf ?? planning.id);
    if (!parent || parent.videoOf) return false;
    const providerConnections = connections.filter(
      (item) => item.provider === post.provider,
    );
    const boundConnection = providerConnections.find(
      (item) => item.id === post.socialConnectionId,
    );
    if (post.socialConnectionId !== null && !boundConnection) return false;
    if (
      post.socialConnectionId === null &&
      post.status === "SCHEDULED" &&
      providerConnections.length > 0
    )
      return false;
    let entry = parent;
    if (planning.videoOf) {
      // A talking video's post on another network moves with its entry.
      const target = cmoVideoCopies(parent, shapes).find(
        (copy) =>
          copy.channel === post.provider && copy.format === planning.format,
      );
      if (!target) return false;
      const explicit = input.entries.find(
        (item) => item.id === planning.id || item.id === post.id,
      );
      if (
        explicit &&
        (!candidates.has(explicit.id) ||
          explicit.channel !== target.channel ||
          explicit.format !== target.format)
      )
        return false;
      const derived = {
        ...parent,
        channel: target.channel,
        format: target.format,
        draft: undefined,
        videoOf: parent.id,
      };
      entry = explicit
        ? mergeDerivedAndExplicitCopy(derived, explicit)
        : derived;
    } else if (
      post.provider !== socialPostProvider(entry.channel) ||
      planning.format !== planEntryFormat(entry)
    )
      return false;
    const instant = plannedAt(entry, input.timeZone);
    const entryDraft = entry.draft?.trim();
    if (
      !sameTitle(entry.title, planning.title) ||
      !instant ||
      post.scheduledAt?.getTime() !== instant.getTime() ||
      (!draft && entry.brief !== undefined && entry.brief !== planning.brief)
    )
      return false;
    if (!draft && entryDraft) {
      const clip = (text: string) =>
        clipText(text, post.provider, boundConnection?.subscriptionType);
      if (
        clip(entryDraft) !== post.text &&
        clip(tagDraft(entryDraft, post.id, post.provider, instant)) !==
          post.text
      )
        return false;
    }
    // Production writes finished briefs to the post. Omitted fields on both
    // plans keep that work, while explicit instructions must still match it.
    const intended = withoutUndefined(pieceIntent.parse(entry));
    return isDeepStrictEqual({ ...planning, ...intended }, planning);
  });
  if (moved.length > 0) {
    const result = await tx.socialPost.updateMany({
      where: {
        marketingStrategyId: input.from.id,
        status: { in: [...UNPUBLISHED_POST_STATUSES] },
        OR: moved.map(({ id, revision }) => ({ id, revision })),
      },
      data: { marketingStrategyId: input.toId, revision: { increment: 1 } },
    });
    if (result.count !== moved.length)
      throw conflict("A post changed during approval. Retry approval.");
  }
  if (!unchanged.size) return;
  const files = await tx.marketingStrategyFile.findMany({
    where: {
      marketingStrategyId: input.from.id,
      entryId: { in: [...unchanged.keys()] },
    },
    select: {
      entryId: true,
      fileResourceId: true,
      mediaFileIds: true,
      searchAd: true,
      adAccountId: true,
      adCampaignId: true,
      metaPackage: true,
      adReview: true,
    },
  });
  if (files.length > 0) {
    await tx.marketingStrategyFile.createMany({
      data: files.map(({ searchAd, metaPackage, adReview, ...file }) => ({
        ...file,
        marketingStrategyId: input.toId,
        ...(searchAd ? { searchAd } : {}),
        ...(metaPackage ? { metaPackage } : {}),
        ...(adReview ? { adReview } : {}),
      })),
      skipDuplicates: true,
    });
  }
}

/** Two titles name the same piece when only case, spaces or marks differ. */
export function sameTitle(left: string, right: string): boolean {
  const squash = (text: string) =>
    text
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
  const key = squash(left);
  return key ? key === squash(right) : left.trim() === right.trim();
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

/**
 * The split layout's read of `planTimeZones`: Mainnet's rhythms with their
 * bot's Project, on the client it was given, which is a shared-side
 * transaction in a change's apply. As on the Prisma call, no order.
 */
async function rhythmZonesOnSplit(
  scope: NetworkScope,
  db: Prisma.TransactionClient,
  projectIds: string[],
) {
  const rows = await db.$queryRaw<{ timezone: string; projectId: string }[]>`
    SELECT s."timezone", b."projectId"
    FROM ${scope.networkTable("soko_bot_schedule")} s
    JOIN ${sharedTable("soko_bot")} b ON b."id" = s."sokoBotId"
    WHERE b."projectId" = ANY(${projectIds}::uuid[]) AND s."systemKey" IS NOT NULL`;
  return rows.map(({ timezone, projectId }) => ({
    timezone,
    sokoBot: { projectId },
  }));
}

/** `planTimeZone` for many Projects at once; a Project without bot rhythms is left out (UTC). */
export async function planTimeZones(
  projectIds: string[],
  db: Prisma.TransactionClient = prisma,
): Promise<Map<string, string>> {
  // Schedules are Mainnet's: CMO and the rhythms read Mainnet's schedule tables.
  const scope = createNetworkScope("mainnet");
  const net = sharedTxAsNetworkDb(scope, db);
  const schedules = net
    ? await net.sokoBotSchedule.findMany({
        where: {
          sokoBot: { projectId: { in: projectIds } },
          systemKey: { not: null },
        },
        select: { timezone: true, sokoBot: { select: { projectId: true } } },
      })
    : await rhythmZonesOnSplit(scope, db, projectIds);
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

const MAX_CALENDAR_ENTRY_ID_LENGTH = 64;

function sliceSafeUtf16(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const sliced = value.slice(0, maxLength);
  const lastCode = sliced.charCodeAt(sliced.length - 1);
  return lastCode >= 0xd800 && lastCode <= 0xdbff
    ? sliced.slice(0, -1)
    : sliced;
}

/** Legacy truncated planning id format for existing linked copies. */
function legacyVideoCopyId(entryId: string, network: string): string {
  return `${entryId.slice(0, MAX_CALENDAR_ENTRY_ID_LENGTH - 1 - network.length)}@${network}`;
}

/**
 * The planning id of a video's linked copy on another network.
 * Keeps `${entryId}@${network}` when it fits within 64 characters, and appends
 * a deterministic hash of the full `(entryId, network)` pair when truncation
 * would otherwise collide across long parent ids.
 */
function videoCopyId(entryId: string, network: string): string {
  const direct = `${entryId}@${network}`;
  if (direct.length <= MAX_CALENDAR_ENTRY_ID_LENGTH) {
    return direct;
  }
  const hash = createHash("sha256")
    .update(`${entryId}\0${network}`)
    .digest("hex")
    .slice(0, 8);
  const suffix = `-${hash}@${network}`;
  return `${sliceSafeUtf16(entryId, MAX_CALENDAR_ENTRY_ID_LENGTH - suffix.length)}${suffix}`;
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

const PLAN_POST_SELECT = {
  id: true,
  marketingStrategyId: true,
  status: true,
  provider: true,
  text: true,
  revision: true,
  updatedAt: true,
  socialConnectionId: true,
  socialConnection: { select: { subscriptionType: true } },
  planning: true,
  media: true,
} as const;

const MAX_PLAN_POST_UPDATE_RETRIES = 3;

function buildPlannedPostPlanning(
  entry: CmoCalendarEntry,
  provider: string,
  stored: SocialPostPlanning | null,
  isDerivedCopy: boolean,
): SocialPostPlanning {
  // A video's other shape stands only on the post Core made for it, found
  // by its post id or plan id; anywhere else it is held to the plan's
  // formats, as a plan save is.
  const sentFormat =
    isDerivedCopy || (stored?.videoOf && stored.format === entry.format)
      ? entry.format
      : planEntryFormat({ ...entry, channel: provider });
  const parsed = socialPostPlanningSchema.parse({
    ...entry,
    format: sentFormat,
  });
  const mergedFormat =
    stored?.videoOf && !isDerivedCopy ? stored.format : parsed.format;
  const replacesFeedImage =
    parsed.imageTreatment !== undefined &&
    (parsed.imageTreatment !== stored?.imageTreatment ||
      parsed.visual !== undefined);
  const merged = {
    ...withoutUndefined({
      ...stored,
      ...withoutUndefined(parsed),
      // A new image can have no usable lettering after the caption check.
      ...(replacesFeedImage ? { feedCopy: parsed.feedCopy } : {}),
      // What a copy speaks is its entry's: a save of the copy changes its
      // own caption and plan only.
      ...(stored?.videoOf && !isDerivedCopy
        ? {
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
    id: stored?.id ?? entry.id,
    title: parsed.title,
    format: mergedFormat,
  };
  const planning = cleanCmoFormatChange(stored, merged, provider);
  const problem = cmoSlideLimitProblem({ ...planning, channel: provider });
  if (problem) throw unprocessableEntity(problem);
  return planning;
}

function mergeDerivedAndExplicitCopy(
  derivedCopy: CmoCalendarEntry,
  explicit: CmoCalendarEntry,
): CmoCalendarEntry {
  return {
    ...derivedCopy,
    ...withoutUndefined(explicit),
    // Parent owns the copy's channel, shape, and shared video production plan;
    // the explicit copy entry owns its caption (draft) and copy-level copy fields.
    id: derivedCopy.id,
    channel: derivedCopy.channel,
    format: derivedCopy.format,
    visual: derivedCopy.visual,
    visualFileIds: derivedCopy.visualFileIds,
    script: derivedCopy.script,
    presenter: derivedCopy.presenter,
    voice: derivedCopy.voice,
    shortFormat: derivedCopy.shortFormat,
    hookLine: derivedCopy.hookLine,
    languageCode: derivedCopy.languageCode,
    alsoOn: undefined,
    videoOf: derivedCopy.videoOf,
    videoOfTalking: derivedCopy.videoOfTalking,
  };
}

export interface PublishedPostRef {
  id: string;
  provider: string;
  scheduledAt: Date | null;
  planning: unknown;
}

function isAlreadyPublishedDraft(
  draftPlanning: SocialPostPlanning,
  provider: string,
  entryDate: string,
  timeZone: string,
  alreadyPublished: readonly PublishedPostRef[],
): boolean {
  for (const post of alreadyPublished) {
    if (post.provider !== provider) continue;
    const postPlanning = parseSocialPostPlanning(post.planning);
    if (!postPlanning) continue;
    const sameSlot =
      postPlanning.id === draftPlanning.id ||
      (Boolean(draftPlanning.videoOf) &&
        postPlanning.videoOf === draftPlanning.videoOf &&
        postPlanning.format === draftPlanning.format);
    if (!sameSlot) continue;
    if (
      sameTitle(postPlanning.title, draftPlanning.title) ||
      (post.scheduledAt !== null &&
        toLocalDateKey(post.scheduledAt, timeZone) === entryDate)
    ) {
      return true;
    }
  }
  return false;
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
    version: Pick<MarketingStrategy, "id" | "projectId">;
    workspaceId: string;
    entries: CmoCalendarEntry[];
    creator: { sokoBotId: string } | { userId: string };
    /**
     * Posts already PUBLISHED or PUBLISHING on this project across prior
     * strategy versions, so approving a revised plan skips re-drafting them
     * per post without dropping still-scheduled sibling video copies.
     */
    alreadyPublished?: readonly PublishedPostRef[];
    /**
     * Expected post revisions captured when production read the approved month
     * (keyed by post id or calendar entry id). Checked atomically before and
     * inside every Social write so late production saves never overwrite
     * intervening edits or moves.
     */
    expectedPostRevisions?: Readonly<Record<string, number>>;
    /**
     * When true (full start-of-turn production snapshot), any existing post
     * absent from `expectedPostRevisions` was created/changed after the snapshot
     * without being observed by this turn and must conflict.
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
  async function currentApprovedStrategyId(
    client: Prisma.TransactionClient,
  ): Promise<string | null | undefined> {
    const findFirst = (
      client as Partial<Pick<Prisma.TransactionClient, "marketingStrategy">>
    ).marketingStrategy?.findFirst;
    if (typeof findFirst !== "function") return undefined;
    const row = await findFirst({
      where: {
        projectId: version.projectId,
        approvedAt: { not: null },
      },
      select: { id: true },
    });
    return row?.id ?? null;
  }
  const initialApprovedId = await currentApprovedStrategyId(db);
  if (initialApprovedId && initialApprovedId !== version.id) {
    return;
  }
  const posts = await db.socialPost.findMany({
    where: { marketingStrategyId: version.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: PLAN_POST_SELECT,
  });
  type PlannedPostRow = (typeof posts)[number];
  const connections = await planConnections(db, version.projectId);
  const connectionById = new Map(connections.map((item) => [item.id, item]));
  const timeZone = await planTimeZone(version.projectId, db);
  // Index stored posts by exact SocialPost UUID, by primary (non-copy) planning
  // id, and group stored linked copies by full parent planning id so truncated
  // legacy copy ids never hijack another video's canonical id.
  const byPostId = new Map<string, PlannedPostRow>();
  const byPrimaryPlanningId = new Map<string, PlannedPostRow>();
  const existingCopiesByParent = new Map<string, PlannedPostRow[]>();
  for (const post of posts) {
    byPostId.set(post.id, post);
    const postPlanning = parseSocialPostPlanning(post.planning);
    if (postPlanning?.videoOf) {
      const siblings = existingCopiesByParent.get(postPlanning.videoOf) ?? [];
      siblings.push(post);
      existingCopiesByParent.set(postPlanning.videoOf, siblings);
    } else if (postPlanning?.id) {
      byPrimaryPlanningId.set(postPlanning.id, post);
    }
  }
  const now = new Date();
  const drafts: Prisma.SocialPostCreateManyInput[] = [];
  const tagDraft = await draftLinkTagger(db, version.projectId, input.entries);
  function trackedDraft(
    id: string,
    text: string,
    provider: string,
    entry: CmoCalendarEntry,
    subscription?: string | null,
  ) {
    const tagged = tagDraft(
      text,
      id,
      provider,
      plannedAt(entry, timeZone) ?? now,
    );
    const clipped = clipText(tagged, provider, subscription);
    if (tagged !== text && clipped !== tagged)
      throw unprocessableEntity("Shorten the post to fit its tracked link.");
    return clipped;
  }
  const unpublished = (status: SocialPostStatus) =>
    (UNPUBLISHED_POST_STATUSES as readonly SocialPostStatus[]).includes(status);

  // Resolve and deduplicate every target post across stored rows, explicit
  // entries, and parent-derived video copies before binding captions or writing.
  interface PlannedWrite {
    post: PlannedPostRow | undefined;
    explicit?: CmoCalendarEntry;
    derivedCopy?: CmoCalendarEntry;
    provider: string;
  }
  const plannedByKey = new Map<string, PlannedWrite>();
  const canceledCopies = new Map<string, PlannedPostRow>();
  // Read once, on the first video with alsoOn.
  let shapes: boolean | undefined;

  function mergeExplicitEntry(
    existing: CmoCalendarEntry | undefined,
    incoming: CmoCalendarEntry,
  ): CmoCalendarEntry {
    if (!existing) return incoming;
    return {
      ...existing,
      ...withoutUndefined(incoming),
      ...(existing.draft?.trim() && !incoming.draft?.trim()
        ? { draft: existing.draft }
        : {}),
    };
  }

  function stageExplicit(
    key: string,
    post: PlannedPostRow | undefined,
    entry: CmoCalendarEntry,
    provider: string,
  ): void {
    const existingPlanned = plannedByKey.get(key);
    if (existingPlanned) {
      existingPlanned.explicit = mergeExplicitEntry(
        existingPlanned.explicit,
        entry,
      );
    } else {
      plannedByKey.set(key, { post, explicit: entry, provider });
    }
  }

  function storedCopyNetworkName(
    copy: PlannedPostRow,
    copyPlanning: SocialPostPlanning,
  ): string {
    const id = copyPlanning.id;
    const atIndex = id.lastIndexOf("@");
    return atIndex > 0 && atIndex < id.length - 1
      ? id.slice(atIndex + 1)
      : copy.provider;
  }

  function findExistingCopy(
    parentCopies: readonly PlannedPostRow[],
    claimedCopyPostIds: ReadonlySet<string>,
    desiredId: string,
    legacyId: string,
    target: VideoCopy,
  ): PlannedPostRow | undefined {
    // Walk newest-first, preferring active (non-CANCELED) rows over historical
    // canceled rows so a restored copy always wins over an earlier canceled one.
    for (const activeOnly of [true, false]) {
      const eligible = (
        candidate: PlannedPostRow | undefined,
      ): candidate is PlannedPostRow =>
        Boolean(
          candidate &&
            !claimedCopyPostIds.has(candidate.id) &&
            (activeOnly
              ? candidate.status !== "CANCELED"
              : candidate.status === "CANCELED"),
        );
      for (let index = parentCopies.length - 1; index >= 0; index -= 1) {
        const candidate = parentCopies[index];
        if (!eligible(candidate)) continue;
        const candidatePlanning = parseSocialPostPlanning(candidate.planning);
        if (candidatePlanning?.id === desiredId) return candidate;
      }
      for (let index = parentCopies.length - 1; index >= 0; index -= 1) {
        const candidate = parentCopies[index];
        if (!eligible(candidate)) continue;
        const candidatePlanning = parseSocialPostPlanning(candidate.planning);
        if (
          candidatePlanning?.id === legacyId &&
          candidate.provider === target.channel &&
          candidatePlanning.format === target.format
        ) {
          return candidate;
        }
      }
      for (let index = parentCopies.length - 1; index >= 0; index -= 1) {
        const candidate = parentCopies[index];
        if (!eligible(candidate)) continue;
        const candidatePlanning = parseSocialPostPlanning(candidate.planning);
        if (
          candidate.provider === target.channel &&
          candidatePlanning?.format === target.format
        ) {
          return candidate;
        }
      }
    }
    return undefined;
  }

  // Pass 1: bind entries with exact SocialPost UUIDs or stored primary planning
  // IDs immediately; hold remaining entries until all stored and batch-derived
  // copy slots are known so canonical IDs always beat legacy aliases across both.
  interface UnresolvedEntry {
    entry: CmoCalendarEntry;
    provider: SocialPostProvider;
  }
  const unresolvedEntries: UnresolvedEntry[] = [];
  for (const entry of input.entries) {
    const provider = socialPostProvider(entry.channel);
    if (!provider) continue;
    const byId = byPostId.get(entry.id);
    if (byId) {
      const byIdPlanning = parseSocialPostPlanning(byId.planning);
      // Never stage a new draft for a retired CANCELED linked-copy UUID: only
      // an explicit parent restore recreates a removed copy destination.
      if (byId.status === "CANCELED" && byIdPlanning?.videoOf) {
        continue;
      }
      stageExplicit(`post:${byId.id}`, byId, entry, provider);
      continue;
    }
    if (!entry.videoOf) {
      const primaryPost = byPrimaryPlanningId.get(entry.id);
      if (primaryPost) {
        stageExplicit(`post:${primaryPost.id}`, primaryPost, entry, provider);
        continue;
      }
    }
    unresolvedEntries.push({ entry, provider });
  }

  // Promote brand-new parent entries (non-copy entries that request alsoOn or
  // own stored copies) into plannedByKey before building copy slots.
  const remainingUnresolved: UnresolvedEntry[] = [];
  for (const item of unresolvedEntries) {
    if (
      !item.entry.videoOf &&
      (Boolean(item.entry.alsoOn?.length) ||
        existingCopiesByParent.has(item.entry.id))
    ) {
      stageExplicit(
        `new:${item.entry.id}`,
        undefined,
        item.entry,
        item.provider,
      );
    } else {
      remainingUnresolved.push(item);
    }
  }

  // Pass 2: build the unified table of copy slots across BOTH batch-derived
  // parent copies AND stored DB copies, indexing each (parent, destination)
  // once (active over canceled, newest wins) and reserving every canonical
  // copy ID before considering legacy truncated aliases.
  interface CopySlot {
    slotKey: string;
    parentId: string;
    channel: string;
    canonicalId: string;
    legacyId: string;
    storedId?: string;
    copyPost: PlannedPostRow | undefined;
    derivedCopy?: CmoCalendarEntry;
    dropped?: boolean;
  }
  const copySlots: CopySlot[] = [];
  const handledCopyPostIds = new Set<string>();
  const suppressedPostKeys = new Set<string>();
  const coveredDestKeys = new Set<string>();
  const coveredParentCanonicalKeys = new Set<string>();
  const copyDestKey = (
    parentId: string,
    channel: string,
    format: string | undefined,
  ) => `${parentId}\0${channel}\0${format ?? ""}`;
  const pickPreferredStoredCopy = (
    winners: Map<string, PlannedPostRow>,
    key: string,
    copy: PlannedPostRow,
  ) => {
    const prev = winners.get(key);
    if (!prev || copy.status !== "CANCELED" || prev.status === "CANCELED") {
      winners.set(key, copy);
    }
  };
  const explicitItems = [...plannedByKey.values()];
  for (const item of explicitItems) {
    const entry = item.explicit;
    if (!entry) continue;
    const stored = parseSocialPostPlanning(item.post?.planning);
    if (stored?.videoOf || entry.videoOf) continue;
    const parentId = stored?.id ?? entry.id;
    const hasAlsoOn =
      Boolean(entry.alsoOn?.length) ||
      Boolean(stored?.alsoOn?.length) ||
      existingCopiesByParent.has(parentId);
    if (!hasAlsoOn) continue;
    const planning = buildPlannedPostPlanning(
      entry,
      item.provider,
      stored,
      false,
    );
    if (planning.videoOf) continue;
    const wanted = cmoVideoCopies(
      {
        channel: item.provider,
        format: planning.format ?? entry.format,
        alsoOn: planning.alsoOn,
      },
      planning.alsoOn?.length
        ? (shapes ??= await cusoPostsVideoShapes(version.projectId, db))
        : false,
    );
    const parentCopies = existingCopiesByParent.get(planning.id) ?? [];
    const matchedCopyPostIds = new Set<string>();
    const {
      applyOpId: _applyOpId,
      applyCreateOpId: _applyCreateOpId,
      textAuthored: _textAuthored,
      ...copyPlanning
    } = planning;
    for (const target of wanted) {
      const desiredId = videoCopyId(planning.id, target.name);
      const legacyId = legacyVideoCopyId(planning.id, target.name);
      const copyPost = findExistingCopy(
        parentCopies,
        matchedCopyPostIds,
        desiredId,
        legacyId,
        target,
      );
      if (copyPost) {
        matchedCopyPostIds.add(copyPost.id);
      }
      coveredDestKeys.add(
        copyDestKey(planning.id, target.channel, target.format),
      );
      coveredParentCanonicalKeys.add(
        `${planning.id}\0${target.channel}\0${desiredId}`,
      );
      const copyPostStored = parseSocialPostPlanning(copyPost?.planning);
      const copy: CmoCalendarEntry = {
        ...entry,
        ...copyPlanning,
        id:
          copyPost && copyPost.status !== "CANCELED" && copyPostStored?.id
            ? copyPostStored.id
            : desiredId,
        channel: target.channel,
        format: target.format,
        alsoOn: undefined,
        videoOf: planning.id,
        videoOfTalking: isCmoShapedVideoFormat(target.channel, target.format)
          ? isCmoTalkingFormat(item.provider, planning.format ?? entry.format)
          : undefined,
        draft: undefined,
        socialPostId: undefined,
      };
      copySlots.push({
        slotKey: copyPost
          ? `post:${copyPost.id}`
          : `new-copy:${planning.id}\0${target.name}`,
        parentId: planning.id,
        channel: target.channel,
        canonicalId: desiredId,
        legacyId,
        storedId: copyPostStored?.id,
        copyPost,
        derivedCopy: copy,
      });
    }
    // Cancel any unpublished copy of this parent that no wanted destination
    // matched: a network can carry two (a Reel and a feed video), and taking
    // one off the list cancels only that one. Mark all copies of this parent
    // handled so historical canceled siblings never compete with active copies,
    // and register removed/unmatched destinations once so explicit planning-ID
    // entries targeting a canceled copy are dropped instead of creating
    // unlinked drafts.
    const unmatchedByKey = new Map<string, PlannedPostRow>();
    for (const copy of parentCopies) {
      handledCopyPostIds.add(copy.id);
      if (matchedCopyPostIds.has(copy.id)) continue;
      if (unpublished(copy.status)) {
        canceledCopies.set(copy.id, copy);
      }
      if (canceledCopies.has(copy.id) || copy.status === "CANCELED") {
        suppressedPostKeys.add(`post:${copy.id}`);
      }
      const copyPlanning = parseSocialPostPlanning(copy.planning);
      if (!copyPlanning) continue;
      const networkName = storedCopyNetworkName(copy, copyPlanning);
      const canonicalId = videoCopyId(planning.id, networkName);
      const destKey = copyDestKey(
        planning.id,
        copy.provider,
        copyPlanning.format,
      );
      const parentCanonicalKey = `${planning.id}\0${copy.provider}\0${canonicalId}`;
      if (
        coveredDestKeys.has(destKey) ||
        coveredParentCanonicalKeys.has(parentCanonicalKey)
      ) {
        continue;
      }
      pickPreferredStoredCopy(unmatchedByKey, parentCanonicalKey, copy);
    }
    for (const copy of unmatchedByKey.values()) {
      const copyPlanning = parseSocialPostPlanning(copy.planning);
      if (!copyPlanning) continue;
      const networkName = storedCopyNetworkName(copy, copyPlanning);
      const canonicalId = videoCopyId(planning.id, networkName);
      const destKey = copyDestKey(
        planning.id,
        copy.provider,
        copyPlanning.format,
      );
      const parentCanonicalKey = `${planning.id}\0${copy.provider}\0${canonicalId}`;
      coveredDestKeys.add(destKey);
      coveredParentCanonicalKeys.add(parentCanonicalKey);
      copySlots.push({
        slotKey: `post:${copy.id}`,
        parentId: planning.id,
        channel: copy.provider,
        canonicalId,
        legacyId: legacyVideoCopyId(planning.id, networkName),
        storedId: copyPlanning.id,
        copyPost: copy,
        dropped: canceledCopies.has(copy.id) || copy.status === "CANCELED",
      });
    }
  }

  // Include remaining stored copies whose parent was not part of this batch
  // (newest active row per parent + canonical destination wins, falling back
  // to newest canceled row only when no active row exists).
  const storedCopyByDest = new Map<string, PlannedPostRow>();
  for (const [parentId, siblings] of existingCopiesByParent.entries()) {
    for (const copy of siblings) {
      if (handledCopyPostIds.has(copy.id)) continue;
      const copyPlanning = parseSocialPostPlanning(copy.planning);
      if (!copyPlanning) continue;
      const networkName = storedCopyNetworkName(copy, copyPlanning);
      const canonicalId = videoCopyId(parentId, networkName);
      const destKey = copyDestKey(parentId, copy.provider, copyPlanning.format);
      const parentCanonicalKey = `${parentId}\0${copy.provider}\0${canonicalId}`;
      if (
        coveredDestKeys.has(destKey) ||
        coveredParentCanonicalKeys.has(parentCanonicalKey)
      ) {
        continue;
      }
      pickPreferredStoredCopy(storedCopyByDest, parentCanonicalKey, copy);
    }
  }
  for (const copy of storedCopyByDest.values()) {
    const copyPlanning = parseSocialPostPlanning(copy.planning);
    if (!copyPlanning?.videoOf) continue;
    const networkName = storedCopyNetworkName(copy, copyPlanning);
    copySlots.push({
      slotKey: `post:${copy.id}`,
      parentId: copyPlanning.videoOf,
      channel: copy.provider,
      canonicalId: videoCopyId(copyPlanning.videoOf, networkName),
      legacyId: legacyVideoCopyId(copyPlanning.videoOf, networkName),
      storedId: copyPlanning.id,
      copyPost: copy,
      dropped: copy.status === "CANCELED",
    });
  }

  // Build global canonical and legacy-alias lookup tables across ALL copy slots.
  const canonicalSlotsByKey = new Map<string, CopySlot[]>();
  const legacySlotsByKey = new Map<string, CopySlot[]>();
  const reservedCanonicalKeys = new Set<string>();
  for (const slot of copySlots) {
    const canonicalKey = `${slot.channel}\0${slot.canonicalId}`;
    reservedCanonicalKeys.add(canonicalKey);
    const canonicalList = canonicalSlotsByKey.get(canonicalKey) ?? [];
    canonicalList.push(slot);
    canonicalSlotsByKey.set(canonicalKey, canonicalList);

    const legacyAliases = new Set<string>();
    if (slot.legacyId !== slot.canonicalId) legacyAliases.add(slot.legacyId);
    if (slot.storedId && slot.storedId !== slot.canonicalId) {
      legacyAliases.add(slot.storedId);
    }
    for (const alias of legacyAliases) {
      const aliasKey = `${slot.channel}\0${alias}`;
      const aliasList = legacySlotsByKey.get(aliasKey) ?? [];
      aliasList.push(slot);
      legacySlotsByKey.set(aliasKey, aliasList);
    }
  }

  // Pass 3: bind unresolved incoming entries against copy slots:
  // 1) canonical copy ID match across all stored + derived copies,
  // 2) unique legacy alias match (unreserved as a canonical ID, or explicit videoOf),
  // 3) otherwise stage as a new standalone entry.
  for (const { entry, provider } of remainingUnresolved) {
    const lookupKey = `${provider}\0${entry.id}`;
    const canonicalMatches = (canonicalSlotsByKey.get(lookupKey) ?? []).filter(
      (slot) => !entry.videoOf || slot.parentId === entry.videoOf,
    );
    if (canonicalMatches.length === 1) {
      const targetSlot = canonicalMatches[0]!;
      if (!targetSlot.dropped) {
        stageExplicit(targetSlot.slotKey, targetSlot.copyPost, entry, provider);
      }
      continue;
    }
    const legacyMatches = (legacySlotsByKey.get(lookupKey) ?? []).filter(
      (slot) => !entry.videoOf || slot.parentId === entry.videoOf,
    );
    if (
      legacyMatches.length === 1 &&
      (Boolean(entry.videoOf) || !reservedCanonicalKeys.has(lookupKey))
    ) {
      const targetSlot = legacyMatches[0]!;
      if (!targetSlot.dropped) {
        stageExplicit(targetSlot.slotKey, targetSlot.copyPost, entry, provider);
      }
      continue;
    }
    stageExplicit(`new:${entry.id}`, undefined, entry, provider);
  }

  // Pass 4: attach all batch-derived copies onto their resolved slots and drop
  // any explicit entry bound to a removed or canceled destination row.
  for (const postKey of suppressedPostKeys) {
    plannedByKey.delete(postKey);
  }
  for (const slot of copySlots) {
    if (slot.dropped) {
      plannedByKey.delete(slot.slotKey);
      continue;
    }
    if (!slot.derivedCopy) continue;
    const existingCopy = plannedByKey.get(slot.slotKey);
    if (existingCopy) {
      existingCopy.derivedCopy = slot.derivedCopy;
      existingCopy.provider = slot.channel;
    } else {
      plannedByKey.set(slot.slotKey, {
        post: slot.copyPost,
        derivedCopy: slot.derivedCopy,
        provider: slot.channel,
      });
    }
  }

  async function strategyStillCurrent(
    client: Prisma.TransactionClient,
  ): Promise<boolean> {
    const currentApprovedId = await currentApprovedStrategyId(client);
    if (currentApprovedId === undefined) return true;
    if (currentApprovedId && currentApprovedId !== version.id) return false;
    if (initialApprovedId === version.id && currentApprovedId !== version.id) {
      return false;
    }
    return true;
  }

  if (!(await strategyStillCurrent(db))) {
    return;
  }

  const hasRevisionGuards = Boolean(
    input.expectedPostRevisions ||
      input.expectedPostUnchangedSince ||
      input.forbidUnexpectedExistingPosts,
  );
  const expectedRevisionFor = (
    entryId: string,
    post: PlannedPostRow | undefined,
    stored: SocialPostPlanning | null,
  ): number | undefined => {
    if (!input.expectedPostRevisions) return undefined;
    if (stored?.videoOf) {
      return post ? input.expectedPostRevisions[post.id] : undefined;
    }
    return (
      (post ? input.expectedPostRevisions[post.id] : undefined) ??
      input.expectedPostRevisions[entryId] ??
      (stored?.id ? input.expectedPostRevisions[stored.id] : undefined)
    );
  };
  const unchangedSinceFor = (
    entryId: string,
    post: PlannedPostRow | undefined,
    stored: SocialPostPlanning | null,
  ): Date | undefined => {
    if (!input.expectedPostUnchangedSince) return undefined;
    const byPost = input.expectedPostUnchangedSince.byPostId;
    if (stored?.videoOf) {
      return (
        (post ? byPost?.get(post.id) : undefined) ??
        input.expectedPostUnchangedSince.defaultAt
      );
    }
    return (
      (post ? byPost?.get(post.id) : undefined) ??
      byPost?.get(entryId) ??
      (stored?.id ? byPost?.get(stored.id) : undefined) ??
      input.expectedPostUnchangedSince.defaultAt
    );
  };
  const assertPostObserved = (
    entryId: string,
    post: PlannedPostRow | undefined,
    stored: SocialPostPlanning | null,
  ): { expectedRev?: number; unchangedSince?: Date } => {
    const expectedRev = expectedRevisionFor(entryId, post, stored);
    if (expectedRev !== undefined) {
      if (!post || post.revision !== expectedRev) {
        throw new CmoConflictError(
          `Post ${entryId} changed while pieces were being written; reread the latest month before saving pieces`,
        );
      }
      return { expectedRev };
    }
    if (
      input.forbidUnexpectedExistingPosts &&
      post &&
      input.expectedPostRevisions?.[post.id] === undefined
    ) {
      throw new CmoConflictError(
        `Post ${entryId} changed while pieces were being written; reread the latest month before saving pieces`,
      );
    }
    const unchangedSince = unchangedSinceFor(entryId, post, stored);
    if (
      unchangedSince &&
      post?.updatedAt &&
      post.updatedAt.getTime() > unchangedSince.getTime()
    ) {
      throw new CmoConflictError(
        `Post ${entryId} changed while pieces were being written; reread the latest month before saving pieces`,
      );
    }
    return { unchangedSince };
  };
  const writtenRevisions: Record<string, number> = {};
  const recordWritten = (
    postId: string,
    revision: number,
    isCopy: boolean,
    ...entryIds: Array<string | undefined>
  ) => {
    if (!input.onWrittenPostRevisions) return;
    writtenRevisions[postId] = revision;
    if (isCopy) return;
    for (const id of entryIds) {
      if (!id) continue;
      writtenRevisions[id] = revision;
    }
  };

  if (hasRevisionGuards) {
    const touchedParentIds = new Set<string>();
    for (const copy of canceledCopies.values()) {
      if (!unpublished(copy.status)) continue;
      const stored = parseSocialPostPlanning(copy.planning);
      assertPostObserved(copy.id, copy, stored);
    }
    for (const item of plannedByKey.values()) {
      if (item.post && canceledCopies.has(item.post.id)) continue;
      const entry = item.explicit ?? item.derivedCopy;
      const stored = parseSocialPostPlanning(item.post?.planning);
      assertPostObserved(
        entry?.id ?? stored?.id ?? item.post?.id ?? "",
        item.post,
        stored,
      );
      if (!stored?.videoOf && !entry?.videoOf) {
        const parentId = stored?.id ?? entry?.id;
        if (parentId) touchedParentIds.add(parentId);
      }
    }
    for (const post of posts) {
      if (!unpublished(post.status)) continue;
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

  let strategyReplaced = false;

  for (const copy of canceledCopies.values()) {
    plannedByKey.delete(`post:${copy.id}`);
    if (strategyReplaced) break;
    const copyStored = parseSocialPostPlanning(copy.planning);
    const copyEntryId = copyStored?.id ?? copy.id;
    if (hasRevisionGuards) {
      if (!unpublished(copy.status)) continue;
      const { expectedRev, unchangedSince } = assertPostObserved(
        copyEntryId,
        copy,
        copyStored,
      );
      const targetRev = expectedRev ?? copy.revision;
      const written = await db.socialPost.updateMany({
        where: {
          id: copy.id,
          marketingStrategyId: version.id,
          revision: targetRev,
          status: { in: [...UNPUBLISHED_POST_STATUSES] },
          ...(unchangedSince ? { updatedAt: { lte: unchangedSince } } : {}),
        },
        data: canceledPost(now),
      });
      if (written.count !== 1) {
        throw new CmoConflictError(
          `Post ${copyEntryId} changed while pieces were being written; reread the latest month before saving pieces`,
        );
      }
      recordWritten(
        copy.id,
        targetRev + 1,
        Boolean(copyStored?.videoOf),
        copyStored?.id,
      );
      continue;
    }
    let current: PlannedPostRow = copy;
    let canceled = false;
    for (
      let attempt = 0;
      attempt < MAX_PLAN_POST_UPDATE_RETRIES;
      attempt += 1
    ) {
      if (!unpublished(current.status)) {
        canceled = true;
        break;
      }
      const written = await db.socialPost.updateMany({
        where: {
          id: current.id,
          marketingStrategyId: version.id,
          revision: current.revision,
          status: { in: [...UNPUBLISHED_POST_STATUSES] },
        },
        data: canceledPost(now),
      });
      if (written.count === 1) {
        recordWritten(
          current.id,
          current.revision + 1,
          Boolean(copyStored?.videoOf),
          copyStored?.id,
        );
        canceled = true;
        break;
      }
      const fresh = await db.socialPost.findUnique({
        where: { id: current.id },
        select: PLAN_POST_SELECT,
      });
      if (!fresh) {
        canceled = true;
        break;
      }
      if (fresh.marketingStrategyId !== version.id) {
        strategyReplaced = true;
        canceled = true;
        break;
      }
      if (!unpublished(fresh.status)) {
        canceled = true;
        break;
      }
      current = fresh;
    }
    if (!canceled) {
      throw conflict(
        "A linked video copy changed concurrently while updating the strategy; please retry",
      );
    }
  }

  for (const item of plannedByKey.values()) {
    if (strategyReplaced) break;
    const isDerivedCopy = item.derivedCopy !== undefined;
    const entry =
      item.derivedCopy && item.explicit
        ? mergeDerivedAndExplicitCopy(item.derivedCopy, item.explicit)
        : (item.explicit ?? item.derivedCopy!);
    const provider = item.provider;
    const post = item.post;
    const connection = connections.find(
      (itemConn) => itemConn.provider === provider,
    );
    const entryDraft = entry.draft?.trim();
    if (!post || post.status === "CANCELED") {
      if (entry.status === "skipped" || entry.status === "published") continue;
      const stored = parseSocialPostPlanning(post?.planning);
      const planning = buildPlannedPostPlanning(
        entry,
        provider,
        stored,
        isDerivedCopy,
      );
      const { textAuthored: _ignored, ...draftPlanningBase } = planning;
      const draftPlanning =
        isDerivedCopy && post?.status === "CANCELED"
          ? { ...draftPlanningBase, id: entry.id }
          : draftPlanningBase;
      if (
        input.alreadyPublished?.length &&
        isAlreadyPublishedDraft(
          draftPlanning,
          provider,
          entry.date,
          timeZone,
          input.alreadyPublished,
        )
      ) {
        continue;
      }
      const id = entryDraft ? randomUUID() : undefined;
      drafts.push({
        ...(id ? { id } : {}),
        projectId: version.projectId,
        workspaceId: input.workspaceId,
        marketingStrategyId: version.id,
        provider,
        socialConnectionId: connection?.id ?? null,
        text:
          entryDraft && id
            ? trackedDraft(
                id,
                entryDraft,
                provider,
                entry,
                connection?.subscriptionType,
              )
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
    const initialText = post.text;
    const initialStored = parseSocialPostPlanning(post.planning);
    const initialWritten = postWritten(
      { text: post.text, provider: post.provider },
      initialStored,
    );
    const initialTextAuthored = initialStored?.textAuthored;
    const guarded = hasRevisionGuards
      ? assertPostObserved(entry.id, post, initialStored)
      : undefined;
    let current: PlannedPostRow = post;
    let updated = false;
    const maxAttempts = hasRevisionGuards ? 1 : MAX_PLAN_POST_UPDATE_RETRIES;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (!unpublished(current.status)) {
        updated = true;
        break;
      }
      const currentStored = parseSocialPostPlanning(current.planning);
      const planning = buildPlannedPostPlanning(
        entry,
        provider,
        currentStored,
        isDerivedCopy,
      );
      // A talking video made for other words is taken off, so Core makes the
      // new one: a carried-over post kept a video of an older script.
      const media = parseSocialPostMedia(current.media, current.id);
      const incomplete = cmoPostMediaProblem(
        {
          provider: current.provider,
          marketingStrategyId: version.id,
          planning,
        },
        media,
      );
      const remake =
        (spokenChanged(currentStored, planning) && media.length > 0) ||
        cmoFormatInvalidatesMedia(
          currentStored,
          planning,
          current.provider,
          media,
        );
      const hold =
        remake || (Boolean(incomplete) && current.status === "SCHEDULED");
      // A scheduled post's words and time change through Social, which checks them.
      const draft = current.status !== "SCHEDULED" || hold;
      const existingWritten = postWritten(
        { text: current.text, provider: current.provider },
        currentStored,
      );
      // If a concurrent edit changed the caption or authorship after our initial
      // read, keep the live caption and authorship instead of overwriting with
      // either a refreshed brief or a stale piece draft.
      const concurrentCaptionChanged =
        attempt > 0 &&
        (current.text !== initialText ||
          existingWritten !== initialWritten ||
          currentStored?.textAuthored !== initialTextAuthored);
      const applyEntryDraft = Boolean(
        draft && entryDraft && !concurrentCaptionChanged,
      );
      const refreshPlaceholder = Boolean(
        draft &&
          !applyEntryDraft &&
          !concurrentCaptionChanged &&
          !existingWritten,
      );
      const { textAuthored: _ignoredAuthored, ...cleanPlanning } = planning;
      if (
        (remake || incomplete) &&
        cleanPlanning.humanReview?.status === "approved"
      )
        delete cleanPlanning.humanReview;
      const updatedPlanning =
        applyEntryDraft || existingWritten
          ? { ...cleanPlanning, textAuthored: true }
          : !refreshPlaceholder && current.text.trim() !== ""
            ? { ...cleanPlanning, textAuthored: false }
            : cleanPlanning;
      const postSubscriptionType = current.socialConnectionId
        ? (connectionById.get(current.socialConnectionId)?.subscriptionType ??
          current.socialConnection?.subscriptionType ??
          null)
        : null;
      const targetRevision = guarded?.expectedRev ?? current.revision;
      const written = await db.socialPost.updateMany({
        where: {
          id: current.id,
          marketingStrategyId: version.id,
          revision: targetRevision,
          ...(guarded?.unchangedSince
            ? { updatedAt: { lte: guarded.unchangedSince } }
            : {}),
        },
        data:
          entry.status === "skipped"
            ? canceledPost(now)
            : {
                planning: updatedPlanning,
                ...(hold
                  ? {
                      ...(remake ? { media: [] } : {}),
                      nextAttemptAt: null,
                      status:
                        current.status === "NEEDS_APPROVAL"
                          ? ("NEEDS_APPROVAL" as const)
                          : ("DRAFT" as const),
                      scheduledByUserId: null,
                      scheduledByCoworkerId: null,
                    }
                  : {}),
                ...(draft
                  ? {
                      scheduledAt: plannedAt(entry, timeZone),
                      ...(applyEntryDraft
                        ? {
                            text: trackedDraft(
                              current.id,
                              entryDraft!,
                              current.provider,
                              entry,
                              postSubscriptionType,
                            ),
                          }
                        : refreshPlaceholder
                          ? {
                              text: placeholderText(
                                {
                                  brief: cleanPlanning.brief,
                                  title: cleanPlanning.title ?? entry.title,
                                },
                                current.provider,
                              ),
                            }
                          : {}),
                    }
                  : {}),
                revision: { increment: 1 },
              },
      });
      if (written.count === 1) {
        recordWritten(
          current.id,
          targetRevision + 1,
          Boolean(isDerivedCopy || currentStored?.videoOf || planning.videoOf),
          currentStored?.id,
          planning.id,
        );
        updated = true;
        break;
      }
      if (hasRevisionGuards) {
        throw new CmoConflictError(
          `Post ${entry.id} changed while pieces were being written; reread the latest month before saving pieces`,
        );
      }
      const fresh = await db.socialPost.findUnique({
        where: { id: current.id },
        select: PLAN_POST_SELECT,
      });
      if (!fresh) {
        updated = true;
        break;
      }
      if (fresh.marketingStrategyId !== version.id) {
        strategyReplaced = true;
        updated = true;
        break;
      }
      if (fresh.status === "CANCELED" || !unpublished(fresh.status)) {
        updated = true;
        break;
      }
      current = fresh;
    }
    if (!updated) {
      throw conflict(
        "A planned Social post changed concurrently while updating the strategy; please retry",
      );
    }
  }
  if (!strategyReplaced && drafts.length > 0) {
    const existingIds = posts.map((post) => post.id);
    const insertDrafts = async (writeTx: Prisma.TransactionClient) => {
      if (
        typeof (
          writeTx as Partial<Pick<Prisma.TransactionClient, "$executeRaw">>
        ).$executeRaw === "function"
      ) {
        await writeTx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${version.projectId}::uuid FOR UPDATE`;
      }
      if (!(await strategyStillCurrent(writeTx))) {
        return;
      }
      await writeTx.socialPost.createMany({ data: drafts });
      if (input.onWrittenPostRevisions) {
        const createdRows = await writeTx.socialPost.findMany({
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
            Boolean(createdPlanning?.videoOf),
            createdPlanning?.id,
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
    };
    const runTransaction = (
      db as Partial<{
        $transaction: <T>(
          fn: (tx: Prisma.TransactionClient) => Promise<T>,
        ) => Promise<T>;
      }>
    ).$transaction;
    if (typeof runTransaction === "function") {
      await runTransaction.call(db, insertDrafts);
    } else {
      await insertDrafts(db);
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
  firstCommentStatus?: string;
  publishedUrl?: string;
  publishedAt?: Date | null;
  statistics?: unknown;
  media: SocialPostMediaRef[];
  /** An overdue draft held before any request to the network. */
  mediaHold?: boolean;
  /** The post's revision, which an edit of its words names. */
  revision: number;
  /** Raw SocialPost status from the same query that built `entry`. */
  status?: SocialPostStatus;
  /** Human quality approval from SocialPost.planning.humanReview when approved. */
  humanApproval?: {
    reviewerName: string;
    approvedAt: string;
    /** The reviewer changed the post's words before approving. */
    edited?: true;
  };
  /** The reviewer sent the post back to be made again, and what she asked for. */
  humanReviewRequest?: CmoHumanReviewRequest;
}

export interface CmoHumanReviewRequest {
  reviewerName: string;
  target: "copy" | "visual" | "both";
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
  // Held by the publisher while the account's sign-in is gone at the network.
  if (post.status === "SCHEDULED" && /needs reconnecting/i.test(error)) {
    return `${network} needs reconnecting in Channels. This post goes out after you reconnect.`;
  }
  // Held by the publisher until the CMO plan is paid, or YouTube's quota resets.
  if (
    post.status === "SCHEDULED" &&
    (error === CMO_PLAN_PAUSED_HOLD || error === YOUTUBE_DAILY_LIMIT_SUMMARY)
  ) {
    return error;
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
  calendarTimeZone?: Promise<string>,
): Promise<MarketingStrategyPost[]> {
  // Thread parts and the Project are read beside the posts, not as relations
  // of them: Prisma loads a relation in a second round trip after the posts
  // arrive, naming every post id (`docs/agents/read-performance.md`).
  const [rows, threadParts, project] = await Promise.all([
    db.socialPost.findMany({
      where: { marketingStrategyId: version.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        projectId: true,
        provider: true,
        text: true,
        firstComment: true,
        socialConnectionId: true,
        firstCommentStatus: true,
        publishedUrl: true,
        publishedAt: true,
        statistics: true,
        media: true,
        status: true,
        lastError: true,
        revision: true,
        scheduledAt: true,
        createdAt: true,
        planning: true,
      },
    }),
    db.socialPostThreadPart.findMany({
      where: { post: { marketingStrategyId: version.id } },
      orderBy: [{ postId: "asc" }, { position: "asc" }],
      select: { postId: true, text: true },
    }),
    db.project.findUnique({
      where: { id: version.projectId },
      select: { websiteUrl: true },
    }),
  ]);
  if (rows.length === 0) return [];
  const websites = new Map([[version.projectId, project?.websiteUrl ?? null]]);
  // A post is always in its version's Project; read any other one, to be exact.
  const otherProjectIds = [
    ...new Set(
      rows.map((row) => row.projectId).filter((id) => !websites.has(id)),
    ),
  ];
  if (otherProjectIds.length > 0) {
    for (const other of await db.project.findMany({
      where: { id: { in: otherProjectIds } },
      select: { id: true, websiteUrl: true },
    })) {
      websites.set(other.id, other.websiteUrl);
    }
  }
  const partsByPost = Map.groupBy(threadParts, (part) => part.postId);
  const posts = rows.map((row) => ({
    ...row,
    project: { websiteUrl: websites.get(row.projectId) ?? null },
    threadParts: partsByPost.get(row.id) ?? [],
  }));
  const timeZone = await (calendarTimeZone ??
    planTimeZone(version.projectId, db));
  // Entries read under their post's id, so a talking video's copies name
  // its post too: by its plan id they never found it and were never made.
  // Skip `videoOf` copies so a linked copy sharing a planning id never shadows
  // an independent standalone post, and prefer active rows over canceled ones.
  const parsedPlannings = posts.map((post) =>
    parseSocialPostPlanning(post.planning),
  );
  const postIds = new Map<string, string>();
  for (let i = 0; i < posts.length; i += 1) {
    const post = posts[i]!;
    const planning = parsedPlannings[i];
    if (!planning?.id || planning.videoOf) continue;
    if (!postIds.has(planning.id) || post.status !== "CANCELED") {
      postIds.set(planning.id, post.id);
    }
  }
  return posts.map((post, index) => {
    const planning = parsedPlannings[index];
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
    const trackedLinks = trackedPostLinks(post, post.project?.websiteUrl);
    const humanApproval =
      planning?.humanReview?.status === "approved"
        ? {
            reviewerName: planning.humanReview.reviewerName,
            approvedAt: planning.humanReview.reviewedAt,
            ...(planning.humanReview.edited ? { edited: true as const } : {}),
          }
        : undefined;
    const humanReviewRequest: CmoHumanReviewRequest | undefined =
      planning?.humanReview?.status === "regenerating"
        ? {
            reviewerName: planning.humanReview.reviewerName,
            target: planning.humanReview.requestedTarget ?? "both",
          }
        : undefined;
    return {
      entry: {
        ...planning,
        id: post.id,
        socialPostId: post.id,
        ...(trackedLinks.length ? { trackedLinks } : {}),
        ...(post.scheduledAt &&
        post.socialConnectionId &&
        (post.status === "NEEDS_APPROVAL" || post.status === "SCHEDULED")
          ? {
              delivery: {
                status: post.status,
                scheduledAt: post.scheduledAt.toISOString(),
                connectionId: post.socialConnectionId,
              },
            }
          : {}),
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
      ...(firstComment && post.status === "PUBLISHED" && post.firstCommentStatus
        ? {
            firstCommentStatus: post.firstCommentStatus,
          }
        : {}),
      ...(post.status === "PUBLISHED" && post.publishedUrl
        ? { publishedUrl: post.publishedUrl }
        : {}),
      ...(post.publishedAt !== undefined
        ? { publishedAt: post.publishedAt }
        : {}),
      ...(post.statistics !== undefined ? { statistics: post.statistics } : {}),
      media: parseSocialPostMedia(post.media, post.id),
      ...(post.status === "DRAFT" &&
      post.lastError?.startsWith(CMO_MEDIA_HOLD_PREFIX)
        ? { mediaHold: true }
        : {}),
      revision: post.revision,
      status: post.status,
      ...(humanApproval ? { humanApproval } : {}),
      ...(humanReviewRequest ? { humanReviewRequest } : {}),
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
  const put = (
    map: Map<string, CmoCalendarEntry>,
    key: string,
    entry: CmoCalendarEntry,
  ) => {
    const prev = map.get(key);
    if (!prev || prev.status === "skipped" || entry.status !== "skipped") {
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
    calendar: [...planned, ...standalone.values(), ...copies.values()].sort(
      (left, right) =>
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
    const note = input.note?.trim() || undefined;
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
