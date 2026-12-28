import {
  SOKO_BOT_SYSTEM_SCHEDULES,
  type SokoBotScenario,
  sokoBotSystemSchedulePrompt,
} from "@sokosumi/soko-bot";
import {
  delegationJobReadInclude,
  withDelegationJobIds,
} from "@/helpers/soko-bot-delegation-job";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { reportSokoBotReconciliationLeaseLoss } from "@/lib/soko-bot/reconciliation-lease";
import {
  SYSTEM_TURN_ROUTES,
  systemScheduleRoute,
} from "@/lib/soko-bot/system-routes";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { buildIngestDeltaMessageForBot } from "@/services/soko-bot-ingest.service";
import { simulateSokoBotTaskEvent } from "@/services/soko-bot-lab.service";
import { buildSystemBeatMessage } from "@/services/soko-bot-proactive.service";
import { checkedDreamPrompt } from "@/services/soko-bot-scheduled-beat.service";

/**
 * Starting and reading a behaviour scenario's turn, shared by the headless
 * lab (`scripts/soko-bot-lab.mts`) and the eval runner. `clientTurnId` must
 * start with `lab:`: that keeps the turn out of the owner's allowance and
 * lets a later Coworker event find the Tasks earlier scenarios made.
 */
export interface LabScenarioOwner {
  bot: { id: string; userId: string };
  workspaceId: string;
}

/** An eval lane may supply the frozen packet for a built-in schedule. */
export interface LabScenario extends SokoBotScenario {
  preparedSchedule?: "meeting-prep";
}

export const SETTLED_TURN_STATUSES = ["COMPLETED", "FAILED", "CANCELLED"];

async function reconciled(started: {
  turnId: string;
  reconciliationLeaseToken?: string | null;
}) {
  if (started.reconciliationLeaseToken) {
    await sokoBotControlPlane
      .reconcileTurn(
        started.turnId,
        undefined,
        started.reconciliationLeaseToken,
      )
      .catch((error) => {
        reportSokoBotReconciliationLeaseLoss(started.turnId, error);
      });
  }
  return started.turnId;
}

function labDreamPrompt(): string | null {
  const dream = SOKO_BOT_SYSTEM_SCHEDULES.find((s) => s.key === "dreaming");
  return dream ? sokoBotSystemSchedulePrompt(dream, false) : null;
}

export async function startLabScenarioTurn(
  scenario: LabScenario,
  owner: LabScenarioOwner,
  clientTurnId: string,
): Promise<string> {
  if (!clientTurnId.startsWith("lab:"))
    throw new Error("A scenario turn's client id starts with lab:");
  if (scenario.trigger?.kind === "ingest") {
    const bot = await prisma.sokoBot.findUniqueOrThrow({
      where: { id: owner.bot.id },
      select: {
        id: true,
        workspaceId: true,
        ingestTimezone: true,
        followWholeBoard: true,
        versionId: true,
      },
    });
    const beat = scenario.trigger.beat;
    const message =
      beat === "delta"
        ? await buildIngestDeltaMessageForBot(bot.id)
        : (
            await buildSystemBeatMessage({
              bot: {
                id: bot.id,
                userId: owner.bot.userId,
                workspaceId: bot.workspaceId,
                ingestTimezone: bot.ingestTimezone,
                followWholeBoard: bot.followWholeBoard,
                versionId: bot.versionId,
              },
              key: beat,
              prompt:
                // The dream as the schedule sends it, goal owners included.
                (beat === "dreaming"
                  ? (checkedDreamPrompt({ ...bot, userId: owner.bot.userId }) ??
                    labDreamPrompt())
                  : null) ??
                SOKO_BOT_SYSTEM_SCHEDULES.find((s) => s.key === beat)?.prompt ??
                "Daily stand-up.",
              now: new Date(),
            })
          ).message;
    return reconciled(
      await sokoBotControlPlane.startTurn({
        network: "mainnet",
        userId: owner.bot.userId,
        workspaceId: owner.workspaceId,
        clientTurnId,
        message,
        source: beat === "delta" ? "INGEST" : "SCHEDULE",
        // The route the cron grants, not a classifier guess from Core's own prompt.
        presetRoute:
          beat === "delta"
            ? SYSTEM_TURN_ROUTES["ingest:delta"]
            : systemScheduleRoute(beat),
      }),
    );
  }
  if (scenario.trigger?.kind === "task_event") {
    // Only ever a Task a lab turn created: falling back to the bot's newest
    // delegation posted fake Coworker events onto the owner's real work.
    const labTask = await prisma.sokoBotDelegation.findFirst({
      where: {
        action: "create_task",
        turn: {
          sokoBotId: owner.bot.id,
          clientTurnId: { startsWith: "lab:" },
        },
        task: { archivedAt: null },
      },
      orderBy: { createdAt: "desc" },
      select: { taskId: true },
    });
    if (!labTask?.taskId)
      throw new Error("No lab-created Task to simulate Coworker activity on");
    const simulated = await simulateSokoBotTaskEvent({
      userId: owner.bot.userId,
      workspaceId: owner.workspaceId,
      taskId: labTask.taskId,
      status: scenario.trigger.status,
      comment: scenario.trigger.comment,
    });
    return simulated.turnId;
  }
  const key = scenario.preparedSchedule;
  const schedule =
    key && SOKO_BOT_SYSTEM_SCHEDULES.find((entry) => entry.key === key);
  if (key && !schedule) throw new Error(`Missing system schedule: ${key}`);
  return reconciled(
    await sokoBotControlPlane.startTurn({
      network: "mainnet",
      userId: owner.bot.userId,
      workspaceId: owner.workspaceId,
      clientTurnId,
      message: schedule
        ? `${schedule.prompt}\n\n${scenario.prompt}`
        : scenario.prompt,
      ...(key
        ? {
            sokoBotId: owner.bot.id,
            source: "SCHEDULE",
            presetRoute: SYSTEM_TURN_ROUTES[key],
          }
        : {}),
    }),
  );
}

