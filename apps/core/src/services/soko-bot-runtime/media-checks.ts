import {
  CMO_PRODUCTION_MEDIA_PER_RUN,
  CMO_PRODUCTION_TURN_PREFIX,
  sokoBotGenerateImageInputSchema as generateImageInputSchema,
  sokoBotGenerateTalkingVideoInputSchema as generateTalkingVideoInputSchema,
  sokoBotGenerateVideoInputSchema as generateVideoInputSchema,
  getSokoBotVersion,
  type OwnerAuthority,
  parseOwnerAuthority,
  sokoBotGenerateEditedVideoInputSchema,
} from "@sokosumi/soko-bot";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  requireProjectAccess,
  requireWorkspaceAccess,
} from "@/lib/image-studio/access";
import { resolveImageSettings } from "@/lib/image-studio/catalog";
import { creditsPerCommercialVideo } from "@/lib/image-studio/commercial-board";
import { ensureImageCatalogFresh } from "@/lib/image-studio/fal-catalog-refresh";
import {
  creditsPerImage,
  IMAGE_ASPECT_RATIOS,
} from "@/lib/image-studio/image-model";
import {
  creditsPerShortVideo,
  creditsPerTalkingVideo,
  findTalkingVideoPresenter,
  posesAsCustomerTestimonial,
  TALKING_VIDEO_TESTIMONIAL_MESSAGE,
  talkingVideoModel,
} from "@/lib/image-studio/talking-video";
import { videoModel } from "@/lib/image-studio/video-catalog";
import {
  creditsPerVideo,
  DEFAULT_ANIMATE_MODEL_ID,
  DEFAULT_VIDEO_MODEL_ID,
  defaultVideoSettings,
  HIGH_QUALITY_ANIMATE_MODEL_ID,
  HIGH_QUALITY_VIDEO_MODEL_ID,
  type VideoModel,
  type VideoSettings,
  validateVideoSettings,
} from "@/lib/image-studio/video-model";
import {
  checkGrantSpendPreflight,
  type MediaSpendGrant,
  type MediaSpendRequest,
  summarizeGrantBuckets,
} from "@/lib/soko-bot/authority-spend";
import { FOLLOW_UP_RETRY_SUFFIX } from "@/lib/soko-bot/follow-up-retry";
import {
  intersectOwnerAuthority,
  isAuthorityRevokedInSources,
  isWatchClientTurnId,
  loadRevokedAuthoritySources,
  type OwnerAuthorityAskedByKind,
  resolveDelegationWakeAuthority,
  resolveSocialWriteOrigin,
  SCHEDULE_AUTHORITY_INVALID_MESSAGE,
  WATCH_AUTHORITY_INVALID_MESSAGE,
  WATCH_AUTHORITY_UNAVAILABLE_MESSAGE,
} from "@/lib/soko-bot/owner-authority";
import { sokoBotProjectRefusal } from "@/lib/soko-bot/write-scope";
import {
  MAX_STYLE_BRAND_PICTURES,
  REFERENCE_STYLE_MODELS,
} from "@/services/cmo-media-maker.service";
import { getJob } from "@/services/image-studio-assets.service";
import {
  CREATIVE_HARNESS_MODEL,
  creativeHarnessQuoteCredits,
  DEFAULT_SETTINGS,
  type ImageJobSettings,
  talkingVideoShowsSite,
} from "@/services/image-studio-jobs.service";
import { referenceLibraryAvailable } from "@/services/reference-library.service";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { actingMemberOf, actsForOwner } from "./acting-scope";
import { MAX_IMAGES_PER_TURN, MAX_VIDEOS_PER_TURN } from "./execution-limits";
import { botImageModel } from "./media-models";
import { type RuntimeOperations } from "./operations";
import {
  currentOwnerInstruction,
  withoutQuotedCopy,
} from "./social-destination";

/**
 * Images and videos one turn may start. Cuso's production run makes a
 * whole month at once; four images a turn left it 33 short.
 */
export async function mediaPerTurn(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
): Promise<{ images: number; videos: number }> {
  const chat = { images: MAX_IMAGES_PER_TURN, videos: MAX_VIDEOS_PER_TURN };
  if (authorized.turn.source !== "EVENT") return chat;
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: authorized.turn.id },
    select: { clientTurnId: true },
  });
  return turn?.clientTurnId.startsWith(CMO_PRODUCTION_TURN_PREFIX)
    ? CMO_PRODUCTION_MEDIA_PER_RUN
    : chat;
}

/**
 * The Project whose Social comments a bot handles: its own, as a Project
 * bot such as Cuso. A Brand Brain, when the bot has one, informs the reply
 * check.
 */
export async function socialCommentScopeOf(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
) {
  const bot = await prisma.sokoBot.findUnique({
    where: { id: authorized.turn.sokoBotId },
    select: {
      projectId: true,
      project: { select: { brandBrain: { select: { body: true } } } },
    },
  });
  if (!bot?.projectId)
    throw new SokoBotRuntimeValidationError(
      "Social comments belong to a Project, and this bot has none.",
    );
  return {
    projectId: bot.projectId,
    brandBrain: bot.project?.brandBrain?.body ?? null,
  };
}

function wakeAskedByKind(
  authorized: AuthorizedSokoBotRuntime,
): OwnerAuthorityAskedByKind {
  if (
    authorized.askedByKind === "OWNER" ||
    authorized.askedByKind === "TEAMMATE" ||
    authorized.askedByKind === "ASSISTANT"
  ) {
    return authorized.askedByKind;
  }
  return (authorized.turn.chainDepth ?? 0) > 0 ? "ASSISTANT" : "OWNER";
}

type MediaCapability =
  | "generate_image"
  | "generate_video"
  | "generate_talking_video";

function explicitLimitsAllowMediaCapability(
  limits: NonNullable<OwnerAuthority["limits"]>,
  capability: MediaCapability,
): boolean {
  const hasAnyCap =
    limits.images !== undefined ||
    limits.videos !== undefined ||
    limits.maxMediaCredits !== undefined;
  if (!hasAnyCap) return false;
  if (capability === "generate_image") {
    return (
      limits.images !== undefined ||
      (limits.videos === undefined && limits.maxMediaCredits !== undefined)
    );
  }
  return (
    limits.videos !== undefined ||
    (limits.images === undefined && limits.maxMediaCredits !== undefined)
  );
}

function summarizeSingleAuthorityMediaAllowance(
  authority: OwnerAuthority,
  grantIdOverride?: string,
): MediaAllowance {
  const effectiveAuthority =
    grantIdOverride && authority.limits
      ? {
          ...authority,
          grantId: grantIdOverride,
          limits: { ...authority.limits, grantId: grantIdOverride },
        }
      : authority;
  const scopedProjectId =
    effectiveAuthority.targetScope.kind === "project"
      ? effectiveAuthority.targetScope.projectId
      : undefined;
  const summarized = summarizeGrantBuckets([{ authority: effectiveAuthority }]);
  if (summarized.unboundedPerTurn) {
    return scopedProjectId ? { scopedProjectId } : {};
  }
  const total = (key: "images" | "maxMediaCredits") => {
    const given = summarized.grants.flatMap((grant) =>
      grant[key] !== undefined ? [grant[key]] : [],
    );
    return given.length
      ? given.reduce((sum, value) => sum + value, 0)
      : undefined;
  };
  return {
    images: total("images"),
    maxCredits: total("maxMediaCredits"),
    grants: summarized.grants,
    unboundedPerTurn: false,
    ...(scopedProjectId ? { scopedProjectId } : {}),
  };
}

