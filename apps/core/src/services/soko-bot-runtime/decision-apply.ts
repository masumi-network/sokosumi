import type { Prisma } from "@sokosumi/database";
import { AgentJobStatus } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { createAgentClient } from "@sokosumi/masumi";
import { sokoBotProvideJobInputSchema as provideJobInputSchema } from "@sokosumi/soko-bot";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { v7 as uuidv7 } from "uuid";
import { createAgentJobForUser } from "@/helpers/job";
import { networkStamp, readPreprodControl } from "@/helpers/preprod-control";
import { requireWrittenRow } from "@/helpers/prisma";
import { jsonInput } from "@/helpers/prisma-json";
import {
  delegationJobLink,
  lockDelegationJob,
  readDelegationReservation,
} from "@/helpers/soko-bot-delegation-job";
import { sokoBotForTurnMember } from "@/helpers/soko-bot-turn-authority";
import { sokoBotWorkspaceAccessWhere } from "@/helpers/soko-bot-workspace-access";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { requireDailyCredits } from "@/lib/soko-bot/daily-credit-cap";
import {
  decisionProposalTargets,
  parseHireAgentInput,
} from "@/lib/soko-bot/decision-proposal";
import {
  DetachedNetworkRefusal,
  requireDetachedTurnProvenance,
  turnProvenance,
} from "@/lib/soko-bot/detached-network";
import { deriveDelegationAuthority } from "@/lib/soko-bot/owner-authority";
import { criteriaForConfirmedSokoBotAction } from "@/services/soko-bot-outcome.service";
import {
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeConflictError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { actingMemberOf } from "./acting-scope";
import {
  decisionInputEvent,
  expireStaleDecision,
  prepareDecision,
} from "./decision-claim";
import { type RuntimeOperations } from "./operations";
import {
  createSellerReservationMarker,
  matchesSellerReservation,
  persistedErrorDetail,
  type SellerReservationMarker,
  serializeSellerReservationMarker,
} from "./seller-recovery";

export async function applyDecision(
  runtime: RuntimeOperations,
  context: Extract<
    Awaited<ReturnType<typeof prepareDecision>>,
    { done: false }
  >,
) {
  const {
    ownerConfirmed,
    decision,
    actingUserId,
    decisionToolCallId,
    externalDecision,
    actionContext,
    receiptKey,
    receiptIdentity,
    acknowledgeExternalReceipt,
  } = context;

  const requireSellerAccess = context.requireSellerAccess;
  const sellerNetwork = requireSellerAccess
    ? {
        network: actionContext.scope.network,
        preprodGeneration: decision.turn.preprodGeneration,
      }
    : undefined;
  let failureDisposition: "restore" | "retain" | "settled" = "restore";
  let sellerReservationMarker: SellerReservationMarker | null = null;
  let refusalUnrecorded = false;
  async function settlePreprodReservation(
    marker: SellerReservationMarker,
    outcome: "PENDING" | "EXPIRED" | "ambiguous",
    error: unknown,
    transaction: typeof serializableTransaction = serializableTransaction,
  ) {
    await transaction(async (tx) => {
      const result = await tx.sokoBotDelegation.updateMany({
        where: {
          ...receiptKey,
          ...sellerNetwork,
          outcome: "processing",
          error: serializeSellerReservationMarker(marker),
        },
        data: {
          outcome: outcome === "ambiguous" ? "ambiguous" : "failed",
          error: serializeSellerReservationMarker(marker, error),
        },
      });
      if (result.count !== 1)
        throw new SokoBotRuntimeConflictError(
          "Seller reservation changed during response",
        );
      if (outcome !== "ambiguous") {
        await tx.sokoBotToolCall.updateMany({
          where: {
            ...receiptKey,
            disposition: "UNKNOWN",
          },
          data: {
            status: "FAILED",
            disposition: "REJECTED",
            verification: "NONE",
          },
        });
        await tx.sokoBotPendingDecision.updateMany({
          where: { id: decision.id, status: "PROCESSING" },
          data:
            outcome === "EXPIRED"
              ? { status: "EXPIRED", resolvedAt: new Date() }
              : { status: "PENDING", resolvedByUserId: null },
        });
      }
    }, "Seller reservation changed during response");
    failureDisposition = "settled";
  }
  async function requireAccessAtDispatch(marker: SellerReservationMarker) {
    if (!requireSellerAccess) return;
    try {
      // The last access decision takes its own snapshot, after the
      // reservation commits. A change committed later is not seen.
      await serializableTransaction(
        requireSellerAccess,
        "Seller reservation changed during approval",
      );
    } catch (error) {
      // The seller was not called, so the refusal is recorded before
      // it is answered: three transactions at most, whatever fails.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await settlePreprodReservation(
            marker,
            error instanceof DetachedNetworkRefusal && error.final
              ? "EXPIRED"
              : "PENDING",
            error,
            (settle) =>
              prisma.$transaction(settle, {
                isolationLevel: "Serializable",
              }),
          );
          break;
        } catch (unsettled) {
          if (unsettled instanceof SokoBotRuntimeConflictError) throw unsettled;
          if (attempt === 3) {
            refusalUnrecorded = true;
            throw new SokoBotRuntimeConflictError(
              "Pending decision processing outcome is ambiguous",
            );
          }
        }
      }
      throw error;
    }
  }
  const reserveExternalReceipt = async (tx: Prisma.TransactionClient) => {
    await runtime.requireMutationAuthority(
      tx,
      actionContext,
      ownerConfirmed,
      undefined,
      decision.toolName === "hire_agent" ||
        decision.toolName === "provide_job_input"
        ? decisionProposalTargets(decision.toolName, decision.proposal)
        : {},
    );
    const receipt = await tx.sokoBotToolCall.findUnique({
      where: { turnId_toolCallId: receiptKey },
    });
    if (receipt && receipt.disposition !== "REJECTED") {
      failureDisposition = "retain";
      throw new SokoBotRuntimeConflictError(
        "External decision outcome requires reconciliation before retrying",
      );
    }
    if (receipt) {
      requireWrittenRow(
        await tx.sokoBotToolCall.update({
          where: { id: receipt.id, disposition: "REJECTED" },
          data: {
            status: "PENDING",
            disposition: "UNKNOWN",
            verification: "NONE",
            committedAt: null,
          },
        }),
      );
    } else {
      await tx.sokoBotToolCall.create({
        data: {
          ...receiptIdentity,
          disposition: "UNKNOWN",
          verification: "NONE",
        },
      });
    }
  };
  try {
    const activeBot = await sokoBotForTurnMember(actionContext.turn, "running");
    const workspace = await prisma.workspace.findFirst({
      where: sokoBotWorkspaceAccessWhere(actingUserId, decision.workspaceId),
      select: { id: true, organizationId: true },
    });
    if (!activeBot) {
      throw new SokoBotRuntimeAuthorizationError(
        "Soko Bot is paused or unavailable",
      );
    }
    if (!workspace) {
      throw new SokoBotRuntimeAuthorizationError(
        "Workspace access is no longer available",
      );
    }

    const proposal = decision.proposal as Record<string, unknown>;
    if (ownerConfirmed && decision.intentId) {
      await prisma.sokoBotIntent.update({
        where: { id: decision.intentId },
        data: {
          acceptanceCriteria: criteriaForConfirmedSokoBotAction(
            decision.toolName,
            proposal,
          ),
        },
      });
    }
    let resultingEntityId: string | null = null;
    if (decision.toolName === "hire_agent") {
      const { followUp, followUpAllows, ...hire } =
        parseHireAgentInput(proposal);
      const scope = actionContext.scope;
      const existingDelegation = await readDelegationReservation(
        scope,
        receiptKey,
        "replay",
      );
      if (
        existingDelegation?.network != null &&
        existingDelegation.network !== scope.network
      ) {
        throw new DetachedNetworkRefusal(
          CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
        );
      }
      if (sellerNetwork) {
        if (existingDelegation)
          requireDetachedTurnProvenance(
            actionContext.provenance,
            existingDelegation,
          );
        if (
          (context.resumeProcessing &&
            context.retryMarker !== (existingDelegation?.error ?? null)) ||
          (existingDelegation?.outcome === "failed" &&
            !existingDelegation.jobId &&
            !matchesSellerReservation(
              existingDelegation.error,
              "hire_agent",
              decision.proposal,
            ))
        ) {
          failureDisposition = "retain";
          throw new SokoBotRuntimeConflictError(
            "Agent hire reservation changed before retry",
          );
        }
      }
      if (existingDelegation?.jobId) {
        if (sellerNetwork) {
          failureDisposition = "retain";
          const recovered = await prepareDecision(
            runtime,
            context.resolverUserId,
            decision.id,
            true,
            ownerConfirmed,
          );
          if (!recovered.done)
            throw new SokoBotRuntimeConflictError(
              "Agent hire reservation changed during recovery",
            );
          return recovered.result;
        }
        await acknowledgeExternalReceipt(existingDelegation.jobId);
        return prisma.sokoBotPendingDecision.update({
          where: { id: decision.id },
          data: {
            status: "ACCEPTED",
            resolvedAt: new Date(),
            resolvedByUserId: decision.firstResolverUserId,
            resultingEntityId: existingDelegation.jobId,
          },
        });
      }
      if (existingDelegation && existingDelegation.outcome !== "failed") {
        failureDisposition = "retain";
        throw new SokoBotRuntimeConflictError(
          "Agent hire is already processing",
        );
      }
      // The owner's daily limit, before the seller starts and again with the
      // debit. Preprod hires charge no credits.
      const requireWithinLimit = async (
        tx: Prisma.TransactionClient,
        cents: bigint,
      ) => {
        if (scope.network === "mainnet")
          await requireDailyCredits(tx, decision.sokoBotId, cents);
      };
      const job = await createAgentJobForUser({
        scope,
        expectedPreprodGeneration:
          actionContext.provenance.expectedPreprodGeneration,
        owner: {
          ownerId: actingUserId,
          organizationId: workspace.organizationId,
          workspaceId: decision.workspaceId,
        },
        creator: { kind: "soko_bot", sokoBotId: decision.sokoBotId },
        agentInput: hire,
        // A bot's Project pays (ADR 0067), whatever Project the hire names; a
        // bot without one leaves the Job's own Project to pay.
        creditProjectId: activeBot.projectId ?? undefined,
        authorize: requireWithinLimit,
        beforeSellerStart: async (cents) => {
          sellerReservationMarker = createSellerReservationMarker(
            "hire_agent",
            decision.proposal,
          );
          const marker = serializeSellerReservationMarker(
            sellerReservationMarker,
          );
          await serializableTransaction(async (tx) => {
            // Same bot-row-first order as administrator PAUSE. Whichever
            // transaction wins determines whether seller dispatch may start.
            await tx.$queryRaw`
                SELECT "id"
                FROM ${sharedTable("soko_bot")}
                WHERE "id" = ${decision.sokoBotId}::uuid
                FOR UPDATE
              `;
            const stamp = requireSellerAccess
              ? await networkStamp(turnProvenance(decision.turn), tx)
              : undefined;
            if (requireSellerAccess) {
              await requireSellerAccess(tx);
              const claimed = await tx.sokoBotPendingDecision.findUnique({
                where: { id: decision.id, status: "PROCESSING" },
                select: { id: true },
              });
              if (!claimed)
                throw new SokoBotRuntimeConflictError(
                  "Agent hire is no longer processing",
                );
            }
            const activeBot = await sokoBotForTurnMember(
              actionContext.turn,
              "running",
              tx,
            );
            if (!activeBot) {
              throw new SokoBotRuntimeAuthorizationError(
                "Soko Bot is paused or unavailable",
              );
            }
            await requireWithinLimit(tx, cents);
            await reserveExternalReceipt(tx);
            const delegationAuthority =
              followUp !== undefined || followUpAllows
                ? await deriveDelegationAuthority(
                    {
                      id: actionContext.turn.id,
                      sokoBotId: actionContext.turn.sokoBotId,
                      workspaceId: actionContext.turn.workspaceId,
                      versionId: actionContext.turn.versionId,
                      source: actionContext.turn.source,
                      parentTurnId: actionContext.turn.parentTurnId ?? null,
                      askedByUserId: actionContext.turn.askedByUserId ?? null,
                      requestedByUserId: actionContext.turn.requestedByUserId,
                      actingUserId: actionContext.turn.actingUserId,
                      chainDepth: actionContext.turn.chainDepth,
                      botProjectId:
                        activeBot.projectId ??
                        actionContext.turn.botProjectId ??
                        null,
                    },
                    { followUpAllows },
                    tx,
                  )
                : undefined;
            if (existingDelegation?.outcome === "failed") {
              const reserved = await tx.sokoBotDelegation.updateMany({
                where: {
                  turnId: decision.turnId,
                  toolCallId: decisionToolCallId,
                  outcome: "failed",
                  error: existingDelegation.error ?? null,
                  ...(sellerNetwork ?? {
                    OR: [{ network: scope.network }, { network: null }],
                  }),
                },
                data: {
                  outcome: "processing",
                  error: marker,
                  ...(delegationAuthority
                    ? { authority: jsonInput(delegationAuthority) }
                    : {}),
                },
              });
              if (reserved.count !== 1) {
                const current = await tx.sokoBotDelegation.findUnique({
                  where: { turnId_toolCallId: receiptKey },
                  select: { network: true },
                });
                if (
                  current?.network != null &&
                  current.network !== scope.network
                ) {
                  throw new DetachedNetworkRefusal(
                    CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
                  );
                }
                failureDisposition = "retain";
                throw new SokoBotRuntimeConflictError(
                  "Agent hire retry was already reserved",
                );
              }
            } else {
              await tx.sokoBotDelegation.create({
                data: {
                  ...(stamp ??
                    (await networkStamp(actionContext.provenance, tx))),
                  turnId: decision.turnId,
                  toolCallId: decisionToolCallId,
                  kind: "JOB",
                  action: "hire_agent",
                  outcome: "processing",
                  error: marker,
                  ...(followUp !== undefined ? { followUp } : {}),
                  ...(followUpAllows ? { followUpAllows } : {}),
                  ...(delegationAuthority
                    ? { authority: jsonInput(delegationAuthority) }
                    : {}),
                },
              });
            }
          }, "Soko Bot hire reservation collided with administrator control");
          // Reservation is durable. Never return this decision to PENDING
          // after crossing into seller-side execution: a retry could create
          // and charge a second Job if the first response was lost.
          failureDisposition = "retain";
          await requireAccessAtDispatch(sellerReservationMarker);
        },
        afterSellerStartFailure: async (failure) => {
          const marker = sellerReservationMarker;
          if (sellerNetwork && marker) {
            await settlePreprodReservation(
              marker,
              failure.kind === "unreachable" ? "PENDING" : "ambiguous",
              new Error(failure.message),
            );
            return;
          }
          await prisma.sokoBotDelegation.update({
            where: {
              turnId_toolCallId: {
                turnId: decision.turnId,
                toolCallId: decisionToolCallId,
              },
            },
            data: {
              outcome: failure.kind === "unreachable" ? "failed" : "ambiguous",
              error: marker
                ? serializeSellerReservationMarker(
                    marker,
                    new Error(failure.message),
                  )
                : persistedErrorDetail(new Error(failure.message)),
            },
          });
          // Explicit pre-acceptance rejection is safe to retry. Unknown or
          // invalid-success outcomes may already have seller work running.
          failureDisposition =
            failure.kind === "unreachable" ? "restore" : "retain";
          if (failure.kind === "unreachable")
            await prisma.sokoBotToolCall.updateMany({
              where: { ...receiptKey, disposition: "UNKNOWN" },
              data: {
                status: "FAILED",
                disposition: "REJECTED",
                verification: "NONE",
              },
            });
        },
        afterLocalJobCreate: async (job, tx) => {
          const marker = sellerReservationMarker;
          if (!marker) {
            throw new SokoBotRuntimeConflictError(
              "Agent hire reservation is missing",
            );
          }
          if (requireSellerAccess) await requireSellerAccess(tx);
          const attached = sellerNetwork
            ? (
                await tx.sokoBotDelegation.updateMany({
                  where: {
                    ...receiptKey,
                    ...sellerNetwork,
                    outcome: "processing",
                    error: serializeSellerReservationMarker(marker),
                  },
                  data: { outcome: "accepted", error: null },
                })
              ).count
            : await tx.$executeRaw`
            UPDATE ${sharedTable("soko_bot_delegation")}
            SET "outcome" = 'accepted',
                "network" = COALESCE("network", ${actionContext.provenance.network}),
                "error" = NULL,
                "updatedAt" = ${new Date()}
            WHERE "turnId" = ${decision.turnId}::uuid
              AND "toolCallId" = ${decisionToolCallId}
              AND "outcome" = 'processing'
              AND "error" = ${serializeSellerReservationMarker(marker)}
          `;
          if (attached !== 1) {
            throw new SokoBotRuntimeConflictError(
              "Agent hire reservation changed before local commit",
            );
          }
          const linked = await tx.$executeRaw(
            delegationJobLink({
              scope: actionContext.scope,
              turnId: decision.turnId,
              toolCallId: decisionToolCallId,
              jobId: job.id,
              existing: "refuse",
            }),
          );
          if (linked !== 1) {
            throw new SokoBotRuntimeConflictError(
              "Agent hire reservation changed before local commit",
            );
          }
          await acknowledgeExternalReceipt(job.id, tx);
        },
      });
      resultingEntityId = job.id;
    } else if (decision.toolName === "provide_job_input") {
      const input = provideJobInputSchema.parse(proposal);
      const inputDb = networkUsesSharedSchema()
        ? prisma
        : actionContext.scope.networkDb;
      const durableInput = await inputDb.jobInput.findUnique({
        where: { eventId: input.eventId },
        select: { id: true },
      });
      if (durableInput) {
        if (sellerNetwork) {
          // The claim reads it again for this member, Workspace and Job.
          const recovered = await prepareDecision(
            runtime,
            context.resolverUserId,
            decision.id,
            true,
            ownerConfirmed,
          );
          if (!recovered.done)
            throw new SokoBotRuntimeConflictError(
              "Job no longer awaits this input",
            );
          return recovered.result;
        }
        resultingEntityId = durableInput.id;
      } else {
        const event = await inputDb.jobEvent.findFirst({
          where: {
            id: input.eventId,
            jobId: input.jobId,
            status: AgentJobStatus.AWAITING_INPUT,
            // Job writes belong to the Owner (ADR 0057): never nobody.
            job: {
              ownerId: actingMemberOf({ turn: { actingUserId } }),
              workspaceId: decision.workspaceId,
            },
          },
          include: {
            input: true,
            job: {
              include: { agent: { include: { metadataOverride: true } } },
            },
          },
        });
        if (!event || event.input || !event.inputSchema) {
          throw new SokoBotRuntimeConflictError(
            "Job no longer awaits this input",
          );
        }
        const attempt = sellerNetwork
          ? await readDelegationReservation(
              actionContext.scope,
              receiptKey,
              "replay",
            )
          : null;
        if (attempt)
          requireDetachedTurnProvenance(actionContext.provenance, attempt);
        if (
          sellerNetwork &&
          ((context.resumeProcessing &&
            context.retryMarker !== (attempt?.error ?? null)) ||
            (attempt?.outcome === "failed" &&
              !matchesSellerReservation(
                attempt.error,
                "provide_job_input",
                decision.proposal,
              )))
        ) {
          failureDisposition = "retain";
          throw new SokoBotRuntimeConflictError(
            "Agent Job input retry was already reserved",
          );
        }
        const existingDelegation = sellerNetwork
          ? attempt
          : await prisma.sokoBotDelegation.findUnique({
              where: {
                turnId_toolCallId: {
                  turnId: decision.turnId,
                  toolCallId: decisionToolCallId,
                },
              },
              select: { outcome: true, error: true },
            });
        if (existingDelegation && existingDelegation.outcome !== "failed") {
          failureDisposition = "retain";
          throw new SokoBotRuntimeConflictError(
            "Agent Job input is already processing",
          );
        }
        sellerReservationMarker = createSellerReservationMarker(
          "provide_job_input",
          decision.proposal,
        );
        const marker = serializeSellerReservationMarker(
          sellerReservationMarker,
        );
        await serializableTransaction(async (tx) => {
          await tx.$queryRaw`
              SELECT "id"
              FROM ${sharedTable("soko_bot")}
              WHERE "id" = ${decision.sokoBotId}::uuid
              FOR UPDATE
            `;
          const activeBot = await sokoBotForTurnMember(
            actionContext.turn,
            "running",
            tx,
          );
          if (!activeBot) {
            throw new SokoBotRuntimeAuthorizationError(
              "Soko Bot is paused or unavailable",
            );
          }
          await reserveExternalReceipt(tx);
          const scope = actionContext.scope;
          const stamp = requireSellerAccess
            ? await networkStamp(turnProvenance(decision.turn), tx)
            : undefined;
          if (requireSellerAccess) {
            await requireSellerAccess(tx);
            const claimed = await tx.sokoBotPendingDecision.findUnique({
              where: { id: decision.id, status: "PROCESSING" },
              select: { id: true },
            });
            if (!claimed)
              throw new SokoBotRuntimeConflictError(
                "Agent Job input is no longer processing",
              );
          }
          if (existingDelegation?.outcome === "failed") {
            if (sellerNetwork) {
              // A retry holds its Job and finds its link, as the first reservation does.
              const [linked] = await tx.$queryRaw<{ id: string }[]>`
                SELECT j."id"
                FROM ${scope.networkTable("Job")} j
                JOIN ${scope.networkTable("soko_bot_delegation_job")} l ON l."jobId" = j."id"
                JOIN ${sharedTable("soko_bot_delegation")} d ON d."id" = l."delegationId"
                WHERE j."id" = ${event.job.id}
                  AND d."turnId" = ${decision.turnId}::uuid
                  AND d."toolCallId" = ${decisionToolCallId}
                FOR KEY SHARE OF j
              `;
              if (!linked)
                throw new SokoBotRuntimeConflictError(
                  "Job no longer awaits this input",
                );
            }
            const reserved = await tx.sokoBotDelegation.updateMany({
              where: {
                turnId: decision.turnId,
                toolCallId: decisionToolCallId,
                outcome: "failed",
                error: existingDelegation.error ?? null,
                ...sellerNetwork,
              },
              data: { outcome: "processing", error: marker },
            });
            if (reserved.count !== 1) {
              failureDisposition = "retain";
              throw new SokoBotRuntimeConflictError(
                "Agent Job input retry was already reserved",
              );
            }
          } else {
            const reservationStamp =
              stamp ?? (await networkStamp(actionContext.provenance, tx));
            // Preserve the key-share lock previously acquired by the reservation's Job FK.
            await tx.$queryRaw(lockDelegationJob(scope, event.job.id));
            await tx.sokoBotDelegation.create({
              data: {
                ...reservationStamp,
                turnId: decision.turnId,
                toolCallId: decisionToolCallId,
                kind: "JOB",
                action: "provide_job_input",
                outcome: "processing",
                error: marker,
              },
            });
            const linked = await tx.$executeRaw(
              delegationJobLink({
                scope: actionContext.scope,
                turnId: decision.turnId,
                toolCallId: decisionToolCallId,
                jobId: event.job.id,
                existing: "refuse",
              }),
            );
            if (linked !== 1) {
              throw new SokoBotRuntimeConflictError(
                "Agent Job input reservation changed before local commit",
              );
            }
          }
        }, "Soko Bot input reservation collided with administrator control");
        // provide_input has no idempotency key. Only explicit rejection may
        // reopen the decision; every other failure remains durably fenced.
        failureDisposition = "retain";
        await requireAccessAtDispatch(sellerReservationMarker);
        const result = await createAgentClient().provideJobInput(
          {
            id: event.job.agent.id,
            name: event.job.agent.name,
            blockchainIdentifier:
              event.job.agentBlockchainIdentifier ??
              event.job.agent.blockchainIdentifier,
            apiBaseUrl:
              event.job.agentApiBaseUrl ?? event.job.agent.apiBaseUrl ?? "",
          },
          event.job.agentJobId,
          event.inputSchema,
          input.inputData,
        );
        if (result.isErr()) {
          if (sellerNetwork) {
            await settlePreprodReservation(
              sellerReservationMarker,
              result.error.kind === "unreachable" ? "PENDING" : "ambiguous",
              new Error(result.error.message),
            );
            throw new SokoBotRuntimeValidationError(result.error.message);
          }
          await prisma.sokoBotDelegation.update({
            where: {
              turnId_toolCallId: {
                turnId: decision.turnId,
                toolCallId: decisionToolCallId,
              },
            },
            data: {
              outcome:
                result.error.kind === "unreachable" ? "failed" : "ambiguous",
              error: serializeSellerReservationMarker(
                sellerReservationMarker,
                new Error(result.error.message),
              ),
            },
          });
          failureDisposition =
            result.error.kind === "unreachable" ? "restore" : "retain";
          if (result.error.kind === "unreachable")
            await prisma.sokoBotToolCall.updateMany({
              where: { ...receiptKey, disposition: "UNKNOWN" },
              data: {
                status: "FAILED",
                disposition: "REJECTED",
                verification: "NONE",
              },
            });
          throw new SokoBotRuntimeValidationError(result.error.message);
        }
        if (sellerNetwork && requireSellerAccess) {
          const scope = actionContext.scope;
          const owned = decisionInputEvent(
            input.jobId,
            decision.workspaceId,
            actingMemberOf(actionContext),
          );
          // The input, its reservation, receipt and decision commit together
          // in the generation the request was sent in.
          return await serializableTransaction(async (tx) => {
            await networkStamp(turnProvenance(decision.turn), tx);
            await requireSellerAccess(tx);
            const accepted = await tx.sokoBotDelegation.updateMany({
              where: {
                ...receiptKey,
                ...sellerNetwork,
                outcome: "processing",
                error: marker,
              },
              data: { outcome: "accepted", error: null },
            });
            if (accepted.count !== 1)
              throw new SokoBotRuntimeConflictError(
                "Agent Job input reservation changed before local commit",
              );
            const [row] = await tx.$queryRaw<{ id: string }[]>`
              WITH event AS (
                SELECT e.id FROM ${scope.networkTable("jobEvent")} e
                JOIN ${scope.networkTable("Job")} j ON j.id = e."jobId"
                WHERE e.id = ${input.eventId} AND j.id = ${owned.jobId}
                  AND j."ownerId" = ${owned.job.ownerId} AND j."workspaceId" = ${owned.job.workspaceId}::uuid
              ), written AS (
                INSERT INTO ${scope.networkTable("jobInput")}
                  ("id", "updatedAt", "eventId", "input", "inputHash", "signature")
                SELECT ${uuidv7()}, now(), event.id, ${JSON.stringify(input.inputData)}, ${result.value.input_hash}, ${result.value.signature}
                FROM event ON CONFLICT ("eventId") DO NOTHING RETURNING id
              )
              SELECT id FROM written UNION ALL
              SELECT i.id FROM ${scope.networkTable("jobInput")} i JOIN event ON event.id = i."eventId"
            `;
            if (!row)
              throw new SokoBotRuntimeConflictError(
                "Job no longer awaits this input",
              );
            await acknowledgeExternalReceipt(row.id, tx);
            if (decision.intentId)
              await tx.sokoBotIntent.update({
                where: { id: decision.intentId },
                data: { state: "IN_PROGRESS", evidenceIds: [row.id] },
              });
            const settled = await tx.sokoBotPendingDecision.updateMany({
              where: { id: decision.id, status: "PROCESSING" },
              data: {
                status: "ACCEPTED",
                resolvedAt: new Date(),
                resolvedByUserId: decision.firstResolverUserId,
                resultingEntityId: row.id,
              },
            });
            if (settled.count !== 1)
              throw new SokoBotRuntimeConflictError(
                "Pending decision was already resolved",
              );
            return tx.sokoBotPendingDecision.findUniqueOrThrow({
              where: { id: decision.id },
            });
          }, "Agent Job input reservation changed before local commit");
        }
        try {
          const jobInput = await inputDb.jobInput.create({
            data: {
              eventId: event.id,
              input: JSON.stringify(input.inputData),
              inputHash: result.value.input_hash,
              signature: result.value.signature,
            },
          });
          resultingEntityId = jobInput.id;
        } catch (error) {
          const recoveredInput = await inputDb.jobInput.findUnique({
            where: { eventId: event.id },
            select: { id: true },
          });
          if (recoveredInput) {
            resultingEntityId = recoveredInput.id;
          } else {
            await prisma.sokoBotDelegation.update({
              where: {
                turnId_toolCallId: {
                  turnId: decision.turnId,
                  toolCallId: decisionToolCallId,
                },
              },
              data: {
                outcome: "ambiguous",
                error: serializeSellerReservationMarker(
                  sellerReservationMarker,
                  error,
                ),
              },
            });
            throw error;
          }
        }
        await prisma.sokoBotDelegation.update({
          where: {
            turnId_toolCallId: {
              turnId: decision.turnId,
              toolCallId: decisionToolCallId,
            },
          },
          data: { outcome: "accepted", error: null },
        });
      }
    } else if (decision.toolName === "create_task") {
      const task = await runtime.createTask(
        actionContext,
        proposal,
        `decision:${decision.id}`,
        true,
      );
      resultingEntityId = task.id;
    } else if (
      decision.toolName === "update_task" ||
      decision.toolName === "archive_task"
    ) {
      const updated = await runtime.mutateTask(
        actionContext,
        proposal,
        `decision:${decision.id}`,
        { capability: decision.toolName, approved: true },
      );
      // An approved call skips the gate that asks for approval.
      if ("approvalRequired" in updated)
        throw new SokoBotRuntimeConflictError(
          "An approved Task change asked for approval again",
        );
      resultingEntityId = updated.id;
    } else if (decision.toolName === "assign_task") {
      const updated = await runtime.assignTask(
        actionContext,
        proposal,
        `decision:${decision.id}`,
        true,
      );
      resultingEntityId = updated.id;
    }

    if (externalDecision && resultingEntityId && !sellerNetwork)
      await acknowledgeExternalReceipt(resultingEntityId);
    if (decision.intentId)
      await prisma.sokoBotIntent.update({
        where: { id: decision.intentId },
        data: {
          state: "IN_PROGRESS",
          evidenceIds: resultingEntityId ? [resultingEntityId] : [],
        },
      });
    return await prisma.sokoBotPendingDecision.update({
      where: { id: decision.id },
      data: {
        status: "ACCEPTED",
        resolvedAt: new Date(),
        resolvedByUserId: decision.firstResolverUserId,
        resultingEntityId,
      },
    });
  } catch (error) {
    const final = error instanceof DetachedNetworkRefusal && error.final;
    if (sellerNetwork && failureDisposition === "restore") {
      const conflict = error instanceof HTTPException && error.status === 409;
      if (final || conflict || !context.resumeProcessing) {
        // A concurrent approval may have reserved this hire since the preflight.
        await serializableTransaction(async (tx) => {
          const control =
            conflict && !final ? await readPreprodControl(tx) : undefined;
          const expired =
            final ||
            (control &&
              control.state !== "unavailable" &&
              control.generation !== sellerNetwork.preprodGeneration);
          if (!expired && context.resumeProcessing) return;
          await tx.sokoBotPendingDecision.updateMany({
            where: {
              id: decision.id,
              status: "PROCESSING",
              turn: {
                delegations: {
                  none: { ...receiptKey, outcome: { not: "failed" } },
                },
              },
            },
            data: expired
              ? { status: "EXPIRED", resolvedAt: new Date() }
              : { status: "PENDING", resolvedByUserId: null },
          });
        }, "Agent hire reservation changed during approval");
      }
    } else if (final && !sellerNetwork) {
      await expireStaleDecision(decision.id);
    } else if (
      failureDisposition === "restore" &&
      (!(error instanceof DetachedNetworkRefusal) || !context.resumeProcessing)
    ) {
      await prisma.sokoBotPendingDecision.updateMany({
        where: { id: decision.id, status: "PROCESSING" },
        data: { status: "PENDING", resolvedByUserId: null },
      });
    } else if (
      failureDisposition === "retain" &&
      (!sellerNetwork || sellerReservationMarker)
    ) {
      const marked = prisma.sokoBotDelegation.updateMany({
        where: {
          turnId: decision.turnId,
          toolCallId: decisionToolCallId,
          outcome: "processing",
          ...(sellerNetwork && sellerReservationMarker
            ? {
                ...sellerNetwork,
                error: serializeSellerReservationMarker(
                  sellerReservationMarker,
                ),
              }
            : {}),
        },
        data: {
          outcome: "ambiguous",
          // The text of a database failure is no contract: the hire's debit
          // write fails as Prisma's P2010 from raw SQL where its nested create
          // failed as P2039. Either rolls back and keeps the replay fenced.
          error: sellerReservationMarker
            ? serializeSellerReservationMarker(sellerReservationMarker, error)
            : persistedErrorDetail(error),
        },
      });
      // An unrecorded refusal keeps its answer when this write fails too: the
      // reservation still processing fences the replay.
      await (refusalUnrecorded ? marked.catch(() => undefined) : marked);
    }
    throw error;
  }
}
