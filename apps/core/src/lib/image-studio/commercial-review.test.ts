import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import type { Film } from "./commercial-board";
import { commercialReviewBlocker } from "./commercial-review";
import { reviewRenderedShortVideo } from "./short-video-video-review";

vi.mock("./short-video-video-review", () => ({
  reviewRenderedShortVideo: vi.fn(),
}));

const film = {
  brief: { durationSeconds: 30, aspectRatio: "16:9" },
  story: { narration: "Mint in minutes.", languageCode: "en", hook: "Stuck?" },
} as Film;
const verdict = (severity: "p0" | "warn") => ({
  pass: severity === "warn",
  summary: "",
  costUsd: 0,
  modelId: "judge",
  findings: [
    {
      severity,
      timestampSec: 21.5,
      category: "audio_cutoff" as const,
      detail: "Voiceover ends mid-word",
      fix: "Shorten the narration",
    },
  ],
});

describe("commercialReviewBlocker", () => {
  // Braces matter: a returned mock would be called as the cleanup function.
  beforeEach(() => {
    vi.mocked(reviewRenderedShortVideo).mockReset();
  });

  it("holds a film with a p0 and tells the reviewer where the product is", async () => {
    vi.mocked(reviewRenderedShortVideo).mockResolvedValue(verdict("p0"));
    expect(await commercialReviewBlocker(film, new Uint8Array([1]))).toBe(
      "21.5s audio_cutoff: Voiceover ends mid-word",
    );
    expect(
      vi.mocked(reviewRenderedShortVideo).mock.calls[0]?.[0].beatSummary,
    ).toContain("7.50s the real product, no presenter");
    expect(
      vi.mocked(reviewRenderedShortVideo).mock.calls[0]?.[0].format,
    ).toContain("horizontal 16:9 brand commercial");
  });

  it("lets a film with only warnings through", async () => {
    vi.mocked(reviewRenderedShortVideo).mockResolvedValue(verdict("warn"));
    expect(await commercialReviewBlocker(film, new Uint8Array([1]))).toBeNull();
  });

  it("does not hold a film for showing only the page, which a new render cannot change", async () => {
    const seen = verdict("p0");
    vi.mocked(reviewRenderedShortVideo).mockResolvedValue({
      ...seen,
      findings: seen.findings.map((finding) => ({
        ...finding,
        category: "product_absent" as const,
      })),
    });
    expect(await commercialReviewBlocker(film, new Uint8Array([1]))).toBeNull();
  });

  it("does not hold a film back when the reviewer is down", async () => {
    const logged = expectCoreLog(
      "warn",
      "The review of a finished commercial could not run",
    );
    vi.mocked(reviewRenderedShortVideo).mockRejectedValue(new Error("503"));
    await expect(
      commercialReviewBlocker(film, new Uint8Array([1])),
    ).resolves.toBeNull();
    expect(logged[0]?.why).toBe("The reviewer call threw or timed out");
  });
});
