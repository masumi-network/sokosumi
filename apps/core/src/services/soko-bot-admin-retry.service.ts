import type { Prisma, SokoBot, SokoBotTurn } from "@sokosumi/database";
import {
  isSokoBotCapability,
  isSokoBotSandboxCapability,
  parseOwnerAuthority,
} from "@sokosumi/soko-bot";
import {
  createNetworkScope,
  type NetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  sokoBotActingUserId,
  sokoBotScheduleActingUserId,
} from "@/lib/soko-bot/acting-user";
import type { PresetRoute } from "@/lib/soko-bot/classifier";
import {
  detachedNetworkScope,
  turnProvenance,
} from "@/lib/soko-bot/detached-network";
import {
  capabilitiesForWatchFollowUp,
  isReadOnlyCapability,
  isScheduleAuthorityRevoked,
  isWatchClientTurnId,
  type OwnerAuthorityAskedByKind,
  resolveSocialWriteOrigin,
} from "@/lib/soko-bot/owner-authority";
import {
  OWNER_SCHEDULE_TAINT_SELECT,
  type OwnerSchedulePolicy,
  resolvePinnedOwnerSchedulePolicy,
  storedOwnerSchedulePolicy,
  storedTurnBudgetClass,
} from "@/lib/soko-bot/owner-schedule-taint";
import {
  failedTurnRoute,
  isStoredMeetingPrep,
  SYSTEM_TURN_ROUTES,
  scheduleAuthorityRoute,
  storedMeetingPrepKind,
  storedMeetingRetrySlot,
  storedScheduleCapabilities,
  systemScheduleRoute,
} from "@/lib/soko-bot/system-routes";
import type { StartSokoBotTurnInput } from "@/lib/soko-bot/turn-start";
import {
  SokoBotRetryableStartError,
  SokoBotValidationError,
} from "@/services/soko-bot-control-plane.service";
import { buildScheduledSystemBeat } from "@/services/soko-bot-scheduled-beat.service";

const ORIGIN_UNAVAILABLE =
  "Cannot recover the original occurrence for this retry";
const ORIGIN_TURN = {
  id: true,
  source: true,
  clientTurnId: true,
  classifierVersion: true,
  classification: true,
} as const satisfies Prisma.SokoBotTurnSelect;
type OriginTurn = Prisma.SokoBotTurnGetPayload<{ select: typeof ORIGIN_TURN }>;
type DurableRetry = Pick<
  SokoBotTurn,
  "source" | "classifierVersion" | "classification" | "userMessage"
>;

// Schedules are Mainnet's: the admin console and the Calendar read Mainnet's schedule tables.
function mainnetScope(): NetworkScope {
  return createNetworkScope("mainnet");
}

/** The schedule's own client: Mainnet's, through the shared one on today's layout. */
function scheduleDb() {
  const scope = mainnetScope();
  return sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
}

const RUN_TURN = {
  ...ORIGIN_TURN,
  route: true,
  capabilityNames: true,
  userMessage: true,
  status: true,
  network: true,
  preprodGeneration: true,
} as const satisfies Prisma.SokoBotTurnSelect;

export async function loadAdminScheduleRun(sokoBotId: string, runId: string) {
  const scope = mainnetScope();
  const net = sharedTxAsNetworkDb(scope, scope.sharedDb);
  if (!net) return loadAdminScheduleRunOnSplit(scope, sokoBotId, runId);
  return net.sokoBotScheduleRun.findFirst({
    where: { id: runId, schedule: { sokoBotId } },
    include: {
      schedule: true,
      turn: { select: RUN_TURN },
    },
  });
}

/**
 * Split layout: the run with its schedule from Mainnet's tables, then its
 * turn from the shared side by its key: the object the relation read returns
 * on today's layout.
 */
