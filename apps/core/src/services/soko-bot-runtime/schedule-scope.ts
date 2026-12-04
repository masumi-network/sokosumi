import type { Prisma, SokoBotScheduleRun } from "@sokosumi/database";
import { computeJobStatus } from "@sokosumi/database/helpers";
import { jobForStatusComputeSelect } from "@sokosumi/database/types/job";
import {
  assertDirectOwnerScheduleEdit,
  bindScheduleStopRule,
  type DirectOwnerScheduleEdit,
  evaluateScheduleStopRule,
  getSokoBotVersion,
  narrowOwnerAuthority,
  OwnerAuthorityError,
  type OwnerAuthorityStopRuleInput,
  ownerAuthoritySchema,
  type SokoBotCapability,
  sokoBotScheduleIdInputSchema as scheduleIdInputSchema,
  sokoBotUpdateScheduleInputSchema as updateScheduleInputSchema,
} from "@sokosumi/soko-bot";
import { SokosumiJobStatus } from "@sokosumi/utils";
import {
  createNetworkScope,
  type NetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import {
  attenuateForChildWork,
  isWatchClientTurnId,
  mintTurnOwnerAuthority,
  mintUiOwnerAuthority,
  type OwnerAuthorityAskedByKind,
} from "@/lib/soko-bot/owner-authority";
import { OWN_SCHEDULE_CAPABILITIES } from "@/lib/soko-bot/system-routes";
import {
  type ResolveScheduleAuthority,
  SokoBotScheduleNotFoundError,
  SokoBotScheduleValidationError,
  verifyScheduleStopAuthority,
} from "@/services/soko-bot-schedule.service";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";

const SETTLED_TASK_STATUSES: ReadonlySet<string> = new Set([
  "COMPLETED",
  "FAILED",
  "CANCELED",
]);

const SETTLED_JOB_STATUSES: ReadonlySet<SokosumiJobStatus> = new Set([
  SokosumiJobStatus.COMPLETED,
  SokosumiJobStatus.FAILED,
  SokosumiJobStatus.PAYMENT_FAILED,
  SokosumiJobStatus.REFUND_RESOLVED,
  SokosumiJobStatus.DISPUTE_RESOLVED,
]);

function resolveAskedByKind(
  authorized: Pick<AuthorizedSokoBotRuntime, "askedByKind" | "turn">,
  sharedBot: boolean,
): OwnerAuthorityAskedByKind {
  if (
    authorized.askedByKind === "OWNER" ||
    authorized.askedByKind === "TEAMMATE" ||
    authorized.askedByKind === "ASSISTANT"
  ) {
    return authorized.askedByKind;
  }
  if (authorized.turn.chainDepth > 0) return "ASSISTANT";
  if (sharedBot) return "TEAMMATE";
  if (
    authorized.turn.askedByUserId !== null &&
    authorized.turn.askedByUserId !== undefined &&
    authorized.turn.askedByUserId !== authorized.turn.requestedByUserId
  ) {
    return "TEAMMATE";
  }
  return "OWNER";
}

function directOwnerChatScheduleEdit(
  authorized: Pick<AuthorizedSokoBotRuntime, "askedByKind" | "turn">,
  sharedBot: boolean,
): DirectOwnerScheduleEdit | undefined {
  const isCmo = getSokoBotVersion(authorized.turn.versionId).profile === "cmo";
  const askedByKind = resolveAskedByKind(authorized, sharedBot);
  const actorUserId = authorized.turn.actingUserId;
  const askedByUserId = authorized.turn.askedByUserId ?? null;
  const ownerAsked =
    askedByKind === "OWNER" &&
    (askedByUserId === null ||
      askedByUserId === authorized.turn.requestedByUserId);
  const cmoTeammateAsked = isCmo && sharedBot && askedByKind === "TEAMMATE";
  if (
    authorized.turn.source !== "CHAT" ||
    (authorized.turn.parentTurnId ?? null) !== null ||
    authorized.turn.chainDepth !== 0 ||
    isWatchClientTurnId(authorized.turn.clientTurnId) ||
    actorUserId === null ||
    (!ownerAsked && !cmoTeammateAsked)
  ) {
    return undefined;
  }
  return {
    kind: "owner_chat",
    actorUserId,
    sokoBotId: authorized.turn.sokoBotId,
    workspaceId: authorized.turn.workspaceId,
    turnId: authorized.turn.id,
    source: authorized.turn.source,
    parentTurnId: authorized.turn.parentTurnId ?? null,
    chainDepth: authorized.turn.chainDepth,
    askedByKind,
    allowWorkspaceMember: isCmo && sharedBot,
  };
}

/**
 * Bounds a schedule's requested capabilities by the authoring turn's grant so
 * a job can declare a narrower toolset (such as a read-only check from a
 * broader turn) without escalating beyond what the authoring turn holds.
 */
export function resolveRequestedScheduleCapabilities(
  requested: readonly string[] | undefined,
  granted: readonly SokoBotCapability[],
): SokoBotCapability[] {
  if (requested === undefined) {
    return [...granted];
  }
  const grantSet = new Set<string>(granted);
  const uniqueRequested = [...new Set(requested)];
  const unavailable = uniqueRequested.filter(
    (capability) => !grantSet.has(capability),
  );
  if (unavailable.length > 0) {
    throw new SokoBotRuntimeValidationError(
      `This turn does not have permission to grant ${unavailable.join(", ")} to a schedule. Request only capabilities available in this turn.`,
    );
  }
  return uniqueRequested as SokoBotCapability[];
}

/**
 * Resolves the persisted OwnerAuthority for a bot `create_schedule` or
 * `update_schedule` tool call.
 *
 * - Brand-new schedules always persist an attenuated OwnerAuthority bound to
 *   the concrete `scheduleId` (retaining any project scope separately).
 * - Unrelated edits/upserts (neither `stopRule`, `allowScheduledPosts`, nor a
 *   direct-owner / legacy capability upgrade) preserve any existing persisted
 *   authority verbatim.
 * - Setting/clearing `stopRule` or changing `allowScheduledPosts` requires a
 *   direct top-level owner chat turn; later top-level owner chat edits on an
 *   existing owner-originated schedule preserve `grantId`, `origin`,
 *   `rootTurnId`, `targetScope`, `scheduleId`, `limits`, and `expiresAt`.
 */
export function resolveBotScheduleAuthority(
  authorized: Pick<AuthorizedSokoBotRuntime, "askedByKind" | "turn">,
  input: {
    stopRule?: OwnerAuthorityStopRuleInput;
    allowScheduledPosts?: boolean;
    /** Job-specific capabilities requested on create/update, when updating job scope. */
    capabilities?: readonly SokoBotCapability[];
    /** True when this edit explicitly supplies/approves `prompt`. */
    editsPrompt?: boolean;
    /** True when this edit mutates `name`. */
    editsName?: boolean;
  },
  options: { isUpdate: boolean; tainted?: boolean; now?: Date },
): ResolveScheduleAuthority {
  return (context) => {
    if (options.tainted === true) {
      throw new OwnerAuthorityError(
        "A tainted turn cannot create or edit owner-authorized schedules",
      );
    }
    const isCmo =
      getSokoBotVersion(authorized.turn.versionId ?? context.botVersionId)
        .profile === "cmo";
    const scheduleEdit = directOwnerChatScheduleEdit(
      authorized,
      context.sharedBot,
    );
    const wantsAuthorityEdit =
      input.stopRule !== undefined || input.allowScheduledPosts !== undefined;
    const wantsCapabilitiesEdit = input.capabilities !== undefined;
    const editsPrompt = input.editsPrompt === true;
    const editsAnyInstruction = editsPrompt || input.editsName === true;
    const existingIsUnapproved =
      context.existingAuthority?.unapprovedInstructionEdit === true;
    const existingIsSystemOrNull =
      context.existingAuthority === null ||
      context.existingAuthority.origin === "system";
    // Only explicit `prompt` approval (never a bare `name` rename, tool-list
    // change, or stop-rule change) may restore an unapproved/downgraded
    // schedule or promote a system/legacy schedule to full owner budget and
    // tainted delivery authority.
    const restoresOwnerOnPromptApproval =
      editsPrompt &&
      scheduleEdit !== undefined &&
      (existingIsUnapproved || existingIsSystemOrNull);
    const upgradesSystemToOwner =
      wantsCapabilitiesEdit &&
      scheduleEdit !== undefined &&
      !existingIsUnapproved &&
      context.existingAuthority?.origin === "system";
    const initializesLegacyCapabilities =
      wantsCapabilitiesEdit && context.existingAuthority === null;
    // Any prompt/name mutation outside a direct untainted top-level owner chat
    // turn (teammate on a personal bot, chat_reply watch wake, background run,
    // EVENT turn, etc.) must clamp scope to `read_only` / `none` and mark
    // `unapprovedInstructionEdit: true` on owner, system, AND legacy null
    // schedules alike while preserving any owner-set `stopRule`.
    const downgradesNonOwnerInstructionEdit =
      editsAnyInstruction && scheduleEdit === undefined;

    if (options.isUpdate || context.existingAuthority !== null) {
      if (
        !wantsAuthorityEdit &&
        !restoresOwnerOnPromptApproval &&
        !upgradesSystemToOwner &&
        !initializesLegacyCapabilities &&
        !downgradesNonOwnerInstructionEdit
      ) {
        return undefined;
      }
      if (wantsAuthorityEdit && !scheduleEdit) {
        throw new OwnerAuthorityError(
          "Only a direct top-level owner chat turn may change a schedule's stop rule or posting permission",
        );
      }
      if (downgradesNonOwnerInstructionEdit) {
        if (context.existingAuthority) {
          return narrowOwnerAuthority(context.existingAuthority, {
            scheduleId: context.scheduleId,
            scope: "read_only",
            socialMode: "none",
            keepStopRule: true,
            unapprovedInstructionEdit: true,
          });
        }
        const projectId = context.botProjectId ?? authorized.turn.botProjectId;
        const downgradedSystemParent = mintTurnOwnerAuthority({
          turn: {
            id: authorized.turn.id,
            sokoBotId: context.sokoBotId,
            workspaceId: context.workspaceId,
            versionId: authorized.turn.versionId ?? context.botVersionId,
            source: "EVENT",
            parentTurnId: authorized.turn.parentTurnId ?? null,
            chainDepth: authorized.turn.chainDepth,
            askedByUserId: authorized.turn.askedByUserId ?? null,
            requestedByUserId: authorized.turn.requestedByUserId,
          },
          actingUserId: authorized.turn.actingUserId,
          askedByKind: "TEAMMATE",
          targetScope: projectId
            ? { kind: "project", projectId }
            : { kind: "workspace" },
        });
        return narrowOwnerAuthority(
          attenuateForChildWork(downgradedSystemParent, "schedule", {
            versionId: authorized.turn.versionId ?? context.botVersionId,
            scheduleId: context.scheduleId,
          }),
          {
            scheduleId: context.scheduleId,
            scope: "read_only",
            socialMode: "none",
            unapprovedInstructionEdit: true,
          },
        );
      }
      if (!restoresOwnerOnPromptApproval && !existingIsSystemOrNull) {
        let next = context.existingAuthority!;
        if (input.allowScheduledPosts !== undefined) {
          assertDirectOwnerScheduleEdit(
            next,
            scheduleEdit!,
            input.allowScheduledPosts
              ? "authorize a personal schedule to schedule posts"
              : "change a schedule's posting permission",
          );
          if (!isCmo && !existingIsUnapproved) {
            next = input.allowScheduledPosts
              ? ownerAuthoritySchema.parse({
                  ...next,
                  scheduleId: next.scheduleId ?? context.scheduleId,
                  socialMode: "schedule_posts",
                })
              : narrowOwnerAuthority(next, {
                  scheduleId: context.scheduleId,
                  socialMode: "draft_only",
                  keepStopRule: true,
                });
          }
        }
        if (input.stopRule !== undefined) {
          next = bindScheduleStopRule(next, {
            scheduleId: context.scheduleId,
            stopRule: input.stopRule,
            edit: scheduleEdit!,
          });
        }
        return next;
      }
    }

    const askedByKind = resolveAskedByKind(authorized, context.sharedBot);
    const projectId = context.botProjectId ?? authorized.turn.botProjectId;
    const forceSystem = isWatchClientTurnId(authorized.turn.clientTurnId);
    const preservedStopRule =
      input.stopRule ??
      (restoresOwnerOnPromptApproval &&
      context.existingAuthority &&
      context.existingAuthority.stopRule.mode !== "never"
        ? context.existingAuthority.stopRule
        : undefined);
    const preservedLimits =
      restoresOwnerOnPromptApproval && context.existingAuthority?.limits
        ? context.existingAuthority.limits
        : undefined;
    const preservedExpiresAt =
      restoresOwnerOnPromptApproval && context.existingAuthority?.expiresAt
        ? context.existingAuthority.expiresAt
        : undefined;
    const parent = mintTurnOwnerAuthority({
      turn: {
        id: authorized.turn.id,
        sokoBotId: context.sokoBotId,
        workspaceId: context.workspaceId,
        versionId: authorized.turn.versionId ?? context.botVersionId,
        source: forceSystem ? "EVENT" : authorized.turn.source,
        parentTurnId: authorized.turn.parentTurnId ?? null,
        chainDepth: authorized.turn.chainDepth,
        askedByUserId: authorized.turn.askedByUserId ?? null,
        requestedByUserId: authorized.turn.requestedByUserId,
      },
      actingUserId: authorized.turn.actingUserId,
      askedByKind,
      targetScope: projectId
        ? { kind: "project", projectId }
        : { kind: "workspace" },
      ...(preservedLimits ? { limits: preservedLimits } : {}),
      ...(preservedExpiresAt ? { expiresAt: preservedExpiresAt } : {}),
    });

    if (input.allowScheduledPosts === false && !scheduleEdit) {
      throw new OwnerAuthorityError(
        "Only a direct top-level owner chat turn may change a schedule's posting permission",
      );
    }

    const promptApproved = editsPrompt || !options.isUpdate;
    const attenuated = attenuateForChildWork(parent, "schedule", {
      versionId: authorized.turn.versionId ?? context.botVersionId,
      scheduleId: context.scheduleId,
      scheduleEdit,
      stopRule: preservedStopRule,
      allowScheduledPosts:
        existingIsUnapproved && !promptApproved
          ? undefined
          : input.allowScheduledPosts,
    });
    if (attenuated.origin === "owner_chat") {
      if (!promptApproved) {
        // Keep capability and stop-rule edits on system/legacy schedules
        // functional while withholding owner budget and tainted delivery until
        // the owner explicitly approves the current prompt revision.
        return narrowOwnerAuthority(attenuated, {
          scheduleId: context.scheduleId,
          ...(existingIsUnapproved
            ? { scope: "read_only" as const, socialMode: "none" as const }
            : {}),
          keepStopRule: true,
          unapprovedInstructionEdit: true,
        });
      }
      return ownerAuthoritySchema.parse({
        ...attenuated,
        issuedAt: (options.now ?? new Date()).toISOString(),
      });
    }
    return attenuated;
  };
}

/**
 * Resolves the persisted OwnerAuthority for an authenticated owner UI
 * `createSchedule` or `updateSchedule` action.
 */
export function resolveUiScheduleAuthority(
  userId: string,
  stopRule?: OwnerAuthorityStopRuleInput,
  options?: { editsPrompt?: boolean; isUpdate?: boolean; now?: Date },
): ResolveScheduleAuthority {
  return (context) => {
    const uiEdit: DirectOwnerScheduleEdit = {
      kind: "owner_ui",
      actorUserId: userId,
      sokoBotId: context.sokoBotId,
      workspaceId: context.workspaceId,
      allowWorkspaceMember: context.sharedBot,
    };
    const existingIsUnapproved =
      context.existingAuthority?.unapprovedInstructionEdit === true;
    const existingIsSystemOrNull =
      context.existingAuthority === null ||
      context.existingAuthority.origin === "system";
    const promptApproved =
      options?.editsPrompt === true ||
      (context.existingAuthority === null &&
        options?.isUpdate !== true &&
        options?.editsPrompt !== false);
    const restoresOnPromptApproval =
      options?.editsPrompt === true &&
      (existingIsUnapproved || context.existingAuthority?.origin === "system");
    if (
      context.existingAuthority === null &&
      stopRule === undefined &&
      !promptApproved
    ) {
      return undefined;
    }
    if (context.existingAuthority !== null) {
      if (stopRule === undefined && !restoresOnPromptApproval) {
        return undefined;
      }
      if (!restoresOnPromptApproval && !existingIsSystemOrNull) {
        return bindScheduleStopRule(context.existingAuthority, {
          scheduleId: context.scheduleId,
          stopRule: stopRule!,
          edit: uiEdit,
        });
      }
    }
    const preservedStopRule =
      stopRule ??
      (restoresOnPromptApproval &&
      context.existingAuthority &&
      context.existingAuthority.stopRule.mode !== "never"
        ? context.existingAuthority.stopRule
        : undefined);
    const preservedLimits =
      restoresOnPromptApproval && context.existingAuthority?.limits
        ? context.existingAuthority.limits
        : undefined;
    const preservedExpiresAt =
      restoresOnPromptApproval && context.existingAuthority?.expiresAt
        ? context.existingAuthority.expiresAt
        : undefined;
    const parent = mintUiOwnerAuthority({
      sokoBotId: context.sokoBotId,
      workspaceId: context.workspaceId,
      ownerUserId: userId,
      targetScope: context.botProjectId
        ? { kind: "project", projectId: context.botProjectId }
        : { kind: "workspace" },
      ...(preservedLimits ? { limits: preservedLimits } : {}),
      ...(preservedExpiresAt ? { expiresAt: preservedExpiresAt } : {}),
    });
    const attenuated = attenuateForChildWork(parent, "schedule", {
      versionId: context.botVersionId,
      scheduleId: context.scheduleId,
      scheduleEdit: uiEdit,
      stopRule: preservedStopRule,
    });
    if (!promptApproved) {
      // Keep UI stop-rule edits on system/legacy schedules functional while
      // requiring explicit prompt approval for owner budget and tainted delivery.
      return narrowOwnerAuthority(attenuated, {
        scheduleId: context.scheduleId,
        ...(existingIsUnapproved
          ? { scope: "read_only" as const, socialMode: "none" as const }
          : {}),
        keepStopRule: true,
        unapprovedInstructionEdit: true,
      });
    }
    return ownerAuthoritySchema.parse({
      ...attenuated,
      issuedAt: (options?.now ?? new Date()).toISOString(),
    });
  };
}

/** Schedule tools never need approval; their domain errors become tool errors the model can read. */
export async function runScheduleTool<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof SokoBotScheduleNotFoundError ||
      error instanceof SokoBotScheduleValidationError
    ) {
      throw new SokoBotRuntimeValidationError(error.message);
    }
    throw error;
  }
}

