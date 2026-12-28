import * as Sentry from "@sentry/node";
import {
  Prisma,
  TaskSpendApprovalRail,
  TaskStatus,
  VendorTrustTier,
} from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import {
  readWorkspaceOrganizationId,
  requireTaskCommentAccess,
  requireTaskStatusWriteAccess,
} from "@/helpers/access-control";
import { afterResponse } from "@/helpers/after-response";
import { notifyLowBalanceAfterCharge } from "@/helpers/billing-notifications";
import { deliverCalendarInvalidationsNow } from "@/helpers/calendar-invalidation";
import {
  getCoworkerTrustTier,
  isRestrictedThirdPartyCoworker,
  requireDirectCoworkerBillingAllowed,
  requireTaskStatusChargeable,
} from "@/helpers/coworker-credit-safety";
import { resolveBillingWorkspaceId } from "@/helpers/coworker-grants";
import { assertCoworkerGrantNotBlocked } from "@/helpers/coworker-spend-guard";
import { emitThirdPartySpendNotice } from "@/helpers/coworker-spend-notices";
import {
  conflict,
  internalServerError,
  unprocessableEntity,
} from "@/helpers/error";
import { requireMainnetMasumiPayment } from "@/helpers/mainnet-masumi-payment";
import { isV2MasumiTaskPayment } from "@/helpers/masumi-task-payment";
import { requireAssignedOrganizationSeat } from "@/helpers/organization-assigned-seat";
import { requireOwnerSeat } from "@/helpers/owner-seat";
import { networkStamp } from "@/helpers/preprod-control";
import { isBlockchainIdentifierUniqueConstraintError } from "@/helpers/prisma";
import { created, unprocessableWithData } from "@/helpers/response";
import { resolveTaskEventActorFields } from "@/helpers/task-event-actor";
import {
  applyGuardedTaskStatusUpdate,
  explainDailyLimitPause,
  linkTaskEventCharge,
} from "@/helpers/task-event-charge";
import { recordTaskCommentMentions } from "@/helpers/task-event-mentions";
import {
  notifyTaskParticipantsAdded,
  notifyTaskStatusEvent,
} from "@/helpers/task-notifications";
import {
  addTaskParticipantsFromComment,
  resolveTaskCommentMentionedUserIds,
} from "@/helpers/task-participants";
import {
  requireNativeSeoWorkerAccess,
  requireTaskWorkerContext,
} from "@/helpers/task-worker-context";
import { publishTaskEventData } from "@/lib/ably/publish";
import { verifyMasumiTaskPaymentCatalog } from "@/lib/agent-catalog/masumi-task-payment";
import type { NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  createCoreLogger,
  emitCoreError,
  emitCoreWarning,
  recordCoreError,
  runAsBackgroundWork,
  tryUseLiveLogger,
} from "@/lib/evlog";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { isNetworkRoutingEnabled, NETWORK_BY_NAME } from "@/lib/network";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  CRAWL_STEP_CHARGED_COMMENT,
  crawlStepAlreadyCharged,
  prepareAuditSettlement,
} from "@/lib/seo/audit-settlement";
import {
  DAILY_LIMIT_PAUSE_COMMENT,
  isPausedByDailyLimit,
} from "@/lib/soko-bot/daily-credit-cap";
import { formatUpstreamErrorForLog } from "@/lib/upstream-error-log";
import {
  isAgentAuthContext,
  isCoworkerAuthContext,
  isSokoBotAuthContext,
  requireUserContext,
} from "@/middleware/auth";
import { paymentScope, requestNetwork } from "@/middleware/network-scope";
import { extractMasumiUnlockTime } from "@/routes/v1/tasks/[id]/payments/dispute-routes";
import { taskEventSchema } from "@/schemas/task.schema";
import { taskWorkerContextSchema } from "@/schemas/task-worker-context.schema";
import { projectMemoryService } from "@/services/project-memory.service";
import { collectSeoAuditPerformance } from "@/services/seo-audit-performance";
import {
  requiredSeoAuditStartCheck,
  verifySeoAuditStart,
} from "@/services/seo-audit-worker-start";
import { sourceImportService } from "@/services/source-import.service";
import {
  findRepeatedTaskEvent,
  readTaskEventIdempotency,
} from "@/services/task-event-idempotency.service";
import {
  createTaskPaymentClaim,
  preprodClaimFence,
  processTaskPaymentClaim,
} from "@/services/task-payment-claim.service";
import { createTaskEventRoute, type TaskEventRouteMode } from "./event-route";
import { mapCreatedTaskEventForResponse } from "./map-created-event";
import { requireSeoAdmission } from "./seo-admission";
import { settleTaskEventCharge } from "./settle-charge";
import {
  lockExpectedTaskRow,
  requireAllowedStatusChange,
  requireExpectedTaskStatus,
} from "./validate-status-change";

