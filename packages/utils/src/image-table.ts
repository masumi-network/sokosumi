import { resolveUserUploadContentType } from "./user-upload-content-type.js";

/** A phone photo is 2–5 MB; larger images gain the model nothing. */
export const TABLE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** Images Core reads a table from: what vision models take. */
export const TABLE_IMAGE_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
];

/** True when Core can read a table from this Drive image, by type or else by name. */
export function isTableImage(contentType: string | null, fileName: string) {
  const type = resolveUserUploadContentType(fileName, contentType ?? "");
  return type !== null && TABLE_IMAGE_CONTENT_TYPES.includes(type);
}
