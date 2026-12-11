import { z } from "@hono/zod-openapi";
import {
  normalizeDriveFolderPath,
  strictBody,
  validateDriveFolderPath,
} from "@sokosumi/utils";

import { dateTimeSchema } from "@/helpers/datetime";

/**
 * Drive file owner scope (personal or organization).
 */
export const driveFileScopeSchema = z.enum(["me", "org"]).openapi({
  example: "me",
  description:
    "Drive file owner scope: 'me' for personal, 'org' for organization",
});

/**
 * Drive file upload session mint request.
 */
export const createDriveFileUploadSessionRequestSchema = z
  .object({
    filename: z.string().min(1).max(255).openapi({
      example: "report.pdf",
      description: "File name (becomes part of the blob pathname)",
    }),
    contentType: z.string().min(1).max(255).openapi({
      example: "application/pdf",
      description: "MIME type of the file",
    }),
    size: z.number().int().positive().openapi({
      example: 1024000,
      description: "File size in bytes",
    }),
    scope: driveFileScopeSchema.openapi({
      description:
        "Owner scope: 'me' for personal drive, 'org' for organization drive",
    }),
    organizationId: z.string().optional().openapi({
      example: "org_123",
      description: "Organization ID (required when scope=org)",
    }),
    folder: z.string().max(1000).optional().openapi({
      example: "Projects/2026",
      description:
        "Target folder path relative to scope root (empty/omit for root)",
    }),
    projectId: z.string().uuid().optional().openapi({
      example: "019a0000-0000-7000-8000-000000000000",
      description:
        "Optional project ID in the active workspace to link this file to on finalize",
    }),
    sourceTaskId: z.string().uuid().optional().openapi({
      example: "019a0000-0000-7000-8000-000000000002",
      description:
        "Optional Task in the active workspace this file was saved from, for example a Task result saved as a Document. The caller must be able to read the Task. Stored as the file's `sourceTaskId`.",
    }),
  })
  .refine(
    (data) => {
      if (data.scope === "org" && !data.organizationId) {
        return false;
      }
      return true;
    },
    {
      message: "organizationId is required when scope=org",
      path: ["organizationId"],
    },
  )
  .refine(
    (data) => {
      if (data.folder) {
        const normalized = normalizeDriveFolderPath(data.folder);
        const validationError = validateDriveFolderPath(normalized);
        if (validationError) {
          return false;
        }
      }
      return true;
    },
    {
      message: 'Folder path cannot contain "." or ".." segments',
      path: ["folder"],
    },
  )
  .openapi("CreateDriveFileUploadSessionRequest");

/**
 * Drive file upload session (presigned PUT grant).
 */
export const driveFileUploadSessionSchema = z
  .object({
    uploadUrl: z.string().url().openapi({
      example:
        "https://store.public.blob.vercel-storage.com/drive/users/user_123/report.pdf?vercel-blob-delegation=…",
      description: "Presigned Blob PUT URL (time-scoped, path-scoped)",
    }),
    pathname: z.string().openapi({
      example: "drive/users/user_123/report.pdf",
      description:
        "Server-generated upload pathname (no random suffix for Drive)",
    }),
    access: z.enum(["public", "private"]).openapi({
      example: "public",
      description:
        "Blob access level for the upload: private inside a data room.",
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
      example: "2026-08-18T12:00:00.000Z",
      description: "When the presigned upload URL expires (ISO-8601)",
    }),
    maxSizeBytes: z.number().int().positive().openapi({
      example: 104857600,
      description: "Maximum supported file size for this upload policy",
    }),
    addRandomSuffix: z.boolean().openapi({
      example: false,
      description: "Drive files use exact pathnames (no random suffix)",
    }),
  })
  .openapi("DriveFileUploadSession");

/**
 * Drive file API model (returned by GET, after upload completes).
 */
export const driveFileSchema = z
  .object({
    name: z.string().openapi({
      example: "report.pdf",
      description: "File name (extracted from pathname)",
    }),
    fileUrl: z.string().url().openapi({
      example:
        "https://store.public.blob.vercel-storage.com/drive/users/user_123/report.pdf",
      description: "Public Blob URL",
    }),
    pathname: z.string().openapi({
      example: "drive/users/user_123/report.pdf",
      description: "Blob pathname",
    }),
    size: z.number().int().openapi({
      example: 1024000,
      description: "File size in bytes",
    }),
    uploadedAt: dateTimeSchema.openapi({
      example: "2026-08-18T10:00:00.000Z",
      description: "When the file was uploaded to Blob storage",
    }),
    dataRoom: z.boolean().openapi({
      example: false,
      description:
        "In a data room: the bytes are private, so `fileUrl` does not open them. Read them through `/drive/files/content`.",
    }),
  })
  .openapi("DriveFile");

/**
 * Rename drive file request.
 */