/**
 * A person asked in chat, or this turn carries out a follow-up the owner
 * asked for: "have a Coworker research this, then make images and a post"
 * reaches the images on the turn Core starts when the research is back.
 *
 * Evaluates persisted `OwnerAuthority` for watch wakes, scheduled runs (with
 * explicit `per_occurrence` or `lifetime` media limits), `ADMIN_RETRY` replays,
 * and delegation `EVENT` wakes (falling back deterministically for pre-migration
 * rows where `authority === null`), intersects with live binding/actor/expiry/
 * Project scope, and enforces shared durable `grantId` balances.
 */
export async function mayMakeMediaForOwner(
  runtime: Pick<RuntimeOperations, "mayActForOwner">,
  authorized: AuthorizedSokoBotRuntime,
  options?: { projectId?: string; capability?: MediaCapability },
): Promise<MediaAllowance | null> {
  const capability: MediaCapability = options?.capability ?? "generate_image";
  const isWatchOrScheduledOrRetry =
    isWatchClientTurnId(authorized.turn.clientTurnId) ||
    authorized.turn.source === "SCHEDULE" ||
    authorized.turn.source === "ADMIN_RETRY";

  if (isWatchOrScheduledOrRetry) {
    const origin = await resolveSocialWriteOrigin(authorized.turn, prisma);
    const now = new Date();
    const askedByKind = wakeAskedByKind(authorized);
    const sharedBot = Boolean(authorized.reader?.sharedScope);

    if (origin.watchAuthority && origin.watchAuthority.kind !== "none") {
      if (origin.watchAuthority.kind === "unresolved") {
        throw new SokoBotRuntimeAuthorizationError(
          WATCH_AUTHORITY_UNAVAILABLE_MESSAGE,
        );
      }
      const persisted = parseOwnerAuthority(origin.watchAuthority.authority);
      if (!persisted) {
        throw new SokoBotRuntimeAuthorizationError(
          WATCH_AUTHORITY_INVALID_MESSAGE,
        );
      }
      const liveProjectId =
        options?.projectId ??
        origin.watchAuthority.watchProjectId ??
        authorized.turn.botProjectId ??
        origin.watchAuthority.botProjectId ??
        null;
      const targetScope = liveProjectId
        ? {
            kind: "project" as const,
            projectId: liveProjectId,
          }
        : persisted.targetScope.kind === "project"
          ? persisted.targetScope
          : undefined;
      const effective = intersectOwnerAuthority(persisted, {
        sokoBotId: authorized.turn.sokoBotId,
        workspaceId: authorized.turn.workspaceId,
        versionId: authorized.turn.versionId,
        actingUserId: authorized.turn.actingUserId,
        askedByKind,
        sharedBot,
        source: origin.source,
        ...(persisted.scheduleId ? { scheduleId: persisted.scheduleId } : {}),
        ...(targetScope ? { targetScope } : {}),
        hasWorkspaceAccess: true,
        botAlive: true,
        ...(origin.watchAuthority.revoked ? { revoked: true } : {}),
        carriedUntrustedContent:
          origin.watchAuthority.watchKind === "chat_reply",
        offeredCapabilities: [capability],
        now,
      });
      if (!effective.effective) {
        if (effective.denialReason === "target_scope_mismatch") {
          throw new SokoBotRuntimeValidationError(
            "The owner's media authorization for this follow-up is scoped to a different Project.",
          );
        }
        if (effective.denialReason === "revoked") {
          throw new SokoBotRuntimeAuthorizationError(
            "The owner's media authorization for this follow-up was revoked. Ask the owner in chat to start it again.",
          );
        }
        if (effective.denialReason === "expired") {
          throw new SokoBotRuntimeAuthorizationError(
            "The owner's media authorization for this follow-up has expired. Ask the owner in chat to renew it.",
          );
        }
        return null;
      }
      if (
        effective.authority.origin === "system" ||
        effective.authority.scope === "read_only"
      ) {
        return null;
      }
      const limits = effective.authority.limits;
      if (limits && !explicitLimitsAllowMediaCapability(limits, capability)) {
        return null;
      }
      const hasExplicitMedia = limits !== undefined;
      const chatWatchAllowed =
        origin.source === "CHAT" &&
        (authorized.turn.source === "ADMIN_RETRY"
          ? authorized.turn.chainDepth === 0 &&
            authorized.askedByKind !== "ASSISTANT"
          : await runtime.mayActForOwner(authorized));
      const scheduleWatchAllowed =
        origin.source === "SCHEDULE" &&
        (hasExplicitMedia || (await runtime.mayActForOwner(authorized)));
      if (!chatWatchAllowed && !scheduleWatchAllowed) {
        return null;
      }
      return summarizeSingleAuthorityMediaAllowance(effective.authority);
    }

    if (
      origin.source === "SCHEDULE" &&
      origin.scheduleAuthority.kind !== "none"
    ) {
      if (origin.scheduleAuthority.kind === "unresolved") {
        return null;
      }
      const persisted = parseOwnerAuthority(origin.scheduleAuthority.authority);
      if (!persisted) {
        throw new SokoBotRuntimeAuthorizationError(
          SCHEDULE_AUTHORITY_INVALID_MESSAGE,
        );
      }
      const liveProjectId =
        options?.projectId ??
        authorized.turn.botProjectId ??
        origin.scheduleAuthority.botProjectId ??
        null;
      const targetScope = liveProjectId
        ? {
            kind: "project" as const,
            projectId: liveProjectId,
          }
        : persisted.targetScope.kind === "project"
          ? persisted.targetScope
          : undefined;
      const effective = intersectOwnerAuthority(persisted, {
        sokoBotId: authorized.turn.sokoBotId,
        workspaceId: authorized.turn.workspaceId,
        versionId: authorized.turn.versionId,
        actingUserId: authorized.turn.actingUserId,
        askedByKind,
        sharedBot,
        source: "SCHEDULE",
        scheduleId: origin.scheduleAuthority.scheduleId,
        ...(targetScope ? { targetScope } : {}),
        hasWorkspaceAccess: true,
        botAlive: true,
        ...(origin.scheduleAuthority.revoked ? { revoked: true } : {}),
        offeredCapabilities: [capability],
        now,
      });
      if (!effective.effective) {
        if (effective.denialReason === "target_scope_mismatch") {
          throw new SokoBotRuntimeValidationError(
            "The owner's media authorization for this schedule is scoped to a different Project.",
          );
        }
        if (effective.denialReason === "revoked") {
          throw new SokoBotRuntimeAuthorizationError(
            "The owner's media authorization for this schedule was revoked. Ask the owner in chat to re-enable or recreate it.",
          );
        }
        if (effective.denialReason === "expired") {
          throw new SokoBotRuntimeAuthorizationError(
            "The owner's media authorization for this schedule has expired. Ask the owner in chat to renew it.",
          );
        }
        return null;
      }
      if (
        effective.authority.origin === "system" ||
        effective.authority.scope === "read_only"
      ) {
        return null;
      }
      const limits = effective.authority.limits;
      if (limits) {
        if (!explicitLimitsAllowMediaCapability(limits, capability)) {
          return null;
        }
        const bucketGrantId =
          limits.period === "lifetime"
            ? limits.grantId
            : `${limits.grantId}:${origin.scheduleAuthority.occurrenceKey ?? `turn:${authorized.turn.id}`}`;
        return summarizeSingleAuthorityMediaAllowance(
          effective.authority,
          bucketGrantId,
        );
      }
      if (authorized.turn.source === "ADMIN_RETRY") {
        return null;
      }
      if (!(await runtime.mayActForOwner(authorized))) return null;
      return effective.authority.targetScope.kind === "project"
        ? { scopedProjectId: effective.authority.targetScope.projectId }
        : {};
    }
  }

  if (await runtime.mayActForOwner(authorized)) return {};
  if (
    authorized.turn.source !== "EVENT" ||
    capability === "generate_talking_video"
  ) {
    return null;
  }
  const owner = {
    source: true,
    chainDepth: true,
    askedByUserId: true,
    requestedByUserId: true,
  } as const;
  const carried = await prisma.sokoBotDelegation.findMany({
    where: { followUpTurnId: authorized.turn.id, followUp: { not: null } },
    select: {
      id: true,
      authority: true,
      followUpAllows: true,
      turn: {
        select: {
          id: true,
          sokoBotId: true,
          workspaceId: true,
          versionId: true,
          ...owner,
          parentTurnId: true,
          parentTurn: { select: owner },
          sokoBot: { select: { userId: true, projectId: true } },
        },
      },
    },
  });
  if (!carried.length) return null;

  const now = new Date();
  const askedByKind = wakeAskedByKind(authorized);
  const fallbackSokoBotId = authorized.turn.sokoBotId ?? "unknown-bot";
  const fallbackWorkspaceId =
    authorized.turn.workspaceId ?? "unknown-workspace";
  const versionId = authorized.turn.versionId ?? null;
  const allLiveEffective: { authority: OwnerAuthority }[] = [];
  const matchedEffective: { authority: OwnerAuthority }[] = [];
  let sawRevoked = false;
  let sawExpired = false;
  let sawScopeMismatch = false;

  const resolvedDelegations = carried.map((delegation, index) => ({
    delegation,
    authority: resolveDelegationWakeAuthority(
      {
        id: delegation.id ?? `legacy-${index}`,
        authority: delegation.authority,
        followUpAllows: delegation.followUpAllows,
        turn: delegation.turn,
      },
      {
        sokoBotId: fallbackSokoBotId,
        workspaceId: fallbackWorkspaceId,
        versionId,
      },
    ),
  }));
  const revokedSources = await loadRevokedAuthoritySources(
    resolvedDelegations.map((item) => item.authority),
    prisma,
  );

  for (const { delegation, authority } of resolvedDelegations) {
    if (authority.origin === "system") continue;
    const sokoBotId = authorized.turn.sokoBotId ?? authority.sokoBotId;
    const workspaceId = authorized.turn.workspaceId ?? authority.workspaceId;
    const actingUserId =
      authorized.turn.actingUserId !== undefined
        ? authorized.turn.actingUserId
        : (delegation.turn.requestedByUserId ?? null);
    const sharedBot = delegation.turn.sokoBot?.userId === null;
    const botProjectId =
      authorized.turn.botProjectId ??
      delegation.turn.sokoBot?.projectId ??
      null;
    const revoked = isAuthorityRevokedInSources(authority, revokedSources);
    const baseContext = {
      sokoBotId,
      workspaceId,
      versionId,
      actingUserId,
      askedByKind,
      sharedBot,
      source: "EVENT",
      ...(authority.scheduleId ? { scheduleId: authority.scheduleId } : {}),
      hasWorkspaceAccess: true,
      botAlive: true,
      ...(revoked ? { revoked: true } : {}),
      offeredCapabilities: ["generate_image", "generate_video"] as const,
      now,
    };
    const liveBotScoped = intersectOwnerAuthority(authority, {
      ...baseContext,
      targetScope: botProjectId
        ? {
            kind: "project" as const,
            projectId: botProjectId,
          }
        : authority.targetScope,
    });
    if (!liveBotScoped.effective) {
      if (liveBotScoped.denialReason === "revoked") sawRevoked = true;
      if (liveBotScoped.denialReason === "expired") sawExpired = true;
      if (liveBotScoped.denialReason === "target_scope_mismatch") {
        sawScopeMismatch = true;
      }
      continue;
    }
    if (
      liveBotScoped.authority.origin === "system" ||
      liveBotScoped.authority.scope === "read_only"
    ) {
      continue;
    }
    allLiveEffective.push({ authority: liveBotScoped.authority });

    const requestedProjectId = options?.projectId ?? botProjectId;
    if (requestedProjectId) {
      const matched = intersectOwnerAuthority(liveBotScoped.authority, {
        ...baseContext,
        targetScope: {
          kind: "project" as const,
          projectId: requestedProjectId,
        },
      });
      if (!matched.effective) {
        if (matched.denialReason === "target_scope_mismatch") {
          sawScopeMismatch = true;
        }
        continue;
      }
      matchedEffective.push({ authority: matched.authority });
    } else {
      matchedEffective.push({ authority: liveBotScoped.authority });
    }
  }

  if (!matchedEffective.length) {
    if (sawScopeMismatch) {
      throw new SokoBotRuntimeValidationError(
        "The owner's media authorization for this follow-up is scoped to a different Project.",
      );
    }
    if (sawRevoked) {
      throw new SokoBotRuntimeAuthorizationError(
        "The owner's media authorization for this follow-up was revoked. Ask the owner in chat to start it again.",
      );
    }
    if (sawExpired) {
      throw new SokoBotRuntimeAuthorizationError(
        "The owner's media authorization for this follow-up has expired. Ask the owner in chat to renew it.",
      );
    }
    return null;
  }

  const turns = await planTurnIds(authorized);
  const matchedSummarized = summarizeGrantBuckets(
    matchedEffective.map((item) => ({
      authority: item.authority,
      legacyTurnIds: turns,
    })),
  );
  // Preserve sibling-project limited grants on the wake so historical legacy
  // spend for Project A is attributed to Project A's grant before evaluating
  // capacity on Project B's eligible grants.
  const allSummarized = matchedSummarized.unboundedPerTurn
    ? matchedSummarized
    : summarizeGrantBuckets(
        allLiveEffective.map((item) => ({
          authority: item.authority,
          legacyTurnIds: turns,
        })),
      );
  const total = (key: "images" | "maxMediaCredits") => {
    if (matchedSummarized.unboundedPerTurn) return undefined;
    const given = matchedSummarized.grants.flatMap((grant) =>
      grant[key] !== undefined ? [grant[key]] : [],
    );
    return given.length
      ? given.reduce((sum, value) => sum + value, 0)
      : undefined;
  };
  const scopedIds = new Set(
    matchedEffective.map((item) =>
      item.authority.targetScope.kind === "project"
        ? item.authority.targetScope.projectId
        : null,
    ),
  );
  const scopedProjectId =
    scopedIds.size === 1 ? ([...scopedIds][0] ?? undefined) : undefined;
  return {
    images: total("images"),
    maxCredits: total("maxMediaCredits"),
    planTurnIds: turns,
    grants: matchedSummarized.unboundedPerTurn ? [] : allSummarized.grants,
    unboundedPerTurn: matchedSummarized.unboundedPerTurn,
    ...(scopedProjectId ? { scopedProjectId } : {}),
  };
}

