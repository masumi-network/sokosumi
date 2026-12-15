import { describe, expect, it, vi } from "vitest";

const generateTextMock = vi.fn();

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => generateTextMock(...args),
  };
});

vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: vi.fn(() => ({ model: "mock-gemini" })),
}));

import { reviewRenderedShortVideo } from "./short-video-video-review";

describe("short-video-video-review", () => {
  it("fails pass whenever a p0 lip_sync finding is reported even if pass was true", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: {
        pass: true,
        summary: "Presenter keeps mouthing after audio ends.",
        findings: [
          {
            severity: "p0",
            timestampSec: 11.6,
            category: "lip_sync",
            detail: "Mouth moves silently after voiceover stops.",
            fix: "Trim beat 4 to end at 11.6s.",
          },
        ],
      },
      providerMetadata: { gateway: { cost: "0.005" } },
    });

    const out = await reviewRenderedShortVideo({
      mp4: Buffer.from("fake-mp4"),
      voiceover: "Hello world.",
      hook: "Hello",
      durationSeconds: 14,
      beatSummary: "Beat 1: 0-4s talking_character_clip",
    });

    expect(out.pass).toBe(false);
    expect(out.costUsd).toBe(0.005);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]?.category).toBe("lip_sync");
  });

  it("passes cleanly when no p0 findings are returned", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: {
        pass: true,
        summary: "Clean sync, crisp captions, no cutoffs.",
        findings: [],
      },
      providerMetadata: { gateway: { cost: "0.0042" } },
    });

    const out = await reviewRenderedShortVideo({
      mp4: Buffer.from("fake-mp4"),
      voiceover: "Hello world.",
      hook: "Hello",
      durationSeconds: 14,
      beatSummary: "Beat 1: 0-4s talking_character_clip",
    });

    expect(out.pass).toBe(true);
    expect(out.costUsd).toBe(0.0042);
  });
});
