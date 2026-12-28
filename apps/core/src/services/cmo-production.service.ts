import type {
  MarketingStrategy,
  SocialPostStatus,
  SokoBotTurnStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  type BrandBrain,
  CMO_PRODUCTION_TURN_PREFIX,
  type CmoCalendarEntry,
  type CmoVideoSettings,
  cmoChecksPostFaults,
  cmoCompactProduction,
  cmoPausesProduction,
  cmoWritesMonthAtOnce,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  SOKO_BOT_CMO_RHYTHMS,
  writingSkillsBrief,
  writingSkillsForChannels,
} from "@sokosumi/soko-bot";
import {
  CMO_CHANNELS,
  type CmoVolumeLevel,
  cmoMonthAtLevel,
  cmoMonthFloor,
  cmoShapedVideoTarget,
  isCmoOwnerConfirmedChannel,
  isCmoShortVideoFormat,
} from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import pLimit from "p-limit";
import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import {
  cmoMediaSource,
  cmoPieceAttachments,
  cmoPieceMediaComplete,
} from "@/helpers/cmo-post-plan";
import { plainExcerpt } from "@/helpers/job-digest";
import { jsonInput } from "@/helpers/prisma-json";
import { toLocalDateKey } from "@/helpers/task-schedule";
import { cmoEmailFrom } from "@/lib/cuso-email/config";
import { databaseNow } from "@/lib/db/database-now";
import {
  createNetworkScope,
  type NetworkDb,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import {
  emitCoreWarning,
  recordCoreError,
  recordCoreWarning,
  runAsBackgroundWork,
} from "@/lib/evlog";
import { failOpen } from "@/lib/fail-open";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { getSeoAnalysisExecution } from "@/lib/seo/analysis-executor-config";
import { evaluateWithJev } from "@/lib/soko-bot/jev";
import { reportSokoBotReconciliationLeaseLoss } from "@/lib/soko-bot/reconciliation-lease";
import type { CmoPublishing } from "@/schemas/cmo.schema";
import {
  getBrandBrain,
  ownerAnsweredMap,
  parseBrandBrain,
} from "@/services/brand-brain.service";
import { cmoPlanLevel, isCmoSubscribed } from "@/services/cmo-billing.service";
import { scheduleMissingCmoBrandIndex } from "@/services/cmo-brand-media.service";
import { nextCmoCommercial } from "@/services/cmo-commercial";
import {
  type Cuso,
  cmoRunnerUserId,
  findCusoForBot,
  lastCmoAdminRestartAt,
  listCmoChannels,
  listCusosWithApprovedStrategy,
} from "@/services/cmo-cuso.service";
import {
  readCmoIndustry,
  scheduleCmoIndustry,
} from "@/services/cmo-industry.service";
import {
  advanceCmoMedia,
  type CmoMediaJob,
  cmoActiveVideoHarnessIds,
  cmoFailedVisuals,
  cmoMediaState,
  cmoPicksPictures,
  cmoPieceIsTalking,
  cmoPieceIsVideo,
  cmoPieceNeedsMedia,
  cmoPieceSlides,
  cmoPieceTakesStyle,
  listCmoMediaJobs,
} from "@/services/cmo-media-maker.service";
import {
  cmoMonthCalendarDue,
  cmoMonthCalendarOutOfTries,
  cmoMonthCalendarRetryAt,
  cmoMonthCalendarStopped,
  cmoMonthCalendarWritten,
  kickCmoMonthCalendar,
  stopCmoMonthCalendar,
} from "@/services/cmo-month-calendar.service";
import {
  advanceCmoMonthReview,
  type CmoPillarShare,
  cmoBrandFacts,
  cmoMonthReviewNeedsFacts,
  cmoPillarShares,
  parseCmoMonthReview,
} from "@/services/cmo-month-review.service";
import { cmoQuietDayShortfall } from "@/services/cmo-month-slots";
import { cmoMonthByCore } from "@/services/cmo-plan-review.service";
import { emailCmoPostsForToday } from "@/services/cmo-post-today-email.service";
import { cmoPostsByHandPaused } from "@/services/cmo-posting-mode.service";
import { getCmoVideoSettings } from "@/services/cmo-presenter.service";
import {
  readCmoSitePages,
  scheduleCmoSitePages,
} from "@/services/cmo-site-pages.service";
import {
  CREATIVE_HARNESS_LAMBDA_BUDGET_MS,
  CREATIVE_HARNESS_SYNC_LAMBDA_BUDGET_MS,
  type CreativeHarnessChainBudget,
} from "@/services/image-studio-jobs.service";
import {
  approvedMarketingStrategy,
  entryMedia,
  isMarketingFilePiece,
  listMarketingStrategyFiles,
  listMarketingStrategyPosts,
  type MarketingStrategyPost,
  parseMarketingPlan,
  planTimeZone,
  UNPUBLISHED_POST_STATUSES,
  withMarketingFiles,
  withSocialPostCalendar,
} from "@/services/marketing-strategy.service";
import { referenceLibraryAvailable } from "@/services/reference-library.service";
import { recordSokoBotCheckUsage } from "@/services/soko-bot-billing.service";

/**
 * After the owner approves the strategy and pays, Cuso makes the whole month
 * at once: the approved version's Social posts each get their words and
 * their image or video, and are scheduled where a network is connected. One
 * background run does it; Core decides which pieces are ready and starts
 * another run for what is still missing, so a run that ran out of time or
 * failed never leaves the month half made. Once the month is made, the same
 * check makes what the daily watch adds (a news piece, a holiday) and
 * schedules drafts on a network connected later. Nothing is stored: the
 * month is read from the posts, and the runs are Cuso's background turns.
 */

/**
 * Runs in a day that made nothing ready before Core waits between tries
 * (CMO_PRODUCTION_RETRY_MS). A run that made pieces does not count: NMKR's test
 * copy, 2026-11-21, used four runs in 11 minutes, each making pieces, and
 * then waited a day with 104 of 171 missing.
 */
export const CMO_PRODUCTION_RUNS_PER_DAY = 4;
const DAY_MS = 24 * 60 * 60 * 1_000;
/** Pieces one run is given; a longer month continues in the next run. */
const PIECES_PER_RUN = 40;
/** How long a month may wait for its next run before the owner is told. */
export const CMO_PRODUCTION_START_GRACE_MS = 30 * 60 * 1_000;
/** How long Core waits after a run that made nothing ready before the next. */
export const CMO_PRODUCTION_RETRY_MS = 3 * 60 * 60 * 1_000;
/** Visuals a piece's picture may fail on before it stays a draft without one. */
export const CMO_PICTURE_VISUALS = 3;
/**
 * Upcoming social samples generated when zero social accounts are connected
 * and no channel opted into manual drafts, so a founder who skips Launch
 * still sees real copy and visuals before giving OAuth access.
 */
export const CMO_ZERO_CONNECTED_SAMPLES = 2;

const RUN_ACTIVE = new Set<SokoBotTurnStatus>([
  "STARTING",
  "RUNNING",
  "CANCEL_REQUESTED",
]);

/** A Social post of the approved version: its entry and its media files. */
export type CmoPiece = CmoCalendarEntry & {
  media: readonly string[];
  /** Non-empty first comment / reply attached to the SocialPost row, if any. */
  firstComment?: string | null;
  /** Raw SocialPost status when backed by a Social post row. */
  socialPostStatus?: SocialPostStatus;
  videoSettings?: CmoVideoSettings;
};

/** Every picture a piece shows: its cover and, for a carousel, each slide. */
function pieceFiles(piece: CmoPiece): string[] {
  return cmoPieceNeedsMedia(piece) ? [...new Set(piece.media)] : [];
}

/**
 * Whether another piece already counts for one of these files. One video on
 * several networks is the exception: a talking video's posts, and a short's
 * Reel and TikTok (`videoOf`), show the one file. entry.fyi, 2026-11-22: 46
 * shared Shorts never counted, and the month read "stopped" for a day.
 */
function usedElsewhere(
  piece: CmoPiece,
  files: readonly string[],
  used: Set<string>,
): boolean {
  if (cmoPieceIsTalking(piece) || (piece.videoOf && cmoPieceIsVideo(piece)))
    return false;
  if (files.some((file) => used.has(file))) return true;
  for (const file of files) used.add(file);
  return false;
}

/**
 * A finished piece: its words are written, its pictures are made when the
 * format has them, and on a connected network it is scheduled; on any other
 * network it waits for the connection as a finished draft. On a network the
 * owner confirms post by post (TikTok) it is finished once made: it waits for
 * the owner, not for Cuso.
 */
export function cmoPieceReady(
  piece: CmoPiece,
  connected: ReadonlySet<string>,
): boolean {
  if (piece.status === "published" || piece.status === "skipped") return true;
  // A piece that is not a Social post keeps its words in its Project file.
  if (!piece.draft?.trim() && !piece.fileId) return false;
  if (cmoPieceNeedsMedia(piece) && !cmoPieceMediaComplete(piece, piece.media))
    return false;
  return (
    !connected.has(piece.channel) ||
    piece.status === "scheduled" ||
    piece.socialPostStatus === "NEEDS_APPROVAL" ||
    piece.socialPostStatus === "FAILED" ||
    piece.socialPostStatus === "MISSED" ||
    isCmoOwnerConfirmedChannel(piece.channel)
  );
}

/** How far each pass of a run got: words first, then pictures. */
export function cmoProductionSteps(
  pieces: CmoPiece[],
): Pick<CmoProductionStatus, "written" | "pictured" | "needPictures"> {
  const done = (piece: CmoPiece) =>
    piece.status === "published" || piece.status === "skipped";
  const withPictures = pieces.filter(cmoPieceNeedsMedia);
  // A picture counts for the first piece that uses it, as in cmoReadyPieceIds.
  const used = new Set<string>();
  let pictured = 0;
  for (const piece of withPictures) {
    const files = pieceFiles(piece);
    if (done(piece)) {
      pictured += 1;
    } else if (
      cmoPieceMediaComplete(piece, files) &&
      !usedElsewhere(piece, files, used)
    ) {
      pictured += 1;
    }
  }
  return {
    written: pieces.filter(
      (piece) => done(piece) || piece.draft?.trim() || piece.fileId,
    ).length,
    pictured,
    needPictures: withPictures.length,
  };
}

/**
 * Ids of the finished pieces. A picture counts for the first piece that uses
 * it: a production run once reused one image across two posts to finish
 * sooner.
 */
export function cmoReadyPieceIds(
  pieces: CmoPiece[],
  connected: ReadonlySet<string>,
): Set<string> {
  const used = new Set<string>();
  const ready = new Set<string>();
  for (const piece of pieces) {
    if (!cmoPieceReady(piece, connected)) continue;
    if (usedElsewhere(piece, pieceFiles(piece), used)) continue;
    ready.add(piece.id);
  }
  return ready;
}

function strategySocialPieces(
  posts: MarketingStrategyPost[],
  videoSettings?: CmoVideoSettings,
): CmoPiece[] {
  return posts.map((post) => ({
    ...post.entry,
    ...(post.firstComment ? { firstComment: post.firstComment } : {}),
    ...(post.status ? { socialPostStatus: post.status } : {}),
    ...(videoSettings ? { videoSettings } : {}),
    media: cmoPieceAttachments(post.entry, post.media).map(cmoMediaSource),
  }));
}

/**
 * The month's pieces still to come: what production makes and counts. Social
 * pieces are the version's Social posts; every other piece is a calendar
 * entry whose words become a Project file.
 */
export function cmoProductionPieces(
  posts: MarketingStrategyPost[],
  now: Date,
  calendar: CmoCalendarEntry[] = [],
  timeZone = "UTC",
  videoSettings?: CmoVideoSettings,
): CmoPiece[] {
  const today = toLocalDateKey(now, timeZone);
  const filePieces = calendar
    .filter((entry) => entry.date >= today && isMarketingFilePiece(entry))
    .map((entry) => ({
      ...entry,
      ...(videoSettings ? { videoSettings } : {}),
      media: entryMedia(entry),
    }));
  const socialPieces = strategySocialPieces(
    posts.filter((post) => post.entry.date >= today || post.mediaHold),
    videoSettings,
  );
  return [...socialPieces, ...filePieces].filter(
    (piece) => piece.status !== "published" && piece.status !== "skipped",
  );
}

/**
 * Rolling generation window in local calendar days (today through today + 7).
 * Pieces further ahead stay planned at 0 credits until they enter this window,
 * keeping posts fresh with recent news, feedback, and performance.
 */
export const CMO_PRODUCTION_HORIZON_DAYS = 7;

/** Adds `days` calendar days to an ISO local date key (`YYYY-MM-DD`). */
export function addCmoLocalDays(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days),
  );
  return date.toISOString().slice(0, 10);
}

function lowercaseChannels(channels: ReadonlySet<string>) {
  return new Set([...channels].map((channel) => channel.toLowerCase()));
}

function normalizePieceChannel(piece: CmoPiece): CmoPiece {
  const channel = piece.channel.toLowerCase();
  return channel === piece.channel ? piece : { ...piece, channel };
}