export default function mount(app: OpenAPIHonoWithAuth) {
  mountTaskEventRoute(app, "standard");
  mountTaskEventRoute(app, "context");
  mountTaskEventRoute(app, "failed-admission");
  mountTaskEventRoute(app, "start-admission");
  mountTaskEventRoute(app, "seo-settlement");
}

function mountTaskEventRoute(
  app: OpenAPIHonoWithAuth,
  mode: TaskEventRouteMode,
) {
  const { baseSchema, route } = createTaskEventRoute(mode);

  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const agentName = c.req.valid("header")["x-sokosumi-agent-name"];
    const { id: taskId } = c.req.valid("param");
    const payload = c.req.valid("json");
    const admission =
      "expectedLastStatusEventId" in payload || "admission" in payload
        ? payload
        : null;
    const body =
      "expectedLastStatusEventId" in payload || "admission" in payload
        ? baseSchema.parse({
            status:
              "admission" in payload ? TaskStatus.RUNNING : TaskStatus.FAILED,
            comment: payload.comment,
          })
        : payload;
    const expectedContext =
      mode === "standard"
        ? null
        : taskWorkerContextSchema.parse(
            "expectedContext" in payload ? payload.expectedContext : undefined,
          );

    const idempotency = readTaskEventIdempotency(
      authContext,
      requestNetwork(c),
      body,
    );
    // Before the payment preflight below, which refuses an ended Task.
    const repeated =
      idempotency && (await findRepeatedTaskEvent(prisma, taskId, idempotency));
    if (repeated) return created(c, taskEventSchema.parse(repeated));

    /** The Task's status at the first attempt: a conflict runs `writeEvent` again. */
    let firstStatus: TaskStatus | undefined;
    /** Stays true once an attempt read a limit pause, even if a newer pause replaced it. */
    let resumesCharge = false;
    const writeEvent = async (
      tx: Prisma.TransactionClient,
      checkedStart?: string,
    ) => {
      // Again in the transaction: of two first uses at once one commits, and
      // the other's retry finds its event here, before any charge or pause.
      const repeated =
        idempotency && (await findRepeatedTaskEvent(tx, taskId, idempotency));
      if (repeated) return { repeated };
      if (admission)
        await requireSeoAdmission(authContext, taskId, admission, tx);
      else if (expectedContext)
        await requireTaskWorkerContext(
          authContext,
          taskId,
          expectedContext,
          tx,
        );
      const { status, credits, authenticationUrl, channel, masumiPayment } =
        body;
      let comment = body.comment;

      const hasNonCommentWrite =
        status !== undefined ||
        credits != null ||
        authenticationUrl != null ||
        masumiPayment != null;

      const isCancelOnlyWrite =
        status === TaskStatus.CANCELED &&
        credits == null &&
        authenticationUrl == null &&
        masumiPayment == null;

      let task = hasNonCommentWrite
        ? await requireTaskStatusWriteAccess(c.var, taskId, tx)
        : await requireTaskCommentAccess(c.var, taskId, tx);

      if (!expectedContext)
        task =
          (await requireNativeSeoWorkerAccess(authContext, taskId, tx)) ?? task;
      const isAgent = isAgentAuthContext(authContext);
      if (isCoworkerAuthContext(authContext)) {
        let requestNetwork: "mainnet" | "preprod" | undefined;
        try {
          requestNetwork = c.var.networkScope?.network;
        } catch {
          requestNetwork = "preprod";
        }
        if (isRestrictedThirdPartyCoworker(authContext, requestNetwork)) {
          const billingWorkspaceId = await resolveBillingWorkspaceId(
            {
              ownerId: task.ownerId,
              organizationId: task.organizationId,
              fallbackWorkspaceId: task.workspaceId,
            },
            tx,
          );
          await assertCoworkerGrantNotBlocked({
            authContext,
            workspaceId: task.workspaceId,
            billingWorkspaceId,
            network: requestNetwork,
            tx,
          });
        }
      }
      const requestsCharge =
        isAgent && (masumiPayment != null || (credits != null && credits > 0));

      if (!isCancelOnlyWrite) {
        if (isAgent) {
          // Agents spend the task billing org for its Owner.
          await requireOwnerSeat(task.ownerId, task.organizationId, tx);
        } else {
          // A person acts in the workspace the task currently lives in (move
          // does not rewrite billing org).
          await requireAssignedOrganizationSeat(
            requireUserContext(authContext).userId,
            await readWorkspaceOrganizationId(task.workspaceId, tx),
            tx,
          );
        }
      }

      if (!isAgent && credits != null) {
        throw unprocessableEntity(
          "Only the assigned coworker can set credits on task events",
        );
      }

      if (!isAgent && masumiPayment != null) {
        throw unprocessableEntity(
          "Only the assigned coworker can set masumiPayment on task events",
        );
      }

      if (
        status === undefined &&
        comment === undefined &&
        credits == null &&
        masumiPayment == null
      ) {
        throw unprocessableEntity(
          "At least one of status, comment, credits, or masumiPayment is required",
        );
      }

      requireExpectedTaskStatus(task.status, body.expectedStatus);
      firstStatus ??= task.status;
      // Someone else, or a credit grant, resumed the paused Task meanwhile: a
      // READY on top would start its work over.
      if (
        !isAgent &&
        status === TaskStatus.READY &&
        firstStatus === TaskStatus.OUT_OF_CREDITS
      )
        requireExpectedTaskStatus(task.status, firstStatus);
      if (status !== undefined)
        comment = requireAllowedStatusChange({
          task,
          status,
          comment,
          isAgent,
          authContext,
        });

      if (status === TaskStatus.RUNNING) {
        const auditStart = await requiredSeoAuditStartCheck(
          tx,
          task,
          authContext,
          checkedStart,
        );
        if (auditStart) return { auditStart };
      }
      let cents: bigint | undefined;
      let transactionId: string | null = null;
      let approvedAuditCompletion = false;
      let seoAnalysisTask = false;
      const recordAuditCost = await prepareAuditSettlement(
        tx,
        task,
        body,
        isAgent && mode === "seo-settlement",
        () => {
          approvedAuditCompletion = true;
        },
        () => {
          seoAnalysisTask = true;
        },
        isAgent && (mode === "context" || mode === "seo-settlement"),
      );
      const crawlStepCharged = recordAuditCost === crawlStepAlreadyCharged;
      if (crawlStepCharged) comment = CRAWL_STEP_CHARGED_COMMENT;
      let eventStatus: TaskStatus | null = crawlStepCharged
        ? TaskStatus.FAILED
        : (status ?? null);
      // A person sends a Task on that a bot's daily limit paused. Its work may
      // be done, so the Coworker retries the charge, as after a top-up: READY
      // would start the work, and an SEO audit's costs, a second time.
      if (
        !isAgent &&
        status === TaskStatus.READY &&
        task.status === TaskStatus.OUT_OF_CREDITS &&
        task.assigneeId !== null
      ) {
        resumesCharge ||= await isPausedByDailyLimit(tx, taskId);
        if (resumesCharge) eventStatus = TaskStatus.CREDITS_TOPPED_UP;
      }
      let chargedMasumiPayment = false;
      let pausedForInsufficientBalance = false;
      let overDailyLimit: true | undefined;
      let chargedScope: NetworkScope | undefined;
      /** Preprod's generation at admission: the claim's fence. */
      let preprodGeneration: number | undefined;

      if (requestsCharge && !crawlStepCharged) {
        if (credits != null && credits > 0) {
          requireDirectCoworkerBillingAllowed(authContext);
        }
        const namedNetwork = masumiPayment?.PaymentSource?.network;
        const scope = await paymentScope(c, {
          payloadNetwork: namedNetwork && NETWORK_BY_NAME[namedNetwork],
          billed: { userId: task.ownerId, organizationId: task.organizationId },
          db: tx,
        });
        if (
          isCoworkerAuthContext(authContext) &&
          getCoworkerTrustTier(authContext) === VendorTrustTier.THIRD_PARTY &&
          isRestrictedThirdPartyCoworker(authContext, scope.network)
        ) {
          requireTaskStatusChargeable(task.status);
        }
        // SEO audits are Mainnet's: their billing reads Mainnet's ledger
        // only. `prepareAuditSettlement`'s read above tells (a settlement
        // without an analysis never gets here), so this reads nothing; never
        // throws while routing is off.
        if (seoAnalysisTask) requireMainnetMasumiPayment(scope);
        // Preprod's admission, before the charge's first write: the pause row
        // is locked FOR SHARE until this transaction commits, so an operator's
        // pause or raise waits for it or makes it retry; paused or unreadable
        // is the retryable 503. Mainnet reads nothing. While routing is off
        // the scope is Mainnet's or the request's refused one, which the
        // charge answers below as on `origin/main`.
        const admitted = isNetworkRoutingEnabled()
          ? await networkStamp(scope.network, tx)
          : undefined;
        const settled = await settleTaskEventCharge({
          task,
          credits,
          masumiPayment,
          scope,
          tx,
          ...(isSokoBotAuthContext(authContext)
            ? { sokoBotId: authContext.sokoBotId }
            : {}),
          ...(isCoworkerAuthContext(authContext)
            ? {
                attribution: {
                  coworkerId: authContext.coworkerId,
                  workspaceId: task.workspaceId,
                  taskId,
                },
                ...(getCoworkerTrustTier(authContext) ===
                  VendorTrustTier.THIRD_PARTY && masumiPayment
                  ? {
                      coworkerSpendGuard: {
                        authContext,
                        workspaceId: task.workspaceId,
                        taskId,
                        rail: TaskSpendApprovalRail.MASUMI_PAYMENT,
                        agentId: verifiedMasumiAgentId,
                        agentName: verifiedMasumiAgentName,
                        approvalId: body.approvalId ?? null,
                        idempotencyKey: masumiPayment.blockchainIdentifier,
                      },
                    }
                  : {}),
              }
            : {}),
        });
        cents = settled.cents;
        transactionId = settled.transactionId;
        if (transactionId) {
          chargedScope = scope;
          preprodGeneration = admitted?.preprodGeneration;
        }
        chargedMasumiPayment = settled.chargedMasumiPayment;
        if (settled.eventStatus != null) {
          eventStatus = settled.eventStatus;
          pausedForInsufficientBalance =
            settled.eventStatus === TaskStatus.OUT_OF_CREDITS;
          overDailyLimit = settled.overDailyLimit;
        }
      }

      const recoveryCompletion =
        eventStatus === TaskStatus.COMPLETED &&
        isAgent &&
        (mode === "context" || mode === "seo-settlement") &&
        body.fullAuditRecovery !== undefined;
      if (
        eventStatus === TaskStatus.OUT_OF_CREDITS ||
        transactionId ||
        recoveryCompletion
      )
        if (recordAuditCost !== crawlStepAlreadyCharged)
          await recordAuditCost?.(eventStatus);

      const actorData = resolveTaskEventActorFields(authContext);

      const createdEvent = await tx.taskEvent.create({
        data: {
          taskId,
          status: eventStatus,
          ...(comment !== undefined && { comment }),
          ...(authenticationUrl !== undefined && { authenticationUrl }),
          channel,
          ...(cents !== undefined && { cents }),
          ...(chargedScope && { network: chargedScope.network }),
          ...actorData,
          ...(agentName !== undefined && { agentName }),
          // A refused charge leaves its key free for the retry after a top-up.
          ...(!pausedForInsufficientBalance &&
            !crawlStepCharged &&
            idempotency),
        },
      });
      if (overDailyLimit) await explainDailyLimitPause(tx, createdEvent);
      if (transactionId && chargedScope) {
        await linkTaskEventCharge({
          scope: chargedScope,
          tx,
          taskEventId: createdEvent.id,
          transactionId,
        });
      }

      let taskPaymentClaimId: string | null = null;
      if (chargedMasumiPayment && masumiPayment !== undefined) {
        if (!transactionId || !chargedScope) {
          throw internalServerError(
            "Charged Masumi task payment has no transaction",
          );
        }
        taskPaymentClaimId = await createTaskPaymentClaim({
          scope: chargedScope,
          // Dedupe key only. Lowercased so the (network, blockchainIdentifier)
          // unique index catches a resubmission that differs solely in casing
          // — without it that payment would claim a second row, and the outbox
          // would place a second purchase for work already paid for. The
          // payload below deliberately keeps the seller's original casing,
          // which is what the node is sent.
          blockchainIdentifier:
            masumiPayment.blockchainIdentifier.toLowerCase(),
          purchasePayload: {
            blockchainIdentifier: masumiPayment.blockchainIdentifier,
            agentIdentifier: masumiPayment.agentIdentifier,
            sellerVkey: verifiedMasumiSellerVkey ?? masumiPayment.sellerVkey,
            submitResultTime: masumiPayment.submitResultTime,
            payByTime: masumiPayment.payByTime,
            unlockTime: masumiPayment.unlockTime,
            externalDisputeUnlockTime: masumiPayment.externalDisputeUnlockTime,
            inputHash: masumiPayment.inputHash,
            Amounts: masumiPayment.Amounts,
            identifierFromPurchaser: masumiPayment.identifierFromPurchaser,
            paymentSourceType: masumiPayment.paymentSourceType,
            smartContractAddress: isV2MasumiTaskPayment(masumiPayment)
              ? masumiPayment.PaymentSource?.smartContractAddress
              : undefined,
            supportedPaymentSourceIndex: isV2MasumiTaskPayment(masumiPayment)
              ? masumiPayment.supportedPaymentSourceIndex
              : undefined,
            metadata: JSON.stringify({
              taskId,
              taskEventId: createdEvent.id,
            }),
          },
          taskEventId: createdEvent.id,
          transactionId,
          agentId: verifiedMasumiAgentId,
          tx,
        });
      }

      // Update task when the caller requested a status change, or when a
      // failed charge replaced the outcome with OUT_OF_CREDITS (incl.
      // credit-only bodies that had no status).
      if (eventStatus != null) {
        await applyGuardedTaskStatusUpdate({
          tx,
          taskId,
          expectedStatus: task.status,
          eventStatus,
        });
      } else if (body.expectedStatus && !admission && !expectedContext) {
        await lockExpectedTaskRow(tx, taskId);
      }

      const payment =
        chargedMasumiPayment && masumiPayment !== undefined
          ? masumiPayment
          : null;

      // Enqueue PENDING task-output files from comment (in-transaction for durability)
      // Core wrote a refused crawl step's comment: it names no output and no one the worker mentioned.
      let addedParticipantUserIds: string[] = [];
      if (comment && !crawlStepCharged) {
        await sourceImportService.enqueueTaskOutputsFromMarkdown(
          taskId,
          comment,
          tx,
        );
        const mentionedUserIds = await resolveTaskCommentMentionedUserIds(tx, {
          workspaceId: task.workspaceId,
          comment,
          visibility: task.visibility,
          ownerId: task.ownerId,
          excludeUserId: actorData.userId,
          mentionedUserIds: body.mentionedUserIds,
        });
        addedParticipantUserIds = await addTaskParticipantsFromComment(tx, {
          taskId,
          workspaceId: task.workspaceId,
          comment,
          visibility: task.visibility,
          ownerId: task.ownerId,
          excludeUserId: actorData.userId,
          resolvedMentionedUserIds: mentionedUserIds,
        });
        await recordTaskCommentMentions(tx, {
          taskId,
          taskEventId: createdEvent.id,
          authorUserId: actorData.userId ?? null,
          mentionedUserIds,
          now: new Date(),
        });
      }

      return {
        event: await mapCreatedTaskEventForResponse(
          tx,
          createdEvent.id,
          // The SEO settlement receipt takes its credits and transactionId from
          // the shared event. Its debit lives in the billing network's ledger.
          requestsCharge && mode !== "seo-settlement",
          chargedScope,
        ),
        addedParticipantUserIds,
        userId: task.ownerId,
        organizationId: task.organizationId,
        workspaceId: task.workspaceId,
        projectId: task.projectId,
        masumiPayment: payment,
        taskPaymentClaimId,
        pausedForInsufficientBalance,
        overDailyLimit,
        chargedScope,
        preprodGeneration,
        approvedAuditCompletion,
        crawlStepCharged,
      };
    };
    let verifiedMasumiAgentId: string | null = null;
    let verifiedMasumiAgentName: string | null = null;
    let verifiedMasumiSellerVkey: string | null = null;
    // The first request with this key can commit while this one runs: a check
    // outside the transaction then reads the ended Task, or the key's unique
    // index refuses the event. So look once more before refusing.
    const repeatedOrThrow = async (error: unknown) => {
      const repeated =
        idempotency &&
        (await findRepeatedTaskEvent(prisma, taskId, idempotency));
      if (!repeated) throw error;
      return { repeated, auditStart: undefined };
    };
    try {
      if (
        isCoworkerAuthContext(authContext) &&
        getCoworkerTrustTier(authContext) === VendorTrustTier.THIRD_PARTY &&
        body.masumiPayment !== undefined
      ) {
        const preflightTask = await requireTaskStatusWriteAccess(c.var, taskId);
        requireTaskStatusChargeable(preflightTask.status);
        const namedNetwork = body.masumiPayment.PaymentSource?.network;
        const preflightScope = await paymentScope(c, {
          payloadNetwork: namedNetwork && NETWORK_BY_NAME[namedNetwork],
          billed: {
            userId: preflightTask.ownerId,
            organizationId: preflightTask.organizationId,
          },
          db: prisma,
        });
        if (
          isRestrictedThirdPartyCoworker(authContext, preflightScope.network)
        ) {
          const verified = await verifyMasumiTaskPaymentCatalog({
            scope: preflightScope,
            authContext,
            masumiPayment: body.masumiPayment,
          });
          verifiedMasumiAgentId = verified.agentId;
          verifiedMasumiAgentName = verified.agentName;
          verifiedMasumiSellerVkey = verified.sellerVkey;
        }
      }
    } catch (error) {
      const { repeated } = await repeatedOrThrow(error);
      return created(c, taskEventSchema.parse(repeated));
    }

    const commitEvent = (checkedStart?: string) =>
      serializableTransaction(
        (tx) => writeEvent(tx, checkedStart),
        "Task changed by a concurrent request. Please retry.",
      )
        .catch(repeatedOrThrow)
        .catch((error) => {
          if (
            body.masumiPayment &&
            isBlockchainIdentifierUniqueConstraintError(error)
          ) {
            throw conflict(
              "A task payment with this blockchainIdentifier already exists",
            );
          }
          throw error;
        });
    const first = await commitEvent();
    const transactionResult = first.auditStart
      ? await verifySeoAuditStart(first.auditStart).then(
          commitEvent,
          repeatedOrThrow,
        )
      : first;
    if (transactionResult.repeated)
      return created(c, taskEventSchema.parse(transactionResult.repeated));
    if (transactionResult.auditStart)
      throw conflict("The audit changed before start. Try again.");
    const {
      event,
      addedParticipantUserIds,
      userId,
      organizationId,
      workspaceId,
      projectId,
      masumiPayment,
      taskPaymentClaimId,
      pausedForInsufficientBalance,
      chargedScope,
      preprodGeneration,
    } = transactionResult;

    // Retry the original page and date selection at settlement if Google was unavailable at start.
    if (
      (event.status === TaskStatus.RUNNING && first.auditStart) ||
      (event.status === TaskStatus.COMPLETED &&
        transactionResult.approvedAuditCompletion)
    ) {
      waitUntil(
        runAsBackgroundWork(() => collectSeoAuditPerformance(taskId)).catch(
          (error) => {
            emitCoreWarning(
              { operation: "seo_audit_performance", taskId },
              {
                message:
                  "Could not collect the audit’s Search Console performance",
                why: "The approved statistics collection did not finish.",
                details: { failure: messageSafeErrorFields(error) },
              },
            );
          },
        ),
      );
    }

    if (event.status === TaskStatus.COMPLETED && projectId) {
      waitUntil(
        runAsBackgroundWork(() =>
          projectMemoryService.refreshAfterTaskCompleted({ projectId, taskId }),
        ).catch((error) => {
          // The memory is written from the task's text, which a database
          // error can quote: content-free fields only.
          emitCoreError(
            { operation: "project_memory_refresh", projectId, taskId },
            {
              message: "Could not refresh a project's memory after a task",
              why: "Refreshing the memory from the completed task failed",
              fix: "The project's memory misses this task until its next refresh. If it repeats, look up the error name and code under failure.",
            },
            { failure: messageSafeErrorFields(error) },
          );
          Sentry.captureException(error, {
            tags: { error_type: "project_memory_refresh_failed" },
            extra: { projectId, taskId },
          });
        }),
      );
    }

    if (event.status) {
      await deliverCalendarInvalidationsNow(workspaceId);
    }

    if (event.status || addedParticipantUserIds.length > 0) {
      waitUntil(
        runAsBackgroundWork(async () => {
          if (addedParticipantUserIds.length > 0) {
            await notifyTaskParticipantsAdded(
              taskId,
              event.id,
              addedParticipantUserIds,
            );
          }
          if (event.status) {
            await notifyTaskStatusEvent(
              taskId,
              event.id,
              event.status,
              event.userId,
            );
          }
        }),
      );
    }

    if (chargedScope) {
      waitUntil(
        runAsBackgroundWork(() =>
          notifyLowBalanceAfterCharge({ userId, organizationId }, chargedScope),
        ),
      );
    }

    // Unreachable by construction (a charged payment always writes its claim
    // in the same transaction). Never throw on it: the event and its debit are
    // already committed, so throwing would answer 500 for work that succeeded.
    if (masumiPayment != null && !taskPaymentClaimId) {
      recordCoreError(
        {
          operation: "task_event_create",
          taskId,
          taskEventId: event.id,
          blockchainIdentifier: masumiPayment.blockchainIdentifier,
        },
        {
          message: "A Masumi task payment has no durable claim",
          why: "The charged event was saved without its payment claim, which the transaction should make impossible",
          fix: "No purchase is made for this payment. Find the payment by its blockchainIdentifier and buy or refund it by hand.",
        },
      );
      Sentry.captureMessage("Masumi task payment has no durable claim", {
        level: "error",
        tags: { error_type: "task_payment_claim_missing" },
        extra: {
          taskId,
          taskEventId: event.id,
          blockchainIdentifier: masumiPayment.blockchainIdentifier,
        },
      });
    }

    if (masumiPayment != null && taskPaymentClaimId && chargedScope) {
      const taskEventId = event.id;

      Sentry.addBreadcrumb({
        category: "task_masumi_purchase",
        message: "Scheduling task purchase (async)",
        level: "info",
        data: {
          taskId,
          taskEventId,
          blockchainIdentifier: masumiPayment.blockchainIdentifier,
        },
      });

      tryUseLiveLogger()?.set({
        taskPurchase: { scheduled: true, taskEventId },
      });

      const purchaseContext = {
        operation: "task_masumi_purchase",
        taskId,
        taskEventId,
        claimId: taskPaymentClaimId,
        blockchainIdentifier: masumiPayment.blockchainIdentifier,
      };
      // Starts before the response: background work, so nothing it logs
      // lands on this request's event.
      const masumiPurchasePromise = runAsBackgroundWork(async () => {
        try {
          // A Preprod claim's writes take the fence of the generation it was
          // admitted at; Mainnet's run as before.
          const result = await (preprodGeneration === undefined
            ? processTaskPaymentClaim(chargedScope, taskPaymentClaimId)
            : processTaskPaymentClaim(chargedScope, taskPaymentClaimId, {
                fence: preprodClaimFence(preprodGeneration),
              }));
          if (result.status === "purchased") {
            createCoreLogger({
              ...purchaseContext,
              purchaseId: result.purchaseId,
            }).emit();
            Sentry.addBreadcrumb({
              category: "task_masumi_purchase",
              message: "Task purchase created",
              level: "info",
              data: { taskId, purchaseId: result.purchaseId },
            });
            return;
          }
          if (result.status === "refunded") {
            Sentry.captureMessage(
              `Task purchase permanently rejected: ${result.reason}`,
              {
                level: "error",
                tags: {
                  error_type: "task_purchase_permanent_failure",
                  compensated: String(result.compensated),
                },
                extra: {
                  taskId,
                  taskEventId,
                  claimId: taskPaymentClaimId,
                  blockchainIdentifier: masumiPayment.blockchainIdentifier,
                },
              },
            );
            return;
          }
          if (result.status === "retry_scheduled") {
            // The processor returns the payment node's full reason: capped,
            // and only in `cause`, where redaction runs.
            emitCoreWarning(purchaseContext, {
              message: "Scheduled a retry of a Masumi task purchase",
              why: "The payment node did not accept the purchase yet",
              fix: "The task-payment-claims sync retries it. If it keeps retrying, read the payment node's reason in cause.",
              cause: formatUpstreamErrorForLog(result.reason),
            });
          }
        } catch (error) {
          // Durable PENDING claim remains recoverable by cron. Never refund an
          // ambiguous branch: remote purchase may already exist.
          // Scheduling a retry writes the payment node's reason, and a Prisma
          // validation error quotes it: content-free fields only.
          emitCoreError(
            purchaseContext,
            {
              message: "A Masumi task purchase failed before it finished",
              why: "Processing the payment claim threw",
              fix: "The claim stays PENDING and the task-payment-claims sync recovers it; never refund it by hand, the purchase may exist. Look up the error name and code under failure.",
            },
            { failure: messageSafeErrorFields(error) },
          );
          Sentry.captureException(error, {
            tags: { error_type: "task_purchase_processor_failed" },
            extra: { taskId, taskEventId, claimId: taskPaymentClaimId },
          });
        }
      });

      waitUntil(masumiPurchasePromise);

      if (
        isRestrictedThirdPartyCoworker(authContext, chargedScope.network) &&
        event.transactionId &&
        event.credits
      ) {
        waitUntil(
          emitThirdPartySpendNotice({
            recipientUserId: userId,
            workspaceId,
            taskId,
            taskName: "Task",
            coworkerName: event.coworker?.name ?? "Coworker",
            agentName: null,
            credits: event.credits,
            remainingBudgetCredits: null,
            unlockTime: extractMasumiUnlockTime(masumiPayment),
            rail: "masumi",
            transactionId: event.transactionId,
          }),
        );
      }
    }

    // Live updates go to the Owner; work without one has nobody to tell.
    const taskIdsToPublish = userId ? [{ userId, taskId }] : [];

    afterResponse(() =>
      Promise.all(
        taskIdsToPublish.map(
          async ({ userId: publishUserId, taskId: publishTaskId }) => {
            try {
              await publishTaskEventData({
                userId: publishUserId,
                taskId: publishTaskId,
                eventType: "task_event",
              });
            } catch (error) {
              Sentry.captureException(error, {
                tags: {
                  error_type: "publish_task_event",
                },
                extra: {
                  taskId: publishTaskId,
                  userId: publishUserId,
                },
              });
            }
          },
        ),
      ),
    );

    const parsedEvent = taskEventSchema.parse(event);

    // Charge failed but OUT_OF_CREDITS pause was committed — not what the
    // requester asked to create, so 422 with the pause event in `data`.
    if (pausedForInsufficientBalance) {
      return unprocessableWithData(c, parsedEvent, {
        message: transactionResult.overDailyLimit
          ? DAILY_LIMIT_PAUSE_COMMENT
          : "Insufficient balance",
        kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE,
        attemptedCredits: parsedEvent.credits ?? undefined,
        requestedStatus: body.status ?? null,
      });
    }

    // The refused settlement committed the Task's FAILED event above, so the owner sees it as any other failure.
    if (transactionResult.crawlStepCharged)
      throw conflict(CRAWL_STEP_CHARGED_COMMENT);

    return created(c, parsedEvent);
  });
}