export const renameDriveFileRequestSchema = z
  .object({
    oldPathname: z.string().min(1).openapi({
      example: "drive/users/user_123/report.pdf",
      description: "Current blob pathname",
    }),
    newFilename: z.string().min(1).max(255).openapi({
      example: "renamed_report.pdf",
      description: "New file name (sanitized and used in new pathname)",
    }),
  })
  .openapi("RenameDriveFileRequest");

/**
 * Delete drive file request.
 */
export const deleteDriveFileRequestSchema = z
  .object({
    pathname: z.string().min(1).openapi({
      example: "drive/users/user_123/report.pdf",
      description: "Blob pathname to delete",
    }),
  })
  .openapi("DeleteDriveFileRequest");

/**
 * Drive folder item (folder row in list result).
 */
const driveFolderSchema = z
  .object({
    type: z.literal("folder").openapi({
      example: "folder",
      description: "Item type discriminator",
    }),
    name: z.string().openapi({
      example: "Documents",
      description: "Folder name (next path segment)",
    }),
    path: z.string().openapi({
      example: "Documents",
      description: "Relative folder path from current folder (single segment)",
    }),
    dataRoom: z.boolean().openapi({
      example: false,
      description: "This folder is a data room, or is inside one.",
    }),
  })
  .openapi("DriveFolder");

/**
 * Drive file item (file row in list result) with type discriminator.
 */
const driveFileItemSchema = driveFileSchema
  .extend({
    mimeType: z.string().nullable().optional().openapi({
      description: "Catalog media type when requested and available.",
    }),
    resourceId: z.string().optional().openapi({
      description: "Catalog identity when requested and available.",
    }),
    type: z.literal("file").openapi({
      example: "file",
      description: "Item type discriminator",
    }),
  })
  .openapi("DriveFileItem");

/**
 * Drive list item (folder or file).
 */
const driveItemSchema = z
  .discriminatedUnion("type", [driveFolderSchema, driveFileItemSchema])
  .openapi("DriveItem");

export type DriveItem = z.infer<typeof driveItemSchema>;

/**
 * List of drive items (folders and files).
 */
export const driveItemsSchema = z.array(driveItemSchema).openapi("DriveItems");

/**
 * Create folder request.
 */
export const createDriveFolderRequestSchema = z
  .object({
    folderPath: z.string().min(1).max(1000).openapi({
      example: "Projects/2026",
      description:
        "Folder path relative to scope root (may be nested with slashes)",
    }),
    scope: driveFileScopeSchema.openapi({
      description:
        "Owner scope: 'me' for personal drive, 'org' for organization drive",
    }),
    organizationId: z.string().optional().openapi({
      example: "org_123",
      description: "Organization ID (required when scope=org)",
    }),
  })
  .refine(
    (data) => {
      if (data.scope === "org" && !data.organizationId) {
        return false;
      }
      // Normalized folderPath must be non-empty
      const normalized = normalizeDriveFolderPath(data.folderPath);
      if (!normalized) {
        return false;
      }
      // Reject "." and ".." segments
      const validationError = validateDriveFolderPath(normalized);
      if (validationError) {
        return false;
      }
      return true;
    },
    {
      message:
        "organizationId is required when scope=org; folderPath cannot be empty or contain '.' or '..' segments after normalization",
      path: ["folderPath"],
    },
  )
  .openapi("CreateDriveFolderRequest");

/**
 * Rename folder request.
 */
export const renameDriveFolderRequestSchema = z
  .object({
    oldFolderPath: z.string().min(1).openapi({
      example: "Projects",
      description: "Current folder path relative to scope root",
    }),
    newFolderPath: z.string().min(1).max(1000).openapi({
      example: "ArchivedProjects",
      description: "New folder path relative to scope root",
    }),
    scope: driveFileScopeSchema.openapi({
      description:
        "Owner scope: 'me' for personal drive, 'org' for organization drive",
    }),
    organizationId: z.string().optional().openapi({
      example: "org_123",
      description: "Organization ID (required when scope=org)",
    }),
  })
  .refine(
    (data) => {
      if (data.scope === "org" && !data.organizationId) {
        return false;
      }
      // Normalized old/new paths must be non-empty
      const normalizedOld = normalizeDriveFolderPath(data.oldFolderPath);
      const normalizedNew = normalizeDriveFolderPath(data.newFolderPath);
      if (!normalizedOld || !normalizedNew) {
        return false;
      }
      // Reject "." and ".." segments
      const oldValidationError = validateDriveFolderPath(normalizedOld);
      const newValidationError = validateDriveFolderPath(normalizedNew);
      if (oldValidationError || newValidationError) {
        return false;
      }
      return true;
    },
    {
      message:
        "organizationId is required when scope=org; folder paths cannot be empty or contain '.' or '..' segments after normalization",
      path: ["newFolderPath"],
    },
  )
  .openapi("RenameDriveFolderRequest");

/**
 * Delete folder request.
 */
