import { createRoute } from "@hono/zod-openapi";

import { sharedTable } from "@sokosumi/database/sql-tables";

import { badRequest, forbidden, notFound } from "@/helpers/error";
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

const EXPIRED_CHAT_KEY_MESSAGE =
  "This chat runtime key is expired or revoked. Create a new one for the Room.";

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
      "A chat runtime key cannot be renewed: expired, revoked, no expiry, or more than 365 days after its creation",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, keyId } = c.req.valid("param");
    const { userId } = await requireCoworkerManagementAccess(
      c.var.authContext,
      id,
    );
    const body = c.req.valid("json");

    const apiKey = await prisma.$transaction(async (tx) => {
      let renewedChatKey = false;
      if (body.expiresAt !== undefined) {
        const chatKey = await tx.coworkerApiKey.findFirst({
          where: { id: keyId, coworkerId: id, chatRoomId: { not: null } },
          select: {
            createdAt: true,
            expiresAt: true,
            revokedAt: true,
            coworker: { select: { chatRuntimeOwnerUserId: true } },
          },
        });
        if (chatKey) {
          if (chatKey.coworker?.chatRuntimeOwnerUserId !== userId) {
            throw forbidden(
              "Only the Coworker's runtime owner renews its chat key",
            );
          }
          if (
            chatKey.revokedAt ||
            !chatKey.expiresAt ||
            chatKey.expiresAt.getTime() <= Date.now()
          ) {
            throw badRequest(EXPIRED_CHAT_KEY_MESSAGE);
          }
          if (
            body.expiresAt === null ||
            !isWithinChatRuntimeKeyLifetime(
              body.expiresAt,
              chatKey.createdAt.getTime(),
            )
          ) {
            throw badRequest(CHAT_RUNTIME_KEY_LIFETIME_MESSAGE);
          }
          // The write holds what the read saw, on the database clock: a key
          // that expires or is revoked meanwhile is not brought back.
          await tx.$queryRaw`
            SELECT "id" FROM ${sharedTable("coworker_api_key")}
            WHERE "id" = ${keyId} AND "coworkerId" = ${id}
            FOR NO KEY UPDATE
          `;
          const renewed = await tx.$executeRaw`
            UPDATE ${sharedTable("coworker_api_key")} AS k
            SET "expiresAt" = ${new Date(body.expiresAt)},
                "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
            FROM ${sharedTable("coworker")} AS c
            WHERE k."id" = ${keyId}
              AND k."coworkerId" = ${id}
              AND k."chatRoomId" IS NOT NULL
              AND k."revokedAt" IS NULL
              AND k."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
              AND c."id" = k."coworkerId"
              AND c."archivedAt" IS NULL
              AND c."chatRuntimeOwnerUserId" = ${userId}
          `;
          if (renewed === 0) throw badRequest(EXPIRED_CHAT_KEY_MESSAGE);
          renewedChatKey = true;
        }
      }
      const updatedResult = await tx.coworkerApiKey.updateMany({
        where: {
          id: keyId,
          coworkerId: id,
          coworker: {
            archivedAt: null,
          },
        },
        data: {
          ...(body.name !== undefined && { name: body.name }),
          ...(body.expiresAt !== undefined &&
            !renewedChatKey && {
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
