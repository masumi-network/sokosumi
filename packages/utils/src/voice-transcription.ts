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

export function isTranscribableRecording(contentType: string | null): boolean {
  return TRANSCRIBABLE_RECORDING_CONTENT_TYPES.includes(contentType ?? "");
}
