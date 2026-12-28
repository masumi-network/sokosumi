import { expect, it } from "vitest";
import {
  advanceFilm,
  briefSchema,
  commercialEdit,
  commercialShots,
  creditsPerCommercialVideo,
  type Film,
  fallbackFailedShotToGateway,
  filmCredits,
  nextTake,
  retryFailedShot,
  storySchema,
  withStandIns,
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
      seconds === 30 ? "detail" : "hero",
      "demo",
      "proof",
      "payoff",
      "card",
    ]);
    for (const [i, c] of cuts.entries()) {
      expect(c.start).toBe(cuts[i - 1]?.end ?? 0);
      // Only generated footage is bound by its five-second source.
      if (!["demo", "proof", "card"].includes(c.source))
        expect(c.inFrame + c.frames).toBeLessThanOrEqual(120);
    }
    if (seconds === 30) {
      expect(cuts.find((c) => c.source === "demo")?.start).toBe(180);
      expect(cuts.at(-2)?.source).toBe("payoff");
      const product = cuts
        .filter((c) => c.source === "demo" || c.source === "proof")
        .reduce((sum, c) => sum + c.frames, 0);
      expect(product / (seconds * 24)).toBeGreaterThanOrEqual(0.4);
    }
    expect(commercialShots(seconds).map((s) => s.credits)).toEqual(
      seconds === 15 ? [40, 20, 40] : [40, 20, 20, 40],
    );
    expect(creditsPerCommercialVideo(seconds)).toBe(seconds === 15 ? 192 : 234);
  },
);
it("makes a vertical film when the brief names no aspect ratio", () => {
  expect(briefSchema.parse({ prompt: "restore family recordings" })).toEqual(
    expect.objectContaining({ aspectRatio: "9:16", durationSeconds: 15 }),
  );
});
it("keeps the same hero across takes, allows one retake per shot, and stops when a shot fails twice", () => {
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
  // An accepted hero leaves its frame for the payoff to animate.
  film.reference = "hero.png";
  expect(advanceFilm(film)?.name).toBe("obstacle");
  film.takes[1]!.defect = "tape must turn";
  expect(advanceFilm(film)?.prompt).toContain("tape must turn");
  const payoff = advanceFilm(film)!;
  expect(payoff.model).toContain("image-to-video");
  expect(payoff.prompt).toContain(story.person);
  expect(advanceFilm(film)).toBeNull();
  expect(filmCredits(film)).toBe(131);
  // A different shot (payoff) can take its own single retake (2 total for 15s);
  // a second defect on payoff skips it, and the film still finishes.
  payoff.defect = "another fault";
  const payoffRetake = advanceFilm(film)!;
  expect(payoffRetake.name).toBe("payoff");
  payoffRetake.defect = "still wrong";
  expect(advanceFilm(film)).toBeNull();
});
it("skips a shot that fails its retake and moves on, shooting the payoff from words without the hero", () => {
  const brief = briefSchema.parse({
    prompt: "restore family recordings",
    durationSeconds: 30,
  });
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
  const film: Film = {
    brief,
    story,
    preview: "board",
    colors: [],
    planningTokens: 100,
    takes: [{ ...nextTake(brief, story, "hero"), defect: "overlay" }],
    processing: false,
  };
  const retake = advanceFilm(film)!;
  expect(retake.name).toBe("hero");
  retake.defect = "overlay again";
  expect(advanceFilm(film)?.name).toBe("obstacle");
  film.takes.at(-1)!.path = "obstacle.mp4";
  const detail = advanceFilm(film)!;
  expect(detail.name).toBe("detail");
  detail.defect = "frozen action";
  // The film's third and last retake.
  const detailRetake = advanceFilm(film)!;
  expect(detailRetake.name).toBe("detail");
  detailRetake.defect = "frozen action";
  const payoff = advanceFilm(film)!;
  expect(payoff.name).toBe("payoff");
  expect(payoff.model).toContain("text-to-video");
  expect(filmCredits(film)).toBeLessThanOrEqual(creditsPerCommercialVideo(30));
  payoff.path = "payoff.mp4";
  expect(advanceFilm(film)).toBeNull();
});
it("fills a skipped shot with an accepted take that is not beside it in the edit", () => {
  expect(withStandIns(30, { hero: "h", obstacle: "o", payoff: "p" })).toEqual({
    hero: "h",
    obstacle: "o",
    detail: "h",
    payoff: "p",
  });
  expect(withStandIns(15, { obstacle: "o", payoff: "p" })).toEqual({
    hero: "p",
    obstacle: "o",
    payoff: "p",
  });
  expect(withStandIns(15, {})).toEqual({});
});
it("sends a shot the provider failed again once, as the same take and at no extra credits", () => {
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
  const film: Film = {
    brief,
    story,
    preview: "board",
    colors: [],
    planningTokens: 100,
    takes: [nextTake(brief, story, "hero")],
    processing: false,
  };
  const credits = filmCredits(film);

  expect(retryFailedShot(film)).toBe(film.takes[0]);
  expect(film.takes).toHaveLength(1);
  expect(filmCredits(film)).toBe(credits);
  // The second failure of the film ends it.
  expect(retryFailedShot(film)).toBeNull();
  // The retake a defect earns is still there.
  film.takes[0]!.defect = "her face warps";
  expect(advanceFilm(film)?.name).toBe("hero");
});
it("never sends again a shot that was stored, found faulty or is being worked on", () => {
  const brief = briefSchema.parse({ prompt: "restore family recordings" });
  const take = {
    name: "hero" as const,
    model: "model",
    prompt: "she listens",
    credits: 40,
    seconds: 5 as const,
  };
  const film = (over: Partial<Film>, last: object = {}): Film =>
    ({
      brief,
      preview: "board",
      colors: [],
      planningTokens: 100,
      processing: false,
      takes: [{ ...take, ...last }],
      ...over,
    }) as Film;

  expect(retryFailedShot(film({ processing: true }))).toBeNull();
  expect(retryFailedShot(film({}, { path: "take.mp4" }))).toBeNull();
  expect(retryFailedShot(film({}, { defect: "blurred" }))).toBeNull();
});

it("allows one Vercel AI Gateway video fallback per film for a waiting take", () => {
  const brief = briefSchema.parse({ prompt: "restore family recordings" });
  const take = {
    name: "hero" as const,
    model: "model",
    prompt: "she listens",
    credits: 40,
    seconds: 5 as const,
  };
  const waiting = {
    brief,
    preview: "board",
    colors: [],
    planningTokens: 100,
    processing: false,
    providerRetries: 1,
    takes: [take],
  } as unknown as Film;

  expect(fallbackFailedShotToGateway(waiting)).toBe(waiting.takes[0]);
  expect(waiting.gatewayFallbacks).toBe(1);
  expect(fallbackFailedShotToGateway(waiting)).toBeNull();
});
