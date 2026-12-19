import { describe, expect, it } from "vitest";

import type { LaunchSpans } from "./launch-film";
import {
  fitLaunchScore,
  type LaunchScoreTimes,
  launchMusicSchema,
  launchScoreCheck,
  launchScoreInput,
  launchScoreMarks,
  launchScoreRequest,
  launchScoreShift,
  launchScoreTimes,
  launchScoreUsd,
  layScoreAsWritten,
} from "./launch-film-score";
import type { BeatGrid } from "./music-beat";

const spans: LaunchSpans = {
  hook: { start: 0.1, end: 3.2 },
  buildUp: { start: 3.6, end: 9.8 },
  pivot: { start: 10.4, end: 12.1 },
  problem: { start: 12.6, end: 17.9 },
  convergence: { start: 18.3, end: 23.4 },
  reveal: { start: 23.9, end: 26.3 },
};

/** The music starts a bar and a half before the film, so the drop is 12s into the track. */
const times: LaunchScoreTimes = {
  lead: -1.5,
  pivot: 10.5,
  problem: 13.5,
  convergence: 18.5,
  logo: 28,
};

const grid = (over: Partial<BeatGrid> = {}): BeatGrid => ({
  bpm: 120,
  beatSeconds: 0.5,
  firstBeat: 0,
  firstDownbeat: 0,
  confidence: 0.8,
  barConfidence: 0.4,
  beats: [],
  downbeats: [],
  ...over,
});

describe("launchScoreTimes", () => {
  it("puts the film's turns on beats and starts the music whole bars before the pivot", () => {
    expect(launchScoreTimes(spans, 30)).toEqual(times);
  });

  it("holds the drop three seconds when the problem is spoken sooner", () => {
    const soon = launchScoreTimes(
      { ...spans, problem: { start: 11, end: 17.9 } },
      30,
    )!;
    expect(soon.problem).toBe(13.5);
  });

  it("makes no plan when a part is too short for the model", () => {
    const early = { ...spans, pivot: { start: 2.4, end: 4 } };
    expect(launchScoreTimes(early, 30)).toBeNull();
    const noDrop = { ...spans, convergence: { start: 12, end: 20 } };
    expect(launchScoreTimes(noDrop, 30)).toBeNull();
    const noEnd = { ...spans, convergence: { start: 26.4, end: 27 } };
    expect(launchScoreTimes(noEnd, 30)).toBeNull();
  });
});

describe("launchScoreInput", () => {
  it("turns the film's timeline into the six sections of the score", () => {
    const { chunks } = launchScoreInput(times).composition_plan;
    expect(chunks.map((chunk) => [chunk.text, chunk.duration_ms])).toEqual([
      ["[Intro]", 6000],
      ["[Build]", 6000],
      ["[Drop]", 3000],
      ["[Breakdown]", 5000],
      ["[Chorus]", 9500],
      ["[Outro]", 3000],
    ]);
    // The music starts at the lead, so the drop falls on the pivot.
    expect(times.lead + (6000 + 6000) / 1000).toBe(times.pivot);
    expect(chunks[1]!.positive_styles).toContain(
      "everything cuts out on the last beat",
    );
    expect(chunks[2]!.positive_styles).toContain("hard drop");
    expect(chunks[5]!.positive_styles).toContain(
      "one final big hit on the first beat",
    );
    for (const chunk of chunks) {
      expect(chunk.duration_ms).toBeGreaterThanOrEqual(3000);
      expect(chunk.negative_styles).toContain("vocals");
    }
  });

  it("sets the tempo and the brand's mood on the first section only", () => {
    const calm = launchScoreInput(times, "Calm, warm and caring");
    const [first, second] = calm.composition_plan.chunks;
    expect(first!.positive_styles).toContain("120 BPM");
    expect(first!.positive_styles).toContain("warm confident modern pop");
    expect(first!.positive_styles).toContain("instrumental");
    expect(second!.positive_styles).not.toContain("120 BPM");
    expect(
      launchScoreInput(times, "Bold, fearless").composition_plan.chunks[0]!
        .positive_styles,
    ).toContain("hard-hitting electronic launch anthem");
  });

  it("writes one opening section when two would be too short", () => {
    const short = { ...times, lead: -0.5, pivot: 5.5 };
    const { chunks } = launchScoreInput(short).composition_plan;
    expect(chunks[0]).toMatchObject({ text: "[Build]", duration_ms: 6000 });
    expect(chunks[1]!.text).toBe("[Drop]");
  });

  it("runs the drop to the convergence when there is no room to pull back", () => {
    const tight = { ...times, problem: 17, convergence: 18.5 };
    const { chunks } = launchScoreInput(tight).composition_plan;
    expect(chunks.map((chunk) => chunk.text)).toEqual([
      "[Intro]",
      "[Build]",
      "[Drop]",
      "[Chorus]",
      "[Outro]",
    ]);
    expect(chunks[2]!.duration_ms).toBe(8000);
  });
});

