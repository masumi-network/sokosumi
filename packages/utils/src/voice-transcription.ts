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
