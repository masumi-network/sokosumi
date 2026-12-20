import { type Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  isSokoBotAnnouncementCapability,
  isSokoBotNewsletterCapability,
  isSokoBotSeoCapability,
  SOKO_BOT_FEATURE_OFF,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  SOKO_BOT_TOOL_REFUSED,
} from "@sokosumi/soko-bot";
import {
  createDataTableSchema,
  tableBatchSchema,
  tableMutationSchema,
} from "@sokosumi/utils";
import { z } from "zod";
import { readTableOperation } from "@/helpers/data-table";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  actionInputHash,
  actionOperationKey,
  externalActionReceipt,
  verifyTaskArchiveReceipt,
} from "@/lib/soko-bot/action-receipts";
import {
  type MediaSpendRequest,
  reserveAuthoritySpend,
  settleAuthoritySpend,
} from "@/lib/soko-bot/authority-spend";
import {
  assertEvaluationActor,
  assertEvaluationTool,
} from "@/lib/soko-bot/evaluation-dispatch";
import { persistedToolResult } from "@/lib/soko-bot/persisted-value";
import {
  ACTION_CAPABILITIES,
  isExternalEffectToolCall,
} from "@/lib/soko-bot/tool-effects";
import { markUncertainToolOutcome } from "@/lib/soko-bot/tool-errors";
import { chatResultSnapshotSchema } from "@/schemas/chat-result-preview.schema";
import { socialPostSchema } from "@/schemas/social-post.schema";
import { hydrateChatResultSnapshots } from "@/services/chat-result-preview.service";
import { listSocialAccountStatistics } from "@/services/social-account-statistics.service";
import { getSocialPost } from "@/services/social-posts.service";
import {
  type ExecuteSokoBotToolInput,
  pinToBotProject,
  SokoBotFeatureOffError,
  SokoBotRefusedUnsentError,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeConflictError,
} from "../soko-bot-runtime.service";
import { actingMemberOf, actionPrincipalId } from "./acting-scope";
import { guestCalendarResult } from "./calendar";
import { replayWriteStrategyResult } from "./cmo-strategy-step";
import { requireAnnouncementBot } from "./dispatch-announcements";
import {
  CORE_READ_CALLS,
  CORE_READ_CAPABILITIES,
  CORE_WRITE_CALLS,
  READ_CALLS_PER_WRITE_CALL,
  TOOL_CALL_STALE_MS,
} from "./execution-limits";
import { fundraisingActor, isFundraisingCapability } from "./fundraising";
import { readMemory } from "./memory";
import { type RuntimeOperations } from "./operations";
import { isSkillRead, readSkillAgain } from "./read-skill";
import { persistedErrorDetail } from "./seller-recovery";
import {
  compareHistoricalClippedCreateTask,
  createTaskCanonicalInputHashFromAudit,
  createTaskInputIdentity,
} from "./task-policy";

const TERMINAL_COMMIT_MAX_ATTEMPTS = 3;

