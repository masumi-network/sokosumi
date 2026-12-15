import { expect, it } from "vitest";
import {
  advanceFilm,
  briefSchema,
  commercialEdit,
  commercialShots,
  creditsPerCommercialVideo,
  type Film,
  filmCredits,
  nextTake,
  storySchema,
} from "./commercial-board";

it.each([15, 30] as const)(
  "validates every edit and quotes full sources and one retake for %i seconds",
  (seconds) => {
    const cuts = commercialEdit(seconds);
    expect(cuts[0]?.end).toBeLessThanOrEqual(48);
    expect(cuts.at(-1)).toMatchObject({ source: "card", end: seconds * 24 });
    expect(cuts.map((c) => c.source)).toEqual([
      "hero",
      "obstacle",
      "hero",
      ...(seconds === 30 ? ["detail"] : []),
      "demo",
      "proof",
      "payoff",
      ...(seconds === 30 ? ["demo"] : []),
      "card",
    ]);
    for (const [i, c] of cuts.entries()) {
      expect(c.start).toBe(cuts[i - 1]?.end ?? 0);
      expect(c.inFrame + c.frames).toBeLessThanOrEqual(120);
    }
    expect(commercialShots(seconds).map((s) => s.credits)).toEqual(
      seconds === 15 ? [40, 20, 40] : [40, 20, 20, 40],
    );
    expect(creditsPerCommercialVideo(seconds)).toBe(seconds === 15 ? 152 : 174);
  },
);
it("keeps the same hero across takes, charges failed attempts and never buys a second retry", () => {
  const brief = briefSchema.parse({ prompt: "restore family recordings" });
  const story = storySchema.parse({
    person: "mother",
    unfinishedJob: "a broken tape",
    obstacle: "hiss",
    result: "a laugh",
    motif: "tape",
    proof: "restore",
    hook: "Can you hear her?",
    narration: "Hear her laugh again.",
    cta: "Restore your tape",
    languageCode: "en",
    continuity: "warm amber studio",
    music: "quiet piano",
    actions: {
      hero: "she listens",
      obstacle: "tape turns",
      detail: "vinyl",
      payoff: "she laughs back",
    },
  });
  const hero = nextTake(brief, story, "hero");
  const film: Film = {
    brief,
    story,
    preview: "board",
    colors: [],
    planningTokens: 100,
    takes: [hero],
    processing: false,
  };
  expect(hero.prompt).toContain(story.person);
  expect(advanceFilm(film)?.name).toBe("obstacle");
  film.takes[1]!.defect = "tape must turn";
  expect(advanceFilm(film)?.prompt).toContain("tape must turn");
  const payoff = advanceFilm(film)!;
  expect(payoff.model).toContain("image-to-video");
  expect(payoff.prompt).toContain(story.person);
  expect(advanceFilm(film)).toBeNull();
  expect(filmCredits(film)).toBe(131);
  payoff.defect = "another fault";
  expect(() => advanceFilm(film)).toThrow("retake limit");
});