/**
 * Splits upcoming pieces into:
 * - `active`: written, rendered, and scheduled now (within the rolling 7-day
 *   horizon on connected/manual channels, plus already-started or explicitly
 *   requested pieces).
 * - `upcoming`: planned pieces on connected/manual channels (or non-social
 *   file pieces) beyond `horizonUntil` that wait to generate automatically as
 *   each new day enters the rolling window.
 * - `parked`: unconnected social networks waiting for OAuth or manual opt-in.
 *
 * - Connected channels and owner-opted `manualChannels` are active inside the
 *   rolling window and `upcoming` beyond it.
 * - Shared videos (`alsoOn` / `videoOf`) activate their parent video as soon
 *   as any target network is active in-window, while unconnected sibling copies
 *   stay parked.
 * - Already-written or media-attached pieces stay active so existing work is
 *   never hidden on disconnect or rollout.
 * - When zero social networks are connected or manual, up to
 *   `CMO_ZERO_CONNECTED_SAMPLES` earliest upcoming non-dismissed social posts
 *   stay active so founders who skip Launch still see real output immediately.
 * - Unconnected `dismissedChannels` are excluded from active, upcoming, and parked.
 */
export function cmoPartitionProductionPieces(
  allPieces: readonly CmoPiece[],
  connected: ReadonlySet<string>,
  options: {
    manualChannels?: readonly string[];
    dismissedChannels?: readonly string[];
    planChannels?: ReadonlyArray<{ channel: string }>;
    /** Explicitly scoped entry/post ids (owner chat patch or "Generate now") always stay active. */
    forceActiveIds?: ReadonlySet<string>;
    /** Inclusive YYYY-MM-DD horizon cutoff; pieces dated after this move to `upcoming`. */
    horizonUntil?: string;
  } = {},
): { active: CmoPiece[]; parked: CmoPiece[]; upcoming: CmoPiece[] } {
  const connectedLower = lowercaseChannels(connected);
  const manualLower = new Set(
    (options.manualChannels ?? []).map((channel) => channel.toLowerCase()),
  );
  const dismissedLower = new Set(
    (options.dismissedChannels ?? [])
      .map((channel) => channel.toLowerCase())
      .filter((channel) => !connectedLower.has(channel)),
  );
  const activeChannels = new Set([...connectedLower, ...manualLower]);
  const horizonUntil = options.horizonUntil;

  const alreadyStarted = (piece: CmoPiece): boolean =>
    Boolean(
      piece.draft?.trim() ||
        piece.fileId ||
        piece.media.length > 0 ||
        piece.status === "scheduled",
    );

  const withinHorizon = (piece: CmoPiece): boolean =>
    !horizonUntil || piece.date <= horizonUntil;

  // Parent videos whose videoOf sibling sits on an active channel must also
  // run so the shared video file gets created once. Track both overall active
  // parents (connected channel) and in-window active parents (needed now).
  const activeParentIds = new Set<string>();
  const activeWindowParentIds = new Set<string>();
  for (const piece of allPieces) {
    const ch = piece.channel.toLowerCase();
    if (piece.videoOf && activeChannels.has(ch)) {
      activeParentIds.add(piece.videoOf);
      if (
        withinHorizon(piece) ||
        alreadyStarted(piece) ||
        options.forceActiveIds?.has(piece.id)
      ) {
        activeWindowParentIds.add(piece.videoOf);
      }
    }
  }

  const pieceHasActiveTarget = (piece: CmoPiece): boolean => {
    const ch = piece.channel.toLowerCase();
    if (activeChannels.has(ch)) return true;
    if (activeParentIds.has(piece.id)) return true;
    if ((piece.alsoOn ?? []).length > 0) {
      for (const target of piece.alsoOn ?? []) {
        const shaped = cmoShapedVideoTarget(target);
        const targetChannel = (shaped?.channel ?? target).toLowerCase();
        if (activeChannels.has(targetChannel)) return true;
      }
    }
    return false;
  };

  // Zero-connected sample guardrail: pick up to 2 earliest upcoming social
  // pieces when no social channel is active and nothing has started yet.
  const sampleIds = new Set<string>();
  if (activeChannels.size === 0) {
    const socialCandidates = allPieces.filter(
      (piece) =>
        !isMarketingFilePiece(normalizePieceChannel(piece)) &&
        !dismissedLower.has(piece.channel.toLowerCase()),
    );
    const hasExistingSocialWork = socialCandidates.some(alreadyStarted);
    if (!hasExistingSocialWork && socialCandidates.length > 0) {
      const preferredChannel = (options.planChannels ?? [])
        .map((item) => item.channel.toLowerCase())
        .find((ch) =>
          socialCandidates.some((piece) => piece.channel.toLowerCase() === ch),
        );
      const sorted = [...socialCandidates].sort((a, b) => {
        const aPref = preferredChannel
          ? a.channel.toLowerCase() === preferredChannel
            ? 0
            : 1
          : 0;
        const bPref = preferredChannel
          ? b.channel.toLowerCase() === preferredChannel
            ? 0
            : 1
          : 0;
        return (
          aPref - bPref ||
          a.date.localeCompare(b.date) ||
          (a.time ?? "").localeCompare(b.time ?? "")
        );
      });
      for (const sample of sorted.slice(0, CMO_ZERO_CONNECTED_SAMPLES)) {
        sampleIds.add(sample.id);
      }
    }
  }

  const active: CmoPiece[] = [];
  const parked: CmoPiece[] = [];
  const upcoming: CmoPiece[] = [];
  for (const piece of allPieces) {
    if (alreadyStarted(piece) || options.forceActiveIds?.has(piece.id)) {
      active.push(piece);
      continue;
    }
    if (isMarketingFilePiece(normalizePieceChannel(piece))) {
      if (withinHorizon(piece)) {
        active.push(piece);
      } else {
        upcoming.push(piece);
      }
      continue;
    }
    const ch = piece.channel.toLowerCase();
    if (sampleIds.has(piece.id)) {
      active.push(piece);
    } else if (pieceHasActiveTarget(piece)) {
      if (withinHorizon(piece) || activeWindowParentIds.has(piece.id)) {
        active.push(piece);
      } else {
        upcoming.push(piece);
      }
    } else if (!dismissedLower.has(ch)) {
      parked.push(piece);
    }
  }
  return { active, parked, upcoming };
}

/**
 * Whether production makes posts for the owner to post by hand: he chose to,
 * and making them is not paused because he stopped posting.
 */
export async function cmoPostingByHand(
  cuso: Pick<Cuso, "projectId" | "postsByHandSince">,
  now: Date,
): Promise<boolean> {
  return (
    Boolean(cuso.postsByHandSince) &&
    !(await cmoPostsByHandPaused(cuso.projectId, cuso.postsByHandSince, now))
  );
}

/**
 * The plan as production reads it while the owner posts by hand: every
 * unconnected social network of the plan is made like a manual one, so the
 * next seven days get their words, pictures and videos without an account.
 * Networks the owner turned off stay off and cost nothing.
 */
export function withPostsByHand(
  plan: MarketingStrategyPlan,
  byHand: boolean,
  connected: ReadonlySet<string> = new Set(),
): MarketingStrategyPlan {
  if (!byHand) return plan;
  const dismissed = new Set(
    (plan.dismissedChannels ?? []).map((channel) => channel.toLowerCase()),
  );
  const manual = new Set(
    (plan.manualChannels ?? []).map((channel) => channel.toLowerCase()),
  );
  for (const { channel } of [...plan.channels, ...plan.calendar]) {
    const key = channel.toLowerCase();
    if (
      !dismissed.has(key) &&
      !connected.has(key) &&
      !isMarketingFilePiece({ channel: key })
    )
      manual.add(key);
  }
  return { ...plan, manualChannels: [...manual] };
}

export function cmoProductionQueue(
  strategy: MarketingStrategyPlan,
  posts: MarketingStrategyPost[],
  timeZone: string,
  connected: ReadonlySet<string>,
  level: CmoVolumeLevel,
  now: Date,
  videoSettings?: CmoVideoSettings,
  scope?: {
    ids: readonly string[];
    pieceEntryIds: ReadonlyMap<string, string>;
  },
) {
  const inPlan = cmoMonthAtLevel(
    strategy.calendar,
    level,
    strategy.monthWriter?.start,
  );
  const beyondPlan = strategy.calendar
    .filter(
      (entry) =>
        !inPlan.made.has(entry.id) &&
        entry.status !== "skipped" &&
        entry.status !== "published",
    )
    .map((entry) => entry.id);
  const allInPlanPieces = cmoProductionPieces(
    posts,
    now,
    strategy.calendar,
    timeZone,
    videoSettings,
  ).filter((piece) => inPlan.made.has(piece.id));
  const forceActiveIds = scope?.ids?.length
    ? new Set(
        allInPlanPieces
          .filter((piece) =>
            matchesCmoProductionEntryScope(
              piece,
              new Set(scope?.ids),
              scope?.pieceEntryIds,
            ),
          )
          .map((piece) => piece.id),
      )
    : undefined;
  const today = toLocalDateKey(now, timeZone);
  const horizonUntil = addCmoLocalDays(today, CMO_PRODUCTION_HORIZON_DAYS);
  const queue = cmoPartitionProductionPieces(allInPlanPieces, connected, {
    manualChannels: strategy.manualChannels,
    dismissedChannels: strategy.dismissedChannels,
    planChannels: strategy.channels,
    forceActiveIds,
    horizonUntil,
  });
  return { ...queue, inPlan, beyondPlan, horizonUntil };
}

export function cmoPublishingStatus(
  active: readonly CmoPiece[],
  parked: readonly CmoPiece[],
  connected: ReadonlySet<string>,
): CmoPublishing | undefined {
  const connectedLower = lowercaseChannels(connected);
  const social = active
    .map(normalizePieceChannel)
    .filter((piece) => !isMarketingFilePiece(piece));
  if (!social.length && !parked.length) return undefined;
  const scheduled = social.filter(
    (piece) =>
      piece.status === "scheduled" &&
      connectedLower.has(piece.channel) &&
      !piece.notSent,
  );
  const written = social.filter(
    (piece) =>
      (piece.status === "draft" || piece.status === "scheduled") &&
      !connectedLower.has(piece.channel) &&
      !piece.notSent &&
      piece.draft?.trim() &&
      cmoPieceReady(piece, connectedLower),
  );
  const needsApproval = social.filter(
    (piece) =>
      connectedLower.has(piece.channel) &&
      piece.status === "draft" &&
      !piece.notSent &&
      (piece.socialPostStatus === "NEEDS_APPROVAL" ||
        isCmoOwnerConfirmedChannel(piece.channel)) &&
      cmoPieceReady(piece, connectedLower),
  );
  const channels = (pieces: readonly CmoPiece[]) => [
    ...new Set(pieces.map((piece) => piece.channel.toLowerCase())),
  ];
  return {
    scheduled: scheduled.length,
    scheduledChannels: channels(scheduled),
    written: written.length,
    waitingChannels: channels(written),
    needsApproval: needsApproval.length,
    draftId: written[0]?.id ?? null,
    paused: parked.length,
    pausedChannels: channels(parked),
  };
}

export interface CmoProductionStatus {
  publishing?: CmoPublishing;
  /**
   * waiting: not approved and paid yet; planning: paid, and Core is writing
   * the month's calendar (cmo-v22); starting: approved, no run working yet
   * (the next sync starts one); running: a run is making pieces; ready:
   * every piece is made; stuck: today's runs ended with pieces missing;
   * blocked: starting, but no run could start for half an hour; paused: the
   * owner paused the month in chat, so Core makes nothing until he resumes.
   */
  state:
    | "waiting"
    | "planning"
    | "starting"
    | "running"
    | "ready"
    | "stuck"
    | "blocked"
    | "paused";
  ready: number;
  total: number;
  /** Pieces whose words are written: the first pass of a run. */
  written: number;
  /** Pieces with every picture their format needs, of those that need one. */
  pictured: number;
  needPictures: number;
  finishedAt: string | null;
  /**
   * Once the made month was read: each pillar's planned share beside the
   * share its pieces really have, and whether Cuso is rewriting pieces.
   */
  pillars: { shares: CmoPillarShare[]; rewriting: boolean } | null;
  /** How much of the month the plan bought makes. */
  level: CmoVolumeLevel;
  /** Entries of the month the plan bought does not make; a bigger plan does. */
  beyondPlan: string[];
  /**
   * Upcoming social entries parked as placeholders until their network is
   * connected (or opted into manual drafts). Saves credits and wall-clock time.
   */
  parkedForChannel: string[];
  /**
   * Planned entries on active channels dated beyond the rolling horizon
   * (`horizonUntil`). They stay queued at 0 credits until they roll into the
   * 7-day window (or the owner clicks "Generate now").
   */
  upcomingForHorizon: string[];
  /** Rolling generation window length in days (e.g. 7). */
  horizonDays: number;
  /** Inclusive YYYY-MM-DD local date through which pieces generate right away; null when waiting. */
  horizonUntil: string | null;
  /**
   * Written pieces whose picture failed on every visual Cuso wrote: they stay
   * drafts without one and no longer hold the month back.
   */
  withoutPicture: string[];
  /** Local date (YYYY-MM-DD) of the soonest piece not ready yet; null when all are. */
  unreadyFrom: string | null;
  /**
   * When a stopped month's next run starts, or, while planning, when Core
   * next tries to write the month after tries that added no post. Null
   * otherwise, and null for a month Core stopped writing (stuck with
   * writerFailed): no run follows.
   */
  retryAt: string | null;
  /** Stuck because Core's month writer wrote nothing in the last run: ours. */
  writerFailed: boolean;
  /**
   * cmo-v22: the posts the plan promises at least (`cmoMonthFloor`) and
   * those of the month made, gone out or paused by the owner; null for a
   * month Cuso wrote.
   */
  floor: { promised: number; made: number } | null;
}

