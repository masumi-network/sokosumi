import crypto from "node:crypto";

import * as Sentry from "@sentry/node";
import {
  buildCoworkerChatRoomFilePathname,
  buildCoworkerImagePathname,
  buildOrganizationLogoContentHashPathname,
  buildOrganizationLogoPathname,
  buildProjectLogoContentHashPathname,
  buildSokoBotChatRoomFilePathname,
  buildTaskFilePathname,
  buildUserChatRoomFilePathname,
  buildUserUploadPathname,
  buildUserUploadPrefix,
  buildVendorLogoPathname,
  isOwnedCoworkerChatRoomFileUrl,
  isOwnedCoworkerImageUrl,
  isOwnedOrganizationLogoUrl,
  isOwnedSokoBotChatRoomFileUrl,
  isOwnedTaskFileUrl,
  isOwnedUserChatRoomFileUrl,
  isOwnedVendorLogoUrl,
  ORGANIZATION_LOGO_ALLOWED_MIME_TYPES,
} from "@sokosumi/utils";
import { del, list, put } from "@vercel/blob";

import { CRYPTO, STORAGE } from "@/config/constants";
import { getEnv } from "@/config/env";
import {
  type BlobUploadGrant,
  createBlobUploadGrant,
} from "@/lib/blob-upload-grant";
import { attachUploadToLogger, recordCoreWarning } from "@/lib/evlog";
import type { BlobFile } from "@/schemas/blob-file.schema";
import type { TaskFileWorkerBinding } from "@/schemas/task-worker-context.schema";
import type { UserFileUploadSession } from "@/schemas/user-file-upload.schema";

type ListBlobItem = Awaited<ReturnType<typeof list>>["blobs"][number];
const USER_UPLOAD_ACCESS = "public" as const;
const USER_UPLOAD_ADD_RANDOM_SUFFIX = true as const;
const IMAGE_DATA_URI_REGEX =
  /^data:image\/(png|jpg|jpeg|gif|webp|bmp|svg\+xml);base64,/i;

function toBlobFile(data: {
  url: string;
  pathname: string;
  downloadUrl: string;
  size: number;
  uploadedAt: Date;
  etag: string;
}): BlobFile {
  return {
    publicUrl: data.url,
    metadata: {
      pathname: data.pathname,
      downloadUrl: data.downloadUrl,
      size: data.size,
      uploadedAt: data.uploadedAt.toISOString(),
      etag: data.etag,
    },
  };
}

/** User-file direct upload grant (presigned PUT). Same shape as task-file mint. */
export async function createUserFileUploadSession(
  userId: string,
  file: {
    filename: string;
    contentType: string;
    size: number;
    maxSizeBytes: number;
    allowedContentTypes?: readonly string[];
  },
  token: string,
): Promise<UserFileUploadSession> {
  const pathname = buildUserUploadPathname(userId, file.filename);
  const grantInput: Parameters<typeof createBlobUploadGrant>[0] = {
    pathname,
    contentType: file.contentType,
    maximumSizeInBytes: file.size,
    maxSizeBytes: file.maxSizeBytes,
    access: USER_UPLOAD_ACCESS,
    addRandomSuffix: USER_UPLOAD_ADD_RANDOM_SUFFIX,
    token,
  };
  if (file.allowedContentTypes && file.allowedContentTypes.length > 0) {
    grantInput.allowedContentTypes = file.allowedContentTypes;
  }

  const grant = await createBlobUploadGrant(grantInput);
  return { ...grant, access: USER_UPLOAD_ACCESS };
}

/**
 * Organization-logo direct upload grant (presigned PUT). Path under
 * `organizations/{orgId}/logos/`. No onUploadCompleted webhook.
 */
export async function createOrganizationLogoUploadSession(
  organizationId: string,
  file: {
    filename: string;
    contentType: string;
    size: number;
    maxSizeBytes: number;
  },
  token: string,
): Promise<BlobUploadGrant> {
  const pathname = buildOrganizationLogoPathname(organizationId, file.filename);

  return createBlobUploadGrant({
    pathname,
    contentType: file.contentType,
    maximumSizeInBytes: file.size,
    maxSizeBytes: file.maxSizeBytes,
    access: "public",
    addRandomSuffix: true,
    token,
    allowedContentTypes: ORGANIZATION_LOGO_ALLOWED_MIME_TYPES,
  });
}

