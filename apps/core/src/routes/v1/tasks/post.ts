import { createRoute, z } from "@hono/zod-openapi";
import * as Sentry from "@sentry/node";
import { TaskStatus, TaskVisibility } from "@sokosumi/database";
import { calendarDateSchema } from "@sokosumi/utils";
import { LIMITS } from "@/config/constants";
import { requireTaskReadForRouteVars } from "@/helpers/access-control";
import {
  boundTaskCapForActor,
  isWorkspaceAdminForWorkspace,
  optionalCreditsToCents,
} from "@/helpers/coworker-grants";
import { dateTimeSchema } from "@/helpers/datetime";
import { badRequest, errorResponseSchema, forbidden } from "@/helpers/error";
import { requestJobScope } from "@/helpers/job-projection";
import {
  jsonContent,
  jsonErrorResponse,
  jsonSuccessResponse,
} from "@/helpers/openapi";
import { requireAssignedOrganizationSeat } from "@/helpers/organization-assigned-seat";
import { created } from "@/helpers/response";
import { mapTask, parseFutureRunAt } from "@/helpers/task";
import {
  refineAssigneeXorConflict,
  resolveAssigneeIdFromRequest,
} from "@/helpers/task-assignee-alias";
import {
  findTaskProjectInWorkspace,
  healProjectBriefingUrl,
  resolveTaskDescriptionWithContext,
} from "@/helpers/task-create-context";
import {
  refineChannelOriginConflict,
  resolveTaskEventChannel,
} from "@/helpers/task-event-channel";
import {
  taskJobProjectionInclude,
  withTaskResponseJobs,
} from "@/helpers/task-job-projection";
import { resolveTaskName } from "@/helpers/task-name";
import { notifyTaskHumanAssignee } from "@/helpers/task-notifications";
import {
  dismissTaskTopics,
  mapTaskTags,
  TASK_TAG_VOCABULARY_VERSION,
} from "@/helpers/task-tags";
import {
  applyJevWorkspaceTags,
  setTaskWorkspaceTags,
} from "@/helpers/task-workspace-tags";
import {
  hasGrantedWorkspaceAccess,
  notifyWorkspaceApproversOfPendingGrant,
} from "@/helpers/vendor-grants";
import prisma from "@/lib/db/prisma";
import { recordCoreError } from "@/lib/evlog";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  type AuthenticationContext,
  isCoworkerAuthContext,
  isSokoBotAuthContext,
  requireUserContext,
} from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { taskPrioritySchema } from "@/schemas/domain-enums.schema";
import {
  createTaskContextSchema,
  dismissedTopicIdsSchema,
  dismissedWorkspaceTagIdsSchema,
  taskEventChannelField,
  taskEventDeprecatedOriginField,
  taskSchema,
  taskWorkspaceTagIdsSchema,
} from "@/schemas/task.schema";
import { taskAgentHeaders } from "@/schemas/task-agent-name";
import {
  createTaskForActor,
  type TaskDomainActor,
} from "@/services/task-domain.service";
import { classifyTaskTagsInline } from "@/services/task-tag-classification.service";
import { taskInclude, taskTagSuggestionsForViewer } from "@/types/task";

