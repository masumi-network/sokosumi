import { describe, expect, it } from "vitest";
import { FILM_FPS, filmSchema } from "./commercial-board";
import {
  LAUNCH_FPS,
  type LaunchScene,
  type LaunchScript,
  type LaunchWord,
  launchFilmApplies,
  launchPartName,
  launchPartsNeeded,
  launchSceneFrames,
  launchSceneProblems,
  launchScriptProblems,
  launchVoiceProblems,
} from "./launch-film";

const script: LaunchScript = {
  hook: "Art travels.",
  buildUp: "From hand to hand.",
  pivot: "Then a sale meant something new.",
  problem: "You are still at your desk.",
  convergence: "What if the mint ran itself?",
  reveal: "You make it. They choose.",
};

/** Words spread evenly so the last one ends at `end`. */
function spoken(end: number, count = 24): LaunchWord[] {
  return Array.from({ length: count }, (_, index) => ({
    word: `w${index}`,
    start: (index * end) / count,
    end: ((index + 1) * end) / count,
  }));
}

const html = (id: string, durationSec: number): LaunchScene => ({
  id,
  kind: "html",
  durationSec,
  html: `<b>${id}</b>`,
});

/** Twenty scenes of 1.5 s: a sound 30 s film. */
const film = (): LaunchScene[] =>
  Array.from({ length: 20 }, (_, index) => html(`s${index}`, 1.5));

describe("launch script checks", () => {
  it("refuses a script that names the brand before the reveal", () => {
    expect(
      launchScriptProblems({ ...script, problem: "NMKR is slow." }, "nmkr"),
    ).toEqual(["The brand is named before the reveal (problem)."]);
  });

  it("lets the reveal name the brand, and a word that only contains it", () => {
    expect(
      launchScriptProblems(
        { ...script, hook: "Artists made art.", reveal: "Now there is Art." },
        "Art",
      ),
    ).toEqual(["The brand is named before the reveal (hook)."]);
    expect(
      launchScriptProblems({ ...script, hook: "Artists drew." }, "Art"),
    ).toEqual([]);
  });

  it("accepts a voice that ends between 5 s and 2.5 s before the film's end", () => {
    expect(launchVoiceProblems(script, spoken(25), 30)).toEqual([]);
    expect(launchVoiceProblems(script, spoken(27.5), 30)).toEqual([]);
  });

  it("asks to cut a voice that leaves no room for the closing card", () => {
    const [problem] = launchVoiceProblems(script, spoken(29), 30);
    expect(problem).toMatch(/must end by 27\.5s\. Cut about \d+ words/);
  });

  it("asks for more words when the voice ends too early to fill the film", () => {
    const [problem] = launchVoiceProblems(script, spoken(23.7), 30);
    expect(problem).toMatch(
      /runs only 23\.7s.*between 25\.0s and 27\.5s\. Add about \d+ words/,
    );
  });

  it("refuses a voice without word timings", () => {
    expect(launchVoiceProblems(script, [], 30)).toHaveLength(1);
  });
});