/**
 * Vendor-logo direct upload grant (presigned PUT). Path under
 * `vendors/{vendorId}/logos/`. No onUploadCompleted webhook.
 */
export async function createVendorLogoUploadSession(
  vendorId: string,
  file: {
    filename: string;
    contentType: string;
    size: number;
    maxSizeBytes: number;
  },
  token: string,
): Promise<BlobUploadGrant> {
  const pathname = buildVendorLogoPathname(vendorId, file.filename);

  return createBlobUploadGrant({
    pathname,
    contentType: file.contentType,
    maximumSizeInBytes: file.size,
    maxSizeBytes: file.maxSizeBytes,
    access: "public",
    addRandomSuffix: true,
    token,
    allowedContentTypes: ORGANIZATION_LOGO_ALLOWED_MIME_TYPES,
  });
}

/** Task-file direct upload grant (presigned PUT). Same shape as user-file mint. */
export async function createTaskFileUploadSession(
  taskId: string,
  file: {
    filename: string;
    contentType: string;
    size: number;
    maxSizeBytes: number;
  },
  token: string,
  options: {
    uploadedByUserId: string | null;
    uploadedByCoworkerId: string | null;
    uploadedBySokoBotId: string | null;
    callbackUrl: string;
    contextBinding?: TaskFileWorkerBinding;
  },
): Promise<BlobUploadGrant> {
  const pathname = buildTaskFilePathname(taskId, file.filename);
  // `size` in tokenPayload is the grant cap echo only; TaskFile.size comes from
  // Blob head on onUploadCompleted.
  const tokenPayload = JSON.stringify({
    taskId,
    name: file.filename,
    mimeType: file.contentType,
    size: file.size,
    uploadedByUserId: options.uploadedByUserId,
    uploadedByCoworkerId: options.uploadedByCoworkerId,
    uploadedBySokoBotId: options.uploadedBySokoBotId,
    ...(options.contextBinding
      ? { contextBinding: options.contextBinding }
      : {}),
  });

  return createBlobUploadGrant({
    pathname,
    contentType: file.contentType,
    maximumSizeInBytes: file.size,
    maxSizeBytes: file.maxSizeBytes,
    access: "public",
    addRandomSuffix: true,
    token,
    onUploadCompleted: {
      callbackUrl: options.callbackUrl,
      tokenPayload,
    },
  });
}

export type ChatRoomFileOwner =
  | { kind: "user"; userId: string }
  | { kind: "coworker"; coworkerId: string }
  | { kind: "sokoBot"; sokoBotId: string };

/**
 * Room chat-file direct upload grant (presigned PUT). Same shape as user-file
 * mint. No onUploadCompleted webhook. Callers put the public URL into message
 * markdown. No ChatFile row.
 */
export async function createChatRoomFileUploadSession(
  owner: ChatRoomFileOwner,
  roomId: string,
  file: {
    filename: string;
    contentType: string;
    size: number;
    maxSizeBytes: number;
  },
  token: string,
): Promise<BlobUploadGrant> {
  const pathname =
    owner.kind === "user"
      ? buildUserChatRoomFilePathname(owner.userId, roomId, file.filename)
      : owner.kind === "coworker"
        ? buildCoworkerChatRoomFilePathname(
            owner.coworkerId,
            roomId,
            file.filename,
          )
        : buildSokoBotChatRoomFilePathname(
            owner.sokoBotId,
            roomId,
            file.filename,
          );

  return createBlobUploadGrant({
    pathname,
    contentType: file.contentType,
    maximumSizeInBytes: file.size,
    maxSizeBytes: file.maxSizeBytes,
    access: "public",
    addRandomSuffix: true,
    token,
  });
}

const CHAT_ROOM_FILE_UPLOAD_LINK_VALID_MS = 15 * 60 * 1000;

/**
 * One-use link to attach a file to a room chat message (SOKD-511, for MCP).
 * Core picks a unique final pathname and turns overwrite off, so Blob refuses
 * a second PUT and the public URL is known before the upload. No state.
 */