export interface RequireScheduledRunMayEndOptions {
  now?: Date;
  readJobStatus?: (input: {
    jobId: string;
    workspaceId: string;
  }) => Promise<SokosumiJobStatus | null>;
  checkOrganizationSeat?: (
    userId: string,
    organizationId: string | null,
    tx: Prisma.TransactionClient,
  ) => Promise<boolean>;
}

/**
 * The run of a turn, with its schedule: Mainnet's tables, where every run
 * lives until a registered cron makes Preprod's. Raw SQL on the split layout,
 * where the turn's transaction is on the shared side.
 */
async function readRunOfTurn(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  turnId: string,
) {
  const [row] = await tx.$queryRaw<
    {
      runId: string;
      status: SokoBotScheduleRun["status"];
      id: string;
      name: string;
      prompt: string;
      sokoBotId: string;
      workspaceId: string;
      completedRuns: number;
      authority: unknown;
    }[]
  >`
    SELECT r."id" AS "runId", r."status", s."id", s."name", s."prompt",
      s."sokoBotId", s."workspaceId", s."completedRuns", s."authority"
    FROM ${scope.networkTable("soko_bot_schedule_run")} r
    JOIN ${scope.networkTable("soko_bot_schedule")} s ON s."id" = r."scheduleId"
    WHERE r."turnId" = ${turnId}::uuid`;
  if (!row) return null;
  const { runId, status, ...schedule } = row;
  const sokoBot = await tx.sokoBot.findUnique({
    where: { id: schedule.sokoBotId },
    select: {
      userId: true,
      archivedAt: true,
      status: true,
      adminPausedAt: true,
      projectId: true,
      versionId: true,
    },
  });
  return { id: runId, status, schedule: { ...schedule, sokoBot } };
}

