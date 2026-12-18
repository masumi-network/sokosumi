import { z } from "@hono/zod-openapi";

import {
  coworkerCapabilitiesSchema,
  coworkerMetadataSchema,
} from "@/schemas/coworker.schema";

const coworkerEditableFieldsSchema = z.object({
  name: z.string().trim().min(3).openapi({ example: "Ops Agent" }),
  caption: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .nullish()
    .openapi({ example: "Senior Campaign Partner" }),
  url: z.httpUrl().nullish().openapi({ example: "https://example.com" }),
  baseURL: z.httpUrl().nullish().openapi({
    example: "https://responses.example.com/v1",
    description:
      "OpenAI Responses API base URL used to enable this coworker for chat.",
  }),
  description: z
    .string()
    .trim()
    .min(1)
    .nullish()
    .openapi({ example: "Ops helper" }),
  priority: z.number().int().optional().openapi({
    example: 10,
    description: "Admin only. Higher numbers sort first in coworker lists.",
  }),
  metadata: z.union([coworkerMetadataSchema, z.null()]).optional(),
});

export const createCoworkerRequestSchema = coworkerEditableFieldsSchema
  .extend({
    vendorId: z.string().min(1).openapi({
      example: "01960001-0001-7001-8001-000000000001",
      description: "Vendor that owns this coworker.",
    }),
    capabilities: coworkerCapabilitiesSchema.optional().default([]),
    chatRuntimeOwnerUserId: z.string().min(1).optional().openapi({
      description:
        "Makes this a pull Coworker that this user's `sokosumi runtime serve` answers. Platform admins may name any user; anyone else gets themselves whether or not they send it.",
      example: "user_123",
    }),
  })
  .strict();

export const patchCoworkerRequestSchema = coworkerEditableFieldsSchema
  .extend({
    capabilities: coworkerCapabilitiesSchema.optional(),
    legacyUnrestricted: z.boolean().optional().openapi({
      description:
        "Admin only. One-way revocable: only `false` is accepted to revoke legacy grandfathering.",
    }),
    chatRuntimeOwnerUserId: z.string().min(1).nullable().optional().openapi({
      description:
        "Platform admins only. Makes this a pull Coworker that `sokosumi runtime serve` answers, for @mentions by this one user; null makes it a provider Coworker again.",
      example: "user_123",
    }),
  })
  .partial()
  .strict()
  .refine(
    (data) =>
      data.chatRuntimeOwnerUserId !== undefined ||
      data.name !== undefined ||
      data.caption !== undefined ||
      data.url !== undefined ||
      data.baseURL !== undefined ||
      data.description !== undefined ||
      data.capabilities !== undefined ||
      data.priority !== undefined ||
      data.metadata !== undefined ||
      data.legacyUnrestricted !== undefined,
    {
      message: "At least one coworker field is required",
      path: [
        "chatRuntimeOwnerUserId",
        "name",
        "caption",
        "url",
        "baseURL",
        "description",
        "capabilities",
        "priority",
        "metadata",
        "legacyUnrestricted",
      ],
    },
  );

export const patchCoworkerWhitelistRequestSchema = z.object({
  isWhitelisted: z.boolean().openapi({ example: true }),
});