describe("launchScoreRequest", () => {
  it("prices the request at fal's list price for the seconds asked", () => {
    const request = launchScoreRequest({
      brief: "Brand: Acme\nTone: Bold, fearless",
      spans,
      seconds: 30,
    })!;
    // 32.5 seconds at $0.60 a minute.
    expect(launchScoreUsd(request.input)).toBe(0.325);
    expect(request.music).toEqual({ kind: "score", usd: 0.325, times });
    expect(launchMusicSchema.parse(request.music)).toEqual(request.music);
    expect(request.input.composition_plan.chunks[0]!.positive_styles).toContain(
      "hard-hitting electronic launch anthem",
    );
  });

  it("is null when the film's parts make no plan", () => {
    expect(
      launchScoreRequest({
        brief: "x",
        spans: { ...spans, pivot: { start: 2.4, end: 4 } },
        seconds: 30,
      }),
    ).toBeNull();
  });
});

const RATE = 22_050;

/** A track of `seconds` whose level is `level(time)`, as a steady tone. */
function track(seconds: number, level: (time: number) => number) {
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let n = 0; n < samples.length; n += 1)
    samples[n] = level(n / RATE) * Math.sin((2 * Math.PI * 220 * n) / RATE);
  return samples;
}

describe("launchScoreCheck", () => {
  // In the track's own time the pivot is at 12s and the convergence at 20s.
  const written = (time: number) =>
    time < 8 ? 0.3 : time < 11.5 ? 0.5 : time < 12 ? 0.02 : 0.8;

  it("accepts a track that cuts out before the pivot and drops on it", () => {
    const check = launchScoreCheck(track(30, written), RATE, times);
    expect(check.followed).toBe(true);
    expect(check.dipDb).toBeGreaterThan(20);
    expect(check.dropDb).toBeGreaterThan(20);
    expect(check.introDb).toBeCloseTo(20 * Math.log10(0.8 / 0.3), 1);
  });

  it("rejects a flat track", () => {
    const check = launchScoreCheck(
      track(30, () => 0.5),
      RATE,
      times,
    );
    expect(check.followed).toBe(false);
    expect(check.dipDb).toBeCloseTo(0, 1);
    expect(check.dropDb).toBeCloseTo(0, 1);
  });

  it("accepts a track that drops on the pivot without a cut-out of its own", () => {
    const check = launchScoreCheck(
      track(30, (time) => (time < 12 ? 0.3 : 0.8)),
      RATE,
      times,
    );
    expect(check.followed).toBe(true);
    expect(check.dipDb).toBeCloseTo(0, 1);
    expect(check.riseDb).toBeGreaterThan(4);
  });

  it("rejects a track that only dips and comes back as it was", () => {
    const check = launchScoreCheck(
      track(30, (time) => (time >= 11.5 && time < 12 ? 0.02 : 0.5)),
      RATE,
      times,
    );
    expect(check.followed).toBe(false);
    expect(check.dropDb).toBeGreaterThan(20);
    expect(check.riseDb).toBeCloseTo(0, 1);
  });

  it("rejects a track whose rise on the pivot is too small", () => {
    const check = launchScoreCheck(
      track(30, (time) => (time < 12 ? 0.5 : 0.6)),
      RATE,
      times,
    );
    expect(check.followed).toBe(false);
    expect(check.riseDb).toBeCloseTo(20 * Math.log10(0.6 / 0.5), 1);
  });

  it("rejects a track whose opening is its loudest part", () => {
    const check = launchScoreCheck(
      track(30, (time) => (time < 4 ? 1 : written(time) * 0.6)),
      RATE,
      times,
    );
    expect(check.followed).toBe(false);
    expect(check.introDb).toBeLessThan(-1.5);
  });

  it("rejects a track that ends before the film turns", () => {
    const check = launchScoreCheck(track(8, written), RATE, times);
    expect(check.followed).toBe(false);
    expect(check.dropDb).toBeNull();
  });
});

describe("launchScoreCheck finding the drop", () => {
  it("finds a drop that came a little late", () => {
    const late = (time: number) => (time < 12.3 ? 0.3 : 0.8);
    const check = launchScoreCheck(track(30, late), RATE, times);
    expect(check.followed).toBe(true);
    expect(check.dropAt).toBeCloseTo(12.3, 1);
  });
});

