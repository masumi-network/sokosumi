import { z } from "@hono/zod-openapi";

/**
 * Shared fields for REST direct-upload grants (user + task mint responses).
 * Clients PUT raw bytes to `uploadUrl`; no Blob SDK required.
 */
export const blobUploadGrantSchema = z
  .object({
    uploadUrl: z.string().url().openapi({
      example:
        "https://store.public.blob.vercel-storage.com/users/user_123/report.pdf?vercel-blob-delegation=…",
      description: "Presigned Blob PUT URL (time-scoped, path-scoped)",
    }),
    pathname: z.string().openapi({
      example: "users/user_123/report.pdf",
      description: "Server-generated upload pathname (before random suffix)",
    }),
    access: z.literal("public").openapi({
      example: "public",
      description: "Blob access level for the upload",
    }),
    method: z.literal("PUT").openapi({
      example: "PUT",
      description: "HTTP method for the client upload request",
    }),
    headers: z
      .object({
        "Content-Type": z.string().openapi({
          example: "application/pdf",
        }),
        "x-content-type": z.string().openapi({
          example: "application/pdf",
          description:
            "Vercel Blob storage MIME override; required on raw PUTs so Blob stores the granted type instead of re-inferring from the filename extension",
        }),
      })
      .openapi({
        description: "Headers the client must send on the PUT",
      }),
    expiresAt: z.string().datetime().openapi({
      example: "2026-07-30T12:15:00.000Z",
      description: "When the presigned upload URL expires (ISO-8601)",
    }),
    maxSizeBytes: z.number().int().positive().openapi({
      example: 104_857_600,
      description: "Maximum supported file size for this upload policy",
    }),
    addRandomSuffix: z.boolean().openapi({
      example: true,
      description: "Whether Blob appends a random suffix to the final pathname",
    }),
  })
  .openapi("BlobUploadGrant");
