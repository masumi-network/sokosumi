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

it("compares the cut against a separate reference and blocks borrowed identity", async () => {
  const film = Buffer.from("candidate");
  const source = Buffer.from("reference");
  generateTextMock.mockResolvedValueOnce({
    output: {
      pass: true,
      summary: "Foreign logo.",
      findings: [
        {
          severity: "p0",
          category: "foreign_brand",
          timestampSec: 2,
          detail: "Reference logo",
          fix: "Replace logo.",
        },
      ],
    },
  });
  const result = await reviewRenderedShortVideo({
    mp4: film,
    reference: { mp4: source, guide: "Central product reveal" },
    hook: "Cut",
    durationSeconds: 12,
    beatSummary: "One",
    voiceover: "Test",
  });
  const parts = generateTextMock.mock.lastCall?.[0].messages[0].content;
  expect(parts[0].text).toContain("Compare shot by shot");
  expect(parts).toEqual([
    expect.objectContaining({
      text: expect.stringContaining("Central product reveal"),
    }),
    { type: "file", mediaType: "video/mp4", data: film },
    expect.objectContaining({ text: expect.stringContaining("Film B") }),
    { type: "file", mediaType: "video/mp4", data: source },
  ]);
  expect(result.pass).toBe(false);
});

it.each([1, 9])(
  "judges an adaptation of %i source shots on the target timeline and blocks a missing payoff",
  async (sourceShotCount) => {
    const original = Buffer.from("wide original");
    generateTextMock.mockResolvedValueOnce({
      output: {
        pass: true,
        summary: "The payoff is missing.",
        findings: [
          {
            severity: "p0",
            category: "reference_mismatch",
            timestampSec: 8,
            detail: "No result after the build-up",
            fix: "Show the outcome in the final shot.",
          },
        ],
      },
    });
    const result = await reviewRenderedShortVideo({
      mp4: Buffer.from("vertical"),
      reference: {
        mp4: original,
        guide: "Reveal the result",
        cutTimes: [3.5, 8],
        durationSec: 11,
        adaptation: {
          sourceDurationSec: 32,
          sourceAspectRatio: "16:9",
          sourceShotCount,
        },
      },
      hook: "See this",
      durationSeconds: 11.02,
      beatSummary: "Three shots",
      voiceover: "Test",
    });
    const parts = generateTextMock.mock.lastCall?.[0].messages[0].content;
    const prompt = parts[0].text;
    expect(parts[3].data).toBe(original);
    if (sourceShotCount === 1) {
      expect(prompt).toContain("one continuous take");
      expect(prompt).toContain("Do not demand visible cuts");
    } else {
      expect(prompt).toContain("32s in 16:9 with 9 shots");
      expect(prompt).toContain("timing of A's cuts");
    }
    expect(prompt).toContain("9:16 target of 11s with 3 beats");
    expect(prompt).toContain("[3.5,8]");
    expect(prompt).toContain("opening, build-up and payoff");
    expect(prompt).toContain("relative placement");
    expect(prompt).toContain("recomposes");
    expect(prompt).not.toContain("Compare shot by shot");
    expect(prompt).toContain("foreign_brand (p0)");
    expect(result.pass).toBe(false);
  },
);