export async function cmoConnectedChannels(
  projectId: string,
): Promise<Set<string>> {
  const channels = await listCmoChannels(projectId);
  return new Set(
    channels
      .filter((channel) => channel.status === "ACTIVE")
      .map((channel) => channel.provider.toLowerCase()),
  );
}

/** Whether a social network of the Project was connected after `since`. */
async function connectedSince(
  projectId: string,
  since: Date,
): Promise<boolean> {
  const connection = await prisma.projectSocialConnection.findFirst({
    where: { projectId, status: "active", connectedAt: { gt: since } },
    select: { id: true },
  });
  return connection !== null;
}

/** The mix as the calendar holds it, so the brief shows what each piece serves. */
export function cmoMixLedger(
  strategy: Pick<MarketingStrategyPlan, "mix" | "calendar">,
): string {
  const pieces = strategy.calendar.filter(
    (entry) => entry.status !== "skipped",
  );
  return strategy.mix
    .map((part) => {
      const count = pieces.filter(
        (entry) => entry.approach === part.approach,
      ).length;
      return `${part.approach} ${count} of ${pieces.length} (planned ${part.share}%)`;
    })
    .join(", ");
}

function needsScriptInsteadOfVisual(piece: CmoPiece): boolean {
  return cmoPieceIsTalking(piece) || piece.shortFormat === "voiceover";
}

function videoOfNote(piece: CmoPiece): string {
  const scripted = needsScriptInsteadOfVisual(piece);
  const about = scripted
    ? `says: "${piece.script ?? piece.title}"`
    : piece.script && piece.visual
      ? `says: "${piece.script}"; shows: ${piece.visual}`
      : piece.script
        ? `says: "${piece.script}"`
        : `shows: ${piece.visual ?? piece.title}`;
  return `(the ${cmoPieceIsTalking(piece) ? "talking video" : "short video"} of ${piece.videoOf} on ${piece.channel}: the same file, so write only this post's own caption, in ${piece.channel}'s own format, about what the video ${about}; ${scripted ? "its script" : "its visual"} stays on ${piece.videoOf})`;
}

function mediaBriefNote(
  piece: CmoPiece,
  failed: boolean,
  writesShorts: boolean,
): string {
  if (piece.videoOf) return videoOfNote(piece);
  if (needsScriptInsteadOfVisual(piece)) {
    if (!piece.script?.trim()) return "(write its script)";
    return failed ? "(its video failed twice: write a different script)" : "";
  }
  if (
    writesShorts &&
    !piece.shortFormat &&
    isCmoShortVideoFormat(piece.channel, piece.format)
  )
    return "(write its script and choose a shortFormat)";
  if (cmoPieceNeedsMedia(piece) && !piece.visual) return "(write its visual)";
  if (!failed) return "";
  return piece.styleReferenceId
    ? "(its picture failed every try: write a different visual and pick another style reference)"
    : "(its picture failed twice: write a different visual)";
}

