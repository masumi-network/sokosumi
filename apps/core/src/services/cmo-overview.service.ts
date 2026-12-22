import { Prisma } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import {
  type CmoVideoSettings,
  cmoManagesBrandPictures,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  parseCmoVideoSettings,
  SOKO_BOT_CMO_RHYTHMS,
  type StoredBrandBrainBody,
} from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";
import { getWebAppBaseUrl } from "@/config/env";
import { socialProviderWorkspace } from "@/config/social-providers";
import { cmoReportForOwner } from "@/helpers/cmo-report-card";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { channelReviews } from "@/lib/cmo-channel-reviews";
import { buildCreditsPayload } from "@/lib/credits/funding";
import {
  createNetworkScope,
  type NetworkDb,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isEvalCusoProject } from "@/lib/evals/eval-guard";
import {
  recordCoreWarning,
  runAsBackgroundWork,
  tryUseLiveLogger,
} from "@/lib/evlog";
import type { CmoBrandMedia, CmoPostMetrics } from "@/schemas/cmo.schema";
import { socialPostStatisticsSchema } from "@/schemas/social-post-statistics.schema";
import { parseBrandBrain } from "@/services/brand-brain.service";
import {
  type CmoBilling,
  isCmoFreeHiring,
  maySkipCmoSubscription,
  readCmoBillingAndPaid,
} from "@/services/cmo-billing.service";
import { cmoBrandMedia } from "@/services/cmo-brand-media.service";
import {
  type CmoBrandVisual,
  cmoBrandVisual,
} from "@/services/cmo-brand-visual.service";
import { CMO_COMMERCIAL_PREFIX } from "@/services/cmo-commercial";
import {
  type CmoCommercialItem,
  listCmoCommercials,
} from "@/services/cmo-commercials.service";
import {
  type CmoLearningState,
  type Cuso,
  type CusoTarget,
  findCusoOverviewForMember,
  lastCmoAdminRestartAt,
  listCmoChannels,
} from "@/services/cmo-cuso.service";
import {
  type CmoDraft,
  type CmoReportAttachments,
  cmoReportAttachments,
  listCmoDrafts,
} from "@/services/cmo-drafts.service";
import {
  type CmoActivity,
  type CmoWork,
  cmoActivity,
  cmoLearningState,
  cmoWork,
} from "@/services/cmo-hiring.service";
import {
  type CmoMeasurementStatus,
  learnCmoSitePlatform,
  listCmoMeasurement,
} from "@/services/cmo-measurement.service";
import {
  type CmoCalendarMedia,
  cmoCalendarMedia,
  cmoSocialPostMedia,
} from "@/services/cmo-media.service";
import { listCmoMediaJobs } from "@/services/cmo-media-maker.service";
import {
  cmoPostingMode,
  cmoPostsByHandPaused,
} from "@/services/cmo-posting-mode.service";
import type { CmoProductionCalendar } from "@/services/cmo-production.service";
import {
  type CmoUpdateRecord,
  listCmoReports,
  readCmoUpdatesRevision,
} from "@/services/cmo-reports.service";
import {
  type CmoCreditUsage,
  readCmoCreditUsage,
} from "@/services/cmo-spend.service";
import {
  cmoStrategyCalendarIncomplete,
  cmoStrategyShortfall,
} from "@/services/cmo-strategy.service";
import { type CmoUpgrade, cmoUpgradeFor } from "@/services/cmo-upgrade.service";
import { contactListNameKey } from "@/services/contact-lists.service";
import {
  type CusoEmailAsks,
  readCusoEmailAsks,
} from "@/services/cuso-email-asks.service";
import {
  type CmoHumanReviewRequest,
  listMarketingStrategyFiles,
  listMarketingStrategyPosts,
  MARKETING_STRATEGY_VERSION_SELECT,
  type MarketingStrategyFilePiece,
  type MarketingStrategyPost,
  type MarketingStrategyVersion,
  parseMarketingPlan,
  planTimeZones,
  readOverviewMarketingStrategies,
  withMarketingFiles,
  withSocialPostCalendar,
} from "@/services/marketing-strategy.service";
import { madeTestCopy } from "@/services/project-test-copy";
import { buildSocialCommentUrl } from "@/services/social-comments.service";
import { cmoAdProviders } from "./cmo-ad-budget.service";
import { cmoStrategyCadence } from "./cmo-editorial-context";
import { pendingSeoReview } from "./cmo-seo-seed";

/** Cuso's newest report cards the initial overview shows; older pages load via /updates. */
const CMO_REPORTS_SHOWN = 60;

function nonNegativeMetricInt(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value);
}

/** Extracts per-post performance metrics for PUBLISHED strategy posts, keyed by socialPostId. */
export function buildCmoPostMetrics(
  posts: ReadonlyArray<{
    entry: { id: string; socialPostId?: string; status?: string };
    status?: string;
    statistics?: unknown;
    publishedUrl?: string;
  }>,
): Record<string, CmoPostMetrics> {
  const result: Record<string, CmoPostMetrics> = {};
  for (const post of posts) {
    if (post.status !== "PUBLISHED" && post.entry.status !== "published") {
      continue;
    }
    const parsed = socialPostStatisticsSchema.safeParse(post.statistics);
    const valid = parsed.success && parsed.data.error === null;
    const metrics = valid ? parsed.data.metrics : null;
    const impressions = nonNegativeMetricInt(metrics?.impressions);
    const videoViews = nonNegativeMetricInt(metrics?.views);
    const views = impressions ?? videoViews;
    const likes = nonNegativeMetricInt(metrics?.likes);
    const comments = nonNegativeMetricInt(metrics?.comments);
    const shares = nonNegativeMetricInt(metrics?.shares);
    const saves = nonNegativeMetricInt(metrics?.saves);
    const clicks = nonNegativeMetricInt(metrics?.clicks);
    const reactions = [likes, comments, shares, saves].every(
      (value) => value === null,
    )
      ? null
      : (likes ?? 0) + (comments ?? 0) + (shares ?? 0) + (saves ?? 0);
    const fetchedAt = valid ? (parsed.data.fetchedAt ?? null) : null;
    const publishedUrl = post.publishedUrl ?? null;
    const hasAny =
      views !== null ||
      likes !== null ||
      comments !== null ||
      shares !== null ||
      saves !== null ||
      clicks !== null ||
      reactions !== null ||
      publishedUrl !== null;
    if (!hasAny) continue;
    const key = post.entry.socialPostId ?? post.entry.id;
    result[key] = {
      views,
      likes,
      comments,
      shares,
      saves,
      clicks,
      reactions,
      fetchedAt,
      publishedUrl,
    };
  }
  return result;
}

export interface CmoUpNextItem {
  id: string;
  date: string;
  channel: string;
  title: string;
  status: string;
}

/**
 * Where Hiring Cuso stands, read from the data (ADR 0062): the Brand Brain
 * until a member confirms it, the Marketing strategy until a version is
 * approved, the checkout until his Project has a CMO subscription (ADR 0068),
 * then the accounts until the Project has an active Social connection.
 * CMO's own cookie records that Launch was pressed (ADR 0062).
 */
/** Hiring Cuso's steps, in order. */
export const CMO_ONBOARDING_STEPS = [
  "brandBrain",
  "strategy",
  "checkout",
  "accounts",
  "done",
] as const;
export type CmoOnboardingStep = (typeof CMO_ONBOARDING_STEPS)[number];

export function cmoOnboardingStep(input: {
  brandBrainConfirmed: boolean;
  strategyApproved: boolean;
  connected: boolean;
  /** His Project has a CMO subscription that has not ended. */
  subscribed: boolean;
  /** Hired before CMO plans: such a Cuso never owes the checkout. */
  hasTesterCredits: boolean;
}): CmoOnboardingStep {
  if (!input.strategyApproved) {
    return input.brandBrainConfirmed ? "strategy" : "brandBrain";
  }
  // The person pays before connecting accounts: a paid plan is what lets
  // Cuso make the month, and the accounts only decide where it goes.
  if (!input.subscribed && !input.hasTesterCredits) return "checkout";
  return input.connected ? "done" : "accounts";
}

export interface CmoHumanApproval {
  reviewerName: string;
  approvedAt: string;
  edited?: true;
}

/** One value per post, under the post's id and its calendar entry's id. */
function byPostAndEntryId<T>(
  posts: readonly MarketingStrategyPost[],
  pick: (post: MarketingStrategyPost) => T | undefined,
): Record<string, T> {
  const entries: Array<[string, T]> = [];
  for (const post of posts) {
    const value = pick(post);
    if (!value) continue;
    entries.push([post.entry.id, value]);
    if (post.entryId && post.entryId !== post.entry.id) {
      entries.push([post.entryId, value]);
    }
  }
  return Object.fromEntries(entries);
}

function humanApprovalsFromPosts(
  posts: readonly MarketingStrategyPost[],
): Record<string, CmoHumanApproval> {
  return byPostAndEntryId(posts, (post) => post.humanApproval);
}

function humanReviewRequestsFromPosts(
  posts: readonly MarketingStrategyPost[],
): Record<string, CmoHumanReviewRequest> {
  return byPostAndEntryId(posts, (post) => post.humanReviewRequest);
}

