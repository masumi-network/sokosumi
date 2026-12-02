import { createRoute, z } from "@hono/zod-openapi";
import { jobInclude } from "@sokosumi/database";
import { mapJobWithStatus } from "@sokosumi/database/helpers";
import {
  readWorkspaceOrganizationId,
  requireJobCollaboration,
  requireOwnerForPersonalWorkspace,
} from "@/helpers/access-control";
import { conflict, notFound } from "@/helpers/error";
import { readJobDetailsOnSplitTx } from "@/helpers/job-detail";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { resolveMemberOrganizationById } from "@/helpers/organization";
import { resolveWorkspaceForContextOrNotFound } from "@/helpers/personal-workspace-error";
import { ok } from "@/helpers/response";
import { sharedTxAsNetworkDb } from "@/lib/db/network-scope";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { requireUserContext } from "@/middleware/auth";
import { jobSchema } from "@/schemas/job.schema";
import { requireNotCmoProject } from "@/services/cmo-cuso.service";
import { serializeJobDetails } from "@/types/job";

const paramsSchema = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    example: "job_123",
  }),
});

export const putJobWorkspaceRequestSchema = z.object({
  organizationId: z.string().min(1).nullable().openapi({ example: "org_123" }),
});

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "put",
    path: "/{id}/workspace",
    description:
      "Change job workspace. Only the job's owner may move it. A job without an owner needs an organization owner or admin and cannot move to a personal workspace.",
    tags: ["Jobs"],
    request: {
      params: paramsSchema,
      body: {
        content: {
          "application/json": {
            schema: putJobWorkspaceRequestSchema,
          },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(jobSchema, "Change job workspace"),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireUserContext(c.var.authContext);
    const { id } = c.req.valid("param");
    const { organizationId: targetOrganizationId } = c.req.valid("json");
    const { networkScope } = c.var;
    // Refuse a disallowed Network before opening a transaction or reading shared rows.
    void networkScope.network;

    const job = await serializableTransaction(async (tx) => {
      // Moving belongs to the job's Owner (ADR 0057). A
      // delegated coworker may only move a job whose task is assigned to it.
      const accessibleJob = await requireJobCollaboration(
        c.var.authContext,
        id,
        networkScope,
        { right: "manage", sharedTx: tx },
      );

      if (accessibleJob.taskId !== null) {
        throw conflict("Task-attached jobs inherit their task workspace");
      }

      const workspaceChanged =
        targetOrganizationId !==
        (await readWorkspaceOrganizationId(accessibleJob.workspaceId, tx));
      const txNetworkDb = sharedTxAsNetworkDb(networkScope, tx);

      if (!workspaceChanged) {
        const existingJob = txNetworkDb
          ? await txNetworkDb.job.findUnique({
              where: { id },
              include: jobInclude,
            })
          : await readJobDetailsOnSplitTx(tx, networkScope, id);

        if (!existingJob) {
          throw notFound("Job not found");
        }

        return serializeJobDetails(
          mapJobWithStatus(existingJob),
          networkScope.network,
        );
      }

      // `null` targets the authenticated user's personal workspace.
      requireOwnerForPersonalWorkspace(accessibleJob, targetOrganizationId);
      if (targetOrganizationId !== null) {
        await resolveMemberOrganizationById({
          id: targetOrganizationId,
          userId: userContext.userId,
          tx,
        });
      }

      const workspace = await resolveWorkspaceForContextOrNotFound(
        userContext.userId,
        targetOrganizationId ?? null,
        tx,
      );

      if (accessibleJob.projectId) {
        await requireNotCmoProject(
          accessibleJob.projectId,
          accessibleJob.workspaceId,
          tx,
        );
      }

      if (txNetworkDb) {
        await txNetworkDb.job.update({
          where: {
            id,
          },
          data: {
            workspaceId: workspace.id,
            projectId: null,
          },
        });
      } else {
        const updatedAt = new Date();
        await tx.$executeRaw`
          UPDATE ${networkScope.networkTable("Job")}
          SET "workspaceId" = ${workspace.id}::uuid,
              "projectId" = NULL,
              "updatedAt" = ${updatedAt}
          WHERE "id" = ${id}
        `;
      }

      const updatedJob = txNetworkDb
        ? await txNetworkDb.job.findUnique({
            where: { id },
            include: jobInclude,
          })
        : await readJobDetailsOnSplitTx(tx, networkScope, id);

      if (!updatedJob) {
        throw notFound("Job not found");
      }

      return serializeJobDetails(
        mapJobWithStatus(updatedJob),
        networkScope.network,
      );
    }, "Job changed by a concurrent request. Please retry.");

    return ok(c, jobSchema.parse(job));
  });
}
