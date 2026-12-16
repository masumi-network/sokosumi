import { createRoute } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";

import {
  coworkerInclude,
  mapCoworker,
  mapManagedCoworker,
} from "@/helpers/coworker";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { buildAccessibleCoworkersWhere } from "@/helpers/vendor-membership";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { coworkerSchema } from "@/schemas/coworker.schema";

import { buildRuntimeCoworkerVisibilityWhere } from "../self-service";
import { getCoworkerByIdQuerySchema, paramsSchema } from "./schema";

const route = createRoute({
  method: "get",
  path: "/{id}",
  description: "Retrieve coworker by ID",
  tags: ["Coworkers"],
  request: {
    params: paramsSchema,
    query: getCoworkerByIdQuerySchema,
  },
  responses: {
    200: jsonSuccessResponse(coworkerSchema, "Retrieve coworker", {
      data: {
        id: "cow_123",
        archivedAt: null,
        priority: 10,
        slug: "ops-agent",
        name: "Ops Agent",
        isWhitelisted: true,
        caption: "Senior Campaign Partner",
        vendor: {
          id: "01960001-0001-7001-8001-000000000001",
          createdAt: "2025-01-01T00:00:00.000Z",
          updatedAt: "2025-01-01T00:00:00.000Z",
          name: "Serviceplan",
          slug: "serviceplan",
          logos: {
            light: "https://example.com/company-logo",
            dark: null,
          },
        },
        url: "https://example.com",
        baseURL: "https://responses.example.com/v1",
        description: "Ops helper",
        capabilities: ["chat", "tasks"],
        image: "https://example.com/logo",
        metadata: {
          channels: {
            email: "foo@bar.com",
            whatsapp: "+49151xxxx",
          },
        },
        createdAt: "2025-01-01T00:00:00.000Z",
        updatedAt: "2025-01-01T00:00:00.000Z",
      },
      meta: {
        timestamp: "2025-01-01T00:00:00.000Z",
        requestId: "550e8400-e29b-41d4-a716-446655440000",
      },
    }),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { scope } = c.req.valid("query");
    const { authContext } = c.var;

    const visibility = buildRuntimeCoworkerVisibilityWhere(authContext);
    let where: Prisma.CoworkerWhereInput = {
      id,
      ...(visibility ? { AND: [visibility] } : {}),
    };
    if (scope === "owned") {
      const userAuthContext = requireUserAuthContext(authContext);
      where = {
        id,
        archivedAt: null,
        ...buildAccessibleCoworkersWhere(userAuthContext.userId),
      };
    }

    const coworker = await prisma.coworker.findFirst({
      where,
      include: coworkerInclude,
    });

    if (!coworker) {
      throw notFound("Coworker not found");
    }

    return ok(
      c,
      scope === "owned" ? mapManagedCoworker(coworker) : mapCoworker(coworker),
    );
  });
}