/** A finished turn as `evaluateScenario` reads it, with what it cost. */
export async function loadLabScenarioTurn(turnId: string) {
  const selectTurnProvenance = !networkUsesSharedSchema();
  const turn = await prisma.sokoBotTurn.findUniqueOrThrow({
    where: { id: turnId },
    select: {
      clientTurnId: true,
      status: true,
      route: true,
      userMessage: true,
      finalAnswer: true,
      durationMs: true,
      costUsdMicros: true,
      errorKind: true,
      errorDetail: true,
      ...(selectTurnProvenance
        ? { id: true, network: true, workspaceId: true }
        : {}),
      toolCalls: {
        orderBy: { createdAt: "asc" },
        select: {
          ...(selectTurnProvenance ? { toolCallId: true, targetId: true } : {}),
          capability: true,
          status: true,
          input: true,
          result: true,
          errorKind: true,
        },
      },
      events: {
        select: {
          type: true,
          toolName: true,
          ...(selectTurnProvenance
            ? { toolCallId: true, payload: true, summary: true }
            : {}),
        },
      },
      delegations: {
        select: {
          id: true,
          taskId: true,
          network: true,
          ...(selectTurnProvenance ? { toolCallId: true } : {}),
          ...delegationJobReadInclude(),
          action: true,
          outcome: true,
          followUp: true,
        },
      },
      pendingDecisions: {
        select: {
          id: true,
          resultingEntityId: true,
          ...(selectTurnProvenance ? { toolName: true, proposal: true } : {}),
        },
      },
      contextSnapshot: { select: { packet: true } },
    },
  });
  const [
    {
      pendingDecisions,
      contextSnapshot,
      id: _turnId,
      network: _turnNetwork,
      workspaceId: _workspaceId,
      ...rest
    },
  ] = await withDelegationJobIds([turn]);
  if (selectTurnProvenance && Array.isArray(rest.toolCalls)) {
    rest.toolCalls = rest.toolCalls.map(
      ({
        toolCallId: _toolCallId,
        targetId: _targetId,
        ...call
      }: Record<string, unknown>) => call as (typeof turn.toolCalls)[number],
    );
  }
  if (selectTurnProvenance && Array.isArray(rest.events)) {
    rest.events = rest.events.map(({ type, toolName }) => ({
      type,
      toolName,
    })) as typeof turn.events;
  }
  return {
    ...rest,
    delegations: rest.delegations.map(
      ({
        network: _network,
        toolCallId: _toolCallId,
        ...row
      }: Record<string, unknown>) =>
        row as Omit<
          (typeof rest.delegations)[number],
          "network" | "toolCallId"
        >,
    ),
    decisions: selectTurnProvenance
      ? pendingDecisions.map(({ id, resultingEntityId }) => ({
          id,
          resultingEntityId,
        }))
      : pendingDecisions,
    contextPacket: contextSnapshot?.packet ?? null,
    costUsd:
      turn.costUsdMicros === null ? null : Number(turn.costUsdMicros) / 1e6,
  };
}
