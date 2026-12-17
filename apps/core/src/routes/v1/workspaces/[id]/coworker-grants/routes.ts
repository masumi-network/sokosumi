import { createRoute, z } from "@hono/zod-openapi";
import { MemberRole } from "@sokosumi/database";

import {
  computeSuggestedTaskCapCents,
  coworkerGrantInclude,
  getCoworkerRollingSpendCents,
  mapCoworkerGrantToDto,
  optionalCreditsToCents,
  pauseCoworkerGrant,
  resumeCoworkerGrant,
  revokeCoworkerGrant,
  upsertCoworkerGrant,
} from "@/helpers/coworker-grants";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { requireWorkspacePersonApproval } from "@/helpers/workspace-approval-web-path";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import {
  coworkerGrantSchema,
  upsertCoworkerGrantRequestSchema,
  workspaceCoworkerGrantsResponseSchema,
} from "@/schemas/coworker-grant.schema";

import {
  requireWorkspaceConsentAccess,
  workspaceConsentParamsSchema,
} from "../ad-data-consent/access";

const coworkerGrantParamsSchema = z.object({
  id: z.uuid().openapi({ param: { name: "id", in: "path" } }),
  coworkerId: z
    .string()
    .min(1)
    .openapi({
      param: { name: "coworkerId", in: "path" },
    }),
});

