import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { isAPIError } from "better-auth/api";
import { HTTPException } from "hono/http-exception";
import { ComposioConfigError } from "@/clients/composio.client";
import {
  conflict,
  forbidden,
  notFound,
  serviceUnavailable,
} from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { tryUseLiveLogger } from "@/lib/evlog";
import { mapControlPlaneError } from "@/routes/v1/soko-bots/helpers";
import {
  cmoBrandMediaResponseSchema,
  cmoCalendarSchema,
  cmoCommentsSchema,
  cmoOverviewSchema,
  cmoOverviewShellSchema,
  cmoUpdatesSchema,
} from "@/schemas/cmo.schema";
import {
  CmoConflictError,
  CmoError,
  CmoForbiddenError,
  CmoNotFoundError,
  type CusoTarget,
} from "@/services/cmo-cuso.service";
import {
  type CmoOverview,
  type CmoOverviewShell,
  getCmoBrandMedia,
  getCmoCalendar,
  getCmoComments,
  getCmoOverview,
  getCmoOverviewShell,
  getCmoUpdates,
} from "@/services/cmo-overview.service";
import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";
import { chatUnread } from "./chat-unread";

function mapUpdate(update: CmoOverview["updates"][number]) {
  const {
    previousVersionId,
    versionId,
    revertedAt,
    turnId: _turnId,
    ...rest
  } = update;
  return {
    ...rest,
    revertible: !!previousVersionId && !!versionId && !revertedAt,
    revertedAt: revertedAt ?? null,
  };
}

export interface OverviewViewerOptions {
  canAdminRestart?: boolean;
}

function mapShellFields(
  overview: CmoOverview | CmoOverviewShell,
  options?: OverviewViewerOptions,
) {
  const { cuso } = overview;
  return {
    businessName: cuso.businessName,
    websiteUrl: cuso.websiteUrl,
    organizationSlug: overview.organizationSlug,
    projectName: overview.projectName,
    workspaceId: cuso.workspaceId,
    sokoBotId: cuso.sokoBotId,
    projectId: cuso.projectId,
    roomId: overview.roomId,
    botStatus: overview.botStatus,
    learning: overview.learning,
    work: overview.work,
    activity: overview.activity,
    brandVisual: overview.brandVisual,
    projectLogo: overview.projectLogo,
    presenterSet: overview.presenterSet,
    chatPictures: overview.chatPictures,
    videoSettings: overview.videoSettings,
    channelReviews: overview.channelReviews,
    seoReview: overview.seoReview,
    upgrade: overview.upgrade,
    onboardingStep: overview.onboardingStep,
    routines: overview.routines,
    timeZone: overview.timeZone,
    emailAsks: overview.emailAsks,
    subscriptionActive: overview.subscriptionActive,
    viewerCanApprove: overview.viewerCanApprove,
    canAdminRestart: options?.canAdminRestart ?? false,
    brandBrainUpdatedAt: cuso.brandBrainUpdatedAt,
    brandBrainConfirmedAt: cuso.brandBrainConfirmedAt,
    hiredAt: overview.hiredAt,
    drafts: overview.drafts,
    // Every field of the row, so a field the schema gains is never dropped here.
    channels: overview.channels.map(({ externalHandle, ...channel }) => ({
      ...channel,
      handle: externalHandle,
    })),
    connectChannelUrl: overview.connectChannelUrl,
    tiktokEnabled: overview.tiktokEnabled,
    postingMode: overview.postingMode,
    postsByHandPaused: overview.postsByHandPaused,
    adProviders: overview.adProviders,
    measurement: overview.measurement,
    mailingListSize: overview.mailingListSize,
    comments: overview.comments,
    ...(overview.commentsTotal !== undefined
      ? { commentsTotal: overview.commentsTotal }
      : {}),
    billing: overview.billing,
    posts: {
      draft: overview.posts.DRAFT ?? 0,
      scheduled:
        (overview.posts.SCHEDULED ?? 0) + (overview.posts.PUBLISHING ?? 0),
      published: overview.posts.PUBLISHED ?? 0,
      failed: (overview.posts.FAILED ?? 0) + (overview.posts.MISSED ?? 0),
    },
    calendarRevision: overview.calendarRevision,
    updatesRevision: overview.updatesRevision,
    createdAt: cuso.createdAt,
  };
}

function mapOverview(overview: CmoOverview, options?: OverviewViewerOptions) {
  return cmoOverviewSchema.parse({
    ...mapShellFields(overview, options),
    brandBrain: overview.brandBrain,
    brandMedia: overview.brandMedia,
    strategy: overview.strategy,
    strategyShort: overview.strategyShort,
    ...(overview.strategyCalendarIncomplete !== undefined
      ? { strategyCalendarIncomplete: overview.strategyCalendarIncomplete }
      : {}),
    // Never double-validate or double-serialize when approvedStrategy equals strategy.
    approvedStrategy:
      overview.approvedStrategy &&
      overview.approvedStrategy !== overview.strategy
        ? overview.approvedStrategy
        : null,
    media: overview.media,
    commercials: overview.commercials,
    postRevisions: overview.postRevisions,
    postMetrics: overview.postMetrics,
    ...(overview.humanApprovals !== undefined
      ? { humanApprovals: overview.humanApprovals }
      : {}),
    ...(overview.humanReviewRequests !== undefined
      ? { humanReviewRequests: overview.humanReviewRequests }
      : {}),
    strategyVersion: overview.strategyVersions[0] ?? null,
    strategyVersions: overview.strategyVersions,
    updates: overview.updates.map(mapUpdate),
    upNext: overview.upNext,
    production: overview.production,
  });
}

