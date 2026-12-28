import { type MarketingStrategy, Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  type BrandBrain,
  CMO_PRODUCTION_TURN_PREFIX,
  CMO_STRATEGY_EXAMPLES,
  type CmoBrandAnswer,
  type CmoBrandQuestion,
  type CmoBrandSectionKey,
  type CmoCalendarEntry,
  type CmoPlanQuestion,
  type CmoStrategySave,
  type CmoStrategySavePart,
  cmoReadsOnDemand,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  marketingStrategyPlanSchema,
  networkAudiences,
} from "@sokosumi/soko-bot";
import {
  CMO_COMMERCIAL_CALENDAR_PREFIX,
  cmoNonStandardPillarProblems,
  extractCmoResearchIds,
  isCmoChannelFormat,
  isCmoOwnerConfirmedChannel,
  isCmoShortVideoFormat,
  isCmoTalkingFormat,
  META_ADS_OFFERED,
  stripCmoInternalIds,
} from "@sokosumi/utils";
import { isProjectSocialProvider } from "@/config/social-providers";
import {
  cleanCmoFormatChange,
  cmoSlideLimitProblem,
} from "@/helpers/cmo-post-plan";
import { badRequest, unprocessableEntity } from "@/helpers/error";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { jsonInput } from "@/helpers/prisma-json";
import {
  changesPlan,
  keepAnswers,
  sameQuestion,
} from "@/helpers/question-answers";
import { readChannelReviews } from "@/lib/cmo-channel-reviews";
import { CMO_RECOVERY_TURN_PREFIX } from "@/lib/cuso-email/recovery";
import {
  createNetworkScope,
  type NetworkDb,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isEvalCusoProject } from "@/lib/evals/eval-guard";
import { emitCoreWarning } from "@/lib/evlog";
import {
  posesAsCustomerTestimonial,
  TALKING_VIDEO_TESTIMONIAL_MESSAGE,
} from "@/lib/image-studio/talking-video";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { type PresetRoute } from "@/lib/soko-bot/classifier";
import {
  answerBrandBrainQuestion,
  brandBrainCorrections,
  brandBrainOpenFixes,
  parseBrandBrain,
  requestBrandBrainFix,
  withdrawBrandBrainFix,
} from "@/services/brand-brain.service";
import {
  managedMonthlyBudget,
  metaBudgetStamp,
  withMetaBudget,
} from "@/services/cmo-ad-budget.service";
import { isCmoProjectUnpaid } from "@/services/cmo-billing.service";
import {
  cmoApplyLogOf,
  hasOpenCmoApply,
} from "@/services/cmo-change-apply.service";
import {
  CmoConflictError,
  CmoForbiddenError,
  CmoNotFoundError,
  type Cuso,
  type CusoTarget,
  cmoRunnerUserId,
  findCusoForBot,
  findCusoOverviewForMember,
  lastCmoAdminRestartAt,
  ONBOARDING_TURN_PREFIX,
  requireCuso,
  startCmoProduction,
  startCmoTurn,
} from "@/services/cmo-cuso.service";
import { PILLAR_MIX } from "@/services/cmo-editorial-context";
import {
  cmoIndustryBeforePlan,
  cmoIndustryPillarProblems,
} from "@/services/cmo-industry.service";
import {
  cmoPictureStyleProblem,
  cmoPieceIsTalking,
  cmoPieceNeedsMedia,
  cmoPieceTakesStyle,
  cmoSceneVisualProblem,
  cmoVisualKey,
  hasLiveCmoMediaJob,
} from "@/services/cmo-media-maker.service";
import {
  CMO_MAX_VIDEOS_PER_MONTH,
  cmoCalendarWeeks,
  cmoFitMonthToCalendar,
  cmoFollowCadenceChange,
  cmoLanguageProblem,
  cmoMonthShortfall,
  cmoPillarFactProblems,
  cmoPillarFacts,
  cmoPlanRulesBrokenSince,
  cmoPromiseGaps,
  cmoShowsExamples,
  cmoStrategyRules,
  cmoWeekGaps,
  cmoWithOwnerPace,
  type PlanReviewOptions,
} from "@/services/cmo-plan-review.service";
import { getCmoVideoSettings } from "@/services/cmo-presenter.service";
import {
  cmoSiteFacts,
  readCmoSitePages,
} from "@/services/cmo-site-pages.service";
import { cusoDrive } from "@/services/cuso-project-files.service";
import {
  approvedMarketingStrategy,
  CMO_STRATEGY_BRIEF_MARK,
  cmoAlsoOnProblem,
  cmoChangeKind,
  cmoStrategyStepTurn,
  cmoStrategyStepTurnId,
  cusoPostsVideoShapes,
  isMarketingFilePiece,
  listMarketingStrategyPosts,
  mayApproveMarketingStrategy,
  newestMarketingStrategy,
  parseMarketingPlan,
  parseSocialPostPlanning,
  planEntryFormat,
  planMarketingStrategyPosts,
  STRATEGY_TURN_PREFIX,
  sameTitle,
  withSocialPostCalendar,
} from "@/services/marketing-strategy.service";
import {
  readMarketingPieceText,
  writeMarketingStrategyFiles,
} from "@/services/marketing-strategy-files.service";
import { requireLockedOpenProject } from "@/services/project-social-connections.service";
import { referenceLibraryAvailable } from "@/services/reference-library.service";
import { recordSokoBotCheckUsage } from "@/services/soko-bot-billing.service";
import {
  settledTurnStatus,
  TURN_ROW_SELECT,
} from "@/services/soko-bot-turn-progress.service";

/**
 * No sandbox on the strategy turn: it plans from the Brand Brain it already
 * has. It writes no drafts or Social posts; once the owner approves and pays,
 * production makes the whole month (cmo-production.service).
 */
const CMO_STRATEGY_ROUTE: PresetRoute = {
  route: "MANAGE_WORK",
  writeScope: "WORK",
  reason: "CMO strategy: plan the next four weeks.",
};

/**
 * Cuso's rhythms and the month's production carry out the approved version;
 * every other turn (a chat, a requested rewrite) works on the newest one.
 */
export function cmoTurnExecutesPlan(turn: {
  source: string;
  clientTurnId: string | null;
}): boolean {
  return (
    turn.source === "SCHEDULE" ||
    (turn.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX) ?? false)
  );
}

/**
 * Extracts the approval timestamp (ms) embedded in a CMO production turn's
 * `clientTurnId` (`cmo:production:<sokoBotId>:<approvedAtMs>:...`), or
 * `undefined` if not a version-stamped production turn.
 */
export function parseCmoProductionTurnApprovedAtMs(
  clientTurnId: string | null | undefined,
  sokoBotId: string,
): number | undefined {
  if (!clientTurnId) return undefined;
  const prefix = `${CMO_PRODUCTION_TURN_PREFIX}${sokoBotId}:`;
  if (!clientTurnId.startsWith(prefix)) return undefined;
  const raw = clientTurnId.slice(prefix.length).split(":")[0];
  if (!raw || !/^\d{10,}$/.test(raw)) return undefined;
  const ms = Number(raw);
  return Number.isSafeInteger(ms) ? ms : undefined;
}

/**
 * The version a turn reads and builds on: while it executes, the approved
 * one (executing rhythms and production never run without one, so only the
 * approval reminder falls back to the waiting draft); otherwise the newest.
 */
export async function cmoWorkingStrategy(
  projectId: string,
  executing: boolean,
  db: Prisma.TransactionClient = prisma,
): Promise<MarketingStrategy | null> {
  return (
    (executing ? await approvedMarketingStrategy(projectId, db) : null) ??
    (await newestMarketingStrategy(projectId, db))
  );
}

/** Resolves a specific strategy version strictly within the authorized Project. */
export async function cmoStrategyVersionForProject(
  projectId: string,
  versionId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<MarketingStrategy | null> {
  return db.marketingStrategy.findFirst({
    where: { id: versionId, projectId },
  });
}

const DAY_MS = 86_400_000;

/** The four weeks a new plan covers: tomorrow through 27 days later. */
export function planWindow(now: Date = new Date()): {
  start: string;
  end: string;
} {
  const day = (offset: number) =>
    new Date(now.getTime() + offset * DAY_MS).toISOString().slice(0, 10);
  return { start: day(1), end: day(28) };
}

/**
 * The owner's monthly ad budget: stored on the plan as theirs, then Cuso
 * plans the ads (and what they should bring) around exactly that amount.
 * Zero turns paid ads off.
 */
export async function setCmoAdBudget(
  input: CusoTarget & {
    monthly: number;
    /** Ignored: the managed budget is always US dollars. */
    currency?: string;
  },
  known?: Cuso,
): Promise<{ turnId: string | null; queued: boolean }> {
  const cuso = known ?? (await requireCuso(input));
  const newest = await newestMarketingStrategy(cuso.projectId);
  const strategy = parseMarketingPlan(newest?.plan);
  if (!newest || !strategy) {
    throw new CmoConflictError("Cuso has not written the strategy yet");
  }
  // Fully managed ads bill in US dollars. The owner's own Meta ad account
  // has a budget of its own, in its currency (setCmoMetaAdBudget).
  const currency = "USD";
  // A no to ads the plan already leaves out changes nothing to re-plan:
  // only the answer is kept, on the same version (approved or not).
  if (input.monthly === 0 && strategy.ads && strategy.ads.monthly === 0) {
    await prisma.marketingStrategy.update({
      where: { id: newest.id },
      data: {
        plan: jsonInput({
          ...strategy,
          ads: { ...strategy.ads, setByOwner: true },
        }),
      },
    });
    return { turnId: null, queued: false };
  }
  // Busy writing or changing the strategy: the budget waits on the Project,
  // and Cuso plans it as soon as that turn ends (afterCmoTurn).
  const budget = { monthly: input.monthly, currency, userId: input.userId };
  // An approved budget from before the split, in the Meta account's
  // currency, is that account's budget already (metaMonthlyBudget). It is
  // written to the account, rounded down, before US dollars replace it on
  // the plan: what the account may spend stays what the owner approved. A
  // draft's amount is never copied.
  const approvedAds = parseMarketingPlan(
    (await approvedMarketingStrategy(cuso.projectId))?.plan,
  )?.ads;
  if (
    approvedAds &&
    approvedAds.monthly > 0 &&
    approvedAds.currency.toUpperCase() !== "USD"
  ) {
    await prisma.projectAdAccount.updateMany({
      where: {
        projectId: cuso.projectId,
        provider: "meta_ads",
        currency: { equals: approvedAds.currency, mode: "insensitive" },
        monthlyBudget: null,
      },
      data: {
        monthlyBudget: new Prisma.Decimal(approvedAds.monthly)
          .toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN)
          .toNumber(),
      },
    });
  }
  const meta = await metaBudgetStamp(cuso.projectId);
  if (await strategyTurnRunning(cuso.sokoBotId)) {
    await prisma.project.update({
      where: { id: cuso.projectId },
      data: { cmoPendingAdBudget: budget },
    });
    return { turnId: null, queued: true };
  }
  const started = await requestStrategyForCuso(cuso, {
    userId: input.userId,
    patch: true,
    note:
      input.monthly > 0
        ? `My budget for fully managed Google ads is ${currency} ${input.monthly} a month. Plan the Google ads around exactly that amount and say what it should bring.`
        : meta
          ? "I don't want to spend on fully managed Google ads this month. Leave Google ads out. The budget of my own Meta ad account stays as it is."
          : "I don't want to spend on ads this month. Leave paid ads out and make the strategy work without them.",
  });
  if (cuso.pendingAdBudget) {
    await prisma.project.update({
      where: { id: cuso.projectId },
      data: { cmoPendingAdBudget: Prisma.DbNull },
    });
  }
  // The owner's budget is the version Cuso's patch completes: his turn's
  // saves update it, so a budget writes one version.
  // shortcut: a turn that saves before this create adds a second version;
  // its first save takes a model call, so upgrade only if that ever shows.
  await prisma.marketingStrategy.create({
    data: {
      projectId: cuso.projectId,
      authorUserId: input.userId,
      authorTurnId: started.turnId,
      plan: jsonInput(
        withoutUnpaidAds({
          ...strategy,
          // This version is the budget's patch: nothing struck through yet.
          changes: [],
          patched: [],
          applyLog: undefined,
          ads: {
            expect: "Cuso is updating what this brings.",
            without: "The strategy runs on posts, search and email alone.",
            ...strategy.ads,
            monthly: input.monthly,
            currency,
            meta,
            setByOwner: true,
          },
        }),
      ),
    },
  });
  return { turnId: started.turnId, queued: false };
}

/** Plans the ad budget the owner set while Cuso was busy, now that he is free. */
async function startQueuedAdBudget(
  cuso: Cuso,
): Promise<{ turnId: string } | null> {
  const budget = cuso.pendingAdBudget;
  if (!budget) return null;
  // A budget queued before the split in another currency was never a US
  // dollar amount: it is dropped, and the owner sets the budget again.
  if (budget.currency.toUpperCase() !== "USD") {
    await prisma.project.update({
      where: { id: cuso.projectId },
      data: { cmoPendingAdBudget: Prisma.DbNull },
    });
    return null;
  }
  const started = await setCmoAdBudget(
    { projectId: cuso.projectId, ...budget },
    cuso,
  );
  return started.turnId ? { turnId: started.turnId } : null;
}

/**
 * A plan with no ad budget has no ad pieces: a $0 budget can never start
 * one. A patch can only replace entries, so Cuso's "leave the ads out" once
 * kept one; Core skips them itself.
 * Google ads run on the managed budget, Meta ads on the Meta account's own.
 */
export function withoutUnpaidAds<T extends MarketingStrategyPlan>(plan: T): T {
  if (!plan.ads) return plan;
  const unpaid = new Set<string>();
  if (managedMonthlyBudget(plan) <= 0) unpaid.add("google_ads");
  if (!hasMetaBudget(plan)) unpaid.add("meta_ads");
  if (unpaid.size === 0) return plan;
  return {
    ...plan,
    calendar: plan.calendar.map((entry) =>
      unpaid.has(entry.channel) && entry.status !== "skipped"
        ? { ...entry, status: "skipped" as const }
        : entry,
    ),
  };
}

const AD_CHANNELS = new Set(["google_ads", "meta_ads"]);

/** The owner gave their own Meta ad account a budget (stamped by Core). */
function hasMetaBudget(plan: Pick<MarketingStrategyPlan, "ads">): boolean {
  return (plan.ads?.meta?.monthly ?? 0) > 0;
}

/** Whether the Cuso's strategy skill makes ads the owner's Yes or No (cmo-v5). */
async function asksBeforeAds(
  sokoBotId: string,
  db: Prisma.TransactionClient,
): Promise<boolean> {
  const bot = await db.sokoBot.findUnique({
    where: { id: sokoBotId },
    select: { versionId: true },
  });
  return (
    bot?.versionId != null &&
    cmoStrategyRules(getSokoBotVersion(bot.versionId).skills).everyNetwork ===
      true
  );
}

/**
 * A strategy without the owner's Yes to ads holds none: no ads channel, no
 * ad piece, nothing about ads in the funnel. An amount Cuso set himself
 * becomes his suggestion. The review asks Cuso for this, but a long month
 * once ended with ads planned after its review rounds ran out.
 *
 * When patching an already-approved strategy that already carried paid ads,
 * unrelated edits without a fresh owner Yes keep only the approved ad
 * destinations and never raise the approved budget or change its currency.
 */
export function withoutUnaskedAds<T extends MarketingStrategyPlan>(
  plan: T,
  options: {
    approvedBase?: MarketingStrategyPlan | null;
    freshlyAuthorized?: boolean;
  } = {},
): T {
  const ads = plan.ads;
  const authorized = options.freshlyAuthorized ?? Boolean(ads?.setByOwner);
  // Meta ads the owner pays for from their own Meta budget are theirs
  // already: the Yes this waits for is about the managed budget.
  const metaPaid = hasMetaBudget(plan);
  // That Yes pays for Google alone: Meta ads with no Meta budget go.
  if (authorized && ads && ads.monthly > 0)
    return metaPaid
      ? plan
      : withoutAdChannels(
          plan,
          (channel) => channel.toLowerCase() === "meta_ads",
        );
  const isAd = (channel: string) => {
    const key = channel.toLowerCase();
    return AD_CHANNELS.has(key) && !(metaPaid && key === "meta_ads");
  };
  const approvedBase = options.approvedBase;
  if (
    approvedBase?.ads &&
    approvedBase.ads.monthly > 0 &&
    ads &&
    ads.monthly > 0
  ) {
    const approvedAdChannels = new Set(
      approvedBase.channels
        .map((channel) => channel.channel.toLowerCase())
        .filter((channel) => isAd(channel)),
    );
    const isUnapprovedAd = (channel: string) =>
      isAd(channel) && !approvedAdChannels.has(channel.toLowerCase());
    const channels = plan.channels.filter(
      (channel) => !isUnapprovedAd(channel.channel),
    );
    const keepsApprovedAds =
      approvedAdChannels.size === 0 ||
      channels.some((channel) => isAd(channel.channel));
    if (keepsApprovedAds) {
      return {
        ...plan,
        ads: {
          ...ads,
          monthly: Math.min(ads.monthly, approvedBase.ads.monthly),
          currency: approvedBase.ads.currency,
        },
        channels,
        calendar: plan.calendar.map((entry) =>
          isUnapprovedAd(entry.channel) && entry.status !== "skipped"
            ? { ...entry, status: "skipped" as const }
            : entry,
        ),
        funnel: plan.funnel.map((stage) => ({
          ...stage,
          channels: stage.channels.filter(
            (channel) => !isUnapprovedAd(channel),
          ),
          plays: stage.plays.filter((play) => !isUnapprovedAd(play.channel)),
        })),
      };
    }
  }
  const firstAd = plan.channels.find((channel) => isAd(channel.channel));
  const suggest =
    ads?.suggest ??
    (ads && ads.monthly > 0 && firstAd
      ? { channel: firstAd.channel.toLowerCase(), monthly: ads.monthly }
      : undefined);
  return {
    ...plan,
    ...(ads
      ? {
          ads: {
            ...ads,
            monthly: 0,
            ...(suggest !== undefined ? { suggest } : {}),
          },
        }
      : {}),
    ...withoutAdChannels(
      { channels: plan.channels, calendar: plan.calendar, funnel: plan.funnel },
      isAd,
    ),
  };
}

function metaAdEntryIds(
  plan: Pick<MarketingStrategyPlan, "calendar"> | null | undefined,
): Set<string> {
  return new Set(
    plan?.calendar
      .filter((entry) => entry.channel === "meta_ads")
      .map((entry) => entry.id),
  );
}

/**
 * While Meta ads are not offered, a save adds none. What was already planned
 * stays as it is.
 */