const listRoute = createRoute({
  method: "get",
  path: "/{id}/coworker-grants",
  operationId: "listWorkspaceCoworkerGrants",
  description:
    "List Coworker grants, rolling spend meters, and third-party task policy for a workspace",
  tags: ["Workspaces"],
  request: { params: workspaceConsentParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      workspaceCoworkerGrantsResponseSchema,
      "Workspace Coworker grants",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

const upsertRoute = createRoute({
  method: "put",
  path: "/{id}/coworker-grants/{coworkerId}",
  operationId: "upsertWorkspaceCoworkerGrant",
  description:
    "Create or update a per-Coworker grant, scopes, spend policy, and optional credit caps in a workspace",
  tags: ["Workspaces"],
  request: {
    params: coworkerGrantParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: upsertCoworkerGrantRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(coworkerGrantSchema, "Upserted Coworker grant"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

const pauseRoute = createRoute({
  method: "post",
  path: "/{id}/coworker-grants/{coworkerId}/pause",
  operationId: "pauseWorkspaceCoworkerGrant",
  description:
    "Pause a Coworker in this workspace, blocking debits, approvals, schedules, and chat replies",
  tags: ["Workspaces"],
  request: { params: coworkerGrantParamsSchema },
  responses: {
    200: jsonSuccessResponse(coworkerGrantSchema, "Paused Coworker grant"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

const resumeRoute = createRoute({
  method: "post",
  path: "/{id}/coworker-grants/{coworkerId}/resume",
  operationId: "resumeWorkspaceCoworkerGrant",
  description: "Resume a paused Coworker grant in this workspace",
  tags: ["Workspaces"],
  request: { params: coworkerGrantParamsSchema },
  responses: {
    200: jsonSuccessResponse(coworkerGrantSchema, "Resumed Coworker grant"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

const revokeRoute = createRoute({
  method: "post",
  path: "/{id}/coworker-grants/{coworkerId}/revoke",
  operationId: "revokeWorkspaceCoworkerGrant",
  description:
    "Revoke a Coworker grant, canceling pending approvals and GRANT_PENDING tasks, ending schedules, and detaching chat rooms",
  tags: ["Workspaces"],
  request: { params: coworkerGrantParamsSchema },
  responses: {
    200: jsonSuccessResponse(coworkerGrantSchema, "Revoked Coworker grant"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(listRoute, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");
    await requireWorkspaceConsentAccess({
      workspaceId: id,
      userId: userContext.userId,
      allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
    });

    const workspace = await prisma.workspace.findUnique({
      where: { id },
      select: { id: true, thirdPartyCoworkerTaskPolicy: true },
    });
    if (!workspace) {
      throw notFound("Workspace not found");
    }

    const grants = await prisma.coworkerGrant.findMany({
      where: { workspaceId: id },
      include: coworkerGrantInclude,
      orderBy: [{ updatedAt: "desc" }],
    });

    const dtos = await Promise.all(
      grants.map(async (grant) => {
        const [rolling, suggestedTaskMaxCents] = await Promise.all([
          getCoworkerRollingSpendCents({
            coworkerId: grant.coworkerId,
            workspaceId: id,
            networkScope: c.var.networkScope,
          }),
          computeSuggestedTaskCapCents({
            coworkerId: grant.coworkerId,
            workspaceId: id,
            defaultTaskMaxCents: grant.defaultTaskMaxCents,
            networkScope: c.var.networkScope,
          }),
        ]);
        return mapCoworkerGrantToDto(grant, {
          spent24hCents: rolling.spent24hCents,
          spent30dCents: rolling.spent30dCents,
          suggestedTaskMaxCents,
        });
      }),
    );

    return ok(
      c,
      workspaceCoworkerGrantsResponseSchema.parse({
        workspaceId: workspace.id,
        thirdPartyCoworkerTaskPolicy: workspace.thirdPartyCoworkerTaskPolicy,
        grants: dtos,
      }),
    );
  });

  app.openapi(upsertRoute, async (c) => {
    const { id, coworkerId } = c.req.valid("param");
    // A person grants or raises spend authority in Sokosumi (ADR 0077).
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

    const grant = await upsertCoworkerGrant({
      coworkerId,
      workspaceId: id,
      actorUserId: userContext.userId,
      status: body.status,
      scopes: body.scopes,
      spendPolicy: body.spendPolicy,
      maxPerChargeCents: optionalCreditsToCents(body.maxPerChargeCredits),
      maxDailyCents: optionalCreditsToCents(body.maxDailyCredits),
      maxMonthlyCents: optionalCreditsToCents(body.maxMonthlyCredits),
      defaultTaskMaxCents: optionalCreditsToCents(body.defaultTaskMaxCredits),
      expiresAt:
        body.expiresAt === undefined
          ? undefined
          : body.expiresAt === null
            ? null
            : new Date(body.expiresAt),
    });

    const [rolling, suggestedTaskMaxCents] = await Promise.all([
      getCoworkerRollingSpendCents({
        coworkerId,
        workspaceId: id,
        networkScope: c.var.networkScope,
      }),
      computeSuggestedTaskCapCents({
        coworkerId,
        workspaceId: id,
        defaultTaskMaxCents: grant.defaultTaskMaxCents,
        networkScope: c.var.networkScope,
      }),
    ]);

    return ok(
      c,
      coworkerGrantSchema.parse(
        mapCoworkerGrantToDto(grant, {
          spent24hCents: rolling.spent24hCents,
          spent30dCents: rolling.spent30dCents,
          suggestedTaskMaxCents,
        }),
      ),
    );
  });

  app.openapi(pauseRoute, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id, coworkerId } = c.req.valid("param");
    await requireWorkspaceConsentAccess({
      workspaceId: id,
      userId: userContext.userId,
      allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
    });

    const grant = await prisma.$transaction((tx) =>
      pauseCoworkerGrant(
        { coworkerId, workspaceId: id, actorUserId: userContext.userId },
        tx,
      ),
    );
    const [rolling, suggestedTaskMaxCents] = await Promise.all([
      getCoworkerRollingSpendCents({
        coworkerId,
        workspaceId: id,
        networkScope: c.var.networkScope,
      }),
      computeSuggestedTaskCapCents({
        coworkerId,
        workspaceId: id,
        defaultTaskMaxCents: grant.defaultTaskMaxCents,
        networkScope: c.var.networkScope,
      }),
    ]);

    return ok(
      c,
      coworkerGrantSchema.parse(
        mapCoworkerGrantToDto(grant, {
          spent24hCents: rolling.spent24hCents,
          spent30dCents: rolling.spent30dCents,
          suggestedTaskMaxCents,
        }),
      ),
    );
  });

  app.openapi(resumeRoute, async (c) => {
    const { id, coworkerId } = c.req.valid("param");
    // A person resumes a paused grant in Sokosumi (ADR 0077).
    const userContext = await requireWorkspacePersonApproval(
      c.var.authContext,
      id,
    );
    await requireWorkspaceConsentAccess({
      workspaceId: id,
      userId: userContext.userId,
      allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
    });

    const grant = await resumeCoworkerGrant({ coworkerId, workspaceId: id });
    const [rolling, suggestedTaskMaxCents] = await Promise.all([
      getCoworkerRollingSpendCents({
        coworkerId,
        workspaceId: id,
        networkScope: c.var.networkScope,
      }),
      computeSuggestedTaskCapCents({
        coworkerId,
        workspaceId: id,
        defaultTaskMaxCents: grant.defaultTaskMaxCents,
        networkScope: c.var.networkScope,
      }),
    ]);

    return ok(
      c,
      coworkerGrantSchema.parse(
        mapCoworkerGrantToDto(grant, {
          spent24hCents: rolling.spent24hCents,
          spent30dCents: rolling.spent30dCents,
          suggestedTaskMaxCents,
        }),
      ),
    );
  });

  app.openapi(revokeRoute, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id, coworkerId } = c.req.valid("param");
    await requireWorkspaceConsentAccess({
      workspaceId: id,
      userId: userContext.userId,
      allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
    });

    const grant = await prisma.$transaction((tx) =>
      revokeCoworkerGrant(
        { coworkerId, workspaceId: id, actorUserId: userContext.userId },
        tx,
      ),
    );
    const [rolling, suggestedTaskMaxCents] = await Promise.all([
      getCoworkerRollingSpendCents({
        coworkerId,
        workspaceId: id,
        networkScope: c.var.networkScope,
      }),
      computeSuggestedTaskCapCents({
        coworkerId,
        workspaceId: id,
        defaultTaskMaxCents: grant.defaultTaskMaxCents,
        networkScope: c.var.networkScope,
      }),
    ]);

    return ok(
      c,
      coworkerGrantSchema.parse(
        mapCoworkerGrantToDto(grant, {
          spent24hCents: rolling.spent24hCents,
          spent30dCents: rolling.spent30dCents,
          suggestedTaskMaxCents,
        }),
      ),
    );
  });
}
