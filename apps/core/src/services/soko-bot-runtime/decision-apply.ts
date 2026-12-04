import type { Prisma } from "@sokosumi/database";
import { AgentJobStatus } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { createAgentClient } from "@sokosumi/masumi";
import { sokoBotProvideJobInputSchema as provideJobInputSchema } from "@sokosumi/soko-bot";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { createAgentJobForUser } from "@/helpers/job";
import { networkStamp, readPreprodControl } from "@/helpers/preprod-control";
import { jsonInput } from "@/helpers/prisma-json";
import {
  delegationJobLink,
  lockDelegationJob,
  readDelegationReservation,
} from "@/helpers/soko-bot-delegation-job";
import { sokoBotForTurnMember } from "@/helpers/soko-bot-turn-authority";
import { sokoBotWorkspaceAccessWhere } from "@/helpers/soko-bot-workspace-access";
import {
  createNetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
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
import { expireStaleDecision, prepareDecision } from "./decision-claim";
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

  const requireHireAccess = context.requireHireAccess;
  const hireNetwork = requireHireAccess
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
          ...hireNetwork,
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
          "Agent hire reservation changed during seller response",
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
    }, "Agent hire reservation changed during seller response");
    failureDisposition = "settled";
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
      await tx.sokoBotToolCall.update({
        where: { id: receipt.id, disposition: "REJECTED" },
        data: {
          status: "PENDING",
          disposition: "UNKNOWN",
          verification: "NONE",
          committedAt: null,
        },
      });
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
      if (hireNetwork) {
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
        if (hireNetwork) {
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
        beforeSellerStart: async () => {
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
            const stamp = requireHireAccess
              ? await networkStamp(turnProvenance(decision.turn), tx)
              : undefined;
            if (requireHireAccess) {
              await requireHireAccess(tx);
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
                  ...(hireNetwork ?? {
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
          if (requireHireAccess) {
            try {
              // The last access decision takes its own snapshot, after the
              // reservation commits. A change committed later is not seen.
              await serializableTransaction(
                requireHireAccess,
                "Agent hire reservation changed during approval",
              );
            } catch (error) {
              // The seller was not called, so the refusal is recorded before
              // it is answered: three transactions at most, whatever fails.
              for (let attempt = 1; ; attempt += 1) {
                try {
                  await settlePreprodReservation(
                    sellerReservationMarker,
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
                  if (unsettled instanceof SokoBotRuntimeConflictError)
                    throw unsettled;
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
        },
        afterSellerStartFailure: async (failure) => {
          const marker = sellerReservationMarker;
          if (hireNetwork && marker) {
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
          if (requireHireAccess) await requireHireAccess(tx);
          const attached = hireNetwork
            ? (
                await tx.sokoBotDelegation.updateMany({
                  where: {
                    ...receiptKey,
                    ...hireNetwork,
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
        const existingDelegation = await prisma.sokoBotDelegation.findUnique({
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
          if (existingDelegation?.outcome === "failed") {
            const reserved = await tx.sokoBotDelegation.updateMany({
              where: {
                turnId: decision.turnId,
                toolCallId: decisionToolCallId,
                outcome: "failed",
                error: existingDelegation.error ?? null,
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
            // shortcut: the input goes to a Mainnet Job; slice 30-4 passes the turn's Network
            const scope = createNetworkScope("mainnet");
            const stamp = await networkStamp(actionContext.provenance, tx);
            // Preserve the key-share lock previously acquired by the reservation's Job FK.
            await tx.$queryRaw(lockDelegationJob(scope, event.job.id));
            await tx.sokoBotDelegation.create({
              data: {
                ...stamp,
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
                scope,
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

    if (externalDecision && resultingEntityId && !hireNetwork)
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
    if (hireNetwork && failureDisposition === "restore") {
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
              control.generation !== hireNetwork.preprodGeneration);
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
    } else if (final && !hireNetwork) {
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
      (!hireNetwork || sellerReservationMarker)
    ) {
      const marked = prisma.sokoBotDelegation.updateMany({
        where: {
          turnId: decision.turnId,
          toolCallId: decisionToolCallId,
          outcome: "processing",
          ...(hireNetwork && sellerReservationMarker
            ? {
                ...hireNetwork,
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