async function loadAdminScheduleRunOnSplit(
  scope: NetworkScope,
  sokoBotId: string,
  runId: string,
) {
  const run = await scope.networkDb.sokoBotScheduleRun.findFirst({
    where: { id: runId, schedule: { sokoBotId } },
    include: { schedule: true },
  });
  if (!run) return null;
  const turn = run.turnId
    ? await scope.sharedDb.sokoBotTurn.findUnique({
        where: { id: run.turnId },
        select: RUN_TURN,
      })
    : null;
  return { ...run, turn };
}

async function meetingSlotForFailedTurn(
  sokoBotId: string,
  failed: OriginTurn,
): Promise<Date | null> {
  let turn = failed;
  const seen = new Set<string>();
  while (turn.source === "ADMIN_RETRY") {
    const slot = storedMeetingRetrySlot(turn);
    if (slot) return slot;
    if (seen.has(turn.id)) throw new SokoBotValidationError(ORIGIN_UNAVAILABLE);
    seen.add(turn.id);
    // Only Core writes these IDs on admin turns. A person's CHAT clientTurnId
    // and the text of any stored prompt have no authority over the retry.
    const [kind, target] = turn.clientTurnId.split(":");
    if (kind === "admin-schedule-retry" && target) {
      const run = await scheduleDb().sokoBotScheduleRun.findFirst({
        where: { id: target, schedule: { sokoBotId } },
        select: {
          scheduledFor: true,
          schedule: { select: { systemKey: true } },
        },
      });
      if (!run) throw new SokoBotValidationError(ORIGIN_UNAVAILABLE);
      return run.schedule.systemKey === "meeting-prep"
        ? run.scheduledFor
        : null;
    }
    if (kind !== "admin-retry" || !target)
      throw new SokoBotValidationError(ORIGIN_UNAVAILABLE);
    const parent = await prisma.sokoBotTurn.findFirst({
      where: { id: target, sokoBotId },
      select: ORIGIN_TURN,
    });
    if (!parent) throw new SokoBotValidationError(ORIGIN_UNAVAILABLE);
    turn = parent;
  }
  if (turn.source !== "SCHEDULE") return null;
  const match = /^schedule:([^:]+):(.+)$/.exec(turn.clientTurnId);
  const time = match && new Date(match[2]);
  const occurrence =
    match &&
    time &&
    Number.isFinite(time.getTime()) &&
    time.toISOString() === match[2]
      ? { scheduleId: match[1], scheduledFor: time }
      : null;
  const run = await scheduleDb().sokoBotScheduleRun.findFirst({
    where: { ...(occurrence ?? { turnId: turn.id }), schedule: { sokoBotId } },
    select: { scheduledFor: true, schedule: { select: { systemKey: true } } },
  });
  if (run)
    return run.schedule.systemKey === "meeting-prep" ? run.scheduledFor : null;
  if (isStoredMeetingPrep(turn)) {
    if (occurrence) return occurrence.scheduledFor;
    throw new SokoBotValidationError(ORIGIN_UNAVAILABLE);
  }
  if (occurrence) {
    // Retention can prune an old run. The original schedule still identifies
    // its kind, even when an operator rebound the occurrence to a newer turn.
    const schedule = await scheduleDb().sokoBotSchedule.findFirst({
      where: { id: occurrence.scheduleId, sokoBotId },
      select: { systemKey: true },
    });
    if (!schedule) throw new SokoBotValidationError(ORIGIN_UNAVAILABLE);
    if (schedule.systemKey === "meeting-prep") return occurrence.scheduledFor;
  }
  return null;
}

const REBUILD_MEETING =
  "Start a new retry to rebuild meeting evidence for the original occurrence.";

