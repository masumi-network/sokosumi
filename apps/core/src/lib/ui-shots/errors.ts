/**
 * Why UI shots were not made: an address they may not film, a reel that
 * would take too long, or a page or render that failed. The message is for
 * the person who asked and names no internals.
 */
export type UiShotsFailure = "refused" | "too_long" | "failed";

export class UiShotsError extends Error {
  constructor(
    readonly failure: UiShotsFailure,
    message: string,
  ) {
    super(message);
    this.name = "UiShotsError";
  }
}

export const UI_SHOTS_TOO_LONG =
  "Making these UI shots took too long. Try fewer pages or no end card.";
