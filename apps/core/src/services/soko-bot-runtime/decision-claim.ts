import type { Prisma, SokoBotTurn } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  isSokoBotPreprodCapability,
  sokoBotProvideJobInputSchema as provideJobInputSchema,
} from "@sokosumi/soko-bot";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { forbidden } from "@/helpers/error";
import { requireMainnetMasumiPayment } from "@/helpers/mainnet-masumi-payment";
import {
  networkStamp,
  requirePreprodTurnMayProceed,
} from "@/helpers/preprod-control";
import { requireWrittenRow } from "@/helpers/prisma";
import {
  authorizedPreprodWorkspaces,
  delegationJobLink,
  lockDelegationJob,
  readDelegationReservation,
} from "@/helpers/soko-bot-delegation-job";
import {
  findResolvableSokoBotDecision,
  isAuthorizedReconciledForeignDecision,
} from "@/helpers/soko-bot-management";
import { sokoBotWorkspaceAccessWhere } from "@/helpers/soko-bot-workspace-access";
import {
  assertMainnetScope,
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { isPreprodOn } from "@/lib/network";
import { sokoBotActingUserId } from "@/lib/soko-bot/acting-user";
import {
  actionInputHash,
  actionOperationKey,
  verifyTaskArchiveReceipt,
} from "@/lib/soko-bot/action-receipts";
import {
  admittedTurnProvenance,
  admittedTurnScope,
  DetachedNetworkRefusal,
  requireDetachedTurnProvenance,
} from "@/lib/soko-bot/detached-network";
import {
  isSokoBotDecisionTargetAllowed,
  type SokoBotActionContext,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeConflictError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { actingMemberOf, actionPrincipalId } from "./acting-scope";
import { type RuntimeOperations } from "./operations";

export async function expireStaleDecision(decisionId: string) {
  await prisma.sokoBotPendingDecision.updateMany({
    where: { id: decisionId, status: { in: ["PENDING", "PROCESSING"] } },
    data: { status: "EXPIRED", resolvedAt: new Date() },
  });
}

export type ConfirmationTurn = Pick<
  SokoBotTurn,
  "id" | "network" | "preprodGeneration"
>;

export function decisionInputEvent(
  jobId: string,
  workspaceId: string,
  ownerId: string,
) {
  return { jobId, job: { workspaceId, ownerId } };
}

export async function prepareDecision(
  runtime: RuntimeOperations,
  /** Null only when the bot accepts its own card in a turn for nobody. */
  resolverUserId: string | null,
  decisionId: string,
  accepted: boolean,
  ownerConfirmed = true,
  confirmation?: ConfirmationTurn,
  requestScope?: NetworkScope,
) {
  const decision =
    (await findResolvableSokoBotDecision(
      resolverUserId,
      decisionId,
      accepted,
      ownerConfirmed,
    )) ??
    // A reject of a processing Preprod decision is refused like any other.
    // Every other reject that finds nothing answers before its caller is read.
    (!accepted &&
    isPreprodOn() &&
    (await prisma.sokoBotPendingDecision.findFirst({
      where: {
        id: decisionId,
        status: "PROCESSING",
        toolName: { in: ["hire_agent", "provide_job_input"] },
        turn: { network: "preprod" },
      },
      select: { id: true },
    }))
      ? await findResolvableSokoBotDecision(
          resolverUserId,
          decisionId,
          true,
          ownerConfirmed,
        )
      : null);
  if (!decision) {
    if (
      accepted &&
      isPreprodOn() &&
      (await isAuthorizedReconciledForeignDecision(
        resolverUserId,
        decisionId,
        ownerConfirmed,
      ))
    ) {
      throw new DetachedNetworkRefusal(
        CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
      );
    }
    throw new SokoBotRuntimeValidationError("Pending decision not found");
  }
  // Whoever answers, the decision acts for the member who asked.
  const actingUserId = sokoBotActingUserId(decision);
  const externalDecision =
    decision.toolName === "hire_agent" ||
    decision.toolName === "provide_job_input";
  const preprodSeller =
    externalDecision && decision.turn.network === "preprod" && isPreprodOn();
  const workspaceId = decision.workspaceId;
  const allowed = async (userId: string, db: Prisma.TransactionClient) =>
    (await authorizedPreprodWorkspaces({ userId }, [workspaceId], db)).has(
      workspaceId,
    );
  async function requireResolverAccess(db: Prisma.TransactionClient) {
    if (
      ownerConfirmed &&
      (!resolverUserId || !(await allowed(resolverUserId, db)))
    )
      throw forbidden("You have no Preprod access in this workspace", {
        kind: CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
      });
  }
  function requireRequestNetwork() {
    if (requestScope && requestScope.network !== "preprod")
      throw forbidden("The approval must use the turn's Network", {
        kind: CORE_API_ERROR_KINDS.NETWORK_MISMATCH,
      });
  }
  // Whoever ends a Preprod seller decision, or answers one asked by another
  // member, uses Preprod in this Workspace now and names the turn's Network,
  // before anything is read for the answer or changed. The acting member's own
  // lost access expires the decision instead, unless an attempt may have been
  // sent. A recovery checks access again in the transaction that writes it.
  if (preprodSeller) {
    const own =
      accepted && (!ownerConfirmed || resolverUserId === actingUserId);
    const processing = decision.status === "PROCESSING";
    const attempt =
      own && processing
        ? await prisma.sokoBotDelegation.findUnique({
            where: {
              turnId_toolCallId: {
                turnId: decision.turnId,
                toolCallId: `decision:${decision.id}`,
              },
            },
            select: { outcome: true },
          })
        : null;
    if (!own || (attempt && attempt.outcome !== "failed"))
      await requireResolverAccess(prisma);
    if (!own || processing) requireRequestNetwork();
  }
  if (!accepted && decision.status !== "PENDING")
    throw new SokoBotRuntimeValidationError("Pending decision not found");
  if (
    decision.status === "PENDING" &&
    decision.expiresAt.getTime() <= Date.now()
  ) {
    await prisma.sokoBotPendingDecision.update({
      where: { id: decision.id },
      data: { status: "EXPIRED", resolvedAt: new Date() },
    });
    throw new SokoBotRuntimeConflictError("Pending decision expired");
  }
  if (decision.intentId) {
    const intent = await prisma.sokoBotIntent.findFirst({
      where: {
        id: decision.intentId,
        ...(decision.requestedByUserId
          ? { requesterId: decision.requestedByUserId }
          : {}),
        state: { in: ["AWAITING_CONFIRMATION", "IN_PROGRESS"] },
        expiresAt: { gt: new Date() },
      },
    });
    if (!intent)
      throw new SokoBotRuntimeConflictError(
        "Pending intent is no longer valid",
      );
  }
  if (!accepted) {
    if (decision.intentId)
      await prisma.sokoBotIntent.update({
        where: { id: decision.intentId },
        data: { state: "CANCELLED", revision: { increment: 1 } },
      });
    const rejected = await prisma.sokoBotPendingDecision.updateMany({
      where: { id: decision.id, status: "PENDING" },
      data: {
        status: "REJECTED",
        resolvedAt: new Date(),
        resolvedByUserId: resolverUserId,
      },
    });
    if (rejected.count === 0) {
      throw new SokoBotRuntimeConflictError(
        "Pending decision was already resolved",
      );
    }
    return {
      done: true as const,
      result: await prisma.sokoBotPendingDecision.findUniqueOrThrow({
        where: { id: decision.id },
      }),
    };
  }

  const handleRefusal = async (error: unknown): Promise<never> => {
    if (error instanceof DetachedNetworkRefusal && error.final) {
      await expireStaleDecision(decision.id);
    }
    throw error;
  };
  // An admitted turn's decision: a pause passes, a raise is stale, and
  // Preprod's list holds, also for a resumed or approved decision.
  const scope = await admittedTurnScope(decision.turn).catch(handleRefusal);
  if (
    scope.network === "preprod" &&
    !isSokoBotPreprodCapability(decision.toolName)
  ) {
    await expireStaleDecision(decision.id);
    throw new SokoBotRuntimeAuthorizationError(
      "Capability is not available on Preprod",
    );
  }
  const provenance = admittedTurnProvenance(decision.turn);
  const stale = () =>
    new DetachedNetworkRefusal(CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE);
  if (
    confirmation &&
    (confirmation.network !== provenance.network ||
      (provenance.network === "preprod" &&
        confirmation.preprodGeneration !==
          provenance.expectedPreprodGeneration))
  ) {
    throw stale();
  }
  const decisionToolCallId = `decision:${decision.id}`;
  const actionContext: SokoBotActionContext = {
    scope,
    provenance,
    confirmationTurnId: confirmation?.id,
    turn: {
      id: decision.turnId,
      sokoBotId: decision.sokoBotId,
      actingUserId,
      requestedByUserId: decision.requestedByUserId,
      workspaceId: decision.workspaceId,
      eveSessionId: decision.turn.eveSessionId,
      versionId: decision.turn.versionId,
      source: decision.turn.source,
      chainDepth: decision.turn.chainDepth,
    },
    classificationConfidence: 1,
  };
  const receiptKey = {
    turnId: decision.turnId,
    toolCallId: decisionToolCallId,
  };
  const receiptIdentity = {
    ...receiptKey,
    capability: decision.toolName,
    inputHash: actionInputHash(decision.proposal),
    actorBotId: decision.sokoBotId,
    operationKey: actionOperationKey({
      workspaceId: decision.workspaceId,
      principalId: actionPrincipalId({
        actingUserId,
        sokoBotId: decision.sokoBotId,
      }),
      intentRevision: decisionToolCallId,
      capability: decision.toolName,
      inputHash: actionInputHash(decision.proposal),
    }),
  };
  const acknowledgeExternalReceipt = async (
    targetId: string,
    tx: Prisma.TransactionClient = prisma,
  ) => {
    const data = {
      status: "COMPLETED" as const,
      disposition: "APPLIED" as const,
      verification: "PROVIDER_ACK" as const,
      targetId,
      committedAt: new Date(),
      result: {
        executed: true,
        status: "ACCEPTED",
        resultingEntityId: targetId,
      },
    };
    await tx.sokoBotToolCall.upsert({
      where: { turnId_toolCallId: receiptKey },
      create: { ...receiptIdentity, ...data },
      update: data,
    });
  };

  async function requireSellerAccess(db: Prisma.TransactionClient) {
    await requirePreprodTurnMayProceed({ id: actionContext.turn.id }, { db });
    const member = actingMemberOf(actionContext);
    // Acting takes the member's own place in the Workspace, whatever their
    // platform role.
    const acts = await db.workspace.findFirst({
      where: sokoBotWorkspaceAccessWhere(member, workspaceId),
      select: { id: true },
    });
    if (!acts || !(await allowed(member, db))) {
      throw new DetachedNetworkRefusal(
        CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
      );
    }
    if (resolverUserId === member || !ownerConfirmed) return;
    await requireResolverAccess(db);
    const answers = await findResolvableSokoBotDecision(
      resolverUserId,
      decisionId,
      true,
      true,
      db,
    );
    if (!answers)
      throw new SokoBotRuntimeValidationError("Pending decision not found");
  }

  let resumeProcessing = false;
  let retryMarker: string | null = null;
  if (decision.status === "PROCESSING") {
    const existingDelegation = await readDelegationReservation(
      scope,
      receiptKey,
      decision.toolName === "hire_agent" ? "hireRecovery" : "otherRecovery",
    );
    if (existingDelegation && scope.network === "preprod") {
      try {
        requireDetachedTurnProvenance(provenance, existingDelegation);
      } catch (error) {
        await handleRefusal(error);
      }
    }
    // A Mainnet recovery has no evidence of a hire from a foreign tag alone.
    let recoveredEntityId = existingDelegation?.taskId ?? null;
    if (decision.toolName === "hire_agent") {
      if (
        scope.network === "preprod" &&
        existingDelegation &&
        (existingDelegation.outcome !== "failed" ||
          existingDelegation.jobId !== null)
      ) {
        const expectedGen = provenance.expectedPreprodGeneration;
        if (expectedGen === null) await handleRefusal(stale());
        const actingMember = actingMemberOf(actionContext);
        const outcome = await serializableTransaction(async (tx) => {
          await networkStamp(provenance, tx);
          await requireResolverAccess(tx);
          const [snap] = await tx.$queryRaw<
            {
              outcome: string | null;
              linkedJobId: string | null;
              jobExists: string | null;
              jobOwnerId: string | null;
              jobWorkspaceId: string | null;
              receiptCapability: string | null;
              receiptActorBotId: string | null;
              receiptOperationKey: string | null;
              receiptInputHash: string | null;
              receiptStatus: string | null;
              receiptDisposition: string | null;
              receiptVerification: string | null;
              receiptTargetId: string | null;
              receiptCommittedAt: Date | null;
              receiptTargetJobExists: boolean;
            }[]
          >`
            SELECT
              d."outcome",
              l."jobId" AS "linkedJobId",
              j."id" AS "jobExists",
              j."ownerId" AS "jobOwnerId",
              j."workspaceId" AS "jobWorkspaceId",
              r."capability" AS "receiptCapability",
              r."actorBotId" AS "receiptActorBotId",
              r."operationKey" AS "receiptOperationKey",
              r."inputHash" AS "receiptInputHash",
              r."status"::text AS "receiptStatus",
              r."disposition"::text AS "receiptDisposition",
              r."verification"::text AS "receiptVerification",
              r."targetId" AS "receiptTargetId",
              r."committedAt" AS "receiptCommittedAt",
              (r."targetId" IS NOT NULL AND EXISTS (
                SELECT 1 FROM ${scope.networkTable("Job")} rj
                WHERE rj."id" = r."targetId"
              )) AS "receiptTargetJobExists"
            FROM ${sharedTable("soko_bot_delegation")} d
            LEFT JOIN ${scope.networkTable("soko_bot_delegation_job")} l
              ON l."delegationId" = d."id" AND l."network" = d."network"
            LEFT JOIN ${scope.networkTable("Job")} j
              ON j."id" = l."jobId"
            LEFT JOIN ${sharedTable("soko_bot_tool_call")} r
              ON r."turnId" = d."turnId" AND r."toolCallId" = d."toolCallId"
            WHERE d."turnId" = ${receiptKey.turnId}::uuid
              AND d."toolCallId" = ${receiptKey.toolCallId}
              AND d."action" = 'hire_agent'
              AND d."network" = ${provenance.network}
              AND d."preprodGeneration" = ${expectedGen}::int
          `;
          if (!snap) {
            throw new SokoBotRuntimeConflictError(
              "Soko Bot reservation changed during recovery",
            );
          }
          if (snap.linkedJobId !== null) {
            if (
              snap.jobExists === null ||
              snap.jobWorkspaceId !== decision.workspaceId ||
              snap.jobOwnerId !== actingMember
            ) {
              await tx.sokoBotPendingDecision.updateMany({
                where: { id: decision.id, status: "PROCESSING" },
                data: { status: "EXPIRED", resolvedAt: new Date() },
              });
              return { kind: "stale" as const };
            }
            const sameJob =
              existingDelegation.jobId === null
                ? PrismaRaw.sql`IS NULL`
                : PrismaRaw.sql`= ${existingDelegation.jobId}`;
            const sameOutcome =
              existingDelegation.outcome === null
                ? PrismaRaw.sql`IS NULL`
                : PrismaRaw.sql`= ${existingDelegation.outcome}`;
            const updated = await tx.$executeRaw`
              UPDATE ${sharedTable("soko_bot_delegation")} d
              SET "outcome" = ${"accepted"}, "error" = ${null}, "updatedAt" = ${new Date()}
              WHERE d."turnId" = ${receiptKey.turnId}::uuid AND d."toolCallId" = ${receiptKey.toolCallId}
                AND d.network = ${provenance.network} AND d."preprodGeneration" = ${expectedGen}
                AND (SELECT l."jobId" FROM ${scope.networkTable("soko_bot_delegation_job")} l
                     WHERE l."delegationId" = d.id AND l.network = d.network)
                  ${sameJob}
                AND d.outcome ${sameOutcome}
            `;
            if (updated !== 1) {
              throw new SokoBotRuntimeConflictError(
                "Soko Bot reservation changed during recovery",
              );
            }
            await acknowledgeExternalReceipt(snap.linkedJobId, tx);
            const acceptedDecision = requireWrittenRow(
              await tx.sokoBotPendingDecision.update({
                where: { id: decision.id, status: "PROCESSING" },
                data: {
                  status: "ACCEPTED",
                  resolvedAt: new Date(),
                  resolvedByUserId: decision.firstResolverUserId,
                  resultingEntityId: snap.linkedJobId,
                },
              }),
            );
            return { kind: "accepted" as const, result: acceptedDecision };
          }

          const hasCompleteDeletedW1Evidence =
            snap.outcome !== null &&
            snap.outcome !== "failed" &&
            snap.receiptCapability === "hire_agent" &&
            snap.receiptActorBotId === receiptIdentity.actorBotId &&
            snap.receiptOperationKey === receiptIdentity.operationKey &&
            snap.receiptInputHash === receiptIdentity.inputHash &&
            snap.receiptStatus === "COMPLETED" &&
            snap.receiptDisposition === "APPLIED" &&
            snap.receiptVerification !== null &&
            snap.receiptVerification !== "NONE" &&
            snap.receiptCommittedAt !== null &&
            typeof snap.receiptTargetId === "string" &&
            snap.receiptTargetId.length > 0 &&
            !snap.receiptTargetJobExists;
          if (hasCompleteDeletedW1Evidence) {
            await tx.sokoBotPendingDecision.updateMany({
              where: { id: decision.id, status: "PROCESSING" },
              data: { status: "EXPIRED", resolvedAt: new Date() },
            });
            return { kind: "stale" as const };
          }
          if (existingDelegation.jobId !== null) {
            throw new SokoBotRuntimeConflictError(
              "Soko Bot reservation changed during recovery",
            );
          }
          throw new SokoBotRuntimeConflictError(
            "Pending decision processing outcome is ambiguous",
          );
        }, "Soko Bot approval recovery changed concurrently").catch(
          handleRefusal,
        );
        if (outcome.kind === "stale") throw stale();
        return { done: true as const, result: outcome.result };
      }
      recoveredEntityId = existingDelegation?.jobId ?? null;
    } else if (decision.toolName === "provide_job_input") {
      const proposal = provideJobInputSchema.parse(decision.proposal);
      const inputDb = networkUsesSharedSchema() ? prisma : scope.networkDb;
      const existingInput =
        scope.network === "preprod"
          ? await scope.networkDb.jobInput.findUnique({
              where: {
                eventId: proposal.eventId,
                event: decisionInputEvent(
                  proposal.jobId,
                  decision.workspaceId,
                  actingMemberOf(actionContext),
                ),
              },
              select: { id: true },
            })
          : await inputDb.jobInput.findUnique({
              where: { eventId: proposal.eventId },
              select: { id: true },
            });
      recoveredEntityId = existingInput?.id ?? null;
    }
    if (recoveredEntityId) {
      if (decision.toolName === "archive_task") {
        const receipt = await prisma.sokoBotToolCall.findUnique({
          where: { turnId_toolCallId: receiptKey },
          select: { id: true },
        });
        if (!receipt || !(await verifyTaskArchiveReceipt(prisma, receipt.id))) {
          throw new SokoBotRuntimeConflictError(
            "Archived task history could not be verified",
          );
        }
      }
      if (scope.network === "preprod") {
        const targetId = recoveredEntityId;
        const result = await serializableTransaction(async (tx) => {
          await networkStamp(provenance, tx);
          await requireResolverAccess(tx);
          if (existingDelegation) {
            const sameJob =
              existingDelegation.jobId === null
                ? PrismaRaw.sql`IS NULL`
                : PrismaRaw.sql`= ${existingDelegation.jobId}`;
            const sameOutcome =
              existingDelegation.outcome === null
                ? PrismaRaw.sql`IS NULL`
                : PrismaRaw.sql`= ${existingDelegation.outcome}`;
            const updated = await tx.$executeRaw`
              UPDATE ${sharedTable("soko_bot_delegation")} d
              SET "outcome" = ${"accepted"}, "error" = ${null}, "updatedAt" = ${new Date()}
              WHERE d."turnId" = ${receiptKey.turnId}::uuid AND d."toolCallId" = ${receiptKey.toolCallId}
                AND d.network = ${provenance.network} AND d."preprodGeneration" = ${provenance.expectedPreprodGeneration}
                AND (SELECT l."jobId" FROM ${scope.networkTable("soko_bot_delegation_job")} l
                     WHERE l."delegationId" = d.id AND l.network = d.network)
                  ${sameJob}
                AND d.outcome ${sameOutcome}
            `;
            if (updated !== 1) {
              throw new SokoBotRuntimeConflictError(
                "Soko Bot reservation changed during recovery",
              );
            }
          }
          if (externalDecision) await acknowledgeExternalReceipt(targetId, tx);
          return tx.sokoBotPendingDecision
            .update({
              where: { id: decision.id, status: "PROCESSING" },
              data: {
                status: "ACCEPTED",
                resolvedAt: new Date(),
                resolvedByUserId: decision.firstResolverUserId,
                resultingEntityId: targetId,
              },
            })
            .then(requireWrittenRow);
        }, "Soko Bot approval recovery changed concurrently").catch(
          handleRefusal,
        );
        return { done: true as const, result };
      }
      assertMainnetScope(scope);
      if (externalDecision) await acknowledgeExternalReceipt(recoveredEntityId);
      const resolve = () =>
        prisma.sokoBotPendingDecision.update({
          where: { id: decision.id },
          data: {
            status: "ACCEPTED",
            resolvedAt: new Date(),
            resolvedByUserId: decision.firstResolverUserId,
            resultingEntityId: recoveredEntityId,
          },
        });
      const recoveredDecision =
        decision.toolName === "hire_agent"
          ? (
              await prisma.$transaction([
                prisma.$queryRaw(lockDelegationJob(scope, recoveredEntityId)),
                prisma.$executeRaw`
              UPDATE ${sharedTable("soko_bot_delegation")}
              SET "outcome" = 'accepted',
                  "network" = COALESCE("network", ${provenance.network}),
                  "error" = NULL,
                  "updatedAt" = ${new Date()}
              WHERE "turnId" = ${decision.turnId}::uuid
                AND "toolCallId" = ${decisionToolCallId}
            `,
                prisma.$executeRaw(
                  delegationJobLink({
                    scope,
                    ...receiptKey,
                    jobId: recoveredEntityId,
                    existing: "keep",
                  }),
                ),
                resolve(),
              ])
            )[3]
          : (
              await prisma.$transaction([
                prisma.sokoBotDelegation.updateMany({
                  where: {
                    turnId: decision.turnId,
                    toolCallId: decisionToolCallId,
                  },
                  data: { outcome: "accepted", error: null },
                }),
                resolve(),
              ])
            )[1];
      return { done: true as const, result: await recoveredDecision };
    }
    const taskTarget = [
      "create_task",
      "update_task",
      "archive_task",
      "assign_task",
    ].includes(decision.toolName);
    const safelyRetryableJobReservation =
      (decision.toolName === "hire_agent" ||
        decision.toolName === "provide_job_input") &&
      (!existingDelegation || existingDelegation.outcome === "failed");
    if ((taskTarget && !existingDelegation) || safelyRetryableJobReservation) {
      resumeProcessing = true;
      retryMarker = existingDelegation?.error ?? null;
    } else {
      throw new SokoBotRuntimeConflictError(
        "Pending decision processing outcome is ambiguous",
      );
    }
  }

  if (
    !isSokoBotDecisionTargetAllowed(
      decision.toolName,
      decision.turn.capabilityNames,
    )
  ) {
    throw new SokoBotRuntimeAuthorizationError(
      "Decision target was not granted for its turn",
    );
  }

  if (preprodSeller) {
    try {
      await requireSellerAccess(prisma);
      requireRequestNetwork();
    } catch (error) {
      if (!ownerConfirmed) await expireStaleDecision(decision.id);
      else await handleRefusal(error);
      throw error;
    }
  }

  // A fresh hire books a Mainnet Job. A confirming request must be able to use that Network too.
  if (!preprodSeller && decision.toolName === "hire_agent" && requestScope)
    requireMainnetMasumiPayment(requestScope);

  if (!resumeProcessing) {
    const claimed = await prisma.sokoBotPendingDecision.updateMany({
      where: { id: decision.id, status: "PENDING" },
      data: { status: "PROCESSING", resolvedByUserId: resolverUserId },
    });
    if (claimed.count === 0) {
      throw new SokoBotRuntimeConflictError(
        "Pending decision was already resolved",
      );
    }
  }
  return {
    done: false as const,
    resolverUserId,
    decisionId,
    accepted,
    ownerConfirmed,
    decision,
    actingUserId,
    decisionToolCallId,
    externalDecision,
    actionContext,
    receiptKey,
    receiptIdentity,
    acknowledgeExternalReceipt,
    resumeProcessing,
    retryMarker,
    requireSellerAccess: preprodSeller ? requireSellerAccess : undefined,
  };
}