/** Old retries can still hold the original packet and a generic route. */
export async function meetingReplayRefusal(
  turn: OriginTurn & { sokoBotId: string },
): Promise<string | null> {
  if (turn.source === "SCHEDULE")
    return storedMeetingPrepKind(turn) === "legacy" ? REBUILD_MEETING : null;
  if (turn.source !== "ADMIN_RETRY" || storedMeetingRetrySlot(turn))
    return null;
  try {
    return (await meetingSlotForFailedTurn(turn.sokoBotId, turn))
      ? REBUILD_MEETING
      : null;
  } catch (error) {
    if (error instanceof SokoBotValidationError) return error.message;
    throw new SokoBotRetryableStartError(
      "Could not verify the original occurrence for this retry",
      { cause: error },
    );
  }
}

export async function scheduleRetryInput(
  bot: SokoBot,
  run: NonNullable<Awaited<ReturnType<typeof loadAdminScheduleRun>>>,
  boundTurnId: string | null,
) {
  if (run.schedule.systemKey === "meeting-prep")
    return meetingRetryInput(
      bot,
      run.scheduledFor,
      boundTurnId ? run.turn : null,
    );
  const systemRoute = systemScheduleRoute(run.schedule.systemKey);
  const hasPersistedAuthority =
    run.schedule.authority !== null && run.schedule.authority !== undefined;
  const revoked =
    !systemRoute && hasPersistedAuthority
      ? await isScheduleAuthorityRevoked(run.schedule)
      : false;
  const actingUserId = sokoBotScheduleActingUserId({
    requestedByUserId: run.schedule.requestedByUserId,
    systemKey: run.schedule.systemKey,
    sokoBot: bot,
  });
  // Intersect the original turn's capability list with the current schedule
  // and live grant so a formerly read-only occurrence can never gain write
  // tools after a later owner edit. When the original turn's capability list
  // is unavailable (e.g. run failed before creating a turn), fall back
  // restrictively to read-only capabilities.
  let presetRoute: PresetRoute | undefined = systemRoute;
  if (!systemRoute) {
    const hasOriginalTurnCaps = Array.isArray(run.turn?.capabilityNames);
    const currentScheduleCaps = (run.schedule.capabilityNames ?? []).filter(
      isSokoBotCapability,
    );
    const routeKind = run.turn?.route ?? "DELEGATE_TASK";
    if (hasOriginalTurnCaps) {
      const originalCaps =
        run.turn!.capabilityNames.filter(isSokoBotCapability);
      const scheduleCapSet = new Set(currentScheduleCaps);
      const narrowedCaps =
        currentScheduleCaps.length > 0
          ? originalCaps.filter((capability) => scheduleCapSet.has(capability))
          : originalCaps;
      if (narrowedCaps.length === 0) {
        presetRoute = {
          route: routeKind,
          reason:
            "Schedule run retry restricted: original turn had no overlapping capabilities with the current schedule.",
          capabilities: [],
          sandbox: false,
        };
      } else if (hasPersistedAuthority) {
        const intersected = scheduleAuthorityRoute({
          id: run.schedule.id,
          sokoBotId: run.schedule.sokoBotId,
          workspaceId: run.schedule.workspaceId,
          capabilityNames: narrowedCaps,
          authority: run.schedule.authority,
          actingUserId,
          botUserId: bot.userId,
          botProjectId: bot.projectId ?? null,
          botVersionId: bot.versionId ?? null,
          ...(revoked ? { revoked: true } : {}),
        });
        presetRoute = {
          ...intersected,
          route: routeKind,
        };
      } else {
        presetRoute = {
          route: routeKind,
          reason:
            "Schedule run retry restricted to original turn capabilities.",
          capabilities: narrowedCaps,
          sandbox: narrowedCaps.some(isSokoBotSandboxCapability),
        };
      }
    } else {
      const fallbackReadOnlyCaps = storedScheduleCapabilities(
        run.schedule.capabilityNames ?? [],
      ).filter(isReadOnlyCapability);
      if (fallbackReadOnlyCaps.length === 0) {
        presetRoute = {
          route: routeKind,
          reason:
            "Schedule run retry restricted: original turn capability list is unavailable.",
          capabilities: [],
          sandbox: false,
        };
      } else if (hasPersistedAuthority) {
        const intersected = scheduleAuthorityRoute({
          id: run.schedule.id,
          sokoBotId: run.schedule.sokoBotId,
          workspaceId: run.schedule.workspaceId,
          capabilityNames: fallbackReadOnlyCaps,
          authority: run.schedule.authority,
          actingUserId,
          botUserId: bot.userId,
          botProjectId: bot.projectId ?? null,
          botVersionId: bot.versionId ?? null,
          ...(revoked ? { revoked: true } : {}),
        });
        const readOnlyCaps = (intersected.capabilities ?? []).filter(
          isReadOnlyCapability,
        );
        presetRoute = {
          route: routeKind,
          reason:
            "Schedule run retry restricted to read-only capabilities because the original turn capability list is unavailable.",
          capabilities: readOnlyCaps,
          sandbox: false,
        };
      } else {
        presetRoute = {
          route: routeKind,
          reason:
            "Schedule run retry restricted to read-only capabilities because the original turn capability list is unavailable.",
          capabilities: fallbackReadOnlyCaps,
          sandbox: false,
        };
      }
    }
  }
  // Recover the original frozen occurrence instruction (`run.prompt` or the
  // failed turn's immutable `userMessage`). Never fall back to live
  // `run.schedule.prompt` when computing room permissions: a later schedule
  // edit must not redirect an earlier occurrence.
  const savedOccurrencePrompt = run.prompt ?? run.turn?.userMessage ?? null;
  let message = savedOccurrencePrompt ?? run.schedule.prompt;
  // When attempt 1 of a built-in system rhythm failed before building its beat
  // packet (`turnId: null` and bare/missing prompt), rebuild the beat so the
  // admin retry includes Core's pre-computed packet instead of the bare prompt.
  const needsSystemBeatRebuild =
    !boundTurnId &&
    run.schedule.systemKey !== null &&
    systemRoute !== undefined &&
    (run.turnId === null
      ? !savedOccurrencePrompt || savedOccurrencePrompt === run.schedule.prompt
      : !savedOccurrencePrompt);
  if (needsSystemBeatRebuild && run.schedule.systemKey) {
    const beat = await buildScheduledSystemBeat(
      bot,
      run.schedule.systemKey,
      run.scheduledFor,
      run.schedule.prompt,
    );
    if (beat.skip) {
      throw new SokoBotValidationError(
        `Nothing to brief for ${run.schedule.systemKey} retry`,
      );
    }
    message = beat.message;
  }
  const ownerSchedule = !systemRoute
    ? await resolvePinnedOwnerSchedulePolicy({
        schedule: { ...run.schedule, sokoBot: { userId: bot.userId } },
        occurrencePrompt: savedOccurrencePrompt,
        occurrenceCreatedAt: run.createdAt ?? run.scheduledFor,
        recordedBudgetClass: storedTurnBudgetClass(run.turn?.classification),
        revoked,
        existingPolicy: storedOwnerSchedulePolicy(run.turn?.classification),
      })
    : null;
  return {
    message,
    presetRoute,
    ...(ownerSchedule ? { ownerSchedule } : {}),
  };
}

