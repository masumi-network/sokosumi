import { z } from "@hono/zod-openapi";

import { dateTimeSchema } from "@/helpers/datetime";
import { blobUploadGrantSchema } from "@/schemas/blob-upload-grant.schema";

export const createChatRoomFileUploadSessionRequestSchema = z
  .object({
    filename: z.string().trim().min(1).max(512).openapi({
      example: "report.pdf",
      description: "Original file name supplied by the client",
    }),
    contentType: z.string().trim().min(1).max(255).openapi({
      example: "application/pdf",
      description:
        "Declared MIME type. May be inferred from the filename when generic.",
    }),
    size: z.number().int().positive().openapi({
      example: 2_048_000,
      description: "File size in bytes",
    }),
  })
  .openapi("CreateChatRoomFileUploadSessionRequest");

export const chatRoomFileUploadSessionSchema = blobUploadGrantSchema.openapi(
  "ChatRoomFileUploadSession",
);

export const chatRoomFileUploadUrlSchema = z
  .object({
    uploadUrl: z.string().url().openapi({
      description:
        "PUT the file's bytes here, with `headers`. Takes one upload, then answers 400.",
    }),
    method: z.literal("PUT"),
    headers: z.object({ "x-content-type": z.string() }),
    pageUrl: z.string().url().openapi({
      description:
        "A page where a person drops the file in their browser, for hosts that can't send bytes.",
    }),
    url: z.string().url().openapi({
      example:
        "https://store.public.blob.vercel-storage.com/users/user_123/chats/550e8400-e29b-41d4-a716-446655440000/launch-3f2a.png",
      description:
        "Where the file is served once uploaded. Put it in the message Markdown: `![alt](url)`.",
    }),
    expiresAt: dateTimeSchema,
    maxSizeBytes: z.number().int().positive(),
  })
  .openapi("ChatRoomFileUploadUrl");