/**
 * This turn and the turns the same plans were handed to before it: a
 * follow-up's retry continues the failed turn's images, it does not start
 * the owner's allowance again.
 */
export async function planTurnIds(
  authorized: Pick<AuthorizedSokoBotRuntime, "turn" | "scope">,
): Promise<string[]> {
  const retried = (
    await prisma.sokoBotEventInbox.findMany({
      where: { turnId: authorized.turn.id },
      select: { eventId: true, entityId: true },
    })
  ).filter((entry) => entry.eventId.endsWith(FOLLOW_UP_RETRY_SUFFIX));
  if (!retried.length) return [authorized.turn.id];
  // The failed wakes on the same Task or Job: the retry's occurrence can be
  // a later event than the failed turn's, when that turn wrote one itself.
  // On the split layout a Job's id names it on one Network only; a NULL Job row is Mainnet's.
  const network = networkUsesSharedSchema() ? null : authorized.scope.network;
  const earlier = await prisma.sokoBotEventInbox.findMany({
    where: {
      botId: authorized.turn.sokoBotId,
      entityId: { in: [...new Set(retried.map((entry) => entry.entityId))] },
      turn: { status: "FAILED" },
      ...(network
        ? {
            OR: [
              { purpose: { not: "JOB_EVENT" } },
              {
                purpose: "JOB_EVENT",
                OR:
                  network === "mainnet"
                    ? [{ network: "mainnet" }, { network: null }]
                    : [{ network }],
              },
            ],
          }
        : {}),
    },
    select: { turnId: true },
  });
  return [
    ...new Set([authorized.turn.id, ...earlier.map((entry) => entry.turnId)]),
  ];
}