function withoutNewMetaAds<T extends MarketingStrategyPlan>(
  plan: T,
  before: MarketingStrategyPlan | null | undefined,
): T {
  const known = metaAdEntryIds(before);
  const calendar = plan.calendar.filter(
    (entry) => entry.channel !== "meta_ads" || known.has(entry.id),
  );
  // A proposal is an offer whenever it was made.
  const offered = {
    ...plan,
    calendar,
    proposals: plan.proposals?.filter((item) => item.channel !== "meta_ads"),
  };
  if (before?.channels.some((channel) => channel.channel === "meta_ads"))
    return offered;
  const { suggest, ...ads } = plan.ads ?? {};
  return {
    ...offered,
    beforeAfter: plan.beforeAfter?.filter((row) => row.channel !== "meta_ads"),
    campaigns: plan.campaigns?.map((campaign) => ({
      ...campaign,
      channels: campaign.channels.filter((channel) => channel !== "meta_ads"),
    })),
    channels: plan.channels.filter((channel) => channel.channel !== "meta_ads"),
    funnel: plan.funnel.map((stage) => ({
      ...stage,
      channels: stage.channels.filter((channel) => channel !== "meta_ads"),
      plays: stage.plays.filter((play) => play.channel !== "meta_ads"),
    })),
    ...(suggest?.channel === "meta_ads" ? { ads: ads as T["ads"] } : {}),
  };
}

/** The plan with these ad channels gone from channels, calendar and funnel. */
function withoutAdChannels<
  T extends Pick<MarketingStrategyPlan, "channels" | "calendar" | "funnel">,
>(plan: T, isAd: (channel: string) => boolean): T {
  return {
    ...plan,
    channels: plan.channels.filter((channel) => !isAd(channel.channel)),
    calendar: plan.calendar.map((entry) =>
      isAd(entry.channel) && entry.status !== "skipped"
        ? { ...entry, status: "skipped" as const }
        : entry,
    ),
    funnel: plan.funnel.map((stage) => ({
      ...stage,
      channels: stage.channels.filter((channel) => !isAd(channel)),
      plays: stage.plays.filter((play) => !isAd(play.channel)),
    })),
  };
}

/** Cuso's newest strategy turn since any admin in-place restart, whatever its state. */
async function newestStrategyTurn(sokoBotId: string) {
  const restartAt = await lastCmoAdminRestartAt(sokoBotId);
  return prisma.sokoBotTurn.findFirst({
    where: {
      sokoBotId,
      clientTurnId: { startsWith: STRATEGY_TURN_PREFIX },
      ...(restartAt ? { createdAt: { gte: restartAt } } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: TURN_ROW_SELECT,
  });
}

/** The strategy turn still running, if any. */
async function strategyTurnRunning(sokoBotId: string) {
  const turn = await newestStrategyTurn(sokoBotId);
  return turn && (await settledTurnStatus(turn)) === "running" ? turn : null;
}

/**
 * Asks Cuso for a new one-month strategy: he writes a new version, which an
 * owner or admin approves; the approved one keeps running until then. With
 * `patch`, the note changes only the entries it touches (a no, the pace, an
 * ad budget) in a short turn. While a plan is being written, asking again
 * returns that turn ("Looks like us" starts nothing), and a change or patch
 * is refused (the screen holds it until the plan lands).
 */
export async function requestCmoStrategy(
  input: CusoTarget & {
    note?: string;
    siteLanguage?: string;
    patch?: boolean;
  },
): Promise<{ turnId: string }> {
  return requestStrategyForCuso(await requireCuso(input), input);
}

/**
 * The guard every plan request goes through, the ad budget's and the plan
 * answers' too: a change waits until the plan being written lands.
 */
async function requestStrategyForCuso(
  cuso: Cuso,
  input: {
    userId: string;
    note?: string;
    siteLanguage?: string;
    patch?: boolean;
  },
): Promise<{ turnId: string }> {
  const writing = await strategyTurnRunning(cuso.sokoBotId);
  if (writing) {
    // A fix or patch is a short turn: a change waits for it to land. A plain
    // ask gets it back, since the first plan starts once it ends.
    if (cmoChangeKind(writing.clientTurnId) !== null && input.note) {
      throw new CmoConflictError("Cuso is finishing a change");
    }
    if (input.note) {
      throw new CmoConflictError("Cuso is still writing the strategy");
    }
    return { turnId: writing.id };
  }
  return startCmoStrategy(
    cuso,
    input.userId,
    input.note ? { note: input.note, patch: input.patch ?? false } : null,
    input.siteLanguage,
  );
}

/**
 * A new strategy for a Cuso whose Project never paid goes back to hiring:
 * his approved strategy only led to Subscribe, and from approval an unpaid
 * Cuso is paused (ADR 0068), so NMKR's "Write a new strategy" (2026-11-23)
 * was refused. Un-approving it brings back free hiring; the new version's
 * approval cancels the old one's posts that have not gone out, as before.
 * Returns what was un-approved, so a turn that does not start restores it.
 */
async function reopenUnpaidStrategy(
  cuso: Cuso,
  userId: string,
): Promise<
  { id: string; approvedAt: Date; approvedByUserId: string | null }[]
> {
  const approved = (
    await prisma.marketingStrategy.findMany({
      where: { projectId: cuso.projectId, approvedAt: { not: null } },
      select: { id: true, approvedAt: true, approvedByUserId: true },
    })
  ).flatMap(({ id, approvedAt, approvedByUserId }) =>
    approvedAt ? [{ id, approvedAt, approvedByUserId }] : [],
  );
  if (
    approved.length === 0 ||
    (await isEvalCusoProject(cuso.projectId)) ||
    !(await isCmoProjectUnpaid(cuso.projectId))
  )
    return [];
  const project = await prisma.project.findFirst({
    where: { id: cuso.projectId },
    select: {
      workspace: { select: { id: true, userId: true, organizationId: true } },
    },
  });
  if (
    !project?.workspace ||
    !(await mayApproveMarketingStrategy(
      userId,
      project.workspace,
      prisma,
      cuso.projectId,
    ))
  ) {
    throw new CmoForbiddenError(
      "Only an owner or admin can reopen an approved strategy",
    );
  }
  await prisma.marketingStrategy.updateMany({
    where: { projectId: cuso.projectId, approvedAt: { not: null } },
    data: { approvedAt: null, approvedByUserId: null },
  });
  return approved;
}

async function restoreApproval(
  versions: readonly {
    id: string;
    approvedAt: Date;
    approvedByUserId: string | null;
  }[],
): Promise<void> {
  for (const version of versions)
    await prisma.marketingStrategy
      .update({
        where: { id: version.id },
        data: {
          approvedAt: version.approvedAt,
          approvedByUserId: version.approvedByUserId,
        },
      })
      .catch(() => undefined);
}

/**
 * The first plan starts once the research turn ends with the essentials
 * saved, not when the founder confirms the brand: the founder reads the
 * Brand Brain while Cuso writes. Core runs one turn per bot at a time, so it
 * cannot start while the research turn that saved them still runs. Starts
 * nothing once a plan was started or written; null when nothing started.
 */
export async function startCmoPlanAfterResearch(
  input: {
    sokoBotId: string;
    /** Who asked for the research; Cuso's runner when they are gone. */
    userId: string | null;
  },
  known?: Cuso,
): Promise<{ turnId: string } | null> {
  const cuso = known ?? (await findCusoForBot(input.sokoBotId));
  if (!cuso || !parseBrandBrain(cuso.brandBrain)) return null;
  // An eval lane's research case ends here; its strategy cases ask for
  // their own plan, so one started now would only cost and race them.
  if (await isEvalCusoProject(cuso.projectId)) return null;
  const [turn, version] = await Promise.all([
    newestStrategyTurn(cuso.sokoBotId),
    newestMarketingStrategy(cuso.projectId),
  ]);
  // A fix that ran first is no plan; a plan already started is.
  if (version || (turn && cmoChangeKind(turn.clientTurnId) === null))
    return null;
  const userId = input.userId ?? (await cmoRunnerUserId(cuso));
  if (!userId) return null;
  return startCmoStrategy(cuso, userId, null);
}

/**
 * The owner's words a turn carries: their chat message, or the request a
 * strategy change was started with. Null for Cuso's own runs.
 */
/**
 * Whether a bot turn worked from an organized context (cmo-v23) without the
 * calendar window a strategy turn sees: its whole-calendar save then keeps
 * every entry it did not send, since it may never have read them.
 */
export async function cmoTurnSawNoCalendar(turnId: string): Promise<boolean> {
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: { versionId: true, clientTurnId: true, source: true },
  });
  if (!turn || !cmoReadsOnDemand(getSokoBotVersion(turn.versionId).skills))
    return false;
  return (
    !turn.clientTurnId.startsWith(STRATEGY_TURN_PREFIX) &&
    !(await isMonthlyStrategyRhythm(turn))
  );
}

// Schedules are Mainnet's: CMO, rhythms and evals read Mainnet's schedule tables.
function mainnetSchedules(): NetworkDb {
  const scope = createNetworkScope("mainnet");
  return sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
}

async function isMonthlyStrategyRhythm(turn: {
  source: string;
  clientTurnId: string;
}): Promise<boolean> {
  if (turn.source !== "SCHEDULE") return false;
  const scheduleId = /^schedule:([0-9a-f-]{36}):/.exec(turn.clientTurnId)?.[1];
  if (!scheduleId) return false;
  const schedule = await mainnetSchedules().sokoBotSchedule.findUnique({
    where: { id: scheduleId },
    select: { systemKey: true },
  });
  return schedule?.systemKey === "cmo-monthly-strategy";
}

export async function cmoOwnerRequest(turnId: string): Promise<string | null> {
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: { userMessage: true, source: true },
  });
  const message = turn?.userMessage ?? "";
  const asked = message.match(/The owner asked: (.+)/)?.[1];
  if (asked) return asked;
  return turn?.source === "CHAT" && message ? message : null;
}

/**
 * Whether a turn writes a new month: a plan or finish turn, not a fix, a
 * patch or the owner's change. Its strategy starts over.
 */
async function writesNewMonth(turnId: string): Promise<boolean> {
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: { clientTurnId: true, userMessage: true },
  });
  return (
    turn?.clientTurnId?.startsWith(STRATEGY_TURN_PREFIX) === true &&
    cmoChangeKind(turn.clientTurnId) === null &&
    !turn.userMessage.includes("The owner asked: ")
  );
}

/**
 * cmo-v22: a new month's strategy holds example posts and Core writes its
 * calendar after payment. A change keeps the shape its version had, so a
 * month written before (every strategy before cmo-v22) keeps its own.
 */
async function withMonthShape(
  cuso: Cuso,
  stored: MarketingStrategyPlan,
  turnId: string,
): Promise<MarketingStrategyPlan> {
  const bot = await prisma.sokoBot.findUnique({
    where: { id: cuso.sokoBotId },
    select: { versionId: true },
  });
  if (!cmoStrategyRules(getSokoBotVersion(bot?.versionId).skills).examplesOnly)
    return stored;
  if (!(await writesNewMonth(turnId))) return stored;
  return { ...stored, monthWriter: { state: "examples", attempts: 0 } };
}

/**
 * Scoped post-apply production target recorded by a settled chat turn's
 * `write_strategy` (`cmo.strategy_step.ended` with `apply.applied === true`).
 * Returns `"none"` when no apply ran or all applied patches introduced zero
 * production entries; `"scoped"` with the union of affected entry IDs when
 * present; or `"unscoped"` for legacy events without `productionEntryIds`.
 */
async function cmoTurnAppliedProductionScope(
  turnId: string,
): Promise<
  | { kind: "none" }
  | { kind: "unscoped" }
  | { kind: "scoped"; entryIds: string[] }
> {
  const events = await prisma.sokoBotRuntimeEvent.findMany({
    where: { turnId, type: "cmo.strategy_step.ended" },
    select: { data: true },
  });
  let sawApplied = false;
  let sawUnscoped = false;
  const entryIds = new Set<string>();
  for (const event of events) {
    const data = event.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    if (!("state" in data) || data.state !== "saved") continue;
    if (!("apply" in data)) continue;
    const apply = data.apply;
    if (!apply || typeof apply !== "object" || Array.isArray(apply)) continue;
    if (!("applied" in apply) || apply.applied !== true) continue;
    sawApplied = true;
    if (
      "productionEntryIds" in apply &&
      Array.isArray(apply.productionEntryIds)
    ) {
      for (const id of apply.productionEntryIds) {
        if (typeof id === "string" && id.trim().length > 0) {
          entryIds.add(id);
        }
      }
    } else {
      sawUnscoped = true;
    }
  }
  if (!sawApplied) return { kind: "none" };
  if (sawUnscoped) return { kind: "unscoped" };
  if (entryIds.size === 0) return { kind: "none" };
  return { kind: "scoped", entryIds: [...entryIds] };
}

/**
 * Loads the entry-ID scope recorded on a finished `cmo:production:` turn's
 * `cmo.production.snapshot` event, or `undefined` for unscoped month runs.
 */
async function turnProductionScopeEntryIds(
  turnId: string,
): Promise<string[] | undefined> {
  const rows = await prisma.sokoBotRuntimeEvent.findMany({
    where: { turnId, type: "cmo.production.snapshot" },
    orderBy: [{ startIndex: "asc" }],
    select: { data: true },
  });
  for (const row of rows) {
    const data = row.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    if ("delta" in data && data.delta === true) continue;
    if ("entryIds" in data && Array.isArray(data.entryIds)) {
      return data.entryIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      );
    }
    return undefined;
  }
  return undefined;
}

/**
 * After any foreground turn of Cuso ends: the first plan when the research
 * (or a brand fix that ran before it) is in, otherwise the next brand fix
 * the owner asked for meanwhile. After a chat turn that auto-applied a
 * strategy edit, starts production only for entries the patch itself left
 * unmaterialized. After a production run, the month's next step (keeping any
 * entry-ID scope from that run).
 */
