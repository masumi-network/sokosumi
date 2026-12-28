import { createRoute } from "@hono/zod-openapi";
import { MemberRole } from "@sokosumi/database";

import { badRequest } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { resolveMemberOrganizationById } from "@/helpers/organization";
import { ok } from "@/helpers/response";
import {
  approveVendorGrantInWorkspace,
  toVendorGrantApiShape,
} from "@/helpers/vendor-grants";
import { requireOrganizationPersonApproval } from "@/helpers/workspace-approval-web-path";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { vendorGrantSchema } from "@/schemas/vendor-grant.schema";
import { organizationVendorGrantParamsSchema } from "../../../../params";

const route = createRoute({
  method: "post",
  path: "/{id}/vendor-grants/{grantId}/approve",
  description:
    "Approve a vendor workspace grant (PENDING / DENIED / REVOKED → GRANTED). Unparks tasks awaiting this grant. Owner/admin only.",
  tags: ["Organizations"],
  request: { params: organizationVendorGrantParamsSchema },
  responses: {
    200: jsonSuccessResponse(vendorGrantSchema, "Grant approved"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id, grantId } = c.req.valid("param");
    // A person approves in Sokosumi; agents may only ask, deny or revoke (ADR 0077).
    const userContext = await requireOrganizationPersonApproval(
      c.var.authContext,
      id,
    );

    await resolveMemberOrganizationById({
      id,
      userId: userContext.userId,
      tx: prisma,
      allowedRoles: [MemberRole.OWNER, MemberRole.ADMIN],
    });

    const workspace = await prisma.workspace.findUnique({
      where: { organizationId: id },
      select: { id: true },
    });

    if (!workspace) {
      throw badRequest("Organization workspace not found");
    }

    const grant = await prisma.$transaction(async (tx) =>
      approveVendorGrantInWorkspace(
        {
          grantId,
          workspaceId: workspace.id,
          resolvedById: userContext.userId,
        },
        tx,
      ),
    );

    return ok(c, vendorGrantSchema.parse(toVendorGrantApiShape(grant)));
  });
}