export interface CmoOverview {
  cuso: Cuso;
  onboardingStep: CmoOnboardingStep;
  /** The image or video attached to each calendar piece, viewable by URL. */
  media: CmoCalendarMedia[];
  /** Weekly commercial video drafts surfaced directly on the Calendar. */
  commercials: CmoCommercialItem[];
  /** Each month post's revision by post id, for an owner's edit of its words. */
  postRevisions: Record<string, number>;
  /** Latest synced metrics for published Social posts, keyed by socialPostId. */
  postMetrics: Record<string, CmoPostMetrics>;
  /** Posts approved by a human reviewer (Alexa-In-The-Loop), keyed by post/entry id. */
  humanApprovals?: Record<string, CmoHumanApproval>;
  /** Posts a human reviewer sent back to be made again, keyed by post/entry id. */
  humanReviewRequests?: Record<string, CmoHumanReviewRequest>;
  /** Cuso's Workspace's organization, when it is not a personal one. */
  organizationSlug: string | null;
  projectName: string;
  learning: CmoLearningState;
  /** Cuso's latest research or strategy work, step by step. */
  work: CmoWork | null;
  /** The step and reasoning of the turn Cuso runs now; null while he rests. */
  activity: CmoActivity | null;
  /** The Project's logo and DESIGN.md, with the research pictures. */
  brandVisual: CmoBrandVisual | null;
  /** Brand research screenshots and pictures, the Project's files. */
  brandMedia: CmoBrandMedia | null;
  /** The Project's logo (the site's best icon), when one was found. */
  projectLogo: string | null;
  /** The owner gave their photo, with consent, to front talking videos. */
  presenterSet: boolean;
  /** The owner can send this Cuso pictures in chat: his version works with them. */
  chatPictures: boolean;
  /** Owner preferences for talking and short videos (music, B-roll, defaults). */
  videoSettings: CmoVideoSettings;
  channelReviews?: Record<string, string>;
  /** Cuso's newest version move, while this member has not closed its dialog. */
  upgrade: CmoUpgrade | null;
  seoReview?: { id: string; title: string };
  /** What Cuso does when, for Settings. */
  routines: {
    key: string;
    name: string;
    when: string;
    description: string;
    nextRunAt: Date | null;
    /** The timezone "when" is in, so the next run reads the same way. */
    timezone: string | null;
  }[];
  /** The time zone Cuso's routines run in. */
  timeZone: string;
  /** This member's asks by email (SOKD-706), offered while the channel is on. */
  emailAsks: CusoEmailAsks;
  roomId: string;
  /** The CMO subscription gate (`isCmoSubscribed`): false is paused. */
  subscriptionActive: boolean;
  /** This member may approve the strategy. */
  viewerCanApprove: boolean;
  brandBrain: StoredBrandBrainBody | null;
  /** The newest Marketing strategy version's plan: what the owner reviews. */
  strategy: MarketingStrategyPlan | null;
  /** A draft short of the volume it promises: Core refuses to approve it. */
  strategyShort: { planned: number; promised: number } | null;
  /**
   * Whether the newest unapproved strategy draft still has remaining calendar
   * writing work (missing weeks, shortfalls, funnel-promised videos, or fewer
   * than the minimum example posts).
   */
  strategyCalendarIncomplete?: boolean;
  /**
   * The approved version's plan as Cuso carries it out, with the pieces he
   * made. Differs from `strategy` while a change waits for approval.
   */
  approvedStrategy: MarketingStrategyPlan | null;
  /** Every version, newest first; the first is the one `strategy` shows. */
  strategyVersions: MarketingStrategyVersion[];
  /** When a plan was first approved; a later approval does not move it. */
  hiredAt: Date | null;
  botStatus: string;
  updates: (CmoUpdateRecord & CmoReportAttachments)[];
  /** Social posts that wait for the owner's approval, newest first. */
  drafts: CmoDraft[];
  channels: Awaited<ReturnType<typeof listCmoChannels>>;
  upNext: CmoUpNextItem[];
  connectChannelUrl: string;
  /** TikTok may be connected to this Cuso's Project (`socialProviderWorkspace`). */
  tiktokEnabled: boolean;
  /** Who posts: the owner by hand, or Cuso on connected accounts. */
  postingMode: "cuso" | "self";
  /** Making new posts by hand waits: the owner marked nothing posted in a week. */
  postsByHandPaused: boolean;
  /** Ad providers with an active connection on Cuso's Project. */
  adProviders: string[];
  /** Google Analytics, Search Console and Shopify, as connected to Cuso. */
  measurement: CmoMeasurementStatus[];
  /** The month's production after approval: how many pieces are made. */
  production: import("@/services/cmo-production.service").CmoProductionStatus;
  /** People on the newsletter list. */
  mailingListSize: number;
  /** Comments Cuso answered or left for the owner in the last few days. */
  comments: Awaited<ReturnType<typeof recentHandledSocialComments>>;
  /** Total handled comments (replied or left for the owner) across all time. */
  commentsTotal?: number;
  /** This person is in Sokosumi's Ads beta, so CMO offers ad connections. */
  /** Cuso's CMO plan (ADR 0068) and what his Project can spend. */
  billing: CmoBilling & {
    availableCredits: number;
    /** This member may change the plan and open the portal. */
    viewerCanManage: boolean;
    /** This person is a tester who may continue without a subscription now. */
    maySkipSubscription: boolean;
    /** This person has a VIP invite granting their first monthly plan free. */
    vipFreeMonth?: boolean | undefined;
    /** Credit usage on this Cuso's Project for the current billing period or last 30 days. */
    usage?: CmoCreditUsage | undefined;
  };
  /** Real post counts by status from Project Social; no invented metrics. */
  posts: Record<string, number>;
  /** Cheap server-computed revision token for calendar/strategy/media/production state. */
  calendarRevision?: string;
  /** Cheap server-computed revision token for Cuso's report updates. */
  updatesRevision?: string;
}

export type CmoOverviewShell = Omit<
  CmoOverview,
  | "strategy"
  | "approvedStrategy"
  | "strategyShort"
  | "strategyCalendarIncomplete"
  | "media"
  | "commercials"
  | "postRevisions"
  | "postMetrics"
  | "humanApprovals"
  | "humanReviewRequests"
  | "strategyVersions"
  | "updates"
  | "brandBrain"
  | "brandMedia"
  | "upNext"
  | "production"
  | "calendarRevision"
  | "updatesRevision"
> & {
  strategyVersion: MarketingStrategyVersion | null;
  calendarRevision: string;
  updatesRevision: string;
};

export interface CmoCalendarResult {
  strategy: MarketingStrategyPlan | null;
  approvedStrategy: MarketingStrategyPlan | null;
  strategyShort: { planned: number; promised: number } | null;
  strategyCalendarIncomplete?: boolean;
  strategyVersion: MarketingStrategyVersion | null;
  strategyVersions: MarketingStrategyVersion[];
  media: CmoCalendarMedia[];
  commercials: CmoCommercialItem[];
  postRevisions: Record<string, number>;
  postMetrics: Record<string, CmoPostMetrics>;
  humanApprovals?: Record<string, CmoHumanApproval>;
  humanReviewRequests?: Record<string, CmoHumanReviewRequest>;
  production: import("@/services/cmo-production.service").CmoProductionStatus;
  upNext: CmoUpNextItem[];
  calendarRevision: string;
}

export interface CmoUpdatesResult {
  updates: (CmoUpdateRecord & CmoReportAttachments)[];
  nextCursor: string | null;
  nextCursorId: string | null;
  updatesRevision: string;
}

export interface CmoHandledComment {
  id: string;
  network: string;
  status: "replied" | "owner";
  author: string | null;
  text: string;
  reply: string | null;
  note: string | null;
  handledAt: string;
  postUrl: string | null;
  commentUrl: string | null;
  replyUrl: string | null;
  postText: string | null;
}

export interface CmoCommentsResult {
  comments: CmoHandledComment[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
  networks: string[];
}

/**
 * What the "Up next" panel lists: the calendar's next open entries that Cuso
 * can actually execute, i.e. on a connected, active social account. Website,
 * newsletter and ads entries, and networks not connected yet, stay in the
 * Strategy calendar only.
 */
export function cmoUpNext(
  strategy: Pick<MarketingStrategyPlan, "calendar"> | null,
  now: Date,
  connectedProviders: readonly string[],
  limit = 8,
): CmoUpNextItem[] {
  if (!strategy) return [];
  const today = now.toISOString().slice(0, 10);
  const executable = new Set(
    connectedProviders.map((provider) => provider.toLowerCase()),
  );
  return strategy.calendar
    .filter(
      (entry) =>
        entry.date >= today &&
        entry.status !== "published" &&
        entry.status !== "skipped" &&
        executable.has(entry.channel),
    )
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, limit)
    .map(({ id, date, channel, title, status }) => ({
      id,
      date,
      channel,
      title,
      status,
    }));
}

/** Everything the CMO app shows, in one read, for one member of the business. */
/**
 * The plan as CMO shows it: a piece a patch skipped (status skipped drops
 * one) is no longer in the month, on any screen.
 */
export function withoutSkippedPieces<
  T extends Pick<MarketingStrategyPlan, "calendar"> | null,
>(plan: T): T {
  if (!plan?.calendar.some((entry) => entry.status === "skipped")) return plan;
  return {
    ...plan,
    calendar: plan.calendar.filter((entry) => entry.status !== "skipped"),
  };
}

// Schedules are Mainnet's: CMO, rhythms and evals read Mainnet's schedule tables.
function mainnetSchedules(): NetworkDb {
  const scope = createNetworkScope("mainnet");
  return sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
}

/** Max concurrent DB read tasks per overview call, to keep pool.max=10 uncrowded under load. */
export const CMO_OVERVIEW_READ_CONCURRENCY = 6;