/** What `requireOwnScheduleScope` reads of the run's schedule; see `readRunOfTurn`. */
async function readOwnScheduleOfTurn(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  turnId: string,
) {
  const [row] = await tx.$queryRaw<
    { id: string; name: string; capabilityNames: string[] }[]
  >`
    SELECT s."id", s."name", s."capabilityNames"
    FROM ${scope.networkTable("soko_bot_schedule_run")} r
    JOIN ${scope.networkTable("soko_bot_schedule")} s ON s."id" = r."scheduleId"
    WHERE r."turnId" = ${turnId}::uuid`;
  return row ? { schedule: row } : null;
}

/** The split layout's reads, exported for their twin test. */
export const scheduleScopeReads = { readRunOfTurn, readOwnScheduleOfTurn };

async function readScheduleJobStatus(
  scope: NetworkScope,
  input: { jobId: string; workspaceId: string },
): Promise<SokosumiJobStatus | null> {
  const job = await scope.networkDb.job.findFirst({
    where: { id: input.jobId, workspaceId: input.workspaceId },
    select: jobForStatusComputeSelect,
  });
  return job ? computeJobStatus(job) : null;
}

/**
 * A scheduled run deletes or switches off a schedule only when it is its own
 * and its persisted OwnerAuthority stop rule verifies against live state
 * (including live grantor membership and seat for shared schedules). Legacy
 * schedules without persisted authority (`authority === null`) keep running
 * until an owner explicitly binds a typed stop rule.
 */
