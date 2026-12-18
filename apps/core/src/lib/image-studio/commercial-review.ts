import { failOpen } from "@/lib/fail-open";
import { commercialEdit, FILM_FPS, type Film } from "./commercial-board";
import {
  type LaunchPlan,
  launchScriptText,
  launchSectionTimes,
} from "./launch-film";
import {
  reviewRenderedShortVideo,
  type ShortVideoReviewFinding,
} from "./short-video-video-review";

type Category = ShortVideoReviewFinding["category"];

/**
 * A film of a brand with no product pictures can only show its page: a new
 * render would show the same page, so that finding holds nothing back.
 */
const ORDINARY_PASSES: readonly Category[] = ["product_absent"];
/**
 * A launch film has no captions, no presenter and names the product only on
 * its closing card, all by design. What still holds it back: a cut-off voice,
 * unreadable or clipped type, and broken or empty frames.
 */
const LAUNCH_PASSES: readonly Category[] = [
  "product_absent",
  "subtitles",
  "page_collision",
  "lip_sync",
];

function ordinaryBeats(seconds: Film["brief"]["durationSeconds"]): string {
  return commercialEdit(seconds)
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
    .join("\n");
}

function launchBeats(plan: LaunchPlan, seconds: number): string {
  const end = plan.words.at(-1)?.end ?? seconds;
  return [
    "This is a 16:9 launch film, not a vertical Reel. Judge it as what it is:",
    "- It has no subtitles or captions, by design. Do not report missing subtitles.",
    "- It is cut fast: a new picture about every second. Large words on a flat black, white or brand-colour ground are the picture, by design; such a frame is not empty. Report empty_frame only for a second or more with nothing on it at all.",
    "- There is no presenter. Short silent live-action shots, some in black and white, sit between the words.",
    "- The product and the brand are not named or shown until the closing card, by design. Do not report product_absent.",
    "- Report as overlay_collision (p0) any word that is cut off by the edge of the frame, overlaps other type, or is too small or too faint to read.",
    "The script follows six sections:",
    ...launchSectionTimes(plan.script, plan.words),
    `${end.toFixed(2)}s to ${seconds.toFixed(2)}s: closing card on black with the logo and the site address, music only, no voiceover.`,
  ].join("\n");
}

/**
 * Watches the finished commercial before it is posted for the owner. Returns
 * what a viewer would see as broken, or null when the film may be posted. A
 * reviewer outage does not hold the film back.
 *
 * `launchDelivered` says the delivered edit is the film's launch film (the
 * job's stored `launchFilm.delivered`, see `readLaunchOutcome`): it is then
 * judged against its own script and rules, not the ordinary edit's.
 */
export async function commercialReviewBlocker(
  film: Film,
  mp4: Uint8Array,
  options: { launchDelivered?: boolean } = {},
): Promise<string | null> {
  const seconds = film.brief.durationSeconds;
  const launch = options.launchDelivered && film.launch ? film.launch : null;
  const passes = launch ? LAUNCH_PASSES : ORDINARY_PASSES;
  try {
    const review = await reviewRenderedShortVideo({
      mp4: Buffer.from(mp4),
      voiceover: launch
        ? launchScriptText(launch.script)
        : film.story.narration,
      contentLanguage: film.story.languageCode,
      hook: launch ? launch.script.hook : film.story.hook,
      durationSeconds: seconds,
      format: launch
        ? "horizontal 16:9 launch film (large type and drawn pictures cut fast, with short silent live-action shots, under a voiceover; no captions and no presenter, by design)"
        : `${
            film.brief.aspectRatio === "16:9"
              ? "horizontal 16:9"
              : "vertical 9:16"
          } brand commercial (live-action footage and the real product under a voiceover, with no presenter speaking to camera)`,
      beatSummary: launch
        ? launchBeats(launch, seconds)
        : ordinaryBeats(seconds),
      abortSignal: AbortSignal.timeout(60_000),
    });
    const broken = review.findings.filter(
      (f) => f.severity === "p0" && !passes.includes(f.category),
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
