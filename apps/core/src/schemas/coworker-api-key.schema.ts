import { z } from "@hono/zod-openapi";

import { dateTimeSchema } from "@/helpers/datetime";

function isFutureDateTime(value: string): boolean {
  return new Date(value).getTime() > Date.now();
}

/** Days a chat runtime key may live. `sokosumi coworkers api-key --key-days` stops here too. */
export const CHAT_RUNTIME_KEY_MAX_DAYS = 365;

export const CHAT_RUNTIME_KEY_LIFETIME_MESSAGE = `A chat runtime key expires within ${CHAT_RUNTIME_KEY_MAX_DAYS} days of its creation`;

export function isWithinChatRuntimeKeyLifetime(
  expiresAt: string | Date,
  now = Date.now(),
): boolean {
  return (
    new Date(expiresAt).getTime() <=
    now + CHAT_RUNTIME_KEY_MAX_DAYS * 24 * 60 * 60 * 1000
  );
}

export const coworkerApiKeySchema = z
  .object({
    id: z.string().openapi({ example: "cokey_123" }),
    coworkerId: z.string().openapi({ example: "cow_123" }),
    name: z.string().nullable().openapi({ example: "Production key" }),
    keyStart: z.string().openapi({ example: "coworker_abcdefgh" }),
    expiresAt: dateTimeSchema.nullable().openapi({
      example: "2026-12-31T23:59:59.000Z",
    }),
    revokedAt: dateTimeSchema.nullable().openapi({ example: null }),
    lastUsedAt: dateTimeSchema.nullable().openapi({
      description:
        "Last successful authentication, updated at most once a minute.",
      example: "2026-01-02T08:00:00.000Z",
    }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("CoworkerApiKey");

export const createCoworkerApiKeyResponseSchema = z
  .object({
    id: z.string().openapi({ example: "cokey_123" }),
    token: z.string().openapi({ example: "coworker_very_secret_value" }),
    name: z.string().nullable().openapi({ example: "Production key" }),
    expiresAt: dateTimeSchema.nullable().openapi({
      example: "2026-12-31T23:59:59.000Z",
    }),
    chatRoomId: z.string().uuid().nullable().openapi({
      description: "The Room of a chat runtime key; null for other keys.",
      example: null,
    }),
  })
  .openapi("CreateCoworkerApiKeyResponse");

export const createCoworkerApiKeyRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .nullish()
      .openapi({ example: "Production key" }),
    expiresAt: dateTimeSchema.nullable().optional().openapi({
      example: "2026-12-31T23:59:59.000Z",
    }),
    chatRoomId: z.string().uuid().optional().openapi({
      description:
        "Issue a chat runtime key for a pull Coworker in this internal channel, on the Network the request names. It needs `expiresAt`, at most 365 days ahead, works only for `sokosumi runtime serve`, and revokes the Coworker's earlier chat runtime keys for the Room.",
      example: "01960001-0001-7001-8001-000000000002",
    }),
  })
  .superRefine((data, ctx) => {
    if (data.chatRoomId !== undefined && !data.expiresAt) {
      ctx.addIssue({
        code: "custom",
        message: "A chat runtime key needs expiresAt",
        path: ["expiresAt"],
      });
    }
    if (
      data.chatRoomId !== undefined &&
      data.expiresAt &&
      !isWithinChatRuntimeKeyLifetime(data.expiresAt)
    ) {
      ctx.addIssue({
        code: "custom",
        message: CHAT_RUNTIME_KEY_LIFETIME_MESSAGE,
        path: ["expiresAt"],
      });
    }
    if (
      data.expiresAt !== undefined &&
      data.expiresAt !== null &&
      !isFutureDateTime(data.expiresAt)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "expiresAt must be in the future",
        path: ["expiresAt"],
      });
    }
  });

export const updateCoworkerApiKeyRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .nullish()
      .openapi({ example: "Rotating key" }),
    expiresAt: dateTimeSchema.nullable().optional().openapi({
      example: "2027-01-01T00:00:00.000Z",
    }),
  })
  .refine((data) => data.name !== undefined || data.expiresAt !== undefined, {
    message: "At least one of name or expiresAt is required",
    path: ["name", "expiresAt"],
  })
  .superRefine((data, ctx) => {
    if (
      data.expiresAt !== undefined &&
      data.expiresAt !== null &&
      !isFutureDateTime(data.expiresAt)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "expiresAt must be in the future",
        path: ["expiresAt"],
      });
    }
  });