export async function requireScheduledRunMayEnd(
  tx: Prisma.TransactionClient,
  turnId: string,
  capability: SokoBotCapability,
  rawInput: unknown,
  authorized?: Pick<
    AuthorizedSokoBotRuntime,
    "askedByKind" | "turn" | "scope"
  > & {
    grant: { capabilities: readonly SokoBotCapability[] };
  },
  options?: RequireScheduledRunMayEndOptions,
) {
  const ends =
    capability === "delete_schedule" ||
    (capability === "update_schedule" &&
      updateScheduleInputSchema.safeParse(rawInput).data?.enabled === false);
  if (!ends) return;
  const refusal =
    "A scheduled run doesn't delete or switch off schedules unless its owner authorized a stop rule that is now met. Report what you found and let the owner decide.";
  // Schedules are Mainnet's: only Mainnet's cron runs them, so a turn's run is found in Mainnet's tables.
  const runScope = createNetworkScope("mainnet");
  const net = sharedTxAsNetworkDb(runScope, tx);
  const run = net
    ? await net.sokoBotScheduleRun.findUnique({
        where: { turnId },
        select: {
          id: true,
          status: true,
          schedule: {
            select: {
              id: true,
              name: true,
              prompt: true,
              sokoBotId: true,
              workspaceId: true,
              completedRuns: true,
              authority: true,
              sokoBot: {
                select: {
                  userId: true,
                  archivedAt: true,
                  status: true,
                  adminPausedAt: true,
                  projectId: true,
                  versionId: true,
                },
              },
            },
          },
        },
      })
    : await scheduleScopeReads.readRunOfTurn(runScope, tx, turnId);
  if (!run) throw new SokoBotRuntimeValidationError(refusal);
  const ref = (
    capability === "update_schedule"
      ? updateScheduleInputSchema
      : scheduleIdInputSchema
  ).safeParse(rawInput);
  const own =
    ref.success &&
    (ref.data.scheduleId
      ? ref.data.scheduleId === run.schedule.id
      : ref.data.scheduleName?.trim().toLowerCase() ===
        run.schedule.name.trim().toLowerCase());
  if (!own) throw new SokoBotRuntimeValidationError(refusal);

  // Fail closed on legacy (`authority === null`) or malformed rows, and verify
  // live bot state + grantor workspace membership & assigned organization seat
  // via the same helper settlement-time auto-stopping uses.
  const now = options?.now ?? new Date();
  const sharedBot = run.schedule.sokoBot
    ? run.schedule.sokoBot.userId === null
    : false;
  const verified = await verifyScheduleStopAuthority(tx, {
    schedule: run.schedule,
    sokoBotId: authorized?.turn.sokoBotId ?? run.schedule.sokoBotId,
    workspaceId: authorized?.turn.workspaceId ?? run.schedule.workspaceId,
    actingUserId: authorized?.turn.actingUserId,
    askedByKind: authorized
      ? resolveAskedByKind(authorized, sharedBot)
      : undefined,
    versionId: authorized?.turn.versionId,
    offeredCapabilities: authorized
      ? authorized.grant.capabilities
      : [capability],
    now,
    checkOrganizationSeat: options?.checkOrganizationSeat,
  });
  if (!verified.effective) {
    throw new SokoBotRuntimeValidationError(refusal);
  }

  let completedRuns: number | undefined;
  let targetSettled: boolean | undefined;
  let settledTargetKind: "task" | "job" | undefined;
  let settledTargetId: string | undefined;

  if (verified.authority.stopRule.mode === "ends_after_runs") {
    // Use the durable completed run counter on SokoBotSchedule (survives the
    // 7-day run retention purge and never counts an unfinished active run).
    completedRuns = run.schedule.completedRuns;
  } else if (verified.authority.stopRule.mode === "when_target_settled") {
    const { targetKind, targetId } = verified.authority.stopRule;
    settledTargetKind = targetKind;
    settledTargetId = targetId;
    if (targetKind === "task") {
      const task = await tx.task.findFirst({
        where: { id: targetId, workspaceId: run.schedule.workspaceId },
        select: { status: true },
      });
      targetSettled = task !== null && SETTLED_TASK_STATUSES.has(task.status);
    } else {
      const target = { jobId: targetId, workspaceId: run.schedule.workspaceId };
      // Unattended schedules without a parent turn run on Mainnet.
      const jobStatus = options?.readJobStatus
        ? await options.readJobStatus(target)
        : await readScheduleJobStatus(
            authorized?.scope ?? createNetworkScope("mainnet"),
            target,
          );
      targetSettled = jobStatus !== null && SETTLED_JOB_STATUSES.has(jobStatus);
    }
  }

  const evaluation = evaluateScheduleStopRule(verified.authority, {
    sokoBotId: run.schedule.sokoBotId,
    workspaceId: run.schedule.workspaceId,
    ownScheduleId: run.schedule.id,
    targetScheduleId: run.schedule.id,
    now,
    revoked: !verified.botAlive,
    completedRuns,
    targetSettled,
    settledTargetKind,
    settledTargetId,
    ownerConditionVerified: false,
  });
  if (!evaluation.allowed) {
    throw new SokoBotRuntimeValidationError(refusal);
  }
}

