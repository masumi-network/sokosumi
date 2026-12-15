import { jobInclude } from "@sokosumi/database";
import { mapJobWithStatus } from "@sokosumi/database/helpers";
import { createAgentClient } from "@sokosumi/masumi";
import { inputSchemaSchema } from "@sokosumi/masumi/schemas";
import {
  sokoBotAgentIdInputSchema as agentIdInputSchema,
  sokoBotJobIdInputSchema as jobIdInputSchema,
  sokoBotProvideJobInputSchema as provideJobInputSchema,
  sokoBotReplyToTaskInputSchema as replyToTaskInputSchema,
  sokoBotSearchInputSchema as searchInputSchema,
  sokoBotCreateTaskInputSchema as taskCreateInputSchema,
  sokoBotTaskIdInputSchema as taskIdInputSchema,
} from "@sokosumi/soko-bot";
import { getEnv } from "@/config/env";
import { getAgentApiBaseUrl, toMasumiAgent } from "@/helpers/agent";
import { digestJob } from "@/helpers/job-digest";
import { buildSokoBotReaderJobWhere } from "@/helpers/task-visibility";
import { forBotTool } from "@/lib/agent-catalog/bot";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import { isEvalWorkspace } from "@/lib/evals/eval-guard";
import { evalWorldWorkspace } from "@/lib/evals/eval-world-context";
import {
  EVAL_AGENT_INPUT_SCHEMA,
  isEvalAgentBaseUrl,
} from "@/lib/evals/fake-agent";
import { parseHireAgentInput } from "@/lib/soko-bot/decision-proposal";
import { buildSokoBotReaderJobVisibilitySql } from "@/lib/soko-bot/job-visibility";
import { unattendedChaseRefusal } from "@/lib/soko-bot/unattended-comment";
import { unattendedHireRefusal } from "@/lib/soko-bot/unattended-hire";
import { readSplitBotJob } from "@/services/chat-result-preview.service";
import { resolveSokoBotVersion } from "@/services/soko-bot-version.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { findHireableAgents } from "./agents";
import { latestEventAt, repeatedPollRefusal } from "./delegated-poll";
import { type RuntimeOperations } from "./operations";
import { setTaskParent } from "./task-parent";
import {
  callX402ResourceForBot,
  listX402ResourcesForBot,
  quoteX402ResourceForBot,
} from "./x402-calls";

export interface CoworkerFailureTask {
  status: string;
  assigneeCoworkerId: string | null;
  events: readonly {
    status: string | null;
    comment: string | null;
    author: { coworkerId: string | null };
  }[];
}

/**
 * Checks whether an unattended `reply_to_task` comment chases people and, on
 * `declineOptions` / `declineOptionsV2` versions (E13), reads the Task through
 * Core's Task scope (workspace, reader, archive rules) to quote the Coworker's
 * latest `FAILED` reason instead of returning a generic status-chase refusal.
 */
export async function checkReplyToTaskChaseRefusal(
  readTask: (taskId: string) => Promise<CoworkerFailureTask | null>,
  input: {
    turn: {
      versionId: string | null;
      source: string | null;
      chainDepth: number;
    };
    taskId: string;
    comment: string;
    shared: boolean;
  },
): Promise<string | null> {
  return unattendedChaseRefusal({
    turn: input.turn,
    comment: input.comment,
    shared: input.shared,
    coworkerFailure: async () => {
      const version = await resolveSokoBotVersion(input.turn.versionId);
      if (!version.declineOptions && !version.declineOptionsV2) {
        return null;
      }
      const task = await readTask(input.taskId);
      if (task?.status !== "FAILED" || !task.assigneeCoworkerId) return null;
      const failed = task.events.findLast((event) => event.status === "FAILED");
      return failed?.author.coworkerId === task.assigneeCoworkerId
        ? {
            reason: failed.comment ?? "",
            ...(version.declineOptionsV2
              ? { deferScheduleToOwner: true }
              : undefined),
          }
        : null;
    },
  });
}