type ReadLimit = <T>(
  task: () => Promise<T>,
  priority?: "high" | "normal",
) => Promise<T>;

function createReadLimiter(concurrency: number): ReadLimit {
  let active = 0;
  const high: Array<() => void> = [];
  const normal: Array<() => void> = [];
  const drain = () => {
    while (active < concurrency) {
      const start = high.shift() ?? normal.shift();
      if (!start) return;
      active += 1;
      start();
    }
  };
  return function limit<T>(
    task: () => Promise<T>,
    priority: "high" | "normal" = "normal",
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const queue = priority === "high" ? high : normal;
      queue.push(() => {
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            drain();
          });
      });
      drain();
    });
  };
}

export async function getCmoOverview(
  target: CusoTarget,
  now: Date = new Date(),
): Promise<CmoOverview | null> {
  const { userId } = target;
  const found = await findCusoOverviewForMember(target);
  if (!found) return null;
  const { cuso, project, bot, organizationSlug, memberRole } = found;
  const { organizationId } = project.workspace;
  if (!organizationId) throw new Error("Cuso's workspace has no organization");
  if (project.sitePlatform === null) {
    waitUntil(runAsBackgroundWork(() => learnCmoSitePlatform(cuso)));
  }
  // The chat is Cuso's shared room with every member (ADR 0061).
  if (!bot.sharedRoomId) return null;

  const mainnetScope = createNetworkScope("mainnet");
  const productionService = import("@/services/cmo-production.service");
  const videoSettings = parseCmoVideoSettings(project.cmoVideoSettings);
  const limit = createReadLimiter(CMO_OVERVIEW_READ_CONCURRENCY);
  const emailAsksRead = limit(() => readCusoEmailAsks(userId, cuso.sokoBotId));

  // Critical-path reads go first in the bounded pool so calendar children and
  // billing-gated reads start as soon as their prerequisite resolves.
  // shortcut: CMO lists the newest 50 versions only; page through the
  // Project route once a business keeps more.
  const strategiesRead = limit(
    () => readOverviewMarketingStrategies(cuso.projectId, 50),
    "high",
  );
  const billingRead = limit(
    () => readCmoBillingAndPaid(cuso.projectId, now, mainnetScope),
    "high",
  );
  const channelsRead = limit(() => listCmoChannels(cuso.projectId), "high");
  const schedulesRead = limit(
    () =>
      mainnetSchedules().sokoBotSchedule.findMany({
        where: { sokoBotId: cuso.sokoBotId, systemKey: { not: null } },
        select: {
          systemKey: true,
          nextRunAt: true,
          enabled: true,
          timezone: true,
        },
      }),
    "high",
  );
  // Once approved, a version's social pieces are the Project's Social posts
  // and its other written pieces the Project's Files. Read calendar children
  // strictly after the approved strategy so a fresh same-ID strategy never
  // pairs with stale post revisions, and keep project-wide timezone resolution.
  const subscribedRead = billingRead.then(async (billingState) => {
    if (billingState.paid.subscribed || billingState.paid.testerCreditsLeft) {
      return true;
    }
    if (await limit(() => isEvalCusoProject(cuso.projectId))) return true;
    if (
      billingState.hasLiveSubscriptionRow ||
      billingState.billing.hasTesterCredits
    ) {
      return false;
    }
    const strategies = await strategiesRead;
    if (strategies.approved !== null) return false;
    return limit(() => isCmoFreeHiring(mainnetScope, cuso.projectId));
  });
  const timeZone = limit(
    () => overviewTimeZone(cuso.projectId, bot.ingestTimezone),
    "high",
  );
  // Read revision tokens strictly before payload queries so a concurrent write
  // can never pair stale payload data with a newer revision token.
  const calendarRevisionRead = Promise.all([
    strategiesRead,
    channelsRead,
    subscribedRead,
    billingRead,
  ]).then(([strategies, loadedChannels, loadedSubscribed, loadedBilling]) =>
    limit(
      () =>
        readCmoCalendarRevision({
          projectId: cuso.projectId,
          sokoBotId: cuso.sokoBotId,
          botStatus: bot.status,
          strategies,
          channels: loadedChannels,
          subscribed: loadedSubscribed,
          level: loadedBilling.level,
          videoSettings,
          timeZone,
          now,
        }),
      "high",
    ),
  );
  const updatesRevisionRead = limit(
    () => readCmoUpdatesRevision(cuso.sokoBotId),
    "high",
  );
  const approvedCalendar = Promise.all([
    strategiesRead,
    calendarRevisionRead,
  ]).then(([{ approved }]) => {
    if (!approved) return null;
    const posts = limit(
      () => listMarketingStrategyPosts(approved, prisma, timeZone),
      "high",
    );
    const files = limit(() => listMarketingStrategyFiles(approved), "high");
    const contents = Promise.all([posts, files, timeZone]).then(
      ([loadedPosts, loadedFiles, zone]) => ({
        version: approved,
        posts: loadedPosts,
        files: loadedFiles,
        timeZone: zone,
      }),
    );
    // Parsed once here: the calendar and production both read it.
    return {
      version: approved,
      plan: parseMarketingPlan(approved.plan),
      contents,
    };
  });
  const brandBrain = parseBrandBrain(cuso.brandBrain);
  const fileViewer = (
    bot.workspaceId === cuso.workspaceId
      ? Promise.resolve(project.workspace)
      : limit(
          () =>
            prisma.workspace.findUniqueOrThrow({
              where: { id: bot.workspaceId },
              select: { organizationId: true },
            }),
          "high",
        )
  ).then((workspace) => ({
    userId,
    workspaceId: bot.workspaceId,
    ...workspace,
  }));
  const viewerCanApproveRead = isOrganizationOwnerOrAdmin(memberRole)
    ? Promise.resolve(true)
    : project.testCopyOfProjectId === null
      ? Promise.resolve(false)
      : limit(() => madeTestCopy(userId, cuso.projectId, prisma));
  const needBrandMedia = cuso.brandBrainConfirmedAt === null;
  const restartAtRead = limit(() => lastCmoAdminRestartAt(cuso.sokoBotId));
  const [
    channels,
    adConnections,
    mailingListSize,
    measurement,
    comments,
    commentsTotal,
    postGroups,
    calendar,
    commercials,
    calendarRevision,
    updatesRevision,
    credits,
    viewerCanApprove,
    billingState,
    creditUsage,
    maySkipSubscription,
    vipFreeMonthEligible,
    subscribed,
    reportUpdates,
    drafts,
    hiredAt,
    production,
    [learning, work, activity],
    [brandMedia, brandVisual],
    schedules,
    searchCheck,
    seoReview,
    upgrade,
  ] = await Promise.all([
    channelsRead,
    // An ad connection counts once an ad account is attached to it.
    limit(() => cmoAdProviders(cuso.projectId)),
    limit(() => cmoMailingListSize(cuso)),
    limit(() =>
      listCmoMeasurement(
        cuso.sokoBotId,
        project.sitePlatform,
        project.testCopyOfProjectId,
      ),
    ),
    limit(() => recentHandledSocialComments(cuso.projectId, now)),
    limit(() => countHandledSocialComments(cuso.projectId)),
    limit(() =>
      prisma.socialPost.groupBy({
        by: ["status"],
        where: { projectId: cuso.projectId },
        _count: { _all: true },
      }),
    ),
    readOverviewCalendar(strategiesRead, fileViewer, approvedCalendar, limit),
    fileViewer.then((viewer) =>
      limit(() =>
        listCmoCommercials({
          projectId: cuso.projectId,
          ...viewer,
          mayRetry: isOrganizationOwnerOrAdmin(memberRole),
        }),
      ),
    ),
    calendarRevisionRead,
    updatesRevisionRead,
    limit(() =>
      buildCreditsPayload({
        userId,
        organizationId,
        referenceId: organizationId,
        projectId: cuso.projectId,
        scope: mainnetScope,
      }),
    ),
    viewerCanApproveRead,
    billingRead,
    billingRead.then((state) =>
      readCmoCreditUsage({
        projectId: cuso.projectId,
        sokoBotId: cuso.sokoBotId,
        tier: state.paid.subscribed ? state.paid.tier : null,
        periodStart: state.periodStart,
        now,
        scope: mainnetScope,
        limit,
      }),
    ),
    billingRead.then((state) =>
      limit(() =>
        maySkipCmoSubscription(userId, cuso.projectId, now, state.paid),
      ),
    ),
    limit(() =>
      import("@/helpers/cmo-waitlist").then(
        ({ hasCmoVipFreeMonthEligibility }) =>
          hasCmoVipFreeMonthEligibility(userId),
      ),
    ),
    subscribedRead,
    Promise.all([
      updatesRevisionRead.then(() =>
        limit(() => listCmoReports(cuso.sokoBotId, CMO_REPORTS_SHOWN)),
      ),
      fileViewer,
    ]).then(async ([updates, viewer]) => {
      const attachments = await limit(() =>
        cmoReportAttachments({
          reports: updates,
          projectId: cuso.projectId,
          ...viewer,
        }),
      );
      return updates.map((update) => ({
        ...cmoReportForOwner(update),
        posts: attachments.get(update.id)?.posts ?? [],
        media: attachments.get(update.id)?.media ?? [],
      }));
    }),
    limit(() => listCmoDrafts(cuso.projectId)),
    Promise.all([productionService, approvedCalendar, restartAtRead]).then(
      ([{ cmoHiredAt }, calendar, restartAt]) =>
        limit(() =>
          cmoHiredAt(
            cuso.sokoBotId,
            calendar?.version.approvedAt ?? null,
            restartAt,
          ),
        ),
    ),
    Promise.all([
      productionService,
      approvedCalendar,
      channelsRead,
      subscribedRead,
      billingRead,
    ]).then(
      ([
        { readCmoProduction },
        calendar,
        loadedChannels,
        loadedSubscribed,
        loadedBilling,
      ]) =>
        readCmoProduction(cuso, {
          connected: new Set(
            loadedChannels
              .filter((channel) => channel.status === "ACTIVE")
              .map((channel) => channel.provider.toLowerCase()),
          ),
          subscribed: loadedSubscribed,
          level: loadedBilling.level,
          videoSettings,
          readMediaJobs: (versionId) =>
            limit(
              () =>
                listCmoMediaJobs(cuso.projectId, versionId, {
                  includePrompts: false,
                }),
              "high",
            ),
          now,
          calendar,
        }),
    ),
    (async () => {
      // Learning and work can both expire the same stalled turn. Activity
      // reads the resulting turn state.
      const restartAt = await restartAtRead;
      const learning = await limit(() => cmoLearningState(cuso, restartAt));
      const { approved } = await strategiesRead;
      const skipWork =
        cuso.brandBrainConfirmedAt !== null &&
        approved !== null &&
        bot.status !== "RUNNING";
      const work = skipWork
        ? null
        : await limit(() => cmoWork(cuso, restartAt));
      return [learning, work, await limit(() => cmoActivity(cuso))] as const;
    })(),
    readOverviewBrand(cuso, project, brandBrain, needBrandMedia),
    schedulesRead,
    limit(() =>
      import("@/services/cmo-seo-audit.service").then(
        ({ cmoSeoAuditRoutine }) =>
          cmoSeoAuditRoutine(cuso, bot.ingestTimezone),
      ),
    ),
    limit(() => pendingSeoReview(cuso.projectId)),
    limit(() =>
      cmoUpgradeFor({
        sokoBotId: cuso.sokoBotId,
        versionId: bot.versionId,
        userId,
      }),
    ),
  ]);
  const { billing } = billingState;
  const {
    approved,
    newest,
    strategy,
    running,
    strategyVersions,
    media,
    posts,
  } = calendar;
  const web = getWebAppBaseUrl().replace(/\/+$/, "");
  const rhythms = SOKO_BOT_CMO_RHYTHMS.map((routine) => {
    const row = schedules.find((s) => s.systemKey === routine.key);
    return {
      key: routine.key,
      name: routine.name,
      when: routine.when,
      description: routine.description,
      nextRunAt: row?.enabled ? row.nextRunAt : null,
      timezone: row?.timezone ?? null,
    };
  });
  const routines = searchCheck ? [...rhythms, searchCheck] : rhythms;
  const displayedStrategy = cmoStrategyCadence(
    strategy,
    production.status.level,
  );
  const displayedRunning =
    running === strategy
      ? displayedStrategy
      : cmoStrategyCadence(running, production.status.level);
  return {
    cuso,
    onboardingStep: cmoOnboardingStep({
      brandBrainConfirmed: cuso.brandBrainConfirmedAt !== null,
      strategyApproved: approved !== null,
      // Once a network was connected hiring is over: a lapsed or removed
      // connection is fixed on Channels, not by hiring again.
      connected: channels.length > 0,
      subscribed: billing.status !== null,
      hasTesterCredits: billing.hasTesterCredits,
    }),
    media,
    commercials,
    postRevisions: Object.fromEntries(
      posts.map((post) => [post.entry.id, post.revision]),
    ),
    postMetrics: buildCmoPostMetrics(posts),
    humanApprovals: humanApprovalsFromPosts(posts),
    humanReviewRequests: humanReviewRequestsFromPosts(posts),
    learning,
    work,
    activity,
    brandVisual,
    brandMedia,
    projectLogo: project.logo,
    presenterSet: Boolean(
      project.presenterFileId && project.presenterConsentAt,
    ),
    chatPictures: cmoManagesBrandPictures(getSokoBotVersion(bot.versionId)),
    videoSettings,
    channelReviews: channelReviews(project.cmoChannelReviews),
    upgrade,
    routines,
    ...(seoReview && { seoReview }),
    timeZone: await timeZone,
    emailAsks: await emailAsksRead,
    organizationSlug,
    projectName: project.name,
    roomId: bot.sharedRoomId,
    subscriptionActive: subscribed,
    viewerCanApprove,
    brandBrain,
    strategy: displayedStrategy,
    strategyShort: newest?.approvedAt
      ? null
      : cmoStrategyShortfall(bot.versionId, newest?.plan),
    strategyCalendarIncomplete: newest?.approvedAt
      ? false
      : cmoStrategyCalendarIncomplete(bot.versionId, newest?.plan),
    approvedStrategy: approved ? displayedRunning : null,
    strategyVersions,
    hiredAt,
    botStatus: bot.status,
    updates: reportUpdates,
    drafts,
    channels,
    upNext: cmoUpNext(
      running,
      now,
      channels
        .filter((channel) => channel.status === "ACTIVE")
        .map((channel) => channel.provider),
    ),
    // Connecting an account is a human OAuth step in Sokosumi's Social page.
    connectChannelUrl: `${web}/social?projectId=${cuso.projectId}`,
    tiktokEnabled:
      socialProviderWorkspace(organizationSlug).tiktokEnabled === true,
    postingMode: cmoPostingMode(project.cmoPostsByHandSince),
    postsByHandPaused: await cmoPostsByHandPaused(
      cuso.projectId,
      project.cmoPostsByHandSince,
      now,
    ),
    adProviders: [...new Set(adConnections.map((row) => row.provider))],
    measurement,
    production: production.status,
    mailingListSize,
    comments,
    commentsTotal: Math.max(commentsTotal, comments.length),
    billing: {
      ...billing,
      availableCredits: credits.spendable,
      // Owners and admins, as for approving the strategy (ADR 0061).
      viewerCanManage: viewerCanApprove,
      maySkipSubscription,
      ...(vipFreeMonthEligible && !billing.status && !billing.hasTesterCredits
        ? { vipFreeMonth: true }
        : {}),
      usage: creditUsage,
    },
    posts: Object.fromEntries(
      postGroups.map((group) => [group.status, group._count._all]),
    ),
    calendarRevision,
    updatesRevision,
  };
}