/**
 * A schedule run gets update/delete for its own schedule even when the turn
 * that wrote the schedule had no schedule tools (an owner-made one). Those
 * extra tools reach that schedule only.
 */
export async function requireOwnScheduleScope(
  tx: Prisma.TransactionClient,
  turnId: string,
  capability: SokoBotCapability,
  rawInput: unknown,
) {
  if (
    !(OWN_SCHEDULE_CAPABILITIES as readonly SokoBotCapability[]).includes(
      capability,
    )
  )
    return;
  // Schedules are Mainnet's: only Mainnet's cron runs them, so a turn's run is found in Mainnet's tables.
  const runScope = createNetworkScope("mainnet");
  const net = sharedTxAsNetworkDb(runScope, tx);
  const run = net
    ? await net.sokoBotScheduleRun.findUnique({
        where: { turnId },
        select: {
          schedule: {
            select: { id: true, name: true, capabilityNames: true },
          },
        },
      })
    : await scheduleScopeReads.readOwnScheduleOfTurn(runScope, tx, turnId);
  if (!run || run.schedule.capabilityNames.includes(capability)) return;
  const ref = (
    capability === "update_schedule"
      ? updateScheduleInputSchema
      : scheduleIdInputSchema
  ).safeParse(rawInput);
  const own =
    ref.success &&
    (ref.data.scheduleId
      ? ref.data.scheduleId === run.schedule.id
      : ref.data.scheduleName?.trim().toLowerCase() ===
        run.schedule.name.trim().toLowerCase());
  if (!own)
    throw new SokoBotRuntimeValidationError(
      `This run may only change its own schedule "${run.schedule.name}" (${run.schedule.id})`,
    );
}

/**
 * A scheduled run may end itself when its stop rule allows, or adjust its
 * cadence when permitted, but it must never rewrite a schedule's `name` or
 * `prompt` — otherwise untrusted content read during a schedule run could
 * rewrite the prompt to authorize new delivery rooms on later runs.
 */
export function requireScheduledRunNoPromptMutation(
  capability: SokoBotCapability,
  rawInput: unknown,
): void {
  if (capability !== "update_schedule") return;
  const parsed = updateScheduleInputSchema.safeParse(rawInput);
  const rawRecord =
    typeof rawInput === "object" && rawInput !== null
      ? (rawInput as { prompt?: unknown; name?: unknown })
      : null;
  if (
    (parsed.success &&
      (parsed.data.prompt !== undefined || parsed.data.name !== undefined)) ||
    rawRecord?.prompt !== undefined ||
    rawRecord?.name !== undefined
  ) {
    throw new SokoBotRuntimeValidationError(
      "A scheduled run may not change a schedule's name or prompt. Ask the owner in chat to edit the schedule.",
    );
  }
}
