import { createRoute } from "@hono/zod-openapi";

import { badRequest, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  CHAT_RUNTIME_KEY_LIFETIME_MESSAGE,
  coworkerApiKeySchema,
  isWithinChatRuntimeKeyLifetime,
  updateCoworkerApiKeyRequestSchema,
} from "@/schemas/coworker-api-key.schema";

import { requireCoworkerManagementAccess } from "../../coworker-management-access";
import { apiKeyParamsSchema } from "../schema";

const route = createRoute({
  method: "patch",
  path: "/{id}/api-keys/{keyId}",
  description: "Update coworker API key metadata",
  tags: ["Coworkers"],
  request: {
    params: apiKeyParamsSchema,
    body: {
      content: {
        "application/json": {
          schema: updateCoworkerApiKeyRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(coworkerApiKeySchema, "Update coworker API key"),
    400: jsonErrorResponse(
      "A chat runtime key expires within 365 days of the update",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, keyId } = c.req.valid("param");
    await requireCoworkerManagementAccess(c.var.authContext, id);
    const body = c.req.valid("json");

    const apiKey = await prisma.$transaction(async (tx) => {
      if (body.expiresAt && !isWithinChatRuntimeKeyLifetime(body.expiresAt)) {
        const chatKey = await tx.coworkerApiKey.findFirst({
          where: { id: keyId, coworkerId: id, chatRoomId: { not: null } },
          select: { id: true },
        });
        if (chatKey) throw badRequest(CHAT_RUNTIME_KEY_LIFETIME_MESSAGE);
      }
      const updatedResult = await tx.coworkerApiKey.updateMany({
        where: {
          id: keyId,
          coworkerId: id,
          coworker: {
            archivedAt: null,
          },
          // A chat runtime key always expires.
          ...(body.expiresAt === null && { chatRoomId: null }),
        },
        data: {
          ...(body.name !== undefined && { name: body.name }),
          ...(body.expiresAt !== undefined && {
            expiresAt:
              body.expiresAt === null ? null : new Date(body.expiresAt),
          }),
        },
      });

      if (updatedResult.count === 0) {
        throw notFound("Coworker API key not found");
      }

      const updatedKey = await tx.coworkerApiKey.findFirst({
        where: {
          id: keyId,
          coworkerId: id,
          coworker: {
            archivedAt: null,
          },
        },
        select: {
          id: true,
          coworkerId: true,
          name: true,
          keyStart: true,
          expiresAt: true,
          revokedAt: true,
          lastUsedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      if (!updatedKey) {
        throw notFound("Coworker API key not found");
      }

      return updatedKey;
    });

    return ok(c, coworkerApiKeySchema.parse(apiKey));
  });
}
