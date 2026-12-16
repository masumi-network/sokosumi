import { createRoute } from "@hono/zod-openapi";

import { selfServiceCoworkerWhere } from "@/helpers/coworker";
import { badRequest, forbidden, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import {
  COWORKER_API_KEY_START_LENGTH,
  generateCoworkerApiKeyToken,
  hashApiKey,
} from "@/lib/coworker-api-key";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole } from "@/middleware/auth";
import {
  createCoworkerApiKeyRequestSchema,
  createCoworkerApiKeyResponseSchema,
} from "@/schemas/coworker-api-key.schema";

import { requireCoworkerManagementAccess } from "../../coworker-management-access";
import { paramsSchema } from "../schema";

const route = createRoute({
  method: "post",
  path: "/{id}/api-keys",
  description:
    "Create coworker API key. On a Coworker with a runtime owner, anyone but a platform admin may create only chat runtime keys (`chatRoomId`).",
  tags: ["Coworkers"],
  request: {
    params: paramsSchema,
    body: {
      content: {
        "application/json": {
          schema: createCoworkerApiKeyRequestSchema,
        },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(
      createCoworkerApiKeyResponseSchema,
      "Create coworker API key",
      {
        data: {
          id: "cokey_123",
          token: "coworker_super_secret_token",
          name: "Production key",
          expiresAt: "2026-12-31T23:59:59.000Z",
        },
        meta: {
          timestamp: "2026-01-01T00:00:00.000Z",
          requestId: "550e8400-e29b-41d4-a716-446655440000",
        },
      },
    ),
    400: jsonErrorResponse(
      "The Coworker or Room cannot take a chat runtime key",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const caller = await requireCoworkerManagementAccess(c.var.authContext, id);
    const body = c.req.valid("json");
    const chatRoomId = body.chatRoomId ?? null;
    // Read only for a chat runtime key: it refuses a Network the caller may not use.
    const network = chatRoomId ? c.var.networkScope.network : null;

    const token = generateCoworkerApiKeyToken();
    const keyHash = await hashApiKey(token);
    const keyStart = token.slice(0, COWORKER_API_KEY_START_LENGTH);

    const apiKey = await prisma.$transaction(async (tx) => {
      // UPDATE acquires a row lock so archive cannot interleave between check and create.
      const activeCoworkerCount = await tx.coworker.updateMany({
        where: {
          id,
          archivedAt: null,
        },
        data: {
          updatedAt: new Date(),
        },
      });

      if (activeCoworkerCount.count === 0) {
        throw notFound("Coworker not found");
      }

      // A self-service Coworker acts only through its chat runtime: any
      // other key could call Task and chat routes as the Coworker.
      if (!chatRoomId && !hasAdminRole(caller.role)) {
        const pull = await tx.coworker.findFirst({
          where: { id, ...selfServiceCoworkerWhere },
          select: { id: true },
        });
        if (pull) {
          throw forbidden(
            "A Coworker answered by a local runtime takes only chat runtime keys (chatRoomId). Ask a platform admin for any other key.",
          );
        }
      }

      if (chatRoomId) {
        const room = await tx.chatRoom.findFirst({
          where: {
            id: chatRoomId,
            kind: "channel",
            archivedAt: null,
            organizationId: { not: null },
            discoverability: { in: ["public", "private"] },
            // The key's holder reads the Room's context: only its owner, in the Room.
            userMembers: { some: { userId: caller.userId } },
            coworkerMembers: {
              some: {
                coworkerId: id,
                coworker: { chatRuntimeOwnerUserId: caller.userId },
              },
            },
          },
          select: { id: true },
        });
        if (!room) {
          throw badRequest(
            "Only the Coworker's runtime owner can create its chat runtime key, for an internal channel both are in",
          );
        }
        // Rotation: the earlier key's claims stop at its next write. Per Network,
        // so a Preprod key leaves the Mainnet runtime running.
        await tx.coworkerApiKey.updateMany({
          where: { coworkerId: id, chatRoomId, network, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      return await tx.coworkerApiKey.create({
        data: {
          coworkerId: id,
          chatRoomId,
          network,
          name: body.name ?? null,
          keyHash,
          keyStart,
          expiresAt:
            body.expiresAt === undefined || body.expiresAt === null
              ? null
              : new Date(body.expiresAt),
          revokedAt: null,
        },
        select: {
          id: true,
          name: true,
          expiresAt: true,
          chatRoomId: true,
        },
      });
    });

    return created(
      c,
      createCoworkerApiKeyResponseSchema.parse({
        id: apiKey.id,
        token,
        name: apiKey.name,
        expiresAt: apiKey.expiresAt,
        chatRoomId: apiKey.chatRoomId,
      }),
    );
  });
}
