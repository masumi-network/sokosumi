import { z } from "@hono/zod-openapi";
import { chatRoomMessageSchema } from "@/schemas/chat-room.schema";

/** The admin action a post as the bot records (`SokoBotAdminAction.action`). */
export const ADMIN_POST_MESSAGE_ACTION = "POST_MESSAGE";

export const adminSokoBotUploadRequestSchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    contentType: z.string().min(1).max(255),
    size: z.number().int().positive(),
  })
  .strict()
  .openapi("AdminSokoBotUploadRequest");

export const adminSokoBotUploadFinalizeRequestSchema = z
  .object({ pathname: z.string().min(1).max(1_000) })
  .strict()
  .openapi("AdminSokoBotUploadFinalizeRequest");

export const adminSokoBotUploadFinalizeSchema = z
  .object({ resourceId: z.string() })
  .openapi("AdminSokoBotUploadFinalize");

export const adminSokoBotMessageRequestSchema = z
  .object({
    operationId: z.string().trim().min(1).max(200),
    content: z.string().trim().min(1).max(4_000),
    fileId: z.string().uuid().optional(),
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict()
  .openapi("AdminSokoBotMessageRequest");

export const adminSokoBotMessageSchema = z
  .object({
    message: chatRoomMessageSchema,
    /** True when this operationId had already posted the message. */
    replayed: z.boolean(),
  })
  .openapi("AdminSokoBotMessage");