export async function afterCmoTurn(input: {
  sokoBotId: string;
  userId: string | null;
  clientTurnId: string | null;
  turnId?: string;
}): Promise<{ turnId: string } | null> {
  if (
    input.turnId &&
    input.clientTurnId?.startsWith(CMO_RECOVERY_TURN_PREFIX)
  ) {
    const { logUnwrittenRecoveryEmail } = await import(
      "@/services/cuso-email-asks.service"
    );
    await logUnwrittenRecoveryEmail(input.turnId, input.sokoBotId);
  }
  // A production run that ended moves the month on now, not at the next
  // ten-minute sync: NMKR's second run waited eight minutes for it.
  if (input.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX)) {
    const scopedEntryIds = input.turnId
      ? await turnProductionScopeEntryIds(input.turnId)
      : undefined;
    if (scopedEntryIds !== undefined) {
      if (scopedEntryIds.length > 0) {
        await startCmoProduction(input.sokoBotId, {
          onlyIfPending: true,
          onlyForEntryIds: scopedEntryIds,
        });
      }
    } else {
      await startCmoProduction(input.sokoBotId);
    }
    return null;
  }
  const cuso = await findCusoForBot(input.sokoBotId);
  if (!cuso) return null;
  const mayPlan =
    input.clientTurnId?.startsWith(ONBOARDING_TURN_PREFIX) ||
    cmoChangeKind(input.clientTurnId) === "fix";
  const next =
    (mayPlan ? await startCmoPlanAfterResearch(input, cuso) : null) ??
    (await startCmoMonthFinish(input, cuso)) ??
    (await startNextCmoChange(input, cuso)) ??
    (await startQueuedAdBudget(cuso).catch((error: unknown) => {
      emitCoreWarning(
        { operation: "cmo_queued_ad_budget", sokoBot: { id: cuso.sokoBotId } },
        {
          message: "Queued ad budget turn did not start after turn settled",
          why: "Starting the queued ad budget turn threw",
          fix: "The queued budget stays saved on the project and can be retried.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      return null;
    }));
  if (!next && input.clientTurnId?.startsWith(STRATEGY_TURN_PREFIX))
    await announceCmoStrategyReady(cuso);
  if (
    !next &&
    input.turnId &&
    !input.clientTurnId?.startsWith(ONBOARDING_TURN_PREFIX) &&
    !input.clientTurnId?.startsWith(STRATEGY_TURN_PREFIX)
  ) {
    // Deferred from withOwnerApply so production never races the active CHAT
    // turn and skips spawning any EVENT turn when the patch left zero newly
    // unmaterialized pieces (leaving untouched pre-existing entries alone).
    const productionScope = await cmoTurnAppliedProductionScope(input.turnId);
    if (productionScope.kind === "scoped") {
      await startCmoProduction(cuso.sokoBotId, {
        onlyIfPending: true,
        onlyForEntryIds: productionScope.entryIds,
      });
    } else if (productionScope.kind === "unscoped") {
      await startCmoProduction(cuso.sokoBotId, { onlyIfPending: true });
    }
  }
  return next;
}

/**
 * Strategy turns post nothing: entry.fyi's first round, still short of its
 * weeks, pinged the owner as if the plan were done. Once no turn follows,
 * Cuso says so once per saved version.
 */
async function announceCmoStrategyReady(cuso: Cuso): Promise<void> {
  const version = await newestMarketingStrategy(cuso.projectId);
  if (!version || version.approvedAt) return;
  const summary = parseMarketingPlan(version.plan)?.summary?.trim();
  const { postSokoBotOwnerNotice } = await import(
    "@/services/soko-bot-chat.service"
  );
  await postSokoBotOwnerNotice({
    sokoBotId: cuso.sokoBotId,
    content: summary
      ? `Your strategy is ready. ${summary}`
      : "Your strategy is ready.",
    key: `${readyNoticePrefix(version.id)}${version.updatedAt.getTime()}`,
  });
}

/** The ready notices of one version: one per saved state of it. */
function readyNoticePrefix(versionId: string): string {
  return `cmo-strategy-ready:${versionId}:`;
}

/**
 * Whether Cuso said in his room that this version is ready, after any of its
 * saves. The ask emails wait for it (SOKD-706), so a strategy still being
 * written is never asked about.
 */
export async function cmoStrategyAnnouncedReady(
  roomId: string,
  versionId: string,
): Promise<boolean> {
  const { sokoBotNoticeClientMessageId } = await import(
    "@/services/soko-bot-chat.service"
  );
  const notice = await prisma.chatRoomMessage.findFirst({
    where: {
      roomId,
      deletedAt: null,
      clientMessageId: {
        startsWith: sokoBotNoticeClientMessageId(readyNoticePrefix(versionId)),
      },
    },
    select: { id: true },
  });
  return notice !== null;
}

/** How far back the sync looks for a hiring strategy left short. */
const FINISH_RESUME_WINDOW_MS = 3 * 60 * 60_000;
/** A plan turn's follow-up normally starts within seconds of its end. */
const FINISH_RESUME_AFTER_MS = 2 * 60_000;

/**
 * Starts the follow-up a draft strategy's last plan turn should have had:
 * NMKR's fresh plan turn (2026-11-22 02:56 UTC) ended at one day of four
 * weeks and its finish turn threw on start, so the month stayed short with
 * nothing left to finish it. Called by the CMO production sync for each Cuso
 * whose plan turn ended in the last three hours; the round count and the
 * fit after the last one stay startCmoMonthFinish's.
 */
export async function resumeCmoMonthFinishes(
  now: Date = new Date(),
): Promise<number> {
  const turns = await prisma.sokoBotTurn.findMany({
    where: {
      clientTurnId: { startsWith: STRATEGY_TURN_PREFIX },
      createdAt: { gte: new Date(now.getTime() - FINISH_RESUME_WINDOW_MS) },
    },
    orderBy: { createdAt: "desc" },
    select: {
      ...TURN_ROW_SELECT,
      sokoBotId: true,
      requestedByUserId: true,
      updatedAt: true,
    },
  });
  const newest = new Map<string, (typeof turns)[number]>();
  for (const turn of turns)
    if (!newest.has(turn.sokoBotId)) newest.set(turn.sokoBotId, turn);
  let started = 0;
  for (const turn of newest.values()) {
    if (cmoChangeKind(turn.clientTurnId) !== null) continue;
    if (now.getTime() - turn.updatedAt.getTime() < FINISH_RESUME_AFTER_MS)
      continue;
    if ((await settledTurnStatus(turn)) === "running") continue;
    const cuso = await findCusoForBot(turn.sokoBotId);
    if (!cuso) continue;
    const resumed = await startCmoMonthFinish(
      { userId: turn.requestedByUserId, clientTurnId: turn.clientTurnId },
      cuso,
    ).catch(() => null);
    if (resumed) started += 1;
  }
  return started;
}

const FINISH_KIND = "finish";

/** Finish turns in a row after a plan turn, so a month that cannot be finished still ends. */
export const CMO_MONTH_FINISH_TURNS = 2;
/**
 * cmo-v14's top month is 504 pieces, and NMKR's first rewrite ended its plan
 * turn near a third of them: each finish turn adds a week or two, so a
 * channel-fit Cuso gets more of them.
 */
export const CMO_CHANNEL_FIT_FINISH_TURNS = 6;

/** How many finish turns came before this one in a row; -1 for a turn that is no plan. */
function finishRound(clientTurnId: string | null): number {
  if (!clientTurnId?.startsWith(STRATEGY_TURN_PREFIX)) return -1;
  if (cmoChangeKind(clientTurnId) !== null) return -1;
  // cmo-v25: Core's step checked the whole plan and repaired it already.
  if (cmoStrategyStepTurn(clientTurnId)) return -1;
  const parts = clientTurnId.split(":");
  return parts[3] === FINISH_KIND ? Number(parts[5] ?? 1) : 0;
}

/** The pillars of a plan that rest on too few Brand Brain facts (cmo-v20). */
async function cmoThinPillars(
  cuso: Cuso,
  plan: MarketingStrategyPlan,
  versionId: string,
  round: number,
  rules: PlanReviewOptions,
): Promise<string[]> {
  const nonStandard = cmoNonStandardPillarProblems(
    plan.pillars,
    plan.contentLanguage,
  );
  const brain = parseBrandBrain(cuso.brandBrain);
  const topics = rules.industryTopics
    ? await cmoIndustryPillarProblems(cuso.projectId, plan, brain).catch(
        () => null,
      )
    : null;
  if (topics) {
    await recordSokoBotCheckUsage({
      sokoBotId: cuso.sokoBotId,
      key: `cmo-pillars:${versionId}:${round}`,
      costUsd: topics.costUsd,
    });
    return [...nonStandard, ...topics.problems];
  }
  if (!brain) return nonStandard;
  const sitePages = await readCmoSitePages(cuso.projectId).catch(() => null);
  const counted = await cmoPillarFacts(
    plan,
    brain,
    undefined,
    cmoSiteFacts(sitePages?.pages ?? []),
  ).catch(() => null);
  if (!counted) return nonStandard;
  await recordSokoBotCheckUsage({
    sokoBotId: cuso.sokoBotId,
    key: `cmo-pillars:${versionId}:${round}`,
    costUsd: counted.costUsd,
  });
  return [...nonStandard, ...cmoPillarFactProblems(counted.pillars)];
}

/**
 * A weekly Cuso saves his month a week a call, and once ended his turn with
 * week one saved although the review asked for the rest: NMKR's month came
 * back with 20 posts. Another ended with four weeks at 16 pieces a week
 * against the pace's 43. A draft still short of its weeks, pace or cadences
 * (or the video its funnel promises) when a plan turn ends gets a short
 * turn that adds what is missing.
 */
async function startCmoMonthFinish(
  input: { userId: string | null; clientTurnId: string | null },
  cuso: Cuso,
): Promise<{ turnId: string } | null> {
  const round = finishRound(input.clientTurnId);
  // The last finish turn still reaches the fit below.
  if (round < 0) return null;
  const [bot, version] = await Promise.all([
    prisma.sokoBot.findUnique({
      where: { id: cuso.sokoBotId },
      select: { versionId: true },
    }),
    newestMarketingStrategy(cuso.projectId),
  ]);
  if (!bot?.versionId) return null;
  const rules = cmoStrategyRules(getSokoBotVersion(bot.versionId).skills);
  if (!rules.weekly) return null;
  const most = rules.channelFit
    ? CMO_CHANNEL_FIT_FINISH_TURNS
    : CMO_MONTH_FINISH_TURNS;
  const plan = version?.approvedAt ? null : parseMarketingPlan(version?.plan);
  if (!version || !plan) return null;
  const gaps = cmoPromiseGaps(plan, rules);
  // cmo-v20: once the month is in, a pillar that rests on too few facts
  // gets a turn of its own to merge or reframe it.
  const pillars =
    gaps.length === 0 && rules.pillarFacts && round < most
      ? await cmoThinPillars(cuso, plan, version.id, round, rules)
      : [];
  if (gaps.length === 0 && pillars.length === 0) return null;
  if (round >= most) {
    // The turns are spent: the strategy says what its calendar holds, so the
    // owner can always approve it.
    if (cmoMonthShortfall(plan, rules))
      await prisma.marketingStrategy.update({
        where: { id: version.id },
        data: { plan: jsonInput(cmoFitMonthToCalendar(plan)) },
      });
    return null;
  }
  const userId = input.userId ?? (await cmoRunnerUserId(cuso));
  if (!userId) return null;
  const weeks = cmoCalendarWeeks(plan.calendar);
  // Two weeks a turn keeps the titles short enough to read.
  const weekGaps = weeks >= 4 ? cmoWeekGaps(plan).slice(0, 2) : [];
  const last = plan.calendar
    .filter((entry) => entry.status !== "skipped")
    .map((entry) => entry.date)
    .sort()
    .at(-1);
  return startCmoTurn(cuso, userId, {
    clientTurnId: `${STRATEGY_TURN_PREFIX}${cuso.sokoBotId}:${FINISH_KIND}:${Date.now()}:${round + 1}`,
    personStarted: input.userId !== null,
    message: (pillars.length > 0
      ? [
          `Fix the pillars of ${cuso.businessName}'s marketing strategy:`,
          ...pillars.map((problem) => `- ${problem}`),
          PILLAR_MIX,
          "Name every pillar directly with a plain standard pillar name (Education, Product, Social Proof, Behind the Scenes, Inspiration, Entertainment, Community, Promotional in contentLanguage; never invented column titles), putting the buyer focus in why. Each pillar needs three independent facts. Keep reassurance as a supporting detail. Save the pillars whole with save_strategy part patch (their shares add up to 100), then move each calendar entry of a merged or reframed pillar to the pillar it now belongs to, also with part patch, at most 8 entries a call (each entry whole under its id). Change nothing else.",
        ]
      : weeks < 4
        ? [
            `Finish ${cuso.businessName}'s marketing strategy: its calendar covers ${weeks} of four weeks${last ? `, up to ${last}` : ""}.`,
            weeks === 0
              ? "Save week one with save_strategy part calendar, then each later week with part patch (only that week's entries, new ids)."
              : "Save each missing week with save_strategy part patch, one week a call (only that week's entries, new ids), until the calendar covers four weeks from its first day.",
            "Every week holds the pace's perWeek pieces at each channel's cadence and role, in the mix and pillar shares. Change nothing already saved.",
            ...(rules.channelFit
              ? [
                  "A short video is one entry on TikTok (format video), Instagram (format reel) or YouTube (format short) that lists the other two in alsoOn: it counts on all three networks, so seven such entries a day give TikTok, Reels and Shorts seven each.",
                ]
              : []),
          ]
        : weekGaps.length > 0
          ? [
              `Finish ${cuso.businessName}'s marketing strategy: some weeks hold fewer pieces than its cadences say. Fill these weeks now; the next turn takes any others.`,
              ...weekGaps.map(
                (week) =>
                  `- ${week.from} to ${week.to}: add ${week.missing.map((gap) => `${gap.count} on ${gap.channel}`).join(", ")}. Saved that week, so make each new piece say something else: ${week.titles.join(" · ") || "nothing yet"}.`,
              ),
              `These counts and titles are the whole of each week: you need nothing more from the calendar, and a new id never replaces a saved piece. Save each week with save_strategy part patch (only its new entries, new ids, dated inside the week), in the mix and pillar shares. Never lower the pace or a cadence, and do not ask the owner: the plan the owner buys decides how much of the month is made.${
                rules.channelFit
                  ? " A short video is one entry on TikTok (format video), Instagram (format reel) or YouTube (format short) that lists the other two in alsoOn: it counts on all three networks."
                  : ""
              } Change nothing already saved.`,
            ]
          : [
              `Finish ${cuso.businessName}'s marketing strategy: its calendar does not hold what the strategy promises.`,
              ...gaps.map((gap) => `- ${gap}`),
              `Add the missing pieces with save_strategy part patch, one week a call (only that week's new entries, new ids), until every week holds the pace's perWeek pieces and each channel its cadence, in the mix and pillar shares, and each video the funnel promises goes out where it says. Never lower the pace or a posting network's cadence to match: the plan the owner buys decides how much of the month is made. ${
                rules.channelFit
                  ? "A short video is one entry on TikTok (format video), Instagram (format reel) or YouTube (format short) that lists the other two in alsoOn: it counts on all three networks, so seven such entries a day give TikTok, Reels and Shorts seven each. To make room, you may turn a short video entry already saved into a shared one (part patch, same id, add alsoOn) and skip its duplicates on the other two networks (status skipped). The month keeps at most four talking videos."
                  : `The month keeps at most ${CMO_MAX_VIDEOS_PER_MONTH} videos: for a video network or a play that promises video, first add the network to the alsoOn of talking videos already planned (part patch, same id); YouTube or TikTok may take a cadence that matches those videos, and a play may drop the video in its words (part plan).`
              } Change nothing else already saved.`,
            ]
    )
      .concat([
        ...(rules.stageSpread
          ? [
              "Give each new entry the funnel step it serves in stage, and spread each network's pieces across the steps.",
            ]
          : []),
        "When a save is refused or names problems, fix them and save again.",
        "Then tell the owner in one sentence that the month is complete. The strategy card is your report: do not call report_update.",
      ])
      .join("\n"),
    route: CMO_STRATEGY_ROUTE,
  });
}

/**
 * The owner says one Brand Brain section is wrong. The fix is stored on the
 * section at once, so it is never lost, and a short turn rewrites that
 * section (and patches the plan it touches). While Cuso is busy the fix
 * waits, and starts when his turn ends.
 */
export async function fixCmoBrandSection(
  input: CusoTarget & { section: CmoBrandSectionKey; note: string },
): Promise<{ turnId: string } | { queued: true }> {
  const cuso = await requireCuso(input);
  const brandBrain = await requestBrandBrainFix(cuso.projectId, {
    section: input.section,
    note: input.note,
  });
  return startQueuedFix(cuso, input.userId, brandBrain);
}

/** Starts the fix just stored, unless Cuso is busy: then it waits for his turn to end. */
async function startQueuedFix(
  cuso: Cuso,
  userId: string,
  brandBrain: BrandBrain,
): Promise<{ turnId: string } | { queued: true }> {
  try {
    const started = await startNextCmoChange(
      { sokoBotId: cuso.sokoBotId, userId },
      { ...cuso, brandBrain },
    );
    return started ?? { queued: true };
  } catch (error) {
    // Out of credits is the owner's to see; a busy bot only means later.
    if (error instanceof CmoConflictError) throw error;
    return { queued: true };
  }
}

/**
 * The fix an answer asks for: every no, and every note whatever the answer.
 * hablalo.app answered "not sure" four times and wrote their rebrand and new
 * market beside it (2026-12-21); the month never mentioned either.
 */
function answerFix(question: CmoBrandQuestion): string | null {
  if (question.answer === "no")
    return `Not true: ${question.statement}${question.note ? ` True instead: ${question.note}` : ""}`;
  return question.note
    ? `Asked "${question.question}", the owner added: ${question.note}`
    : null;
}

/**
 * The owner answers one of Cuso's Brand Brain questions. The plan starts
 * when the research ends, so an answer usually lands while it is written or
 * after: a no or a note becomes a fix on its section, which Cuso makes (and
 * patches the plan for) once his current turn ends.
 */
export async function answerCmoBrandQuestion(
  input: CusoTarget & {
    questionId: string;
    answer: CmoBrandAnswer;
    note?: string;
  },
): Promise<void> {
  const cuso = await requireCuso(input);
  // The answer and its fix are one write: a no or a note always waits on
  // its section, so the next change picks it up.
  const fixed = await prisma.$transaction(async (tx) => {
    const { asked, answered } = await answerBrandBrainQuestion(
      cuso.projectId,
      input,
      tx,
    );
    // An earlier answer's fix goes, so a changed one never rewrites the section.
    const earlier = answerFix(asked);
    if (earlier) {
      await withdrawBrandBrainFix(
        cuso.projectId,
        { section: asked.section, note: earlier },
        tx,
      );
    }
    const fix = answerFix(answered);
    // The same answer tapped again, already in its section, asks nothing new.
    if (!fix || answered.corrected !== false) return null;
    return requestBrandBrainFix(
      cuso.projectId,
      { section: answered.section, note: fix, onQuestion: true },
      tx,
    );
  });
  if (!fixed) return;
  // A fix that cannot start now (no credits) runs when Cuso's next turn ends.
  await startQueuedFix(cuso, input.userId, fixed).catch((error: unknown) => {
    if (!(error instanceof CmoConflictError)) throw error;
  });
}

/**
 * Starts the fix turn for the Brand Brain sections the owner fixed, unless
 * Cuso is still writing. A fix turn that ended had its go at every fix asked
 * before it started, so it never loops on one it could not make.
 */
export async function startNextCmoChange(
  input: { sokoBotId: string; userId: string | null },
  known?: Cuso,
): Promise<{ turnId: string } | null> {
  const cuso = known ?? (await findCusoForBot(input.sokoBotId));
  const brain = parseBrandBrain(cuso?.brandBrain);
  if (!cuso || !brain) return null;
  const open = brandBrainOpenFixes(brain);
  if (open.length === 0) return null;
  const last = await newestStrategyTurn(cuso.sokoBotId);
  if (last && (await settledTurnStatus(last)) === "running") return null;
  // The last fix turn was sent every fix asked up to the time in its id.
  const sent =
    last && cmoChangeKind(last.clientTurnId) === "fix"
      ? Number(last.clientTurnId?.split(":").at(-1))
      : Number.NaN;
  if (open.every((fix) => Date.parse(fix.at) <= sent)) return null;
  const userId = input.userId ?? (await cmoRunnerUserId(cuso));
  if (!userId) return null;
  const newest = Math.max(...open.map((fix) => Date.parse(fix.at)));
  return startStrategyTurn(cuso, { userId, kind: "fix", sent: newest });
}

/**
 * Starts a draft's month over as a new version without its calendar, so a
 * fresh strategy turn writes every week; an approved month and an empty one
 * stay as they are.
 */
async function clearDraftCalendar(cuso: Cuso): Promise<void> {
  const draft = await newestMarketingStrategy(cuso.projectId);
  if (!draft || draft.approvedAt) return;
  const plan = parseMarketingPlan(draft.plan);
  if (!plan || plan.calendar.length === 0) return;
  await prisma.marketingStrategy.create({
    data: {
      projectId: cuso.projectId,
      authorSokoBotId: cuso.sokoBotId,
      plan: jsonInput({ ...plan, calendar: [], applyLog: undefined }),
    },
  });
}

async function startCmoStrategy(
  cuso: Cuso,
  userId: string,
  change: { note: string; patch: boolean } | null,
  /** The site's language when the caller knows it; detected otherwise. */
  siteLanguage?: string,
): Promise<{ turnId: string }> {
  // A new strategy over a draft starts from an empty month: NMKR's
  // "Write a new strategy" (2026-11-22) kept the draft's 296 pieces, and Cuso
  // only patched around them. The draft stays as the version before.
  let reopened: Awaited<ReturnType<typeof reopenUnpaidStrategy>> = [];
  if (!change) {
    // An unpaid hire's approved strategy goes back to being a draft first,
    // so the clear below starts the new one on a fresh version over it.
    reopened = await reopenUnpaidStrategy(cuso, userId);
    await clearDraftCalendar(cuso);
    // cmo-v21: the plan rests on the buyer's industry, researched first.
    await cmoIndustryBeforePlan(cuso);
  }
  try {
    return await startStrategyTurn(
      cuso,
      change
        ? change.patch
          ? { userId, kind: "patch", note: change.note }
          : { userId, kind: "plan", note: change.note }
        : { userId, kind: "plan", siteLanguage },
    );
  } catch (error) {
    // One turn per bot: a plan another request started first is this one;
    // a fix or patch is not.
    const writing = change ? null : await strategyTurnRunning(cuso.sokoBotId);
    if (writing && cmoChangeKind(writing.clientTurnId) === null)
      return { turnId: writing.id };
    await restoreApproval(reopened);
    throw error;
  }
}

/**
 * The patch a short turn saves: only the entries and plan fields it changes,
 * with the rules still kept.
 */
const PATCH_LINES = [
  "Change only the calendar entries and strategy fields this touches, and nothing else. Save them with save_strategy part patch: each entry you change goes whole under its id (a new id adds one, status skipped drops one); a strategy field you change goes whole; leave out every entry and field you keep, and they stay exactly as they are. The calendar must still hold at least 16 pieces whose approach and pillar shares are within 7 points of the mix and the pillars. List each difference in changes, in plain words.",
  "Do not write a new strategy, research again or touch the Brand Brain.",
];

/**
 * cmo-v8's patch: a correction reaches every field that rests on it. A no to
 * ballcaps once changed the goal and left caps in the funnel's plays and a
 * question.
 */
const CORRECTION_PATCH_LINES = [
  "What the owner says is true everywhere. Before you save, read every place the strategy states what it changes: the idea, summary, goals, focus, offer, each pillar and its why, each funnel stage's goal and plays, each question, ads.suggest, the campaigns, and each calendar entry's title, brief, why, story and claim. Change each one that rests on it, and leave alone what does not. Never name what the owner rejected, not even to say it is out. Save them with save_strategy part patch, in small parts so each call stays short: first the strategy fields you change, then the calendar entries you change, at most 8 entries a call. Each entry you change goes whole under its id (a new id adds one, status skipped drops one); a strategy field you change goes whole; leave out every entry and field you keep, and they stay exactly as they are. The calendar must still hold at least 16 pieces whose approach and pillar shares are within 7 points of the mix and the pillars. List each difference in changes, in plain words.",
  "Do not write a new strategy, research again or touch the Brand Brain.",
];

/**
 * cmo-v13: a long month does not fit in Cuso's context, so "send the whole
 * calendar" once had him ask the owner for "the full strategy calendar".
 */
const PART_CHANGE_SAVE =
  "Save with save_strategy part patch: only the calendar entries you change, each whole under its id (a new id adds one, status skipped drops one), and only the strategy fields you change, each whole; at most 8 entries a call. Leave out every entry and field you keep, and they stay exactly as they are. Never send the whole calendar, and never ask the owner for it.";

/** cmo-v8's fix also rewrites the essentials that say what the fixed section says. */
const ESSENTIALS_SAVE =
  "In the same call, send brandBrain with the essentials that say the same thing rewritten to match (the customers or buyers in audience, the offer in products and offers, the positioning in summary; everything else as your packet holds it) and reveal with buyers and positioning rewritten the same way.";

type StrategyTurn =
  | { userId: string; kind: "plan"; note?: string; siteLanguage?: string }
  | { userId: string; kind: "patch"; note: string }
  /** sent: the newest fix the turn is sent, so it never retries them. */
  | { userId: string; kind: "fix"; sent: number };

/** A short turn's message: a patch for the owner's note, or a brand fix. */
function changeMessage(
  cuso: Cuso,
  brain: BrandBrain,
  input: Exclude<StrategyTurn, { kind: "plan" }>,
  planned: boolean,
  /** cmo-v8: a correction reaches every field and the Brand Brain's essentials. */
  everywhere: boolean,
  /** cmo-v22: the calendar holds examples, and Core writes the month. */
  examples = false,
): string {
  const patch = (everywhere ? CORRECTION_PATCH_LINES : PATCH_LINES).map(
    (line) => line.replace(keptCalendarLine(false), keptCalendarLine(examples)),
  );
  const lines =
    input.kind === "patch"
      ? [
          `Patch ${cuso.businessName}'s marketing strategy. The owner asked: ${input.note}`,
          ...patch,
          "Then tell the owner in one sentence what changed.",
        ]
      : [
          ...fixLines(cuso.businessName, brain),
          ...(everywhere ? [ESSENTIALS_SAVE] : []),
          ...(planned
            ? [
                "",
                "Then patch the strategy for this correction, as a change note, not a new strategy.",
                ...patch,
              ]
            : ["Do not write a strategy."]),
          "Then tell the owner in one sentence what you fixed.",
        ];
  return lines.join("\n");
}

const PLAN_SAVE_TWO_CALLS =
  "This is the strategy, not the posts. Save it in two calls of save_strategy, so the owner reads the strategy while you write the calendar: first part plan (idea, alternatives, ladder, summary, why, goals, objective, barrier, mix, pillars with their shares, focus, offer, channels, pace, ads, funnel with plays and measure, beforeAfter, improvements, proposals, campaigns, weeks, measurement, questions); then part calendar, the day-by-day calendar whose approach shares match the mix and whose pillar shares match the pillars. Week one in full (date, time, channel, format, approach, pillar, title, brief, why, campaignId, and story for each LinkedIn piece); weeks two to four as titles (date, time, channel, format, approach, pillar, title, campaignId, and story for each LinkedIn piece; no brief or why). The calendar holds every piece the pace and each channel's cadence call for, in all four weeks. Each part leaves the other as saved. save_strategy refuses a save that breaks a hard rule and says which: a summary of at most 20 words, at least 16 pieces, and approach and pillar shares within 7 points. Write no drafts, hooks or previews: after the owner approves and pays, you make the whole month at once.";

const PLAN_SAVE_WEEKLY =
  "This is the strategy, not the posts. Save it in short calls of save_strategy, so the owner reads the strategy while you write the calendar: first part plan (idea, alternatives, ladder, summary, why, goals, objective, barrier, mix, pillars with their shares, focus, offer, channels, pace, ads, funnel with plays and measure, beforeAfter, improvements, proposals, campaigns, weeks, measurement, questions); then the day-by-day calendar, one week a call: part calendar with week one in full (date, time, channel, format, approach, pillar, title, brief, why, campaignId, and story for each LinkedIn piece), then part patch with week two, then week three, then week four, each as titles (date, time, channel, format, approach, pillar, title, campaignId, and story for each LinkedIn piece; no brief or why) under new ids. Every week holds about the pace's perWeek pieces in the mix and pillar shares. Each part leaves the rest as saved. save_strategy refuses a save that breaks a hard rule and says which: a summary of at most 20 words, at least 16 pieces, and approach and pillar shares within 7 points. Write no drafts, hooks or previews: after the owner approves and pays, you make the whole month at once.";

/** cmo-v22: the plan and a few example posts; Core writes the month after payment. */
const PLAN_SAVE_EXAMPLES = `This is the strategy, not the posts. Save it in two calls of save_strategy, so the owner reads the strategy while you write the examples: first part plan (idea, alternatives, ladder, summary, why, goals, objective, barrier, mix, pillars with their shares, focus, offer, channels, pace, ads, funnel with plays and measure, beforeAfter, improvements, proposals, campaigns, weeks, measurement, questions); then part calendar with ${CMO_STRATEGY_EXAMPLES.min} to ${CMO_STRATEGY_EXAMPLES.max} example posts in full (date, time, channel, format, approach, pillar, stage, title, brief, why, campaignId, claim, and story for each social-proof piece), dated in week one, each on another pillar and together on at least three networks, one of them a short video. Never write the month's calendar: once the owner approves and pays, Core writes the whole month at the plan's rates, in the mix and pillar shares and across every funnel step, and keeps your examples in it. save_strategy refuses a save that breaks a hard rule and says which: a summary of at most 20 words, and at most ${CMO_STRATEGY_EXAMPLES.max} example posts. Write no drafts, hooks or previews: after the owner approves and pays, Core makes every post.`;

/** What a short turn's patch keeps of the calendar, by the strategy's shape. */
function keptCalendarLine(examples: boolean): string {
  return examples
    ? `The calendar holds only the ${CMO_STRATEGY_EXAMPLES.min} to ${CMO_STRATEGY_EXAMPLES.max} example posts: Core writes the month after payment, so change an example only where the change is about it.`
    : "The calendar must still hold at least 16 pieces whose approach and pillar shares are within 7 points of the mix and the pillars.";
}

async function startStrategyTurn(
  cuso: Cuso,
  input: StrategyTurn,
): Promise<{ turnId: string }> {
  const brain = parseBrandBrain(cuso.brandBrain);
  if (!brain) {
    throw new CmoConflictError("Cuso is still building the Brand Brain");
  }
  const id = `${STRATEGY_TURN_PREFIX}${cuso.sokoBotId}:`;
  const bot = await prisma.sokoBot.findUnique({
    where: { id: cuso.sokoBotId },
    select: { versionId: true },
  });
  const rules =
    bot?.versionId != null
      ? cmoStrategyRules(getSokoBotVersion(bot.versionId).skills)
      : {};
  if (input.kind !== "plan") {
    const newest = await newestMarketingStrategy(cuso.projectId);
    const planned = newest !== null;
    const newestPlan = parseMarketingPlan(newest?.plan);
    if (input.kind === "patch" && !planned) {
      throw new CmoConflictError("Cuso has not written the strategy yet");
    }
    const message = changeMessage(
      cuso,
      brain,
      input,
      planned,
      rules.claims === true,
      newestPlan !== null && cmoShowsExamples(newestPlan),
    );
    if (input.kind === "patch" && rules.strategyStep)
      return startCmoTurn(cuso, input.userId, {
        clientTurnId: cmoStrategyStepTurnId(cuso.sokoBotId, "patch"),
        message: stepMessage(cuso, message, input.note),
        route: CMO_STRATEGY_ROUTE,
      });
    return startCmoTurn(cuso, input.userId, {
      clientTurnId:
        input.kind === "fix"
          ? `${id}fix:${Date.now()}:${input.sent}`
          : `${id}patch:${Date.now()}`,
      message,
      route: CMO_STRATEGY_ROUTE,
    });
  }
  // A month at cmo-v3's pace is too long for one call: its Cuso saves it week
  // by week, and is told so here, where the two-call message once capped it.
  // cmo-v22 saves examples only: Core writes the month after payment.
  const examplesOnly = rules.examplesOnly === true;
  const savesWeekly = rules.weekly === true && !examplesOnly;
  // Named up front: a goal such as "More leads" once pulled whole plans onto
  // a side product or feature with the same word in it.
  const main = brain.offers?.[0];
  const sells = `${brain.reveal?.positioning ?? brain.summary}${main ? ` Main offer: ${main.name} (${main.price}).` : ""}`;
  // A plan for a Zurich restaurant's German site once posted in English.
  const { detectSiteLanguage } = await import("@/lib/site-platform");
  const siteLanguage = input.note
    ? null
    : (input.siteLanguage ?? (await detectSiteLanguage(cuso.websiteUrl)));
  const span = planWindow();
  const message = brandCorrections(brain, rules.claims === true)
    .concat(
      input.note
        ? [
            `Change ${cuso.businessName}'s marketing strategy. The owner asked: ${input.note}`,
            "",
            "Start from the strategy in your packet and change only what the request needs. Every entry you do not change stays exactly as it is: same id, date, time and title. To move a piece, change the date on the same id; never add a copy. List each difference in changes, in plain words.",
            rules.partPatch
              ? PART_CHANGE_SAVE
              : "Save with save_strategy: part plan for changes to the strategy (send the whole strategy with your changes), part calendar for changes to the calendar (send the whole calendar). Each part leaves the other as saved.",
          ]
        : [
            `Write ${cuso.businessName}'s marketing strategy for the four weeks from ${span.start} to ${span.end}. No calendar entry after ${span.end}.`,
            ...seasonLines(span),
            `What ${cuso.businessName} sells, from the Brand Brain: ${sells} The strategy sells this main offer to its main buyers. A single product or feature may carry one campaign, never the whole strategy.`,
            "Set the one result the business most needs from selling the main offer, from the Brand Brain, and lead the strategy's goals with it.",
            ...(siteLanguage
              ? [
                  `The website is written in ${siteLanguage}: set contentLanguage to ${siteLanguage}, the language its customers read, unless the owner asked for another. Every piece is in it, from its calendar title, brief and story to its words (hooks, drafts, the offer's action), and so are the pillar names. What explains the strategy to the owner (the idea, summary, goals, each why, the funnel, the questions) stays in the owner's language.`,
                ]
              : []),
            ...ownerAnswers(brain),
            "Before you save, read your summary, focus, offer and pillars against the main offer above: if they drift to a narrower product or feature the owner did not name, or away from the one the owner did name, rewrite them.",
            "",
            "Follow your strategy skill exactly. Use the Brand Brain and the channels in your packet.",
            // A restaurant's LinkedIn once got two diner posts a day: who
            // is on each network decides its role before its cadence.
            ...(savesWeekly || examplesOnly
              ? [
                  "",
                  "Who is on each network, to set each channel's role (main or side) and the buyer a side channel serves:",
                  networkAudiences(),
                  "",
                ]
              : []),
            (examplesOnly
              ? PLAN_SAVE_EXAMPLES
              : savesWeekly
                ? PLAN_SAVE_WEEKLY
                : PLAN_SAVE_TWO_CALLS
            ).replaceAll(
              "campaignId, and story for each LinkedIn piece",
              rules.claims
                ? "campaignId, claim, and story for each social-proof piece"
                : "campaignId, and story for each LinkedIn piece",
            ),
          ],
    )
    .concat([
      "Do not create Social posts or images yet; that starts after the owner approves.",
      "Then tell the owner in one or two sentences what the strategy does first. The strategy card is your report: do not call report_update, and never mention tools, Social posts or what you did not do.",
    ])
    .join("\n");
  if (rules.strategyStep)
    return startCmoTurn(cuso, input.userId, {
      clientTurnId: cmoStrategyStepTurnId(
        cuso.sokoBotId,
        input.note ? "patch" : "plan",
      ),
      message: stepMessage(cuso, message, input.note ?? null),
      route: CMO_STRATEGY_ROUTE,
    });
  return startCmoTurn(cuso, input.userId, {
    clientTurnId: `${id}${Date.now()}`,
    message,
    route: CMO_STRATEGY_ROUTE,
  });
}

/**
 * cmo-v25: Core writes the strategy in one step (`write_strategy`), from the
 * brief this message carries; the brief is also Cuso's to follow himself
 * when the step fails.
 */
function stepMessage(cuso: Cuso, brief: string, change: string | null): string {
  return [
    change
      ? `Call write_strategy now with change set to what the owner asked for ${cuso.businessName}'s marketing strategy, in their words: ${change}`
      : `Call write_strategy now, with no input: Core writes ${cuso.businessName}'s marketing strategy from your strategy skill and the brief below, checks the whole plan against every rule, fixes what the checks find and saves it.`,
    "Its answer ends the turn. When it says Core is still writing, call it again with the same input. Only when it says Core could not write the strategy, follow the brief below yourself with save_strategy.",
    "",
    CMO_STRATEGY_BRIEF_MARK,
    brief,
  ].join("\n");
}

/**
 * Plans once ignored the season (no Christmas for a restaurant, no Black
 * Friday for a shop in November) and repeated one fact a dozen times.
 */
function seasonLines(span: { start: string; end: string }): string[] {
  return [
    `Before the calendar, list the dates between ${span.start} and ${span.end} that matter to this business's buyers where they live (the Brand Brain's headquarters and markets) and in its trade: public holidays, shopping days (Black Friday, Cyber Monday), seasons and gift moments (Advent, Christmas, Valentine's Day, back to school), and its industry's events. Build pieces and campaigns around the ones its buyers act on, starting a week or two before, and name the date in each such entry's why. Never invent a discount for one: a sale only when the Brand Brain shows one, otherwise suggest it under improvements. On a holiday the business is closed or its buyers are away, post only about that day, or not at all.`,
    "Vary the calendar: every entry carries its own message, and one fact, number or story (a founding year, a price, a product name) appears in at most two entries of the month.",
  ];
}

/** An answer that waits for its section, as Cuso reads it. */
function answerLine(question: CmoBrandQuestion): string {
  const asked = `- ${question.section}: you asked "${question.question}" and the owner`;
  if (question.answer === "no")
    return `${asked} said no${question.note ? `. True instead: ${question.note}` : `, so this is false: "${question.statement}". Say the opposite plainly, never "unconfirmed" or "unclear".`}`;
  return `${asked} ${question.answer === "yes" ? "said yes" : "was not sure"}, and added: ${question.note}`;
}

/**
 * Each Brand Brain section the owner corrected or added to: a fix they wrote
 * on the section, and every no or note to one of Cuso's questions, named by
 * the question itself. A bare "True instead: Not true: …" once read as the
 * opposite.
 */
function correctionLines(brain: BrandBrain): string[] {
  return [
    ...brandBrainOpenFixes(brain).map(
      (fix) =>
        `- ${fix.section}: you wrote "${brain.profile[fix.section]?.answer ?? ""}". The owner's correction: ${fix.note}`,
    ),
    ...brandBrainCorrections(brain).map(answerLine),
  ];
}

const SECTION_SAVE =
  "Call save_brand_brain once, with sections holding only these sections. Rewrite each one's answer (and its headline, if it says the same) so it states what is true, holds what the owner added, and never repeats what the owner rejected; keep everything else the answer says that still holds, and send findings empty to keep them.";

/**
 * First the Brand Brain: each section the owner corrected or added to is
 * rewritten before the plan is built on it. None when every answer is in.
 */
function brandCorrections(brain: BrandBrain, everywhere: boolean): string[] {
  const lines = correctionLines(brain);
  if (lines.length === 0) return [];
  return [
    "First correct the Brand Brain. The owner corrected or added to what you wrote:",
    ...lines,
    `${SECTION_SAVE}${everywhere ? ` ${ESSENTIALS_SAVE}` : ""} Then plan from the corrected Brand Brain.`,
    "",
  ];
}

/** A short turn that rewrites only the sections the owner fixed. */
function fixLines(businessName: string, brain: BrandBrain): string[] {
  return [
    `Fix ${businessName}'s Brand Brain. The owner corrected or added to what you wrote:`,
    ...correctionLines(brain),
    `${SECTION_SAVE} The owner's words are the source: do not research again.`,
  ];
}

/** The owner's answers, for the strategy request; none when nothing was answered. */
function ownerAnswers(brain: BrandBrain): string[] {
  const answered = brain.questions.filter(
    (question) =>
      question.answer && (question.answer !== "unsure" || question.note),
  );
  if (answered.length === 0) return [];
  return [
    "The owner answered your Brand Brain questions. A yes confirms the statement; a no overrides your reading, and its note says what is true instead. A note is the owner's own information whatever the answer, so the strategy uses every one, also where it says more than you asked (a rebrand, a date, another market):",
    ...answered.map(
      (question) =>
        `- ${question.question} ${question.answer === "unsure" ? "not sure" : question.answer}${question.note ? `: ${question.note}` : ""}`,
    ),
  ];
}

/** Matches the calendar slice in the turn packet. A full plan with drafts does not fit. */
export const CMO_VISIBLE_CALENDAR_DAYS = 31;

export function calendarBounds(
  now: Date,
  days: number,
): { from: string; to: string } {
  const from = now.toISOString().slice(0, 10);
  const to = new Date(now.getTime() + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { from, to };
}

/**
 * A bot turn only sees the next 31 days. Put back entries outside that window
 * so save_strategy cannot delete them. An incoming entry with the same id, or
 * the same day and channel, still wins. Owner saves pass no turn id and replace
 * the calendar outright.
 */
async function withHiddenCalendar(
  previous: MarketingStrategyPlan["calendar"],
  incoming: MarketingStrategyPlan["calendar"],
  now: Date,
  /** Whether the turn saw no calendar window: then it keeps every entry it did not send. */
  sawNone: () => Promise<boolean>,
): Promise<MarketingStrategyPlan["calendar"]> {
  const { from, to } = calendarBounds(now, CMO_VISIBLE_CALENDAR_DAYS);
  const seen = new Set(incoming.map((entry) => entry.id));
  const covered = new Set(
    incoming.map((entry) => `${entry.date}\0${entry.channel}`),
  );
  const unsent = previous.filter(
    (entry) =>
      !seen.has(entry.id) && !covered.has(`${entry.date}\0${entry.channel}`),
  );
  const inWindow = (entry: MarketingStrategyPlan["calendar"][number]) =>
    entry.date >= from && entry.date <= to;
  const keepAll = unsent.some(inWindow) && (await sawNone());
  const hidden = unsent.filter((entry) => keepAll || !inWindow(entry));
  if (hidden.length === 0) return incoming;
  return [...incoming, ...hidden].sort((left, right) =>
    left.date === right.date
      ? left.id.localeCompare(right.id)
      : left.date.localeCompare(right.date),
  );
}

/**
 * Guards a bot's save against the two ways a revision loses work: an entry
 * kept under the same id and title keeps every field the save leaves out,
 * and an entry left in its old slot while a copy moved to a new day is
 * dropped, so a moved piece shows once.
 */
export function keepCalendarWork(
  previous: MarketingStrategyPlan["calendar"],
  incoming: MarketingStrategyPlan["calendar"],
): MarketingStrategyPlan["calendar"] {
  const before = new Map(previous.map((entry) => [entry.id, entry]));
  // Entries past the first week reach Cuso without their words (the
  // packet's detailsStored); sent back under the same title, they keep them.
  const withDrafts = incoming.map((entry) => {
    const old = before.get(entry.id);
    if (!old || !sameTitle(old.title, entry.title)) return entry;
    const draft = entry.draft ?? old.draft;
    const brief = entry.brief ?? old.brief;
    const why = entry.why ?? old.why;
    const hook = entry.hook ?? old.hook;
    const words = {
      ...(draft !== undefined ? { draft } : {}),
      ...(brief !== undefined ? { brief } : {}),
      ...(why !== undefined ? { why } : {}),
      ...(hook !== undefined ? { hook } : {}),
    };
    // Moved to another channel or format, its post, files and ad belong to
    // the old piece: only the words come along.
    if (old.channel !== entry.channel || old.format !== entry.format)
      return { ...entry, ...words };
    return {
      ...old,
      ...Object.fromEntries(
        Object.entries(entry).filter(([, value]) => value !== undefined),
      ),
      ...words,
    } as typeof entry;
  });
  return withDrafts.filter((entry) => {
    const old = before.get(entry.id);
    const untouched = old?.date === entry.date;
    if (!untouched) return true;
    const moved = withDrafts.some(
      (other) =>
        other !== entry &&
        other.channel === entry.channel &&
        other.date !== entry.date &&
        sameTitle(other.title, entry.title) &&
        // A series ("Tip of the week") repeats the title, not the words.
        ((!!other.hook && other.hook === entry.hook) ||
          (!!other.draft && other.draft === entry.draft)) &&
        before.get(other.id)?.date !== other.date,
    );
    return !moved;
  });
}

const DASH = /\s*[—–]\s*/g;

/**
 * Cuso's copy goes out under the brand's name; em and en dashes read as AI
 * writing. Number ranges ("3–5") keep a plain hyphen.
 */
export function withoutDashes<T>(value: T): T {
  if (typeof value === "string") {
    return value
      .replace(/(\d)\s*[—–]\s*(\d)/g, "$1-$2")
      .replace(DASH, ", ") as T;
  }
  if (Array.isArray(value)) return value.map(withoutDashes) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withoutDashes(item)]),
    ) as T;
  }
  return value;
}

