import { createRoute, z } from "@hono/zod-openapi";
import {
  clampTaskFileName,
  resolveTaskFileContentType,
  TASK_FILE_MAX_SIZE_BYTES,
} from "@sokosumi/utils";

import { getEnv } from "@/config/env";
import { requireTaskCollaboration } from "@/helpers/access-control";
import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import { resolveBillingWorkspaceId } from "@/helpers/coworker-grants";
import { assertCoworkerGrantNotBlocked } from "@/helpers/coworker-spend-guard";
import {
  badRequest,
  payloadTooLarge,
  serviceUnavailable,
} from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import {
  requireNativeSeoWorkerAccess,
  requireTaskWorkerContext,
} from "@/helpers/task-worker-context";
import { createTaskFileUploadSession } from "@/lib/blob";
import {
  resolveBlobUploadCallbackUrl,
  TASK_FILE_CONTEXT_UPLOAD_COMPLETED_PATH,
  TASK_FILE_UPLOAD_COMPLETED_PATH,
} from "@/lib/blob-callback-url";
import { serializableTransaction } from "@/lib/db/transaction";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  isCoworkerAuthContext,
  isSokoBotAuthContext,
  isUserAuthContext,
  requireCoworkerAuthContext,
  requireUserContext,
} from "@/middleware/auth";
import {
  createTaskFileUploadSessionRequestSchema,
  taskFileUploadSessionSchema,
} from "@/schemas/task-file-upload.schema";
import {
  TASK_WORKER_CONTEXT_VERSION,
  type TaskFileWorkerBinding,
  taskWorkerContextSchema,
} from "@/schemas/task-worker-context.schema";
import { taskParamsSchema } from "../../params";

export default function mount(app: OpenAPIHonoWithAuth) {
  mountTaskFileRoute(app, false);
  mountTaskFileRoute(app, true);
}

function mountTaskFileRoute(app: OpenAPIHonoWithAuth, contextBound: boolean) {
  const requestSchema = contextBound
    ? createTaskFileUploadSessionRequestSchema.extend({
        expectedContext: taskWorkerContextSchema,
      })
    : createTaskFileUploadSessionRequestSchema;
  const responseSchema = contextBound
    ? taskFileUploadSessionSchema.extend({
        contextVersion: z.literal(TASK_WORKER_CONTEXT_VERSION),
      })
    : taskFileUploadSessionSchema;
  const route = createRoute({
    method: "post",
    path: contextBound ? "/{id}/files/context-v1" : "/{id}/files",
    description: [
      "Mint a direct upload session for a task file (owner, seated organization member on a public task, or assigned agent).",
      "Bytes go client → Vercel Blob (not through this API).",
      "When the Blob PUT completes, Core auto-creates the TaskFile row via",
      "`POST /v1/webhooks/tasks/files/uploaded` (Blob `onUploadCompleted` webhook).",
      "",
      "Agent / REST:",
      "1. POST this endpoint with `filename`, `contentType`, and `size`.",
      "2. PUT raw bytes to `data.uploadUrl` with the headers in `data.headers` (`Content-Type` and `x-content-type`).",
      "3. Done — no register call. TaskFile appears via webhook; refresh the task if you need the row.",
      "",
      `Max size: ${TASK_FILE_MAX_SIZE_BYTES} bytes. MIME allowlist matches user uploads except image/svg+xml.`,
      "Requires public Core URL for the completion callback (production / tunnel).",
    ].join("\n"),
    tags: ["Tasks"],
    request: {
      params: taskParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": {
            schema: requestSchema,
          },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(
        responseSchema,
        "Task file upload session created",
      ),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      413: jsonErrorResponse("Payload Too Large"),
      503: jsonErrorResponse("Service Unavailable"),
    },
  });

  app.openapi(route, async (c) => {
    const { id: taskId } = c.req.valid("param");
    const { authContext } = c.var;

    const resolveRequestNetwork = () => {
      try {
        return c.var.networkScope?.network ?? ("preprod" as const);
      } catch {
        return "preprod" as const;
      }
    };
    const body = c.req.valid("json");
    let contextBinding: TaskFileWorkerBinding | undefined;
    if (contextBound) {
      const coworker = requireCoworkerAuthContext(authContext);
      const expectedContext = taskWorkerContextSchema.parse(
        "expectedContext" in body ? body.expectedContext : undefined,
      );
      await serializableTransaction(async (tx) => {
        const task = await requireTaskWorkerContext(
          authContext,
          taskId,
          expectedContext,
          tx,
        );
        const requestNetwork = resolveRequestNetwork();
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
      }, "Task changed before upload authorization. Please retry.");
      contextBinding = {
        contextVersion: TASK_WORKER_CONTEXT_VERSION,
        expectedContext,
        coworkerId: coworker.coworkerId,
        vendorId: coworker.vendorId,
      };
    } else if (isCoworkerAuthContext(authContext)) {
      await serializableTransaction(async (tx) => {
        const task = await requireTaskCollaboration(authContext, taskId, tx);
        await requireNativeSeoWorkerAccess(authContext, taskId, tx);
        const requestNetwork = resolveRequestNetwork();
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
      }, "Task changed before upload authorization. Please retry.");
    } else {
      await requireTaskCollaboration(authContext, taskId);
    }

    const env = getEnv();
    const token = env.BLOB_READ_WRITE_TOKEN;
    if (!token) {
      throw serviceUnavailable("Blob storage is not configured");
    }
    if (!env.BLOB_WEBHOOK_PUBLIC_KEY) {
      throw serviceUnavailable(
        "Blob upload completion is not configured (BLOB_WEBHOOK_PUBLIC_KEY)",
      );
    }

    if (body.size > TASK_FILE_MAX_SIZE_BYTES) {
      throw payloadTooLarge(
        `File is too large. Maximum size is ${TASK_FILE_MAX_SIZE_BYTES} bytes.`,
      );
    }

    const resolvedContentType = resolveTaskFileContentType(
      body.filename,
      body.contentType,
    );
    if (!resolvedContentType) {
      throw badRequest(
        `Unsupported content type. Allowed types match user uploads except SVG (e.g. application/pdf, image/png, text/plain).`,
      );
    }

    const displayName = clampTaskFileName(body.filename || "file");

    const uploadedByUserId = isUserAuthContext(authContext)
      ? requireUserContext(authContext).userId
      : null;
    const uploadedByCoworkerId = isCoworkerAuthContext(authContext)
      ? authContext.coworkerId
      : null;
    const uploadedBySokoBotId = isSokoBotAuthContext(authContext)
      ? authContext.sokoBotId
      : null;

    const callbackUrl = resolveBlobUploadCallbackUrl(
      contextBound
        ? TASK_FILE_CONTEXT_UPLOAD_COMPLETED_PATH
        : TASK_FILE_UPLOAD_COMPLETED_PATH,
    );

    const session = await createTaskFileUploadSession(
      taskId,
      {
        filename: displayName,
        contentType: resolvedContentType,
        size: body.size,
        maxSizeBytes: TASK_FILE_MAX_SIZE_BYTES,
      },
      token,
      {
        uploadedByUserId,
        uploadedByCoworkerId,
        uploadedBySokoBotId,
        callbackUrl,
        ...(contextBinding ? { contextBinding } : {}),
      },
    );

    return created(
      c,
      responseSchema.parse({
        ...session,
        ...(contextBound
          ? { contextVersion: TASK_WORKER_CONTEXT_VERSION }
          : {}),
      }),
    );
  });
}