async function readOverviewCalendar(
  strategiesRead: ReturnType<typeof readOverviewMarketingStrategies>,
  fileViewer: Promise<{
    workspaceId: string;
    organizationId: string | null;
    userId: string;
  }>,
  approvedCalendar: Promise<{
    plan: MarketingStrategyPlan | null;
    contents: Promise<CmoProductionCalendar>;
  } | null>,
  limit: ReadLimit,
) {
  const [viewer, { newest, strategyVersions }, calendar] = await Promise.all([
    fileViewer,
    strategiesRead,
    // Keep approved calendar children handled even if another sibling fails first.
    approvedCalendar.then((calendar) => calendar?.contents ?? null),
  ]);
  const approvedPlan = await approvedCalendar.then(
    (calendar) => calendar?.plan ?? null,
  );
  const approved = calendar?.version ?? null;
  const posts = (calendar?.posts ?? []).map((post) =>
    post.firstComment && (post.entry.draft || post.firstCommentStatus)
      ? {
          ...post,
          entry: {
            ...post.entry,
            firstComment: post.firstComment,
            ...(post.firstCommentStatus
              ? {
                  firstCommentStatus: post.firstCommentStatus,
                  publishedUrl: post.publishedUrl,
                }
              : {}),
          },
        }
      : post,
  );
  const files =
    calendar?.files ?? new Map<string, MarketingStrategyFilePiece>();
  const planOf = (version: typeof newest) => {
    const plan = withoutSkippedPieces(
      version && version.id === approved?.id
        ? approvedPlan
        : parseMarketingPlan(version?.plan),
    );
    return plan && version?.approvedAt
      ? withMarketingFiles(withSocialPostCalendar(plan, posts), files)
      : plan;
  };
  const strategy = planOf(newest);
  // Up next is what is carried out: the approved version's calendar.
  const running =
    approved && approved.id !== newest?.id ? planOf(approved) : strategy;
  const mediaOf = (plan: typeof strategy) =>
    limit(
      () =>
        cmoCalendarMedia({
          strategy: plan,
          ...viewer,
        }),
      "high",
    );
  const [draftMedia, runningMedia] = await Promise.all([
    mediaOf(strategy),
    // The month being made, when a newer version waits for approval.
    approved && approved.id !== newest?.id ? mediaOf(running) : [],
  ]);
  const seen = new Set<string>();
  const media = [
    ...draftMedia,
    ...runningMedia,
    ...cmoSocialPostMedia(posts),
  ].filter((item) => {
    if (seen.has(item.entryId)) return false;
    seen.add(item.entryId);
    return true;
  });
  return {
    approved,
    newest,
    strategy,
    running,
    strategyVersions,
    media,
    posts,
  };
}

