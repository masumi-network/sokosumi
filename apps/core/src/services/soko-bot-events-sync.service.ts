import { createHash } from "node:crypto";
import type {
  AgentJobStatus,
  Prisma,
  SokoBotDelegationKind,
  SokoBotTurnSource,
  SokoBotTurnStatus,
  TaskStatus,
  TaskVisibility,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import {
  type SokoBotFollowUpAllows,
  sokoBotFollowUpAllowsSchema,
} from "@sokosumi/soko-bot";
import { createError } from "evlog";
import { getEnv } from "@/config/env";
import {
  admittedPreprodGeneration,
  networkStamp,
} from "@/helpers/preprod-control";
import { isPostgresLockTimeout } from "@/helpers/prisma";
import { isPrivateTaskVisibleToHuman } from "@/helpers/task-visibility";
import {
  createNetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createCoreLogger, logCoreWarning } from "@/lib/evlog";
import {
  isPreprodOn,
  type Network,
  networkKey,
  requireNetwork,
} from "@/lib/network";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { sokoBotActingUserId } from "@/lib/soko-bot/acting-user";
import {
  JOB_WAKE_STATUSES,
  TASK_WAKE_STATUSES,
} from "@/lib/soko-bot/delegation-wake";
import {
  DetachedNetworkRefusal,
  isTemporaryDetachedRefusal,
} from "@/lib/soko-bot/detached-network";
import { consumedEventOccurrences } from "@/lib/soko-bot/event-inbox";
import { FOLLOW_UP_RETRY_SUFFIX } from "@/lib/soko-bot/follow-up-retry";
import {
  capabilitiesForDelegationFollowUp,
  intersectOwnerAuthority,
  isAuthorityRevokedInSources,
  loadRevokedAuthoritySources,
  type RevokedAuthoritySources,
  resolveDelegationWakeAuthority,
} from "@/lib/soko-bot/owner-authority";
import {
  isOwnerRequest,
  type OwnerRequestTurn,
  ownerAskedIn,
} from "@/lib/soko-bot/owner-request";
import { reportSokoBotReconciliationLeaseLoss } from "@/lib/soko-bot/reconciliation-lease";
import {
  DELEGATION_EVENT_TURN_PREFIX,
  inheritedFollowUpRoute,
} from "@/lib/soko-bot/system-routes";
import { roundCredits, taskCreditsCharged } from "@/lib/soko-bot/task-charges";
import { INVOLVING_DELEGATION } from "@/lib/soko-bot/task-involvement";
import {
  type networkSyncLease,
  SyncLeaseLost,
} from "@/services/network-sync-lease";
import {
  SokoBotBusyError,
  sokoBotControlPlane,
} from "@/services/soko-bot-control-plane.service";
import { proactiveGate } from "@/services/soko-bot-proactive.service";

const BATCH_SIZE = 500;
const MAX_CHANGES_PER_TURN = 8;

const FINISHED = new Set(["COMPLETED", "FAILED", "CANCELED"]);
const DECLINE_OR_FAILURE_STATUSES: ReadonlySet<string> = new Set([
  "DECLINED",
  "FAILED",
]);

/**
 * Whether an `EVENT` wake batch qualifies for `wakeModel` when
 * `selectiveOwnerWakes` is enabled: either an owner-originated delegation
 * settled as `COMPLETED` with a claimed non-empty `followUp` plan, or an
 * owner-originated delegation settled as `DECLINED` / `FAILED` (so decline
 * handling stays grounded instead of calling unrelated Coworkers).
 */
export function delegationBatchRequiresWakeModel(
  workChanges: readonly Pick<
    Change,
    "delegationId" | "entityId" | "ownerOriginated" | "to" | "followUp"
  >[],
  includedChanges: readonly Pick<Change, "entityId" | "to">[],
  claimed: ReadonlySet<string>,
): boolean {
  const latestStatusByEntity = new Map(
    includedChanges.map((change) => [change.entityId, change.to]),
  );
  return workChanges.some((change) => {
    if (change.ownerOriginated !== true) return false;
    const latestStatus = latestStatusByEntity.get(change.entityId);
    if (!latestStatus) return false;
    if (
      latestStatus === "COMPLETED" &&
      claimed.has(change.delegationId) &&
      change.to === "COMPLETED" &&
      Boolean(change.followUp?.trim())
    ) {
      return true;
    }
    return (
      DECLINE_OR_FAILURE_STATUSES.has(latestStatus) &&
      DECLINE_OR_FAILURE_STATUSES.has(change.to)
    );
  });
}

/**
 * A Job's change is its Agent's event status; get_job_status reports the
 * Job's own status (`digestJob`), in other words.
 */
const JOB_READ_STATUSES: Record<string, readonly string[]> = {
  // A paid Job settles past its Agent's last word: a result waiting for
  // payment, a dispute, a refund.
  COMPLETED: [
    "completed",
    "result_pending",
    "dispute_pending",
    "dispute_resolved",
    "refund_pending",
    "refund_resolved",
  ],
  FAILED: [
    "failed",
    "payment_failed",
    "dispute_pending",
    "dispute_resolved",
    "refund_pending",
    "refund_resolved",
  ],
};

/**
 * What the read returned that shows it saw this change. A second input
 * request reads "input_required" like the first, so only its event id says
 * which one the read saw.
 */
function readSawChange(
  current: { status: string; eventId: string | null },
  delegation: { task: unknown },
): Prisma.SokoBotToolCallWhereInput {
  if (delegation.task)
    return { result: { path: ["status"], equals: current.status } };
  if (current.status === "AWAITING_INPUT")
    return {
      result: {
        path: ["inputRequest", "eventId"],
        equals: current.eventId ?? "",
      },
    };
  const statuses = JOB_READ_STATUSES[current.status] ?? [
    current.status.toLowerCase(),
  ];
  return {
    OR: statuses.map((status) => ({
      result: { path: ["status"], equals: status },
    })),
  };
}

/**
 * The scan's sync row. Its `createdAt` is the cutover: Task events older than
 * it are baselined, never woken. Whoever writes events before a first scan
 * (the owner benchmark) creates the row first.
 */
export const SOKO_EVENTS_SYNC_KEY = "soko-events-v2";

export interface SokoBotEventsSyncInput {
  abortSignal: AbortSignal;
  shouldContinue: () => boolean;
  /**
   * Scan only this bot's delegations, from the first, and leave the shared
   * cursor where it is. The owner benchmark wakes its fixture bot this way.
   */
  sokoBotId?: string;
  /**
   * Scan only delegations these turns made. The owner benchmark passes its
   * journey's own turns, so another request's hand-over never wakes the bot
   * inside a journey.
   */
  turnIds?: readonly string[];
}

export interface SokoBotEventsSyncPreprodInput extends SokoBotEventsSyncInput {
  lease?: ReturnType<typeof networkSyncLease>;
}

export interface SokoBotEventsSyncResult {
  scanned: number;
  woken: number;
  deferred: number;
  failed: number;
}

interface Change {
  delegationId: string;
  eventId?: string | null;
  eventAt?: Date;
  designatedHandlerBotId?: string | null;
  kind: "TASK" | "JOB";
  entityId: string;
  name: string;
  from: string | null;
  to: string;
  /** Latest event comment: the Coworker's question, result, or failure reason. */
  note: string | null;
  /** Credits charged on the Task so far, set once it has finished. */
  creditsCharged?: number;
  /** The plan the bot attached to this delegation, while it has not run. */
  followUp?: string | null;
  /** The owner's request's tools, when the owner asked for that plan. */
  ownerGranted?: readonly string[];
  /** The owner's own limits for the plan, when they gave any. */
  followUpAllows?: SokoBotFollowUpAllows | null;
  /** Whether the delegation originated from an owner's own non-system request. */
  ownerOriginated?: boolean;
  /** The failed turn this change hands the plan over from, on its one retry. */
  retryOfTurnId?: string;
}

/** A follow-up plan the bot attached to delegated work, as one wake reports it. */
export interface FollowUpPlan {
  kind: Change["kind"];
  entityId: string;
  name: string;
  status: string;
  plans: string[];
  delegationIds: string[];
  /** The work settled: this wake carries the plan out, and it never comes back. */
  due: boolean;
  /** The owner's own limits for these plans, when they gave any. */
  allows: SokoBotFollowUpAllows[];
}

/** The limits as stored; anything else stored there is no limit. */
export function storedAllows(value: unknown): SokoBotFollowUpAllows | null {
  return sokoBotFollowUpAllowsSchema.safeParse(value).data ?? null;
}

/** "at most 3 images and 50 credits", from the owner's limits. */
function allowsText(allows: readonly SokoBotFollowUpAllows[]): string | null {
  const parts = allows.flatMap((allow) => [
    ...(allow.images
      ? [`${allow.images} image${allow.images > 1 ? "s" : ""}`]
      : []),
    ...(allow.maxCredits ? [`${allow.maxCredits} credits on media`] : []),
  ]);
  return parts.length ? `at most ${parts.join(" and ")}` : null;
}

/**
 * A Task that FAILED can be restarted with reply_to_task, so its plan waits;
 * a Job that failed is over. Cancelled or finished work settles the plan.
 */
function settlesFollowUp(kind: Change["kind"], status: string): boolean {
  return kind === "TASK"
    ? status === "COMPLETED" || status === "CANCELED"
    : status === "COMPLETED" || status === "FAILED";
}

/** The plans pending on the entities `changes` report, from every delegation on them. */
export function followUpPlans(
  changes: readonly Change[],
  delegations: readonly Change[] = changes,
): FollowUpPlan[] {
  const byEntity = new Map<string, FollowUpPlan>();
  for (const change of changes) {
    const plan = byEntity.get(change.entityId) ?? {
      kind: change.kind,
      entityId: change.entityId,
      name: change.name,
      status: change.to,
      plans: [],
      delegationIds: [],
      due: false,
      allows: [],
    };
    plan.status = change.to;
    plan.due = settlesFollowUp(change.kind, change.to);
    byEntity.set(change.entityId, plan);
  }
  for (const delegation of delegations) {
    const plan = byEntity.get(delegation.entityId);
    if (
      !plan ||
      !delegation.followUp ||
      plan.delegationIds.includes(delegation.delegationId)
    )
      continue;
    plan.delegationIds.push(delegation.delegationId);
    if (!plan.plans.includes(delegation.followUp))
      plan.plans.push(delegation.followUp);
    if (delegation.followUpAllows) plan.allows.push(delegation.followUpAllows);
  }
  return Array.from(byEntity.values()).filter((plan) => plan.plans.length);
}

function followUpLine(plan: FollowUpPlan): string {
  const label = `${plan.kind === "TASK" ? "Task" : "Job"} "${plan.name}" (id ${plan.entityId})`;
  const planned = plan.plans.map((text) => `"${text}"`).join(" and ");
  const limits = allowsText(plan.allows);
  if (plan.status === "COMPLETED")
    return `- ${label} is COMPLETED. Your plan: ${planned}.${limits ? ` The owner allowed ${limits}; Core refuses more.` : ""} Do it now: read the full result with ${plan.kind === "TASK" ? "get_task_status" : "get_job_status"}, put its substance into what you hand on (not only a link or a one-line summary), and report what you did. Something the plan prepares for the owner (a post, an email) is made as a draft on the project and account the plan names, left for their approval: publishing, scheduling and sending wait for their OK. This plan will not be handed to you again.`;
  if (plan.due)
    return `- ${label} is ${plan.status}, so your plan ${planned} will not run. Tell the owner if it mattered; to try again, attach the plan as followUp to the new ${plan.kind === "TASK" ? "Task" : "hire"}.`;
  return `- ${label} is ${plan.status}. Your plan for when it completes: ${planned}. Not due yet: Core hands it back to you when the work completes, so do not create a schedule for it.`;
}

interface BotWork {
  network: Network;
  /** The Preprod generation this tick admitted Preprod work under. */
  preprodGeneration?: number;
  sokoBotId: string;
  /** Who the turn acts for; null when a shared bot acts on its own. */
  userId: string | null;
  workspaceId: string;
  changes: Change[];
  /** Delegations whose baseline is set silently (first observation). */
  baselines: {
    delegationId: string;
    status: string;
    eventId?: string | null;
    eventAt?: Date;
  }[];
}

function inboxEventId(change: Change) {
  return change.eventId ?? `${change.entityId}:${change.to}`;
}

export function sokoBotEventClientTurnId(
  changes: Change[],
  network: Network,
): string {
  const occurrences = changes
    .map((c) => [c.kind, c.entityId, c.eventId ?? c.to])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return `${DELEGATION_EVENT_TURN_PREFIX}${createHash("sha256")
    .update(networkKey(network, JSON.stringify(occurrences)))
    .digest("hex")}`;
}

export function buildEventMessage(
  changes: Change[],
  plans: readonly FollowUpPlan[] = followUpPlans(changes),
): string {
  const lines = changes.map((change) => {
    const label = change.kind === "TASK" ? "Task" : "Job";
    const from = change.from ? ` (was ${change.from})` : "";
    const note = change.note
      ? `\n  Latest comment: ${change.note.replace(/\s+/g, " ").trim().slice(0, 600)}`
      : "";
    const charged =
      change.creditsCharged !== undefined
        ? ` Charged ${change.creditsCharged} credits.`
        : "";
    return `- ${label} "${change.name}" (id ${change.entityId}) is now ${change.to}${from}.${charged}${note}`;
  });
  return [
    "Delegated work changed status:",
    ...lines,
    "",
    ...(plans.length
      ? [
          "Follow-up plans you attached to this work:",
          ...plans.map(followUpLine),
          "",
        ]
      : []),
    ...(changes.some((change) => change.kind === "TASK")
      ? [
          "Read each Task with get_task_status. INPUT_REQUIRED: answer the Coworker with reply_to_task (status READY) when the answer is in the task, project, or memory; otherwise ask the owner one question. FAILED: decide between reply_to_task READY with guidance, a new linked Task, or reporting. If the Coworker declined or is at capacity, never restart it with reply_to_task READY, re-assign, or re-create the same Task for them; report plainly to the owner and offer options. COMPLETED: check the result and create linked follow-up Tasks when the request called for them. Compare the credits charged with what the owner approved and say plainly if it went over.",
        ]
      : []),
    ...(changes.some((change) => change.kind === "JOB")
      ? [
          "Read each Job with get_job_status. AWAITING_INPUT: answer its inputRequest with provide_job_input when the answer is in the request, project, or memory; otherwise ask the owner one question. FAILED: say why and decide between hiring again with a better brief, another Agent, or reporting. COMPLETED: read the result and files, use them for any next step, and show the Job with preview_result.",
        ]
      : []),
    "Update memory and any related schedule, then report briefly.",
  ].join("\n");
}

/**
 * Whether the background run that delegated this work read its latest change
 * itself before it ended. A read counts when it finished after the change:
 * one that started a moment before still returned it.
 */
async function backgroundRunReadChange(
  runTurnId: string,
  current: {
    id: string;
    status: string;
    eventId: string | null;
    eventAt?: Date | null;
  },
  delegation: { task: unknown; job: unknown },
): Promise<boolean> {
  const field = delegation.task ? "taskId" : "jobId";
  const read = await prisma.sokoBotToolCall.findFirst({
    where: {
      turnId: runTurnId,
      capability: delegation.task ? "get_task_status" : "get_job_status",
      status: "COMPLETED",
      input: { path: [field], equals: current.id },
      // What the read returned decides, not when it ran: one that started
      // before the change and was saved after it still said RUNNING.
      ...readSawChange(current, delegation),
      ...(current.eventAt ? { updatedAt: { gte: current.eventAt } } : {}),
    },
    select: { id: true },
  });
  return read !== null;
}

function pendingFollowUp(delegation: {
  followUp: string | null;
  followUpTurnId: string | null;
}): string | null {
  return delegation.followUpTurnId ? null : delegation.followUp;
}

/**
 * Authoritative media limits for a delegation's wake prompt: prefers persisted
 * `OwnerAuthority.limits`, falling back to legacy `followUpAllows`.
 */
function delegationWakeAllows(
  delegation: {
    id: string;
    authority?: unknown;
    followUpAllows?: unknown;
    turn: OwnerRequestTurn & {
      id?: string;
      sokoBotId: string;
      workspaceId: string;
      versionId?: string | null;
      parentTurnId: string | null;
      parentTurn: OwnerRequestTurn | null;
      sokoBot?: { userId?: string | null } | null;
    };
  },
  revokedSources?: RevokedAuthoritySources,
): SokoBotFollowUpAllows | null {
  const authority = resolveDelegationWakeAuthority(delegation, {
    sokoBotId: delegation.turn.sokoBotId,
    workspaceId: delegation.turn.workspaceId,
    versionId: delegation.turn.versionId ?? null,
  });
  if (
    authority.origin === "system" ||
    (revokedSources && isAuthorityRevokedInSources(authority, revokedSources))
  ) {
    return null;
  }
  if (authority.limits) {
    const mapped: SokoBotFollowUpAllows = {
      ...(authority.limits.images !== undefined
        ? { images: authority.limits.images }
        : {}),
      ...(authority.limits.maxMediaCredits !== undefined
        ? { maxCredits: authority.limits.maxMediaCredits }
        : {}),
    };
    return mapped.images !== undefined || mapped.maxCredits !== undefined
      ? mapped
      : null;
  }
  return storedAllows(delegation.followUpAllows);
}

/**
 * The tools of the turn that attached a follow-up, intersected through its
 * persisted `OwnerAuthority` (with deterministic fallback for pre-migration
 * rows where `authority === null`). Empty for expired, system, or non-owner
 * delegations.
 */
function ownerRequestGrant(
  delegation: {
    id: string;
    authority?: unknown;
    followUp: string | null;
    followUpAllows?: unknown;
    followUpTurnId: string | null;
    task?: { projectId?: string | null } | null;
    job?: { task?: { projectId?: string | null } | null } | null;
    turn: OwnerRequestTurn & {
      id?: string;
      sokoBotId: string;
      workspaceId: string;
      versionId?: string | null;
      parentTurnId: string | null;
      parentTurn: OwnerRequestTurn | null;
      capabilityNames: string[];
      sokoBot?: { userId?: string | null; projectId?: string | null } | null;
    };
  },
  revokedSources?: RevokedAuthoritySources,
): readonly string[] {
  if (!pendingFollowUp(delegation)) return [];
  const authority = resolveDelegationWakeAuthority(delegation, {
    sokoBotId: delegation.turn.sokoBotId,
    workspaceId: delegation.turn.workspaceId,
    versionId: delegation.turn.versionId ?? null,
  });
  if (authority.origin === "system") return [];
  const revoked = revokedSources
    ? isAuthorityRevokedInSources(authority, revokedSources)
    : false;
  const actingUserId = sokoBotActingUserId({
    requestedByUserId: delegation.turn.requestedByUserId,
    sokoBot: { userId: delegation.turn.sokoBot?.userId ?? null },
  });
  const sharedBot = delegation.turn.sokoBot?.userId === null;
  const askedByKind =
    delegation.turn.chainDepth > 0
      ? ("ASSISTANT" as const)
      : sharedBot
        ? ("TEAMMATE" as const)
        : delegation.turn.askedByUserId !== null &&
            delegation.turn.askedByUserId !== delegation.turn.requestedByUserId
          ? ("TEAMMATE" as const)
          : ("OWNER" as const);
  const liveProjectId =
    delegation.task?.projectId ??
    delegation.job?.task?.projectId ??
    delegation.turn.sokoBot?.projectId ??
    null;
  const liveBase = {
    sokoBotId: delegation.turn.sokoBotId,
    workspaceId: delegation.turn.workspaceId,
    versionId: delegation.turn.versionId ?? null,
    actingUserId,
    askedByKind,
    sharedBot,
    source: "EVENT" as const,
    ...(authority.scheduleId ? { scheduleId: authority.scheduleId } : {}),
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
    ...(revoked ? { revoked: true } : {}),
  };
  const effective = intersectOwnerAuthority(authority, {
    ...liveBase,
    offeredCapabilities: [],
  });
  if (!effective.effective) return [];
  return capabilitiesForDelegationFollowUp(delegation.turn.capabilityNames, {
    authority: effective.authority,
    live: liveBase,
  });
}

/**
 * Whether a delegation wake originated from an owner's own non-system request
 * (direct owner CHAT, owner CHAT background run, or verified non-system owner
 * authority): never a teammate, another assistant (`chainDepth > 0`), an
 * unowned shared-bot turn (`userId: null`), or a built-in system rhythm such
 * as `standup` or `cmo-daily-run`.
 */
function isOwnerOriginatedDelegation(
  delegation: {
    id: string;
    authority?: unknown;
    followUpAllows?: unknown;
    turn: OwnerRequestTurn & {
      id?: string;
      sokoBotId: string;
      workspaceId: string;
      versionId?: string | null;
      status?: string | null;
      parentTurnId: string | null;
      parentTurn: OwnerRequestTurn | null;
      sokoBot?: { userId?: string | null } | null;
    };
  },
  revokedSources?: RevokedAuthoritySources,
): boolean {
  const actingUserId = sokoBotActingUserId({
    requestedByUserId: delegation.turn.requestedByUserId,
    sokoBot: { userId: delegation.turn.sokoBot?.userId ?? null },
  });
  if (actingUserId === null) return false;
  if (
    delegation.turn.sokoBot?.userId &&
    delegation.turn.sokoBot.userId !== actingUserId
  ) {
    return false;
  }
  if (!ownerAskedIn(delegation.turn)) return false;
  if (
    delegation.turn.parentTurnId &&
    (!delegation.turn.parentTurn || !ownerAskedIn(delegation.turn.parentTurn))
  ) {
    return false;
  }
  if (delegation.turn.status === "CANCELLED") return false;
  if (delegation.authority !== null && delegation.authority !== undefined) {
    const authority = resolveDelegationWakeAuthority(delegation, {
      sokoBotId: delegation.turn.sokoBotId,
      workspaceId: delegation.turn.workspaceId,
      versionId: delegation.turn.versionId ?? null,
    });
    if (authority.origin === "system") return false;
    if (authority.ownerUserId !== actingUserId) return false;
    if (
      revokedSources &&
      isAuthorityRevokedInSources(authority, revokedSources)
    ) {
      return false;
    }
    return true;
  }
  // Without persisted OwnerAuthority, fail closed on SCHEDULE/EVENT/INGEST
  // turns (which could be built-in rhythms like stand-up); only direct owner
  // CHAT or owner CHAT background runs qualify.
  return isOwnerRequest(delegation.turn);
}

/**
 * Turns a follow-up plan was handed to that FAILED and were not themselves
 * a retry: those plans get one more turn. A failed retry stays failed.
 */
async function failedFollowUpTurns(
  turnIds: readonly string[],
): Promise<Map<string, FailedFollowUpTurn>> {
  if (!turnIds.length) return new Map();
  const failed = await prisma.sokoBotTurn.findMany({
    where: { id: { in: [...new Set(turnIds)] }, status: "FAILED" },
    select: {
      id: true,
      eventInbox: { select: { eventId: true, entityId: true } },
    },
  });
  return new Map(
    failed.map((turn) => [
      turn.id,
      {
        retried: new Set(
          turn.eventInbox
            .filter((entry) => entry.eventId.endsWith(FOLLOW_UP_RETRY_SUFFIX))
            .map((entry) => entry.entityId),
        ),
      },
    ]),
  );
}

/**
 * A failed turn and the Tasks and Jobs whose plans it carried as a retry:
 * those are spent, while a first hand-over in the same turn still gets one.
 */
interface FailedFollowUpTurn {
  retried: ReadonlySet<string>;
}

/** One row of the split layout's delegation page statement. */
interface SplitPageRow {
  id: string;
  turnId: string;
  kind: SokoBotDelegationKind;
  network: string | null;
  lastSeenStatus: string | null;
  lastSeenEventId: string | null;
  lastSeenEventAt: Date | null;
  followUp: string | null;
  followUpAllows: Prisma.JsonValue | null;
  authority: Prisma.JsonValue | null;
  followUpTurnId: string | null;
  taskId: string | null;
  taskName: string;
  taskStatus: TaskStatus;
  taskVisibility: TaskVisibility;
  taskOwnerId: string | null;
  taskWorkspaceId: string;
  taskProjectId: string | null;
  taskArchivedAt: Date | null;
  taskAssigneeSokoBotId: string | null;
  taskEventId: string | null;
  taskEventComment: string | null;
  taskEventCreatedAt: Date;
  taskEventSokoBotId: string | null;
  jobId: string | null;
  jobName: string | null;
  jobOwnerId: string | null;
  jobWorkspaceId: string;
  jobTaskId: string | null;
  jobTaskVisibility: TaskVisibility;
  jobTaskOwnerId: string | null;
  jobTaskProjectId: string | null;
  jobEventId: string | null;
  jobEventStatus: AgentJobStatus;
  jobEventCreatedAt: Date;
  turnSokoBotId: string;
  turnRequestedByUserId: string | null;
  botUserId: string | null;
  botProjectId: string | null;
  turnWorkspaceId: string;
  turnVersionId: string | null;
  turnParentTurnId: string | null;
  turnStatus: SokoBotTurnStatus;
  turnSource: SokoBotTurnSource;
  turnChainDepth: number;
  turnAskedByUserId: string | null;
  turnCapabilityNames: string[];
  parentId: string | null;
  parentSource: SokoBotTurnSource;
  parentChainDepth: number;
  parentAskedByUserId: string | null;
  parentRequestedByUserId: string | null;
  unseenTaskEvents?: {
    id: string;
    createdAt: string | Date;
    status: TaskStatus | null;
    comment: string | null;
    sokoBotId: string | null;
  }[];
}

/**
 * The split layout's delegation page: today's layout reads the same rows
 * through Prisma's relation loader. One statement returns each delegation
 * with its Task and newest Task event, its Mainnet Job with the Job's newest
 * event and shared parent Task, and its turn, so all come from one snapshot
 * (a Job renamed, deleted or given an event mid-read is seen before or after,
 * never half). Without `preprodGeneration` it is the Mainnet page: Task
 * delegations and Mainnet or untagged Job delegations, with Mainnet Jobs; a
 * row linked to a Task too reads its Mainnet Job, as on today's layout. With
 * it, the Preprod page: Job-only Preprod delegations saved under that open
 * generation, with Preprod Jobs. Each has its own cursor, so Preprod work
 * never takes a place on Mainnet's page.
 */
export async function readSplitDelegationPage(
  input: Pick<SokoBotEventsSyncInput, "sokoBotId" | "turnIds">,
  cursor?: string | null,
  preprodGeneration: number | null = null,
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
) {
  // An empty cursor or bot id means none, as today's layout reads them.
  const after = cursor || null;
  const sokoBotId = input.sokoBotId || null;
  const turnIds = input.turnIds ? [...input.turnIds] : null;
  const network: Network = preprodGeneration === null ? "mainnet" : "preprod";
  const link = netTable(network, "soko_bot_delegation_job");
  const delegation = sharedTable("soko_bot_delegation");
  const pageSource =
    preprodGeneration === null
      ? PrismaRaw.sql`${delegation} d LEFT JOIN ${link} l
        ON l."delegationId" = d.id AND l.network = d.network`
      : PrismaRaw.sql`${link} l JOIN LATERAL (
        SELECT child.id, child."turnId", child.kind, child.network, child."taskId",
          child."lastSeenStatus", child."lastSeenEventId", child."lastSeenEventAt",
          child."followUp", child."followUpAllows", child.authority, child."followUpTurnId", child.action
        FROM ${delegation} child
        WHERE child.id = l."delegationId" AND child.network = l.network
          AND child."taskId" IS NULL AND child."preprodGeneration" = ${preprodGeneration}::int
        LIMIT 1
      ) d ON TRUE`;
  const pageKey =
    preprodGeneration === null
      ? PrismaRaw.sql`d.id`
      : PrismaRaw.sql`l."delegationId"`;
  const pageRows =
    preprodGeneration === null
      ? isPreprodOn()
        ? PrismaRaw.sql`(d."taskId" IS NOT NULL OR l."jobId" IS NOT NULL) AND d.network IS DISTINCT FROM 'preprod'`
        : PrismaRaw.sql`(d."taskId" IS NOT NULL OR l."jobId" IS NOT NULL)`
      : PrismaRaw.sql`TRUE`;
  // Mainnet handles tagged Tasks independently. Preprod has no dual-Task writer, and switch-off wipes its links.
  // The page is chosen from the delegation and its required turn and bot
  // first; the optional relations join to those rows only. A missing Task,
  // Job or parent never drops a delegation from the page.
  const rows = await db.$queryRaw<SplitPageRow[]>`
    WITH page AS MATERIALIZED (
      SELECT
        d."id", d."turnId", d."kind", d."network", d."taskId", l."jobId",
        d."lastSeenStatus", d."lastSeenEventId", d."lastSeenEventAt",
        d."followUp", d."followUpAllows", d."authority", d."followUpTurnId",
        t."sokoBotId" AS "turnSokoBotId",
        t."requestedByUserId" AS "turnRequestedByUserId",
        b."userId" AS "botUserId", b."projectId" AS "botProjectId",
        t."workspaceId" AS "turnWorkspaceId", t."versionId" AS "turnVersionId",
        t."parentTurnId" AS "turnParentTurnId",
        t."status" AS "turnStatus", t."source" AS "turnSource",
        t."chainDepth" AS "turnChainDepth",
        t."askedByUserId" AS "turnAskedByUserId",
        t."capabilityNames" AS "turnCapabilityNames"
      FROM ${pageSource}
      JOIN ${sharedTable("soko_bot_turn")} t ON t."id" = d."turnId"
      JOIN ${sharedTable("soko_bot")} b ON b."id" = t."sokoBotId"
      WHERE (${after}::uuid IS NULL OR ${pageKey} > ${after}::uuid)
        AND (${turnIds}::uuid[] IS NULL OR d."turnId" = ANY(${turnIds}::uuid[]))
        AND ${pageRows}
        AND d."action" <> ${INVOLVING_DELEGATION.action.not}
        AND (${sokoBotId}::uuid IS NULL OR t."sokoBotId" = ${sokoBotId}::uuid)
        AND b."archivedAt" IS NULL
        AND b."adminPausedAt" IS NULL
        AND b."proactivePaused" = false
      ORDER BY ${pageKey} ASC
      LIMIT ${BATCH_SIZE}
    )
    SELECT
      p."id", p."turnId", p."kind"::text AS "kind", p."network",
      p."lastSeenStatus", p."lastSeenEventId", p."lastSeenEventAt",
      p."followUp", p."followUpAllows", p."authority", p."followUpTurnId",
      dt."id" AS "taskId", dt."name" AS "taskName",
      dt."status"::text AS "taskStatus",
      dt."visibility"::text AS "taskVisibility",
      dt."ownerId" AS "taskOwnerId", dt."workspaceId" AS "taskWorkspaceId",
      dt."projectId" AS "taskProjectId", dt."archivedAt" AS "taskArchivedAt",
      dt."assigneeSokoBotId" AS "taskAssigneeSokoBotId",
      te."id" AS "taskEventId", te."comment" AS "taskEventComment",
      te."createdAt" AS "taskEventCreatedAt",
      te."sokoBotId" AS "taskEventSokoBotId",
      j."id" AS "jobId", j."name" AS "jobName", j."ownerId" AS "jobOwnerId",
      j."workspaceId" AS "jobWorkspaceId",
      jt."id" AS "jobTaskId", jt."visibility"::text AS "jobTaskVisibility",
      jt."ownerId" AS "jobTaskOwnerId", jt."projectId" AS "jobTaskProjectId",
      je."id" AS "jobEventId", je."status"::text AS "jobEventStatus",
      je."createdAt" AS "jobEventCreatedAt",
      p."turnSokoBotId", p."turnRequestedByUserId",
      p."botUserId", p."botProjectId",
      p."turnWorkspaceId", p."turnVersionId", p."turnParentTurnId",
      p."turnStatus"::text AS "turnStatus",
      p."turnSource"::text AS "turnSource",
      p."turnChainDepth", p."turnAskedByUserId", p."turnCapabilityNames",
      pt."id" AS "parentId", pt."source"::text AS "parentSource",
      pt."chainDepth" AS "parentChainDepth",
      pt."askedByUserId" AS "parentAskedByUserId",
      pt."requestedByUserId" AS "parentRequestedByUserId"
    FROM page p
    -- Each relation is a lookup per page row: LIMIT keeps the planner from
    -- inlining the subquery and hashing the whole table for one page.
    LEFT JOIN LATERAL (
      SELECT x.* FROM ${sharedTable("task")} x WHERE x."id" = p."taskId" LIMIT 1
    ) dt ON TRUE
    LEFT JOIN LATERAL (
      SELECT e."id", e."comment", e."createdAt", e."sokoBotId"
      FROM ${sharedTable("taskEvent")} e
      WHERE e."taskId" = dt."id"
      ORDER BY e."createdAt" DESC, e."id" DESC
      LIMIT 1
    ) te ON TRUE
    LEFT JOIN LATERAL (
      SELECT x.* FROM ${netTable(network, "Job")} x WHERE x."id" = p."jobId" LIMIT 1
    ) j ON TRUE
    LEFT JOIN LATERAL (
      SELECT x.* FROM ${sharedTable("task")} x WHERE x."id" = j."taskId" LIMIT 1
    ) jt ON TRUE
    LEFT JOIN LATERAL (
      SELECT e."id", e."status", e."createdAt"
      FROM ${netTable(network, "jobEvent")} e
      WHERE e."jobId" = j."id"
      ORDER BY e."createdAt" DESC, e."id" DESC
      LIMIT 1
    ) je ON TRUE
    LEFT JOIN LATERAL (
      SELECT x.* FROM ${sharedTable("soko_bot_turn")} x
      WHERE x."id" = p."turnParentTurnId" LIMIT 1
    ) pt ON TRUE
    ORDER BY p."id" ASC
  `;
  return mapSplitPageRows(rows);
}

function mapSplitPageRows(rows: SplitPageRow[]) {
  // The shape Prisma's relation loader returns on today's layout; a related
  // row is absent exactly when its primary key is NULL.
  return rows.map((row) => ({
    id: row.id,
    turnId: row.turnId,
    kind: row.kind,
    network: row.network,
    lastSeenStatus: row.lastSeenStatus,
    lastSeenEventId: row.lastSeenEventId,
    lastSeenEventAt: row.lastSeenEventAt,
    followUp: row.followUp,
    followUpAllows: row.followUpAllows,
    authority: row.authority,
    followUpTurnId: row.followUpTurnId,
    task:
      row.taskId === null
        ? null
        : {
            id: row.taskId,
            name: row.taskName,
            status: row.taskStatus,
            visibility: row.taskVisibility,
            ownerId: row.taskOwnerId,
            workspaceId: row.taskWorkspaceId,
            projectId: row.taskProjectId,
            archivedAt: row.taskArchivedAt,
            assigneeSokoBotId: row.taskAssigneeSokoBotId,
            events:
              row.taskEventId === null
                ? []
                : [
                    {
                      id: row.taskEventId,
                      comment: row.taskEventComment,
                      createdAt: row.taskEventCreatedAt,
                      sokoBotId: row.taskEventSokoBotId,
                    },
                  ],
          },
    job:
      row.jobId === null
        ? null
        : {
            id: row.jobId,
            name: row.jobName,
            ownerId: row.jobOwnerId,
            workspaceId: row.jobWorkspaceId,
            task:
              row.jobTaskId === null
                ? null
                : {
                    visibility: row.jobTaskVisibility,
                    ownerId: row.jobTaskOwnerId,
                    projectId: row.jobTaskProjectId,
                  },
            events:
              row.jobEventId === null
                ? []
                : [
                    {
                      id: row.jobEventId,
                      status: row.jobEventStatus,
                      createdAt: row.jobEventCreatedAt,
                    },
                  ],
          },
    turn: {
      id: row.turnId,
      sokoBotId: row.turnSokoBotId,
      requestedByUserId: row.turnRequestedByUserId,
      sokoBot: { userId: row.botUserId, projectId: row.botProjectId },
      workspaceId: row.turnWorkspaceId,
      versionId: row.turnVersionId,
      parentTurnId: row.turnParentTurnId,
      status: row.turnStatus,
      source: row.turnSource,
      chainDepth: row.turnChainDepth,
      askedByUserId: row.turnAskedByUserId,
      capabilityNames: row.turnCapabilityNames,
      parentTurn:
        row.parentId === null
          ? null
          : {
              source: row.parentSource,
              chainDepth: row.parentChainDepth,
              askedByUserId: row.parentAskedByUserId,
              requestedByUserId: row.parentRequestedByUserId,
            },
    },
    ...(row.unseenTaskEvents
      ? {
          unseenTaskEvents: row.unseenTaskEvents.map((ev) => ({
            ...ev,
            createdAt:
              ev.createdAt instanceof Date
                ? ev.createdAt
                : new Date(ev.createdAt),
          })),
        }
      : {}),
  }));
}

const SOKO_PREPROD_TASK_EVENTS_SYNC_KEY = networkKey(
  "preprod",
  `${SOKO_EVENTS_SYNC_KEY}:task`,
);

export const PREPROD_WAKE_LOCK_TIMEOUT_MS = 250;
const PREPROD_WAKE_LOCK_TIMEOUT_SQL = PrismaRaw.raw(
  `'${PREPROD_WAKE_LOCK_TIMEOUT_MS}ms'`,
);

async function withPreprodReadLockTimeout<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<{ locked: false; value: T } | { locked: true }> {
  try {
    const value = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = ${PREPROD_WAKE_LOCK_TIMEOUT_SQL}`;
      return await work(tx);
    });
    return { locked: false, value };
  } catch (error) {
    if (isPostgresLockTimeout(error)) return { locked: true };
    throw error;
  }
}

async function readSplitPreprodTaskCandidateIds(
  input: Pick<SokoBotEventsSyncInput, "sokoBotId" | "turnIds">,
  preprodGeneration: number,
  cursor?: string | null,
): Promise<string[]> {
  const after = cursor || null;
  const sokoBotId = input.sokoBotId || null;
  const turnIds = input.turnIds ? [...input.turnIds] : null;
  const notAction = INVOLVING_DELEGATION.action.not;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT d."id"
    FROM ${sharedTable("soko_bot_delegation")} d
    JOIN ${sharedTable("soko_bot_turn")} t ON t."id" = d."turnId"
    JOIN ${sharedTable("soko_bot")} b ON b."id" = t."sokoBotId"
    WHERE (${after}::uuid IS NULL OR d."id" > ${after}::uuid)
      AND (${turnIds}::uuid[] IS NULL OR d."turnId" = ANY(${turnIds}::uuid[]))
      AND d."network" = 'preprod'
      AND d."preprodGeneration" = ${preprodGeneration}::int
      AND d."taskId" IS NOT NULL
      AND d."action" <> ${notAction}
      AND (${sokoBotId}::uuid IS NULL OR t."sokoBotId" = ${sokoBotId}::uuid)
      AND b."archivedAt" IS NULL
      AND b."adminPausedAt" IS NULL
      AND b."proactivePaused" = false
    ORDER BY d."id" ASC
    LIMIT ${BATCH_SIZE}
  `;
  return rows.map((row) => row.id);
}

async function reselectSplitPreprodTaskDelegations(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  ids: readonly string[],
  preprodGeneration: number,
  scanCreatedAt: Date,
) {
  if (ids.length === 0) return [];
  const candidateIds = [...ids];
  const notAction = INVOLVING_DELEGATION.action.not;
  const rows = await tx.$queryRaw<SplitPageRow[]>`
    WITH page AS MATERIALIZED (
      SELECT
        d."id", d."turnId", d."kind", d."network", d."taskId", l."jobId",
        d."lastSeenStatus", d."lastSeenEventId", d."lastSeenEventAt",
        d."followUp", d."followUpAllows", d."authority", d."followUpTurnId",
        t."sokoBotId" AS "turnSokoBotId",
        t."requestedByUserId" AS "turnRequestedByUserId",
        b."userId" AS "botUserId", b."projectId" AS "botProjectId",
        t."workspaceId" AS "turnWorkspaceId", t."versionId" AS "turnVersionId",
        t."parentTurnId" AS "turnParentTurnId",
        t."status" AS "turnStatus", t."source" AS "turnSource",
        t."chainDepth" AS "turnChainDepth",
        t."askedByUserId" AS "turnAskedByUserId",
        t."capabilityNames" AS "turnCapabilityNames"
      FROM ${sharedTable("soko_bot_delegation")} d
      JOIN ${sharedTable("soko_bot_turn")} t ON t."id" = d."turnId"
      JOIN ${sharedTable("soko_bot")} b ON b."id" = t."sokoBotId"
      LEFT JOIN ${netTable("preprod", "soko_bot_delegation_job")} l
        ON l."delegationId" = d."id" AND l."network" = 'preprod'
      WHERE d."id" = ANY(${candidateIds}::uuid[])
        AND d."network" = 'preprod'
        AND d."preprodGeneration" = ${preprodGeneration}::int
        AND d."taskId" IS NOT NULL
        AND d."action" <> ${notAction}
        AND b."archivedAt" IS NULL
        AND b."adminPausedAt" IS NULL
        AND b."proactivePaused" = false
      ORDER BY d."id" ASC
    )
    SELECT
      p."id", p."turnId", p."kind"::text AS "kind", p."network",
      p."lastSeenStatus", p."lastSeenEventId", p."lastSeenEventAt",
      p."followUp", p."followUpAllows", p."authority", p."followUpTurnId",
      dt."id" AS "taskId", dt."name" AS "taskName",
      dt."status"::text AS "taskStatus",
      dt."visibility"::text AS "taskVisibility",
      dt."ownerId" AS "taskOwnerId", dt."workspaceId" AS "taskWorkspaceId",
      dt."projectId" AS "taskProjectId", dt."archivedAt" AS "taskArchivedAt",
      dt."assigneeSokoBotId" AS "taskAssigneeSokoBotId",
      te."id" AS "taskEventId", te."comment" AS "taskEventComment",
      te."createdAt" AS "taskEventCreatedAt",
      te."sokoBotId" AS "taskEventSokoBotId",
      ute."unseenTaskEvents",
      j."id" AS "jobId", j."name" AS "jobName", j."ownerId" AS "jobOwnerId",
      j."workspaceId" AS "jobWorkspaceId",
      jt."id" AS "jobTaskId", jt."visibility"::text AS "jobTaskVisibility",
      jt."ownerId" AS "jobTaskOwnerId", jt."projectId" AS "jobTaskProjectId",
      je."id" AS "jobEventId", je."status"::text AS "jobEventStatus",
      je."createdAt" AS "jobEventCreatedAt",
      p."turnSokoBotId", p."turnRequestedByUserId",
      p."botUserId", p."botProjectId",
      p."turnWorkspaceId", p."turnVersionId", p."turnParentTurnId",
      p."turnStatus"::text AS "turnStatus",
      p."turnSource"::text AS "turnSource",
      p."turnChainDepth", p."turnAskedByUserId", p."turnCapabilityNames",
      pt."id" AS "parentId", pt."source"::text AS "parentSource",
      pt."chainDepth" AS "parentChainDepth",
      pt."askedByUserId" AS "parentAskedByUserId",
      pt."requestedByUserId" AS "parentRequestedByUserId"
    FROM page p
    LEFT JOIN LATERAL (
      SELECT x.* FROM ${sharedTable("task")} x WHERE x."id" = p."taskId" LIMIT 1
    ) dt ON TRUE
    LEFT JOIN LATERAL (
      SELECT e."id", e."comment", e."createdAt", e."sokoBotId"
      FROM ${sharedTable("taskEvent")} e
      WHERE e."taskId" = dt."id"
      ORDER BY e."createdAt" DESC, e."id" DESC
      LIMIT 1
    ) te ON TRUE
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object(
            'id', ue."id",
            'createdAt', ue."createdAt",
            'status', ue."status"::text,
            'comment', ue."comment",
            'sokoBotId', ue."sokoBotId"
          )
          ORDER BY ue."createdAt" ASC, ue."id" ASC
        ),
        '[]'::json
      ) AS "unseenTaskEvents"
      FROM (
        SELECT e."id", e."createdAt", e."status", e."comment", e."sokoBotId"
        FROM ${sharedTable("taskEvent")} e
        WHERE p."lastSeenEventAt" IS NOT NULL
          AND dt."id" IS NOT NULL
          AND e."taskId" = dt."id"
          AND (
            e."createdAt" > GREATEST(p."lastSeenEventAt", ${scanCreatedAt}::timestamptz)
            OR (
              e."createdAt" = GREATEST(p."lastSeenEventAt", ${scanCreatedAt}::timestamptz)
              AND e."id" > CASE
                WHEN p."lastSeenEventAt" >= ${scanCreatedAt}::timestamptz
                THEN COALESCE(p."lastSeenEventId", '')
                ELSE ''
              END
            )
          )
        ORDER BY e."createdAt" ASC, e."id" ASC
        LIMIT ${MAX_CHANGES_PER_TURN}
      ) ue
    ) ute ON TRUE
    LEFT JOIN LATERAL (
      SELECT x.* FROM ${netTable("preprod", "Job")} x WHERE x."id" = p."jobId" LIMIT 1
    ) j ON TRUE
    LEFT JOIN LATERAL (
      SELECT x.* FROM ${sharedTable("task")} x WHERE x."id" = j."taskId" LIMIT 1
    ) jt ON TRUE
    LEFT JOIN LATERAL (
      SELECT e."id", e."status", e."createdAt"
      FROM ${netTable("preprod", "jobEvent")} e
      WHERE e."jobId" = j."id"
      ORDER BY e."createdAt" DESC, e."id" DESC
      LIMIT 1
    ) je ON TRUE
    LEFT JOIN LATERAL (
      SELECT x.* FROM ${sharedTable("soko_bot_turn")} x
      WHERE x."id" = p."turnParentTurnId" LIMIT 1
    ) pt ON TRUE
    ORDER BY p."id" ASC
  `;
  return mapSplitPageRows(rows);
}

const BACKGROUND_RUN_ACTIVE_STATUSES = new Set<string>([
  "QUEUED",
  "STARTING",
  "RUNNING",
  "CANCEL_REQUESTED",
]);

/**
 * Wakes a Soko Bot when Tasks or Jobs it delegated reach a status that
 * needs attention. Polls delegations instead of hooking every mutation
 * path: one place, idempotent, and a busy bot simply gets the change on
 * the next tick. Runs from the same cron as the other Soko Bot syncs.
 */
/** The events cron runs after its response, so its events stand alone. */
const OPERATION = "soko_bot_events_sync";

export class SokoBotEventsSyncService {
  async syncDelegatedWork(
    input: SokoBotEventsSyncInput,
  ): Promise<SokoBotEventsSyncResult> {
    return this.runDelegatedWork(input, "mainnet");
  }

  async syncPreprodDelegatedWork(
    input: SokoBotEventsSyncPreprodInput,
  ): Promise<SokoBotEventsSyncResult> {
    return this.runDelegatedWork(input, "preprod");
  }

  private async runDelegatedWork(
    input: SokoBotEventsSyncPreprodInput,
    mode: "mainnet" | "preprod",
  ): Promise<SokoBotEventsSyncResult> {
    const result: SokoBotEventsSyncResult = {
      scanned: 0,
      woken: 0,
      deferred: 0,
      failed: 0,
    };
    if (!getEnv().SOKO_BOT_ENABLED) return result;
    // Platform kill switch covers everything bots start on their own, and a
    // taskboard event turn is exactly that.
    if (getEnv().SOKO_BOT_PROACTIVE_PAUSED) return result;
    if (
      mode === "preprod" &&
      (!input.shouldContinue() ||
        input.abortSignal.aborted ||
        !isPreprodOn() ||
        networkUsesSharedSchema())
    ) {
      return result;
    }

    const scan =
      mode === "mainnet"
        ? await prisma.syncMetadata.upsert({
            where: { key: SOKO_EVENTS_SYNC_KEY },
            create: { key: SOKO_EVENTS_SYNC_KEY, lastSyncedAt: new Date() },
            update: {},
          })
        : null;
    const readSharedSchemaPage = (cursor?: string | null) =>
      prisma.sokoBotDelegation
        .findMany({
          where: {
            ...(cursor ? { id: { gt: cursor } } : {}),
            ...(input.turnIds ? { turnId: { in: [...input.turnIds] } } : {}),
            // The Job relation still reads Mainnet. Slice 24-6 supplies Preprod Jobs.
            OR: [{ taskId: { not: null } }, { jobLink: { isNot: null } }],
            ...INVOLVING_DELEGATION,
            // Unattended work the bot starts itself honours the owner's pause,
            // not just the administrator's.
            turn: {
              ...(input.sokoBotId ? { sokoBotId: input.sokoBotId } : {}),
              sokoBot: {
                archivedAt: null,
                adminPausedAt: null,
                proactivePaused: false,
              },
            },
          },
          // Stable keyset rotation visits old unresolved work without rescanning
          // the whole table or starving it behind newer delegations.
          orderBy: { id: "asc" },
          take: BATCH_SIZE,
          select: {
            id: true,
            turnId: true,
            kind: true,
            network: true,
            lastSeenStatus: true,
            lastSeenEventId: true,
            lastSeenEventAt: true,
            followUp: true,
            followUpAllows: true,
            authority: true,
            followUpTurnId: true,
            task: {
              select: {
                id: true,
                name: true,
                status: true,
                visibility: true,
                ownerId: true,
                workspaceId: true,
                projectId: true,
                archivedAt: true,
                assigneeSokoBotId: true,
                events: {
                  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                  take: 1,
                  select: {
                    id: true,
                    comment: true,
                    createdAt: true,
                    sokoBotId: true,
                  },
                },
              },
            },
            jobLink: {
              select: {
                job: {
                  select: {
                    id: true,
                    name: true,
                    ownerId: true,
                    workspaceId: true,
                    task: {
                      select: {
                        visibility: true,
                        ownerId: true,
                        projectId: true,
                      },
                    },
                    events: {
                      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                      take: 1,
                      select: { id: true, status: true, createdAt: true },
                    },
                  },
                },
              },
            },
            turn: {
              select: {
                id: true,
                sokoBotId: true,
                requestedByUserId: true,
                sokoBot: { select: { userId: true, projectId: true } },
                workspaceId: true,
                versionId: true,
                parentTurnId: true,
                status: true,
                source: true,
                chainDepth: true,
                askedByUserId: true,
                capabilityNames: true,
                parentTurn: {
                  select: {
                    source: true,
                    chainDepth: true,
                    askedByUserId: true,
                    requestedByUserId: true,
                  },
                },
              },
            },
          },
        })
        .then((rows) =>
          rows.map(({ jobLink, ...row }) => ({
            ...row,
            job: jobLink?.job ?? null,
          })),
        );
    // Today's layout keeps the relation loader above; the split layout reads
    // the same rows in one statement per page.
    const readPage: (
      cursor?: string | null,
    ) => Promise<Awaited<ReturnType<typeof readSharedSchemaPage>>> =
      networkUsesSharedSchema()
        ? readSharedSchemaPage
        : (cursor) => readSplitDelegationPage(input, cursor);
    const delegations = scan
      ? await readPage(input.sokoBotId ? null : scan.cursorId)
      : [];
    // A scoped scan has no cursor to resume from: it reads every page.
    if (scan && input.sokoBotId) {
      let page = delegations;
      while (page.length === BATCH_SIZE) {
        page = await readPage(page.at(-1)?.id);
        delegations.push(...page);
      }
    }
    // One page's work: Mainnet's first, then Preprod's from its own page.
    const processPage = async (
      scanned: typeof delegations,
      preprodGeneration: number | null,
      scanCreatedAt: Date,
    ) => {
      result.scanned += scanned.length;
      const retryableFollowUps = await failedFollowUpTurns(
        scanned.flatMap((delegation) =>
          delegation.followUp && delegation.followUpTurnId
            ? [delegation.followUpTurnId]
            : [],
        ),
      );
      const revokedSources = await loadRevokedAuthoritySources(
        scanned.flatMap((delegation) =>
          delegation.followUp ||
          (delegation.authority !== null && delegation.authority !== undefined)
            ? [
                resolveDelegationWakeAuthority(delegation, {
                  sokoBotId: delegation.turn.sokoBotId,
                  workspaceId: delegation.turn.workspaceId,
                  versionId: delegation.turn.versionId ?? null,
                }),
              ]
            : [],
        ),
        prisma,
      );

      const byBot = new Map<string, BotWork>();
      for (const delegation of scanned) {
        if (!input.shouldContinue() || input.abortSignal.aborted) break;
        if (
          delegation.task &&
          (delegation.task.archivedAt ||
            delegation.task.workspaceId !== delegation.turn.workspaceId ||
            !isPrivateTaskVisibleToHuman(
              delegation.task,
              sokoBotActingUserId(delegation.turn),
            ))
        )
          continue;
        if (
          delegation.job &&
          (delegation.job.workspaceId !== delegation.turn.workspaceId ||
            delegation.job.ownerId !== sokoBotActingUserId(delegation.turn) ||
            (delegation.job.task &&
              !isPrivateTaskVisibleToHuman(
                delegation.job.task,
                sokoBotActingUserId(delegation.turn),
              )))
        )
          continue;
        const current = delegation.task
          ? {
              id: delegation.task.id,
              name: delegation.task.name,
              status: delegation.task.status,
              note: delegation.task.events[0]?.comment ?? null,
              eventId: delegation.task.events[0]?.id ?? null,
              eventAt: delegation.task.events[0]?.createdAt,
              byThisBot:
                delegation.task.events[0]?.sokoBotId ===
                delegation.turn.sokoBotId,
            }
          : delegation.job
            ? {
                id: delegation.job.id,
                name: delegation.job.name ?? "Agent job",
                status: delegation.job.events[0]?.status ?? null,
                note: null,
                eventId: delegation.job.events[0]?.id ?? null,
                eventAt: delegation.job.events[0]?.createdAt,
                byThisBot: false,
              }
            : null;
        if (!current?.status) continue;
        // The turn the plan was handed to failed before carrying it out: the
        // change is already seen, so one more wake carries the plan, once.
        const failedFollowUp =
          delegation.followUp && delegation.followUpTurnId
            ? retryableFollowUps.get(delegation.followUpTurnId)
            : undefined;
        const retryTurnId =
          failedFollowUp && !failedFollowUp.retried.has(current.id)
            ? delegation.followUpTurnId
            : null;
        if (
          !retryTurnId &&
          current.status === delegation.lastSeenStatus &&
          (!current.eventId || current.eventId === delegation.lastSeenEventId)
        ) {
          continue;
        }
        // A shared bot's delegations belong to different members; each result
        // turn runs for the member who asked for that work, never another one.
        const actingUserId = sokoBotActingUserId({
          requestedByUserId: delegation.turn.requestedByUserId,
          sokoBot: { userId: delegation.turn.sokoBot?.userId ?? null },
        });
        // Task delegations and NULL-tagged legacy Job delegations are Mainnet by name.
        const network =
          delegation.task || delegation.network == null
            ? "mainnet"
            : requireNetwork(delegation.network);
        const workKey = networkKey(
          network,
          `${delegation.turn.sokoBotId}:${actingUserId ?? ""}`,
        );
        const work = byBot.get(workKey) ?? {
          network,
          ...(preprodGeneration !== null ? { preprodGeneration } : {}),
          sokoBotId: delegation.turn.sokoBotId,
          userId: actingUserId,
          workspaceId: delegation.turn.workspaceId,
          changes: [],
          baselines: [],
        };
        byBot.set(workKey, work);
        if (retryTurnId) {
          work.changes.push({
            delegationId: delegation.id,
            eventId: `${current.eventId ?? `${current.id}:${current.status}`}${FOLLOW_UP_RETRY_SUFFIX}`,
            eventAt: current.eventAt,
            designatedHandlerBotId: delegation.turn.sokoBotId,
            kind: delegation.task ? "TASK" : "JOB",
            entityId: current.id,
            name: current.name,
            from: delegation.lastSeenStatus,
            to: current.status,
            note: current.note,
            followUp: delegation.followUp,
            followUpAllows: delegationWakeAllows(delegation, revokedSources),
            ownerOriginated: isOwnerOriginatedDelegation(
              delegation,
              revokedSources,
            ),
            retryOfTurnId: retryTurnId,
            ownerGranted: ownerRequestGrant(
              {
                ...delegation,
                followUpTurnId: null,
              },
              revokedSources,
            ),
          });
          continue;
        }
        // A background run follows the Tasks and Jobs it started itself; an
        // event turn beside it would act on the same result without its plan.
        // The change stays unseen meanwhile: a run that fails before reading it
        // must not lose it, nor the follow-up waiting on it.
        if (delegation.turn.parentTurnId) {
          if (BACKGROUND_RUN_ACTIVE_STATUSES.has(delegation.turn.status))
            continue;
          // The owner stopped the run: its plan stops with it. A run that
          // finished and read the change handled it. A failed run did neither,
          // even if it read the result, so the follow-up wakes the bot.
          if (
            delegation.turn.status === "CANCELLED" ||
            (delegation.turn.status === "COMPLETED" &&
              (await backgroundRunReadChange(
                delegation.turnId,
                current,
                delegation,
              )))
          ) {
            work.baselines.push({
              delegationId: delegation.id,
              status: current.status,
              eventId: current.eventId,
              eventAt: current.eventAt ?? scanCreatedAt,
            });
            continue;
          }
        }
        if (
          (!delegation.lastSeenEventAt &&
            delegation.lastSeenStatus === null &&
            !current.eventAt) ||
          (current.eventAt && current.eventAt < scanCreatedAt)
        ) {
          work.baselines.push({
            delegationId: delegation.id,
            status: current.status,
            eventId: current.eventId,
            eventAt: current.eventAt ?? scanCreatedAt,
          });
          continue;
        }
        if (delegation.lastSeenEventAt) {
          const cursorAt = new Date(
            Math.max(
              delegation.lastSeenEventAt.getTime(),
              scanCreatedAt.getTime(),
            ),
          );
          const cursor = {
            OR: [
              { createdAt: { gt: cursorAt } },
              {
                createdAt: cursorAt,
                id: {
                  gt:
                    cursorAt.getTime() === delegation.lastSeenEventAt.getTime()
                      ? (delegation.lastSeenEventId ?? "")
                      : "",
                },
              },
            ],
          };
          const preloadedUnseen =
            "unseenTaskEvents" in delegation &&
            Array.isArray(delegation.unseenTaskEvents)
              ? delegation.unseenTaskEvents
              : undefined;
          const events = preloadedUnseen
            ? preloadedUnseen
            : delegation.task
              ? await prisma.taskEvent.findMany({
                  where: { taskId: current.id, ...cursor },
                  orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                  take: MAX_CHANGES_PER_TURN,
                  select: {
                    id: true,
                    createdAt: true,
                    status: true,
                    comment: true,
                    sokoBotId: true,
                  },
                })
              : (
                  await createNetworkScope(
                    delegation.network === "preprod" ? "preprod" : "mainnet",
                  ).networkDb.jobEvent.findMany({
                    where: { jobId: current.id, ...cursor },
                    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                    take: MAX_CHANGES_PER_TURN,
                    select: { id: true, createdAt: true, status: true },
                  })
                ).map((event) => ({
                  ...event,
                  comment: null,
                  sokoBotId: null,
                }));
          // The bot's own status change is not news to it: Joseph completed a
          // Task for its owner, then woke to report that the Task was completed.
          const actionable = events.filter(
            (event) =>
              event.status &&
              event.sokoBotId !== delegation.turn.sokoBotId &&
              (delegation.task ? TASK_WAKE_STATUSES : JOB_WAKE_STATUSES).has(
                event.status,
              ),
          );
          for (const event of actionable) {
            work.changes.push({
              delegationId: delegation.id,
              eventId: event.id,
              eventAt: event.createdAt,
              designatedHandlerBotId: delegation.task
                ? (delegation.task.assigneeSokoBotId ??
                  (delegation.task.ownerId ===
                  sokoBotActingUserId(delegation.turn)
                    ? delegation.turn.sokoBotId
                    : null))
                : delegation.turn.sokoBotId,
              kind: delegation.task ? "TASK" : "JOB",
              entityId: current.id,
              name: current.name,
              from: delegation.lastSeenStatus,
              to: event.status ?? current.status,
              note: event.comment,
              followUp: pendingFollowUp(delegation),
              followUpAllows: delegationWakeAllows(delegation, revokedSources),
              ownerOriginated: isOwnerOriginatedDelegation(
                delegation,
                revokedSources,
              ),
              ownerGranted: ownerRequestGrant(delegation, revokedSources),
            });
          }
          if (!actionable.length && events.length) {
            const last = events[events.length - 1];
            work.baselines.push({
              delegationId: delegation.id,
              status: last.status ?? current.status,
              eventId: last.id,
              eventAt: last.createdAt,
            });
          }
          continue;
        }
        const wake = delegation.task
          ? TASK_WAKE_STATUSES.has(current.status)
          : JOB_WAKE_STATUSES.has(current.status);
        // An ended run's change is new to it even on the first look: the run
        // kept it unseen while it worked. So is work with a plan waiting on
        // it: a hired Agent can finish before the first scan sees its Job.
        if (
          (delegation.lastSeenStatus === null &&
            !delegation.turn.parentTurnId &&
            !pendingFollowUp(delegation) &&
            (current.status === "COMPLETED" ||
              current.status === "CANCELED")) ||
          current.byThisBot ||
          !wake
        ) {
          work.baselines.push({
            delegationId: delegation.id,
            status: current.status,
            eventId: current.eventId,
            eventAt: current.eventAt,
          });
          continue;
        }
        work.changes.push({
          delegationId: delegation.id,
          eventId: current.eventId,
          eventAt: current.eventAt,
          designatedHandlerBotId: delegation.task
            ? (delegation.task.assigneeSokoBotId ??
              (delegation.task.ownerId === sokoBotActingUserId(delegation.turn)
                ? delegation.turn.sokoBotId
                : null))
            : delegation.turn.sokoBotId,
          kind: delegation.task ? "TASK" : "JOB",
          entityId: current.id,
          name: current.name,
          from: delegation.lastSeenStatus,
          to: current.status,
          note: current.note ?? null,
          followUp: pendingFollowUp(delegation),
          followUpAllows: delegationWakeAllows(delegation, revokedSources),
          ownerOriginated: isOwnerOriginatedDelegation(
            delegation,
            revokedSources,
          ),
          ownerGranted: ownerRequestGrant(delegation, revokedSources),
        });
      }

      for (const work of byBot.values()) {
        if (!input.shouldContinue()) break;
        // Preprod cursors move only with an admitted start, or under the pause
        // fence when there is nothing to start: a pause leaves every row as it was.
        const preprodScoped = work.preprodGeneration !== undefined;
        const staged: BotWork["baselines"] = [];
        if (work.baselines.length > 0) {
          if (preprodScoped) staged.push(...work.baselines);
          else await this.markSeen(work.baselines);
        }
        if (work.changes.length === 0) {
          if (preprodScoped)
            await this.markPreprodSeen(staged, work, result, input.lease);
          continue;
        }
        // EVENT turns are self-started and bill the owner, so they answer to the
        // owner's pause and daily cap like every other turn the bot begins. A
        // bot that comments on its own Task produces an event that would
        // otherwise wake it again, every minute, without a ceiling.
        const gate = await proactiveGate(work.sokoBotId);
        if (!gate.ok) {
          // Logged rather than skipped in silence: a bot that stops reacting to
          // its Coworkers looks identical to a broken sync from the outside,
          // and this is the line that tells the two apart.
          createCoreLogger({
            operation: OPERATION,
            sokoBot: { id: work.sokoBotId },
            wakeWithheld: {
              reason: gate.reason,
              usedToday: gate.usedToday,
              limit: gate.limit,
              changes: work.changes.length,
            },
          }).emit();
          // One deferral, matching the busy-bot case below: the counter is bots
          // whose wake did not happen, not changes.
          result.deferred += 1;
          continue;
        }
        const consumed = await consumedEventOccurrences(
          prisma,
          work.sokoBotId,
          work.network,
          work.changes.flatMap((change) =>
            change.eventId ? [change.eventId] : [],
          ),
        );
        const consumedIds = new Set(
          consumed.map((item) => `${item.purpose}:${item.eventId}`),
        );
        const isConsumed = (change: Change) =>
          !!change.eventId &&
          consumedIds.has(`${change.kind}_EVENT:${change.eventId}`);
        // Advance only a consumed prefix for each delegation. A later event
        // consumed by taskboard must not skip an earlier pending occurrence.
        const blockedDelegations = new Set<string>();
        const consumedPrefix: BotWork["baselines"] = [];
        for (const change of work.changes) {
          if (!isConsumed(change)) {
            blockedDelegations.add(change.delegationId);
          } else if (!blockedDelegations.has(change.delegationId)) {
            consumedPrefix.push({
              delegationId: change.delegationId,
              status: change.to,
              eventId: change.eventId,
              eventAt: change.eventAt,
            });
          }
        }
        if (preprodScoped) staged.push(...consumedPrefix);
        else await this.markSeen(consumedPrefix);
        work.changes = work.changes.filter((change) => !isConsumed(change));
        if (!work.changes.length) {
          if (preprodScoped)
            await this.markPreprodSeen(staged, work, result, input.lease);
          continue;
        }
        // Collapse duplicate delegations, preserving distinct event occurrences.
        const unique = new Map<string, Change>();
        for (const change of work.changes)
          unique.set(
            `${change.kind}:${change.entityId}:${change.eventId ?? change.to}`,
            change,
          );
        const changes = Array.from(unique.values())
          .sort(
            (a, b) =>
              (a.eventAt?.getTime() ?? 0) - (b.eventAt?.getTime() ?? 0) ||
              (a.eventId ?? "").localeCompare(b.eventId ?? ""),
          )
          .slice(0, MAX_CHANGES_PER_TURN);
        const charged = await taskCreditsCharged(
          changes
            .filter(
              (change) => change.kind === "TASK" && FINISHED.has(change.to),
            )
            .map((change) => change.entityId),
        );
        for (const change of changes)
          if (change.kind === "TASK" && FINISHED.has(change.to))
            change.creditsCharged = roundCredits(
              charged.get(change.entityId) ?? 0,
            );
        const plans = followUpPlans(changes, work.changes);
        // The last occurrence of an entity claims its plans, so a batch with two
        // events on one Task hands the plan over once.
        const claimsOf = new Map(
          plans.flatMap((plan) => {
            const last = changes.findLast(
              (change) => change.entityId === plan.entityId,
            );
            return plan.due && last
              ? [[last, plan.delegationIds] as const]
              : [];
          }),
        );
        // A plan this wake carries out keeps the drafting tools of the owner's
        // request that attached it; any other wake keeps the event route's.
        const claimed = new Set([...claimsOf.values()].flat());
        const presetRoute = inheritedFollowUpRoute(
          work.changes.flatMap((change) =>
            claimed.has(change.delegationId) ? (change.ownerGranted ?? []) : [],
          ),
        );
        const includedEntities = new Set(
          changes.map((change) => change.entityId),
        );
        const ownerOriginatedFollowUp = work.changes.some(
          (change) =>
            includedEntities.has(change.entityId) &&
            change.ownerOriginated === true,
        );
        const delegationRequiresWakeModel = delegationBatchRequiresWakeModel(
          work.changes,
          changes,
          claimed,
        );
        try {
          if (
            work.network === "mainnet" &&
            preprodScoped &&
            (await admittedPreprodGeneration()) !== work.preprodGeneration
          ) {
            result.deferred += 1;
            continue;
          }
          if (preprodScoped) await input.lease?.check();
          const started = await sokoBotControlPlane.startTurn({
            network: work.network,
            ...(work.network === "preprod" &&
            work.preprodGeneration !== undefined
              ? { expectedPreprodGeneration: work.preprodGeneration }
              : {}),
            userId: work.userId,
            sokoBotId: work.sokoBotId,
            workspaceId: work.workspaceId,
            clientTurnId: sokoBotEventClientTurnId(changes, work.network),
            message: buildEventMessage(changes, plans),
            source: "EVENT",
            presetRoute,
            ownerOriginatedFollowUp,
            delegationRequiresWakeModel,
            eventBatch: changes.map((change) => ({
              eventId: inboxEventId(change),
              entityId: change.entityId,
              purpose: `${change.kind}_EVENT`,
              status: change.to,
              designatedHandlerBotId:
                change.designatedHandlerBotId === undefined
                  ? work.sokoBotId
                  : change.designatedHandlerBotId,
              delegationEventAt: change.eventAt,
              delegationIds: work.changes
                .filter((item) => item.entityId === change.entityId)
                .map((item) => item.delegationId),
              followUpDelegationIds: claimsOf.get(change),
              ...(change.retryOfTurnId && claimsOf.has(change)
                ? { followUpRetryOfTurnId: change.retryOfTurnId }
                : {}),
            })),
          });
          result.woken += 1;
          // The admitted start counts and drains whatever its siblings' cursors do.
          if (preprodScoped)
            await this.markPreprodSeen(staged, work, undefined, input.lease);
          // The start result grants this call the drain after its own fresh start
          // or won recovery claim, including when a CAS proves its acknowledgement
          // committed despite a lost response. An observing duplicate leaves the
          // drain to the owner. The watchdog can take over after the heartbeat
          // goes stale, while the turn's deadline is still in the future.
          if (
            started.reconciliationLeaseToken &&
            (started.status === "STARTING" || started.status === "RUNNING")
          ) {
            await sokoBotControlPlane
              .reconcileTurn(
                started.turnId,
                input.abortSignal,
                started.reconciliationLeaseToken,
              )
              .catch((error) => {
                if (reportSokoBotReconciliationLeaseLoss(started.turnId, error))
                  return;
                const log = createCoreLogger({
                  operation: OPERATION,
                  sokoBot: { id: work.sokoBotId },
                  turn: { id: started.turnId },
                });
                log.error(
                  createError({
                    message: "Soko Bot event turn reconciliation failed",
                    why: "Turn reconciliation threw",
                    fix: "The soko-bot-turns sync picks the turn up. If the turn stays stuck, check failure.errorName and failure.status.",
                  }),
                  // Only safe fields: turn work can echo its prompt.
                  { failure: messageSafeErrorFields(error) },
                );
                log.emit();
              });
          }
        } catch (error) {
          if (error instanceof SyncLeaseLost) throw error;
          if (
            error instanceof SokoBotBusyError ||
            isTemporaryDetachedRefusal(work.network, error)
          ) {
            // The bot is mid-turn; the drift stays unseen and retries next tick.
            result.deferred += 1;
            continue;
          }
          // Final: another generation's work, which later ticks leave out of
          // the page, or work whose asker lost Preprod access, which is seen
          // here so it is not refused again every tick. Behind the pause
          // fence at this tick's generation: a stale one writes nothing.
          if (error instanceof DetachedNetworkRefusal && error.final) {
            result.failed += 1;
            if (preprodScoped)
              await this.markPreprodSeen(
                [
                  ...staged,
                  ...work.changes.flatMap((change) =>
                    change.retryOfTurnId
                      ? []
                      : [
                          {
                            delegationId: change.delegationId,
                            status: change.to,
                            eventId: change.eventId,
                            eventAt: change.eventAt,
                          },
                        ],
                  ),
                ],
                work,
                undefined,
                input.lease,
              );
            continue;
          }
          result.failed += 1;
          const log = createCoreLogger({
            operation: OPERATION,
            sokoBot: { id: work.sokoBotId },
          });
          log.error(
            createError({
              message:
                "Could not wake a Soko Bot for changes in its delegated work",
              why: "Starting the event turn threw",
              fix: "The changes stay unseen, so the next soko-bot-events sync wakes the bot again. If it fails every run, check failure.errorName and failure.status.",
            }),
            // Only safe fields: turn work can echo its prompt.
            { failure: messageSafeErrorFields(error) },
          );
          log.emit();
        }
      }
    };
    if (scan) {
      await processPage(delegations, null, scan.createdAt);
      if (
        !input.sokoBotId &&
        input.shouldContinue() &&
        !input.abortSignal.aborted
      ) {
        await prisma.syncMetadata.update({
          where: { key: scan.key },
          data: {
            cursorId:
              delegations.length === BATCH_SIZE ? delegations.at(-1)!.id : null,
            lastSyncedAt: new Date(),
          },
        });
      }
      return result;
    }

    if (mode === "preprod") {
      // Preprod Task and Job wakes run after Mainnet's page has started its
      // turns and saved its cursor, only while Preprod is open at the
      // generation the delegation was saved under.
      const preprodGeneration = await admittedPreprodGeneration();
      if (
        preprodGeneration === null ||
        (input.lease && input.lease.generation !== preprodGeneration)
      ) {
        return result;
      }
      const cutover = await prisma.syncMetadata.findUnique({
        where: { key: SOKO_EVENTS_SYNC_KEY },
        select: { createdAt: true },
      });
      const scanCreatedAt = cutover?.createdAt ?? new Date();
      const savePreprodCursor = async (
        name: string,
        key: string,
        cursorId: string | null,
      ) => {
        if (input.lease) {
          await input.lease.writeCursor(name, {
            cursorId,
            lastSyncedAt: new Date(),
          });
          return;
        }
        if ((await admittedPreprodGeneration()) !== preprodGeneration) return;
        await prisma.syncMetadata.upsert({
          where: { key },
          create: { key, cursorId, lastSyncedAt: new Date() },
          update: { cursorId, lastSyncedAt: new Date() },
        });
      };

      const taskScan = input.sokoBotId
        ? null
        : await prisma.syncMetadata.findUnique({
            where: { key: SOKO_PREPROD_TASK_EVENTS_SYNC_KEY },
          });
      const candidateIds = await readSplitPreprodTaskCandidateIds(
        input,
        preprodGeneration,
        taskScan?.cursorId,
      );
      if (input.sokoBotId) {
        let pageIds = candidateIds;
        while (
          pageIds.length === BATCH_SIZE &&
          input.shouldContinue() &&
          !input.abortSignal.aborted
        ) {
          pageIds = await readSplitPreprodTaskCandidateIds(
            input,
            preprodGeneration,
            pageIds.at(-1),
          );
          candidateIds.push(...pageIds);
        }
      }
      if (candidateIds.length > 0) {
        for (
          let offset = 0;
          offset < candidateIds.length;
          offset += BATCH_SIZE
        ) {
          const chunkIds = candidateIds.slice(offset, offset + BATCH_SIZE);
          const reselected = await withPreprodReadLockTimeout((tx) =>
            reselectSplitPreprodTaskDelegations(
              tx,
              chunkIds,
              preprodGeneration,
              scanCreatedAt,
            ),
          );
          if (reselected.locked) return result;
          if (reselected.value.length > 0) {
            await processPage(
              reselected.value,
              preprodGeneration,
              scanCreatedAt,
            );
          }
          if (!input.shouldContinue() || input.abortSignal.aborted) break;
        }
        if (
          !input.sokoBotId &&
          input.shouldContinue() &&
          !input.abortSignal.aborted
        ) {
          await savePreprodCursor(
            `${SOKO_EVENTS_SYNC_KEY}:task`,
            SOKO_PREPROD_TASK_EVENTS_SYNC_KEY,
            candidateIds.length === BATCH_SIZE ? candidateIds.at(-1)! : null,
          );
        }
      } else if (
        !input.sokoBotId &&
        taskScan?.cursorId &&
        input.shouldContinue() &&
        !input.abortSignal.aborted
      ) {
        await savePreprodCursor(
          `${SOKO_EVENTS_SYNC_KEY}:task`,
          SOKO_PREPROD_TASK_EVENTS_SYNC_KEY,
          null,
        );
      }

      if (!input.shouldContinue() || input.abortSignal.aborted) return result;
      if ((await admittedPreprodGeneration()) !== preprodGeneration) {
        return result;
      }

      // Admitted Preprod Job work reads its own page from its own cursor after
      // Mainnet's, so it never takes a place on Mainnet's page.
      const preprodJobKey = networkKey("preprod", SOKO_EVENTS_SYNC_KEY);
      const preprodScan = input.sokoBotId
        ? null
        : await prisma.syncMetadata.findUnique({
            where: { key: preprodJobKey },
          });
      const preprodDelegations: Awaited<ReturnType<typeof readPage>> = [];
      let preprodJobCursor = preprodScan?.cursorId;
      while (true) {
        const preprodJobRead = await withPreprodReadLockTimeout((tx) =>
          readSplitDelegationPage(
            input,
            preprodJobCursor,
            preprodGeneration,
            tx,
          ),
        );
        if (preprodJobRead.locked) return result;
        preprodDelegations.push(...preprodJobRead.value);
        if (
          !input.sokoBotId ||
          preprodJobRead.value.length < BATCH_SIZE ||
          !input.shouldContinue() ||
          input.abortSignal.aborted
        ) {
          break;
        }
        preprodJobCursor = preprodJobRead.value.at(-1)?.id;
      }
      if (preprodDelegations.length > 0)
        await processPage(preprodDelegations, preprodGeneration, scanCreatedAt);
      if (
        !input.sokoBotId &&
        input.shouldContinue() &&
        !input.abortSignal.aborted
      ) {
        await savePreprodCursor(
          SOKO_EVENTS_SYNC_KEY,
          preprodJobKey,
          preprodDelegations.length === BATCH_SIZE
            ? preprodDelegations.at(-1)!.id
            : null,
        );
      }
    }
    return result;
  }

  /**
   * Preprod cursor writes, in one transaction behind the pause fence at this
   * tick's generation. A pause or a new generation writes nothing; a
   * delegation deleted meanwhile is skipped. Without `result` (after an
   * admitted start) a failure is logged and counted nowhere.
   */
  private async markPreprodSeen(
    items: BotWork["baselines"],
    work: BotWork,
    result?: SokoBotEventsSyncResult,
    lease?: ReturnType<typeof networkSyncLease>,
  ) {
    if (items.length === 0 || work.preprodGeneration === undefined) return;
    const runTx = lease
      ? lease.writeShared
      : <T>(cb: (tx: Prisma.TransactionClient) => Promise<T>) =>
          prisma.$transaction(async (tx) => {
            await networkStamp(
              {
                network: "preprod",
                expectedPreprodGeneration: work.preprodGeneration,
              },
              tx,
            );
            return cb(tx);
          });
    try {
      await runTx(async (tx) => {
        for (const item of items) {
          await tx.sokoBotDelegation.updateMany({
            where: { id: item.delegationId },
            data: {
              lastSeenStatus: item.status,
              lastSeenEventId: item.eventId ?? null,
              ...(item.eventAt !== undefined
                ? { lastSeenEventAt: item.eventAt }
                : {}),
            },
          });
        }
      });
    } catch (error) {
      if (error instanceof SyncLeaseLost) throw error;
      if (
        isTemporaryDetachedRefusal("preprod", error) ||
        (error instanceof DetachedNetworkRefusal && error.final)
      ) {
        if (result) result.deferred += 1;
        return;
      }
      const log = createCoreLogger({
        operation: OPERATION,
        sokoBot: { id: work.sokoBotId },
      });
      logCoreWarning(
        log,
        {
          message: "Could not save what a Soko Bot saw of its Preprod work",
          why: "Writing the delegation cursors threw",
          fix: "Nothing is lost: the next soko-bot-events sync reads the same changes again.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      log.emit();
    }
  }

  private async markSeen(
    items: {
      delegationId: string;
      status: string;
      eventId?: string | null;
      eventAt?: Date;
    }[],
  ) {
    // Sequential writes preserve cursor order when a page contains several
    // occurrences for the same delegation.
    for (const item of items) {
      await prisma.sokoBotDelegation.update({
        where: { id: item.delegationId },
        data: {
          lastSeenStatus: item.status,
          lastSeenEventId: item.eventId ?? null,
          ...(item.eventAt !== undefined
            ? { lastSeenEventAt: item.eventAt }
            : {}),
        },
      });
    }
  }
}

export const sokoBotEventsSyncService = new SokoBotEventsSyncService();
