import {
  CHAT_ROOM_FILE_MAX_SIZE_BYTES,
  isActiveContentType,
  resolveUserUploadContentType,
} from "@sokosumi/utils";

import { getEnv } from "@/config/env";
import {
  badRequest,
  payloadTooLarge,
  serviceUnavailable,
} from "@/helpers/error";

/**
 * The checks every chat attachment upload passes before Core signs it: Blob is
 * configured, the size is under the cap, the type is on the user-upload list.
 */
export function requireChatRoomFileUpload(body: {
  filename: string;
  contentType: string;
  size: number;
}): {
  token: string;
  file: { filename: string; contentType: string; size: number };
} {
  const token = getEnv().BLOB_READ_WRITE_TOKEN;
  if (!token) {
    throw serviceUnavailable("Blob storage is not configured");
  }

  if (body.size > CHAT_ROOM_FILE_MAX_SIZE_BYTES) {
    throw payloadTooLarge(
      `File is too large. Maximum size is ${CHAT_ROOM_FILE_MAX_SIZE_BYTES} bytes.`,
    );
  }

  const resolved = resolveUserUploadContentType(
    body.filename,
    body.contentType,
  );
  if (!resolved) {
    throw badRequest(
      `Unsupported content type. Allowed types match user uploads (e.g. application/pdf, image/png, text/plain).`,
    );
  }
  // Chat attachments live on a public Blob URL, so active types (including SVG)
  // are stored as plain text rather than executing on open.
  const contentType = isActiveContentType(resolved) ? "text/plain" : resolved;

  return {
    token,
    file: {
      filename: body.filename.trim() || "file",
      contentType,
      size: body.size,
    },
  };
}