async function readOverviewBrand(
  cuso: Cuso,
  project: { logo: string | null; designMdUrl: string | null },
  brandBrain: ReturnType<typeof parseBrandBrain>,
  includeBrandMedia: boolean,
) {
  if (!includeBrandMedia) {
    return [null, await cmoBrandVisual(project, Promise.resolve([]))] as const;
  }
  // Blob storage not answering leaves the research out, not the page.
  const brandMedia = cmoBrandMedia({
    projectId: cuso.projectId,
    websiteUrl: cuso.websiteUrl,
    brain: brandBrain,
  }).catch((error) => {
    recordCoreWarning(
      { operation: "cmo_overview", project: { id: cuso.projectId } },
      {
        message: "Could not read the brand media for the CMO overview",
        why: "Blob storage did not answer",
        fix: "The overview shows no research pictures until storage answers again. If it keeps failing, read the error under warnings[].cause.",
        cause: error,
      },
    );
    return null;
  });
  return Promise.all([
    brandMedia,
    cmoBrandVisual(
      project,
      brandMedia.then(
        (media) => media?.pictures.map((picture) => picture.url) ?? [],
      ),
    ),
  ]);
}

/**
 * The contact list Cuso writes the newsletter for, in the CMO workspace. The
 * CMO app fills it through the standard contact-list import.
 */
export const CMO_MAILING_LIST_NAME = "Newsletter";

/** How many people are on the newsletter list. */
async function cmoMailingListSize(
  cuso: Pick<Cuso, "workspaceId" | "projectId">,
): Promise<number> {
  const nameKey = contactListNameKey(CMO_MAILING_LIST_NAME);
  const rows = await prisma.$queryRaw<Array<{ size: number }>>`
    SELECT
      CASE
        WHEN EXISTS (
          SELECT 1
          FROM ${sharedTable("newsletter")}
          WHERE "projectId" = ${cuso.projectId}::uuid
        )
        THEN (
          SELECT COUNT(*)::int
          FROM ${sharedTable("newsletter_subscriber")} AS ns
          INNER JOIN ${sharedTable("newsletter")} AS n ON n."id" = ns."newsletterId"
          WHERE n."projectId" = ${cuso.projectId}::uuid
            AND ns."status" = CAST('ACTIVE' AS ${sharedType("NewsletterSubscriberStatus")})
        )
        ELSE (
          SELECT COUNT(*)::int
          FROM ${sharedTable("contact_list_member")} AS clm
          INNER JOIN ${sharedTable("contact_list")} AS cl ON cl."id" = clm."listId"
          INNER JOIN ${sharedTable("contact")} AS c ON c."id" = clm."contactId"
          WHERE cl."workspaceId" = ${cuso.workspaceId}::uuid
            AND cl."nameKey" = ${nameKey}
            AND c."mergedIntoId" IS NULL
        )
      END AS "size"
  `;
  return rows[0]?.size ?? 0;
}

function clipPostText(text: string | null | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 280);
}

/** Comments Cuso answered or left for the owner in the last few days, newest first. */
export async function recentHandledSocialComments(
  projectId: string,
  now: Date = new Date(),
) {
  const since = new Date(now.getTime() - 3 * 86_400_000);
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      provider: string;
      status: string;
      authorName: string | null;
      externalCommentId: string;
      replyExternalId: string | null;
      text: string;
      reply: string | null;
      note: string | null;
      handledAt: Date | null;
      publishedUrl: string | null;
      postText: string | null;
    }>
  >`
    SELECT
      sc."id",
      sc."provider",
      sc."status"::text AS "status",
      sc."authorName",
      sc."externalCommentId",
      sc."replyExternalId",
      sc."text",
      sc."reply",
      sc."note",
      sc."handledAt",
      sp."publishedUrl",
      sp."text" AS "postText"
    FROM ${sharedTable("social_comment")} AS sc
    INNER JOIN ${sharedTable("social_post")} AS sp ON sp."id" = sc."socialPostId"
    WHERE sc."projectId" = ${projectId}::uuid
      AND sc."status" IN (
        CAST('REPLIED' AS ${sharedType("SocialCommentStatus")}),
        CAST('OWNER' AS ${sharedType("SocialCommentStatus")})
      )
      AND sc."handledAt" >= ${since}
    ORDER BY sc."handledAt" DESC
    LIMIT 10
  `;
  return rows.map((row) => ({
    id: row.id,
    network: row.provider,
    status:
      row.status === "REPLIED" ? ("replied" as const) : ("owner" as const),
    author: row.authorName,
    text: row.text,
    reply: row.reply,
    note: row.note,
    handledAt: (row.handledAt ?? now).toISOString(),
    postUrl: row.publishedUrl,
    commentUrl: buildSocialCommentUrl(
      row.provider,
      row.externalCommentId,
      row.publishedUrl,
    ),
    replyUrl: buildSocialCommentUrl(
      row.provider,
      row.replyExternalId,
      row.publishedUrl,
    ),
    postText: clipPostText(row.postText),
  }));
}

const CMO_COMMENTS_DEFAULT_LIMIT = 50;
const CMO_COMMENTS_MAX_LIMIT = 100;
const CMO_COMMENT_CURSOR_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function formatCmoCommentCursor(handledAt: Date, id: string): string {
  return `${handledAt.toISOString()}_${id}`;
}

export function parseCmoCommentCursor(
  cursor: string,
): { handledAt: Date; id: string } | null {
  const match = CMO_COMMENT_CURSOR_RE.exec(cursor.trim());
  if (!match) return null;
  const timestamp = Date.parse(match[1]);
  if (!Number.isFinite(timestamp)) return null;
  return { handledAt: new Date(timestamp), id: match[2] };
}

/** Total handled comments (replied or left for the owner) across all time. */
export async function countHandledSocialComments(
  projectId: string,
): Promise<number> {
  if (typeof prisma.socialComment?.count !== "function") return 0;
  return prisma.socialComment.count({
    where: {
      projectId,
      status: { in: ["REPLIED", "OWNER"] },
      handledAt: { not: null },
    },
  });
}

/**
 * Paginated handled comments (replied or left for the owner) across all time
 * and all connected networks, newest first.
 */
export async function listHandledSocialComments(
  projectId: string,
  options: {
    limit?: number;
    cursor?: string;
    network?: string;
    status?: "replied" | "owner";
  } = {},
  now: Date = new Date(),
): Promise<CmoCommentsResult> {
  const limitCount = Math.min(
    Math.max(options.limit ?? CMO_COMMENTS_DEFAULT_LIMIT, 1),
    CMO_COMMENTS_MAX_LIMIT,
  );
  const normalizedNetwork = options.network?.trim().toLowerCase() || undefined;
  const parsedCursor = options.cursor
    ? parseCmoCommentCursor(options.cursor)
    : null;
  const statusFilter: Prisma.SocialCommentWhereInput["status"] =
    options.status === "replied"
      ? "REPLIED"
      : options.status === "owner"
        ? "OWNER"
        : { in: ["REPLIED", "OWNER"] };

  const baseWhere: Prisma.SocialCommentWhereInput = {
    projectId,
    status: statusFilter,
    handledAt: { not: null },
    ...(normalizedNetwork ? { provider: normalizedNetwork } : {}),
  };

  const pageWhere: Prisma.SocialCommentWhereInput = parsedCursor
    ? {
        ...baseWhere,
        OR: [
          { handledAt: { lt: parsedCursor.handledAt } },
          {
            handledAt: parsedCursor.handledAt,
            id: { lt: parsedCursor.id },
          },
        ],
      }
    : baseWhere;

  const findManyArgs = {
    where: pageWhere,
    orderBy: [{ handledAt: "desc" as const }, { id: "desc" as const }],
    take: limitCount + 1,
    select: {
      id: true,
      provider: true,
      status: true,
      authorName: true,
      externalCommentId: true,
      replyExternalId: true,
      text: true,
      reply: true,
      note: true,
      handledAt: true,
      socialPost: {
        select: {
          publishedUrl: true,
          text: true,
        },
      },
    },
  } satisfies Prisma.SocialCommentFindManyArgs;

  const [rows, total, networkGroups] = await Promise.all([
    prisma.socialComment.findMany(findManyArgs),
    prisma.socialComment.count({ where: baseWhere }),
    prisma.socialComment.groupBy({
      by: ["provider"],
      where: {
        projectId,
        status: { in: ["REPLIED", "OWNER"] },
        handledAt: { not: null },
      },
    }),
  ]);

  const hasMore = rows.length > limitCount;
  const page = hasMore ? rows.slice(0, limitCount) : rows;
  const last = page.at(-1);

  return {
    comments: page.map((row) => ({
      id: row.id,
      network: row.provider,
      status:
        row.status === "REPLIED" ? ("replied" as const) : ("owner" as const),
      author: row.authorName,
      text: row.text,
      reply: row.reply,
      note: row.note,
      handledAt: (row.handledAt ?? now).toISOString(),
      postUrl: row.socialPost.publishedUrl,
      commentUrl: buildSocialCommentUrl(
        row.provider,
        row.externalCommentId,
        row.socialPost.publishedUrl,
      ),
      replyUrl: buildSocialCommentUrl(
        row.provider,
        row.replyExternalId,
        row.socialPost.publishedUrl,
      ),
      postText: clipPostText(row.socialPost.text),
    })),
    total,
    hasMore,
    nextCursor:
      hasMore && last?.handledAt
        ? formatCmoCommentCursor(last.handledAt, last.id)
        : null,
    networks: networkGroups.map((group) => group.provider).sort(),
  };
}

const CMO_CALENDAR_REVISION_TIME_BUCKET_MS = 5 * 60 * 1_000;
const CMO_PRODUCTION_GRACE_MS = 30 * 60 * 1_000;