/** The overview of the Cuso a CMO call names. */
export async function requireOverview(
  target: CusoTarget,
  options?: OverviewViewerOptions,
) {
  const overview = await getCmoOverview(target);
  if (!overview) throw notFound("Cuso is not hired yet");
  return {
    ...mapOverview(overview, options),
    ...(await chatUnread(overview.roomId, target.userId, prisma)),
  };
}

/** The lightweight shell of the Cuso a CMO poll names. */
export async function requireOverviewShell(
  target: CusoTarget,
  options?: OverviewViewerOptions,
) {
  const shell = await getCmoOverviewShell(target);
  if (!shell) throw notFound("Cuso is not hired yet");
  return cmoOverviewShellSchema.parse({
    ...mapShellFields(shell, options),
    ...(await chatUnread(shell.roomId, target.userId, prisma)),
    strategyVersion: shell.strategyVersion,
  });
}

/** Windowed calendar, strategy, media, post revisions and production state. */
export async function requireCalendar(
  target: CusoTarget,
  options?: { from?: string; to?: string; commercialId?: string },
) {
  const calendar = await getCmoCalendar(target, options);
  if (!calendar) throw notFound("Cuso is not hired yet");
  const started = performance.now();
  const parsed = cmoCalendarSchema.parse(calendar);
  tryUseLiveLogger()?.set({
    cmoCalendarRead: { validateMs: Math.round(performance.now() - started) },
  });
  return parsed;
}

/** Paginated report updates for chat and results views. */
export async function requireUpdates(
  target: CusoTarget,
  options?: { limit?: number; before?: Date; beforeId?: string },
) {
  const page = await getCmoUpdates(target, options);
  if (!page) throw notFound("Cuso is not hired yet");
  return cmoUpdatesSchema.parse({
    updates: page.updates.map(mapUpdate),
    nextCursor: page.nextCursor,
    nextCursorId: page.nextCursorId,
    updatesRevision: page.updatesRevision,
  });
}

/** Paginated handled social comments across all connected networks. */
export async function requireComments(
  target: CusoTarget,
  options?: {
    limit?: number;
    cursor?: string;
    network?: string;
    status?: "replied" | "owner";
  },
) {
  const page = await getCmoComments(target, options);
  if (!page) throw notFound("Cuso is not hired yet");
  return cmoCommentsSchema.parse(page);
}

/** On-demand onboarding brand research media. */
export async function requireBrandMedia(target: CusoTarget) {
  const result = await getCmoBrandMedia(target);
  if (!result) throw notFound("Cuso is not hired yet");
  return cmoBrandMediaResponseSchema.parse(result);
}

export function rethrow(error: unknown): never {
  const kind =
    error instanceof CmoError && error.kind
      ? { kind: error.kind, extensions: error.extensions }
      : undefined;
  if (error instanceof CmoNotFoundError) throw notFound(error.message, kind);
  if (error instanceof CmoConflictError) throw conflict(error.message, kind);
  if (error instanceof CmoForbiddenError) throw forbidden(error.message, kind);
  // Hiring into a new organization: Better Auth's organization limit.
  if (
    isAPIError(error) &&
    error.body?.code === "YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS"
  ) {
    throw forbidden("You've reached the organization limit", {
      kind: CORE_API_ERROR_KINDS.ORGANIZATION_LIMIT_REACHED,
    });
  }
  if (
    error instanceof ComposioConfigError ||
    (error instanceof SokoBotIntegrationError &&
      error.kind === "NOT_CONFIGURED")
  ) {
    throw serviceUnavailable("Connecting this network is not set up");
  }
  if (error instanceof SokoBotIntegrationError) {
    if (error.kind === "NOT_FOUND") throw notFound("Not connected yet");
    throw serviceUnavailable(
      "Connecting is not working right now. Try again later.",
    );
  }
  // Cuso busy, paused or out of credits: as on the Soko Bot routes, in the
  // words of CMO.xyz, whose members only know Cuso.
  try {
    mapControlPlaneError(error);
  } catch (mapped) {
    if (!(mapped instanceof HTTPException)) throw mapped;
    const message = mapped.message.replace(SOKO_BOT, "Cuso");
    if (message === mapped.message) throw mapped;
    throw new HTTPException(mapped.status, { message, cause: mapped.cause });
  }
}

const SOKO_BOT = /\b(?:(?:this|the|a) )?(?:shared )?Soko Bot\b/gi;