/** What the owner allowed media on this turn; empty means the turn's own caps. */
export interface MediaAllowance {
  images?: number;
  maxCredits?: number;
  /** The turns the allowance is spent across; this turn alone when unset. */
  planTurnIds?: string[];
  /** Distinct shared durable `grantId` buckets enforced across parallel children and retries. */
  grants?: MediaSpendGrant[];
  /** True when carried owner authority did not impose explicit media count/credit caps. */
  unboundedPerTurn?: boolean;
  /** Verified Project target carried by a project-scoped persisted grant when projectId was omitted. */
  scopedProjectId?: string;
}

const MAX_PROJECT_CHOICES = 12;
const MAX_IMAGE_REQUEST_CHAIN_DEPTH = 8;
const DEFAULT_PROJECT_NAME = /^(?:general|default|personal)$/i;

export interface ImageProjectResolverScope {
  askedByKind?: AuthorizedSokoBotRuntime["askedByKind"];
  reader: Pick<AuthorizedSokoBotRuntime["reader"], "sharedScope">;
  turn: Pick<
    AuthorizedSokoBotRuntime["turn"],
    | "id"
    | "sokoBotId"
    | "workspaceId"
    | "actingUserId"
    | "source"
    | "chainDepth"
  > & {
    botProjectId?: string | null;
    clientTurnId?: string | null;
  };
}

function escapeProjectRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findProjectNameSpans(
  message: string,
  projectName: string,
): Array<readonly [number, number]> {
  const trimmed = projectName.trim();
  if (!trimmed) return [];
  const regex = new RegExp(
    `(^|[^\\p{L}\\p{N}_@])(${escapeProjectRegex(trimmed)})(?![\\p{L}\\p{N}_])`,
    "giu",
  );
  const spans: Array<readonly [number, number]> = [];
  for (const match of message.matchAll(regex)) {
    const start = match.index + (match[1]?.length ?? 0);
    const len = match[2]?.length ?? trimmed.length;
    spans.push([start, start + len]);
  }
  return spans;
}

const QUOTED_TARGET_SEGMENT =
  /(?:"([^"\n]{1,120})"|“([^”\n]{1,120})”|'([^'\n]{1,120})')/;

