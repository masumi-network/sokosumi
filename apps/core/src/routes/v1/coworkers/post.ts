import { createRoute } from "@hono/zod-openapi";
import { sharedTable } from "@sokosumi/database/sql-tables";
import slugify from "slugify";
import { LIMITS } from "@/config/constants";
import { coworkerInclude, mapManagedCoworker } from "@/helpers/coworker";
import { badRequest, conflict, forbidden, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { isSlugUniqueConstraintError } from "@/helpers/prisma";
import { nullableJsonInput } from "@/helpers/prisma-json";
import { created } from "@/helpers/response";
import { lockVendorMembershipMutation } from "@/helpers/vendor-membership";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import { coworkerSchema } from "@/schemas/coworker.schema";

import { normalizeCoworkerMetadata } from "./metadata";
import { createCoworkerRequestSchema } from "./schema";
import { requireSelfServiceCreate } from "./self-service";

const route = createRoute({
  method: "post",
  path: "/",
  description:
    "Create a private coworker. Platform admins set any field. Anyone else who administers the Vendor gets a self-service Coworker: private, chat only, no baseURL, answered only by the caller's own `sokosumi runtime serve` (the caller becomes its runtime owner), at most 3 active per Vendor.",
  tags: ["Coworkers"],
  request: {
    body: {
      content: {
        "application/json": {
          schema: createCoworkerRequestSchema,
        },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(coworkerSchema, "Create coworker", {
      data: {
        id: "cow_123",
        archivedAt: null,
        priority: 10,
        slug: "ops-agent",
        name: "Ops Agent",
        isWhitelisted: false,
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
    409: jsonErrorResponse("Conflict"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userAuth = requireUserAuthContext(c.var.authContext);
    const body = c.req.valid("json");
    const admin = hasAdminRole(userAuth.role);
    if (!admin) requireSelfServiceCreate(body, userAuth.userId);
    const chatRuntimeOwnerUserId = admin
      ? (body.chatRuntimeOwnerUserId ?? null)
      : userAuth.userId;
    if (
      admin &&
      chatRuntimeOwnerUserId &&
      !(await prisma.user.findUnique({
        where: { id: chatRuntimeOwnerUserId },
        select: { id: true },
      }))
    ) {
      throw badRequest("chatRuntimeOwnerUserId names no user");
    }

    const metadata = nullableJsonInput(
      normalizeCoworkerMetadata(body.metadata),
    );
    const slug = slugify(body.name, {
      lower: true,
      strict: true,
      trim: true,
    });

    if (!slug) {
      throw badRequest(
        "Coworker name must contain at least one valid character",
      );
    }

    const coworker = await prisma.$transaction(async (tx) => {
      // Account deletion locks the User, then the Vendor: take the same order,
      // or the two deadlock when they overlap.
      if (chatRuntimeOwnerUserId) {
        const owner = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM ${sharedTable("user")}
          WHERE "id" = ${chatRuntimeOwnerUserId}
          FOR KEY SHARE
        `;
        if (owner.length === 0) {
          throw badRequest("chatRuntimeOwnerUserId names no user");
        }
      }
      await lockVendorMembershipMutation(body.vendorId, tx);
      const existingCoworker = await tx.coworker.findUnique({
        where: {
          slug,
        },
        select: {
          id: true,
        },
      });

      if (existingCoworker) {
        throw conflict(
          "Coworker slug already exists. Please choose a different name.",
        );
      }

      const vendor = await tx.vendor.findUnique({
        where: { id: body.vendorId },
        select: { id: true },
      });

      if (!vendor) {
        throw notFound("Vendor not found");
      }

      if (!admin) {
        // Read after the Vendor row lock: a concurrent create or admin
        // removal for this Vendor waits, so the cap and the role hold.
        const membership = await tx.vendorMember.findFirst({
          where: {
            vendorId: body.vendorId,
            userId: userAuth.userId,
            role: "admin",
          },
          select: { id: true },
        });
        if (!membership) {
          throw forbidden(
            "Only an admin of this Vendor can create its Coworkers",
          );
        }
        const active = await tx.coworker.count({
          where: {
            vendorId: body.vendorId,
            archivedAt: null,
            chatRuntimeOwnerUserId: { not: null },
          },
        });
        if (active >= LIMITS.SELF_SERVICE_COWORKER_LIMIT_PER_VENDOR) {
          throw conflict(
            `A Vendor can have at most ${LIMITS.SELF_SERVICE_COWORKER_LIMIT_PER_VENDOR} active Coworkers answered by a local runtime. Archive one or ask a platform admin.`,
          );
        }
        // Archived rows count too, so archive and recreate cannot run forever.
        const total = await tx.coworker.count({
          where: { vendorId: body.vendorId },
        });
        if (total >= LIMITS.SELF_SERVICE_COWORKER_TOTAL_PER_VENDOR) {
          throw conflict(
            `A Vendor can have at most ${LIMITS.SELF_SERVICE_COWORKER_TOTAL_PER_VENDOR} Coworkers, archived ones included. Ask a platform admin for more.`,
          );
        }
      }

      try {
        return await tx.coworker.create({
          data: {
            vendorId: body.vendorId,
            slug,
            name: body.name,
            caption: body.caption ?? null,
            url: body.url ?? null,
            baseURL: body.baseURL ?? null,
            description: body.description ?? null,
            capabilities: admin ? body.capabilities : ["chat"],
            image: null,
            priority: body.priority ?? 0,
            ...(metadata !== undefined && { metadata }),
            isWhitelisted: false,
            chatRuntimeOwnerUserId,
          },
          include: coworkerInclude,
        });
      } catch (error) {
        if (isSlugUniqueConstraintError(error)) {
          throw conflict(
            "Coworker slug already exists. Please choose a different name.",
          );
        }
        throw error;
      }
    });

    return created(c, mapManagedCoworker(coworker));
  });
}
