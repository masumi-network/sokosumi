import { describe, expect, it } from "vitest";

import {
  isReadableImage,
  isTranscribableRecording,
  transcriptName,
} from "./voice-transcription.js";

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

describe("transcriptName", () => {
  it("swaps the extension for transcript.md", () => {
    expect(transcriptName("Call 03.m4a")).toBe("Call 03 transcript.md");
    expect(transcriptName("memo")).toBe("memo transcript.md");
  });

  it("names an image's text file text.md", () => {
    expect(transcriptName("Receipt.jpg", true)).toBe("Receipt text.md");
  });

  it("stays within Drive's name limit", () => {
    expect(transcriptName(`${"a".repeat(300)}.mp3`)).toHaveLength(255);
  });
});

describe("isReadableImage", () => {
  it("accepts photos and screenshots by type or name", () => {
    expect(isReadableImage("image/jpeg", "receipt")).toBe(true);
    expect(isReadableImage("image/jpg", "receipt")).toBe(true);
    expect(isReadableImage(null, "scan.png")).toBe(true);
    expect(isReadableImage("application/octet-stream", "a.webp")).toBe(true);
  });

  it("refuses other images and files", () => {
    expect(isReadableImage("image/svg+xml", "logo.svg")).toBe(false);
    expect(isReadableImage("image/gif", "a.gif")).toBe(false);
    expect(isReadableImage("audio/m4a", "a.jpg")).toBe(false);
  });
});