/** One piece as a production brief lists it: what to make and what is missing. */
export function cmoPieceLine(
  piece: CmoPiece,
  failed: boolean,
  writesShorts = false,
): string {
  const slides = cmoPieceSlides(piece);
  return [
    `- ${piece.id}`,
    `${piece.date}${piece.time ? ` ${piece.time}` : ""}`,
    `${piece.channel}/${piece.format}`,
    piece.approach ?? "no approach",
    piece.stage ? `stage: ${piece.stage}` : "",
    piece.angle ? `angle: ${piece.angle}` : "",
    piece.trendFormat ? `trend format: ${piece.trendFormat}` : "",
    piece.pillar ?? "",
    piece.campaignId ? `campaign ${piece.campaignId}` : "",
    `"${piece.title}"`,
    // The first plan writes weeks two to four as titles only.
    piece.brief
      ? `brief: ${piece.brief}`
      : "(no brief: write it from its title, approach and pillar)",
    piece.sourceIds?.length ? `research: ${piece.sourceIds.join(", ")}` : "",
    piece.why ? `why: ${piece.why}` : "",
    piece.story ? `story: ${piece.story}` : "",
    piece.claim ? `claim: ${piece.claim}` : "",
    slides > 0
      ? `carousel of ${slides} slides: give each slide its own supporting sentence in slides and a short title in slideHeadlines`
      : "",
    mediaBriefNote(piece, failed, writesShorts),
    isMarketingFilePiece(piece)
      ? piece.fileId
        ? "(file written; finish what is missing)"
        : "(Project file: save its words with save_strategy part pieces)"
      : piece.draft
        ? "(words written; finish what is missing)"
        : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What the writer may write: a Social post missing its words, visual or script. */
export function cmoWriterPieces(pending: readonly CmoPiece[]): CmoPiece[] {
  return pending.filter(
    (piece) =>
      !isMarketingFilePiece(piece) &&
      (!piece.draft?.trim() ||
        (needsScriptInsteadOfVisual(piece)
          ? !piece.videoOf && !piece.script?.trim()
          : cmoPieceNeedsMedia(piece) && !piece.visual)),
  );
}

/** Proof points a brief may hold: enough for a month, short enough for a brief. */
const MAX_PROOF_POINTS = 12;
/**
 * Brand Brain sections whose findings name customers and results.
 * `reputation` is intentionally excluded: it holds negative reviews and
 * complaints for Cuso's understanding, never for promotional proof.
 */
const PROOF_SECTIONS = ["proof", "customers"] as const;

function normalizeProofText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * The Brand Brain's named customers and results, word for word.
 * Quarantines `profile.reputation.findings` and pain/objection VOC quotes so
 * complaints and objections never leak into promotional proof.
 */
export function cmoProofPoints(brain: BrandBrain | null): string[] {
  if (!brain) return [];
  const { answeredBySection } = ownerAnsweredMap(brain);
  const negativeVoc = (brain.voiceOfCustomer ?? [])
    .filter((item) => item.kind === "pain" || item.kind === "objection")
    .map((item) => normalizeProofText(item.quote))
    .filter(Boolean);
  const matchesNegativeVoc = (point: string): boolean => {
    if (negativeVoc.length === 0) return false;
    const normalized = normalizeProofText(point);
    return negativeVoc.some(
      (quote) =>
        normalized === quote ||
        (quote.length >= 12 && normalized.includes(quote)) ||
        (normalized.length >= 12 && quote.includes(normalized)),
    );
  };
  const points = PROOF_SECTIONS.flatMap(
    (key) =>
      brain?.profile?.[key]?.findings
        .filter(
          (finding) =>
            finding.evidence === "fact" &&
            answeredBySection.get(key)?.includes(finding.point.trim()),
        )
        .map((finding) => finding.point?.trim())
        .filter(
          (point): point is string =>
            Boolean(point) && !matchesNegativeVoc(point),
        ) ?? [],
  );
  return [...new Set(points)].slice(0, MAX_PROOF_POINTS);
}

/** Each proof point's verdict, by its words: a Brand Brain changes rarely. */
const praiseVerdicts = new Map<string, boolean>();
/** Below this Jev reads a point as not clearly positive. */
const PRAISE_PASS = 0.5;

/**
 * The proof points a cmo-v8 piece may stand on: clearly positive praise and
 * plain facts. Fails closed when Jev does not answer or omits a verdict so
 * unverified complaints (in any language) never leak into promotional copy.
 */
export async function cmoPraiseOnly(
  points: readonly string[],
  evaluate: typeof evaluateWithJev = evaluateWithJev,
): Promise<{ points: string[]; costUsd: number }> {
  const unread = points.filter((point) => !praiseVerdicts.has(point));
  let costUsd = 0;
  if (unread.length > 0) {
    try {
      const answer = await evaluate({
        state: { points: unread.map((point, index) => ({ index, point })) },
        questions: Object.fromEntries(
          unread.map((_, index) => [
            `p${index}`,
            {
              type: "boolean" as const,
              instructions: `Is point ${index} clearly positive about the business (praise, a result, a customer's win) or a plain fact? A complaint, a criticism, a mixed or lukewarm review, or a middling rating with a reservation is not.`,
            },
          ]),
        ),
        timeoutMs: 30_000,
        purpose: "cmo",
      });
      costUsd = answer.costUsd;
      unread.forEach((point, index) => {
        const read = answer.answers.get(`p${index}`);
        if (read?.type === "boolean")
          praiseVerdicts.set(point, read.probability >= PRAISE_PASS);
      });
    } catch {
      // Fail closed: leave unread points out until sentiment can be confirmed.
    }
  }
  return {
    points: points.filter((point) => praiseVerdicts.get(point) === true),
    costUsd,
  };
}

/** What the production run reads: the whole month to make, in one brief. */
export function cmoProductionMessage(input: {
  businessName: string;
  strategy: MarketingStrategyPlan;
  pending: CmoPiece[];
  connected: ReadonlySet<string>;
  attempt: number;
  /** The month was made before: these pieces are new or changed since. */
  topUp: boolean;
  /** Named customers, results and reviews from the Brand Brain, word for word. */
  proof?: readonly string[];
  /** Pieces whose picture failed twice for its visual. */
  failedMedia?: ReadonlySet<string>;
  /** The reference library is set up here: every picture takes an old print's look. */
  styles?: boolean;
  /** Core writes the social pieces (write_month_pieces); Cuso gets the rest. */
  coreWrites?: boolean;
  /** cmo-v26: name the writing skills by id; Cuso reads each with read_skill. */
  skillsById?: boolean;
  /** Mid-month change run scoped strictly to changed/added calendar entries. */
  scoped?: boolean;
}): string {
  const { strategy } = input;
  const forCore = input.coreWrites ? cmoWriterPieces(input.pending) : [];
  const pending = input.pending.filter((piece) => !forCore.includes(piece));
  const batch = pending.slice(0, PIECES_PER_RUN);
  const connected = [...input.connected];
  return [
    input.scoped
      ? `Background run: make the changed pieces for ${input.businessName}`
      : `Background run: make ${input.businessName}'s month`,
    input.topUp
      ? input.scoped
        ? "The month is made. Only the changed pieces in this run need work now, following your production skill, so they fit the month around them. Leave all other calendar entries untouched."
        : "The month is made. The pieces below are new or still missing something: a piece the daily watch added for news or a holiday, one the owner changed, or a finished draft for a network connected since. Make them now, following your production skill, so they fit the month around them."
      : input.scoped
        ? "Only the changed pieces in this run need work now, following your production skill, so they fit the month around them. Leave all other calendar entries untouched."
        : "The owner approved the strategy and paid. Make every piece below now, in this run, following your production skill, so the month reads as one rather than as pieces written day by day.",
    !input.topUp && input.attempt > 1
      ? "An earlier run made part of the month; these pieces are still missing something."
      : "",
    forCore.length > 0
      ? `Core writes ${forCore.length} social piece${forCore.length === 1 ? "" : "s"} of the month for you: call write_month_pieces first, and again until left is 0. Then fix each piece it hands back${batch.length > 0 ? ", and make the pieces below yourself" : ""}.`
      : "",
    batch.some((piece) => !isMarketingFilePiece(piece))
      ? "Each social piece is already a draft Social post, under the id below: never create another post for it. Put its words on that post with update_social_post (read get_social_post first for its revision)."
      : "",
    batch.some(isMarketingFilePiece)
      ? "Every other piece (an article, a page fix, ad copy, a newsletter issue) becomes a file in the owner's Files: write it in full, ready to paste, launch or send, and save it with save_strategy part pieces, sending that entry with its id and draft (and its visual when its format has a picture). Core writes the file; never upload it yourself."
      : "",
    input.coreWrites
      ? `Connected networks: ${connected.length > 0 ? connected.join(", ") : "none yet"}. Core schedules every finished post on a connected network at its date and time, with or without a picture: never schedule one yourself. On any other network a post stays a finished draft until the owner connects it.`
      : `Connected networks: ${connected.length > 0 ? connected.join(", ") : "none yet"}. On a connected network, schedule a post that needs no picture with schedule_social_post at its date and time; Core schedules a post with a picture once it has it. On any other network a post stays a finished draft until the owner connects it.`,
    `The mix, as planned: ${cmoMixLedger(strategy)}. Each piece keeps its approach.`,
    input.proof && input.proof.length > 0
      ? [
          "Proof you may name, from the Brand Brain (customers, results, reviews; use each in at most two pieces):",
          ...input.proof.map((point) => `- ${point}`),
        ].join("\n")
      : "",
    "",
    batch.length > 0
      ? `${forCore.length > 0 ? "Pieces for you" : "Pieces"} (${batch.length}${pending.length > batch.length ? ` of ${pending.length}; the rest come in the next run` : ""}):`
      : input.scoped
        ? "There are no non-social pieces for you in this run; leave all other calendar entries untouched."
        : "",
    ...batch.map((piece) =>
      cmoPieceLine(piece, input.failedMedia?.has(piece.id) ?? false),
    ),
    "",
    batch.length > 0
      ? "As your production skill says: first list each pillar's different messages and give every piece its own, then write every piece's words, then save the visuals of the pieces with a picture or video (visual and visualFileIds from brandPictures) in one save_strategy part pieces call. Core makes and attaches every picture and video; never call generate_image or generate_video."
      : "Core makes and attaches every picture and video; never call generate_image or generate_video.",
    batch.some((piece) => !piece.videoOf && piece.shortFormat === "voiceover")
      ? "For an original voiceover, save its script and omit visual from save_strategy. Only name files in visualFileIds if they show the actual subject of the spoken proof."
      : "",
    input.styles && batch.some(cmoPieceTakesStyle)
      ? [
          "Picture styles: every piece with a picture takes the look of an old print, whatever it shows; this replaces your skill's choice per piece. Before you save the visuals, call find_style_references for each such piece with what it is about and the look that suits it, and save each with its styleReferenceId in that same call; Core refuses a save that leaves one without a style.",
          "- A different reference for every piece, never one twice in the month; vary kinds and eras.",
          "- A single picture carries headline: at most six words from its hook.",
          "- A carousel takes one reference for all its slides, and slideHeadlines: one entry per slide, in order, at most six words each, lettered on that slide.",
          "- When the picture must show the brand's real page, screen or product, name that one picture in visualFileIds: Core sets it inside the style, unchanged and readable. For every other styled piece send visualFileIds as an empty list, or the screenshot lands in a picture that is not about it.",
          "- Never ask a picture to show a price, number, plan or label the brand's picture does not show: the model invents one, and Core turns the picture down.",
        ].join("\n")
      : "",
    "",
    // A piece Core hands back names its network: read_writing_skill opens it.
    input.skillsById
      ? writingSkillIds([
          ...batch.map((piece) => piece.channel),
          ...forCore.map((piece) => piece.channel),
        ])
      : writingSkillsBrief(batch.map((piece) => piece.channel)),
    "When every piece is made, report with report_update kind production: how many pieces you made per channel, what is scheduled and what waits for a connection. Then end with DONE: and one sentence for the owner. A reply without DONE: is treated as a progress note and you will be asked to continue.",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/** The writing skills a run's pieces need, by id, for read_skill (cmo-v26). */
function writingSkillIds(channels: readonly string[]): string {
  const ids = writingSkillsForChannels(channels).map((skill) => skill.id);
  return ids.length > 0
    ? `Writing skills for this month's pieces: ${ids.join(", ")}. Read the ones a piece needs with read_skill before you write or fix it yourself.`
    : "";
}

/** Cuso's version flags read once per production advance. */
async function cmoBotVersionFlags(sokoBotId: string) {
  const bot = await prisma.sokoBot.findUnique({
    where: { id: sokoBotId },
    select: { versionId: true },
  });
  const versionId = bot?.versionId ?? null;
  const botVersion = getSokoBotVersion(versionId);
  const { skills, referenceShortVideos } = botVersion;
  return {
    referenceShortVideos,
    versionId,
    coreWrites: cmoWritesMonthAtOnce(skills),
    skillsById: cmoCompactProduction(skills),
    picksPictures: cmoPicksPictures(versionId),
    checksPostFaults: cmoChecksPostFaults(botVersion),
  };
}

/** The turn a run hangs under: the newest top-level turn of Cuso's bot. */
async function parentTurnId(sokoBotId: string): Promise<string | null> {
  const turn = await prisma.sokoBotTurn.findFirst({
    where: { sokoBotId, parentTurnId: null },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return turn?.id ?? null;
}

/**
 * One run id per approval, attempt and the pieces ready when it started:
 * two callers racing start the same run, a plan approved again starts its
 * own, and a finished run shows whether it moved any piece.
 */
function approvalRunPrefix(sokoBotId: string, approvedAt: Date): string {
  return `${CMO_PRODUCTION_TURN_PREFIX}${sokoBotId}:${approvedAt.getTime()}:`;
}

/**
 * When the owner first approved a plan, so hiring ended. A later approval
 * clears the earlier one, but each approval's first production run keeps
 * its approval time in its id, and turns stay as long as the bot.
 */
export async function cmoHiredAt(
  sokoBotId: string,
  approvedAt: Date | null,
  since?: Date | null,
): Promise<Date | null> {
  const restartAt =
    since === undefined ? await lastCmoAdminRestartAt(sokoBotId) : since;
  const prefix = `${CMO_PRODUCTION_TURN_PREFIX}${sokoBotId}:`;
  const first = await prisma.sokoBotTurn.findFirst({
    where: {
      sokoBotId,
      clientTurnId: { startsWith: prefix },
      ...(restartAt ? { createdAt: { gte: restartAt } } : {}),
    },
    orderBy: { createdAt: "asc" },
    select: { clientTurnId: true },
  });
  const firstApproval = Number(
    first?.clientTurnId?.slice(prefix.length).split(":")[0],
  );
  const times = [
    Number.isFinite(firstApproval) ? firstApproval : null,
    approvedAt?.getTime() ?? null,
  ].filter((time): time is number => time !== null);
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

/** Runtime event kind capturing the approved strategy and post revisions a production turn started from. */
export const CMO_PRODUCTION_SNAPSHOT_EVENT = "cmo.production.snapshot";

export type CmoProductionTurnSnapshot = {
  versionId: string;
  approvedAtMs: number;
  postRevisions: Record<string, number>;
  /** When set, scopes this production turn and its follow-ups to these calendar/post IDs. */
  entryIds?: string[];
};

export interface AdvanceCmoProductionOptions {
  onlyIfPending?: boolean;
  /**
   * When set (deferred after a mid-month owner chat strategy apply), restricts
   * pending checks, media kicks, and any spawned production turn to pieces
   * matching these calendar entry IDs (or social post IDs / linked video copies).
   */
  onlyForEntryIds?: readonly string[];
  /** Invocation-scoped creative harness budget threaded from `waitUntil` completions. */
  harnessChain?: CreativeHarnessChainBudget;
}

/** Whether a production piece (or its parent video entry) belongs to a scoped entry-ID set. */
export function matchesCmoProductionEntryScope(
  piece: Pick<CmoPiece, "id" | "videoOf">,
  scopeIds: ReadonlySet<string>,
  pieceEntryIds?: ReadonlyMap<string, string>,
): boolean {
  if (scopeIds.has(piece.id)) return true;
  const entryId = pieceEntryIds?.get(piece.id);
  if (entryId && scopeIds.has(entryId)) return true;
  if (piece.videoOf) {
    if (scopeIds.has(piece.videoOf)) return true;
    const parentEntryId = pieceEntryIds?.get(piece.videoOf);
    if (parentEntryId && scopeIds.has(parentEntryId)) return true;
  }
  return false;
}

/**
 * Whether a pending piece still needs Cuso (an LLM production turn) rather than
 * Core media generation or scheduling alone. Prevents mid-month post-apply
 * edits that already have complete copy and visual/script briefs from waking a
 * no-op `EVENT` turn after `advanceCmoMedia` schedules or starts media in Core.
 */
export function cmoPieceNeedsProductionRun(
  piece: CmoPiece,
  context: {
    connected: ReadonlySet<string>;
    failedMedia: ReadonlySet<string>;
    schedulesEveryPost: boolean;
  },
): boolean {
  if (isMarketingFilePiece(piece)) {
    if (!piece.fileId) return true;
  } else if (!piece.draft?.trim()) {
    return true;
  }
  if (
    !piece.videoOf &&
    (needsScriptInsteadOfVisual(piece)
      ? !piece.script?.trim()
      : cmoPieceNeedsMedia(piece) && !piece.visual?.trim())
  ) {
    return true;
  }
  if (context.failedMedia.has(piece.id)) return true;
  // Legacy pre-cmo-v6 bots schedule text-only connected posts themselves.
  if (
    !isMarketingFilePiece(piece) &&
    !context.schedulesEveryPost &&
    !cmoPieceNeedsMedia(piece) &&
    context.connected.has(piece.channel) &&
    piece.status !== "scheduled" &&
    piece.socialPostStatus !== "NEEDS_APPROVAL" &&
    piece.socialPostStatus !== "FAILED" &&
    piece.socialPostStatus !== "MISSED" &&
    !isCmoOwnerConfirmedChannel(piece.channel)
  ) {
    return true;
  }
  return false;
}

async function startProductionRun(
  cuso: Cuso,
  message: string,
  clientTurnId: string,
  {
    title = `Make ${cuso.businessName}'s month`,
    snapshot,
    recovery,
  }: {
    title?: string;
    snapshot?: CmoProductionTurnSnapshot;
    recovery?: boolean;
  },
): Promise<string> {
  const bot = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: cuso.sokoBotId },
    select: { sharedRoomId: true },
  });
  const parent = await parentTurnId(cuso.sokoBotId);
  if (!parent) throw new Error("Cuso has no turn to start production from");
  // The run reports in Cuso's shared room and spends as his runner: who hired
  // him, or an owner or admin once they left (ADR 0061).
  const runnerId = await cmoRunnerUserId(cuso);
  if (!runnerId || !bot.sharedRoomId)
    throw new Error("Cuso has no member or shared room to run production for");
  const { sokoBotControlPlane } = await import(
    "@/services/soko-bot-control-plane.service"
  );
  const started = await sokoBotControlPlane.startTurn({
    network: "mainnet",
    userId: runnerId,
    workspaceId: cuso.workspaceId,
    sokoBotId: cuso.sokoBotId,
    clientTurnId,
    message,
    source: "EVENT",
    productionRecovery: recovery,
    // Paid, owner-approved month production must never be blocked by the
    // unprompted proactive daily-turn cap or proactive pause switch.
    personStarted: true,
    presetRoute: {
      route: "MANAGE_WORK",
      writeScope: "WORK",
      reason: "CMO production: make and schedule the month's pieces.",
      // No open web: the Brand Brain and the plan are everything it needs,
      // and a clean run may make images and schedule posts.
      sandbox: false,
    },
    background: {
      parentTurnId: parent,
      title,
      destinationRoomId: bot.sharedRoomId,
    },
    ...(snapshot
      ? {
          initialRuntimeEvents: [
            { type: CMO_PRODUCTION_SNAPSHOT_EVENT, data: snapshot },
          ],
        }
      : {}),
  });
  const { reconciliationLeaseToken } = started;
  if (
    reconciliationLeaseToken &&
    (started.status === "STARTING" || started.status === "RUNNING")
  )
    waitUntil(
      runAsBackgroundWork(() =>
        sokoBotControlPlane
          .reconcileTurn(started.turnId, undefined, reconciliationLeaseToken)
          .catch((error: unknown) => {
            if (reportSokoBotReconciliationLeaseLoss(started.turnId, error))
              return;
            // A turn's error can quote its prompt, so only its name and code.
            emitCoreWarning(
              {
                operation: "cmo_production_run",
                sokoBotTurn: { id: started.turnId },
                failure: messageSafeErrorFields(error),
              },
              {
                message: "Stopped following a CMO production run",
                why: "Reconciling the production turn threw",
                fix: "The turn's own reconciliation picks it up again. If it repeats, look up the error name and code under failure.",
              },
            );
          }),
      ),
    );
  return started.turnId;
}

type ProductionRun = {
  id: string;
  clientTurnId: string;
  status: SokoBotTurnStatus;
  createdAt: Date;
  completedAt: Date | null;
};

/**
 * Whether every write_month_pieces call of a run wrote nothing and refused
 * nothing: Core's writer failed, not Cuso (entry.fyi, 2026-11-23 to 25).
 */
async function writerWroteNothing(turnId: string): Promise<boolean> {
  const calls = await prisma.sokoBotToolCall.findMany({
    where: { turnId, capability: "write_month_pieces", status: "COMPLETED" },
    select: { result: true },
  });
  return (
    calls.length > 0 &&
    calls.every((call) => {
      const result = call.result as { written?: unknown; refused?: unknown };
      return (
        result?.written === 0 &&
        Array.isArray(result.refused) &&
        result.refused.length === 0
      );
    })
  );
}

/** Cuso's production runs of today and of this approval, newest first. */
function productionRuns(
  sokoBotId: string,
  approvedAt: Date,
  now: Date,
): Promise<ProductionRun[]> {
  return prisma.sokoBotTurn.findMany({
    where: {
      sokoBotId,
      clientTurnId: { startsWith: CMO_PRODUCTION_TURN_PREFIX },
      OR: [
        { createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
        {
          clientTurnId: {
            startsWith: approvalRunPrefix(sokoBotId, approvedAt),
          },
        },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      clientTurnId: true,
      status: true,
      createdAt: true,
      completedAt: true,
    },
  });
}

/** Progress counts recorded at the start of a production run. */
interface RunProgress {
  ready: number | null;
  written: number | null;
}

/** Progress suffix appended to a production run's `clientTurnId`. */
function runProgressSuffix(ready: number, written: number): string {
  return `${ready}w${written}`;
}

/**
 * Pieces ready (and written, when recorded) when a run started: handles
 * `<ready>w<written>`, legacy `<ready>`, and chunked `:review:<ready>[:<chunk>]`.
 */
function progressAtStart(run: ProductionRun): RunProgress | null {
  const reviewMatch = /:review:(\d+)(?::\d+)?$/.exec(run.clientTurnId);
  if (reviewMatch) {
    const ready = Number(reviewMatch[1]);
    return Number.isInteger(ready) ? { ready, written: null } : null;
  }
  const tail = run.clientTurnId.split(":").at(-1) ?? "";
  const combined = /^(\d+)w(\d+)$/.exec(tail);
  if (combined) {
    const ready = Number(combined[1]);
    const written = Number(combined[2]);
    return Number.isInteger(ready) && Number.isInteger(written)
      ? { ready, written }
      : null;
  }
  if (/^\d+$/.test(tail)) {
    const ready = Number(tail);
    return Number.isInteger(ready) ? { ready, written: null } : null;
  }
  return null;
}

/**
 * Whether more pieces were ready or written when the run ended than when it
 * started. Tracking `written` alongside `ready` prevents visual-only batches
 * (whose media renders asynchronously after the turn ends) from tripping the
 * three-hour stall backoff.
 */
function madeProgress(run: ProductionRun, after: RunProgress | null): boolean {
  const before = progressAtStart(run);
  if (!before || !after) return false;
  const readyGrew =
    before.ready !== null && after.ready !== null && after.ready > before.ready;
  const writtenGrew =
    before.written !== null &&
    after.written !== null &&
    after.written > before.written;
  return readyGrew || writtenGrew;
}

interface ProductionRead {
  status: CmoProductionStatus;
  /** The approved version being made. */
  version: { id: string; monthReview: unknown } | null;
  strategy: MarketingStrategyPlan | null;
  /** When the version being made was approved: one run id per approval. */
  approvedAt: Date | null;
  /** Every piece still to come, for Core's media maker. */
  pieces: CmoPiece[];
  strategyPieces: CmoPiece[];
  activeVideoHarnessIds: ReadonlySet<string>;
  /** Unready pieces still missing words, pictures, or scheduling. */
  missing: CmoPiece[];
  /** What a run still has to do: pieces missing words or a usable visual. */
  pending: CmoPiece[];
  /** Calendar entry ID keyed by social post piece ID (`post.entry.id -> post.entryId`). */
  pieceEntryIds: ReadonlyMap<string, string>;
  /** Post revisions captured from the exact Social rows used to build this read. */
  postRevisions: ReadonlyMap<string, number>;
  /** Unpublished (`DRAFT` / `NEEDS_APPROVAL` / `SCHEDULED`) video copy IDs keyed by parent post ID. */
  unpublishedCopyIdsByParent: ReadonlyMap<string, readonly string[]>;
  /** Pieces whose picture failed twice for their visual. */
  failedMedia: Set<string>;
  /** This approval's runs, newest first. */
  runs: ProductionRun[];
  /** A run or its follow-up is still working, possibly from an earlier approval. */
  working: boolean;
  /** The month stopped, Core waited, and the next run is due: a restart. */
  restart: boolean;
}

/** Where the month's production stands; reads only, never starts a run. */
export async function readCmoProductionCalendar(version: MarketingStrategy) {
  const timeZone =
    typeof prisma.sokoBotSchedule?.findMany === "function"
      ? planTimeZone(version.projectId)
      : Promise.resolve("UTC");
  const [posts, files, zone] = await Promise.all([
    listMarketingStrategyPosts(version, prisma, timeZone),
    listMarketingStrategyFiles(version),
    timeZone,
  ]);
  return { version, posts, files, timeZone: zone };
}

export type CmoProductionCalendar = Awaited<
  ReturnType<typeof readCmoProductionCalendar>
>;

export async function readCmoProduction(
  cuso: Cuso,
  context: {
    connected: ReadonlySet<string> | Promise<ReadonlySet<string>>;
    subscribed: boolean | Promise<boolean>;
    now: Date;
    onlyForEntryIds?: readonly string[];
    level?: CmoVolumeLevel | Promise<CmoVolumeLevel>;
    videoSettings?: CmoVideoSettings;
    readMediaJobs?: (versionId: string) => Promise<CmoMediaJob[]>;
    calendar?: {
      version: MarketingStrategy;
      /** The version's plan, already parsed by the caller. */
      plan?: MarketingStrategyPlan | null;
      contents: Promise<CmoProductionCalendar>;
    } | null;
  },
): Promise<ProductionRead> {
  const { now } = context;
  // Only the approved version is made; a draft is never produced.
  const approved =
    context.calendar === undefined
      ? await approvedMarketingStrategy(cuso.projectId)
      : (context.calendar?.version ?? null);
  const plan =
    context.calendar?.plan !== undefined
      ? context.calendar.plan
      : parseMarketingPlan(approved?.plan);
  const approvedAt = approved?.approvedAt ?? null;
  if (!approved || !plan || !approvedAt)
    return {
      status: {
        state: "waiting",
        ready: 0,
        total: 0,
        written: 0,
        pictured: 0,
        needPictures: 0,
        finishedAt: null,
        pillars: null,
        level: "all_in",
        beyondPlan: [],
        parkedForChannel: [],
        upcomingForHorizon: [],
        horizonDays: CMO_PRODUCTION_HORIZON_DAYS,
        horizonUntil: null,
        withoutPicture: [],
        unreadyFrom: null,
        retryAt: null,
        writerFailed: false,
        floor: null,
      },
      version: null,
      strategy: plan,
      approvedAt,
      pieces: [],
      strategyPieces: [],
      activeVideoHarnessIds: new Set(),
      missing: [],
      pending: [],
      pieceEntryIds: new Map(),
      postRevisions: new Map(),
      unpublishedCopyIdsByParent: new Map(),
      failedMedia: new Set(),
      runs: [],
      working: false,
      restart: false,
    };
  // cmo-v22: Core writes the month after payment, from its own first day.
  const byCore = cmoMonthByCore(plan);
  // The month is written at the top volume; the plan bought decides how much
  // of it is made, and a bigger plan makes more of the same month.
  const productionRunsRead = Promise.all([
    context.level !== undefined
      ? Promise.resolve(context.level)
      : cmoPlanLevel(cuso.projectId, now),
    context.subscribed,
  ]).then(async ([level, subscribed]) => {
    if (!subscribed) return { level, state: "waiting" } as const;
    // Paid: Core writes the month's calendar before any piece is made. A
    // month Core stopped writing is stuck on our side, with no retry time.
    if (byCore && cmoMonthCalendarStopped(plan.monthWriter, level))
      return { level, state: "stuck" } as const;
    // Still planning, with the time of the next write when Core is waiting
    // between tries, so the owner reads the wait and not a bare "planning".
    if (byCore && !cmoMonthCalendarWritten(plan.monthWriter, level))
      return cuso.productionPausedAt
        ? ({ level, state: "paused" } as const)
        : ({
            level,
            state: "planning",
            planningRetryAt: cmoMonthCalendarRetryAt(
              plan.monthWriter,
              level,
              now,
            ),
          } as const);
    // A follow-up a run left behind (wait_for) works on the same pieces, and an
    // active foreground owner chat turn can still edit posts or report updates.
    // Only the follow-up makes the month read as running; the chat turn only
    // holds back a new run, so a stopped month stays stopped while the owner chats.
    const [[runsNow, all], following, ownerChatting] = await Promise.all([
      // Runs' createdAt is PostgreSQL time, so their day is measured on it.
      databaseNow().then(
        async (runsNow) =>
          [
            runsNow,
            await productionRuns(cuso.sokoBotId, approvedAt, runsNow),
          ] as const,
      ),
      prisma.sokoBotTurn.count({
        where: {
          sokoBotId: cuso.sokoBotId,
          status: { in: [...RUN_ACTIVE] },
          clientTurnId: { startsWith: "watch:" },
        },
      }),
      prisma.sokoBotTurn.count({
        where: {
          sokoBotId: cuso.sokoBotId,
          status: { in: [...RUN_ACTIVE] },
          source: "CHAT",
          parentTurnId: null,
        },
      }),
    ]);
    return {
      level,
      state: "started",
      runsNow,
      all,
      following,
      ownerChatting,
    } as const;
  });
  const [{ posts, files, timeZone }, runsRead, jobs, connected, videoSettings] =
    await Promise.all([
      context.calendar?.contents ?? readCmoProductionCalendar(approved),
      productionRunsRead,
      context.readMediaJobs?.(approved.id) ??
        listCmoMediaJobs(cuso.projectId, approved.id, {
          includePrompts: false,
        }),
      context.connected,
      context.videoSettings !== undefined
        ? Promise.resolve(context.videoSettings)
        : typeof prisma.project?.findUnique === "function"
          ? getCmoVideoSettings(cuso.projectId)
          : Promise.resolve(undefined),
    ]);
  const { level } = runsRead;
  const strategyPieces = strategySocialPieces(posts, videoSettings);
  const activeVideoHarnessIds = cmoActiveVideoHarnessIds(
    strategyPieces,
    jobs ?? [],
  );
  const pieceEntryIds = new Map<string, string>();
  const postRevisions = new Map<string, number>();
  const unpublishedCopyIdsByParent = new Map<string, string[]>();
  for (const post of posts) {
    if (post.entryId) {
      pieceEntryIds.set(post.entry.id, post.entryId);
    }
    postRevisions.set(post.entry.id, post.revision);
    if (
      post.entryId &&
      !post.entry.videoOf &&
      (!postRevisions.has(post.entryId) || post.entry.status !== "skipped")
    ) {
      postRevisions.set(post.entryId, post.revision);
    }
    if (
      post.entry.videoOf &&
      post.status &&
      (UNPUBLISHED_POST_STATUSES as readonly string[]).includes(post.status)
    ) {
      const existing = unpublishedCopyIdsByParent.get(post.entry.videoOf);
      if (existing) existing.push(post.entry.id);
      else unpublishedCopyIdsByParent.set(post.entry.videoOf, [post.entry.id]);
    }
  }
  const strategy = withPostsByHand(
    withMarketingFiles(withSocialPostCalendar(plan, posts), files),
    await cmoPostingByHand(cuso, now),
    connected,
  );
  const {
    active: pieces,
    parked,
    upcoming,
    inPlan,
    beyondPlan,
    horizonUntil,
  } = cmoProductionQueue(
    strategy,
    posts,
    timeZone,
    connected,
    level,
    now,
    videoSettings,
    context.onlyForEntryIds
      ? { ids: context.onlyForEntryIds, pieceEntryIds }
      : undefined,
  );
  const parkedForChannel = parked.map((piece) => piece.id);
  const upcomingForHorizon = upcoming.map((piece) => piece.id);
  const publishing = cmoPublishingStatus(pieces, parked, connected);
  const ready = cmoReadyPieceIds(pieces, connected);
  const unready = pieces.filter((piece) => !ready.has(piece.id));
  const media = new Map(
    pieces.map((piece) => [piece.id, cmoMediaState(piece, jobs)]),
  );
  const failedMedia = new Set(
    pieces.flatMap((piece) =>
      media.get(piece.id) === "failed" ? [piece.id] : [],
    ),
  );
  // A picture that failed on every visual Cuso wrote stays a draft without
  // one: entry.fyi's X post, 2026-11-22, failed the brand check on four
  // visuals (24 pictures) and held the whole month back.
  const withoutPicture = unready.filter(
    (piece) =>
      media.get(piece.id) === "review_failed" ||
      (failedMedia.has(piece.id) &&
        (piece.draft?.trim() || piece.fileId) &&
        cmoFailedVisuals(piece, jobs) >= CMO_PICTURE_VISUALS),
  );
  const missing = unready.filter((piece) => !withoutPicture.includes(piece));
  const unreadyFrom =
    missing
      .map((piece) => piece.date)
      .filter(Boolean)
      .sort()[0] ?? null;
  // A written piece whose picture Core is making waits for Core, not a run.
  const pending = missing.filter(
    (piece) =>
      !(
        (piece.draft?.trim() || piece.fileId) &&
        media.get(piece.id) === "making"
      ),
  );
  const check = parseCmoMonthReview(approved.monthReview);
  const pillarsOf = (runs: ProductionRun[]) =>
    check
      ? {
          shares: cmoPillarShares(strategy.pillars, check),
          rewriting:
            check.round === 1 &&
            (runs.some(
              (run) =>
                run.clientTurnId === check.rewriteRunId &&
                RUN_ACTIVE.has(run.status),
            ) ||
              ((check.rewriteQueue?.length ?? 0) > 0 &&
                runs.some((run) => run.clientTurnId === check.rewriteRunId))),
        }
      : null;
  const isPost = (channel: string) =>
    (CMO_CHANNELS as Record<string, { owner: string }>)[channel.toLowerCase()]
      ?.owner === "connect";
  const floor = byCore
    ? {
        promised: Math.max(
          0,
          cmoMonthFloor(plan.channels, level).total -
            (plan.monthWriter?.start
              ? cmoQuietDayShortfall(plan, level, plan.monthWriter.start)
              : 0),
        ),
        // A post the owner paused counts as theirs to hold back.
        made: strategy.calendar.filter(
          (entry) =>
            isPost(entry.channel) &&
            (entry.status === "skipped" ||
              (inPlan.made.has(entry.id) &&
                (entry.status === "published" ||
                  ready.has(entry.id) ||
                  withoutPicture.some((piece) => piece.id === entry.id)))),
        ).length,
      }
    : null;
  const steps = cmoProductionSteps(pieces);
  const currentProgress: RunProgress = {
    ready: ready.size,
    written: steps.written,
  };
  /** When a stopped month's next run starts. */
  let retryAt: string | null = null;
  let writerFailed = false;
  let restart = false;
  const read = (
    state: CmoProductionStatus["state"],
    runs: ProductionRun[] = [],
    working = false,
  ): ProductionRead => ({
    status: {
      state,
      ...(publishing && state !== "planning" && state !== "waiting"
        ? { publishing }
        : {}),
      ready: ready.size,
      total: pieces.length,
      ...steps,
      finishedAt:
        state === "ready"
          ? (runs
              .find((run) => run.status === "COMPLETED")
              ?.completedAt?.toISOString() ?? null)
          : null,
      pillars: pillarsOf(runs),
      level,
      beyondPlan,
      parkedForChannel,
      upcomingForHorizon,
      horizonDays: CMO_PRODUCTION_HORIZON_DAYS,
      horizonUntil,
      withoutPicture: withoutPicture.map((piece) => piece.id),
      unreadyFrom,
      retryAt,
      writerFailed,
      floor,
    },
    version: approved,
    strategy,
    approvedAt,
    pieces,
    strategyPieces,
    activeVideoHarnessIds,
    missing,
    pending,
    pieceEntryIds,
    postRevisions,
    unpublishedCopyIdsByParent,
    failedMedia,
    runs,
    working,
    restart,
  });
  if (runsRead.state !== "started") {
    writerFailed = runsRead.state === "stuck";
    if (runsRead.state === "planning") retryAt = runsRead.planningRetryAt;
    return read(runsRead.state);
  }
  const { runsNow, all, following, ownerChatting } = runsRead;
  const prefix = approvalRunPrefix(cuso.sokoBotId, approvedAt);
  const runs = all.filter((run) => run.clientTurnId.startsWith(prefix));
  const producing =
    Boolean(all[0] && RUN_ACTIVE.has(all[0].status)) || following > 0;
  const working = producing || ownerChatting > 0;
  if (missing.length === 0) return read("ready", runs, working);
  // A run the pause stopped may still be ending: the month reads paused.
  if (cuso.productionPausedAt) return read("paused", runs, producing);
  if (producing) return read("running", runs, true);
  // Every piece has its words and visual: Core is making the pictures.
  if (pending.length === 0) return read("running", runs, working);
  // Only this approval's runs count: a version approved the same day as an
  // earlier one once found the cap used up and waited until morning.
  const idle = runs.filter(
    (run, index) =>
      runsNow.getTime() - run.createdAt.getTime() < DAY_MS &&
      !madeProgress(
        run,
        index === 0 ? currentProgress : progressAtStart(runs[index - 1]!),
      ),
  );
  // The last run finished without making a single piece ready or writing any
  // new piece (images refused, a tool down): Core waits a few hours and tries
  // again, not a day. A run that crashed (a model or network error) is tried
  // at once.
  const last = runs[0];
  const lastStart = last ? progressAtStart(last) : null;
  const stalled =
    last?.status === "COMPLETED" &&
    lastStart !== null &&
    !madeProgress(last, currentProgress);
  const capped = idle.length >= CMO_PRODUCTION_RUNS_PER_DAY;
  const ended = last?.completedAt ?? last?.createdAt ?? approvedAt;
  // Four runs that made nothing, or one that ended without making anything:
  // the next waits three hours, never a day. A CodePat test copy, 2026-11-21,
  // lives 10 hours and stalled at 67 of 171 behind a day-long wait.
  // A network connected since the last run opens pieces that run could not
  // make: the next run is due now. cmo.xyz, 2026-12-20, connected X and
  // waited three hours behind a samples-only run that made nothing.
  const backOff =
    (capped || stalled) && !(await connectedSince(cuso.projectId, ended));
  const due = backOff
    ? new Date(ended.getTime() + CMO_PRODUCTION_RETRY_MS)
    : ended;
  if (runsNow < due) {
    retryAt = due.toISOString();
    writerFailed = last ? await writerWroteNothing(last.id) : false;
    return read("stuck", runs, working);
  }
  restart = backOff;
  // Every sync tries to start a run; one that has not started in half an
  // hour after it was due keeps failing, and the owner should not read
  // "about to start".
  if (runsNow.getTime() - due.getTime() > CMO_PRODUCTION_START_GRACE_MS)
    return read("blocked", runs, working);
  return read("starting", runs, working);
}

/**
 * Moves the month's production on: starts it once the strategy is approved
 * and paid for, and starts another run for what an ended run left missing.
 * Safe to call any time and from anywhere; it is a no-op while a run works.
 */
export async function advanceCmoProduction(
  loaded: Cuso,
  now: Date = new Date(),
  options: AdvanceCmoProductionOptions = {},
): Promise<CmoProductionStatus> {
  // The sync loads every Cuso once; an owner can pause while it works through them.
  const cuso: Cuso = {
    ...loaded,
    productionPausedAt: await currentCmoProductionPause(loaded),
  };
  const connected = await cmoConnectedChannels(cuso.projectId);
  const {
    status: current,
    version,
    strategy,
    approvedAt,
    pieces,
    strategyPieces,
    missing,
    pending,
    pieceEntryIds,
    postRevisions,
    failedMedia,
    runs,
    working,
    restart,
  } = await readCmoProduction(cuso, {
    connected,
    subscribed: await isCmoSubscribed(cuso),
    now,
    onlyForEntryIds: options.onlyForEntryIds,
  });
  // Paused by the owner: no run, picture, calendar write or review until he resumes.
  if (cuso.productionPausedAt) return current;
  const scopeIds = options.onlyForEntryIds
    ? new Set(options.onlyForEntryIds)
    : null;
  const inScope = (piece: CmoPiece) =>
    !scopeIds || matchesCmoProductionEntryScope(piece, scopeIds, pieceEntryIds);
  const scopedPieces = scopeIds ? pieces.filter(inScope) : pieces;
  const scopedMissing = scopeIds ? missing.filter(inScope) : missing;
  const scopedPending = scopeIds ? pending.filter(inScope) : pending;
  if (
    (scopeIds && scopedMissing.length === 0) ||
    (options.onlyIfPending && (working || scopedMissing.length === 0))
  ) {
    return current;
  }
  if (current.state === "planning" && version && strategy?.monthWriter) {
    if (cmoMonthCalendarDue(strategy.monthWriter, current.level, now))
      kickCmoMonthCalendar(cuso, version.id, current.level);
    else if (
      cmoMonthCalendarOutOfTries(strategy.monthWriter, current.level, now)
    )
      await stopCmoMonthCalendar(cuso, version.id, current.level, now);
    return current;
  }
  let versionFlags:
    | Promise<Awaited<ReturnType<typeof cmoBotVersionFlags>>>
    | undefined;
  const loadVersionFlags = () =>
    (versionFlags ??= cmoBotVersionFlags(cuso.sokoBotId));
  // Core makes the pictures from the visuals saved so far, runs or no runs.
  if (version && current.state !== "waiting") {
    const flags = await loadVersionFlags();
    await advanceCmoMedia(
      {
        cuso,
        strategy,
        versionId: version.id,
        connected,
        pieceEntryIds,
        channelHistory: strategyPieces.filter(
          (piece) => piece.status === "published",
        ),
        schedulesEveryPost: flags.coreWrites,
        picksPictures: flags.picksPictures,
        checksPostFaults: flags.checksPostFaults,
        referenceShortVideos: flags.referenceShortVideos,
        ...(scopeIds ? { allPieces: pieces } : {}),
        ...(options.harnessChain ? { harnessChain: options.harnessChain } : {}),
      },
      scopedPieces,
    ).catch((error: unknown) => {
      // Media errors can quote a prompt or a post, so only name and code.
      recordCoreWarning(
        { operation: "cmo_media", sokoBot: { id: cuso.sokoBotId } },
        {
          message: "CMO pictures did not move on this round",
          why: "Advancing the month's pictures threw",
          fix: "The next production sync tries again. If it repeats, look up the error name and code under failure.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    });
  }
  if (!strategy || !approvedAt || working) return current;
  const filterPendingForRun = async () => {
    const schedulesEveryPost = (await loadVersionFlags()).coreWrites;
    return scopedPending.filter((piece) =>
      cmoPieceNeedsProductionRun(piece, {
        connected,
        failedMedia,
        schedulesEveryPost,
      }),
    );
  };
  let scopedRunPending = scopedPending;
  if (options.onlyIfPending || scopeIds) {
    scopedRunPending = await filterPendingForRun();
    if (scopedRunPending.length === 0) return current;
  }
  const turnSnapshot: CmoProductionTurnSnapshot | undefined =
    version && approvedAt
      ? {
          versionId: version.id,
          approvedAtMs: approvedAt.getTime(),
          postRevisions: Object.fromEntries(postRevisions),
          ...(scopeIds ? { entryIds: [...scopeIds] } : {}),
        }
      : undefined;
  // A made month is reviewed for its pillars, skills and voice, and the
  // pieces that miss are rewritten once.
  if (current.state === "ready" && version) {
    await alertCmoMonthBelowFloor(cuso, version.id, current, now);
    const needsReviewFacts = cmoMonthReviewNeedsFacts(
      version.monthReview,
      runs,
    );
    const brain = parseBrandBrain((await getBrandBrain(cuso.projectId))?.body);
    const [site, industry] =
      brain && needsReviewFacts
        ? await Promise.all([
            readCmoSitePages(cuso.projectId).catch(() => null),
            readCmoIndustry(cuso.projectId).catch(() => null),
          ])
        : [null, null];
    const reviewVersionId = (await loadVersionFlags()).versionId;
    // A rewrite of the script would create another paid job under a new key.
    const heldVideos = new Set(
      pieces
        .filter(
          (piece) =>
            current.withoutPicture.includes(piece.id) &&
            (cmoPieceIsVideo(piece) || cmoPieceIsTalking(piece)),
        )
        .map((piece) => piece.id),
    );
    const reviewOutcome = await advanceCmoMonthReview({
      sokoBotId: cuso.sokoBotId,
      projectId: cuso.projectId,
      versionId: reviewVersionId,
      businessName: cuso.businessName,
      version,
      strategy: {
        pillars: strategy.pillars,
        calendar: strategy.calendar.filter(
          (entry) =>
            !heldVideos.has(entry.id) &&
            !(entry.videoOf && heldVideos.has(entry.videoOf)),
        ),
      },
      voice: brain?.voice ?? null,
      facts: brain
        ? needsReviewFacts
          ? cmoBrandFacts(brain, strategy.offer, {
              sitePages: site?.pages,
              industry: industry?.items,
              citedIndustryIds: new Set(
                strategy.calendar.flatMap((entry) => entry.sourceIds ?? []),
              ),
            })
          : cmoBrandFacts(brain, strategy.offer)
        : null,
      runs,
      runIdPrefix: approvalRunPrefix(cuso.sokoBotId, approvedAt),
      ready: current.ready,
      now,
      startRewrite: (message, clientTurnId) =>
        startProductionRun(cuso, message, clientTurnId, {
          title: `Rewrite pieces that miss the strategy for ${cuso.businessName}`,
          snapshot: turnSnapshot,
        }),
    });
    if (reviewOutcome !== "pending") {
      await notifyCmoMonthReady(
        cuso,
        version.id,
        strategy,
        approvedAt,
        current,
        now,
      );
    }
    return current;
  }
  if (current.state !== "starting" && current.state !== "blocked")
    return current;
  if (!options.onlyIfPending && !scopeIds) {
    scopedRunPending = await filterPendingForRun();
  }
  if (scopedRunPending.length === 0) return current;
  const attempt = runs.length + 1;
  const runId = `${approvalRunPrefix(cuso.sokoBotId, approvedAt)}${attempt}:`;
  // A run's end and the sync both move production on. NMKR's test copy,
  // 2026-11-21: both read "starting" and each started attempt 3.
  const brain = parseBrandBrain((await getBrandBrain(cuso.projectId))?.body);
  const praise = await cmoPraiseOnly(cmoProofPoints(brain));
  if (praise.costUsd > 0)
    await recordSokoBotCheckUsage({
      sokoBotId: cuso.sokoBotId,
      key: `cmo-production-proof:${runId}`,
      costUsd: praise.costUsd,
    }).catch(() => undefined);
  const flags = await loadVersionFlags();
  const message = cmoProductionMessage({
    businessName: cuso.businessName,
    strategy,
    pending: scopedRunPending,
    connected,
    attempt,
    topUp: runs.some((run) => run.status === "COMPLETED"),
    proof: praise.points,
    failedMedia,
    styles: referenceLibraryAvailable(),
    coreWrites: flags.coreWrites,
    skillsById: flags.skillsById,
    ...(scopeIds ? { scoped: true } : {}),
  });
  const started = await onlyOnce(cuso, runId, () =>
    startProductionRun(
      cuso,
      message,
      `${runId}${runProgressSuffix(current.ready, current.written)}`,
      {
        snapshot: turnSnapshot,
        recovery: restart || runs[0]?.status === "FAILED",
      },
    ),
  );
  if (started && restart)
    recordCoreError(
      { operation: "cmo_production", sokoBot: { id: cuso.sokoBotId } },
      {
        message: "A CMO month stopped and Core restarted it",
        why: `The last run made nothing ready or written; after waiting Core started run ${attempt} with ${current.total - current.ready} of ${current.total} pieces missing`,
        fix: "Read this Cuso's production turns and project_image_job rows for the approved version: a run that ends without making pieces, or pictures that keep failing their check.",
      },
      {
        alert: "cmo_month_unfinished",
        attempt,
        ready: current.ready,
        total: current.total,
        missingBreakdown: cmoMissingPieceBreakdown(
          scopedMissing,
          failedMedia,
          connected,
        ),
      },
    );
  return started ? { ...current, state: "running" } : current;
}

/** Non-PII counts of why unready pieces are still missing, for `cmo_month_unfinished`. */
export function cmoMissingPieceBreakdown(
  missing: readonly CmoPiece[],
  failedMedia: ReadonlySet<string>,
  connected: ReadonlySet<string>,
): {
  unwritten: number;
  noVisual: number;
  failedMedia: number;
  making: number;
  unscheduled: number;
  byChannel: Record<string, number>;
} {
  let unwritten = 0;
  let noVisual = 0;
  let failed = 0;
  let making = 0;
  let unscheduled = 0;
  const byChannel: Record<string, number> = {};
  for (const piece of missing) {
    byChannel[piece.channel] = (byChannel[piece.channel] ?? 0) + 1;
    if (!piece.draft?.trim() && !piece.fileId) {
      unwritten += 1;
      continue;
    }
    if (failedMedia.has(piece.id)) {
      failed += 1;
      continue;
    }
    const needsMedia =
      cmoPieceNeedsMedia(piece) && !cmoPieceMediaComplete(piece, piece.media);
    if (needsMedia) {
      const hasVisual = needsScriptInsteadOfVisual(piece)
        ? Boolean(piece.script?.trim())
        : Boolean(piece.visual?.trim() || piece.slides?.some((s) => s.trim()));
      if (hasVisual) making += 1;
      else noVisual += 1;
      continue;
    }
    if (
      connected.has(piece.channel) &&
      piece.status !== "scheduled" &&
      !isCmoOwnerConfirmedChannel(piece.channel)
    ) {
      unscheduled += 1;
    }
  }
  return {
    unwritten,
    noVisual,
    failedMedia: failed,
    making,
    unscheduled,
    byChannel,
  };
}

/**
 * cmo-v22's promise: a made month holds at least the plan's floor of posts.
 * Core says so once per approved version when it falls short.
 */
async function alertCmoMonthBelowFloor(
  cuso: Cuso,
  versionId: string,
  status: CmoProductionStatus,
  now: Date,
): Promise<void> {
  if (
    !status.floor ||
    status.upcomingForHorizon.length > 0 ||
    status.floor.made >= status.floor.promised
  )
    return;
  const alerted = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE id = ${versionId}::uuid FOR UPDATE`;
    const version = await tx.marketingStrategy.findUnique({
      where: { id: versionId },
      select: { plan: true },
    });
    const plan = parseMarketingPlan(version?.plan);
    if (!plan?.monthWriter || plan.monthWriter.floorAlertAt) return false;
    await tx.marketingStrategy.update({
      where: { id: versionId },
      data: {
        plan: jsonInput({
          ...plan,
          monthWriter: { ...plan.monthWriter, floorAlertAt: now.toISOString() },
        }),
      },
    });
    return true;
  });
  if (alerted)
    recordCoreError(
      { operation: "cmo_production", sokoBot: { id: cuso.sokoBotId } },
      {
        message:
          "A paid CMO month was made with fewer posts than its plan promises",
        why: `${status.floor.made} posts made against the plan's floor of ${status.floor.promised} (${status.level})`,
        fix: "Read this version's monthWriter and its Social posts: pieces skipped by the owner, posts without a picture, or a calendar short of the plan's rates.",
      },
      {
        alert: "cmo_month_below_floor",
        made: status.floor.made,
        promised: status.floor.promised,
      },
    );
}

/**
 * Emails the owner once per approved strategy version when all posts in the
 * active month finish generating. Guarded by `monthWriter.readyEmailSentAt`
 * under `FOR UPDATE` so concurrent syncs never send duplicates, and restricted
 * to versions approved within the last 7 days so legacy completed months never
 * trigger stale notifications.
 */
async function notifyCmoMonthReady(
  cuso: Cuso,
  versionId: string,
  strategy: MarketingStrategyPlan | null,
  approvedAt: Date | null,
  status: CmoProductionStatus,
  now: Date,
): Promise<void> {
  if (
    status.ready <= 0 ||
    !strategy?.monthWriter ||
    strategy.monthWriter.readyEmailSentAt
  ) {
    return;
  }
  if (approvedAt && now.getTime() - approvedAt.getTime() > 7 * DAY_MS) {
    return;
  }
  const { renderCmoMonthReadyEmail } = await import("@sokosumi/email");
  try {
    if (await isEvalWorkspaceNow(prisma, cuso.workspaceId)) return;
    const recipientId = await cmoRunnerUserId(cuso);
    if (!recipientId) return;
    const user = await prisma.user.findUnique({
      where: { id: recipientId },
      select: { email: true, name: true },
    });
    if (!user?.email) return;

    const claimed = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE id = ${versionId}::uuid FOR UPDATE`;
      const version = await tx.marketingStrategy.findUnique({
        where: { id: versionId },
        select: { plan: true },
      });
      const plan = parseMarketingPlan(version?.plan);
      if (!plan?.monthWriter || plan.monthWriter.readyEmailSentAt) return false;
      await tx.marketingStrategy.update({
        where: { id: versionId },
        data: {
          plan: jsonInput({
            ...plan,
            monthWriter: {
              ...plan.monthWriter,
              readyEmailSentAt: now.toISOString(),
            },
          }),
        },
      });
      return true;
    });
    if (!claimed) return;

    const actionUrl = `${getEnv().CMO_APP_BASE_URL.replace(/\/+$/, "")}/calendar?project=${encodeURIComponent(cuso.projectId)}`;
    const rendered = await renderCmoMonthReadyEmail({
      actionUrl,
      businessName: cuso.businessName,
      cusoName: "Cuso",
      locale: "en",
      readyCount: status.ready,
      recipientName: user.name,
    });
    await sendEmail({
      from: cmoEmailFrom(getEnv()),
      to: user.email,
      tag: "cmo-month-ready",
      subject: rendered.subject,
      html: rendered.html,
    });
  } catch (error) {
    recordCoreWarning(
      { operation: "cmo_production", sokoBot: { id: cuso.sokoBotId } },
      {
        message: "Could not send CMO month-ready notification email",
        why: "Rendering or delivering the month-ready email threw",
        fix: "Check email client health and failure details; production state is unaffected.",
      },
      { failure: messageSafeErrorFields(error) },
    );
  }
}

/**
 * How many runs start at once on an instance. Each start holds its lock's
 * connection while `start` takes more from the same pool of ten: ten starts
 * side by side would each wait for an eleventh connection.
 */
const productionStarts = pLimit(3);

/**
 * Starts the run unless this attempt already has one, holding a lock per
 * Cuso so two callers cannot both start it.
 */
async function onlyOnce(
  cuso: Pick<Cuso, "sokoBotId" | "projectId">,
  attemptPrefix: string,
  start: () => Promise<string>,
): Promise<boolean> {
  return productionStarts(() => startOnlyOnce(cuso, attemptPrefix, start));
}

/**
 * The lock a run start holds while it starts, and a pause while it pauses: a
 * pause either lands first and the start sees it, or waits for the started
 * run and stops it.
 */
export function cmoProductionLockKey(sokoBotId: string): string {
  return `cmo-production:${sokoBotId}`;
}

/**
 * The owner's pause as the database holds it now. A Cuso moved to a version
 * that cannot resume would stay paused for good, so his pause is lifted.
 */
export async function currentCmoProductionPause(
  cuso: Pick<Cuso, "sokoBotId" | "projectId">,
): Promise<Date | null> {
  const project = await prisma.project.findUnique({
    where: { id: cuso.projectId },
    select: { cmoProductionPausedAt: true },
  });
  const pausedAt = project?.cmoProductionPausedAt ?? null;
  if (!pausedAt) return null;
  const bot = await prisma.sokoBot.findUnique({
    where: { id: cuso.sokoBotId },
    select: { versionId: true },
  });
  if (cmoPausesProduction(getSokoBotVersion(bot?.versionId ?? null)))
    return pausedAt;
  await prisma.project.updateMany({
    where: { id: cuso.projectId, cmoProductionPausedAt: pausedAt },
    data: { cmoProductionPausedAt: null },
  });
  return null;
}

function startOnlyOnce(
  { sokoBotId, projectId }: Pick<Cuso, "sokoBotId" | "projectId">,
  attemptPrefix: string,
  start: () => Promise<string>,
): Promise<boolean> {
  return prisma.$transaction(
    async (tx) => {
      const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${cmoProductionLockKey(sokoBotId)}::TEXT, 0)) AS locked
      `;
      if (!lock?.locked) return false;
      const paused = await tx.project.count({
        where: { id: projectId, cmoProductionPausedAt: { not: null } },
      });
      if (paused > 0) return false;
      const existing = await tx.sokoBotTurn.count({
        where: { sokoBotId, clientTurnId: { startsWith: attemptPrefix } },
      });
      if (existing > 0) return false;
      const activeChat = await tx.sokoBotTurn.count({
        where: {
          sokoBotId,
          source: "CHAT",
          parentTurnId: null,
          status: { in: [...RUN_ACTIVE] },
        },
      });
      if (activeChat > 0) return false;
      await start();
      return true;
    },
    { timeout: 60_000 },
  );
}

/**
 * Core's `maxDuration` (`apps/core/vercel.json`): Vercel kills an invocation
 * there, so a pass that started this long ago has exited with it.
 */
const INVOCATION_LIMIT_MS = 300_000;

interface KickedPass {
  /** Settles when the pass has exited. */
  done: Promise<void>;
  /** Settles `INVOCATION_LIMIT_MS` after the pass started. */
  stale: Promise<void>;
}

const lastCmoPass = new Map<string, KickedPass>();

/** Returns the pass's own result, even if its predecessor failed. */
function serializeCmoPass(
  sokoBotId: string,
  work: () => Promise<void>,
): Promise<void> {
  const previous = lastCmoPass.get(sokoBotId);
  let staleTimer: ReturnType<typeof setTimeout> | undefined;
  let becameStale!: () => void;
  const stale = new Promise<void>((resolve) => {
    becameStale = resolve;
  });
  const done = (
    previous
      ? Promise.race([previous.done, previous.stale]).catch(() => undefined)
      : Promise.resolve()
  )
    .then(() => {
      staleTimer = setTimeout(becameStale, INVOCATION_LIMIT_MS);
      staleTimer.unref();
      return work();
    })
    .finally(() => {
      clearTimeout(staleTimer);
      if (lastCmoPass.get(sokoBotId) === pass) lastCmoPass.delete(sokoBotId);
    });
  const pass = { done, stale };
  lastCmoPass.set(sokoBotId, pass);
  return done;
}

type OwedEntry = { key: string; cursorId: string };

function owedPrefix(sokoBotId: string): string {
  return `cmo-production-scope:${sokoBotId}:`;
}

const waitingKicks = new Map<
  string,
  {
    entries: OwedEntry[];
    done: Promise<void>;
    harnessChain: CreativeHarnessChainBudget;
  }
>();

async function acknowledgeCmoEntries(entries: OwedEntry[]): Promise<void> {
  if (entries.length)
    await prisma.syncMetadata.deleteMany({
      where: { key: { in: entries.map(({ key }) => key) } },
    });
}

/**
 * Starts production in the background; the caller's request does not wait.
 *
 * One pass per Cuso at a time on this instance. Every settled image and month
 * tool call kicks a pass, and each pass edits the same Social posts under the
 * Calendar lock: side by side, the passes of one burst hold the whole pool
 * while they wait for that lock. A pass starts when the one before it has
 * exited, or when that one is older than any invocation.
 *
 * A kick joins the waiting pass of its kind (all entries or scoped, pending
 * only or not) instead of adding one: a scoped kick adds its entries to it,
 * and every kick's invocation waits for the pass that covers it. Only a
 * scoped pass makes entries of a channel that is not connected, so scoped
 * entries stay owed until a pass with them finishes; `retryOwedCmoScopes`
 * runs the ones whose invocations are gone.
 */
export async function kickCmoProduction(
  sokoBotId: string,
  options?: AdvanceCmoProductionOptions,
): Promise<void> {
  const onlyIfPending = options?.onlyIfPending ?? false;
  const scoped = options?.onlyForEntryIds;
  // The pass may wait minutes for the one before it, in the same invocation.
  const harnessChain = options?.harnessChain ?? { startedAtMs: Date.now() };
  const kind = `${owedPrefix(sokoBotId)}${onlyIfPending}:`;
  const key = `${kind}${scoped ? "scoped" : "all"}`;
  const entries = [...new Set(scoped)].map((cursorId) => ({
    key: kind + crypto.randomUUID(),
    cursorId,
  }));
  if (entries.length) {
    const lastSyncedAt = new Date();
    await prisma.syncMetadata.createMany({
      data: entries.map((entry) => ({ ...entry, lastSyncedAt })),
    });
  }
  const equal = waitingKicks.get(key);
  if (equal) {
    equal.entries.push(...entries);
    if (!options?.harnessChain) {
      // A fresh request/webhook brings a fresh invocation budget.
      equal.harnessChain = harnessChain;
    } else {
      // Merge conservatively so concurrent completions never under-count invocation age,
      // local starts, or assume an 800s sync budget when either side is a 240s default invocation.
      const mergedBudgetMs =
        equal.harnessChain.lambdaBudgetMs === undefined &&
        options.harnessChain.lambdaBudgetMs === undefined
          ? undefined
          : Math.min(
              equal.harnessChain.lambdaBudgetMs ??
                CREATIVE_HARNESS_LAMBDA_BUDGET_MS,
              options.harnessChain.lambdaBudgetMs ??
                CREATIVE_HARNESS_LAMBDA_BUDGET_MS,
            );
      equal.harnessChain = {
        startedAtMs: Math.min(
          equal.harnessChain.startedAtMs,
          options.harnessChain.startedAtMs,
        ),
        ...(mergedBudgetMs !== undefined
          ? { lambdaBudgetMs: mergedBudgetMs }
          : {}),
      };
    }
    waitUntil(equal.done);
    return;
  }
  const waiting = {
    entries,
    done: Promise.resolve(),
    harnessChain,
  };
  const done = runAsBackgroundWork(() =>
    serializeCmoPass(sokoBotId, async () => {
      waitingKicks.delete(key);
      const cuso = await findCusoForBot(sokoBotId);
      const nextOptions = scoped
        ? {
            onlyIfPending,
            onlyForEntryIds: [
              ...new Set(entries.map(({ cursorId }) => cursorId)),
            ],
            harnessChain: waiting.harnessChain,
          }
        : { ...options, harnessChain: waiting.harnessChain };
      if (cuso) await advanceCmoProduction(cuso, undefined, nextOptions);
      await acknowledgeCmoEntries(entries);
    }).catch((error: unknown) => {
      // Production errors can quote the plan or a prompt: name and code.
      emitCoreWarning(
        {
          operation: "cmo_production",
          sokoBot: { id: sokoBotId },
          failure: messageSafeErrorFields(error),
        },
        {
          message: "CMO production did not start",
          why: "Advancing production threw",
          fix: "The next CMO production sync, every 10 minutes, tries again. If it repeats, look up the error name and code under failure.",
        },
      );
    }),
  );
  waiting.done = done;
  waitingKicks.set(key, waiting);
  waitUntil(done);
}

/**
 * The sync's retry of scoped kicks: entries a kicked pass did not finish (it
 * threw, or its invocation ended first), once every invocation that kicked
 * them is over. The sync's own pass has no scope and leaves them parked.
 */
export function retryOwedCmoScopes(
  cuso: Cuso,
  now = Date.now(),
): Promise<void> {
  return serializeCmoPass(cuso.sokoBotId, async () => {
    const prefix = owedPrefix(cuso.sokoBotId);
    const owed = await prisma.syncMetadata.findMany({
      where: {
        key: { startsWith: prefix },
        lastSyncedAt: { lte: new Date(now - INVOCATION_LIMIT_MS) },
      },
      select: { key: true, cursorId: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    for (const onlyIfPending of [false, true]) {
      const entries = owed.filter(
        (row): row is OwedEntry =>
          row.cursorId !== null &&
          row.key.startsWith(`${prefix}${onlyIfPending}:`),
      );
      if (!entries.length) continue;
      await advanceCmoProduction(cuso, undefined, {
        onlyIfPending,
        onlyForEntryIds: [...new Set(entries.map(({ cursorId }) => cursorId))],
      });
      await acknowledgeCmoEntries(entries);
    }
  });
}

// Schedules are Mainnet's: CMO updates its rhythms in Mainnet's schedule tables.
function mainnetSchedules(): NetworkDb {
  const scope = createNetworkScope("mainnet");
  return sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
}

/**
 * Points Cuso's own rhythms at his runner, so they keep acting as a current
 * member once the person who hired him left the business (ADR 0061).
 */
async function keepCmoRhythmsWithRunner(cuso: Cuso): Promise<void> {
  const runnerId = await cmoRunnerUserId(cuso);
  if (!runnerId) return;
  await mainnetSchedules().sokoBotSchedule.updateMany({
    where: {
      sokoBotId: cuso.sokoBotId,
      systemKey: { in: SOKO_BOT_CMO_RHYTHMS.map((schedule) => schedule.key) },
      OR: [
        { requestedByUserId: null },
        { requestedByUserId: { not: runnerId } },
      ],
    },
    data: { requestedByUserId: runnerId },
  });
}

/** The weekly SEO audit rides on this sync; its failure never holds back the month. */
async function keepCmoSeo(cuso: Cuso, now: Date): Promise<void> {
  if (!getSeoAnalysisExecution().enabled) return;
  try {
    // biome-ignore lint/plugin/no-dynamic-import-in-try: This optional sync logs failures and retries on a later sync.
    const { keepCmoSeoAudit } = await import(
      "@/services/cmo-seo-audit.service"
    );
    // biome-ignore lint/plugin/no-dynamic-import-in-try: This optional sync logs failures and retries on a later sync.
    const { verifyCmoSeoChanges } = await import(
      "@/services/cmo-seo-verify.service"
    );
    await keepCmoSeoAudit(cuso, now);
    await verifyCmoSeoChanges(cuso);
    // biome-ignore lint/plugin/no-dynamic-import-in-try: This optional sync logs failures and retries on a later sync.
    const { startCmoSeoReport } = await import(
      "@/services/cmo-seo-report.service"
    );
    await startCmoSeoReport(cuso, now);
  } catch (error) {
    recordCoreWarning(
      { operation: "cmo_seo_sync", sokoBot: { id: cuso.sokoBotId } },
      {
        message: "CMO SEO sync skipped a Cuso",
        why: "Keeping the weekly SEO audit, checking done page changes or starting the weekly SEO report threw",
        fix: "The next sync tries again. If it repeats, look up the error name and code under failure.",
      },
      { failure: messageSafeErrorFields(error) },
    );
  }
}

/** A Cuso that was let go is not in the sync below; his weekly SEO audit is paused here. */
async function pauseSeoAuditsOfEndedCusos(): Promise<void> {
  if (!getSeoAnalysisExecution().enabled) return;
  try {
    // biome-ignore lint/plugin/no-dynamic-import-in-try: This optional sync logs failures and retries on a later sync.
    const { pauseCmoSeoAuditsWithoutCuso } = await import(
      "@/services/cmo-seo-audit.service"
    );
    await pauseCmoSeoAuditsWithoutCuso();
  } catch (error) {
    recordCoreWarning(
      { operation: "cmo_seo_sync" },
      {
        message: "CMO SEO sync could not pause the audits of ended Cusos",
        why: "Pausing a weekly SEO audit whose Cuso was archived or deleted threw",
        fix: "The next sync tries again. Until then the audit can still run and charge 750 credits; pause its Task Schedule by hand if this repeats.",
      },
      { failure: messageSafeErrorFields(error) },
    );
  }
}

/** A new Cuso's first competitor check rides on this sync too. */
async function keepCmoCompetitors(cuso: Cuso, now: Date): Promise<void> {
  try {
    // biome-ignore lint/plugin/no-dynamic-import-in-try: This optional sync logs failures and retries on a later sync.
    const { keepCusoFirstCompetitorCheck } = await import(
      "@/services/cmo-competitors.service"
    );
    await keepCusoFirstCompetitorCheck(cuso, now);
  } catch (error) {
    // The error can quote a page or an article.
    recordCoreWarning(
      { operation: "cmo_competitor_sync", sokoBot: { id: cuso.sokoBotId } },
      {
        message: "CMO production sync skipped a Cuso's first competitor check",
        why: "Running the first competitor check or starting its watch run threw",
        fix: "The next sync tries again, and the weekly competitor sync checks him within the hour; a check is charged once. If it repeats, look up the error name and code under failure.",
      },
      { failure: messageSafeErrorFields(error) },
    );
  }
}

const commercialStarts = pLimit(2);
const COMMERCIAL_ANGLES = [
  "Start with a job almost done. Show the last obstacle and how the product removes it.",
  "Open on the result. Cut back to the moment a buyer doubted it was possible. Show the step that changed their mind.",
  "Follow one small detail the buyer cares about. Bring it back in the final reaction with a new meaning.",
  "Show a familiar workaround going wrong. Replace it with one real product action and a visible payoff.",
];

async function keepCmoCommercials(cuso: Cuso, now: Date): Promise<void> {
  if (!cuso.websiteUrl || (await currentCmoProductionPause(cuso))) return;
  const slot = await nextCmoCommercial(prisma, cuso.projectId, now);
  if (!slot) return;
  const [strategy, userId] = await Promise.all([
    approvedMarketingStrategy(cuso.projectId),
    cmoRunnerUserId(cuso),
  ]);
  const plan = parseMarketingPlan(strategy?.plan);
  if (!plan || !userId) return;
  const rotation =
    Math.floor(Date.parse(slot.week) / (7 * DAY_MS)) + slot.index;
  const pillar = plan.pillars.length
    ? plan.pillars[rotation % plan.pillars.length]
    : null;
  const prompt = [
    `Make a commercial for ${cuso.businessName}.`,
    plan.contentLanguage && `Write and speak in ${plan.contentLanguage}.`,
    `Focus on ${pillar?.name ?? plan.goals[0]}.`,
    plan.focus?.segment ?? plan.audience,
    plan.focus?.problem,
    plan.offer?.what ?? plan.summary,
    plan.offer?.action,
  ]
    .filter(Boolean)
    .join("\n");
  const { creditsPerCommercialVideo } = await import(
    "@/lib/image-studio/commercial-board"
  );
  const { createCommercialVideoJob } = await import(
    "@/services/image-studio-jobs.service"
  );
  await createCommercialVideoJob({
    projectId: cuso.projectId,
    workspaceId: cuso.workspaceId,
    userId,
    idempotencyKey: slot.idempotencyKey,
    forCmoMonth: true,
    prompt: plainExcerpt(prompt, 1200),
    angle: COMMERCIAL_ANGLES[rotation % COMMERCIAL_ANGLES.length]!,
    durationSeconds: 30,
    aspectRatio: "16:9",
    maxCredits: creditsPerCommercialVideo(30),
  });
}

const SYNC_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Each 10-minute cycle starts one Cuso further along, so a cycle that runs
 * out of time leaves out different Cusos each time, never the same newest ones.
 */
export function cmoSyncOrder<T>(hires: T[], now: Date): T[] {
  if (hires.length === 0) return hires;
  const start = Math.floor(now.getTime() / SYNC_INTERVAL_MS) % hires.length;
  return [...hires.slice(start), ...hires.slice(0, start)];
}

/** A step of the production sync that failed; the sync goes on without it. */
function syncStepFailed<T>(fallback: T, step: string): (error: unknown) => T {
  return failOpen(
    fallback,
    { operation: "cmo_production_sync", cmoSyncStep: step },
    {
      message: "A CMO production sync step failed",
      why: "The step threw; the sync went on without it",
      fix: "Read the failure fields on this event; the next sync (every few minutes) runs the step again.",
    },
  );
}

/** The cron: every Cuso with an approved plan, so new and missing pieces get made. */
export async function syncCmoProduction(
  shouldContinue: () => boolean = () => true,
  now: Date = new Date(),
  syncStartedAtMs: number = Date.now(),
): Promise<{ checked: number; skipped: number }> {
  const hires = cmoSyncOrder(await listCusosWithApprovedStrategy(), now);
  // Every Cuso's production pass comes first, before any other step: a Short
  // Video Harness run starts only where 600 s are left of the sync's 740, so
  // in the sync's first 140 s. A pass only starts jobs, which run in the
  // background; the steps after it can take minutes (2026-12-18 20:44, one
  // sync ran into its 275 s deadline).
  const advanced: Cuso[] = [];
  let skipped = 0;
  for (const cuso of hires) {
    if (!shouldContinue()) break;
    try {
      await serializeCmoPass(cuso.sokoBotId, async () => {
        await advanceCmoProduction(cuso, undefined, {
          harnessChain: {
            startedAtMs: syncStartedAtMs,
            lambdaBudgetMs: CREATIVE_HARNESS_SYNC_LAMBDA_BUDGET_MS,
          },
        });
      });
      advanced.push(cuso);
    } catch (error) {
      skipped += 1;
      cusoSkipped(cuso, error);
    }
  }
  await pauseSeoAuditsOfEndedCusos();
  // A hiring strategy left short gets its next finish turn (or its fit).
  await import("@/services/cmo-strategy.service")
    .then(({ resumeCmoMonthFinishes }) => resumeCmoMonthFinishes(now))
    .catch(syncStepFailed(undefined, "resume_month_finishes"));
  // An owner's change that crashed mid-apply is undone, so the next applies.
  await import("@/services/cmo-apply-changes.service")
    .then(({ recoverStaleCmoApplies }) => recoverStaleCmoApplies(now))
    .catch(syncStepFailed(undefined, "stale_applies"));
  // In the background from the start, so it has the whole run; one browser
  // a sync, so the site's pages wait for a sync without a brand capture.
  const capturing = await scheduleMissingCmoBrandIndex(hires).catch(
    syncStepFailed(true, "brand_index"),
  );
  if (!capturing)
    await scheduleCmoSitePages(hires, now).catch(
      syncStepFailed(undefined, "site_pages"),
    );
  // cmo-v21: the buyer's industry again from the 25th, before the 27th's strategy.
  await scheduleCmoIndustry(hires, now).catch(
    syncStepFailed(undefined, "industry"),
  );
  let checked = 0;
  for (const cuso of advanced) {
    if (!shouldContinue()) break;
    try {
      await keepCmoRhythmsWithRunner(cuso);
      await retryOwedCmoScopes(cuso, now.getTime());
      await keepCmoSeo(cuso, now);
      await keepCmoCompetitors(cuso, now);
      if (cuso.postsByHandSince) {
        await emailCmoPostsForToday(cuso, now).catch(
          syncStepFailed(false, "post_today_email"),
        );
      }
      waitUntil(
        runAsBackgroundWork(() =>
          commercialStarts(async () => {
            if (!shouldContinue()) return;
            await keepCmoCommercials(cuso, now);
            const { settleCmoCommercialReview } = await import(
              "@/services/cmo-commercials.service"
            );
            await settleCmoCommercialReview(cuso.projectId, now);
          }).catch(syncStepFailed(undefined, "commercial")),
        ),
      );
      checked += 1;
    } catch (error) {
      skipped += 1;
      cusoSkipped(cuso, error);
    }
  }
  return { checked, skipped };
}

/** One event per Cuso skipped; the error can quote the plan or a prompt. */
function cusoSkipped(cuso: Cuso, error: unknown): void {
  recordCoreWarning(
    { operation: "cmo_production_sync", sokoBot: { id: cuso.sokoBotId } },
    {
      message: "CMO production sync skipped a Cuso",
      why: "Advancing this Cuso's production or one of its sync steps threw",
      fix: "The next sync tries again. If it repeats, look up the error name and code under failure.",
    },
    { failure: messageSafeErrorFields(error) },
  );
}
