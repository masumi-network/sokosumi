import { DRIVE_FILE_MAX_NAME_LENGTH } from "./drive-file-path.js";
import { resolveUserUploadContentType } from "./user-upload-content-type.js";

/** A two-minute voice message at 128 kbps is about 2 MB. */
export const VOICE_TRANSCRIPTION_MAX_BYTES = 10 * 1024 * 1024;

/** Drive recordings Core can turn into a transcript. */
export const TRANSCRIBABLE_RECORDING_CONTENT_TYPES = [
  "audio/m4a",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/webm",
  "video/mp4",
  "video/webm",
];

/** Drive images Core reads the text of (photos, screenshots, scans). */
export const READABLE_IMAGE_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
];

/** True when a Drive file is an image Core reads the text of. */
export function isReadableImage(
  contentType: string | null,
  fileName: string,
): boolean {
  const type = resolveUserUploadContentType(fileName, contentType ?? "");
  return type !== null && READABLE_IMAGE_CONTENT_TYPES.includes(type);
}

/**
 * True when a Drive file is a recording Core transcribes. The type is read
 * as uploads read it, so a generic or vendor type falls back to the name.
 */
export function isTranscribableRecording(
  contentType: string | null,
  fileName: string,
): boolean {
  const type = resolveUserUploadContentType(fileName, contentType ?? "");
  return type !== null && TRANSCRIBABLE_RECORDING_CONTENT_TYPES.includes(type);
}

/**
 * `Call 03.m4a` → `Call 03 transcript.md`, or for an image `Receipt.jpg` →
 * `Receipt text.md`, kept within Drive's name limit.
 */
export function transcriptName(recordingName: string, image = false): string {
  const base = recordingName.replace(/\.[^.]+$/, "") || recordingName;
  const suffix = image ? " text.md" : " transcript.md";
  return `${base.slice(0, DRIVE_FILE_MAX_NAME_LENGTH - suffix.length)}${suffix}`;
}
