import { createRoute } from "@hono/zod-openapi";
import { sharedTable } from "@sokosumi/database/sql-tables";

import {
  coworkerInclude,
  mapManagedCoworker,
  RETIRED_RUNTIME_COWORKER_METADATA,
} from "@/helpers/coworker";
import { badRequest, notFound, unprocessableEntity } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { nullableJsonInput } from "@/helpers/prisma-json";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireAdminAuthContext } from "@/middleware/auth";
import {
  type CoworkerMetadata,
  coworkerSchema,
} from "@/schemas/coworker.schema";
import {
  buildCoworkerMutationWhere,
  requireCoworkerManagementAccess,
} from "../coworker-management-access";

import { mergeCoworkerMetadata, normalizeCoworkerMetadata } from "../metadata";
import { patchCoworkerRequestSchema } from "../schema";
import { requireSelfServicePatch } from "../self-service";
import { paramsSchema } from "./schema";

const route = createRoute({
  method: "patch",
  path: "/{id}",
  description: "Update coworker metadata",
  tags: ["Coworkers"],
  request: {
    params: paramsSchema,
    body: {
      content: {
        "application/json": {
          schema: patchCoworkerRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(coworkerSchema, "Update coworker"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const userAuth = await requireCoworkerManagementAccess(
      c.var.authContext,
      id,
    );
    const body = c.req.valid("json");
    const admin = hasAdminRole(userAuth.role);
    const mutationWhere = buildCoworkerMutationWhere(id, admin);

    if (
      body.priority !== undefined ||
      body.chatRuntimeOwnerUserId !== undefined
    ) {
      requireAdminAuthContext(c.var.authContext);
    }
    if (body.legacyUnrestricted !== undefined) {
      requireAdminAuthContext(c.var.authContext);
      if (body.legacyUnrestricted !== false) {
        throw unprocessableEntity(
          "legacyUnrestricted is one-way revocable and cannot be enabled via API",
        );
      }
    }
    if (
      body.chatRuntimeOwnerUserId &&
      !(await prisma.user.findUnique({
        where: { id: body.chatRuntimeOwnerUserId },
        select: { id: true },
      }))
    ) {
      throw badRequest("chatRuntimeOwnerUserId names no user");
    }

    const coworker = await prisma.$transaction(async (tx) => {
      // Locked before the owner is read: a concurrent owner change or key
      // creation (`api-keys` POST locks the same row) waits, so the
      // comparison below sees the owner this write replaces.
      await tx.$queryRaw`
        SELECT "id" FROM ${sharedTable("coworker")}
        WHERE "id" = ${id} FOR NO KEY UPDATE`;
      const existingCoworker = await tx.coworker.findFirst({
        where: mutationWhere,
        select: {
          metadata: true,
          chatRuntimeOwnerUserId: true,
        },
      });

      if (!existingCoworker) {
        throw notFound("Coworker not found");
      }
      // Read under the row lock, so a concurrent PATCH cannot slip a
      // provider URL or capability past the check.
      if (!admin) {
        requireSelfServicePatch(existingCoworker, body);
      }

      const normalizedMetadata =
        body.metadata === undefined
          ? undefined
          : normalizeCoworkerMetadata(
              body.metadata === null
                ? null
                : mergeCoworkerMetadata(
                    existingCoworker.metadata as CoworkerMetadata | null,
                    body.metadata,
                  ),
            );
      const existingMetadata = existingCoworker.metadata;
      const retired =
        existingMetadata !== null &&
        typeof existingMetadata === "object" &&
        !Array.isArray(existingMetadata) &&
        existingMetadata.retiredWithRuntimeOwner === true;
      const metadata = nullableJsonInput(
        retired && normalizedMetadata !== undefined
          ? { ...RETIRED_RUNTIME_COWORKER_METADATA, ...normalizedMetadata }
          : normalizedMetadata,
      );

      const updatedCount = await tx.coworker.updateMany({
        where: mutationWhere,
        data: {
          ...(body.name !== undefined && { name: body.name }),
          ...(body.caption !== undefined && { caption: body.caption }),
          ...(body.url !== undefined && { url: body.url }),
          ...(body.baseURL !== undefined && { baseURL: body.baseURL }),
          ...(body.description !== undefined && {
            description: body.description,
          }),
          ...(body.capabilities !== undefined && {
            capabilities: body.capabilities,
          }),
          ...(body.priority !== undefined && { priority: body.priority }),
          ...(body.legacyUnrestricted === false && {
            legacyUnrestricted: false,
          }),
          ...(body.chatRuntimeOwnerUserId !== undefined && {
            chatRuntimeOwnerUserId: body.chatRuntimeOwnerUserId,
          }),
          ...(metadata !== undefined && { metadata }),
        },
      });

      if (updatedCount.count === 0) {
        throw notFound("Coworker not found");
      }

      // A chat runtime key acts for the owner who minted it; a new owner starts with none.
      if (
        body.chatRuntimeOwnerUserId !== undefined &&
        body.chatRuntimeOwnerUserId !== existingCoworker.chatRuntimeOwnerUserId
      ) {
        await tx.coworkerApiKey.updateMany({
          where: { coworkerId: id, chatRoomId: { not: null }, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      const updatedCoworker = await tx.coworker.findFirst({
        where: mutationWhere,
        include: coworkerInclude,
      });

      if (!updatedCoworker) {
        throw notFound("Coworker not found");
      }

      return updatedCoworker;
    });

    return ok(c, mapManagedCoworker(coworker));
  });
}