export async function createChatRoomFileUploadLink(
  userId: string,
  roomId: string,
  file: { filename: string; contentType: string; size: number },
  token: string,
): Promise<{ uploadUrl: string; url: string; expiresAt: string }> {
  const base = buildUserChatRoomFilePathname(userId, roomId, file.filename);
  const unique = crypto.randomUUID().replaceAll("-", "");
  const dot = base.lastIndexOf(".");
  const pathname =
    dot > base.lastIndexOf("/") + 1
      ? `${base.slice(0, dot)}-${unique}${base.slice(dot)}`
      : `${base}-${unique}`;

  const grant = await createBlobUploadGrant({
    pathname,
    contentType: file.contentType,
    maximumSizeInBytes: file.size,
    maxSizeBytes: file.size,
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: false,
    token,
    tokenValidMs: CHAT_ROOM_FILE_UPLOAD_LINK_VALID_MS,
    urlValidMs: CHAT_ROOM_FILE_UPLOAD_LINK_VALID_MS,
  });

  // A read-write token is `vercel_blob_rw_{storeId}_{secret}`.
  const storeId = token.split("_")[3]?.toLowerCase();
  if (!storeId) {
    throw new Error("BLOB_READ_WRITE_TOKEN names no Blob store");
  }
  return {
    uploadUrl: grant.uploadUrl,
    url: `https://${storeId}.public.blob.vercel-storage.com/${pathname}`,
    expiresAt: grant.expiresAt,
  };
}

export async function listUserUploads(
  userId: string,
  token: string,
): Promise<BlobFile[]> {
  const prefix = buildUserUploadPrefix(userId);
  const blobs: ListBlobItem[] = [];

  for (let cursor: string | undefined; ; ) {
    const {
      blobs: pageBlobs,
      hasMore,
      cursor: nextCursor,
    } = await list({
      prefix,
      token,
      cursor,
    });
    blobs.push(...pageBlobs);

    if (!hasMore) {
      break;
    }

    if (!nextCursor) {
      throw new Error(
        "Blob list pagination is invalid: hasMore=true without cursor",
      );
    }

    cursor = nextCursor;
  }

  return blobs
    .map((blob) =>
      toBlobFile({
        url: blob.url,
        pathname: blob.pathname,
        downloadUrl: blob.downloadUrl,
        size: blob.size,
        uploadedAt: blob.uploadedAt,
        etag: blob.etag,
      }),
    )
    .sort(
      (a, b) =>
        Date.parse(b.metadata.uploadedAt) - Date.parse(a.metadata.uploadedAt),
    );
}

/** A skipped upload, on the request's event or its own background event. */
function warnBlobStorageUnset(
  upload:
    | "profile_image"
    | "organization_logo"
    | "project_logo"
    | "coworker_image",
) {
  recordCoreWarning(
    { operation: "blob_upload" },
    {
      message:
        "Skipped an image upload, because blob storage is not configured",
      why: "BLOB_READ_WRITE_TOKEN is unset",
      fix: "Set BLOB_READ_WRITE_TOKEN to the read-write token of the Vercel Blob store.",
    },
    { skippedUpload: { kind: upload } },
  );
}

/**
 * Uploads an image to Vercel Blob storage
 * Uses hash-based filename for automatic deduplication
 * If the same hash already exists, it will be overwritten with the same content
 * @param base64Image - Base64 encoded image data URI
 * @returns Upload result URL, or null if invalid input or blob storage not configured
 */
export async function uploadProfileImage(
  base64Image: string,
): Promise<string | null> {
  const env = getEnv();

  const dataUriMatch = base64Image.match(IMAGE_DATA_URI_REGEX);

  if (!dataUriMatch) {
    return null;
  }

  if (!env.BLOB_READ_WRITE_TOKEN) {
    warnBlobStorageUnset("profile_image");
    return null;
  }

  const imageData = Buffer.from(
    base64Image.replace(IMAGE_DATA_URI_REGEX, ""),
    "base64",
  );

  const imageHash = crypto
    .createHash(CRYPTO.IMAGE_HASH_ALGORITHM)
    .update(imageData)
    .digest("hex");

  // Subtype lowercased for /i regex.
  const mimeType = `image/${dataUriMatch[1]!.toLowerCase()}`;

  // Upload new blob with hash as filename
  try {
    attachUploadToLogger({
      filename: imageHash,
      size: imageData.byteLength,
      mimeType,
    });
    const blob = await put(
      `${STORAGE.IMAGES_UPLOAD_DIR}/${imageHash}`,
      imageData,
      {
        access: "public",
        contentType: mimeType,
        token: env.BLOB_READ_WRITE_TOKEN,
        allowOverwrite: true,
        addRandomSuffix: false, // Ensure exact filename match for deduplication
      },
    );
    return blob.url;
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        function: "uploadProfileImage",
      },
    });
    return null;
  }
}

