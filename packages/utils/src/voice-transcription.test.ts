import { describe, expect, it } from "vitest";

import { isTranscribableRecording } from "./voice-transcription.js";

describe("isTranscribableRecording", () => {
  it("accepts recordings by type", () => {
    expect(isTranscribableRecording("audio/m4a", "call")).toBe(true);
    expect(isTranscribableRecording("audio/x-m4a", "call")).toBe(true);
    expect(isTranscribableRecording("video/mp4", "clip")).toBe(true);
  });

  it("falls back to the name for a generic type", () => {
    expect(isTranscribableRecording("application/octet-stream", "a.mp4")).toBe(
      true,
    );
    expect(isTranscribableRecording(null, "memo.m4a")).toBe(true);
  });

  it("refuses everything else", () => {
    expect(isTranscribableRecording("application/pdf", "a.mp4")).toBe(false);
    expect(isTranscribableRecording("video/quicktime", "a.mov")).toBe(false);
    expect(isTranscribableRecording("", "notes.txt")).toBe(false);
  });
});
