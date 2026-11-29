import { z } from "@hono/zod-openapi";
import { VendorGrantStatus } from "@sokosumi/database";

import { dateTimeSchema } from "@/helpers/datetime.js";
import { VendorPermissionApi } from "@/helpers/vendor-grants";

const vendorPermissionSchema = z
  .literal(VendorPermissionApi.WORKSPACE)
  .openapi({ example: VendorPermissionApi.WORKSPACE });

export const vendorGrantStatusSchema = z
  .enum(VendorGrantStatus)
  .openapi({ example: VendorGrantStatus.PENDING });

export const vendorGrantSchema = z
  .object({
    id: z
      .string()
      .uuid()
      .openapi({ example: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
    vendorId: z.string().uuid(),
    vendorName: z.string().openapi({ example: "Acme Agents" }),
    vendorSlug: z.string().openapi({ example: "acme-agents" }),
    workspaceId: z.string().uuid(),
    permission: vendorPermissionSchema,
    status: vendorGrantStatusSchema,
    requestedByUserId: z.string().nullable(),
    resolvedAt: dateTimeSchema.nullable(),
    resolvedById: z.string().nullable(),
    grantedOnWorkspaceCreate: z.boolean().openapi({
      description:
        "True only when Sokosumi granted this access itself while creating the workspace. False when a person granted it, and for grants made before Sokosumi recorded this.",
    }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("VendorGrant");

export const vendorGrantsSchema = z.array(vendorGrantSchema);

export const createVendorGrantRequestSchema = z.object({
  vendorId: z.string().uuid(),
});
