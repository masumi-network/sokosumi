import { createRoute } from "@hono/zod-openapi";
import { MemberRole } from "@sokosumi/database";

import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { requireWorkspacePersonApproval } from "@/helpers/workspace-approval-web-path";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import {
  patchWorkspaceThirdPartyPolicyRequestSchema,
  workspaceThirdPartyPolicySchema,
} from "@/schemas/coworker-grant.schema";

import {
  requireWorkspaceConsentAccess,
  workspaceConsentParamsSchema,
} from "../ad-data-consent/access";

const getRoute = createRoute({
  method: "get",
  path: "/{id}/third-party-coworker-policy",
  operationId: "getWorkspaceThirdPartyCoworkerPolicy",
  description:
    "Read the workspace policy for adding third-party Coworkers to Tasks",
  tags: ["Workspaces"],
  request: { params: workspaceConsentParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      workspaceThirdPartyPolicySchema,
      "Workspace third-party coworker policy",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

const patchRoute = createRoute({
  method: "patch",
  path: "/{id}/third-party-coworker-policy",
  operationId: "patchWorkspaceThirdPartyCoworkerPolicy",
  description:
    "Update the workspace policy for adding third-party Coworkers to Tasks",
  tags: ["Workspaces"],
  request: {
    params: workspaceConsentParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: patchWorkspaceThirdPartyPolicyRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      workspaceThirdPartyPolicySchema,
      "Updated workspace third-party coworker policy",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(getRoute, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");
    await requireWorkspaceConsentAccess({
      workspaceId: id,
      userId: userContext.userId,
      allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN, MemberRole.MEMBER],
    });

    const workspace = await prisma.workspace.findUnique({
      where: { id },
      select: { id: true, thirdPartyCoworkerTaskPolicy: true },
    });
    if (!workspace) {
      throw notFound("Workspace not found");
    }

    return ok(
      c,
      workspaceThirdPartyPolicySchema.parse({
        workspaceId: workspace.id,
        thirdPartyCoworkerTaskPolicy: workspace.thirdPartyCoworkerTaskPolicy,
      }),
    );
  });

  app.openapi(patchRoute, async (c) => {
    const { id } = c.req.valid("param");
    // A person changes third-party coworker workspace policy in Sokosumi (ADR 0077).
    const userContext = await requireWorkspacePersonApproval(
      c.var.authContext,
      id,
    );
    const body = c.req.valid("json");
    await requireWorkspaceConsentAccess({
      workspaceId: id,
      userId: userContext.userId,
      allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
    });

    const updated = await prisma.workspace.update({
      where: { id },
      data: {
        thirdPartyCoworkerTaskPolicy: body.thirdPartyCoworkerTaskPolicy,
      },
      select: { id: true, thirdPartyCoworkerTaskPolicy: true },
    });

    return ok(
      c,
      workspaceThirdPartyPolicySchema.parse({
        workspaceId: updated.id,
        thirdPartyCoworkerTaskPolicy: updated.thirdPartyCoworkerTaskPolicy,
      }),
    );
  });
}