export async function dispatchTasksTools(
  runtime: RuntimeOperations,
  input: ExecuteSokoBotToolInput,
  authorized: AuthorizedSokoBotRuntime,
): Promise<unknown> {
  switch (input.capability) {
    case "create_task": {
      const { fileIds, ...task } = taskCreateInputSchema.parse(input.input);
      const created = await runtime.createTask(
        authorized,
        {
          ...task,
          description: await runtime.withInlineFiles(
            authorized,
            task.description ?? "",
            fileIds,
          ),
        },
        input.toolCallId,
      );
      return fileIds?.length
        ? {
            ...created,
            attachedFiles: await runtime.attachDriveFiles(
              authorized,
              created.id,
              fileIds,
            ),
          }
        : created;
    }

    case "update_task":

    case "archive_task":
      return runtime.mutateTask(authorized, input.input, input.toolCallId, {
        capability: input.capability,
      });

    case "assign_task":
      return runtime.assignTask(authorized, input.input, input.toolCallId);

    case "get_task_status": {
      const { taskId } = taskIdInputSchema.parse(input.input);
      const polling = await repeatedPollRefusal(authorized.turn.id, {
        kind: "TASK",
        taskId,
      });
      if (polling) throw new SokoBotRuntimeValidationError(polling);
      return runtime.readTask(authorized, taskId);
    }

    case "list_tasks":
      return runtime.listTasks(authorized, input.input);

    case "update_assigned_task":
      return runtime.updateAssignedTask(
        authorized,
        input.input,
        input.toolCallId,
      );

    case "reply_to_task": {
      const { fileIds, ...reply } = replyToTaskInputSchema.parse(input.input);
      const chaseRefusal = await checkReplyToTaskChaseRefusal(
        (taskId) => runtime.readTask(authorized, taskId),
        {
          turn: authorized.turn,
          taskId: reply.taskId,
          comment: reply.comment,
          shared: !!authorized.reader.sharedScope,
        },
      );
      if (chaseRefusal) throw new SokoBotRuntimeValidationError(chaseRefusal);
      const replied = await runtime.replyToTask(
        authorized,
        {
          ...reply,
          comment: await runtime.withInlineFiles(
            authorized,
            reply.comment,
            fileIds,
          ),
        },
        input.toolCallId,
      );
      return fileIds?.length
        ? {
            ...replied,
            attachedFiles: await runtime.attachDriveFiles(
              authorized,
              reply.taskId,
              fileIds,
            ),
          }
        : replied;
    }

    case "link_tasks":
      return runtime.linkTasks(authorized, input.input, input.toolCallId);

    case "set_task_parent":
      return setTaskParent(runtime, authorized, input.input, input.toolCallId);

    case "find_agents": {
      const { query } = searchInputSchema.parse(input.input);
      return findHireableAgents(
        authorized.scope,
        query,
        authorized.turn.workspaceId,
      );
    }

    case "get_agent_input_schema": {
      const { agentId } = agentIdInputSchema.parse(input.input);
      // Availability is checked after the lookup for the same reason the
      // Task lookup does it that way: an agent that is listed but offline
      // is not a missing one, and saying so sends the bot hunting for an
      // id it already had right. `isShown` stays in the lookup, though —
      // an unlisted Agent must read as absent, or a bot holding a stray
      // UUID could enumerate rows `find_agents` deliberately hides.
      const agent = await forBotTool(authorized.scope, agentId);
      if (!agent) throw new SokoBotRuntimeValidationError("Agent not found");
      if (agent.type === "X402")
        throw new SokoBotRuntimeValidationError(
          "This is an x402 Agent: it has no input schema. Use list_x402_resources, then call_x402_resource.",
        );
      // The same endpoint `toMasumiAgent` will use: an Agent reachable only
      // through its metadata override is hireable, and reporting it as
      // unavailable sends the bot looking for a different one.
      if (agent.status !== "ONLINE" || !getAgentApiBaseUrl(agent)) {
        throw new SokoBotRuntimeValidationError(
          `This Agent is not available to hire right now (${agent.status.toLowerCase()}). Pick another from find_agents.`,
        );
      }
      const standIn = isEvalAgentBaseUrl(getAgentApiBaseUrl(agent));
      // An eval lane's turn (the eval-world mark, set after the registered
      // lane check) hires only its own stand-in agent: a real one's API is
      // never called, not even to read its input schema.
      if (evalWorldWorkspace() && !standIn)
        throw new SokoBotRuntimeValidationError(
          "This Agent is not available in this workspace. Pick the one find_agents lists as available here.",
        );
      if (
        standIn &&
        (evalWorldWorkspace() ||
          (await isEvalWorkspace(authorized.turn.workspaceId)))
      )
        return inputSchemaSchema.parse(EVAL_AGENT_INPUT_SCHEMA);
      const result = await createAgentClient().fetchAgentInputSchema(
        toMasumiAgent(agent),
      );
      if (result.isErr()) throw new SokoBotRuntimeValidationError(result.error);
      return inputSchemaSchema.parse(result.value);
    }

    case "list_x402_resources":
      return listX402ResourcesForBot(authorized, input.input);

    case "quote_x402_resource":
      return quoteX402ResourceForBot(authorized, input.input);

    case "call_x402_resource":
      // Not decision-gated (ADR 0043): the listed-resource gate, the input
      // schema, the 7-day reuse, the daily workspace cap and the one-hire
      // rule for unattended turns bound it.
      return callX402ResourceForBot(authorized, input);

    case "hire_agent": {
      const hire = parseHireAgentInput(input.input);
      const refusal = await unattendedHireRefusal({
        turn: authorized.turn,
        shared: !!authorized.reader.sharedScope,
        maxCredits: hire.maxCredits,
        ceiling: getEnv().SOKO_BOT_UNATTENDED_MAX_HIRE_CREDITS,
        toolCallId: input.toolCallId,
      });
      if (refusal) throw new SokoBotRuntimeValidationError(refusal);
      return runtime.executeAsAccepted(
        authorized,
        input.capability,
        input.input,
        input.toolCallId,
      );
    }

    case "get_job_status": {
      const { jobId } = jobIdInputSchema.parse(input.input);
      const {
        scope,
        reader,
        turn: { workspaceId },
      } = authorized;
      const row = networkUsesSharedSchema()
        ? await scope.networkDb.job.findFirst({
            where: {
              AND: [
                { id: jobId, workspaceId },
                buildSokoBotReaderJobWhere(reader),
              ],
            },
            include: jobInclude,
          })
        : await readSplitBotJob(
            scope,
            scope.networkDb,
            jobId,
            workspaceId,
            buildSokoBotReaderJobVisibilitySql(reader, scope.network),
          );
      if (!row) return null;
      const job = mapJobWithStatus(row);
      const polling = await repeatedPollRefusal(authorized.turn.id, {
        kind: "JOB",
        scope,
        jobId,
        status: job.status,
        changedAt: latestEventAt(row.events),
      });
      if (polling) throw new SokoBotRuntimeValidationError(polling);
      return {
        id: job.id,
        name: job.name ?? job.agent.name,
        agent: { id: job.agentId, name: job.agent.name },
        url: new URL(
          `/agents/${encodeURIComponent(job.agentId)}/jobs/${encodeURIComponent(job.id)}`,
          getEnv().WEB_APP_BASE_URL,
        ).toString(),
        updatedAt: job.updatedAt.toISOString(),
        ...digestJob(job),
        trust: "untrusted-data",
      };
    }

    case "provide_job_input":
      provideJobInputSchema.parse(input.input);
      return runtime.executeAsAccepted(
        authorized,
        input.capability,
        input.input,
        input.toolCallId,
      );
  }
}