/**
 * Persist raw image bytes (a favicon/logo scraped from a site) as a public
 * organization-logo blob under `organizations/{orgId}/logos/{sha256}`, so we
 * own the asset instead of hot-linking an external favicon URL. Returns the
 * public URL, or null when blob storage isn't configured.
 */
export async function uploadOrganizationLogoBytes(params: {
  organizationId: string;
  bytes: ArrayBuffer | Buffer;
  contentType: string;
}): Promise<string | null> {
  const env = getEnv();
  if (!env.BLOB_READ_WRITE_TOKEN) {
    warnBlobStorageUnset("organization_logo");
    return null;
  }

  const buffer = Buffer.isBuffer(params.bytes)
    ? params.bytes
    : Buffer.from(params.bytes);
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const pathname = buildOrganizationLogoContentHashPathname(
    params.organizationId,
    hash,
  );

  try {
    attachUploadToLogger({
      filename: hash,
      size: buffer.byteLength,
      mimeType: params.contentType,
    });
    const blob = await put(pathname, buffer, {
      access: "public",
      contentType: params.contentType,
      token: env.BLOB_READ_WRITE_TOKEN,
      addRandomSuffix: false,
      // The pathname is a content hash under the org prefix, so re-uploading
      // the same icon for the same org (retry) targets an existing blob.
      // Without this, `put` throws on that collision and the caller silently
      // falls back to no logo.
      allowOverwrite: true,
    });
    return blob.url;
  } catch (error) {
    Sentry.captureException(error, {
      tags: { function: "uploadOrganizationLogoBytes" },
    });
    return null;
  }
}

/** Persist scraped favicon/logo bytes under a project-owned logo prefix. */
export async function uploadProjectLogoBytes(params: {
  projectId: string;
  bytes: ArrayBuffer | Buffer;
  contentType: string;
}): Promise<string | null> {
  const env = getEnv();
  if (!env.BLOB_READ_WRITE_TOKEN) {
    warnBlobStorageUnset("project_logo");
    return null;
  }

  const buffer = Buffer.isBuffer(params.bytes)
    ? params.bytes
    : Buffer.from(params.bytes);
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const pathname = buildProjectLogoContentHashPathname(params.projectId, hash);

  try {
    attachUploadToLogger({
      filename: hash,
      size: buffer.byteLength,
      mimeType: params.contentType,
    });
    const blob = await put(pathname, buffer, {
      access: "public",
      contentType: params.contentType,
      token: env.BLOB_READ_WRITE_TOKEN,
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    return blob.url;
  } catch (error) {
    Sentry.captureException(error, {
      tags: { function: "uploadProjectLogoBytes" },
    });
    return null;
  }
}

/**
 * Best-effort delete of a previous organization logo when the URL is owned by
 * that organization (pathname under `organizations/{id}/logos/`). Foreign /
 * invalid / legacy flat URLs are ignored.
 */
export async function deleteOrganizationLogoIfOwned(
  url: string | null | undefined,
  organizationId: string,
): Promise<void> {
  if (!url || !isOwnedOrganizationLogoUrl(url, organizationId)) {
    return;
  }

  const env = getEnv();
  if (!env.BLOB_READ_WRITE_TOKEN) {
    return;
  }

  try {
    await del(url, { token: env.BLOB_READ_WRITE_TOKEN });
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        function: "deleteOrganizationLogoIfOwned",
      },
      extra: {
        organizationId,
        url,
      },
    });
  }
}

/**
 * Best-effort delete of a previous vendor logo when the URL is owned by that
 * vendor (pathname under `vendors/{id}/logos/`). Foreign / invalid / legacy
 * URLs are ignored.
 */
export async function deleteVendorLogoIfOwned(
  url: string | null | undefined,
  vendorId: string,
): Promise<void> {
  if (!url || !isOwnedVendorLogoUrl(url, vendorId)) {
    return;
  }

  const env = getEnv();
  if (!env.BLOB_READ_WRITE_TOKEN) {
    return;
  }

  try {
    await del(url, { token: env.BLOB_READ_WRITE_TOKEN });
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        function: "deleteVendorLogoIfOwned",
      },
      extra: {
        vendorId,
        url,
      },
    });
  }
}