const INTERNAL_SLOT_ID_RE =
  /\b(?:m-[a-z]+-\d{8}-\d+|(?:yt|tt|ig|fb|li|x)\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\d{2}-[a-z]{2,4}-[a-z0-9]+|w\d+-\d{1,3})\b/i;

function mergeSourceIds(
  existing: readonly string[] | undefined,
  extracted: readonly string[],
  max: number,
): string[] {
  const seen = new Set<string>();
  for (const id of [...(existing ?? []), ...extracted]) {
    const trimmed = id.trim();
    if (!trimmed) continue;
    seen.add(trimmed);
    if (seen.size >= max) break;
  }
  return [...seen];
}

const cleanLeakedProse = (text: string | undefined): string | undefined => {
  if (!text) return text;
  if (
    extractCmoResearchIds(text).length > 0 ||
    INTERNAL_SLOT_ID_RE.test(text)
  ) {
    return stripCmoInternalIds(text);
  }
  return text;
};

/**
 * Moves any raw research IDs (`i3`, `i7`, `i11`) leaked into founder-facing
 * prose (`summary`, `why`, `pillar.name`, `pillar.why`, calendar `title`/`brief`/`why`/`claim`/`story`)
 * into structured `sourceIds` and strips internal IDs before persistence.
 */
export function sanitizeCmoStrategyProvenance<T extends MarketingStrategyPlan>(
  plan: T,
): T {
  const pillars = plan.pillars.map((pillar) => {
    const extracted = [
      ...extractCmoResearchIds(pillar.name),
      ...extractCmoResearchIds(pillar.why),
    ];
    const merged = mergeSourceIds(pillar.sourceIds, extracted, 12);
    const nextName = cleanLeakedProse(pillar.name) || pillar.name;
    const nextWhy = cleanLeakedProse(pillar.why);
    const { sourceIds: _prevSourceIds, why: _prevWhy, ...rest } = pillar;
    return {
      ...rest,
      name: nextName,
      ...(nextWhy ? { why: nextWhy } : {}),
      ...(merged.length > 0 ? { sourceIds: merged } : {}),
    };
  });
  const calendar = plan.calendar.map((entry) => {
    const extracted = [
      ...extractCmoResearchIds(entry.title),
      ...extractCmoResearchIds(entry.brief),
      ...extractCmoResearchIds(entry.why),
      ...extractCmoResearchIds(entry.claim),
      ...extractCmoResearchIds(entry.story),
    ];
    const merged = mergeSourceIds(entry.sourceIds, extracted, 6);
    const nextTitle = cleanLeakedProse(entry.title) || entry.title;
    const nextBrief = cleanLeakedProse(entry.brief);
    const nextWhy = cleanLeakedProse(entry.why);
    const nextClaim = cleanLeakedProse(entry.claim);
    const nextStory = cleanLeakedProse(entry.story);
    const {
      sourceIds: _prevSourceIds,
      brief: _prevBrief,
      why: _prevWhy,
      claim: _prevClaim,
      story: _prevStory,
      ...rest
    } = entry;
    return {
      ...rest,
      title: nextTitle,
      ...(nextBrief ? { brief: nextBrief } : {}),
      ...(nextWhy ? { why: nextWhy } : {}),
      ...(nextClaim ? { claim: nextClaim } : {}),
      ...(nextStory ? { story: nextStory } : {}),
      ...(merged.length > 0 ? { sourceIds: merged } : {}),
    };
  });
  const nextSummary = cleanLeakedProse(plan.summary) || plan.summary;
  const nextPlanWhy = cleanLeakedProse(plan.why);
  return {
    ...plan,
    summary: nextSummary,
    ...(nextPlanWhy !== undefined ? { why: nextPlanWhy } : {}),
    pillars,
    calendar,
  };
}

