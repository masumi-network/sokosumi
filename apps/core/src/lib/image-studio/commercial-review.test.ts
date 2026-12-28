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

  describe("a delivered launch film", () => {
    const plan = {
      script: {
        hook: "Art travels.",
        buildUp: "From hand to hand.",
        pivot: "Then a sale meant something new.",
        problem: "You are still at your desk.",
        convergence: "What if the mint ran itself?",
        reveal: "You make it. They choose.",
      },
      voice: "voice.mp3",
      words: [{ word: "Art", start: 0, end: 26.1 }],
      brief: "Film length: exactly 30 seconds.",
    };
    const launched = { ...film, launch: plan } as Film;
    const asLaunch = { launchDelivered: true };
    const finding = (
      category: "subtitles" | "product_absent" | "lip_sync",
    ) => ({
      ...verdict("p0"),
      findings: [{ ...verdict("p0").findings[0]!, category }],
    });

    it("is described to the reviewer as it is: six sections, no captions, product at the end", async () => {
      vi.mocked(reviewRenderedShortVideo).mockResolvedValue(verdict("warn"));
      await commercialReviewBlocker(launched, new Uint8Array([1]), asLaunch);
      const asked = vi.mocked(reviewRenderedShortVideo).mock.calls[0]![0];
      expect(asked.voiceover).toBe(
        "Art travels. From hand to hand. Then a sale meant something new. You are still at your desk. What if the mint ran itself? You make it. They choose.",
      );
      expect(asked.hook).toBe("Art travels.");
      expect(asked.beatSummary).toContain(
        "no subtitles or captions, by design",
      );
      expect(asked.beatSummary).toContain("until the closing card, by design");
      expect(asked.beatSummary).toContain('reveal 0.00-26.10s: "You make it.');
      expect(asked.beatSummary).toContain("26.10s to 30.00s: closing card");
      expect(asked.beatSummary).not.toContain("the real product, no presenter");
    });

    it.each(["subtitles", "product_absent", "lip_sync"] as const)(
      "is not held back for its design (%s)",
      async (category) => {
        vi.mocked(reviewRenderedShortVideo).mockResolvedValue(
          finding(category),
        );
        expect(
          await commercialReviewBlocker(
            launched,
            new Uint8Array([1]),
            asLaunch,
          ),
        ).toBeNull();
      },
    );

    it("is still held back for a cut-off voice, clipped type or a broken frame", async () => {
      for (const category of [
        "audio_cutoff",
        "overlay_collision",
        "visual_glitch",
        "empty_frame",
      ] as const) {
        vi.mocked(reviewRenderedShortVideo).mockResolvedValue({
          ...verdict("p0"),
          findings: [{ ...verdict("p0").findings[0]!, category }],
        });
        expect(
          await commercialReviewBlocker(
            launched,
            new Uint8Array([1]),
            asLaunch,
          ),
        ).toContain(category);
      }
    });

    it("is reviewed as the ordinary edit when the commercial fell back to it", async () => {
      vi.mocked(reviewRenderedShortVideo).mockResolvedValue(
        finding("subtitles"),
      );
      // The plan stays on the film either way: only the stored outcome decides.
      expect(
        await commercialReviewBlocker(launched, new Uint8Array([1]), {
          launchDelivered: false,
        }),
      ).toContain("subtitles");
      expect(
        vi.mocked(reviewRenderedShortVideo).mock.calls[0]![0].voiceover,
      ).toBe("Mint in minutes.");
    });
  });
});
