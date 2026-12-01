import type { SokoBotSchedule } from "@sokosumi/database";
import {
  sokoBotCreateScheduleInputSchema as createScheduleInputSchema,
  getSokoBotVersion,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  sokoBotScheduleIdInputSchema as scheduleIdInputSchema,
  sokoBotManageReminderInputSchema,
  sokoBotStartBackgroundRunInputSchema,
  sokoBotUpdateScheduleInputSchema as updateScheduleInputSchema,
} from "@sokosumi/soko-bot";
import { serializableTransaction } from "@/lib/db/transaction";
import { commitActionReceipt } from "@/lib/soko-bot/action-receipts";
import { resolveSocialWriteOriginSource } from "@/lib/soko-bot/owner-authority";
import { persistedToolResult } from "@/lib/soko-bot/persisted-value";
import { manageSokoBotReminder } from "@/services/soko-bot-proactive.service";
import {
  createSokoBotSchedule,
  deleteSokoBotSchedule,
  updateSokoBotSchedule,
} from "@/services/soko-bot-schedule.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { type RuntimeOperations } from "./operations";
import { listSchedules } from "./schedule-reads";
import {
  requireOwnScheduleScope,
  requireScheduledRunMayEnd,
  requireScheduledRunNoPromptMutation,
  resolveBotScheduleAuthority,
  resolveRequestedScheduleCapabilities,
  runScheduleTool,
} from "./schedule-scope";
export async function dispatchSchedulesTools(
  runtime: Pick<
    RuntimeOperations,
    "requireMutationAuthority" | "commitReceipt"
  >,
  input: ExecuteSokoBotToolInput,
  authorized: AuthorizedSokoBotRuntime,
): Promise<unknown> {
  switch (input.capability) {
    case "wait_for": {
      const watches = await import("@/services/soko-bot-watches.service");
      return watches.registerWatch(
        authorized,
        SOKO_BOT_TOOL_INPUT_SCHEMAS.wait_for.parse(input.input),
      );
    }

    case "start_background_run":

    case "list_background_runs":

    case "stop_background_run": {
      const runs = await import("@/services/soko-bot-background-runs.service");
      if (input.capability === "list_background_runs")
        return runs.listBackgroundRuns(authorized);
      if (input.capability === "stop_background_run")
        return runs.stopBackgroundRun(
          authorized,
          SOKO_BOT_TOOL_INPUT_SCHEMAS.stop_background_run.parse(input.input)
            .runId,
        );
      return runs.startBackgroundRun(
        authorized,
        sokoBotStartBackgroundRunInputSchema.parse(input.input),
      );
    }

    case "manage_reminder": {
      const parsed = sokoBotManageReminderInputSchema.parse(input.input);
      return serializableTransaction(async (tx) => {
        await runtime.requireMutationAuthority(
          tx,
          authorized,
          false,
          "manage_reminder",
        );
        const reminder = await manageSokoBotReminder(tx, {
          sokoBotId: authorized.turn.sokoBotId,
          ...parsed,
        });
        if (!reminder.applied || !reminder.id)
          throw new SokoBotRuntimeValidationError(
            "Reminder changed or action is invalid; read it again",
          );
        await commitActionReceipt(tx, {
          turnId: authorized.turn.id,
          toolCallId: input.toolCallId,
          actorBotId: authorized.turn.sokoBotId,
          targetId: reminder.id,
          result: persistedToolResult(reminder),
        });
        return reminder;
      }, "Reminder changed concurrently");
    }

    case "list_schedules":
      return listSchedules(authorized, input.input);

    case "save_task_schedule":

    case "delete_task_schedule": {
      const taskSchedules = await import("./task-schedules");
      return input.capability === "save_task_schedule"
        ? taskSchedules.saveTaskSchedule(runtime, input, authorized)
        : taskSchedules.removeTaskSchedule(runtime, input, authorized);
    }

    case "create_schedule":

    case "update_schedule":

    case "delete_schedule":
      return runScheduleTool(() =>
        serializableTransaction(async (tx) => {
          // Take the turn's runtime-event advisory lock BEFORE
          // requireMutationAuthority (which locks soko_bot_turn FOR UPDATE) so
          // schedule writes and RuntimeEventLog taint appends always acquire
          // locks in the exact same order (advisory -> soko_bot_turn -> soko_bot).
          const checksTaint =
            input.capability === "create_schedule" ||
            input.capability === "update_schedule";
          if (checksTaint) {
            const { lockTurnRuntimeEvents } = await import(
              "@/lib/soko-bot/turn-loop"
            );
            await lockTurnRuntimeEvents(tx, authorized.turn.id);
          }
          await runtime.requireMutationAuthority(
            tx,
            authorized,
            false,
            input.capability,
          );
          const isScheduledRun =
            authorized.turn.source === "SCHEDULE" ||
            (authorized.turn.source === "ADMIN_RETRY" &&
              (await resolveSocialWriteOriginSource(authorized.turn, tx)) ===
                "SCHEDULE");
          if (isScheduledRun) {
            requireScheduledRunNoPromptMutation(input.capability, input.input);
          }
          let turnTainted = false;
          if (checksTaint) {
            const { isTainted, SokoBotTaintedActionError } = await import(
              "@/lib/soko-bot/turn-loop"
            );
            turnTainted = await isTainted(authorized.turn.id, tx);
            if (turnTainted) {
              throw new SokoBotTaintedActionError(input.capability);
            }
          }
          if (authorized.turn.source === "SCHEDULE") {
            await requireScheduledRunMayEnd(
              tx,
              authorized.turn.id,
              input.capability,
              input.input,
              authorized,
            );
            await requireOwnScheduleScope(
              tx,
              authorized.turn.id,
              input.capability,
              input.input,
            );
          }
          const {
            actingUserId: userId,
            workspaceId,
            sokoBotId,
          } = authorized.turn;
          const scope = { userId, workspaceId, sokoBotId };
          let schedule:
            | Omit<SokoBotSchedule, "network" | "preprodGeneration">
            | Awaited<ReturnType<typeof deleteSokoBotSchedule>>;
          if (input.capability === "create_schedule") {
            const {
              stopRule,
              allowScheduledPosts,
              capabilities,
              ...scheduleInput
            } = createScheduleInputSchema.parse(input.input);
            const capabilityNames = resolveRequestedScheduleCapabilities(
              capabilities,
              authorized.grant.capabilities,
            );
            const row = await createSokoBotSchedule(
              {
                ...scope,
                ...scheduleInput,
                ...authorized.provenance,
                capabilityNames,
                explicitCapabilities: capabilities !== undefined,
                resolveAuthority: resolveBotScheduleAuthority(
                  authorized,
                  {
                    stopRule,
                    allowScheduledPosts,
                    capabilities: capabilityNames,
                    editsPrompt: true,
                  },
                  { isUpdate: false, tainted: turnTainted },
                ),
              },
              tx,
            );
            const {
              network: _network,
              preprodGeneration: _generation,
              ...created
            } = row;
            schedule = created;
          } else if (input.capability === "update_schedule") {
            const {
              stopRule,
              allowScheduledPosts,
              capabilities,
              keepCapabilities: _keepCapabilities,
              ...scheduleInput
            } = updateScheduleInputSchema.parse(input.input);
            const capabilityNames =
              capabilities !== undefined
                ? resolveRequestedScheduleCapabilities(
                    capabilities,
                    authorized.grant.capabilities,
                  )
                : undefined;
            const row = await updateSokoBotSchedule(
              {
                ...scope,
                network: authorized.provenance.network,
                ...scheduleInput,
                ...(capabilityNames !== undefined
                  ? { capabilityNames, explicitCapabilities: true }
                  : {}),
                editorCapabilities: authorized.grant.capabilities,
                // Cuso's rhythms are the work he was hired for: what
                // the owner asks for becomes a schedule of its own.
                keepBuiltInRhythms:
                  getSokoBotVersion(authorized.turn.versionId).profile ===
                  "cmo",
                resolveAuthority: resolveBotScheduleAuthority(
                  authorized,
                  {
                    stopRule,
                    allowScheduledPosts,
                    capabilities: capabilityNames,
                    editsPrompt: scheduleInput.prompt !== undefined,
                    editsName: scheduleInput.name !== undefined,
                  },
                  { isUpdate: true, tainted: turnTainted },
                ),
              },
              tx,
            );
            const {
              network: _network,
              preprodGeneration: _generation,
              ...updated
            } = row;
            schedule = updated;
          } else {
            schedule = await deleteSokoBotSchedule(
              scope.userId,
              {
                ...scope,
                network: authorized.provenance.network,
                ...scheduleIdInputSchema.parse(input.input),
              },
              tx,
            );
          }
          const result =
            input.capability === "delete_schedule"
              ? { ...schedule, deleted: true }
              : schedule;
          await commitActionReceipt(tx, {
            turnId: authorized.turn.id,
            toolCallId: input.toolCallId,
            actorBotId: authorized.turn.sokoBotId,
            targetId: schedule.id,
            result: persistedToolResult(result),
          });
          return result;
        }, "Schedule action collided with another operation"),
      );
  }
}