/**
 * The pieces a save sends that are Project files (an ad, a newsletter
 * issue), kept on the approved plan: a piece Cuso adds in chat joins the
 * calendar, where the owner reads and launches it, the way a new social
 * entry becomes a draft post; a piece already there keeps its visual on its
 * entry, where Core's media maker reads it. The words and a search ad's
 * parts stay with the piece's file.
 */
async function keepFilePieces(
  db: Prisma.TransactionClient,
  approved: MarketingStrategy,
  sent: CmoCalendarEntry[],
): Promise<MarketingStrategy> {
  const plan = parseMarketingPlan(approved.plan);
  const pieces = sent.filter(isMarketingFilePiece);
  if (!plan || pieces.length === 0) return approved;
  const planned = new Set(plan.calendar.map((entry) => entry.id));
  const added = pieces.filter(
    (entry) =>
      !planned.has(entry.id) &&
      entry.status !== "skipped" &&
      Boolean(entry.draft?.trim()),
  );
  const unknown = added.find(
    (entry) => !isCmoChannelFormat(entry.channel, entry.format),
  );
  if (unknown)
    throw new CmoConflictError(
      `"${unknown.title}" was not added: ${unknown.channel} has no format "${unknown.format}". Use a channel and format from the strategy's channel menu.`,
    );
  const visuals = new Map(
    pieces.filter((entry) => entry.visual).map((entry) => [entry.id, entry]),
  );
  if (visuals.size === 0 && added.length === 0) return approved;
  const calendar = [
    ...plan.calendar.map((entry) => {
      const sentEntry = visuals.get(entry.id);
      if (!sentEntry?.visual) return entry;
      return {
        ...entry,
        visual: sentEntry.visual,
        ...(sentEntry.visualFileIds !== undefined
          ? { visualFileIds: sentEntry.visualFileIds }
          : {}),
        ...(sentEntry.styleReferenceId !== undefined
          ? { styleReferenceId: sentEntry.styleReferenceId }
          : {}),
        ...(sentEntry.headline !== undefined
          ? { headline: sentEntry.headline }
          : {}),
        ...(sentEntry.slides !== undefined ? { slides: sentEntry.slides } : {}),
        ...(sentEntry.slideHeadlines !== undefined
          ? { slideHeadlines: sentEntry.slideHeadlines }
          : {}),
      };
    }),
    ...added.map(
      ({ draft: _draft, searchAd: _searchAd, adCampaign: _ad, ...entry }) =>
        entry,
    ),
  ];
  return db.marketingStrategy.update({
    where: { id: approved.id },
    data: { plan: jsonInput({ ...plan, calendar }) },
  });
}

/**
 * Why Cuso's save of pieces breaks the picture rules, or null. Each sent
 * piece is read as it will stand: what it sends over what its post or the
 * plan already holds. A reference the library does not hold is refused too.
 */
async function pictureStyleProblem(
  db: Prisma.TransactionClient,
  approved: MarketingStrategy,
  sent: CmoCalendarEntry[],
  pictureKinds: boolean,
): Promise<string | null> {
  const pictures = sent.filter(
    (entry) => entry.status !== "skipped" && entry.visual?.trim(),
  );
  if (pictures.length === 0) return null;
  const posts = await db.socialPost.findMany({
    where: { marketingStrategyId: approved.id, status: { not: "CANCELED" } },
    select: { id: true, planning: true },
  });
  const calendar = parseMarketingPlan(approved.plan)?.calendar ?? [];
  const stored = new Map<string, Partial<CmoCalendarEntry>>();
  for (const entry of calendar) stored.set(entry.id, entry);
  for (const post of posts) {
    const planning = parseSocialPostPlanning(post.planning);
    if (!planning) continue;
    // The plan's entry says where and when the piece goes out.
    const piece = { ...stored.get(planning.id), ...planning };
    stored.set(planning.id, piece);
    stored.set(post.id, piece);
  }
  const saved = pictures.map((entry) => {
    const before = stored.get(entry.id);
    return {
      ...entry,
      // The post's own id names the same piece as its plan entry's.
      id: before?.id ?? entry.id,
      videoOf: entry.videoOf ?? before?.videoOf,
      styleReferenceId: entry.styleReferenceId ?? before?.styleReferenceId,
      slides: entry.slides ?? before?.slides,
      slideHeadlines: entry.slideHeadlines ?? before?.slideHeadlines,
    };
  });
  const savedIds = new Set(saved.map((entry) => entry.id));
  const others = [
    ...new Map(
      [...stored.values()].flatMap((entry) =>
        entry.id && !savedIds.has(entry.id)
          ? [
              [
                entry.id,
                {
                  id: entry.id,
                  videoOf: entry.videoOf,
                  styleReferenceId: entry.styleReferenceId,
                  channel: entry.channel,
                  date: entry.date,
                  time: entry.time,
                },
              ] as const,
            ]
          : [],
      ),
    ).values(),
  ];
  const ids = [
    ...new Set(
      [...saved, ...(pictureKinds ? others : [])].flatMap(
        (entry) => entry.styleReferenceId ?? [],
      ),
    ),
  ];
  const known = await db.referenceImage.findMany({
    where: { id: { in: ids } },
    select: { id: true, kind: true },
  });
  const problem = cmoPictureStyleProblem(
    saved,
    others,
    pictureKinds
      ? {
          kindOf: new Map(known.map((row) => [row.id, row.kind])),
          planned: calendar.filter(
            (entry) => entry.status !== "skipped" && cmoPieceTakesStyle(entry),
          ).length,
        }
      : undefined,
  );
  if (problem) return problem;
  const missing = saved
    .flatMap((entry) => entry.styleReferenceId ?? [])
    .filter((id) => !known.some((row) => row.id === id));
  return missing.length > 0
    ? `Nothing was saved: ${[...new Set(missing)].join(", ")} is no style reference. Use an id find_style_references returned.`
    : null;
}

/**
 * Saves the strategy as a version of the Project's Marketing strategy. A
 * turn's first save adds a version and its later saves complete it (a plan
 * goes in two calls) until it is approved; no save changes another version.
 * Pieces fill in the approved version's Social posts; the runtime then
 * writes the other pieces (ads, articles, newsletters) as Project files. A
 * patch changes only what it sends and keeps each changed entry as it was.
 */