describe("fitLaunchScore", () => {
  // The drop was asked for 12s into the track; laid as written it falls at 10.5s.
  it("lays the track from its lead when the drop is where it was asked", () => {
    expect(fitLaunchScore(grid(), times, 12, 10.5)).toEqual({
      tempo: 1,
      trim: 1.5,
      bars: false,
    });
  });

  it("puts the beat nearest the found drop on the cut", () => {
    const fit = fitLaunchScore(grid({ firstBeat: 0.08 }), times, 12.12, 10.5)!;
    expect(fit.trim).toBeCloseTo(12.08 - 10.5, 6);
  });

  it("moves a drop that came late onto the pivot's cut", () => {
    const fit = fitLaunchScore(grid(), times, 12.3, 10.5)!;
    expect(fit.trim).toBeCloseTo(2, 6);
  });

  it("moves the drop onto a pivot cut that moved by a beat", () => {
    expect(fitLaunchScore(grid(), times, 12, 11)!.trim).toBeCloseTo(1, 6);
    expect(fitLaunchScore(grid(), times, 12, 10)!.trim).toBeCloseTo(2, 6);
  });

  it("keeps the beats on the grid and the drop on the cut when the tempo is corrected", () => {
    const fit = fitLaunchScore(
      grid({ bpm: 119, beatSeconds: 60 / 119, firstBeat: 0.1 }),
      times,
      12.1,
      10.5,
    )!;
    expect(fit.tempo).toBeCloseTo(120 / 119, 6);
    const beat = 0.1 / fit.tempo - fit.trim;
    const off = (((beat - 10.5) % 0.5) + 0.5) % 0.5;
    expect(Math.min(off, 0.5 - off)).toBeCloseTo(0, 6);
    expect(Math.abs(12.1 / fit.tempo - fit.trim - 10.5)).toBeLessThan(0.26);
  });

  it("lays a track with no clear beat by its found drop alone", () => {
    expect(fitLaunchScore(null, times, 12.2, 10.5)).toEqual({
      tempo: 1,
      trim: expect.closeTo(1.7, 6),
      bars: false,
    });
    expect(fitLaunchScore(grid({ confidence: 0.1 }), times, 12, 11)).toEqual({
      tempo: 1,
      trim: 1,
      bars: false,
    });
  });

  it("is null when the cut moved too far from where the score was written to", () => {
    expect(fitLaunchScore(grid(), times, 12, 12)).toBeNull();
    expect(fitLaunchScore(null, times, 12, 8)).toBeNull();
  });
});

describe("layScoreAsWritten", () => {
  it("starts the score its lead before the film", () => {
    expect(layScoreAsWritten(null, times)).toEqual({
      tempo: 1,
      trim: 1.5,
      bars: false,
    });
  });

  it("moves it at most a quarter beat so its beats fall on the grid, even with a beat a score measures low", () => {
    const late = layScoreAsWritten(
      grid({ firstBeat: 0.273, confidence: 0.3 }),
      times,
    );
    expect(late.trim).toBeCloseTo(1.273, 6);
    const early = layScoreAsWritten(grid({ firstBeat: 0.023 }), times);
    expect(early.trim).toBeCloseTo(1.523, 6);
  });

  it("does not move it by a beat that is noise", () => {
    expect(
      layScoreAsWritten(grid({ firstBeat: 0.273, confidence: 0.29 }), times),
    ).toEqual({ tempo: 1, trim: 1.5, bars: false });
  });

  it("leaves it as written when its tempo is not the asked one", () => {
    expect(layScoreAsWritten(grid({ bpm: 96, firstBeat: 0.2 }), times)).toEqual(
      { tempo: 1, trim: 1.5, bars: false },
    );
  });

  it("moves it by whole beats so its pivot is on the film's pivot cut", () => {
    // Written to turn at 10.5 s; the director cut the pivot at 11 s.
    const shift = launchScoreShift(times, 11);
    expect(shift).toBe(0.5);
    expect(layScoreAsWritten(null, times, shift).trim).toBeCloseTo(1, 6);
    expect(launchScoreMarks(times, shift)).toEqual({
      pivot: 11,
      convergence: 19,
      logo: 28.5,
    });
    // No pivot cut, or one too far away: as written.
    expect(launchScoreShift(times, null)).toBe(0);
    expect(launchScoreShift(times, 12)).toBe(0);
  });
});
