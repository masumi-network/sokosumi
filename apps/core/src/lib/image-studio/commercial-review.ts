import { failOpen } from "@/lib/fail-open";
import { commercialEdit, FILM_FPS, type Film } from "./commercial-board";
import { reviewRenderedShortVideo } from "./short-video-video-review";

/**
 * Watches the finished commercial before it is posted for the owner. Returns
 * what a viewer would see as broken, or null when the film may be posted. A
 * reviewer outage does not hold the film back.
 */
export async function commercialReviewBlocker(
  film: Film,
  mp4: Uint8Array,
): Promise<string | null> {
  const seconds = film.brief.durationSeconds;
  try {
    const review = await reviewRenderedShortVideo({
      mp4: Buffer.from(mp4),
      voiceover: film.story.narration,
      contentLanguage: film.story.languageCode,
      hook: film.story.hook,
      durationSeconds: seconds,
      format: `${
        film.brief.aspectRatio === "16:9" ? "horizontal 16:9" : "vertical 9:16"
      } brand commercial (live-action footage and the real product under a voiceover, with no presenter speaking to camera)`,
      beatSummary: commercialEdit(seconds)
        .map(
          (cut) =>
            `${(cut.start / FILM_FPS).toFixed(2)}s ${
              cut.source === "demo" || cut.source === "proof"
                ? "the real product, no presenter"
                : cut.source === "card"
                  ? "closing brand card, no voiceover or subtitles"
                  : "silent live-action footage under the voiceover"
            }`,
        )
        .join("\n"),
      abortSignal: AbortSignal.timeout(60_000),
    });
    // A film of a brand with no product pictures can only show its page: a
    // new render would show the same page, so that finding holds nothing back.
    const broken = review.findings.filter(
      (f) => f.severity === "p0" && f.category !== "product_absent",
    );
    return broken.length
      ? broken
          .map(
            (f) => `${f.timestampSec.toFixed(1)}s ${f.category}: ${f.detail}`,
          )
          .join(" | ")
      : null;
  } catch (error) {
    return failOpen(
      null,
      { operation: "cmo_commercial_review" },
      {
        message: "The review of a finished commercial could not run",
        why: "The reviewer call threw or timed out",
        fix: "Nothing to do: the film is posted without a review. If it repeats, look up the error name and code under failure.",
      },
    )(error);
  }
}