export async function saveCmoStrategy(
  where: CusoTarget | { sokoBotId: string },
  save: CmoStrategySave,
  options: {
    requestedLanguage?: string;
    turnId?: string;
    now?: Date;
    /**
     * pieces: only the entries Cuso changed, merged by id into the approved
     * version; patch: only the entries and fields sent, into the newest.
     */
    part?: CmoStrategySavePart;
    /** A rhythm or production turn: it builds on the approved version. */
    executing?: boolean;
    /** Core-internal (cmoApplyChanges): build a fresh candidate strictly on this pinned version, never an unrelated pending draft. */
    baseVersionId?: string;
    /** Core-internal (cmoApplyChanges): update this specific unapproved candidate on repair rounds of the same step. */
    candidateId?: string;
    /** Core-internal (cmo-month-writer / production): expected approvedAt (ms) of the strategy version. */
    expectedApprovedAtMs?: number;
    /** Core-internal (cmo-month-writer / production): expected revisions of touched posts captured at read time. */
    expectedPostRevisions?: Readonly<Record<string, number>>;
    /** Core-internal (production): reject any existing post absent from `expectedPostRevisions` when a full start snapshot was taken. */
    forbidUnexpectedExistingPosts?: boolean;
    /** Core-internal (direct production): fallback updatedAt ceiling for untouched posts without a full snapshot. */
    expectedPostUnchangedSince?: {
      defaultAt: Date;
      byPostId?: ReadonlyMap<string, Date>;
    };
    /** Core-internal (direct production): callback reporting ONLY revisions written/canceled/created by this save. */
    onWrittenPostRevisions?: (written: {
      revisions: Record<string, number>;
      writtenAt: Date;
    }) => void;
    /** Lists Cuso empties because the owner asked; sent empty, they clear. */
    clear?: readonly string[];
    /** Cuso's own save: one that breaks a hard rule saves nothing. */
    rules?: boolean;
    /** The month's pictures vary their kind of print (cmo-v8). */
    pictureKinds?: boolean;
    /** A styled picture's visual is a scene alone (cmo-v9). */
    sceneVisuals?: boolean;
  } = {},
  db: Prisma.TransactionClient = prisma,
): Promise<MarketingStrategy> {
  const cuso = await requireCuso(where, db);
  // What the last patch changed is Core's to say.
  // So is what the fit cut: a save of Cuso's starts over.
  const { patched, fitted: _fitted, ...sent } = save;
  // Nothing is written before the owner approves and pays: Core makes every
  // piece after. A patch keeps what it leaves out, so a draft Cuso sent with
  // a plan once could never be taken back (the review asked, he resent the
  // entry without it, the draft stayed): Core leaves it out instead.
  const undrafted =
    options.turnId && !options.executing && options.part !== "pieces"
      ? {
          ...sent,
          ...(sent.calendar
            ? {
                calendar: sent.calendar.map(
                  ({ draft: _draft, ...entry }) => entry,
                ),
              }
            : {}),
        }
      : sent;
  const strategy =
    options.part === "pieces" ? undrafted : withPlanFormats(undrafted);
  for (const entry of strategy.calendar ?? []) {
    const problem = cmoSlideLimitProblem(entry);
    if (problem) throw unprocessableEntity(problem);
  }
  const shapes = (strategy.calendar ?? []).some((entry) => entry.alsoOn?.length)
    ? await cusoPostsVideoShapes(cuso.projectId, db)
    : false;
  const alsoOn = (strategy.calendar ?? [])
    .map((entry) => cmoAlsoOnProblem(entry, shapes))
    .find((problem) => problem !== null);
  if (alsoOn && options.turnId) throw unprocessableEntity(alsoOn);
  if (options.part === "pieces") {
    const runPieces = async (tx: Prisma.TransactionClient) => {
      // Serialize against approveMarketingStrategy (which locks the Project
      // row) so a pieces batch never straddles an approval replacement.
      if (
        typeof (tx as Partial<Pick<Prisma.TransactionClient, "$executeRaw">>)
          .$executeRaw === "function"
      ) {
        await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${cuso.projectId}::uuid FOR UPDATE`;
      }
      // Pieces write the approved version's Social posts and never a plan.
      const approved = await approvedMarketingStrategy(cuso.projectId, tx);
      if (!approved) {
        throw new CmoConflictError(
          "Pieces fill in the approved strategy; no version is approved yet; until the owner approves, change entries with part patch (only those entries, by id) or the whole month with part calendar",
        );
      }
      if (options.baseVersionId && approved.id !== options.baseVersionId) {
        throw new CmoConflictError(
          "The approved strategy changed while pieces were being written; reread the latest month before saving pieces",
        );
      }
      if (
        options.expectedApprovedAtMs !== undefined &&
        approved.approvedAt?.getTime() !== options.expectedApprovedAtMs
      ) {
        throw new CmoConflictError(
          "The approved strategy changed while pieces were being written; reread the latest month before saving pieces",
        );
      }
      if (await hasOpenCmoApply(tx, cuso.projectId)) {
        throw new CmoConflictError(
          "A strategy change is currently being applied to this project; wait for it to finish before writing pieces",
        );
      }
      if (options.turnId && referenceLibraryAvailable()) {
        const problem = await pictureStyleProblem(
          tx,
          approved,
          (strategy.calendar ?? []) as CmoCalendarEntry[],
          options.pictureKinds ?? false,
        );
        if (problem) throw unprocessableEntity(problem);
        const scene = options.sceneVisuals
          ? cmoSceneVisualProblem(
              ((strategy.calendar ?? []) as CmoCalendarEntry[]).filter(
                (entry) => entry.status !== "skipped",
              ),
            )
          : null;
        if (scene) throw unprocessableEntity(scene);
      }
      await planMarketingStrategyPosts(tx, {
        version: approved,
        workspaceId: cuso.workspaceId,
        entries: (strategy.calendar ?? []) as CmoCalendarEntry[],
        creator:
          "sokoBotId" in where
            ? { sokoBotId: cuso.sokoBotId }
            : { userId: where.userId },
        ...(options.expectedPostRevisions
          ? { expectedPostRevisions: options.expectedPostRevisions }
          : {}),
        ...(options.forbidUnexpectedExistingPosts
          ? { forbidUnexpectedExistingPosts: true }
          : {}),
        ...(options.expectedPostUnchangedSince
          ? { expectedPostUnchangedSince: options.expectedPostUnchangedSince }
          : {}),
        ...(options.onWrittenPostRevisions
          ? { onWrittenPostRevisions: options.onWrittenPostRevisions }
          : {}),
      });
      return keepFilePieces(
        tx,
        approved,
        (strategy.calendar ?? []) as CmoCalendarEntry[],
      );
    };
    return db === prisma ? prisma.$transaction(runPieces) : runPieces(db);
  }
  const own = options.baseVersionId
    ? options.candidateId
      ? await db.marketingStrategy.findFirst({
          where: {
            id: options.candidateId,
            projectId: cuso.projectId,
            approvedAt: null,
          },
        })
      : null
    : options.turnId
      ? await db.marketingStrategy.findFirst({
          where: {
            projectId: cuso.projectId,
            authorTurnId: options.turnId,
            approvedAt: null,
          },
          orderBy: { createdAt: "desc" },
        })
      : null;
  const base =
    own ??
    (options.baseVersionId
      ? await db.marketingStrategy.findFirst({
          where: {
            id: options.baseVersionId,
            projectId: cuso.projectId,
          },
        })
      : await cmoWorkingStrategy(
          cuso.projectId,
          options.executing ?? false,
          db,
        ));
  // What a save leaves out stays as stored; the merged plan must be whole.
  // A tool call has to fill every field, so Cuso sends an empty list or text
  // for what it is not changing: that keeps the stored value too. Changing
  // one channel's cadence once emptied the mix, campaigns and improvements.
  const before = parseMarketingPlan(base?.plan);
  const stripUndraftedStatus = Boolean(options.turnId) && !options.executing;
  const normalizeUndraftedStatuses = (
    entries: CmoStrategySave["calendar"],
  ): CmoStrategySave["calendar"] => {
    if (!stripUndraftedStatus || !entries || entries.length === 0) {
      return entries;
    }
    const beforeById = new Map(
      (before?.calendar ?? []).map((entry) => [entry.id, entry] as const),
    );
    return entries.map((entry) => {
      if (entry.status !== "draft") return entry;
      const existing = beforeById.get(entry.id);
      const hasExistingLiveDraft =
        existing !== undefined &&
        (existing.status === "draft" ||
          Boolean(existing.socialPostId) ||
          Boolean(existing.draft?.trim()));
      return hasExistingLiveDraft ? entry : { ...entry, status: "idea" };
    });
  };
  const ownerAds =
    options.turnId && before?.ads?.setByOwner ? before.ads : undefined;
  const keepOwnerAds = <T extends MarketingStrategyPlan>(plan: T): T =>
    ownerAds
      ? {
          ...plan,
          ads: {
            ...(plan.ads ?? ownerAds),
            monthly: ownerAds.monthly,
            currency: ownerAds.currency,
            setByOwner: true,
          },
        }
      : plan;
  let stored: MarketingStrategyPlan;
  let checkedCalendar = strategy.calendar ?? [];
  if (options.part === "patch") {
    if (!before)
      throw new CmoConflictError("There is no strategy to patch yet");
    // Cuso once sent his changes as `patched` with an empty calendar, ten
    // times in a row: each patch saved nothing and the review said so again.
    if (patched?.length && !strategy.calendar?.length)
      throw unprocessableEntity(
        "save_strategy saved nothing: patched is Core's record of what the last patch changed, and a save never sets it. Send each entry you change in calendar (its id and every field), and save again.",
      );
    const canonicalCalendar =
      normalizeUndraftedStatuses(
        await canonicalizePatchCalendarIds(
          db,
          cuso.projectId,
          before.calendar,
          strategy.calendar ?? [],
        ),
      ) ?? [];
    checkedCalendar = canonicalCalendar;
    const sent = options.turnId
      ? withoutDashes({ ...strategy, calendar: canonicalCalendar })
      : { ...strategy, calendar: canonicalCalendar };
    stored = keepOwnerAds({
      ...patchPlan(
        before,
        withLineBreaks(sent),
        own ? before.patched : [],
        options.clear ? { clear: options.clear } : undefined,
      ),
      fitted: undefined,
      applyLog: undefined,
    });
  } else {
    const normalizedCalendar = normalizeUndraftedStatuses(strategy.calendar);
    checkedCalendar = normalizedCalendar ?? [];
    const left = (value: unknown, key?: string) =>
      value === undefined ||
      (options.turnId !== undefined &&
        (value === "" ||
          (Array.isArray(value) &&
            value.length === 0 &&
            !(key && options.clear?.includes(key)))));
    // A save of the calendar alone replaces it, so an empty one removes every
    // piece. `changes` is empty on purpose when the save is not a revision.
    const calendarOnly = Object.keys(strategy).every(
      (key) => key === "calendar",
    );
    const whole = marketingStrategyPlanSchema.parse({
      ...before,
      ...Object.fromEntries(
        Object.entries(strategy).filter(
          ([key, value]) => key === "changes" || !left(value, key),
        ),
      ),
      calendar:
        normalizedCalendar !== undefined &&
        (calendarOnly || !left(normalizedCalendar))
          ? normalizedCalendar
          : (before?.calendar ?? []),
      patched: [],
      fitted: undefined,
      applyLog: undefined,
    });
    // A channel the plan now runs is no longer a proposal or left out.
    const running = new Set(whole.channels.map((channel) => channel.channel));
    // The ad budget the owner set is theirs: Cuso's saves plan around it.
    const parsed = keepOwnerAds({
      ...whole,
      questions: keepAnswers(
        options.turnId
          ? await withoutBrandBrainRepeats(
              cuso.projectId,
              whole.questions,
              before?.questions ?? [],
              db,
            )
          : whole.questions,
        before?.questions ?? [],
      ),
      proposals: whole.proposals.filter(
        (proposal) => !running.has(proposal.channel),
      ),
      leftOut: prunePlannedFromLeftOut(whole.leftOut, whole.channels),
    });
    const previous = options.turnId ? before : null;
    const merged = previous
      ? {
          ...parsed,
          calendar: await withHiddenCalendar(
            previous.calendar,
            keepCalendarWork(previous.calendar, parsed.calendar),
            options.now ?? new Date(),
            async () =>
              options.turnId ? cmoTurnSawNoCalendar(options.turnId) : false,
          ),
        }
      : parsed;
    stored = options.turnId ? withoutDashes(withLineBreaks(merged)) : merged;
  }
  stored = sanitizeCmoStrategyProvenance(stored);
  // The Meta budget is the owner's, kept on the ad account: whatever Cuso
  // sent, the plan carries what the account holds.
  stored = withMetaBudget(stored, await metaBudgetStamp(cuso.projectId, db));
  if (options.turnId && !options.executing)
    stored = await withMonthShape(cuso, stored, options.turnId);
  // Only the owner lowers the pace or a cadence; Core marks what they asked for.
  if (options.turnId)
    stored = cmoWithOwnerPace(
      stored,
      before,
      await cmoOwnerRequest(options.turnId),
    );
  const preTurnBase =
    own && options.turnId && (options.rules || options.part === "patch")
      ? await db.marketingStrategy.findFirst({
          where: options.baseVersionId
            ? {
                id: options.baseVersionId,
                projectId: cuso.projectId,
              }
            : {
                projectId: cuso.projectId,
                OR: [
                  { authorTurnId: null },
                  { authorTurnId: { not: options.turnId } },
                ],
              },
          orderBy: { createdAt: "desc" },
          select: { approvedAt: true, plan: true },
        })
      : base;
  const preTurnPlan =
    own && options.turnId ? parseMarketingPlan(preTurnBase?.plan) : before;
  // A changed cadence reaches the funnel and the calendar, not the label alone.
  if (options.turnId && !options.executing)
    stored = cmoFollowCadenceChange(
      stored,
      options.part === "patch" ? (preTurnPlan ?? before) : before,
    );
  if (!META_ADS_OFFERED) {
    const planned = preTurnPlan ?? before;
    const known = metaAdEntryIds(planned);
    // A chat save is told, so Cuso does not report a piece Core dropped. His
    // own strategy turn drops it quietly instead of failing the whole plan.
    const addsMetaAd = strategy.calendar?.some(
      (entry) =>
        entry.channel === "meta_ads" &&
        entry.status !== "skipped" &&
        !known.has(entry.id ?? ""),
    );
    if (options.turnId && addsMetaAd) {
      const turn = await db.sokoBotTurn.findUnique({
        where: { id: options.turnId },
        select: { clientTurnId: true },
      });
      if (!turn?.clientTurnId?.startsWith(STRATEGY_TURN_PREFIX)) {
        throw unprocessableEntity(
          "save_strategy saved nothing: Meta ads are not available yet. Leave out new meta_ads pieces, tell the owner, and save again.",
        );
      }
    }
    stored = withoutNewMetaAds(stored, planned);
  }
  // A talking video shows a generated presenter, and a short a generated
  // voice: its script speaks for the brand, never as a customer of it.
  const testimonial = options.turnId
    ? checkedCalendar.find(
        (entry) =>
          (isCmoTalkingFormat(entry.channel, entry.format) ||
            entry.shortFormat) &&
          entry.script &&
          posesAsCustomerTestimonial(entry.script),
      )
    : undefined;
  if (testimonial)
    throw unprocessableEntity(
      testimonial.shortFormat
        ? `The short video ${testimonial.id} speaks as a customer. Its voice is generated, so it speaks for the brand only. Rewrite its script in the brand's own voice and save again.`
        : `The talking video ${testimonial.id} speaks as a customer. ${TALKING_VIDEO_TESTIMONIAL_MESSAGE} Rewrite its script and save again.`,
    );
  // A month is planned without scripts and production writes them; a change
  // in chat makes the piece now, so it needs its words.
  const unscripted =
    options.turnId && options.part === "patch"
      ? checkedCalendar.find(
          (entry) =>
            entry.status !== "skipped" &&
            isCmoTalkingFormat(entry.channel, entry.format) &&
            !entry.script,
        )
      : undefined;
  if (unscripted)
    throw unprocessableEntity(
      `The talking video ${unscripted.id} has no script. Give it script (the spoken words: a hook first, one point, one next step, 150 to 400 characters, never as a customer), presenter and voice, then save again.`,
    );
  if (options.requestedLanguage) {
    const problem = cmoLanguageProblem(
      stored.contentLanguage,
      options.requestedLanguage,
    );
    if (problem)
      throw unprocessableEntity(`save_strategy saved nothing: ${problem}`);
  }
  if (options.rules) {
    // A plan part saved before its calendar is checked with the calendar.
    const sendsCalendar =
      options.part === "patch" || strategy.calendar !== undefined;
    // A change is refused only for a rule it breaks anew, measured against
    // the plan as it was before this turn, never a part this turn saved
    // unchecked.
    const earlier = preTurnPlan;
    // A cadence the owner lowered cuts the calendar in Core: shares that cut
    // moves were never Cuso's to keep, so the plan before is cut the same way.
    const baseline = earlier
      ? cmoFollowCadenceChange(
          { ...earlier, channels: stored.channels },
          earlier,
        )
      : null;
    const broken = cmoPlanRulesBrokenSince(
      sendsCalendar ? stored : { ...stored, calendar: [] },
      baseline,
    );
    if (broken.length > 0) {
      throw unprocessableEntity(
        [
          "save_strategy saved nothing: the strategy breaks a hard rule. Fix each one and save again.",
          ...broken.map((problem) => `- ${problem}`),
        ].join("\n"),
      );
    }
  }
  stored = withoutUnpaidAds(stored);
  // On cmo-v5 ads wait for the owner's Yes, whatever Cuso saved.
  // A patch to an already-approved strategy preserves only the already-approved
  // ad budget, currency, and ad destinations unless this patch itself carries a
  // fresh owner Yes (strategy.ads.setByOwner === true).
  const patchingApprovedStrategy =
    options.part === "patch" && Boolean(preTurnBase?.approvedAt);
  if (await asksBeforeAds(cuso.sokoBotId, db)) {
    stored = withoutUnaskedAds(
      stored,
      patchingApprovedStrategy
        ? {
            approvedBase: preTurnPlan,
            freshlyAuthorized: strategy.ads?.setByOwner === true,
          }
        : undefined,
    );
  }
  const planJson = jsonInput(stored);
  const createData = {
    projectId: cuso.projectId,
    plan: planJson,
    authorTurnId: options.turnId ?? null,
    ...("sokoBotId" in where
      ? { authorSokoBotId: cuso.sokoBotId }
      : { authorUserId: where.userId }),
  };
  if (own) {
    const updateCandidate = async (
      tx: Prisma.TransactionClient,
    ): Promise<MarketingStrategy> => {
      if (typeof tx.$executeRaw === "function") {
        await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE id = ${own.id}::uuid FOR UPDATE`;
      }
      const fresh =
        typeof tx.marketingStrategy.findUnique === "function"
          ? await tx.marketingStrategy.findUnique({
              where: { id: own.id },
              select: { approvedAt: true, plan: true },
            })
          : { approvedAt: own.approvedAt, plan: own.plan };
      const liveLog = cmoApplyLogOf(fresh?.plan);
      if (
        liveLog &&
        (liveLog.state === "applying" || liveLog.state === "undoing")
      ) {
        throw new CmoConflictError(
          "Cannot overwrite this strategy version while its changes are being applied or undone",
        );
      }
      // Never overwrite a row that was approved or already ran an apply log in place.
      if (!fresh || fresh.approvedAt || liveLog) {
        return tx.marketingStrategy.create({ data: createData });
      }
      return tx.marketingStrategy.update({
        where: { id: own.id },
        data: { plan: planJson },
      });
    };
    if (db === prisma && typeof prisma.$transaction === "function") {
      return prisma.$transaction((tx) => updateCandidate(tx));
    }
    return updateCandidate(db);
  }
  return db.marketingStrategy.create({ data: createData });
}

/**
 * A plan names only formats a piece of its own takes. A video's other shape
 * (an X video, a feed video) is a post Core makes from alsoOn, so a plan
 * entry naming one means the format it maps to ("a YouTube video" is a
 * Short), or is refused.
 */
export function withPlanFormats(save: CmoStrategySave): CmoStrategySave {
  if (!save.calendar) return save;
  return {
    ...save,
    calendar: save.calendar.map((entry) => ({
      ...entry,
      format: planEntryFormat(entry),
    })),
  };
}

export const SOCIAL_POST_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves any incoming patch entry whose `id` is a materialized `SocialPost.id`
 * UUID back to its canonical calendar `entry.id` (`planning.id`) on `before`,
 * preventing duplicate calendar rows when Cuso references a post UUID.
 */
async function canonicalizePatchCalendarIds<
  T extends { id: string; status?: string },
>(
  db: Prisma.TransactionClient,
  projectId: string,
  beforeCalendar: readonly { id: string }[],
  entries: readonly T[],
): Promise<T[]> {
  if (entries.length === 0) return [];
  const beforeIds = new Set(beforeCalendar.map((entry) => entry.id));
  const uuidIds = [
    ...new Set(
      entries
        .map((entry) => entry.id)
        .filter((id) => !beforeIds.has(id) && SOCIAL_POST_UUID_RE.test(id))
        .map((id) => id.toLowerCase()),
    ),
  ];
  if (uuidIds.length === 0 || typeof db.socialPost?.findMany !== "function") {
    return [...entries];
  }
  const posts = await db.socialPost.findMany({
    where: { projectId, id: { in: uuidIds } },
    select: { id: true, planning: true },
  });
  const uuidToEntryId = new Map<string, string>();
  for (const post of posts) {
    const planning = parseSocialPostPlanning(post.planning);
    if (planning && !planning.videoOf && beforeIds.has(planning.id)) {
      uuidToEntryId.set(post.id.toLowerCase(), planning.id);
    }
  }
  if (uuidToEntryId.size === 0) return [...entries];
  const explicitIds = new Set(
    entries.map((entry) => entry.id).filter((id) => beforeIds.has(id)),
  );
  const seenCanonicalIndex = new Map<string, number>();
  const resolved: T[] = [];
  for (const entry of entries) {
    const canonicalId = uuidToEntryId.get(entry.id.toLowerCase());
    if (!canonicalId) {
      resolved.push(entry);
      continue;
    }
    // If the same patch already includes the canonical entry explicitly,
    // avoid overwriting it with a duplicate UUID alias (e.g. a skipped copy).
    if (explicitIds.has(canonicalId)) continue;
    const existingIndex = seenCanonicalIndex.get(canonicalId);
    if (existingIndex !== undefined) {
      // Prefer a non-skipped entry over a skipped duplicate when two distinct
      // post UUIDs map to the same canonical entry in one patch.
      if (
        resolved[existingIndex]?.status === "skipped" &&
        entry.status !== "skipped"
      ) {
        resolved[existingIndex] = { ...entry, id: canonicalId };
      }
      continue;
    }
    seenCanonicalIndex.set(canonicalId, resolved.length);
    resolved.push({ ...entry, id: canonicalId });
  }
  return resolved;
}

function nonEmptyPatchString(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined;
}

function prunePlannedFromLeftOut(
  leftOut: MarketingStrategyPlan["leftOut"],
  channels: MarketingStrategyPlan["channels"],
): MarketingStrategyPlan["leftOut"] {
  if (!leftOut || leftOut.length === 0) return leftOut;
  const running = new Set(
    channels.map((channel) => channel.channel.toLowerCase()),
  );
  return leftOut.filter((item) => !running.has(item.channel.toLowerCase()));
}

function patchArrayField<T>(
  sent: readonly T[] | undefined,
  before: readonly T[],
  allowEmpty: boolean,
): T[] {
  if (sent === undefined) return [...before];
  if (sent.length === 0) return allowEmpty ? [] : [...before];
  return [...sent];
}

const MAX_MEASUREMENT_ITEMS = 8;
const MAX_MEASUREMENT_EXPERIMENTS = 4;

type CmoMeasurementExperiment = NonNullable<
  NonNullable<MarketingStrategyPlan["measurement"]>["experiment"]
>;
type CmoMeasurementRule = NonNullable<
  MarketingStrategyPlan["measurement"]
>["rules"][number];

function mergeAdditiveStringArray(
  sent: readonly string[] | undefined,
  before: readonly string[],
  replace: boolean,
  max: number,
): string[] {
  if (sent === undefined) return [...before];
  if (replace) return [...sent].slice(0, max);
  if (sent.length === 0) return [...before];
  const merged = [...before];
  const seen = new Set(before.map((item) => item.trim().toLowerCase()));
  for (const item of sent) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    if (merged.length >= max) break;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

function mergeAdditiveRules(
  sent: readonly CmoMeasurementRule[] | undefined,
  before: readonly CmoMeasurementRule[],
  replace: boolean,
  max: number,
): CmoMeasurementRule[] {
  if (sent === undefined) return [...before];
  if (replace) return [...sent].slice(0, max);
  if (sent.length === 0) return [...before];
  const ruleKey = (rule: CmoMeasurementRule) =>
    `${rule.when.trim().toLowerCase()}|${rule.then.trim().toLowerCase()}`;
  const merged = [...before];
  const seen = new Set(before.map(ruleKey));
  for (const rule of sent) {
    const key = ruleKey(rule);
    if (seen.has(key)) continue;
    if (merged.length >= max) break;
    seen.add(key);
    merged.push(rule);
  }
  return merged;
}

function experimentKey(experiment: CmoMeasurementExperiment): string {
  return [experiment.change, experiment.expect, experiment.judge]
    .map((part) => part.trim().toLowerCase())
    .join("|");
}

function normalizeSentExperiment(
  sent: CmoMeasurementExperiment | undefined,
  fallback?: CmoMeasurementExperiment,
): CmoMeasurementExperiment | undefined {
  if (!sent) return undefined;
  const change = nonEmptyPatchString(sent.change) ?? fallback?.change;
  const expect = nonEmptyPatchString(sent.expect) ?? fallback?.expect;
  const judge = nonEmptyPatchString(sent.judge) ?? fallback?.judge;
  if (!change || !expect || !judge) return undefined;
  return { change, expect, judge };
}

function dedupeExperiments(
  candidates: readonly CmoMeasurementExperiment[],
  primary: CmoMeasurementExperiment | undefined,
): CmoMeasurementExperiment[] {
  const seen = new Set<string>(primary ? [experimentKey(primary)] : []);
  const result: CmoMeasurementExperiment[] = [];
  for (const item of candidates) {
    const key = experimentKey(item);
    if (seen.has(key)) continue;
    if (result.length >= MAX_MEASUREMENT_EXPERIMENTS) break;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function mergePatchMeasurement(
  before: MarketingStrategyPlan["measurement"],
  sent: CmoStrategySave["measurement"],
  clearSet: ReadonlySet<string>,
): CmoStrategySave["measurement"] {
  if (!sent) return before;
  if (!before) return sent;
  const clearAll = clearSet.has("measurement");
  const clearExperiment = clearAll || clearSet.has("measurement.experiment");
  const clearExperiments = clearAll || clearSet.has("measurement.experiments");
  const beforeExperiment = before.experiment;
  const sentExperiment = normalizeSentExperiment(
    sent.experiment,
    clearExperiment ? undefined : beforeExperiment,
  );
  let experiment: CmoMeasurementExperiment | undefined;
  const extraCandidates: CmoMeasurementExperiment[] = clearExperiments
    ? []
    : [...(before.experiments ?? [])];
  if (clearExperiment) {
    experiment = sentExperiment;
  } else if (beforeExperiment && sentExperiment) {
    // Preserve the existing primary experiment and append distinct mid-month tests.
    experiment = beforeExperiment;
    if (experimentKey(sentExperiment) !== experimentKey(beforeExperiment)) {
      extraCandidates.push(sentExperiment);
    }
  } else {
    experiment = beforeExperiment ?? sentExperiment;
  }
  for (const extra of sent.experiments ?? []) {
    const normalized = normalizeSentExperiment(extra);
    if (normalized) extraCandidates.push(normalized);
  }
  const experiments = dedupeExperiments(extraCandidates, experiment);
  return {
    primary: nonEmptyPatchString(sent.primary) ?? before.primary,
    supporting: mergeAdditiveStringArray(
      sent.supporting,
      before.supporting,
      clearAll || clearSet.has("measurement.supporting"),
      MAX_MEASUREMENT_ITEMS,
    ),
    tracking: mergeAdditiveStringArray(
      sent.tracking,
      before.tracking,
      clearAll || clearSet.has("measurement.tracking"),
      MAX_MEASUREMENT_ITEMS,
    ),
    rules: mergeAdditiveRules(
      sent.rules,
      before.rules,
      clearAll || clearSet.has("measurement.rules"),
      MAX_MEASUREMENT_ITEMS,
    ),
    sourceOfTruth:
      nonEmptyPatchString(sent.sourceOfTruth) ?? before.sourceOfTruth,
    ...(experiment ? { experiment } : {}),
    ...(experiments.length > 0 ? { experiments } : {}),
  };
}

function mergePatchOffer(
  before: MarketingStrategyPlan["offer"],
  sent: CmoStrategySave["offer"],
  clearSet: ReadonlySet<string>,
): CmoStrategySave["offer"] {
  if (!sent) return before;
  if (!before) return sent;
  return {
    what: nonEmptyPatchString(sent.what) ?? before.what,
    why: nonEmptyPatchString(sent.why) ?? before.why,
    action: nonEmptyPatchString(sent.action) ?? before.action,
    proof: patchArrayField(
      sent.proof,
      before.proof,
      clearSet.has("offer") || clearSet.has("offer.proof"),
    ),
  };
}

function mergePatchAds(
  before: MarketingStrategyPlan["ads"],
  sent: CmoStrategySave["ads"],
): CmoStrategySave["ads"] {
  if (!sent) return before;
  if (!before) return sent;
  const suggest = sent.suggest ?? before.suggest;
  return {
    monthly: sent.monthly ?? before.monthly,
    currency: nonEmptyPatchString(sent.currency) ?? before.currency,
    expect: nonEmptyPatchString(sent.expect) ?? before.expect,
    without: nonEmptyPatchString(sent.without) ?? before.without,
    // Preserve owner-set authorization even when partial patch input carries Zod-defaulted false.
    setByOwner: sent.setByOwner || before.setByOwner,
    ...(suggest ? { suggest } : {}),
  };
}

function mergePatchBudget(
  before: MarketingStrategyPlan["budget"],
  sent: CmoStrategySave["budget"],
  clearSet: ReadonlySet<string>,
): CmoStrategySave["budget"] {
  if (!sent) return before;
  if (!before) return sent;
  return {
    total: nonEmptyPatchString(sent.total) ?? before.total,
    basis: sent.basis ?? before.basis,
    lines: patchArrayField(
      sent.lines,
      before.lines,
      clearSet.has("budget") || clearSet.has("budget.lines"),
    ),
  };
}

function mergePatchFocus(
  before: MarketingStrategyPlan["focus"],
  sent: CmoStrategySave["focus"],
  clearSet: ReadonlySet<string>,
): CmoStrategySave["focus"] {
  if (!sent) return before;
  if (!before) return sent;
  const clearTrigger = clearSet.has("focus") || clearSet.has("focus.trigger");
  const trigger = clearTrigger
    ? nonEmptyPatchString(sent.trigger)
    : (nonEmptyPatchString(sent.trigger) ?? before.trigger);
  return {
    segment: nonEmptyPatchString(sent.segment) ?? before.segment,
    problem: nonEmptyPatchString(sent.problem) ?? before.problem,
    ...(trigger !== undefined ? { trigger } : {}),
    objections: patchArrayField(
      sent.objections,
      before.objections,
      clearSet.has("focus") || clearSet.has("focus.objections"),
    ),
    where: patchArrayField(
      sent.where,
      before.where,
      clearSet.has("focus") || clearSet.has("focus.where"),
    ),
  };
}

function mergePatchStart(
  before: MarketingStrategyPlan["start"],
  sent: CmoStrategySave["start"],
  clearSet: ReadonlySet<string>,
): CmoStrategySave["start"] {
  if (!sent) return before;
  if (!before) return sent;
  return {
    working: patchArrayField(
      sent.working,
      before.working,
      clearSet.has("start") || clearSet.has("start.working"),
    ),
    gaps: patchArrayField(
      sent.gaps,
      before.gaps,
      clearSet.has("start") || clearSet.has("start.gaps"),
    ),
    resources: patchArrayField(
      sent.resources,
      before.resources,
      clearSet.has("start") || clearSet.has("start.resources"),
    ),
  };
}

/**
 * A patch on a plan: each sent entry replaces its own (keeping what it
 * leaves out, such as a draft), a new id is added, and every other entry and
 * plan field stays as it was. Nested `measurement`, `offer`, `ads`, `budget`,
 * `focus`, and `start` objects merge field-by-field onto `before` so omitted
 * or empty sub-fields never wipe existing settings (unless explicitly listed
 * in `options.clear`, such as `"offer.proof"`). Each entry it changed keeps
 * how it was before, the first time across one turn's saves.
 */
export function patchPlan(
  before: MarketingStrategyPlan,
  sent: CmoStrategySave & { calendar: CmoStrategySave["calendar"] & {} },
  earlier: MarketingStrategyPlan["patched"],
  options?: { clear?: readonly string[] },
): MarketingStrategyPlan {
  const {
    calendar: entries,
    changes,
    measurement,
    offer,
    ads,
    budget,
    focus,
    start,
    ...fields
  } = sent;
  const old = new Map(before.calendar.map((entry) => [entry.id, entry]));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const addedThisTurn = new Set(
    earlier.filter((item) => item.was === null).map((item) => item.id),
  );
  const droppedSameTurn = new Set<string>();
  const calendar = [
    ...before.calendar.flatMap((entry) => {
      const next = byId.get(entry.id);
      if (!next) return [entry];
      // A brand-new entry added earlier in this same turn and dropped during
      // repair does not exist on the live schedule, so remove it instead of
      // leaving a permanent skipped tombstone behind.
      if (next.status === "skipped" && addedThisTurn.has(entry.id)) {
        droppedSameTurn.add(entry.id);
        return [];
      }
      const merged = cleanCmoFormatChange(
        entry,
        { ...entry, ...next },
        next.channel,
      );
      // A patch that makes a video another format leaves its other networks
      // out: they belong to a talking video or a short alone.
      return [
        merged.alsoOn &&
        !isCmoTalkingFormat(merged.channel, merged.format) &&
        !isCmoShortVideoFormat(merged.channel, merged.format)
          ? { ...merged, alsoOn: undefined }
          : merged,
      ];
    }),
    ...entries.filter(
      (entry) => !old.has(entry.id) && entry.status !== "skipped",
    ),
  ] as CmoCalendarEntry[];
  // The first time across one turn's saves is how the entry was.
  const patched = new Map(earlier.map((item) => [item.id, item]));
  for (const id of droppedSameTurn) {
    patched.delete(id);
  }
  for (const entry of calendar) {
    const was = old.get(entry.id);
    if (
      byId.has(entry.id) &&
      !patched.has(entry.id) &&
      JSON.stringify(was) !== JSON.stringify(entry)
    )
      patched.set(entry.id, { id: entry.id, was: was ?? null });
  }
  const clearSet = new Set(options?.clear ?? []);
  const mergedMeasurement = mergePatchMeasurement(
    before.measurement,
    measurement,
    clearSet,
  );
  const mergedOffer = mergePatchOffer(before.offer, offer, clearSet);
  const mergedAds = mergePatchAds(before.ads, ads);
  const mergedBudget = mergePatchBudget(before.budget, budget, clearSet);
  const mergedFocus = mergePatchFocus(before.focus, focus, clearSet);
  const mergedStart = mergePatchStart(before.start, start, clearSet);
  const mergedPlan = marketingStrategyPlanSchema.parse({
    ...before,
    ...fields,
    ...(mergedMeasurement !== undefined
      ? { measurement: mergedMeasurement }
      : {}),
    ...(mergedOffer !== undefined ? { offer: mergedOffer } : {}),
    ...(mergedAds !== undefined ? { ads: mergedAds } : {}),
    ...(mergedBudget !== undefined ? { budget: mergedBudget } : {}),
    ...(mergedFocus !== undefined ? { focus: mergedFocus } : {}),
    ...(mergedStart !== undefined ? { start: mergedStart } : {}),
    calendar,
    changes: changes ?? [],
    patched: [...patched.values()],
    applyLog: undefined,
  });
  return {
    ...mergedPlan,
    leftOut: prunePlannedFromLeftOut(mergedPlan.leftOut, mergedPlan.channels),
  };
}

/**
 * A model sometimes writes line breaks as the two characters "\\n" inside a
 * draft; they would show up literally in a post.
 */
export function withLineBreaks<
  T extends { calendar: MarketingStrategyPlan["calendar"] },
>(strategy: T): T {
  return {
    ...strategy,
    calendar: strategy.calendar.map((entry) =>
      entry.draft?.includes("\\n")
        ? { ...entry, draft: entry.draft.replace(/\\n/g, "\n") }
        : entry,
    ),
  };
}

/**
 * A check of the strategy never asks again what the Brand Brain's questions
 * asked: the owner has seen those, answered or skipped. A check already on
 * the strategy stays, so nothing the owner is answering disappears.
 */
async function withoutBrandBrainRepeats(
  projectId: string,
  questions: CmoPlanQuestion[],
  stored: CmoPlanQuestion[],
  db: Pick<Prisma.TransactionClient, "brandBrain">,
): Promise<CmoPlanQuestion[]> {
  if (questions.length === 0) return questions;
  const brain = parseBrandBrain(
    (
      await db.brandBrain.findUnique({
        where: { projectId },
        select: { body: true },
      })
    )?.body,
  );
  const asked = brain?.questions ?? [];
  return questions.filter(
    (question) =>
      stored.some((kept) => kept.id === question.id) ||
      !asked.some((earlier) => sameQuestion(earlier, question)),
  );
}

/** The newest version CMO shows, or "Cuso has not written it yet". */
async function newestCmoStrategy(
  cuso: Pick<Cuso, "projectId">,
): Promise<MarketingStrategy> {
  const newest = await newestMarketingStrategy(cuso.projectId);
  if (!newest) throw new CmoConflictError("There is no strategy yet");
  return newest;
}

/**
 * What the owner's answers change: each no, with what is true instead, and
 * each note whatever the answer. A bare yes confirms the plan as written and
 * a bare "not sure" leaves Cuso's guess.
 */
export function cmoPlanAnswerNote(questions: CmoPlanQuestion[]): string | null {
  const changes = questions
    .filter(changesPlan)
    .map((question) =>
      question.answer === "no"
        ? `- "${question.question}" No.${question.note ? ` What is true: ${question.note}` : ""} (You had assumed: ${question.statement})`
        : `- "${question.question}" ${question.answer === "yes" ? "Yes" : "Not sure"}. The owner added: ${question.note}`,
    );
  return changes.length > 0
    ? [
        "The owner answered your questions about the strategy. Change the strategy where an answer says your assumption was wrong, and work in everything the owner added; keep everything else.",
        ...changes,
      ].join("\n")
    : null;
}

/**
 * A no or a note the strategy does not show yet (CMO's `planUnfitted`): Core
 * clears `changes` when a new or changed one lands, and Cuso's fit fills it
 * again.
 */
export function cmoStrategyUnfitted(plan: unknown): boolean {
  const parsed = parseMarketingPlan(plan);
  return (
    parsed !== null &&
    parsed.questions.some(changesPlan) &&
    (parsed.changes ?? []).length === 0
  );
}

/**
 * A weekly Cuso's month that does not hold what it promises (`cmoPromiseGaps`),
 * in the owner's numbers; null when it is whole or not a weekly Cuso's.
 */
export function cmoStrategyShortfall(
  versionId: string | null,
  plan: unknown,
): { planned: number; promised: number } | null {
  if (!versionId) return null;
  const rules = cmoStrategyRules(getSokoBotVersion(versionId).skills);
  const parsed = rules.weekly ? parseMarketingPlan(plan) : null;
  return parsed ? cmoMonthShortfall(parsed, rules) : null;
}

/**
 * Whether an unapproved strategy draft still has remaining calendar writing
 * work: missing weeks, pace/cadence shortfalls, top-volume gaps, funnel-promised
 * videos (e.g. a weekly finish turn still adding a video), or fewer than the
 * minimum example posts on example-only versions.
 */
export function cmoStrategyCalendarIncomplete(
  versionId: string | null,
  plan: unknown,
): boolean {
  if (!versionId) return false;
  const parsed = parseMarketingPlan(plan);
  if (!parsed) return true;
  const rules = cmoStrategyRules(getSokoBotVersion(versionId).skills);
  const pieces = parsed.calendar.filter((entry) => entry.status !== "skipped");
  if (rules.examplesOnly || cmoShowsExamples(parsed)) {
    return pieces.length < CMO_STRATEGY_EXAMPLES.min;
  }
  if (pieces.length === 0) return true;
  if (rules.weekly) {
    return (
      cmoCalendarWeeks(pieces) < 4 || cmoPromiseGaps(parsed, rules).length > 0
    );
  }
  return cmoCalendarWeeks(pieces) < 4;
}

/**
 * The owner approves what they read: never a strategy that still shows an
 * answer they said no to, nor a month that does not hold what it promises.
 */
export async function requireCmoStrategyFitted(
  cuso: Pick<Cuso, "projectId" | "sokoBotId">,
  strategyId: string,
): Promise<void> {
  const [version, bot] = await Promise.all([
    prisma.marketingStrategy.findFirst({
      where: { id: strategyId, projectId: cuso.projectId },
      select: { plan: true, approvedAt: true },
    }),
    prisma.sokoBot.findUnique({
      where: { id: cuso.sokoBotId },
      select: { versionId: true },
    }),
  ]);
  if (!version || version.approvedAt) return;
  if (cmoStrategyUnfitted(version.plan)) {
    throw new CmoConflictError(
      "You answered no to one of the checks. Update the strategy first, then approve it.",
    );
  }
  if (cmoStrategyShortfall(bot?.versionId ?? null, version.plan)) {
    throw new CmoConflictError(
      "Cuso is still filling this month. Approve it once he is done.",
    );
  }
}

/** Cuso patches the plan where the owner's answers say it was wrong. */
export async function applyCmoPlanAnswers(
  target: CusoTarget,
): Promise<{ turnId: string }> {
  const cuso = await requireCuso(target);
  const newest = await newestCmoStrategy(cuso);
  const note = cmoPlanAnswerNote(
    parseMarketingPlan(newest.plan)?.questions ?? [],
  );
  if (!note) throw new CmoConflictError("Your answers confirm the strategy");
  return requestStrategyForCuso(cuso, {
    userId: target.userId,
    note,
    patch: true,
  });
}

/**
 * The owner pauses one calendar entry from Up next: its Social post (the
 * entry's id) is canceled so it cannot go out; one already going out is
 * refused (409). Any other piece is a Project file the owner uses
 * themselves, so nothing goes out to pause: it is refused too.
 */
export async function pauseCmoCalendarEntry(
  input: CusoTarget & {
    entryId: string;
    expectedRevision?: number;
  },
): Promise<void> {
  const cuso = await requireCuso(input);
  const post = UUID.test(input.entryId)
    ? await prisma.socialPost.findFirst({
        where: { id: input.entryId, projectId: cuso.projectId },
        select: { status: true, revision: true },
      })
    : null;
  if (!post) {
    throw new CmoConflictError("Only a planned Social post can be paused");
  }
  if (
    input.expectedRevision !== undefined &&
    post.revision !== input.expectedRevision
  ) {
    throw new CmoConflictError(
      "This post changed before it could be paused; refresh and try again",
    );
  }
  if (post.status === "CANCELED") return;
  const { cancelSocialPost } = await import("@/services/social-posts.service");
  await cancelSocialPost({
    projectId: cuso.projectId,
    workspaceId: cuso.workspaceId,
    userId: input.userId,
    postId: input.entryId,
    revision: input.expectedRevision ?? post.revision,
  });
}

type ReviewMode = "review" | "review-week" | "auto";

async function setChannelReview(
  target: CusoTarget,
  channel: string,
  mode: ReviewMode,
): Promise<void> {
  const found = await findCusoOverviewForMember(target);
  if (!found) throw new CmoNotFoundError("Cuso is not hired yet");
  if (!isOrganizationOwnerOrAdmin(found.memberRole))
    throw new CmoForbiddenError(
      "Only an owner or admin can change publishing permissions.",
    );
  const provider = channel.trim().toLowerCase();
  if (
    !isProjectSocialProvider(provider) ||
    isCmoOwnerConfirmedChannel(provider)
  )
    throw badRequest("This network does not support automatic publishing.");
  const { projectId, workspaceId } = found.cuso;
  await prisma.$transaction(async (tx) => {
    await requireLockedOpenProject(tx, {
      projectId,
      workspaceId,
    });
    const reviews = await readChannelReviews(tx, projectId);
    const until =
      mode === "review-week" ? new Date(Date.now() + 7 * 86_400_000) : null;
    if (mode === "auto") delete reviews[provider];
    else reviews[provider] = until?.toISOString() ?? "always";
    await tx.project.update({
      where: { id: projectId },
      data: { cmoChannelReviews: reviews },
    });
    // The scheduler takes the same Project lock. A switch to auto never approves a waiting post.
    if (mode !== "auto") {
      await tx.socialPost.updateMany({
        where: {
          projectId,
          OR: [
            { marketingStrategyId: { not: null } },
            { planning: { path: ["commercialJobId"], not: Prisma.AnyNull } },
          ],
          provider: { equals: provider, mode: "insensitive" },
          status: "SCHEDULED",
          ...(until ? { scheduledAt: { lt: until } } : {}),
        },
        data: { status: "NEEDS_APPROVAL", revision: { increment: 1 } },
      });
    }
  });
}

type ChannelProductionMode = "manual" | "dismissed" | "parked";

async function updateChannelMode(
  projectId: string,
  channel: string,
  mode: ChannelProductionMode | "connected",
): Promise<void> {
  const key = channel.trim().toLowerCase();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${projectId}::uuid FOR NO KEY UPDATE`;
    await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE "projectId" = ${projectId}::uuid AND "approvedAt" IS NOT NULL FOR UPDATE`;
    const approved = await approvedMarketingStrategy(projectId, tx);
    const plan = parseMarketingPlan(approved?.plan);
    if (!approved || !plan) {
      if (mode === "connected") return;
      throw new CmoConflictError("No strategy is approved yet");
    }
    const dismissed = new Set(
      plan.dismissedChannels?.map((item) => item.toLowerCase()),
    );
    const removed = dismissed.delete(key);
    if (mode === "connected" && !removed) return;
    if (mode === "dismissed") dismissed.add(key);
    if (dismissed.size) plan.dismissedChannels = [...dismissed];
    else delete plan.dismissedChannels;

    if (mode !== "connected") {
      const manual = new Set(
        plan.manualChannels?.map((item) => item.toLowerCase()),
      );
      manual.delete(key);
      if (mode === "manual") manual.add(key);
      if (manual.size) plan.manualChannels = [...manual];
      else delete plan.manualChannels;
    }
    await tx.marketingStrategy.update({
      where: { id: approved.id },
      data: { plan: jsonInput(plan) },
    });
  });
}

/**
 * Updates how an unconnected social channel is handled in the approved month:
 * - `manual`: opt in to generating copy & visuals without OAuth (kicks production).
 * - `dismissed`: hide its upcoming placeholder cards from Calendar and Today.
 * - `parked`: return to default connected-only placeholder behavior.
 */
export async function setCmoChannelProductionMode(
  input: CusoTarget & {
    channel: string;
    mode: ChannelProductionMode | ReviewMode;
  },
): Promise<void> {
  if (
    input.mode === "auto" ||
    input.mode === "review" ||
    input.mode === "review-week"
  )
    return setChannelReview(input, input.channel, input.mode);
  // Production parks and dismisses social pieces only: it makes the rest anyway.
  if (isMarketingFilePiece({ channel: input.channel.trim().toLowerCase() }))
    throw badRequest("This mode is for social networks only.");
  const cuso = await requireCuso(input);
  await updateChannelMode(cuso.projectId, input.channel, input.mode);

  if (input.mode === "manual") {
    const { kickCmoProduction } = await import(
      "@/services/cmo-production.service"
    );
    await kickCmoProduction(cuso.sokoBotId);
  }
}

/**
 * Removes a newly connected social channel from `dismissedChannels` on the
 * approved strategy so its upcoming placeholders wake up immediately.
 */
export async function clearDismissedCmoChannel(
  projectId: string,
  channel: string,
): Promise<void> {
  await updateChannelMode(projectId, channel, "connected");
}

/**
 * The words of one approved piece that lives in the Project's Files (an
 * article, a page fix, ad copy, a newsletter issue), for its sheet in CMO.
 */
export async function readCmoPieceText(
  input: CusoTarget & {
    entryId: string;
  },
): Promise<string> {
  const cuso = await requireCuso(input);
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const text = approved
    ? await readMarketingPieceText(approved, input.entryId)
    : null;
  if (text === null)
    throw new CmoNotFoundError("This piece is not written yet");
  return text;
}

/**
 * Updates a non-social file piece's Markdown draft in BOTH the approved
 * strategy plan entry and its Project File blob so later strategy saves never
 * overwrite the owner's edit. Search ads are refused because launch reads the
 * structured `searchAd` JSON, not Markdown.
 */
export async function updateCmoPieceText(
  input: CusoTarget & {
    entryId: string;
    text: string;
  },
): Promise<string> {
  const cuso = await requireCuso(input);
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const plan = parseMarketingPlan(approved?.plan);
  if (!approved || !plan) {
    throw new CmoNotFoundError("No approved strategy yet");
  }
  const idx = plan.calendar.findIndex((entry) => entry.id === input.entryId);
  if (idx === -1) {
    throw new CmoNotFoundError("This piece is not in the strategy");
  }
  const entry = plan.calendar[idx]!;
  if (entry.status === "published") {
    throw new CmoConflictError("A published piece cannot be edited");
  }
  if (!isMarketingFilePiece(entry)) {
    throw new CmoConflictError("Social posts are edited through drafts");
  }
  if (entry.searchAd || entry.channel === "google_ads") {
    throw new CmoConflictError(
      "Search ads are edited through Cuso so their headlines and keywords stay valid",
    );
  }
  const trimmed = input.text.trim();
  if (!trimmed) {
    throw unprocessableEntity("Write some text before saving.");
  }
  const updatedEntry: CmoCalendarEntry = { ...entry, draft: trimmed };
  const nextCalendar = [...plan.calendar];
  nextCalendar[idx] = updatedEntry;
  const nextPlan: MarketingStrategyPlan = { ...plan, calendar: nextCalendar };

  const updated = await prisma.marketingStrategy.updateMany({
    where: { id: approved.id, updatedAt: approved.updatedAt },
    data: { plan: jsonInput(nextPlan) },
  });
  if (updated.count === 0) {
    throw new CmoConflictError(
      "The strategy just changed. Refresh and try again.",
    );
  }
  const drive = await cusoDrive(cuso);
  if (drive) {
    await writeMarketingStrategyFiles({
      version: { id: approved.id },
      drive,
      entries: [updatedEntry],
    });
  }
  return trimmed;
}

const MAX_CMO_MEDIA_REGENS = 5;
const REGENERABLE_POST_STATUSES = [
  "DRAFT",
  "NEEDS_APPROVAL",
  "SCHEDULED",
] as const;

/**
 * Forces a fresh picture or video for one approved calendar piece (either a
 * materialized SocialPost id or a non-social file entry id).
 * Refuses published/publishing/canceled/failed posts, refuses while a job is
 * already running, caps remakes at 5 per piece, bumps `mediaRegenVersion` on
 * both `SocialPost.planning` and `MarketingStrategy.plan`, and keeps shared
 * talking/short videos (`videoOf` / matching talking key) synchronized.
 * With `agent`, the remade post waits for a person in `NEEDS_APPROVAL`:
 * production schedules only `DRAFT` posts (ADR 0077).
 */
export async function regenerateCmoCalendarMedia(
  input: CusoTarget & {
    entryId: string;
    feedback?: string;
    agent?: boolean;
  },
): Promise<{ regenVersion: number; affectedEntryIds: string[] }> {
  const cuso = await requireCuso(input);
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const plan = parseMarketingPlan(approved?.plan);
  if (!approved || !plan) {
    throw new CmoNotFoundError("No approved strategy yet");
  }
  const posts = await listMarketingStrategyPosts(approved);
  const liveCalendar = withSocialPostCalendar(plan, posts).calendar;
  const postById = new Map(posts.map((post) => [post.entry.id, post]));
  const postByPlanEntryId = new Map<string, (typeof posts)[number]>();
  for (const post of posts) {
    if (!post.entryId || post.entry.videoOf) continue;
    if (!postByPlanEntryId.has(post.entryId) || post.status !== "CANCELED") {
      postByPlanEntryId.set(post.entryId, post);
    }
  }

  const target =
    liveCalendar.find((entry) => entry.id === input.entryId) ??
    postByPlanEntryId.get(input.entryId)?.entry;
  if (!target) {
    throw new CmoNotFoundError("This piece is not in the strategy");
  }
  if (target.status === "published") {
    throw new CmoConflictError(
      "A post that already went out cannot remake its visual",
    );
  }
  if (target.status === "skipped") {
    throw new CmoConflictError("A paused post cannot remake its visual");
  }
  if (!cmoPieceNeedsMedia(target)) {
    throw new CmoConflictError("This piece has no image or video to remake");
  }

  // Resolve the full active shared-video group so copies and siblings never split.
  const sourceId = target.videoOf ?? target.id;
  const sourceEntry =
    liveCalendar.find((entry) => entry.id === sourceId) ?? target;
  const videoSettings = await getCmoVideoSettings(cuso.projectId);
  const talkingKey = cmoPieceIsTalking(sourceEntry)
    ? cmoVisualKey({ ...sourceEntry, videoSettings })
    : null;

  const groupEntries = liveCalendar.filter((entry) => {
    if (entry.status === "skipped") return false;
    if (entry.id === sourceEntry.id || entry.videoOf === sourceEntry.id) {
      return true;
    }
    if (
      talkingKey &&
      cmoPieceIsTalking(entry) &&
      cmoVisualKey({ ...entry, videoSettings }) === talkingKey
    ) {
      return true;
    }
    return false;
  });

  const currentRegen = Math.max(
    ...groupEntries.map((entry) => entry.mediaRegenVersion ?? 0),
  );
  if (currentRegen >= MAX_CMO_MEDIA_REGENS) {
    throw new CmoConflictError(
      `This piece already reached the limit of ${MAX_CMO_MEDIA_REGENS} visual remakes`,
    );
  }

  const groupIds = groupEntries.map((entry) => entry.id);
  const groupPostIds = groupEntries
    .map((entry) => postById.get(entry.id)?.entry.socialPostId)
    .filter((id): id is string => Boolean(id));

  const postRows =
    groupPostIds.length > 0
      ? await prisma.socialPost.findMany({
          where: {
            id: { in: groupPostIds },
            projectId: cuso.projectId,
          },
          select: {
            id: true,
            status: true,
            revision: true,
            planning: true,
          },
        })
      : [];

  for (const row of postRows) {
    if (row.revision !== postById.get(row.id)?.revision) {
      throw new CmoConflictError(
        "This post changed before its visual could be remade. Refresh and try again.",
      );
    }
    if (row.status === "PUBLISHED") {
      throw new CmoConflictError(
        "A post that already went out cannot remake its visual",
      );
    }
    if (row.status === "PUBLISHING") {
      throw new CmoConflictError(
        "A post that is currently being published cannot remake its visual",
      );
    }
    if (
      row.id === target.id &&
      !(REGENERABLE_POST_STATUSES as readonly string[]).includes(row.status)
    ) {
      throw new CmoConflictError(
        "Only draft or scheduled posts can remake their visual",
      );
    }
  }
  const postsToReset = postRows.filter((row) =>
    (REGENERABLE_POST_STATUSES as readonly string[]).includes(row.status),
  );

  // Refuse while a media job for the current visual key is still running.
  if (
    await hasLiveCmoMediaJob(cuso.projectId, approved.id, {
      ...sourceEntry,
      media: [],
      videoSettings,
    })
  ) {
    throw new CmoConflictError(
      "A new visual is already being made for this piece",
    );
  }

  const nextRegen = currentRegen + 1;
  const trimmedFeedback = input.feedback?.trim().slice(0, 400) || undefined;

  // Prepare plan & file mutations alongside SocialPost resets so everything
  // commits atomically inside one transaction before kicking production.
  const planEntryIds = new Set<string>();
  for (const entry of groupEntries) {
    planEntryIds.add(entry.id);
    const linked = postById.get(entry.id);
    if (linked?.entryId) planEntryIds.add(linked.entryId);
  }
  const touchesPlan = plan.calendar.some((entry) => planEntryIds.has(entry.id));
  const nextPlan: MarketingStrategyPlan | null = touchesPlan
    ? {
        ...plan,
        calendar: plan.calendar.map((entry) => {
          if (!planEntryIds.has(entry.id)) return entry;
          const { mediaRegenNote: _prevNote, ...rest } = entry;
          return {
            ...rest,
            mediaRegenVersion: nextRegen,
            ...(trimmedFeedback ? { mediaRegenNote: trimmedFeedback } : {}),
          };
        }),
      }
    : null;
  const fileEntryIds = groupEntries
    .filter((entry) => isMarketingFilePiece(entry))
    .map((entry) => entry.id);

  await prisma.$transaction(async (tx) => {
    for (const row of postsToReset) {
      const rawPlanning =
        row.planning &&
        typeof row.planning === "object" &&
        !Array.isArray(row.planning)
          ? (row.planning as Record<string, unknown>)
          : {};
      const {
        mediaRegenNote: _prevPlanningNote,
        humanReview: _priorReview,
        ...planningRest
      } = rawPlanning;
      const nextPlanning = {
        ...planningRest,
        mediaRegenVersion: nextRegen,
        ...(trimmedFeedback ? { mediaRegenNote: trimmedFeedback } : {}),
      };
      const updatedPost = await tx.socialPost.updateMany({
        where: {
          id: row.id,
          projectId: cuso.projectId,
          marketingStrategyId: approved.id,
          status: { in: [...REGENERABLE_POST_STATUSES] },
          revision: row.revision,
        },
        data: {
          planning: jsonInput(nextPlanning),
          media: [],
          status: input.agent ? "NEEDS_APPROVAL" : "DRAFT",
          scheduledByUserId: null,
          scheduledByCoworkerId: null,
          revision: { increment: 1 },
        },
      });
      if (updatedPost.count === 0) {
        throw new CmoConflictError(
          "This post changed before its visual could be remade. Refresh and try again.",
        );
      }
    }

    if (nextPlan) {
      const updatedStrategy = await tx.marketingStrategy.updateMany({
        where: { id: approved.id, updatedAt: approved.updatedAt },
        data: { plan: jsonInput(nextPlan) },
      });
      if (updatedStrategy.count === 0) {
        throw new CmoConflictError(
          "The strategy just changed. Refresh and try again.",
        );
      }
    }

    if (fileEntryIds.length > 0) {
      await tx.marketingStrategyFile.updateMany({
        where: {
          marketingStrategyId: approved.id,
          entryId: { in: fileEntryIds },
        },
        data: { mediaFileIds: [] },
      });
    }
  });

  await startCmoProduction(cuso.sokoBotId, { onlyForEntryIds: groupIds });
  return { regenVersion: nextRegen, affectedEntryIds: groupIds };
}

/**
 * Pulls a planned Day 8+ calendar entry (and its shared-video parent, if any)
 * into immediate production so the owner does not have to wait for the rolling
 * 7-day window.
 */
export async function generateCmoCalendarEntry(
  input: CusoTarget & { entryId: string; action?: "retryCommercial" },
): Promise<{ queued: boolean; affectedEntryIds: string[] }> {
  if (input.action === "retryCommercial") {
    const jobId = input.entryId;
    if (!UUID.test(jobId)) throw new CmoNotFoundError("Commercial not found");
    const { retryCmoCommercial } = await import(
      "@/services/cmo-commercials.service"
    );
    const replacementId = await retryCmoCommercial({ ...input, jobId });
    return {
      queued: true,
      affectedEntryIds: [`${CMO_COMMERCIAL_CALENDAR_PREFIX}${replacementId}`],
    };
  }
  const cuso = await requireCuso(input);
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const plan = parseMarketingPlan(approved?.plan);
  if (!approved || !plan) {
    throw new CmoNotFoundError("No approved strategy yet");
  }
  const posts = await listMarketingStrategyPosts(approved);
  const liveCalendar = withSocialPostCalendar(plan, posts).calendar;
  const postByPlanEntryId = new Map<string, (typeof posts)[number]>();
  for (const post of posts) {
    if (!post.entryId || post.entry.videoOf) continue;
    if (!postByPlanEntryId.has(post.entryId) || post.status !== "CANCELED") {
      postByPlanEntryId.set(post.entryId, post);
    }
  }
  const target =
    liveCalendar.find((entry) => entry.id === input.entryId) ??
    postByPlanEntryId.get(input.entryId)?.entry;
  if (!target) {
    throw new CmoNotFoundError("This piece is not in the strategy");
  }
  if (target.status === "published") {
    throw new CmoConflictError("This post already went out");
  }
  if (target.status === "skipped") {
    throw new CmoConflictError("A paused post cannot be generated");
  }
  const affected = new Set<string>([target.id]);
  if (target.videoOf) affected.add(target.videoOf);
  const affectedEntryIds = [...affected];
  await startCmoProduction(cuso.sokoBotId, {
    onlyForEntryIds: affectedEntryIds,
  });
  return { queued: true, affectedEntryIds };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
