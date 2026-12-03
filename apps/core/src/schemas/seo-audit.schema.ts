import { z } from "@hono/zod-openapi";

import { LIMITS } from "@/config/constants";
import { dateTimeSchema } from "@/helpers/datetime";
import { cursorPaginationQuerySchema } from "./pagination.schema";
import { addSeoPageSchema, seoIdSchema } from "./project-seo.schema";
import { seoAnalysisOutputKindSchema } from "./seo-analysis-enums.schema";

/** The newest check of an Audit, so the list can say whether it runs, failed or when it last finished. */
export const seoAuditLastCheckSchema = z
  .object({
    kind: seoAnalysisOutputKindSchema,
    status: z.enum(["requested", "running", "completed", "failed"]),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SeoAuditLastCheck");

export const seoAuditSummarySchema = z
  .object({
    id: seoIdSchema,
    name: z.string(),
    projectId: seoIdSchema.nullable(),
    pageCount: z.number().int().nonnegative(),
    // The union, not `.nullable()`: the generated transformer then skips a null instead of reading its dates.
    lastCheck: z.union([seoAuditLastCheckSchema, z.null()]),
    hasActiveCheck: z.boolean().openapi({
      description:
        "A check of the Audit is in flight: its Task is open and not archived. Any check counts, not only the newest. It does not block a new check a person starts.",
    }),
    activeCheckNeedsAttention: z.boolean().openapi({
      description:
        "A check in flight waits for the reader: Core rejected its report, or its Task waits for credits, an input, an approval, a sign-in or a grant. A Task the reader cannot see counts only through a rejected report.",
    }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SeoAuditSummary");

/** Where an Audit lives, for a link opened in another workspace of the same reader. */
export const seoAuditWorkspaceMappingSchema = z
  .object({
    name: z.string(),
    workspaceId: seoIdSchema,
    organizationId: z.string().nullable().openapi({
      description:
        "Organization id for the workspace, or null for a personal workspace",
    }),
  })
  .openapi("SeoAuditWorkspaceMapping");

export const createSeoAuditSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    firstPage: addSeoPageSchema.omit({ relatedToPageId: true }),
    projectId: seoIdSchema.optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional().openapi({
      description:
        "Send the same key to retry a create: the first Audit comes back and no second one is made",
    }),
  })
  .strict()
  .openapi("CreateSeoAuditRequest");

export const seoAuditListQuerySchema = cursorPaginationQuerySchema
  .extend({
    cursor: seoIdSchema.optional(),
    status: z.enum(["active", "archived"]).optional(),
    // The header's Project scope: only the Audits linked to this Project.
    projectId: seoIdSchema.optional(),
    ids: z
      .string()
      .transform((list) => list.split(","))
      .pipe(z.array(seoIdSchema).min(1).max(LIMITS.MAX_PAGINATION_LIMIT))
      .optional()
      .openapi({
        param: { name: "ids", in: "query" },
        description: `Comma-separated Audit ids (1-${LIMITS.MAX_PAGINATION_LIMIT}): only these Audits, for a list that reads its visible rows again`,
        example: "0195d2c4-8a1f-7c3e-9b2a-4f6d8e1a2b3c",
      }),
  })
  .openapi("SeoAuditListQuery");

export const setSeoAuditArchivedSchema = z
  .object({ archived: z.boolean() })
  .strict()
  .openapi("SetSeoAuditArchivedRequest");