export interface CmoCalendarRevisionInput {
  projectId: string;
  sokoBotId: string;
  botStatus: string;
  strategies: {
    newest: { id: string; updatedAt: Date; approvedAt: Date | null } | null;
    approved: { id: string; updatedAt: Date; approvedAt: Date | null } | null;
  };
  channels: ReadonlyArray<{ provider: string; status: string }>;
  subscribed: boolean;
  level: string;
  videoSettings?: CmoVideoSettings;
  timeZone: string | Promise<string>;
  now: Date;
}

/**
 * Cheap revision token for the month's strategy, calendar posts, files,
 * media jobs, production state, and Up Next. Uses indexed aggregates and
 * captures channel, billing, turn-state, and time inputs so shell polls
 * invalidate whenever `/calendar` would return a different result.
 */
export async function readCmoCalendarRevision(
  input: CmoCalendarRevisionInput,
): Promise<string> {
  const { projectId, sokoBotId, strategies, channels, subscribed, level, now } =
    input;
  const approvedId = strategies.approved?.id ?? null;
  const [
    postsAgg,
    filesAgg,
    jobsAgg,
    commercialsAgg,
    commercialPostsAgg,
    turnsAgg,
    timeZone,
  ] = await Promise.all([
    approvedId && typeof prisma.socialPost?.aggregate === "function"
      ? prisma.socialPost.aggregate({
          where: { projectId, marketingStrategyId: approvedId },
          _count: { _all: true },
          _max: { updatedAt: true, revision: true },
        })
      : null,
    approvedId && typeof prisma.marketingStrategyFile?.aggregate === "function"
      ? prisma.marketingStrategyFile.aggregate({
          where: { marketingStrategyId: approvedId },
          _count: { _all: true },
          _max: { updatedAt: true },
        })
      : null,
    approvedId && typeof prisma.projectImageJob?.aggregate === "function"
      ? prisma.projectImageJob.aggregate({
          where: {
            projectId,
            idempotencyKey: { startsWith: `cmo-media:${approvedId}:` },
          },
          _count: { _all: true },
          _max: { updatedAt: true },
        })
      : null,
    typeof prisma.projectImageJob?.aggregate === "function"
      ? prisma.projectImageJob.aggregate({
          where: {
            projectId,
            kind: "TALKING_VIDEO",
            NOT: { idempotencyKey: { startsWith: "retired:" } },
            OR: [
              { idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX } },
              { settings: { path: ["commercialBrief"], not: Prisma.AnyNull } },
            ],
          },
          _count: { _all: true },
          _max: { updatedAt: true },
        })
      : null,
    typeof prisma.socialPost?.aggregate === "function"
      ? prisma.socialPost.aggregate({
          where: {
            projectId,
            marketingStrategyId: null,
            status: { not: "CANCELED" },
          },
          _count: { _all: true },
          _max: { updatedAt: true, revision: true },
        })
      : null,
    typeof prisma.sokoBotTurn?.aggregate === "function"
      ? prisma.sokoBotTurn.aggregate({
          where: { sokoBotId },
          _count: { _all: true },
          _max: { updatedAt: true },
        })
      : null,
    input.timeZone,
  ]);
  const activeChannels = channels
    .filter((channel) => channel.status === "ACTIVE")
    .map((channel) => channel.provider.toLowerCase())
    .sort()
    .join(",");
  const today = now.toISOString().slice(0, 10);
  const graceElapsed = strategies.approved?.approvedAt
    ? now.getTime() - strategies.approved.approvedAt.getTime() >=
      CMO_PRODUCTION_GRACE_MS
    : false;
  const timeBucket = Math.floor(
    now.getTime() / CMO_CALENDAR_REVISION_TIME_BUCKET_MS,
  );
  return [
    strategies.newest?.id ?? "",
    strategies.newest?.updatedAt.toISOString() ?? "",
    strategies.newest?.approvedAt?.toISOString() ?? "",
    strategies.approved?.id ?? "",
    strategies.approved?.updatedAt.toISOString() ?? "",
    postsAgg?._count._all ?? 0,
    postsAgg?._max.updatedAt?.toISOString() ?? "",
    postsAgg?._max.revision ?? 0,
    filesAgg?._count._all ?? 0,
    filesAgg?._max.updatedAt?.toISOString() ?? "",
    jobsAgg?._count._all ?? 0,
    jobsAgg?._max.updatedAt?.toISOString() ?? "",
    commercialsAgg?._count._all ?? 0,
    commercialsAgg?._max.updatedAt?.toISOString() ?? "",
    commercialPostsAgg?._count._all ?? 0,
    commercialPostsAgg?._max.updatedAt?.toISOString() ?? "",
    commercialPostsAgg?._max.revision ?? 0,
    input.botStatus,
    turnsAgg?._count._all ?? 0,
    turnsAgg?._max.updatedAt?.toISOString() ?? "",
    activeChannels,
    subscribed ? "1" : "0",
    level,
    JSON.stringify(input.videoSettings ?? null),
    timeZone,
    today,
    graceElapsed ? "1" : "0",
    timeBucket,
  ].join("|");
}