function extractExplicitQuotedProjectTargets(instruction: string): Set<string> {
  const targets = new Set<string>();
  const addQuotedList = (tail: string) => {
    let rest = tail;
    const first = new RegExp(`^\\s*${QUOTED_TARGET_SEGMENT.source}`).exec(rest);
    if (!first) return;
    const firstVal = (first[1] ?? first[2] ?? first[3] ?? "")
      .trim()
      .toLowerCase();
    if (firstVal) targets.add(firstVal);
    rest = rest.slice(first[0].length);
    const nextPattern = new RegExp(
      `^(?:\\s*(?:,|\\band\\b|\\bor\\b)\\s*)${QUOTED_TARGET_SEGMENT.source}`,
      "i",
    );
    let next = nextPattern.exec(rest);
    while (next) {
      const val = (next[1] ?? next[2] ?? next[3] ?? "").trim().toLowerCase();
      if (val) targets.add(val);
      rest = rest.slice(next[0].length);
      next = nextPattern.exec(rest);
    }
  };

  for (const match of instruction.matchAll(
    /\bprojects?(?:\s+(?:named|called))?\s*:?/gi,
  )) {
    addQuotedList(instruction.slice(match.index + match[0].length));
  }

  const beforeProject = new RegExp(
    `${QUOTED_TARGET_SEGMENT.source}\\s+project\\b`,
    "gi",
  );
  for (const match of instruction.matchAll(beforeProject)) {
    const val = (match[1] ?? match[2] ?? match[3] ?? "").trim().toLowerCase();
    if (val) targets.add(val);
  }

  for (const match of instruction.matchAll(
    /(?:^|[\s(,;])(?:in|into|under|inside)\s+(?:the\s+)?/gi,
  )) {
    const prefix = instruction.slice(
      Math.max(0, match.index - 24),
      match.index,
    );
    if (
      /\b(?:caption|text|copy|headline|title|saying|reads|quote)\s*$/i.test(
        prefix,
      )
    ) {
      continue;
    }
    addQuotedList(instruction.slice(match.index + match[0].length));
  }

  for (const match of instruction.matchAll(
    /\b(?:save|put|store|place|create|generate|make|keep|send|move)\b[^.\n]{0,40}\b(?:to|for)\s+(?:the\s+)?/gi,
  )) {
    if (
      /\b(?:caption|text|copy|headline|title|saying|reads|quote)\b/i.test(
        match[0],
      )
    ) {
      continue;
    }
    addQuotedList(instruction.slice(match.index + match[0].length));
  }

  return targets;
}

async function rootOwnerChatMessage(
  authorized: ImageProjectResolverScope,
): Promise<string | null> {
  if (
    authorized.askedByKind !== "OWNER" ||
    (authorized.turn.chainDepth ?? 0) !== 0
  ) {
    return null;
  }
  if (
    authorized.turn.source === "SCHEDULE" ||
    authorized.turn.source === "EVENT"
  ) {
    return null;
  }
  if (
    authorized.turn.source === "ADMIN_RETRY" &&
    authorized.turn.clientTurnId?.startsWith("admin-schedule-retry:")
  ) {
    return null;
  }
  const select = {
    userMessage: true,
    parentTurnId: true,
    source: true,
    clientTurnId: true,
  } as const;
  let current = await prisma.sokoBotTurn.findUnique({
    where: { id: authorized.turn.id },
    select,
  });
  for (let depth = 0; current?.parentTurnId; depth += 1) {
    if (depth === MAX_IMAGE_REQUEST_CHAIN_DEPTH) return null;
    current = await prisma.sokoBotTurn.findUnique({
      where: { id: current.parentTurnId },
      select,
    });
  }
  if (!current) return null;
  if (current.source === "CHAT") {
    return currentOwnerInstruction(current.userMessage);
  }
  if (current.source === "ADMIN_RETRY") {
    if (current.clientTurnId?.startsWith("admin-schedule-retry:")) {
      return null;
    }
    if (
      current.clientTurnId?.startsWith("admin-retry:") &&
      typeof prisma.sokoBotTurn?.findFirst === "function"
    ) {
      const origin = await resolveSocialWriteOrigin(
        {
          id: authorized.turn.id,
          sokoBotId: authorized.turn.sokoBotId,
          source: authorized.turn.source,
          clientTurnId: current.clientTurnId,
        },
        prisma,
      );
      if (origin.source !== "CHAT") return null;
    }
    return currentOwnerInstruction(current.userMessage);
  }
  return null;
}

function formatProjectChoices(
  projects: readonly { id: string; name: string }[],
): string {
  const shown = projects.slice(0, MAX_PROJECT_CHOICES);
  const more = projects.length - shown.length;
  const choices = shown
    .map((project) => `"${project.name}" (projectId ${project.id})`)
    .join(", ");
  return `${choices}${more > 0 ? ` (and ${more} more)` : ""}`;
}

/**
 * Resolves the target Project for `generate_image` when the caller omits
 * `projectId`: uses a verified project-scoped grant target, a pinned bot's
 * Project, the workspace's only open Project, a uniquely named Project from the
 * owner's current instruction (including explicit quoted destinations), or a
 * single obvious workspace/default Project when no Project was named; otherwise
 * refuses with concrete open Project choices so the bot never deadlocks asking
 * "Which project?" twice.
 */
export async function resolveImageProjectId(
  authorized: ImageProjectResolverScope,
  requestedProjectId: string | undefined,
  scopedProjectId?: string,
): Promise<string> {
  if (requestedProjectId) return requestedProjectId;
  if (scopedProjectId) return scopedProjectId;

  const pinnedProjectId =
    authorized.reader.sharedScope?.projectId ??
    authorized.turn.botProjectId ??
    null;
  if (pinnedProjectId) return pinnedProjectId;

  try {
    await requireWorkspaceAccess({
      workspaceId: authorized.turn.workspaceId,
      userId: actingMemberOf(authorized),
    });
  } catch (error) {
    if (error instanceof HTTPException) {
      throw new SokoBotRuntimeValidationError(
        "That Project is not one your owner can open.",
      );
    }
    throw error;
  }

  const projects = await prisma.project.findMany({
    where: {
      workspaceId: authorized.turn.workspaceId,
      closedAt: null,
      closingAt: null,
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      name: true,
      workspace: {
        select: { organization: { select: { name: true } } },
      },
    },
  });

  if (projects.length === 0) {
    throw new SokoBotRuntimeValidationError(
      "This workspace has no open Project for Content Studio. Create a Project with create_project first, or ask the owner where to save the image.",
    );
  }
  if (projects.length === 1 && projects[0]) {
    return projects[0].id;
  }

  const ownerInstruction = await rootOwnerChatMessage(authorized);
  if (ownerInstruction) {
    const cleaned = withoutQuotedCopy(ownerInstruction);
    const quotedTargets = extractExplicitQuotedProjectTargets(ownerInstruction);
    const unquotedSpans = projects.map((project) => ({
      project,
      spans: findProjectNameSpans(cleaned, project.name),
    }));
    const allSpans = unquotedSpans.flatMap((entry) => entry.spans);
    const namedMatches = unquotedSpans
      .filter(({ project, spans }) => {
        if (quotedTargets.has(project.name.trim().toLowerCase())) {
          return true;
        }
        return spans.some(
          ([start, end]) =>
            !allSpans.some(
              ([otherStart, otherEnd]) =>
                otherStart <= start &&
                otherEnd >= end &&
                (otherStart < start || otherEnd > end),
            ),
        );
      })
      .map((entry) => entry.project);

    if (namedMatches.length === 1 && namedMatches[0]) {
      return namedMatches[0].id;
    }
    if (namedMatches.length > 1) {
      throw new SokoBotRuntimeValidationError(
        `Multiple open Projects match the owner's request: ${formatProjectChoices(namedMatches)}. Call generate_image again with the projectId that fits the owner's request, or ask the owner once with these concrete choices (or preview_result project_selection).`,
      );
    }
  }

  const orgName = projects[0]?.workspace?.organization?.name
    ?.trim()
    .toLowerCase();
  if (orgName) {
    const orgMatches = projects.filter(
      (project) => project.name.trim().toLowerCase() === orgName,
    );
    if (orgMatches.length === 1 && orgMatches[0]) {
      return orgMatches[0].id;
    }
  }

  const defaultMatches = projects.filter((project) =>
    DEFAULT_PROJECT_NAME.test(project.name.trim()),
  );
  if (defaultMatches.length === 1 && defaultMatches[0]) {
    return defaultMatches[0].id;
  }

  throw new SokoBotRuntimeValidationError(
    `Multiple open Projects can hold this image, and no single default Project is obvious: ${formatProjectChoices(projects)}. Call generate_image again with the projectId that fits the owner's request, or ask the owner once with these concrete choices (or preview_result project_selection).`,
  );
}

export async function checkImageRequest(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
  toolCallId: string,
  operationKey: string | null = null,
) {
  const parsed = generateImageInputSchema.parse(raw);
  const initialAllowance = await mayMakeMediaForOwner(runtime, authorized, {
    projectId: parsed.projectId,
    capability: "generate_image",
  });
  if (!initialAllowance)
    throw new SokoBotRuntimeAuthorizationError(
      "Images are generated only when a person asks in chat. Describe the image you would make instead.",
    );
  const projectId = await resolveImageProjectId(
    authorized,
    parsed.projectId,
    initialAllowance.scopedProjectId,
  );
  const input = { ...parsed, projectId };
  const allowance = parsed.projectId
    ? initialAllowance
    : await mayMakeMediaForOwner(runtime, authorized, {
        projectId: input.projectId,
        capability: "generate_image",
      });
  if (!allowance)
    throw new SokoBotRuntimeAuthorizationError(
      "Images are generated only when a person asks in chat. Describe the image you would make instead.",
    );
  runtime.refuseCmoRunMedia(authorized);
  const startedOn = (turnIds: string[]) =>
    prisma.sokoBotToolCall.count({
      where: {
        turnId: { in: turnIds },
        capability: "generate_image",
        replayedReceiptId: null,
        OR: [
          { disposition: null },
          { disposition: { notIn: ["REJECTED", "ALREADY_SATISFIED"] } },
        ],
        NOT: { turnId: authorized.turn.id, toolCallId },
      },
    });
  const perTurn = (await runtime.mediaPerTurn(authorized)).images;
  if ((await startedOn([authorized.turn.id])) >= perTurn)
    throw new SokoBotRuntimeValidationError(
      `One turn may start at most ${perTurn} images. Show your owner these first.`,
    );
  const authoritySpend: MediaSpendRequest | null =
    allowance.grants &&
    allowance.grants.length > 0 &&
    !allowance.unboundedPerTurn
      ? {
          sokoBotId: authorized.turn.sokoBotId,
          workspaceId: authorized.turn.workspaceId,
          turnId: authorized.turn.id,
          toolCallId,
          operationKey,
          capability: "generate_image",
          projectId: input.projectId,
          images: 1,
          videos: 0,
          credits: input.maxCredits,
          grants: allowance.grants,
        }
      : null;
  if (authoritySpend) {
    await checkGrantSpendPreflight(prisma, authoritySpend);
  }
  const aspectRatio = z
    .enum(IMAGE_ASPECT_RATIOS)
    .optional()
    .safeParse(input.aspectRatio);
  if (!aspectRatio.success)
    throw new SokoBotRuntimeValidationError(
      `Use one of these aspect ratios: ${IMAGE_ASPECT_RATIOS.join(", ")}.`,
    );
  runtime.requireImageProject(authorized, input.projectId);
  try {
    await requireProjectAccess({
      projectId: input.projectId,
      workspaceId: authorized.turn.workspaceId,
      userId: actingMemberOf(authorized),
    });
  } catch (error) {
    if (error instanceof HTTPException)
      throw new SokoBotRuntimeValidationError(
        "That Project is not one your owner can open.",
        { cause: error },
      );
    throw error;
  }
  const referenceFileIds = await runtime.imageReferenceFiles(
    authorized,
    input.referenceFileIds ?? [],
  );
  if (input.design) {
    const cuso = getSokoBotVersion(authorized.turn.versionId).profile === "cmo";
    if (!cuso) {
      throw new SokoBotRuntimeValidationError(
        "Leave design out: only Cuso can design custom graphics in Creative Studio.",
      );
    }
    if (input.meme) {
      throw new SokoBotRuntimeValidationError(
        "design mode cannot be combined with meme. Pass either design or meme.",
      );
    }
    if (input.styleReferenceId || input.headline) {
      throw new SokoBotRuntimeValidationError(
        "design mode builds its own custom layout: leave styleReferenceId and top-level headline out (use design.headline instead).",
      );
    }
    if (input.model) {
      throw new SokoBotRuntimeValidationError(
        "design mode runs on its own creative harness: leave model out when passing design.",
      );
    }
    const quote = creativeHarnessQuoteCredits();
    if (quote > input.maxCredits) {
      throw new SokoBotRuntimeValidationError(
        `Creative design mode requires maxCredits of at least ${quote} credits (settled to actual usage), more than the ${input.maxCredits} allowed. Call generate_image again with maxCredits ${quote}.`,
      );
    }
    const designAspectRatio =
      aspectRatio.data ??
      (input.design.channel === "x"
        ? "16:9"
        : input.design.channel
          ? "4:5"
          : "1:1");
    const settings: ImageJobSettings = {
      ...DEFAULT_SETTINGS,
      outputFormat: "png",
      aspectRatio: designAspectRatio,
    };
    return {
      input,
      model: { id: CREATIVE_HARNESS_MODEL },
      settings,
      credits: quote,
      referenceFileIds,
      style: null,
      design: input.design,
      authoritySpend,
    };
  }
  await ensureImageCatalogFresh();
  const style = await cmoPictureStyle(authorized, input, referenceFileIds);
  const model = style
    ? botImageModel(REFERENCE_STYLE_MODELS[0])
    : botImageModel(input.model);
  const settings: ImageJobSettings = {
    ...DEFAULT_SETTINGS,
    // Every network takes a JPEG; Instagram takes nothing else.
    ...(model.outputFormats.includes("jpeg") ? { outputFormat: "jpeg" } : {}),
    ...(aspectRatio.data ? { aspectRatio: aspectRatio.data } : {}),
  };
  // A styled picture sends its reference before the brand's own pictures.
  const references = referenceFileIds.length + (style ? 1 : 0);
  let credits: number;
  // A picture the style check turns down is made again on a dearer model
  // without another question, so the allowance has to cover that try too.
  let dearestTry: number;
  try {
    credits = creditsPerImage(
      model,
      resolveImageSettings(model.id, settings, references),
    );
    dearestTry = style
      ? Math.max(
          ...REFERENCE_STYLE_MODELS.map((id) =>
            creditsPerImage(
              botImageModel(id),
              resolveImageSettings(id, settings, references),
            ),
          ),
        )
      : credits;
  } catch (error) {
    throw new SokoBotRuntimeValidationError(
      error instanceof Error ? error.message : "Invalid image settings",
    );
  }
  if (dearestTry > input.maxCredits) {
    if (style) {
      throw new SokoBotRuntimeValidationError(
        // The owner asked for the picture, and a month's pictures cost the same.
        `A picture in a library style costs ${credits} credits, and up to ${dearestTry} when a stronger model has to make it again, more than the ${input.maxCredits} allowed. Call generate_image again with maxCredits ${Math.ceil(dearestTry)}.`,
      );
    }
    const skipDefaultModelHint =
      getSokoBotVersion(authorized.turn.versionId).profile === "cmo" &&
      referenceLibraryAvailable();
    const defaultHint = skipDefaultModelHint
      ? null
      : cheaperDefaultImageHint(
          input.model,
          model.id,
          settings,
          references,
          input.maxCredits,
        );
    throw new SokoBotRuntimeValidationError(
      defaultHint
        ? `This image costs ${credits} credits, more than the ${input.maxCredits} allowed. ${defaultHint}`
        : `This image costs ${credits} credits, more than the ${input.maxCredits} allowed. Ask your owner before spending more.`,
    );
  }
  return {
    input,
    model,
    settings,
    credits,
    referenceFileIds,
    style,
    design: null,
    authoritySpend,
  };
}

/**
 * When a bot passed a dearer model whose price exceeds `maxCredits`, checks
 * whether omitting `model` uses a cheaper default that already fits the cap.
 */
function cheaperDefaultImageHint(
  requestedModel: string | undefined,
  resolvedModelId: string,
  settings: ImageJobSettings,
  references: number,
  maxCredits: number,
): string | null {
  if (!requestedModel) return null;
  try {
    const defaultModel = botImageModel(undefined);
    if (defaultModel.id === resolvedModelId) return null;
    const defaultSettings: ImageJobSettings = {
      ...DEFAULT_SETTINGS,
      ...(defaultModel.outputFormats.includes("jpeg")
        ? { outputFormat: "jpeg" }
        : {}),
      ...(settings.aspectRatio ? { aspectRatio: settings.aspectRatio } : {}),
    };
    const defaultCredits = creditsPerImage(
      defaultModel,
      resolveImageSettings(defaultModel.id, defaultSettings, references),
    );
    if (defaultCredits > maxCredits) return null;
    return `Omit model for the default (${defaultModel.id}, ${defaultCredits} ${defaultCredits === 1 ? "credit" : "credits"}), or ask your owner before spending more.`;
  } catch {
    return null;
  }
}

/**
 * The reference library style of a picture Cuso makes in chat. A picture
 * for a post or an ad goes the way a month's pictures do: in the look of a
 * reference, checked, with the brand's logo; the brand's own page, screen or
 * product (referenceFileIds) is set inside the style. Cuso leaves the style
 * out only for a model the owner named.
 * No other bot has styles, and nothing changes where there is no library.
 */
async function cmoPictureStyle(
  authorized: AuthorizedSokoBotRuntime,
  input: z.infer<typeof generateImageInputSchema>,
  referenceFileIds: readonly string[],
): Promise<{ referenceId: string; headline: string | null } | null> {
  const cuso = getSokoBotVersion(authorized.turn.versionId).profile === "cmo";
  if (input.meme) {
    if (input.styleReferenceId || input.headline)
      throw new SokoBotRuntimeValidationError(
        "meme mode builds a text-free scene and composites meme captions itself: leave styleReferenceId and headline out when passing meme.",
      );
    return null;
  }
  if (!input.styleReferenceId) {
    if (input.headline)
      throw new SokoBotRuntimeValidationError(
        "headline belongs to a styled picture: pass styleReferenceId with it, or leave it out.",
      );
    if (cuso && referenceLibraryAvailable() && !input.model)
      throw new SokoBotRuntimeValidationError(
        "A picture for a post or an ad takes the look of an old print. Call find_style_references with what the picture is about, then generate_image again with styleReferenceId (an id it returned) and, when the picture should carry words, headline (at most six). When the picture shows the brand's real page, screen, product or the owner's photo, keep that picture in referenceFileIds: Core sets it inside the style. Only when the owner asked for a plain picture or named a model pass model.",
      );
    return null;
  }
  if (!cuso)
    throw new SokoBotRuntimeValidationError(
      "Leave styleReferenceId and headline out: only Cuso makes pictures in a library style.",
    );
  if (!referenceLibraryAvailable())
    throw new SokoBotRuntimeValidationError(
      "The reference library is not set up here: leave styleReferenceId and headline out.",
    );
  if (input.model)
    throw new SokoBotRuntimeValidationError(
      "A styled picture takes no model: Core picks it. Leave model out, or leave styleReferenceId out.",
    );
  if (referenceFileIds.length > MAX_STYLE_BRAND_PICTURES)
    throw new SokoBotRuntimeValidationError(
      `A styled picture shows at most ${MAX_STYLE_BRAND_PICTURES} of the brand's own pictures: pass only the page, screen or product it must show.`,
    );
  const reference = await prisma.referenceImage.findUnique({
    where: { id: input.styleReferenceId },
    select: { id: true, reviewStatus: true },
  });
  // A person removed it from the library: the search no longer offers it.
  if (!reference || reference.reviewStatus === "REMOVED")
    throw new SokoBotRuntimeValidationError(
      "No such style reference: use an id find_style_references returned.",
    );
  return { referenceId: reference.id, headline: input.headline ?? null };
}

async function requireVideoAccess(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  input: { projectId: string },
  toolCallId: string,
) {
  const started = await prisma.sokoBotToolCall.count({
    where: {
      turnId: authorized.turn.id,
      capability: {
        in: [
          "generate_video",
          "generate_talking_video",
          "generate_edited_video",
        ],
      },
      replayedReceiptId: null,
      OR: [
        { disposition: null },
        { disposition: { notIn: ["REJECTED", "ALREADY_SATISFIED"] } },
      ],
      NOT: { toolCallId },
    },
  });
  const { videos } = await runtime.mediaPerTurn(authorized);
  if (started >= videos)
    throw new SokoBotRuntimeValidationError(
      `One turn may start at most ${videos} videos. Show your owner these first.`,
    );
  runtime.requireImageProject(authorized, input.projectId);
  const scope = {
    projectId: input.projectId,
    workspaceId: authorized.turn.workspaceId,
    userId: actingMemberOf(authorized),
  };
  try {
    await requireProjectAccess(scope);
  } catch (error) {
    if (error instanceof HTTPException)
      throw new SokoBotRuntimeValidationError(
        "That Project is not one your owner can open.",
        { cause: error },
      );
    throw error;
  }

  return scope;
}

export async function checkEditedVideoRequest(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
  toolCallId: string,
) {
  const input = sokoBotGenerateEditedVideoInputSchema.parse(raw);
  const { turn } = authorized;
  if (
    turn.source !== "CHAT" ||
    turn.chainDepth !== 0 ||
    turn.parentTurnId ||
    !actsForOwner(authorized) ||
    isWatchClientTurnId(turn.clientTurnId) ||
    !(await runtime.mayActForOwner(authorized))
  )
    throw new SokoBotRuntimeAuthorizationError(
      "An extra video needs a direct request in chat.",
    );
  await requireVideoAccess(runtime, authorized, input, toolCallId);
  const { edit } = input;
  if (edit.kind === "short") {
    if (posesAsCustomerTestimonial(edit.script))
      throw new SokoBotRuntimeValidationError(
        TALKING_VIDEO_TESTIMONIAL_MESSAGE,
      );
    if (edit.format === "launch" && !edit.launchDate)
      throw new SokoBotRuntimeValidationError("A launch needs its real date.");
  }
  const credits =
    edit.kind === "commercial"
      ? creditsPerCommercialVideo(edit.durationSeconds)
      : creditsPerShortVideo(edit.script, edit.format);
  if (credits > input.maxCredits)
    throw new SokoBotRuntimeValidationError(
      `This video costs ${credits} credits, more than the ${input.maxCredits} allowed. Ask before spending more.`,
    );
  return { input, credits };
}

/**
 * Everything that can refuse a video before anything is sent, mirroring
 * {@link checkImageRequest}: an owner chat turn, a Project the owner can
 * open, a finished image to animate when one is named, and a price within
 * maxCredits.
 */
export async function checkVideoRequest(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
  toolCallId: string,
  operationKey: string | null = null,
) {
  const input = generateVideoInputSchema.parse(raw);
  const allowance = await mayMakeMediaForOwner(runtime, authorized, {
    projectId: input.projectId,
    capability: "generate_video",
  });
  if (!allowance)
    throw new SokoBotRuntimeAuthorizationError(
      "Videos are generated only when a person asks in chat. Describe the video you would make instead.",
    );
  runtime.refuseCmoRunMedia(authorized);
  const authoritySpend: MediaSpendRequest | null =
    allowance.grants &&
    allowance.grants.length > 0 &&
    !allowance.unboundedPerTurn
      ? {
          sokoBotId: authorized.turn.sokoBotId,
          workspaceId: authorized.turn.workspaceId,
          turnId: authorized.turn.id,
          toolCallId,
          operationKey,
          capability: "generate_video",
          projectId: input.projectId,
          images: 0,
          videos: 1,
          credits: input.maxCredits,
          grants: allowance.grants,
        }
      : null;
  if (authoritySpend) {
    await checkGrantSpendPreflight(prisma, authoritySpend);
  }
  const scope = await requireVideoAccess(
    runtime,
    authorized,
    input,
    toolCallId,
  );

  let sourceAssetId: string | null = null;
  if (input.imageJobId) {
    const source = await getJob({ ...scope, jobId: input.imageJobId });
    if (!source || source.video !== null)
      throw new SokoBotRuntimeValidationError(
        "imageJobId must be a generate_image job in this Project.",
      );
    if (!source.assetId)
      throw new SokoBotRuntimeValidationError(
        "That image is not ready yet. Check it with get_image first.",
      );
    sourceAssetId = source.assetId;
  }

  await ensureImageCatalogFresh();
  const animate = sourceAssetId !== null;
  const high = input.quality === "high";
  let model: VideoModel;
  let settings: VideoSettings;
  let credits: number;
  try {
    model = videoModel(
      animate
        ? high
          ? HIGH_QUALITY_ANIMATE_MODEL_ID
          : DEFAULT_ANIMATE_MODEL_ID
        : high
          ? HIGH_QUALITY_VIDEO_MODEL_ID
          : DEFAULT_VIDEO_MODEL_ID,
    );
    settings = validateVideoSettings(
      model,
      {
        ...defaultVideoSettings(model),
        ...(input.aspectRatio && !animate
          ? { aspectRatio: input.aspectRatio }
          : {}),
        ...(input.durationSeconds
          ? { durationSeconds: input.durationSeconds }
          : {}),
      },
      animate,
    );
    credits = creditsPerVideo(model, settings);
  } catch (error) {
    throw new SokoBotRuntimeValidationError(
      error instanceof Error ? error.message : "Invalid video settings",
    );
  }
  if (credits > input.maxCredits)
    throw new SokoBotRuntimeValidationError(
      `This video costs ${credits} credits, more than the ${input.maxCredits} allowed. Ask your owner before spending more.`,
    );
  return { input, model, settings, credits, sourceAssetId, authoritySpend };
}

/**
 * Everything that can refuse a talking video before anything is sent: an
 * owner chat turn, a Project the owner can open, a known presenter, a script
 * in the brand's voice and a price within maxCredits. It counts against the
 * same per-turn allowance as other videos.
 */
export async function checkTalkingVideoRequest(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
  toolCallId: string,
  operationKey: string | null = null,
) {
  const input = generateTalkingVideoInputSchema.parse(raw);
  const allowance = await mayMakeMediaForOwner(runtime, authorized, {
    projectId: input.projectId,
    capability: "generate_talking_video",
  });
  if (!allowance)
    throw new SokoBotRuntimeAuthorizationError(
      "Talking videos are made only when a person asks in chat. Write the script you would use instead.",
    );
  runtime.refuseCmoRunMedia(authorized);
  const authoritySpend: MediaSpendRequest | null =
    allowance.grants &&
    allowance.grants.length > 0 &&
    !allowance.unboundedPerTurn
      ? {
          sokoBotId: authorized.turn.sokoBotId,
          workspaceId: authorized.turn.workspaceId,
          turnId: authorized.turn.id,
          toolCallId,
          operationKey,
          capability: "generate_talking_video",
          projectId: input.projectId,
          images: 0,
          videos: 1,
          credits: input.maxCredits,
          grants: allowance.grants,
        }
      : null;
  if (authoritySpend) {
    await checkGrantSpendPreflight(prisma, authoritySpend);
  }
  await requireVideoAccess(runtime, authorized, input, toolCallId);
  if (
    input.presenter !== "owner" &&
    !findTalkingVideoPresenter(input.presenter)
  )
    throw new SokoBotRuntimeValidationError(
      "presenter must be owner (when the owner gave a photo) or one of maya, jonas, aisha, leo, elena, david, mei or omar.",
    );
  if (posesAsCustomerTestimonial(input.script))
    throw new SokoBotRuntimeValidationError(TALKING_VIDEO_TESTIMONIAL_MESSAGE);
  const model = talkingVideoModel();
  const extras = {
    siteShots: await talkingVideoShowsSite(input.projectId),
    broll: input.broll === true,
    music: input.music === true,
  };
  const credits = creditsPerTalkingVideo(model, input.script, extras);
  if (credits > input.maxCredits) {
    let fits = input.script.length;
    while (
      fits > 0 &&
      creditsPerTalkingVideo(model, "x".repeat(fits), extras) > input.maxCredits
    )
      fits--;
    throw new SokoBotRuntimeValidationError(
      `This video costs ${credits} credits, more than the ${input.maxCredits} allowed. ${fits >= 20 ? `A script of at most ${fits} characters fits; shorten it, or ask` : "Ask"} your owner before spending more.`,
    );
  }
  return { input, model, credits, authoritySpend };
}

/**
 * Cuso's own runs describe each piece's visual and Core makes the media:
 * runs that started their own made 25 files for 14 pieces, three at a time
 * against the studio's limit, and put one picture on three posts.
 */
export function refuseCmoRunMedia(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
): void {
  const { turn } = authorized;
  if (
    turn.source !== "CHAT" &&
    getSokoBotVersion(turn.versionId).profile === "cmo"
  )
    throw new SokoBotRuntimeValidationError(
      "Core makes the month's pictures and videos. Save the piece's visual (what it shows) and visualFileIds with save_strategy part pieces instead.",
    );
}

/** A project bot makes and reads images in its own Project only. */
export function requireImageProject(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  projectId: string,
) {
  const scope = authorized.reader.sharedScope;
  const refusal = sokoBotProjectRefusal(scope, [projectId]);
  if (refusal) throw new SokoBotRuntimeValidationError(refusal);
}
