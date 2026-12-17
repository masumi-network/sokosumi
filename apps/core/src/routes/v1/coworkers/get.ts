import { createRoute, z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";

import { convertCentsToCredits } from "@sokosumi/utils";

import { buildCoworkerUsableInWorkspaceWhere } from "@/helpers/access-control";
import {
  coworkerInclude,
  mapCoworker,
  mapManagedCoworker,
} from "@/helpers/coworker";
import { COWORKER_CAPABILITIES } from "@/helpers/coworker-capability";
import {
  computeSuggestedTaskCapCents,
  getCoworkerRollingSpendCents,
  optionalCentsToCredits,
} from "@/helpers/coworker-grants";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import {
  deduplicateQueryValues,
  preprocessMultiValueQueryInput,
} from "@/helpers/query-params";
import { ok } from "@/helpers/response";
import { buildAccessibleCoworkersWhere } from "@/helpers/vendor-membership";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { coworkerSchema } from "@/schemas/coworker.schema";

import { buildRuntimeCoworkerVisibilityWhere } from "./self-service";

const capabilityQuerySchema = z
  .preprocess(
    preprocessMultiValueQueryInput,
    z
      .array(z.enum(COWORKER_CAPABILITIES))
      .min(1)
      .optional()
      .transform(deduplicateQueryValues),
  )
  .openapi({
    param: { name: "capability", in: "query" },
    description:
      "Filter coworkers by capability. Supports repeated values and comma-separated lists. When multiple capabilities are provided, coworkers must support all of them.",
    example: "tasks,chat",
  });

const querySchema = z.object({
  scope: z
    .enum(["all", "whitelisted", "archived", "owned", "available"])
    .optional()
    .default("whitelisted")
    .openapi({
      param: { name: "scope", in: "query" },
      description:
        "Coworker visibility scope. Defaults to 'whitelisted'. Use 'all' for all active coworkers, 'archived' for archived coworkers, 'owned' for active coworkers accessible via vendor membership (vendor admin: all vendor coworkers; developer: assigned only; user-authenticated only), or 'available' for coworkers usable in the active workspace (global whitelist or GRANTED workspace access; user auth + workspace context required).",
      example: "whitelisted",
    }),
  capability: capabilityQuerySchema,
});

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "get",
    path: "/",
    description: "List available coworkers",
    tags: ["Coworkers"],
    request: {
      query: querySchema,
    },
    responses: {
      200: jsonSuccessResponse(z.array(coworkerSchema), "Retrieve coworkers", {
        data: [],
        meta: {
          timestamp: "2025-01-01T00:00:00.000Z",
          requestId: "550e8400-e29b-41d4-a716-446655440000",
        },
      }),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { scope, capability } = c.req.valid("query");
    const { authContext } = c.var;

    let baseScope: Prisma.CoworkerWhereInput;
    if (scope === "owned") {
      const userAuthContext = requireUserAuthContext(authContext);
      baseScope = {
        archivedAt: null,
        ...buildAccessibleCoworkersWhere(userAuthContext.userId),
      };
    } else if (scope === "available") {
      requireUserAuthContext(authContext);
      const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
      baseScope = buildCoworkerUsableInWorkspaceWhere(
        workspaceContext.workspaceId,
      );
    } else if (scope === "archived") {
      baseScope = { archivedAt: { not: null } };
    } else {
      baseScope = {
        archivedAt: null,
        ...(scope === "whitelisted" ? { isWhitelisted: true } : {}),
      };
    }
    // `owned` and `available` already limit rows to the caller's own.
    const visibility =
      scope === "owned" || scope === "available"
        ? null
        : buildRuntimeCoworkerVisibilityWhere(authContext);
    const where: Prisma.CoworkerWhereInput = {
      ...baseScope,
      ...(capability ? { capabilities: { hasEvery: capability } } : {}),
      ...(visibility ? { AND: [visibility] } : {}),
    };

    const coworkers = await prisma.coworker.findMany({
      where,
      orderBy: [{ priority: "desc" }, { slug: "asc" }],
      include: coworkerInclude,
    });

    if (scope === "available") {
      const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
      const coworkerIds = coworkers.map((item) => item.id);
      const grants = coworkerIds.length
        ? await prisma.coworkerGrant.findMany({
            where: {
              workspaceId: workspaceContext.workspaceId,
              coworkerId: { in: coworkerIds },
            },
          })
        : [];
      const grantByCoworkerId = new Map(
        grants.map((grant) => [grant.coworkerId, grant]),
      );

      const enriched = await Promise.all(
        coworkers.map(async (item) => {
          const base = mapCoworker(item);
          const grant = grantByCoworkerId.get(item.id) ?? null;
          const [rolling, suggestedCents] = await Promise.all([
            getCoworkerRollingSpendCents({
              coworkerId: item.id,
              workspaceId: workspaceContext.workspaceId,
              networkScope: c.var.networkScope,
            }),
            computeSuggestedTaskCapCents({
              coworkerId: item.id,
              workspaceId: workspaceContext.workspaceId,
              defaultTaskMaxCents: grant?.defaultTaskMaxCents ?? null,
              networkScope: c.var.networkScope,
            }),
          ]);
          return {
            ...base,
            workspaceGrant: grant
              ? {
                  status: grant.status,
                  pausedAt: grant.pausedAt,
                  spendPolicy: grant.spendPolicy,
                  defaultTaskMaxCredits: optionalCentsToCredits(
                    grant.defaultTaskMaxCents,
                  ),
                  maxDailyCredits: optionalCentsToCredits(grant.maxDailyCents),
                  maxMonthlyCredits: optionalCentsToCredits(
                    grant.maxMonthlyCents,
                  ),
                  spent24hCredits: convertCentsToCredits(rolling.spent24hCents),
                }
              : null,
            suggestedTaskMaxCredits: convertCentsToCredits(suggestedCents),
          };
        }),
      );
      return ok(c, enriched);
    }

    return ok(
      c,
      scope === "owned"
        ? coworkers.map(mapManagedCoworker)
        : coworkers.map(mapCoworker),
    );
  });
}