/**
 * Upload a coworker image to Vercel Blob (public, random suffix).
 * Returns the public URL, or null when blob storage is not configured / put fails.
 */
export async function uploadCoworkerImage(params: {
  coworkerId: string;
  bytes: ArrayBuffer | Buffer | Blob;
  contentType: string;
  filename: string;
}): Promise<string | null> {
  const env = getEnv();
  if (!env.BLOB_READ_WRITE_TOKEN) {
    warnBlobStorageUnset("coworker_image");
    return null;
  }

  const pathname = buildCoworkerImagePathname(
    params.coworkerId,
    params.filename,
    params.contentType,
  );

  try {
    attachUploadToLogger({
      filename: pathname.split("/").pop() || pathname,
      size:
        params.bytes instanceof Blob
          ? params.bytes.size
          : params.bytes.byteLength,
      mimeType: params.contentType,
    });
    const blob = await put(pathname, params.bytes, {
      access: "public",
      contentType: params.contentType,
      token: env.BLOB_READ_WRITE_TOKEN,
      addRandomSuffix: true,
    });
    return blob.url;
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        function: "uploadCoworkerImage",
      },
    });
    return null;
  }
}

/**
 * Best-effort delete of a previous coworker image when the URL is owned by
 * that coworker (pathname under `coworkers/{id}/`). Foreign / invalid URLs are
 * ignored.
 */
export async function deleteCoworkerImageIfOwned(
  url: string | null | undefined,
  coworkerId: string,
): Promise<void> {
  if (!url || !isOwnedCoworkerImageUrl(url, coworkerId)) {
    return;
  }

  const env = getEnv();
  if (!env.BLOB_READ_WRITE_TOKEN) {
    return;
  }

  try {
    await del(url, { token: env.BLOB_READ_WRITE_TOKEN });
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        function: "deleteCoworkerImageIfOwned",
      },
      extra: {
        coworkerId,
        url,
      },
    });
  }
}

/**
 * Best-effort delete of a task file blob when the URL is under
 * `tasks/{taskId}/`. Used by user-deletion cleanup.
 */
export async function deleteTaskFileIfOwned(
  url: string | null | undefined,
  taskId: string,
): Promise<void> {
  if (!url || !isOwnedTaskFileUrl(url, taskId)) {
    return;
  }

  const env = getEnv();
  if (!env.BLOB_READ_WRITE_TOKEN) {
    return;
  }

  try {
    await del(url, { token: env.BLOB_READ_WRITE_TOKEN });
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        function: "deleteTaskFileIfOwned",
      },
      extra: {
        taskId,
        url,
      },
    });
  }
}

function isOwnedChatRoomFileUrl(
  url: string,
  owner: ChatRoomFileOwner,
  roomId: string,
): boolean {
  switch (owner.kind) {
    case "user":
      return isOwnedUserChatRoomFileUrl(url, owner.userId, roomId);
    case "coworker":
      return isOwnedCoworkerChatRoomFileUrl(url, owner.coworkerId, roomId);
    case "sokoBot":
      return isOwnedSokoBotChatRoomFileUrl(url, owner.sokoBotId, roomId);
    default: {
      const _exhaustive: never = owner;
      return _exhaustive;
    }
  }
}

/**
 * Best-effort delete of room chat-file blobs when the URL is under this
 * sender's `…/chats/{roomId}/` prefix. Drive files and other senders are
 * ignored.
 */
export async function deleteChatRoomFilesIfOwned(
  urls: ReadonlyArray<string | null | undefined>,
  owner: ChatRoomFileOwner,
  roomId: string,
): Promise<void> {
  const env = getEnv();
  if (!env.BLOB_READ_WRITE_TOKEN) {
    return;
  }

  for (const url of urls) {
    if (!url || !isOwnedChatRoomFileUrl(url, owner, roomId)) {
      continue;
    }
    try {
      await del(url, { token: env.BLOB_READ_WRITE_TOKEN });
    } catch (error) {
      Sentry.captureException(error, {
        tags: {
          function: "deleteChatRoomFilesIfOwned",
        },
        extra: {
          owner,
          roomId,
          url,
        },
      });
    }
  }
}