export const deleteDriveFolderRequestSchema = z
  .object({
    folderPath: z.string().min(1).openapi({
      example: "Projects/OldProject",
      description: "Folder path relative to scope root",
    }),
    scope: driveFileScopeSchema.openapi({
      description:
        "Owner scope: 'me' for personal drive, 'org' for organization drive",
    }),
    organizationId: z.string().optional().openapi({
      example: "org_123",
      description: "Organization ID (required when scope=org)",
    }),
  })
  .refine(
    (data) => {
      if (data.scope === "org" && !data.organizationId) {
        return false;
      }
      // Normalized folderPath must be non-empty
      const normalized = normalizeDriveFolderPath(data.folderPath);
      if (!normalized) {
        return false;
      }
      // Reject "." and ".." segments
      const validationError = validateDriveFolderPath(normalized);
      if (validationError) {
        return false;
      }
      return true;
    },
    {
      message:
        "organizationId is required when scope=org; folderPath cannot be empty or contain '.' or '..' segments after normalization",
      path: ["folderPath"],
    },
  )
  .openapi("DeleteDriveFolderRequest");

/**
 * Move file or folder request.
 */
export const moveDriveItemRequestSchema = z
  .object({
    sourcePathname: z.string().min(1).openapi({
      example: "drive/users/user_123/report.pdf",
      description:
        "Source pathname (file) or folder path relative to scope root (folder)",
    }),
    targetFolderPath: z.string().openapi({
      example: "Archive/2026",
      description:
        "Target folder path relative to scope root (empty string for root)",
    }),
    itemType: z.enum(["file", "folder"]).openapi({
      example: "file",
      description: "Type of item being moved",
    }),
    scope: driveFileScopeSchema.optional().openapi({
      description:
        "Owner scope (required for folder moves): 'me' for personal drive, 'org' for organization drive",
    }),
    organizationId: z.string().optional().openapi({
      example: "org_123",
      description: "Organization ID (required when scope=org for folder moves)",
    }),
  })
  .refine(
    (data) => {
      // For folder moves, scope is required
      if (data.itemType === "folder" && !data.scope) {
        return false;
      }
      // When scope=org, organizationId is required
      if (data.scope === "org" && !data.organizationId) {
        return false;
      }
      // For folder moves, normalized sourcePathname must be non-empty
      if (data.itemType === "folder") {
        const normalized = normalizeDriveFolderPath(data.sourcePathname);
        if (!normalized) {
          return false;
        }
        // Reject "." and ".." segments in source and target
        const sourceValidationError = validateDriveFolderPath(normalized);
        if (sourceValidationError) {
          return false;
        }
      }
      const normalizedTarget = normalizeDriveFolderPath(data.targetFolderPath);
      const targetValidationError = validateDriveFolderPath(normalizedTarget);
      if (targetValidationError) {
        return false;
      }
      return true;
    },
    {
      message:
        "scope is required for folder moves; organizationId is required when scope=org; folder paths cannot contain '.' or '..' segments",
    },
  )
  .openapi("MoveDriveItemRequest");

/**
 * Link a Google Sheet into Drive by its share link.
 */
// Strict: `folderPath`, the name every other Drive write uses, was dropped and
// the copy landed at the root (SOKD-485). Both names are taken now.
export const linkDriveGoogleSheetRequestSchema = strictBody({
  url: z.string().min(1).max(2_000).openapi({
    example:
      "https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit",
    description:
      "The sheet's address. Its sharing must be 'Anyone with the link can view'.",
  }),
  scope: driveFileScopeSchema,
  organizationId: z.string().optional().openapi({
    description: "Organization ID (required when scope=org)",
  }),
  folder: z.string().max(1_000).optional().openapi({
    example: "Finance",
    description: "Folder to put the copy in; the Drive root when omitted",
  }),
  folderPath: z.string().max(1_000).optional().openapi({
    example: "Finance",
    description: "The same as `folder`, as other Drive writes name it.",
  }),
})
  .refine(
    (body) =>
      body.folder === undefined ||
      body.folderPath === undefined ||
      body.folder === body.folderPath,
    {
      path: ["folderPath"],
      message: "Send folder or folderPath, not two different folders.",
    },
  )
  .openapi("LinkDriveGoogleSheetRequest");

/**
 * A Drive file that copies a Google Sheet, refreshed every hour.
 */
export const driveGoogleSheetSchema = z
  .object({
    resourceId: z
      .string()
      .uuid()
      .openapi({ description: "The copy's file id" }),
    pathname: z.string().openapi({
      example: "drive/organizations/org_123/Finance/Model.pdf",
      description: "The copy's Blob pathname",
    }),
    name: z.string().openapi({ example: "Model.pdf" }),
    url: z.string().url().openapi({
      example:
        "https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms",
      description: "The sheet in Google Sheets",
    }),
    syncedAt: dateTimeSchema.openapi({
      description: "When Sokosumi last read the sheet",
    }),
    error: z
      .union([z.enum(["not_shared", "too_large", "failed"]), z.null()])
      .openapi({
        description:
          "Why the last refresh failed (the copy stays as it was), or null.",
      }),
  })
  .openapi("DriveGoogleSheet");