async function readStrategyHeads(projectId: string): Promise<{
  newest: MarketingStrategyVersion | null;
  approved: MarketingStrategyVersion | null;
}> {
  const [newest, approved] = await Promise.all([
    prisma.marketingStrategy.findFirst({
      where: { projectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: MARKETING_STRATEGY_VERSION_SELECT,
    }),
    prisma.marketingStrategy.findFirst({
      where: { projectId, approvedAt: { not: null } },
      orderBy: [{ approvedAt: "desc" }, { id: "desc" }],
      select: MARKETING_STRATEGY_VERSION_SELECT,
    }),
  ]);
  return { newest, approved };
}

/**
 * Lightweight overview shell for routine polling: skips full strategy plans,
 * social posts, calendar media, report attachments, brandBrain, and brandMedia,
 * returning server-computed revision tokens so callers only fetch heavy slices
 * when their revision changes.
 */
export async function getCmoOverviewShell(
  target: CusoTarget,
  now: Date = new Date(),
): Promise<CmoOverviewShell | null> {
  const { userId } = target;
  const found = await findCusoOverviewForMember(target);
  if (!found) return null;
  const { cuso, project, bot, organizationSlug, memberRole } = found;
  const { organizationId } = project.workspace;
  if (!organizationId) throw new Error("Cuso's workspace has no organization");
  if (!bot.sharedRoomId) return null;

  const mainnetScope = createNetworkScope("mainnet");
  const productionService = import("@/services/cmo-production.service");
  const videoSettings = parseCmoVideoSettings(project.cmoVideoSettings);
  const limit = createReadLimiter(CMO_OVERVIEW_READ_CONCURRENCY);
  const emailAsksRead = limit(() => readCusoEmailAsks(userId, cuso.sokoBotId));

  const headsRead = limit(() => readStrategyHeads(cuso.projectId), "high");
  const billingRead = limit(
    () => readCmoBillingAndPaid(cuso.projectId, now, mainnetScope),
    "high",
  );
  const channelsRead = limit(() => listCmoChannels(cuso.projectId), "high");
  const timeZone = limit(
    () => overviewTimeZone(cuso.projectId, bot.ingestTimezone),
    "high",
  );
  const schedulesRead = limit(
    () =>
      mainnetSchedules().sokoBotSchedule.findMany({
        where: { sokoBotId: cuso.sokoBotId, systemKey: { not: null } },
        select: {
          systemKey: true,
          nextRunAt: true,
          enabled: true,
          timezone: true,
        },
      }),
    "high",
  );
  const subscribedRead = billingRead.then(async (billingState) => {
    if (billingState.paid.subscribed || billingState.paid.testerCreditsLeft) {
      return true;
    }
    if (await limit(() => isEvalCusoProject(cuso.projectId))) return true;
    if (
      billingState.hasLiveSubscriptionRow ||
      billingState.billing.hasTesterCredits
    ) {
      return false;
    }
    const { approved } = await headsRead;
    if (approved !== null) return false;
    return limit(() => isCmoFreeHiring(mainnetScope, cuso.projectId));
  });
  const viewerCanApproveRead = isOrganizationOwnerOrAdmin(memberRole)
    ? Promise.resolve(true)
    : project.testCopyOfProjectId === null
      ? Promise.resolve(false)
      : limit(() => madeTestCopy(userId, cuso.projectId, prisma));
  const restartAtRead = limit(() => lastCmoAdminRestartAt(cuso.sokoBotId));

  const [
    heads,
    channels,
    adConnections,
    mailingListSize,
    measurement,
    comments,
    commentsTotal,
    postGroups,
    calendarRevision,
    updatesRevision,
    credits,
    viewerCanApprove,
    billingState,
    creditUsage,
    maySkipSubscription,
    vipFreeMonthEligible,
    subscribed,
    drafts,
    hiredAt,
    [learning, work, activity],
    brandVisual,
    schedules,
    searchCheck,
    seoReview,
    upgrade,
  ] = await Promise.all([
    headsRead,
    channelsRead,
    limit(() => cmoAdProviders(cuso.projectId)),
    limit(() => cmoMailingListSize(cuso)),
    limit(() =>
      listCmoMeasurement(
        cuso.sokoBotId,
        project.sitePlatform,
        project.testCopyOfProjectId,
      ),
    ),
    limit(() => recentHandledSocialComments(cuso.projectId, now)),
    limit(() => countHandledSocialComments(cuso.projectId)),
    limit(() =>
      prisma.socialPost.groupBy({
        by: ["status"],
        where: { projectId: cuso.projectId },
        _count: { _all: true },
      }),
    ),
    Promise.all([headsRead, channelsRead, subscribedRead, billingRead]).then(
      ([loaded, loadedChannels, loadedSubscribed, loadedBilling]) =>
        limit(() =>
          readCmoCalendarRevision({
            projectId: cuso.projectId,
            sokoBotId: cuso.sokoBotId,
            botStatus: bot.status,
            strategies: loaded,
            channels: loadedChannels,
            subscribed: loadedSubscribed,
            level: loadedBilling.level,
            videoSettings,
            timeZone,
            now,
          }),
        ),
    ),
    limit(() => readCmoUpdatesRevision(cuso.sokoBotId)),
    limit(() =>
      buildCreditsPayload({
        userId,
        organizationId,
        referenceId: organizationId,
        projectId: cuso.projectId,
        scope: mainnetScope,
      }),
    ),
    viewerCanApproveRead,
    billingRead,
    billingRead.then((state) =>
      readCmoCreditUsage({
        projectId: cuso.projectId,
        sokoBotId: cuso.sokoBotId,
        tier: state.paid.subscribed ? state.paid.tier : null,
        periodStart: state.periodStart,
        now,
        scope: mainnetScope,
        limit,
      }),
    ),
    billingRead.then((state) =>
      limit(() =>
        maySkipCmoSubscription(userId, cuso.projectId, now, state.paid),
      ),
    ),
    limit(() =>
      import("@/helpers/cmo-waitlist").then(
        ({ hasCmoVipFreeMonthEligibility }) =>
          hasCmoVipFreeMonthEligibility(userId),
      ),
    ),
    subscribedRead,
    limit(() => listCmoDrafts(cuso.projectId)),
    Promise.all([productionService, headsRead, restartAtRead]).then(
      ([{ cmoHiredAt }, { approved }, restartAt]) =>
        limit(() =>
          cmoHiredAt(cuso.sokoBotId, approved?.approvedAt ?? null, restartAt),
        ),
    ),
    (async () => {
      const restartAt = await restartAtRead;
      const learning = await limit(() => cmoLearningState(cuso, restartAt));
      const { approved } = await headsRead;
      const skipWork =
        cuso.brandBrainConfirmedAt !== null &&
        approved !== null &&
        bot.status !== "RUNNING";
      const work = skipWork
        ? null
        : await limit(() => cmoWork(cuso, restartAt));
      return [learning, work, await limit(() => cmoActivity(cuso))] as const;
    })(),
    cmoBrandVisual(project, Promise.resolve([])),
    schedulesRead,
    limit(() =>
      import("@/services/cmo-seo-audit.service").then(
        ({ cmoSeoAuditRoutine }) =>
          cmoSeoAuditRoutine(cuso, bot.ingestTimezone),
      ),
    ),
    limit(() => pendingSeoReview(cuso.projectId)),
    limit(() =>
      cmoUpgradeFor({
        sokoBotId: cuso.sokoBotId,
        versionId: bot.versionId,
        userId,
      }),
    ),
  ]);

  const { billing } = billingState;
  const web = getWebAppBaseUrl().replace(/\/+$/, "");
  const rhythms = SOKO_BOT_CMO_RHYTHMS.map((routine) => {
    const row = schedules.find((s) => s.systemKey === routine.key);
    return {
      key: routine.key,
      name: routine.name,
      when: routine.when,
      description: routine.description,
      nextRunAt: row?.enabled ? row.nextRunAt : null,
      timezone: row?.timezone ?? null,
    };
  });
  const routines = searchCheck ? [...rhythms, searchCheck] : rhythms;
  return {
    cuso,
    onboardingStep: cmoOnboardingStep({
      brandBrainConfirmed: cuso.brandBrainConfirmedAt !== null,
      strategyApproved: heads.approved !== null,
      connected: channels.length > 0,
      subscribed: billing.status !== null,
      hasTesterCredits: billing.hasTesterCredits,
    }),
    learning,
    work,
    activity,
    brandVisual,
    projectLogo: project.logo,
    presenterSet: Boolean(
      project.presenterFileId && project.presenterConsentAt,
    ),
    chatPictures: cmoManagesBrandPictures(getSokoBotVersion(bot.versionId)),
    videoSettings,
    channelReviews: channelReviews(project.cmoChannelReviews),
    upgrade,
    routines,
    ...(seoReview && { seoReview }),
    timeZone: await timeZone,
    emailAsks: await emailAsksRead,
    organizationSlug,
    projectName: project.name,
    roomId: bot.sharedRoomId,
    subscriptionActive: subscribed,
    viewerCanApprove,
    strategyVersion: heads.newest,
    hiredAt,
    botStatus: bot.status,
    drafts,
    channels,
    connectChannelUrl: `${web}/social?projectId=${cuso.projectId}`,
    tiktokEnabled:
      socialProviderWorkspace(organizationSlug).tiktokEnabled === true,
    postingMode: cmoPostingMode(project.cmoPostsByHandSince),
    postsByHandPaused: await cmoPostsByHandPaused(
      cuso.projectId,
      project.cmoPostsByHandSince,
      now,
    ),
    adProviders: [...new Set(adConnections.map((row) => row.provider))],
    measurement,
    mailingListSize,
    comments,
    commentsTotal: Math.max(commentsTotal, comments.length),
    billing: {
      ...billing,
      availableCredits: credits.spendable,
      viewerCanManage: viewerCanApprove,
      maySkipSubscription,
      ...(vipFreeMonthEligible && !billing.status && !billing.hasTesterCredits
        ? { vipFreeMonth: true }
        : {}),
      usage: creditUsage,
    },
    posts: Object.fromEntries(
      postGroups.map((group) => [group.status, group._count._all]),
    ),
    calendarRevision,
    updatesRevision,
  };
}

function windowPlan(
  plan: MarketingStrategyPlan | null,
  from?: string,
  to?: string,
): MarketingStrategyPlan | null {
  if (!plan || (!from && !to)) return plan;
  return {
    ...plan,
    calendar: plan.calendar.filter(
      (entry) => (!from || entry.date >= from) && (!to || entry.date <= to),
    ),
  };
}

/**
 * Windowed calendar, strategy, media, post revisions and production status.
 * Deduplicates `approvedStrategy` when it equals `strategy`.
 */
export async function getCmoCalendar(
  target: CusoTarget,
  options: { from?: string; to?: string; commercialId?: string } = {},
  now: Date = new Date(),
): Promise<CmoCalendarResult | null> {
  const { userId } = target;
  // When each wave ended, in ms since the read began, for the request event:
  // a gap between two marks with no query in it is CPU or an untraced wait.
  const started = performance.now();
  const at: Record<string, number> = {};
  const mark = (phase: string) => () => {
    at[phase] = Math.round(performance.now() - started);
  };
  const found = await findCusoOverviewForMember(target);
  mark("contextMs")();
  if (!found) return null;
  const { cuso, project, bot } = found;
  if (!bot.sharedRoomId) return null;

  const mainnetScope = createNetworkScope("mainnet");
  const productionService = import("@/services/cmo-production.service");
  const videoSettings = parseCmoVideoSettings(project.cmoVideoSettings);
  const limit = createReadLimiter(CMO_OVERVIEW_READ_CONCURRENCY);

  const strategiesRead = limit(
    () => readOverviewMarketingStrategies(cuso.projectId, 50),
    "high",
  );
  const billingRead = limit(
    () => readCmoBillingAndPaid(cuso.projectId, now, mainnetScope),
    "high",
  );
  const channelsRead = limit(() => listCmoChannels(cuso.projectId), "high");
  const subscribedRead = billingRead.then(async (billingState) => {
    if (billingState.paid.subscribed || billingState.paid.testerCreditsLeft) {
      return true;
    }
    if (await limit(() => isEvalCusoProject(cuso.projectId))) return true;
    if (
      billingState.hasLiveSubscriptionRow ||
      billingState.billing.hasTesterCredits
    ) {
      return false;
    }
    const strategies = await strategiesRead;
    if (strategies.approved !== null) return false;
    return limit(() => isCmoFreeHiring(mainnetScope, cuso.projectId));
  });
  const timeZone = limit(
    () => overviewTimeZone(cuso.projectId, bot.ingestTimezone),
    "high",
  );
  // Read calendarRevision before posts/files/jobs/turns so a concurrent write
  // never pairs stale calendar data with a newer token.
  const calendarRevisionRead = Promise.all([
    strategiesRead,
    channelsRead,
    subscribedRead,
    billingRead,
  ]).then(([strategies, loadedChannels, loadedSubscribed, loadedBilling]) =>
    limit(
      () =>
        readCmoCalendarRevision({
          projectId: cuso.projectId,
          sokoBotId: cuso.sokoBotId,
          botStatus: bot.status,
          strategies,
          channels: loadedChannels,
          subscribed: loadedSubscribed,
          level: loadedBilling.level,
          videoSettings,
          timeZone,
          now,
        }),
      "high",
    ),
  );
  void strategiesRead.then(mark("strategiesMs"), () => {});
  void calendarRevisionRead.then(mark("revisionMs"), () => {});
  const approvedCalendar = Promise.all([
    strategiesRead,
    calendarRevisionRead,
  ]).then(([{ approved }]) => {
    if (!approved) return null;
    const posts = limit(() => {
      mark("postsStartMs")();
      return listMarketingStrategyPosts(approved, prisma, timeZone);
    }, "high");
    const files = limit(() => listMarketingStrategyFiles(approved), "high");
    const contents = Promise.all([posts, files, timeZone]).then(
      ([loadedPosts, loadedFiles, zone]) => ({
        version: approved,
        posts: loadedPosts,
        files: loadedFiles,
        timeZone: zone,
      }),
    );
    void contents.then(mark("postsMs"), () => {});
    // Parsed once here: the calendar and production both read it.
    return {
      version: approved,
      plan: parseMarketingPlan(approved.plan),
      contents,
    };
  });
  const fileViewer = (
    bot.workspaceId === cuso.workspaceId
      ? Promise.resolve(project.workspace)
      : limit(
          () =>
            prisma.workspace.findUniqueOrThrow({
              where: { id: bot.workspaceId },
              select: { organizationId: true },
            }),
          "high",
        )
  ).then((workspace) => ({
    userId,
    workspaceId: bot.workspaceId,
    ...workspace,
  }));

  // The slowest of these ends the wait: marks show which one ran past production.
  const calendarRead = readOverviewCalendar(
    strategiesRead,
    fileViewer,
    approvedCalendar,
    limit,
  );
  const commercialsRead = fileViewer.then((viewer) =>
    limit(() =>
      listCmoCommercials({
        projectId: cuso.projectId,
        ...viewer,
        mayRetry: isOrganizationOwnerOrAdmin(found.memberRole),
        ...options,
      }),
    ),
  );
  void channelsRead.then(mark("channelsMs"), () => {});
  void calendarRead.then(mark("calendarMs"), () => {});
  void commercialsRead.then(mark("commercialsMs"), () => {});

  const [channels, calendar, commercials, calendarRevision, production] =
    await Promise.all([
      channelsRead,
      calendarRead,
      commercialsRead,
      calendarRevisionRead,
      Promise.all([
        productionService,
        approvedCalendar,
        channelsRead,
        subscribedRead,
        billingRead,
      ])
        .then(
          ([
            { readCmoProduction },
            loadedCalendar,
            loadedChannels,
            loadedSubscribed,
            loadedBilling,
          ]) =>
            readCmoProduction(cuso, {
              connected: new Set(
                loadedChannels
                  .filter((channel) => channel.status === "ACTIVE")
                  .map((channel) => channel.provider.toLowerCase()),
              ),
              subscribed: loadedSubscribed,
              level: loadedBilling.level,
              videoSettings,
              readMediaJobs: (versionId) =>
                limit(
                  () =>
                    listCmoMediaJobs(cuso.projectId, versionId, {
                      includePrompts: false,
                    }),
                  "high",
                ),
              now,
              calendar: loadedCalendar,
            }),
        )
        .then((read) => {
          mark("productionMs")();
          return read;
        }),
    ]);
  mark("readMs")();

  const {
    approved,
    newest,
    strategy,
    running,
    strategyVersions,
    media,
    posts,
  } = calendar;
  const windowedStrategy = windowPlan(strategy, options.from, options.to);
  const distinctApproved =
    approved && approved.id !== newest?.id
      ? windowPlan(running, options.from, options.to)
      : null;

  let filteredMedia = media;
  let filteredRevisions = Object.fromEntries(
    posts.map((post) => [post.entry.id, post.revision]),
  );
  let filteredMetrics = buildCmoPostMetrics(posts);
  let filteredHumanApprovals = humanApprovalsFromPosts(posts);
  let filteredHumanReviewRequests = humanReviewRequestsFromPosts(posts);
  if (options.from || options.to) {
    const visibleEntryIds = new Set<string>();
    for (const entry of windowedStrategy?.calendar ?? []) {
      visibleEntryIds.add(entry.id);
      if (entry.socialPostId) visibleEntryIds.add(entry.socialPostId);
    }
    for (const entry of distinctApproved?.calendar ?? []) {
      visibleEntryIds.add(entry.id);
      if (entry.socialPostId) visibleEntryIds.add(entry.socialPostId);
    }
    filteredMedia = media.filter((item) => visibleEntryIds.has(item.entryId));
    filteredRevisions = Object.fromEntries(
      Object.entries(filteredRevisions).filter(([id]) =>
        visibleEntryIds.has(id),
      ),
    );
    filteredMetrics = Object.fromEntries(
      Object.entries(filteredMetrics).filter(([id]) => visibleEntryIds.has(id)),
    );
    filteredHumanApprovals = Object.fromEntries(
      Object.entries(filteredHumanApprovals).filter(([id]) =>
        visibleEntryIds.has(id),
      ),
    );
    filteredHumanReviewRequests = Object.fromEntries(
      Object.entries(filteredHumanReviewRequests).filter(([id]) =>
        visibleEntryIds.has(id),
      ),
    );
  }

  const result: CmoCalendarResult = {
    strategy: cmoStrategyCadence(windowedStrategy, production.status.level),
    approvedStrategy: cmoStrategyCadence(
      distinctApproved,
      production.status.level,
    ),
    strategyShort: newest?.approvedAt
      ? null
      : cmoStrategyShortfall(bot.versionId, newest?.plan),
    strategyCalendarIncomplete: newest?.approvedAt
      ? false
      : cmoStrategyCalendarIncomplete(bot.versionId, newest?.plan),
    strategyVersion: strategyVersions[0] ?? null,
    strategyVersions,
    media: filteredMedia,
    commercials,
    postRevisions: filteredRevisions,
    postMetrics: filteredMetrics,
    humanApprovals: filteredHumanApprovals,
    humanReviewRequests: filteredHumanReviewRequests,
    production: production.status,
    upNext: cmoUpNext(
      running,
      now,
      channels
        .filter((channel) => channel.status === "ACTIVE")
        .map((channel) => channel.provider),
    ),
    calendarRevision,
  };
  mark("buildMs")();
  tryUseLiveLogger()?.set({
    cmoCalendarRead: {
      ...at,
      entries: strategy?.calendar.length ?? 0,
      posts: posts.length,
    },
  });
  return result;
}

/** Paginated report updates for chat and results views. */
export async function getCmoUpdates(
  target: CusoTarget,
  options: { limit?: number; before?: Date; beforeId?: string } = {},
): Promise<CmoUpdatesResult | null> {
  const { userId } = target;
  const found = await findCusoOverviewForMember(target);
  if (!found) return null;
  const { cuso, project, bot } = found;
  if (!bot.sharedRoomId) return null;

  const limitCount = Math.min(
    Math.max(options.limit ?? CMO_REPORTS_SHOWN, 1),
    60,
  );
  // Read updatesRevision strictly before listing reports so a concurrent write
  // never pairs stale updates with a newer token.
  const updatesRevision = await readCmoUpdatesRevision(cuso.sokoBotId);
  const fileViewer =
    bot.workspaceId === cuso.workspaceId
      ? Promise.resolve(project.workspace)
      : prisma.workspace.findUniqueOrThrow({
          where: { id: bot.workspaceId },
          select: { organizationId: true },
        });
  const [rows, workspace] = await Promise.all([
    listCmoReports(cuso.sokoBotId, limitCount + 1, prisma, {
      before: options.before,
      beforeId: options.beforeId,
    }),
    fileViewer,
  ]);
  const hasMore = rows.length > limitCount;
  const page = hasMore ? rows.slice(0, limitCount) : rows;
  const attachments = await cmoReportAttachments({
    reports: page,
    projectId: cuso.projectId,
    userId,
    workspaceId: bot.workspaceId,
    ...workspace,
  });
  const updates = page.map((update) => ({
    ...cmoReportForOwner(update),
    posts: attachments.get(update.id)?.posts ?? [],
    media: attachments.get(update.id)?.media ?? [],
  }));
  const last = page.at(-1);
  return {
    updates,
    nextCursor: hasMore && last ? last.at : null,
    nextCursorId: hasMore && last ? last.id : null,
    updatesRevision,
  };
}

/** Paginated handled social comments across all connected networks. */
export async function getCmoComments(
  target: CusoTarget,
  options: {
    limit?: number;
    cursor?: string;
    network?: string;
    status?: "replied" | "owner";
  } = {},
  now: Date = new Date(),
): Promise<CmoCommentsResult | null> {
  const found = await findCusoOverviewForMember(target);
  if (!found) return null;
  const { cuso, bot } = found;
  if (!bot.sharedRoomId) return null;
  return listHandledSocialComments(cuso.projectId, options, now);
}

/** On-demand onboarding brand research media (screenshots, sections, pictures, site index). */
export async function getCmoBrandMedia(
  target: CusoTarget,
): Promise<{ brandMedia: CmoBrandMedia | null } | null> {
  const found = await findCusoOverviewForMember(target);
  if (!found) return null;
  const { cuso } = found;
  const brandBrain = parseBrandBrain(cuso.brandBrain);
  const brandMedia = await cmoBrandMedia({
    projectId: cuso.projectId,
    websiteUrl: cuso.websiteUrl,
    brain: brandBrain,
  }).catch((error) => {
    recordCoreWarning(
      { operation: "cmo_brand_media", project: { id: cuso.projectId } },
      {
        message: "Could not read the brand media for CMO",
        why: "Blob storage did not answer",
        fix: "Try again once storage answers.",
        cause: error,
      },
    );
    return null;
  });
  return { brandMedia };
}

/** A Project's rhythms set its calendar clock. Before the first rhythm, use the hiring zone. */
async function overviewTimeZone(
  projectId: string,
  fallback: string,
): Promise<string> {
  if (typeof prisma.sokoBotSchedule?.findMany !== "function") return fallback;
  return (await planTimeZones([projectId])).get(projectId) ?? fallback;
}