async function meetingRetryInput(
  bot: SokoBot,
  slot: Date,
  durable?: DurableRetry | null,
) {
  if (!(slot instanceof Date) || !Number.isFinite(slot.getTime()))
    throw new SokoBotValidationError(ORIGIN_UNAVAILABLE);
  const presetRoute = {
    ...SYSTEM_TURN_ROUTES["meeting-prep"],
    meetingPrepSlot: slot.toISOString(),
  };
  if (durable) {
    if (storedMeetingRetrySlot(durable)?.getTime() !== slot.getTime())
      throw new SokoBotValidationError(
        "This retry already reserved an earlier brief. Start a new retry to rebuild its meeting evidence.",
      );
    return { presetRoute, message: durable.userMessage };
  }
  const beat = await buildScheduledSystemBeat(bot, "meeting-prep", slot, "");
  if (beat.skip)
    throw new SokoBotValidationError(
      "No meeting evidence for the original occurrence",
    );
  return { presetRoute, message: beat.message };
}

export async function failedRetryInput(
  bot: SokoBot,
  failed: SokoBotTurn,
  clientTurnId: string,
): Promise<StartSokoBotTurnInput> {
  await detachedNetworkScope(failed);
  const provenance = turnProvenance(failed);
  const durable =
    failed.source === "SCHEDULE" || failed.source === "ADMIN_RETRY"
      ? await prisma.sokoBotTurn.findUnique({
          where: {
            sokoBotId_clientTurnId: { sokoBotId: bot.id, clientTurnId },
          },
          select: {
            source: true,
            classification: true,
            classifierVersion: true,
            userMessage: true,
          },
        })
      : null;
  const slot =
    (durable && storedMeetingRetrySlot(durable)) ??
    (await meetingSlotForFailedTurn(bot.id, failed));
  const actingUserId = sokoBotActingUserId({
    requestedByUserId: failed.requestedByUserId,
    sokoBot: bot,
  });
  let presetRoute = slot ? undefined : failedTurnRoute(failed);
  let ownerSchedule: OwnerSchedulePolicy | null = null;
  if (
    !slot &&
    (failed.source === "SCHEDULE" ||
      failed.source === "ADMIN_RETRY" ||
      isWatchClientTurnId(failed.clientTurnId))
  ) {
    const origin = await resolveSocialWriteOrigin(failed);
    if (origin.watchAuthority && origin.watchAuthority.kind !== "none") {
      const persisted =
        origin.watchAuthority.kind === "watch"
          ? parseOwnerAuthority(origin.watchAuthority.authority)
          : null;
      if (origin.watchAuthority.kind !== "watch" || !persisted) {
        presetRoute = {
          route: failed.route ?? "DELEGATE_TASK",
          writeScope: presetRoute?.writeScope,
          reason:
            "Watch retry restricted: persisted owner authority unavailable or invalid.",
          capabilities: [],
          sandbox: false,
        };
      } else {
        const sharedBot = bot.userId === null;
        const askedByKind: OwnerAuthorityAskedByKind =
          failed.chainDepth > 0
            ? "ASSISTANT"
            : sharedBot
              ? "TEAMMATE"
              : actingUserId !== null && actingUserId === bot.userId
                ? "OWNER"
                : "TEAMMATE";
        const liveProjectId =
          origin.watchAuthority.watchProjectId ??
          bot.projectId ??
          origin.watchAuthority.botProjectId ??
          null;
        const capabilities = capabilitiesForWatchFollowUp(
          origin.watchAuthority.watchKind,
          failed.capabilityNames,
          {
            authority: persisted,
            live: {
              sokoBotId: bot.id,
              workspaceId: failed.workspaceId,
              versionId: bot.versionId ?? null,
              actingUserId,
              askedByKind,
              sharedBot,
              source: origin.source === "CHAT" ? "CHAT" : "SCHEDULE",
              ...(persisted.scheduleId
                ? { scheduleId: persisted.scheduleId }
                : {}),
              ...(liveProjectId
                ? {
                    targetScope: {
                      kind: "project" as const,
                      projectId: liveProjectId,
                    },
                  }
                : {}),
              hasWorkspaceAccess: true,
              botAlive: true,
              ...(origin.watchAuthority.revoked ? { revoked: true } : {}),
            },
          },
        );
        presetRoute = {
          route: failed.route ?? "DELEGATE_TASK",
          writeScope: presetRoute?.writeScope,
          reason: origin.watchAuthority.revoked
            ? "Watch retry restricted: owner authorization was revoked."
            : "Watch retry, intersected with its persisted owner authority.",
          capabilities,
          sandbox: capabilities.some(isSokoBotSandboxCapability),
        };
      }
    } else if (
      origin.source === "SCHEDULE" &&
      origin.scheduleAuthority.kind === "schedule"
    ) {
      const originalFailedCaps =
        failed.capabilityNames.filter(isSokoBotCapability);
      if (originalFailedCaps.length === 0) {
        presetRoute = {
          route: failed.route ?? "DELEGATE_TASK",
          writeScope: presetRoute?.writeScope,
          reason:
            "Schedule turn retry restricted: original turn had no capabilities.",
          capabilities: [],
          sandbox: false,
        };
      } else {
        const intersected = scheduleAuthorityRoute({
          id: origin.scheduleAuthority.scheduleId,
          sokoBotId: bot.id,
          workspaceId: failed.workspaceId,
          capabilityNames: originalFailedCaps,
          authority: origin.scheduleAuthority.authority,
          actingUserId,
          botUserId: bot.userId,
          botProjectId: bot.projectId ?? null,
          botVersionId: bot.versionId ?? null,
          ...(origin.scheduleAuthority.revoked ? { revoked: true } : {}),
        });
        presetRoute = {
          route: failed.route ?? intersected.route,
          writeScope: presetRoute?.writeScope,
          reason: intersected.reason,
          capabilities: intersected.capabilities,
          sandbox: intersected.sandbox,
        };
      }
      if (
        !origin.scheduleAuthority.revoked &&
        failed.chainDepth === 0 &&
        failed.parentTurnId === null &&
        !(failed.askedByUserId && failed.askedByUserId !== bot.userId)
      ) {
        const scope = mainnetScope();
        const net = sharedTxAsNetworkDb(scope, scope.sharedDb);
        const where = {
          id: origin.scheduleAuthority.scheduleId,
          sokoBotId: bot.id,
        };
        // The bot's owner is replaced below; the split layout does not join it.
        const scheduleRow = net
          ? await net.sokoBotSchedule.findFirst({
              where,
              select: OWNER_SCHEDULE_TAINT_SELECT,
            })
          : await scope.networkDb.sokoBotSchedule.findFirst({
              where,
              select: { ...OWNER_SCHEDULE_TAINT_SELECT, sokoBot: false },
            });
        if (scheduleRow) {
          ownerSchedule = await resolvePinnedOwnerSchedulePolicy({
            schedule: { ...scheduleRow, sokoBot: { userId: bot.userId } },
            occurrencePrompt: failed.userMessage.trim()
              ? failed.userMessage
              : null,
            occurrenceCreatedAt: failed.createdAt ?? null,
            recordedBudgetClass: storedTurnBudgetClass(failed.classification),
            revoked: origin.scheduleAuthority.revoked,
            existingPolicy: storedOwnerSchedulePolicy(failed.classification),
          });
        }
      }
    }
  }
  const input = slot
    ? await meetingRetryInput(bot, slot, durable)
    : { message: failed.userMessage, presetRoute };
  return {
    ...provenance,
    // A replay acts only for the person the failed turn acted for.
    userId: actingUserId,
    sokoBotId: bot.id,
    workspaceId: failed.workspaceId,
    source: "ADMIN_RETRY",
    clientTurnId,
    ...input,
    ...(ownerSchedule ? { ownerSchedule } : {}),
    // A retry replays untrusted text, so it must not replay it with a
    // wider grant than the turn that failed. Dropping these turned a
    // failed depth-1 turn another assistant asked for — read-only, and
    // its message written by that assistant — into an owner-audience
    // turn holding the whole route ceiling.
    ...(failed.chainDepth > 0 ||
    (failed.askedByUserId && failed.askedByUserId !== failed.requestedByUserId)
      ? {
          chat: {
            mentionId: failed.chatMentionId ?? "",
            responseMessageId: failed.chatResponseMessageId ?? "",
            askedByUserId: failed.askedByUserId,
            askedByBot: failed.chainDepth > 0,
            chainDepth: failed.chainDepth,
          },
        }
      : {}),
  };
}