async function persistTerminalToolOutcome(options: {
  where: Prisma.SokoBotToolCallWhereInput;
  data: Prisma.SokoBotToolCallUpdateManyMutationInput;
  spend: {
    turnId: string;
    toolCallId: string;
    outcome: "SETTLED" | "UNKNOWN" | "RELEASED";
  } | null;
}): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= TERMINAL_COMMIT_MAX_ATTEMPTS; attempt += 1) {
    try {
      if (options.spend) {
        const spend = options.spend;
        const commit = async (tx: typeof prisma) => {
          await tx.sokoBotToolCall.updateMany({
            where: options.where,
            data: options.data,
          });
          await settleAuthoritySpend(
            tx,
            { turnId: spend.turnId, toolCallId: spend.toolCallId },
            spend.outcome,
          );
        };
        if (typeof prisma.$transaction === "function") {
          await prisma.$transaction((tx) =>
            // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
            commit(tx as unknown as typeof prisma),
          );
        } else {
          await commit(prisma);
        }
      } else {
        await prisma.sokoBotToolCall.updateMany({
          where: options.where,
          data: options.data,
        });
      }
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** A refusal Core meant is stored as such, so a report can tell it from a failure. */
export function toolErrorKind(error: unknown): string {
  if (error instanceof SokoBotFeatureOffError) return SOKO_BOT_FEATURE_OFF;
  if (error instanceof SokoBotRefusedUnsentError) return SOKO_BOT_TOOL_REFUSED;
  return error instanceof Error ? error.name : "unknown";
}

export async function executeTool(
  runtime: RuntimeOperations,
  rawInput: ExecuteSokoBotToolInput,
): Promise<unknown> {
  const authorized = await runtime.authorize(rawInput);
  let input = await pinToBotProject(rawInput, authorized.turn.sokoBotId);
  let createTaskIdentity: Awaited<
    ReturnType<typeof createTaskInputIdentity>
  > | null = null;
  if (input.capability === "create_task") {
    createTaskIdentity = await createTaskInputIdentity(
      prisma,
      authorized.turn,
      input.input,
    );
  }
  // Before any receipt lookup, so a replay is refused like a first call.
  if (isSokoBotAnnouncementCapability(input.capability))
    requireAnnouncementBot(authorized.turn.sokoBotId);
  if (isSokoBotNewsletterCapability(input.capability)) {
    // Before any receipt lookup, so a replay is refused like a first call.
    const { projectId } = SOKO_BOT_TOOL_INPUT_SCHEMAS[input.capability].parse(
      input.input,
    );
    await runtime.requireNewsletterScope(
      authorized,
      input.capability,
      projectId,
    );
  }
  assertEvaluationActor({
    ...authorized.turn,
    userId: authorized.turn.actingUserId,
    clientTurnId: authorized.turn.id,
  });
  assertEvaluationTool(input.capability, input.input);
  const inputHash =
    createTaskIdentity?.primaryHash ?? actionInputHash(input.input ?? null);
  const candidateInputHashes = createTaskIdentity?.candidateHashes ?? [
    inputHash,
  ];
  const externalEffect = isExternalEffectToolCall(
    input.capability,
    input.input,
  );
  const action = externalEffect || ACTION_CAPABILITIES.has(input.capability);
  const intentRevision = authorized.turn.intentId
    ? `${authorized.turn.intentId}:${authorized.turn.intentRevision}`
    : authorized.turn.id;
  const principalId = actionPrincipalId(authorized.turn);
  const operationKeyForHash = (hash: string) =>
    actionOperationKey({
      workspaceId: authorized.turn.workspaceId,
      principalId,
      intentRevision,
      capability: input.capability,
      inputHash: hash,
    });
  const operationKey = action ? operationKeyForHash(inputHash) : null;
  const candidateOperationKeys = action
    ? candidateInputHashes.map(operationKeyForHash)
    : [];
  const matchesToolCallInput = (row: {
    inputHash: string;
    input?: unknown;
  }): boolean => {
    if (candidateInputHashes.includes(row.inputHash)) {
      return true;
    }
    if (
      createTaskIdentity?.canonicalHash !== null &&
      createTaskIdentity?.canonicalHash !== undefined &&
      row.input !== undefined
    ) {
      const auditCanonicalHash = createTaskCanonicalInputHashFromAudit(
        row.input,
        createTaskIdentity.singleEventTaskId,
      );
      if (auditCanonicalHash === createTaskIdentity.canonicalHash) {
        return true;
      }
      if (
        auditCanonicalHash === null &&
        createTaskIdentity.canonicalInput !== null &&
        compareHistoricalClippedCreateTask(
          row,
          createTaskIdentity.canonicalInput,
          input.input,
          createTaskIdentity.singleEventTaskId,
        ) === "match"
      ) {
        return true;
      }
    }
    return false;
  };
  const persistedInput = persistedToolResult(
    input.input ?? null,
    input.capability,
    createTaskIdentity?.canonicalHash
      ? { canonicalInputHash: createTaskIdentity.canonicalHash }
      : undefined,
  );
  const isReopenableRejectedCall = (row: {
    status: string;
    disposition: string | null;
    verification: string | null;
    committedAt: Date | null;
  }): boolean =>
    row.status === "FAILED" &&
    !externalEffect &&
    row.disposition === "REJECTED" &&
    row.verification === "NONE" &&
    !row.committedAt;
  let existing = await prisma.sokoBotToolCall.findUnique({
    where: {
      turnId_toolCallId: {
        turnId: input.turnId,
        toolCallId: input.toolCallId,
      },
    },
  });
  const shouldReserveOrReopen =
    !existing ||
    (isReopenableRejectedCall(existing) &&
      existing.capability === input.capability &&
      matchesToolCallInput(existing));
  if (shouldReserveOrReopen) {
    const reopenCandidate = existing;
    existing = await serializableTransaction(async (tx) => {
      await tx.$queryRaw`
          SELECT "id"
          FROM ${sharedTable("soko_bot_turn")}
          WHERE "id" = ${input.turnId}::uuid
          FOR UPDATE
        `;
      const raced = await tx.sokoBotToolCall.findUnique({
        where: {
          turnId_toolCallId: {
            turnId: input.turnId,
            toolCallId: input.toolCallId,
          },
        },
      });
      if (
        raced &&
        (!isReopenableRejectedCall(raced) ||
          raced.capability !== input.capability ||
          !matchesToolCallInput(raced))
      ) {
        return raced;
      }
      // Check all candidate operation keys under the reservation lock before
      // creating a new row or reopening a rejected receipt, so an equivalent
      // retry cannot duplicate or collide with a fresh call that already ran.
      for (const candidateKey of candidateOperationKeys) {
        const operation = await tx.sokoBotToolCall.findUnique({
          where: { operationKey: candidateKey },
        });
        if (operation) return operation;
      }
      // Also compare earlier create_task receipts in the same operation scope
      // after applying domain defaults, so pre-rollout or opposite-spelling
      // receipts (e.g. description: null stored before retry omits description)
      // still replay without changing the stored raw operationKey format.
      if (
        action &&
        input.capability === "create_task" &&
        createTaskIdentity?.canonicalHash !== null &&
        createTaskIdentity?.canonicalHash !== undefined &&
        typeof tx.sokoBotToolCall.findMany === "function"
      ) {
        const scopeWhere = authorized.turn.intentId
          ? {
              turn: {
                workspaceId: authorized.turn.workspaceId,
                intentId: authorized.turn.intentId,
                intentRevision: authorized.turn.intentRevision,
              },
            }
          : { turnId: input.turnId };
        const sameScopeCreateTasks = await tx.sokoBotToolCall.findMany({
          where: {
            ...scopeWhere,
            capability: "create_task",
            operationKey: { not: null },
          },
          orderBy: { createdAt: "asc" },
        });
        const scopedCandidates = (sameScopeCreateTasks ?? []).filter(
          (candidate) =>
            Boolean(candidate.operationKey) &&
            operationKeyForHash(candidate.inputHash) === candidate.operationKey,
        );
        let ambiguousClipped = false;
        for (const candidate of scopedCandidates) {
          const auditCanonicalHash = createTaskCanonicalInputHashFromAudit(
            candidate.input,
            createTaskIdentity.singleEventTaskId,
          );
          if (auditCanonicalHash === createTaskIdentity.canonicalHash) {
            return candidate;
          }
          if (
            auditCanonicalHash === null &&
            createTaskIdentity.canonicalInput !== null
          ) {
            const clippedMatch = compareHistoricalClippedCreateTask(
              candidate,
              createTaskIdentity.canonicalInput,
              input.input,
              createTaskIdentity.singleEventTaskId,
            );
            if (clippedMatch === "match") {
              return candidate;
            }
            if (clippedMatch === "ambiguous") {
              ambiguousClipped = true;
            }
          }
        }
        if (ambiguousClipped) {
          throw markUncertainToolOutcome(
            new SokoBotRuntimeConflictError(
              "Previous truncated create_task receipt cannot be verified against this retry; reconcile before retrying",
            ),
          );
        }
      }
      const rejectedToReopen = raced ?? reopenCandidate;
      if (rejectedToReopen) {
        const reopened = await tx.sokoBotToolCall.updateMany({
          where: {
            id: rejectedToReopen.id,
            status: "FAILED",
            disposition: "REJECTED",
            verification: "NONE",
            committedAt: null,
          },
          data: {
            status: "PENDING",
            disposition: null,
            operationKey,
            inputHash,
            input: persistedInput,
            errorKind: null,
            errorDetail: null,
          },
        });
        if (reopened.count !== 1) {
          throw new SokoBotRuntimeConflictError(
            "Tool call retry was claimed concurrently",
          );
        }
        return null;
      }
      const isRead = CORE_READ_CAPABILITIES.includes(input.capability);
      const callCount = await tx.sokoBotToolCall.count({
        where: {
          turnId: input.turnId,
          ...(isRead ? CORE_READ_CALLS : CORE_WRITE_CALLS),
        },
      });
      const limit = isRead
        ? authorized.toolCallLimit * READ_CALLS_PER_WRITE_CALL
        : authorized.toolCallLimit;
      if (callCount >= limit) {
        throw new SokoBotRuntimeConflictError(
          "Soko Bot turn tool-call limit reached",
        );
      }
      await tx.sokoBotToolCall.create({
        data: {
          turnId: input.turnId,
          toolCallId: input.toolCallId,
          capability: input.capability,
          operationKey,
          actorBotId: authorized.turn.sokoBotId,
          inputHash,
          input: persistedInput,
        },
      });
      return null;
    }, "Soko Bot tool-call reservation collided with another call");
  }
  if (existing) {
    if (
      !matchesToolCallInput(existing) ||
      existing.capability !== input.capability
    ) {
      throw new SokoBotRuntimeAuthorizationError(
        "Tool call id was reused with different input",
      );
    }
    if (existing.disposition === "UNKNOWN") {
      throw markUncertainToolOutcome(
        new SokoBotRuntimeConflictError(
          "Effect outcome is unknown; reconciliation is required before retrying",
        ),
      );
    }
    if (existing.status === "COMPLETED") {
      if (
        externalEffect &&
        existing.disposition === "REJECTED" &&
        existing.turnId &&
        existing.toolCallId
      ) {
        await settleAuthoritySpend(
          prisma,
          { turnId: existing.turnId, toolCallId: existing.toolCallId },
          "RELEASED",
        );
      }
      if (isFundraisingCapability(input.capability))
        await fundraisingActor(authorized);
      if (isSokoBotSeoCapability(input.capability)) {
        return runtime.executeSeoTool(input, authorized, true);
      }
      // A skill read changes nothing and its stored row is a shortened audit
      // copy: the replay reads the whole skill again.
      if (isSkillRead(input.capability))
        return readSkillAgain(authorized, input.capability, input.input);
      let replayResult: unknown = existing.result;
      // A guest never replays a stored result it would not get fresh.
      if (authorized.guest && input.capability === "refresh_context")
        return runtime.getContext(input);
      if (authorized.guest && input.capability === "list_calendar_events")
        replayResult = guestCalendarResult(existing.result);
      if (input.capability === "preview_result") {
        if (authorized.askedByKind !== "OWNER")
          throw new SokoBotRuntimeAuthorizationError(
            "Result previews are prepared for the owner's requests",
          );
        const snapshot = chatResultSnapshotSchema.parse(existing.result);
        const [preview] = await hydrateChatResultSnapshots(
          [snapshot],
          actingMemberOf(authorized),
          undefined,
          authorized.scope,
        );
        if (!preview || preview.state !== "available")
          throw new SokoBotRuntimeAuthorizationError("Result unavailable");
        return { ...snapshot, data: preview };
      }
      if (input.capability === "read_memory") {
        // The stored result is the 16 KB audit copy; the model gets the
        // revision the first read saw, whole.
        // A first read that found no memory replays as that: no memory,
        // even if a revision was saved since.
        const pinned = (existing.result as { id?: unknown } | null)?.id;
        if (typeof pinned !== "string") return existing.result;
        return readMemory(authorized.turn.sokoBotId, pinned);
      }
      if (input.capability === "write_strategy") {
        // A large write_strategy result is compacted in the audit row; reload
        // the full un-truncated answer from the turn's step-ended event.
        replayResult = await replayWriteStrategyResult(
          existing.turnId ?? input.turnId,
          existing.result,
        );
      }
      if (
        [
          "create_social_post",
          "update_social_post",
          "update_social_posts",
          "schedule_social_post",
          "cancel_social_post",
          "publish_social_post",
          "refresh_social_post_statistics",
          "refresh_social_account_statistics",
        ].includes(input.capability)
      ) {
        await runtime.requireSocialAccess(authorized);
      }
      const adWrite = (
        [
          "create_ad_campaign",
          "update_ad_campaign",
          "edit_ad_campaign",
          "delete_ad_campaign",
        ] as const
      ).find((capability) => capability === input.capability);
      if (adWrite)
        await runtime.requireAdsAccess(
          authorized,
          SOKO_BOT_TOOL_INPUT_SCHEMAS[adWrite].parse(input.input).projectId,
        );
      if (input.capability === "refresh_social_post_statistics") {
        const params =
          SOKO_BOT_TOOL_INPUT_SCHEMAS.refresh_social_post_statistics.parse(
            input.input,
          );
        // Recheck project access and return the cache without another provider fetch.
        return socialPostSchema.parse(
          await getSocialPost({
            ...params,
            workspaceId: authorized.turn.workspaceId,
          }),
        );
      }
      if (input.capability === "refresh_social_account_statistics") {
        const params =
          SOKO_BOT_TOOL_INPUT_SCHEMAS.refresh_social_account_statistics.parse(
            input.input,
          );
        const result = await listSocialAccountStatistics({
          projectId: params.projectId,
          connectionId: params.connectionId,
          workspaceId: authorized.turn.workspaceId,
          limit: 1,
        });
        const account = result.accounts.find(
          (account) => account.id === params.connectionId,
        );
        if (!account)
          throw new SokoBotRuntimeAuthorizationError(
            "Social account is no longer available",
          );
        return { account, importedPostCount: 0 };
      }
      if (
        input.capability === "list_tables" ||
        input.capability === "read_table"
      ) {
        return runtime.executeAuthorizedTool(input);
      }
      if (
        input.capability === "list_project_social_accounts" ||
        input.capability === "get_posting_instructions" ||
        input.capability === "list_ad_accounts" ||
        input.capability === "list_ad_campaigns" ||
        input.capability === "find_ad_targeting" ||
        input.capability === "get_market_keywords" ||
        input.capability === "get_ad_campaign" ||
        input.capability === "list_social_posts" ||
        input.capability === "list_social_post_statistics" ||
        input.capability === "list_social_account_statistics" ||
        input.capability === "get_social_post"
      ) {
        const result = await runtime.executeAuthorizedTool(input);
        await prisma.sokoBotToolCall.updateMany({
          where: {
            turnId: input.turnId,
            toolCallId: input.toolCallId,
            status: "COMPLETED",
          },
          data: { result: persistedToolResult(result) },
        });
        return result;
      }
      if (
        ["create_table", "write_table_rows", "update_table_columns"].includes(
          input.capability,
        )
      ) {
        const actor = await runtime.tableActor(authorized, input.input);
        let key: string;
        let request: unknown;
        if (input.capability === "create_table") {
          const body = createDataTableSchema.parse(input.input);
          key = body.key;
          request = { create: body };
        } else {
          const { tableId } = z
            .object({ tableId: z.uuid() })
            .parse(input.input);
          if (input.capability === "write_table_rows") {
            const body = tableBatchSchema.parse(input.input);
            key = body.key;
            request = {
              id: tableId,
              batch: body,
              taskId: actor.taskId ?? body.taskId,
            };
          } else {
            const body = tableMutationSchema.parse(input.input);
            const { removeColumnIds } =
              SOKO_BOT_TOOL_INPUT_SCHEMAS.update_table_columns.parse(
                input.input,
              );
            key = body.key;
            request = removeColumnIds?.length
              ? { id: tableId, metadata: body, removeColumnIds }
              : { id: tableId, metadata: body };
          }
        }
        const operation = await readTableOperation(actor, key, request);
        if (existing.targetId && operation.tableId !== existing.targetId)
          throw new SokoBotRuntimeConflictError("Table receipt target changed");
        replayResult =
          input.capability === "create_table"
            ? {
                table: operation.result,
                url: `/tables/${operation.tableId}`,
                instruction:
                  "Table created. Present this link now; enrich in bounded batches. Reuse this table ID for follow-ups.",
              }
            : operation.result;
      }
      if (
        input.capability === "archive_task" &&
        !(await verifyTaskArchiveReceipt(
          prisma,
          existing.replayedReceiptId ?? existing.id,
        ))
      ) {
        throw new SokoBotRuntimeConflictError(
          "Archived task history could not be verified",
        );
      }
      if (
        operationKey &&
        (existing.turnId !== input.turnId ||
          existing.toolCallId !== input.toolCallId)
      ) {
        await prisma.sokoBotToolCall.upsert({
          where: {
            turnId_toolCallId: {
              turnId: input.turnId,
              toolCallId: input.toolCallId,
            },
          },
          create: {
            turnId: input.turnId,
            toolCallId: input.toolCallId,
            capability: input.capability,
            actorBotId: authorized.turn.sokoBotId,
            inputHash,
            input: persistedToolResult(input.input ?? null),
            result: persistedToolResult(replayResult, input.capability),
            status: "COMPLETED",
            replayedReceiptId: existing.replayedReceiptId ?? existing.id,
            disposition: "ALREADY_SATISFIED",
            verification: "NONE",
          },
          // Never replace a real action receipt with a replay marker.
          update: {},
        });
      }
      return replayResult;
    }
    if (existing.status === "FAILED") {
      if (
        externalEffect &&
        existing.disposition === "REJECTED" &&
        existing.turnId &&
        existing.toolCallId
      ) {
        await settleAuthoritySpend(
          prisma,
          { turnId: existing.turnId, toolCallId: existing.toolCallId },
          "RELEASED",
        );
      }
      throw new SokoBotRuntimeConflictError("Tool call previously failed");
    }
    if (externalEffect) {
      await prisma.sokoBotToolCall.updateMany({
        where: {
          id: existing.id,
          status: "PENDING",
          updatedAt: { lt: new Date(Date.now() - TOOL_CALL_STALE_MS) },
        },
        data: {
          status: "FAILED",
          disposition: "UNKNOWN",
          verification: "NONE",
        },
      });
      throw markUncertainToolOutcome(
        new SokoBotRuntimeConflictError(
          "Effect outcome is unknown; reconciliation is required before retrying",
        ),
      );
    }
    if (existing.turnId && existing.turnId !== input.turnId) {
      throw markUncertainToolOutcome(
        new SokoBotRuntimeConflictError(
          "Previous-turn operation requires reconciliation before retrying",
        ),
      );
    }
    const reclaimed = await prisma.sokoBotToolCall.updateMany({
      where: {
        id: existing.id,
        status: "PENDING",
        updatedAt: {
          lt: new Date(Date.now() - TOOL_CALL_STALE_MS),
        },
      },
      data: {
        updatedAt: new Date(),
        errorKind: null,
        errorDetail: null,
      },
    });
    if (reclaimed.count === 0) {
      throw new SokoBotRuntimeConflictError("Tool call is already executing");
    }
    // A semantic retry may carry a new call id. The original reserved row
    // remains authoritative for its transaction and finalization.
    if (existing.toolCallId)
      input = { ...input, toolCallId: existing.toolCallId };
  }

  let mediaSpendRequest: MediaSpendRequest | null = null;
  if (
    input.capability === "generate_image" ||
    input.capability === "generate_video" ||
    input.capability === "generate_edited_video" ||
    input.capability === "generate_talking_video"
  ) {
    try {
      if (input.capability === "generate_image") {
        const checked = await runtime.checkImageRequest(
          authorized,
          input.input,
          input.toolCallId,
          operationKey,
        );
        mediaSpendRequest = checked.authoritySpend;
        const resolvedProjectId = checked.input?.projectId;
        if (
          resolvedProjectId &&
          input.input &&
          typeof input.input === "object" &&
          !Array.isArray(input.input)
        ) {
          input = {
            ...input,
            input: {
              ...input.input,
              projectId: resolvedProjectId,
            },
          };
        }
      } else if (input.capability === "generate_edited_video") {
        await runtime.checkEditedVideoRequest(
          authorized,
          input.input,
          input.toolCallId,
        );
      } else if (input.capability === "generate_video") {
        const checked = await runtime.checkVideoRequest(
          authorized,
          input.input,
          input.toolCallId,
          operationKey,
        );
        mediaSpendRequest = checked.authoritySpend;
      } else {
        const checked = await runtime.checkTalkingVideoRequest(
          authorized,
          input.input,
          input.toolCallId,
          operationKey,
        );
        mediaSpendRequest = checked.authoritySpend;
      }
    } catch (error) {
      // Refused before anything was sent: rejected, and the same request
      // may be made again once whatever refused it has changed.
      await prisma.sokoBotToolCall.updateMany({
        where: {
          turnId: input.turnId,
          toolCallId: input.toolCallId,
          status: "PENDING",
        },
        data: {
          status: "FAILED",
          disposition: "REJECTED",
          operationKey: null,
          errorKind: toolErrorKind(error),
          errorDetail: persistedErrorDetail(error),
        },
      });
      throw error;
    }
  }
  let spendReserved = false;
  if (externalEffect) {
    // Fence cancellation, capability revocation, and shared OwnerAuthority
    // grant spend atomically at the durable dispatch boundary. A crash after
    // this commit remains UNKNOWN (holding spend), never retryable.
    try {
      await serializableTransaction(async (tx) => {
        await runtime.requireMutationAuthority(
          tx,
          authorized,
          false,
          input.capability,
        );
        if (mediaSpendRequest) {
          await reserveAuthoritySpend(tx, {
            ...mediaSpendRequest,
            operationKey,
          });
        }
        const reserved = await tx.sokoBotToolCall.updateMany({
          where: {
            turnId: input.turnId,
            toolCallId: input.toolCallId,
            status: "PENDING",
          },
          data: { disposition: "UNKNOWN", verification: "NONE" },
        });
        if (reserved.count !== 1)
          throw new SokoBotRuntimeConflictError(
            "External action reservation is unavailable",
          );
      }, "External action reservation changed concurrently");
      spendReserved = mediaSpendRequest !== null;
    } catch (error) {
      if (error instanceof SokoBotRefusedUnsentError) {
        await prisma.sokoBotToolCall.updateMany({
          where: {
            turnId: input.turnId,
            toolCallId: input.toolCallId,
            status: "PENDING",
          },
          data: {
            status: "FAILED",
            disposition: "REJECTED",
            operationKey: null,
            errorKind: toolErrorKind(error),
            errorDetail: persistedErrorDetail(error),
          },
        });
      }
      throw error;
    }
  }
  // Separate provider execution from terminal receipt/ledger persistence so a
  // transient DB rollback on commit retries only the database transaction with
  // the exact observed provider outcome rather than overwriting a confirmed
  // refund or queued job with UNKNOWN.
  let providerOutcome:
    | { ok: true; result: unknown }
    | { ok: false; error: unknown };
  try {
    providerOutcome = {
      ok: true,
      result: await runtime.executeAuthorizedTool(input),
    };
  } catch (error) {
    providerOutcome = { ok: false, error };
  }

  const terminalWhere: Prisma.SokoBotToolCallWhereInput = {
    turnId: input.turnId,
    toolCallId: input.toolCallId,
    ...(externalEffect
      ? {
          status: { in: ["PENDING", "COMPLETED"] },
          disposition: "UNKNOWN",
          verification: "NONE",
        }
      : { status: "PENDING" }),
  };

  if (providerOutcome.ok) {
    const receipt = externalEffect
      ? externalActionReceipt(input.capability, providerOutcome.result)
      : null;
    const completionData: Prisma.SokoBotToolCallUpdateManyMutationInput = {
      ...(receipt ?? {}),
      ...(receipt?.disposition === "REJECTED" ? { operationKey: null } : {}),
      status: "COMPLETED",
      result: persistedToolResult(
        providerOutcome.result ?? null,
        input.capability,
      ),
    };
    const spendOutcome =
      receipt?.disposition === "REJECTED"
        ? "RELEASED"
        : receipt?.disposition === "UNKNOWN"
          ? "UNKNOWN"
          : "SETTLED";
    await persistTerminalToolOutcome({
      where: terminalWhere,
      data: completionData,
      spend: spendReserved
        ? {
            turnId: input.turnId,
            toolCallId: input.toolCallId,
            outcome: spendOutcome,
          }
        : null,
    });
    return providerOutcome.result;
  }

  const refusedUnsent =
    providerOutcome.error instanceof SokoBotRefusedUnsentError;
  const failureData: Prisma.SokoBotToolCallUpdateManyMutationInput = {
    status: "FAILED",
    // A rolled-back local attempt is not an enduring semantic
    // reservation, and neither is an effect refused before it was sent.
    ...(!externalEffect || refusedUnsent ? { operationKey: null } : {}),
    ...(action
      ? {
          disposition:
            externalEffect && !refusedUnsent ? "UNKNOWN" : "REJECTED",
        }
      : {}),
    errorKind: toolErrorKind(providerOutcome.error),
    errorDetail: persistedErrorDetail(providerOutcome.error),
  };
  await persistTerminalToolOutcome({
    where: terminalWhere,
    data: failureData,
    spend: spendReserved
      ? {
          turnId: input.turnId,
          toolCallId: input.toolCallId,
          outcome: refusedUnsent ? "RELEASED" : "UNKNOWN",
        }
      : null,
  });
  if (action && externalEffect && !refusedUnsent) {
    markUncertainToolOutcome(providerOutcome.error);
  }
  throw providerOutcome.error;
}
