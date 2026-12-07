import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import {
  type CmoVideoSettings,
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
import { buildCreditsPayload } from "@/lib/credits/funding";
import {
  createNetworkScope,
  type NetworkDb,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isEvalCusoProject } from "@/lib/evals/eval-guard";
import { recordCoreWarning, runAsBackgroundWork } from "@/lib/evlog";
import type { CmoBrandMedia } from "@/schemas/cmo.schema";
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
import {
  type CmoLearningState,
  type Cuso,
  type CusoTarget,
  findCusoOverviewForMember,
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
import type { CmoProductionCalendar } from "@/services/cmo-production.service";
import {
  type CmoUpdateRecord,
  listCmoReports,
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
  listMarketingStrategyFiles,
  listMarketingStrategyPosts,
  type MarketingStrategyFilePiece,
  type MarketingStrategyVersion,
  parseMarketingPlan,
  planTimeZone,
  readOverviewMarketingStrategies,
  withMarketingFiles,
  withSocialPostCalendar,
} from "@/services/marketing-strategy.service";
import { madeTestCopy } from "@/services/project-test-copy";

/** Cuso's newest report cards CMO shows. */
const CMO_REPORTS_SHOWN = 60;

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

export interface CmoOverview {
  cuso: Cuso;
  onboardingStep: CmoOnboardingStep;
  /** The image or video attached to each calendar piece, viewable by URL. */
  media: CmoCalendarMedia[];
  /** Each month post's revision by post id, for an owner's edit of its words. */
  postRevisions: Record<string, number>;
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
  /** Owner preferences for talking and short videos (music, B-roll, defaults). */
  videoSettings: CmoVideoSettings;
  /** Cuso's newest version move, while this member has not closed its dialog. */
  upgrade: CmoUpgrade | null;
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
  const approvedCalendar = strategiesRead.then(({ approved }) => {
    if (!approved) return null;
    const timeZone =
      typeof prisma.sokoBotSchedule?.findMany === "function"
        ? limit(() => planTimeZone(approved.projectId), "high")
        : Promise.resolve("UTC");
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
    return {
      version: approved,
      contents,
    };
  });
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
  const [
    channels,
    adConnections,
    mailingListSize,
    measurement,
    comments,
    postGroups,
    calendar,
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
    upgrade,
  ] = await Promise.all([
    channelsRead,
    // An ad connection counts once an ad account is attached to it.
    limit(() =>
      prisma.projectAdAccount.findMany({
        where: { projectId: cuso.projectId, connection: { status: "active" } },
        select: { provider: true },
      }),
    ),
    limit(() => cmoMailingListSize(cuso)),
    limit(() =>
      listCmoMeasurement(
        cuso.sokoBotId,
        project.sitePlatform,
        project.testCopyOfProjectId,
      ),
    ),
    limit(() => recentHandledSocialComments(cuso.projectId, now)),
    limit(() =>
      prisma.socialPost.groupBy({
        by: ["status"],
        where: { projectId: cuso.projectId },
        _count: { _all: true },
      }),
    ),
    readOverviewCalendar(strategiesRead, fileViewer, approvedCalendar, limit),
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
      limit(() =>
        readCmoCreditUsage({
          projectId: cuso.projectId,
          sokoBotId: cuso.sokoBotId,
          tier: state.paid.subscribed ? state.paid.tier : null,
          periodStart: state.periodStart,
          now,
          scope: mainnetScope,
        }),
      ),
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
      limit(() => listCmoReports(cuso.sokoBotId, CMO_REPORTS_SHOWN)),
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
    Promise.all([productionService, approvedCalendar]).then(
      ([{ cmoHiredAt }, calendar]) =>
        limit(() =>
          cmoHiredAt(cuso.sokoBotId, calendar?.version.approvedAt ?? null),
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
      const learning = await limit(() => cmoLearningState(cuso));
      const work = await limit(() => cmoWork(cuso));
      return [learning, work, await limit(() => cmoActivity(cuso))] as const;
    })(),
    readOverviewBrand(cuso, project, brandBrain),
    schedulesRead,
    limit(() =>
      import("@/services/cmo-seo-audit.service").then(
        ({ cmoSeoAuditRoutine }) =>
          cmoSeoAuditRoutine(cuso, bot.ingestTimezone),
      ),
    ),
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
    postRevisions: Object.fromEntries(
      posts.map((post) => [post.entry.id, post.revision]),
    ),
    learning,
    work,
    activity,
    brandVisual,
    brandMedia,
    projectLogo: project.logo,
    presenterSet: Boolean(
      project.presenterFileId && project.presenterConsentAt,
    ),
    videoSettings,
    upgrade,
    routines,
    timeZone: bot.ingestTimezone,
    organizationSlug,
    projectName: project.name,
    roomId: bot.sharedRoomId,
    subscriptionActive: subscribed,
    viewerCanApprove,
    brandBrain,
    strategy,
    strategyShort: newest?.approvedAt
      ? null
      : cmoStrategyShortfall(bot.versionId, newest?.plan),
    strategyCalendarIncomplete: newest?.approvedAt
      ? false
      : cmoStrategyCalendarIncomplete(bot.versionId, newest?.plan),
    approvedStrategy: approved ? running : null,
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
      socialProviderWorkspace(organizationSlug, cuso.workspaceId)
        .tiktokEnabled === true,
    adProviders: [...new Set(adConnections.map((row) => row.provider))],
    measurement,
    production: production.status,
    mailingListSize,
    comments,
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
  const approved = calendar?.version ?? null;
  const posts = calendar?.posts ?? [];
  const files =
    calendar?.files ?? new Map<string, MarketingStrategyFilePiece>();
  const planOf = (version: typeof newest) => {
    const plan = withoutSkippedPieces(parseMarketingPlan(version?.plan));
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
) {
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
      authorName: string;
      text: string;
      reply: string | null;
      note: string | null;
      handledAt: Date | null;
      publishedUrl: string | null;
    }>
  >`
    SELECT
      sc."id",
      sc."provider",
      sc."status"::text AS "status",
      sc."authorName",
      sc."text",
      sc."reply",
      sc."note",
      sc."handledAt",
      sp."publishedUrl"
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
    text: row.text.slice(0, 280),
    reply: row.reply,
    note: row.note,
    handledAt: (row.handledAt ?? now).toISOString(),
    postUrl: row.publishedUrl,
  }));
}