describe("launch scene checks", () => {
  it("accepts a film of exactly the length, cut fast", () => {
    expect(launchSceneProblems(film(), 30)).toEqual([]);
  });

  it("refuses a film of the wrong total length", () => {
    expect(launchSceneProblems(film().slice(1), 30)[0]).toBe(
      "Scenes add up to 28.50s, not 30s.",
    );
  });

  it("refuses scenes that average over 1.7 s", () => {
    const slow = Array.from({ length: 15 }, (_, index) => html(`s${index}`, 2));
    expect(launchSceneProblems(slow, 30)).toEqual([
      "15 scenes average 2.0s each; cut faster (at least 18 scenes).",
    ]);
  });

  it("allows only the last scene to run past 3.5 s, up to 5 s", () => {
    const length = (scenes: LaunchScene[]) =>
      scenes.reduce((sum, scene) => sum + scene.durationSec, 0);
    const scenes = [
      ...Array.from({ length: 19 }, (_, index) => html(`s${index}`, 1.3)),
      html("card", 5),
    ];
    expect(launchSceneProblems(scenes, length(scenes))).toEqual([]);
    const long = [html("long", 3.6), ...scenes.slice(1)];
    expect(launchSceneProblems(long, length(long))).toEqual([
      "long: 3.6s is too long (max 3.5s before the closing card).",
    ]);
  });

  it("caps footage at 9 s and keeps a cut inside its 5 s shot", () => {
    const scenes = film();
    for (let index = 0; index < 7; index += 1)
      scenes[index] = {
        id: `f${index}`,
        kind: "footage",
        durationSec: 1.5,
        take: "hero",
        takeStartSec: index === 0 ? 4 : 0,
      };
    expect(launchSceneProblems(scenes, 30)).toEqual([
      "Footage runs 10.5s (max 9s).",
      "f0: runs past the end of the 5s shot.",
    ]);
  });

  it("refuses an html scene without html, footage without a take and repeated ids", () => {
    const scenes = film();
    scenes[0] = { id: "s1", kind: "html", durationSec: 1.5 };
    scenes[2] = { id: "s2", kind: "footage", durationSec: 1.5 };
    expect(launchSceneProblems(scenes, 30)).toEqual([
      "s1: an html scene needs html.",
      "s2: a footage scene needs a take.",
      "Scene ids must be unique.",
    ]);
  });

  it("gives the scenes exactly the film's frames, whatever the cut times", () => {
    const scenes = [html("a", 1.13), html("b", 0.87), html("c", 1.37)];
    const frames = launchSceneFrames(scenes);
    expect(frames.reduce((sum, scene) => sum + scene.frames, 0)).toBe(
      Math.round(3.37 * LAUNCH_FPS),
    );
    expect(frames[1]!.start).toBe(frames[0]!.frames);
  });
});

describe("launch parts", () => {
  it("names a part after everything that changes its frames", () => {
    const scene = html("a", 1);
    expect(launchPartName(scene, 24)).toBe(launchPartName(scene, 24));
    expect(launchPartName({ ...scene, html: "<i>a</i>" }, 24)).not.toBe(
      launchPartName(scene, 24),
    );
    expect(launchPartName(scene, 25)).not.toBe(launchPartName(scene, 24));
  });

  it("needs a video for an html scene, an overlay for footage with html, nothing for bare footage", () => {
    const needed = launchPartsNeeded([
      html("a", 1),
      {
        id: "b",
        kind: "footage",
        durationSec: 1,
        take: "hero",
        html: "<b>x</b>",
      },
      { id: "c", kind: "footage", durationSec: 1, take: "hero" },
    ]);
    expect(needed.map((part) => part.name.replace(/-.*\./, "."))).toEqual([
      "part.mp4",
      "overlay.mov",
    ]);
  });
});

describe("where a launch film applies", () => {
  const weekly = {
    weekly: true,
    durationSeconds: 30,
    aspectRatio: "16:9",
    switch: "on" as const,
  };

  it("applies to the weekly 30 s 16:9 commercial while switched on", () => {
    expect(launchFilmApplies(weekly)).toBe(true);
  });

  it.each([
    ["switched off", { switch: "off" as const }],
    ["a commercial outside the weekly slot", { weekly: false }],
    ["15 seconds", { durationSeconds: 15 }],
    ["9:16", { aspectRatio: "9:16" }],
  ])("leaves a commercial untouched when %s", (_, change) => {
    expect(launchFilmApplies({ ...weekly, ...change })).toBe(false);
  });
});

it("renders at the commercial's frame rate", () => {
  expect(LAUNCH_FPS).toBe(FILM_FPS);
});

it("keeps the launch plan on a film through its schema, and a film without one stays without", () => {
  const plan = {
    script,
    voice: "voice.mp3",
    words: spoken(26),
    brief: "Film length: exactly 30 seconds.",
  };
  expect(filmSchema.shape.launch.parse(plan)).toEqual(plan);
  expect(filmSchema.shape.launch.parse(undefined)).toBeUndefined();
});