export const createTaskRequestSchema = z
  .object({
    workspaceTagIds: taskWorkspaceTagIdsSchema,
    dismissedWorkspaceTagIds: dismissedWorkspaceTagIdsSchema,
    dismissedTopicIds: dismissedTopicIdsSchema,
    tagSuggestionReceipt: z.string().max(4096).optional(),
    copyOfTaskId: z.uuid().optional().openapi({
      description:
        "A Task the caller can read in the active workspace. The new Task takes its tags instead of being classified, and its name when `name` is omitted, so a copy calls no model.",
    }),
    parentTaskId: z.string().optional().openapi({
      description:
        "Creates a sub-task of this Task, which the caller must be able to read in the active workspace. The sub-task takes the parent's project and visibility, and its context attachments default to off, since the parent carries them.",
      example: "01960001-0001-7001-8001-000000000001",
    }),
    afterTaskId: z.string().nullish().openapi({
      description:
        "With parentTaskId: place the new sub-task directly after this sibling. Omitted or null puts it last.",
      example: null,
    }),
    name: z
      .string()
      .trim()
      .min(1)
      .max(LIMITS.NAME_MAX_LENGTH)
      .optional()
      .openapi({ example: "Review onboarding" }),
    description: z.string().nullish().openapi({ example: "Notes go here" }),
    projectId: z
      .string()
      .uuid()
      .nullable()
      .optional()
      .openapi({ example: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa" }),
    assigneeId: z.string().nullish().openapi({ example: "cow_123" }),
    /** @deprecated Use `assigneeId`. */
    coworkerId: z.string().nullish().openapi({
      example: "cow_123",
      deprecated: true,
      description: "Deprecated. Use assigneeId instead.",
    }),
    assigneeSokoBotId: z.string().uuid().nullish().openapi({
      example: "01960001-0001-7001-8001-000000000099",
    }),
    assigneeUserId: z.string().nullish().openapi({ example: "user_123" }),
    status: z
      .enum([TaskStatus.DRAFT, TaskStatus.READY])
      .optional()
      .default(TaskStatus.DRAFT)
      .openapi({ example: TaskStatus.READY }),
    runAt: dateTimeSchema.nullish().openapi({
      description:
        "Start the Task at this future time instead of now. Puts the Task in QUEUED (status is ignored); requires a Coworker or Soko Bot assignee.",
      example: "2026-06-24T09:00:00.000Z",
    }),
    dueOn: calendarDateSchema.nullish().openapi({
      description:
        "The day the Task should be done by (YYYY-MM-DD). Omitted or null leaves it without one.",
      example: "2026-11-20",
    }),
    maxCredits: z.number().finite().min(0).nullable().optional().openapi({
      description:
        "Optional per-Task credit cap. Null or omitted leaves the Task without a per-Task cap.",
      example: 10,
    }),
    autoApproveSpendWithinCap: z.boolean().optional().openapi({
      description:
        "Opt-in: allow assigned third-party Coworker charges within active caps on this Task without per-charge approval.",
      example: false,
    }),
    channel: taskEventChannelField.optional(),
    origin: taskEventDeprecatedOriginField.optional(),
    context: createTaskContextSchema.optional().openapi({
      description:
        "Task context attachments. DESIGN.md, project briefing, and project memory are attached by default; explicit false values opt out.",
    }),
    priority: taskPrioritySchema.optional().openapi({
      description: "Defaults to NONE when omitted.",
    }),
    visibility: z
      .enum([TaskVisibility.PUBLIC, TaskVisibility.PRIVATE])
      .optional()
      .openapi({
        example: TaskVisibility.PUBLIC,
        description:
          "Omit or PUBLIC for workspace-visible Tasks. PRIVATE is allowed only in organization workspaces and is immutable after create.",
      }),
  })
  .superRefine((data, ctx) => {
    refineChannelOriginConflict(data, ctx);
    refineAssigneeXorConflict(data, ctx);
  })
  .transform((data) => {
    const { coworkerId: _coworkerId, ...rest } = data;
    return {
      ...rest,
      assigneeId: resolveAssigneeIdFromRequest(data),
      assigneeSokoBotId: data.assigneeSokoBotId ?? null,
      assigneeUserId: data.assigneeUserId ?? null,
      channel: resolveTaskEventChannel(data),
    };
  });

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/",
    description:
      "Create a task. By default Core prepends available DESIGN.md, project briefing, and project memory links. Use context flags only to opt out or select a workspace/custom brand.",
    tags: ["Tasks"],
    request: {
      headers: taskAgentHeaders,
      body: {
        content: {
          "application/json": {
            schema: createTaskRequestSchema,
          },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(taskSchema, "Create task"),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: {
        description:
          "Forbidden. Delegated coworker create may return kind `grant_denied` / `grant_revoked` when vendor create access was denied.",
        content: jsonContent(errorResponseSchema),
      },
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

function resolveTaskDomainActor(
  authContext: AuthenticationContext,
  ownerId: string,
): TaskDomainActor {
  if (isCoworkerAuthContext(authContext)) {
    return {
      kind: "coworker",
      coworkerId: authContext.coworkerId,
      vendorId: authContext.vendorId,
      enforceWorkspaceGrant: Boolean(authContext.context),
    };
  }

  if (isSokoBotAuthContext(authContext)) {
    return {
      kind: "soko_bot",
      sokoBotId: authContext.sokoBotId,
    };
  }

  return { kind: "user", userId: ownerId };
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const authContext = c.var.authContext;
    const userContext = requireUserContext(authContext);
    const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
    const body = c.req.valid("json");

    await requireAssignedOrganizationSeat(
      userContext.userId,
      workspaceContext.organizationId,
    );
    const runAt = body.runAt ? parseFutureRunAt(body.runAt) : null;

    const shouldEnforceCreateGrant =
      isCoworkerAuthContext(authContext) && Boolean(authContext.context);
    const canUseWorkspaceTags =
      !shouldEnforceCreateGrant ||
      (await hasGrantedWorkspaceAccess({
        vendorId: authContext.vendorId,
        workspaceId: workspaceContext.workspaceId,
      }));
    const requestedTagChanges = Boolean(
      body.workspaceTagIds?.length ||
        body.dismissedWorkspaceTagIds?.length ||
        body.dismissedTopicIds?.length,
    );
    if (!canUseWorkspaceTags && requestedTagChanges) {
      throw forbidden("Workspace access is required to manage Task tags");
    }

    // A copy reads its source first: an unreadable source fails before any
    // work, and a readable one gives the copy its name and tags, so a copy
    // calls no model.
    const copySource = body.copyOfTaskId
      ? await requireTaskReadForRouteVars(c.var, body.copyOfTaskId, prisma, {
          workspaceTags: canUseWorkspaceTags
            ? {
                where: { label: { archivedAt: null, mergedIntoId: null } },
                select: { labelId: true, state: true },
              }
            : false,
        })
      : null;

    const parentTask = body.parentTaskId
      ? await requireTaskReadForRouteVars(c.var, body.parentTaskId)
      : null;
    if (body.afterTaskId && !parentTask) {
      throw badRequest("afterTaskId needs parentTaskId");
    }
    // The parent already carries the project's context attachments.
    const context = parentTask
      ? { brand: false, briefing: false, memory: false, ...body.context }
      : body.context;
    const projectId = parentTask
      ? (body.projectId ?? parentTask.projectId)
      : body.projectId;

    const resolvedName = copySource
      ? (body.name ?? copySource.name)
      : await resolveTaskName({
          name: body.name,
          description: body.description,
        });

    const project = await findTaskProjectInWorkspace(
      projectId,
      workspaceContext.workspaceId,
    );
    const projectWithBriefing =
      !shouldEnforceCreateGrant && context?.briefing !== false
        ? await healProjectBriefingUrl(project, workspaceContext.workspaceId)
        : project;

    const copiedTags = copySource ? mapTaskTags(copySource) : null;

    // Read after normal preparation so an in-flight composer evaluation can finish.
    // Only exact authored input is eligible; generated title/context are derived.
    // Every other actor — a token, a delegated coworker, a Soko Bot — classifies
    // here instead of waiting for the next `/sync/task-tags` tick. Bounded and
    // failure-swallowing: null just leaves the row `pending` for that tick.
    const suggestedTags =
      copiedTags || !canUseWorkspaceTags
        ? null
        : await classifyTaskTagsInline({
            name: resolvedName,
            description: body.description,
            workspaceId: workspaceContext.workspaceId,
            composer:
              authContext.actor === "user" &&
              authContext.authenticationMethod === "session"
                ? {
                    userId: userContext.userId,
                    name: body.name,
                    receipt: body.tagSuggestionReceipt,
                  }
                : undefined,
          });

    const task = await prisma.$transaction(async (tx) => {
      const domainActor = resolveTaskDomainActor(
        authContext,
        userContext.userId,
      );
      const requestedMaxCents = optionalCreditsToCents(body.maxCredits) ?? null;
      const requestedAutoApprove = body.autoApproveSpendWithinCap ?? false;
      if (requestedAutoApprove && !body.assigneeId) {
        throw badRequest(
          "autoApproveSpendWithinCap requires an assigned Coworker",
        );
      }
      const boundedMaxCents =
        domainActor.kind === "user" &&
        body.assigneeId &&
        (requestedMaxCents !== null || requestedAutoApprove)
          ? await boundTaskCapForActor(
              {
                coworkerId: body.assigneeId,
                billingWorkspaceId: workspaceContext.workspaceId,
                isWorkspaceAdmin: await isWorkspaceAdminForWorkspace(
                  {
                    workspaceId: workspaceContext.workspaceId,
                    userId: userContext.userId,
                  },
                  tx,
                ),
                maxCents: requestedMaxCents,
                autoApproveSpendWithinCap: requestedAutoApprove,
              },
              tx,
            )
          : requestedMaxCents;

      const createdTask = await createTaskForActor(
        {
          agentName: c.req.valid("header")["x-sokosumi-agent-name"],
          actor: domainActor,
          ownerId: userContext.userId,
          organizationId: userContext.organizationId,
          workspaceId: workspaceContext.workspaceId,
          projectId,
          name: resolvedName,
          description: body.description,
          resolveDescription: async (tx) => {
            const contextProject =
              shouldEnforceCreateGrant && context?.briefing !== false
                ? await healProjectBriefingUrl(
                    project,
                    workspaceContext.workspaceId,
                  )
                : projectWithBriefing;
            return resolveTaskDescriptionWithContext({
              context,
              description: body.description,
              organizationId: userContext.organizationId,
              ownerId: userContext.userId,
              project: contextProject,
              tx,
            });
          },
          assigneeId: body.assigneeId,
          assigneeSokoBotId: body.assigneeSokoBotId,
          assigneeUserId: body.assigneeUserId,
          status: runAt ? TaskStatus.QUEUED : body.status,
          runAt,
          dueOn: body.dueOn ? new Date(`${body.dueOn}T00:00:00.000Z`) : null,
          maxCents: boundedMaxCents,
          autoApproveSpendWithinCap: requestedAutoApprove,
          network: (() => {
            try {
              return c.var.networkScope?.network;
            } catch {
              return "preprod" as const;
            }
          })(),
          channel: body.channel,
          visibility: body.visibility,
          priority: body.priority,
          ...(parentTask
            ? {
                parent: {
                  taskId: parentTask.id,
                  afterTaskId: body.afterTaskId,
                },
              }
            : {}),
        },
        tx,
      );
      // The grant may have changed while Jev evaluated the authored text.
      const canPersistWorkspaceTags =
        canUseWorkspaceTags &&
        !(
          shouldEnforceCreateGrant &&
          createdTask.status === TaskStatus.GRANT_PENDING
        );
      if (!canPersistWorkspaceTags && requestedTagChanges) {
        throw forbidden("Workspace access is required to manage Task tags");
      }
      const dismissedWorkspaceTagIds = new Set(
        body.dismissedWorkspaceTagIds?.map((id) => id.toLowerCase()),
      );
      const workspaceTagIds =
        body.workspaceTagIds ??
        (copySource?.workspaceId === workspaceContext.workspaceId
          ? copySource.workspaceTags
              ?.map(({ labelId }) => labelId)
              .filter((id) => !dismissedWorkspaceTagIds.has(id))
          : undefined);
      if (
        canPersistWorkspaceTags &&
        (workspaceTagIds?.length || body.dismissedWorkspaceTagIds?.length)
      ) {
        await setTaskWorkspaceTags(
          tx,
          createdTask.id,
          workspaceContext.workspaceId,
          workspaceTagIds,
          body.dismissedWorkspaceTagIds,
        );
      }
      if (
        canPersistWorkspaceTags &&
        workspaceTagIds?.length &&
        copySource?.workspaceId === workspaceContext.workspaceId
      ) {
        const inherited = copySource.workspaceTags
          ?.filter((tag) => tag.state === "JEV_ADDED")
          .map((tag) => tag.labelId);
        if (inherited?.length) {
          await tx.taskWorkspaceTag.updateMany({
            where: { taskId: createdTask.id, labelId: { in: inherited } },
            data: { state: "JEV_ADDED" },
          });
        }
      }
      if (suggestedTags !== null && canPersistWorkspaceTags) {
        await applyJevWorkspaceTags(
          tx,
          createdTask.id,
          workspaceContext.workspaceId,
          suggestedTags.workspaceSuggestions,
        );
      }

      // Only a classified source's tags are current. Any other copy keeps the
      // insert's `pending` state, so the queue classifies it.
      const automaticTags = copySource
        ? copySource.tagClassificationState === "complete"
          ? copiedTags?.automatic
          : undefined
        : canPersistWorkspaceTags
          ? suggestedTags?.tags
          : undefined;
      const topicCorrections =
        copiedTags || body.dismissedTopicIds?.length
          ? dismissTaskTopics(
              {
                manualTags: copiedTags?.manual,
                rejectedTags: copiedTags?.rejected,
              },
              body.dismissedTopicIds,
            )
          : undefined;
      if (automaticTags || topicCorrections) {
        await tx.task.update({
          where: { id: createdTask.id },
          data: {
            ...(automaticTags && {
              automaticTags,
              tagClassificationState: "complete",
              tagClassificationLease: null,
              tagVocabularyVersion: TASK_TAG_VOCABULARY_VERSION,
            }),
            ...topicCorrections,
          },
        });
      }
      const jobScope = requestJobScope(c.var.networkScope);
      return withTaskResponseJobs(
        await tx.task.findUniqueOrThrow({
          where: { id: createdTask.id },
          include: {
            ...taskJobProjectionInclude(taskInclude, jobScope),
            ...taskTagSuggestionsForViewer(
              authContext,
              canPersistWorkspaceTags ? workspaceContext.workspaceId : null,
            ),
          },
        }),
        jobScope,
        tx,
      );
    });

    if (
      isCoworkerAuthContext(authContext) &&
      task.status === TaskStatus.GRANT_PENDING &&
      task.pendingVendorGrantId
    ) {
      try {
        await notifyWorkspaceApproversOfPendingGrant({
          vendorId: authContext.vendorId,
          workspaceId: workspaceContext.workspaceId,
          grantId: task.pendingVendorGrantId,
        });
      } catch (error) {
        // The notice is a mail naming the task: content-free fields only.
        recordCoreError(
          {
            operation: "task_create",
            taskId: task.id,
            grantId: task.pendingVendorGrantId,
          },
          {
            message: "Could not notify workspace approvers of a pending grant",
            why: "Sending the approval request failed after the task was created",
            fix: "The task waits in GRANT_PENDING until someone approves; tell the workspace's approvers. Look up the error name and code under failure.",
          },
          { failure: messageSafeErrorFields(error) },
        );
        Sentry.captureException(error, {
          extra: {
            grantId: task.pendingVendorGrantId,
            vendorId: authContext.vendorId,
            workspaceId: workspaceContext.workspaceId,
            errorType: "vendor-grant-notify-after-create",
          },
        });
      }
    }

    if (task.assigneeUserId) {
      await notifyTaskHumanAssignee(task.id, task.assigneeUserId);
    }

    return created(c, taskSchema.parse(mapTask(task, c.var.authContext)));
  });
}
