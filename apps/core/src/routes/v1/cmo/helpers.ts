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
import { mapControlPlaneError } from "@/routes/v1/soko-bots/helpers";
import { cmoOverviewSchema } from "@/schemas/cmo.schema";
import {
  CmoConflictError,
  CmoError,
  CmoForbiddenError,
  CmoNotFoundError,
  type CusoTarget,
} from "@/services/cmo-cuso.service";
import {
  type CmoOverview,
  getCmoOverview,
} from "@/services/cmo-overview.service";
import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";

function mapOverview(overview: CmoOverview) {
  const { cuso } = overview;
  return cmoOverviewSchema.parse({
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
    upgrade: overview.upgrade,
    onboardingStep: overview.onboardingStep,
    routines: overview.routines,
    timeZone: overview.timeZone,
    subscriptionActive: overview.subscriptionActive,
    viewerCanApprove: overview.viewerCanApprove,
    brandBrain: overview.brandBrain,
    brandBrainUpdatedAt: cuso.brandBrainUpdatedAt,
    brandBrainConfirmedAt: cuso.brandBrainConfirmedAt,
    brandMedia: overview.brandMedia,
    strategy: overview.strategy,
    strategyShort: overview.strategyShort,
    ...(overview.strategyCalendarIncomplete !== undefined
      ? { strategyCalendarIncomplete: overview.strategyCalendarIncomplete }
      : {}),
    approvedStrategy: overview.approvedStrategy,
    media: overview.media,
    postRevisions: overview.postRevisions,
    strategyVersion: overview.strategyVersions[0] ?? null,
    strategyVersions: overview.strategyVersions,
    hiredAt: overview.hiredAt,
    updates: overview.updates.map(
      ({ previousVersionId, versionId, revertedAt, turnId, ...update }) => ({
        ...update,
        revertible: !!previousVersionId && !!versionId && !revertedAt,
        revertedAt: revertedAt ?? null,
      }),
    ),
    drafts: overview.drafts,
    // Every field of the row, so a field the schema gains is never dropped here.
    channels: overview.channels.map(({ externalHandle, ...channel }) => ({
      ...channel,
      handle: externalHandle,
    })),
    upNext: overview.upNext,
    connectChannelUrl: overview.connectChannelUrl,
    tiktokEnabled: overview.tiktokEnabled,
    adProviders: overview.adProviders,
    measurement: overview.measurement,
    production: overview.production,
    mailingListSize: overview.mailingListSize,
    comments: overview.comments,
    billing: overview.billing,
    posts: {
      draft: overview.posts.DRAFT ?? 0,
      scheduled:
        (overview.posts.SCHEDULED ?? 0) + (overview.posts.PUBLISHING ?? 0),
      published: overview.posts.PUBLISHED ?? 0,
      failed: (overview.posts.FAILED ?? 0) + (overview.posts.MISSED ?? 0),
    },
    createdAt: cuso.createdAt,
  });
}

/** The overview of the Cuso a CMO call names. */
export async function requireOverview(target: CusoTarget) {
  const overview = await getCmoOverview(target);
  if (!overview) throw notFound("Cuso is not hired yet");
  return mapOverview(overview);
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
