import { describe, expect, it } from "vitest";
import { type ReferenceRow, rankReferences } from "./selection";

const demo: ReferenceRow = {
  id: "demo",
  enabled: true,
  status: "READY",
  sourceUrl: "https://x.com/a/status/1",
  aspectRatio: "9:16",
  needsPresenter: false,
  kinds: ["product_demo"],
  durationSec: 15,
  cutTimes: [4, 8, 12],
  card: {
    name: "Clean reveal",
    summary: "Show the result again",
    durationSec: 15,
    constants: ["Locked camera"],
    palette: "Neutral",
    typography: "Bold",
    sound: "Two hits",
    beats: ["hook", "screen", "result", "end card"].map((kind, i) => ({
      kind,
      startSec: i * 4,
      durationSec: i === 3 ? 3 : 4,
      picture: "A product",
      motion: "Zoom",
      text: "",
    })),
  },
  soundCard: {
    summary: "Rising",
    bpm: 120,
    genre: ["house"],
    sections: [{ startSec: 0, endSec: 15, text: "Pulse", styles: ["house"] }],
  },
};
const context = {
  brief: "Product demo",
  brand: "Paper shop",
  presenter: false,
  video: true,
  phone: false,
  recent: [],
  budgetUsd: 2.2,
};
describe("Cuso's reference library", () => {
  it("prefers native edits and allows reframing, retaining presenter and product evidence requirements", () => {
    const rows = [
      demo,
      { ...demo, id: "off", enabled: false },
      { ...demo, id: "wide", aspectRatio: "16:9" },
      { ...demo, id: "cast", needsPresenter: true },
      { ...demo, id: "pending", status: "ANALYZING" as const },
    ];
    expect(rankReferences(rows, context).map((r) => r.id)).toEqual([
      "demo",
      "wide",
    ]);
    expect(
      rankReferences(rows, { ...context, video: false, phone: true }),
    ).toEqual([]);
  });
});

it("avoids a repeated edit and refuses timing drift or incomplete records", () => {
  const other = { ...demo, id: "second" };
  const ranked = rankReferences(
    [
      demo,
      other,
      { ...demo, id: "bad", cutTimes: [1, 6, 12] },
      { ...demo, id: "gone", soundCard: null },
    ],
    { ...context, recent: ["demo"] },
  );
  expect(ranked.map((r) => r.id)).toEqual(["second", "demo"]);
  expect(ranked[0]?.closing).toBe("card");
  expect(rankReferences([demo], { ...context, budgetUsd: 0.01 })).toHaveLength(
    0,
  );
});

function source(
  durationSec: number,
  cutTimes: number[],
  aspectRatio = "9:16",
): ReferenceRow {
  return {
    ...demo,
    durationSec,
    cutTimes,
    aspectRatio,
    card: {
      ...(demo.card as object),
      durationSec,
      beats: [0, ...cutTimes].map((startSec, i) => ({
        kind: i === 0 ? "hook" : i === cutTimes.length ? "logo" : "action",
        startSec,
        durationSec: Number(
          ((cutTimes[i] ?? durationSec) - startSec).toFixed(2),
        ),
        picture: "scene " + i,
        motion: "rise",
        text: "",
      })),
    },
    soundCard: {
      summary: "Build",
      bpm: 108,
      genre: [],
      sections: [
        { startSec: 0, endSec: durationSec, text: "Lift", styles: [] },
      ],
    },
  };
}

it.each([
  source(6.13, [], "1:1"),
  source(40, [1, 5, 12, 22, 32, 34]),
  source(15, []),
  source(14.03, [], "9:16"),
  source(
    16.9,
    [1.43, 2.2, 3.47, 4.47, 6.8, 8.13, 9.7, 11.17, 12.43, 13.87, 14.37, 14.87],
  ),
  source(15.05, [9.01, 9.08, 9.11, 9.14, 9.18, 10.88, 10.94, 11.01]),
  source(15, [1, 5, 12], "16:9"),
  source(
    60,
    Array.from({ length: 47 }, (_, i) => (i + 1) * 1.25),
    "4:5",
  ),
])(
  "converts a $durationSec s reference to a safe vertical shot list without mutating its source",
  (row) => {
    const original = structuredClone(row);
    const ref = rankReferences([row], context)[0]!;
    expect(ref).toBeDefined();
    expect(ref.source.durationSec).toBe(row.durationSec);
    expect(ref.source.cutTimes).toEqual(row.cutTimes);
    expect(ref.durationSec).toBeGreaterThanOrEqual(10);
    expect(ref.durationSec).toBeLessThanOrEqual(22.5);
    expect(ref.card.beats.length).toBeGreaterThanOrEqual(3);
    expect(ref.card.beats.length).toBeLessThanOrEqual(5);
    expect(ref.cutTimes).toEqual(
      ref.card.beats.slice(1).map((b) => b.startSec),
    );
    expect(
      ref.card.beats.every((b) => b.durationSec >= 2 && b.durationSec <= 4.5),
    ).toBe(true);
    if (ref.closing === "card")
      expect(ref.card.beats.at(-1)!.durationSec).toBeLessThanOrEqual(3.5);
    expect(ref.soundCard.sections.at(-1)?.endSec).toBe(ref.durationSec);
    expect(ref.sampleCutTimes).toHaveLength(ref.cutTimes.length);
    expect(row).toEqual(original);
  },
);

it("keeps all exact cuts for an already compatible template, including a landscape reframe", () => {
  for (const aspectRatio of ["9:16", "16:9"]) {
    const ref = rankReferences([{ ...demo, aspectRatio }], context)[0]!;
    expect(ref.cutTimes).toEqual(demo.cutTimes);
    expect(ref.durationSec).toBe(15);
    expect(ref.sampleCutTimes).toEqual(demo.cutTimes);
  }
});

it("uses the story rather than a flurry of transition frames to select and retime the key action", () => {
  const row = source(40, [1, 2, 2.2, 4, 10, 26, 32, 35]);
  const story = {
    styles: ["ugc", "tutorial"],
    channels: ["tiktok", "instagram"],
    narration: "voiceover",
    moments: [
      { startSec: 0, role: "hook", action: "unfinished box" },
      { startSec: 4, role: "setup", action: "missing label" },
      { startSec: 26, role: "proof", action: "show order screen" },
      { startSec: 35, role: "payoff", action: "seal box" },
    ],
  };
  const shots = (
    row.card as { beats: { startSec: number; durationSec: number }[] }
  ).beats.map((b) => ({
    ...b,
    camera: "static",
    framing: "tight",
    light: "warm",
    movement: "rise",
    transition: "cut",
  }));
  const direction = {
    idea: "Ship",
    invariants: ["order"],
    shots,
    accents: [
      { atSec: 26, cue: "hit" },
      { atSec: 39.99, cue: "bell" },
    ],
  };
  row.card = { ...(row.card as object), story, direction };
  row.soundCard = {
    summary: "Build",
    bpm: 112,
    genre: [],
    sections: [
      { startSec: 0, endSec: 26, text: "quiet", styles: [] },
      { startSec: 26, endSec: 40, text: "loud", styles: [] },
    ],
  };
  const ref = rankReferences([row], { ...context, channel: "tiktok" })[0]!;
  expect(ref.sampleCutTimes).toEqual([4, 26, 35]);
  expect(ref.durationSec).toBe(15);
  expect(ref.card.beats[2]?.picture).toContain("show order screen");
  expect(ref.direction?.accents[0]?.atSec).toBe(ref.cutTimes[1]);
  expect(ref.soundCard.sections[1]?.startSec).toBe(ref.cutTimes[1]);
  expect(ref.direction?.accents.at(-1)?.atSec).toBeLessThan(ref.durationSec);
  expect(ref.direction?.shots).toHaveLength(4);
  expect(ref.story?.styles).toContain("ugc");
});

it("never adapts invalid or conflicting data into a seemingly valid source", () => {
  const wrong = source(42, [4, 13, 28]);
  expect(
    rankReferences(
      [
        { ...wrong, cutTimes: [4, 14, 28] },
        source(61, []),
        { ...wrong, aspectRatio: null },
        { ...wrong, cutTimes: [4, 2, 4] },
        { ...wrong, card: { ...(wrong.card as object), direction: {} } },
      ],
      context,
    ),
  ).toEqual([]);
});

it("ranks matching channels and requires real video even for automatically detected demos", () => {
  const portrait = source(15, []);
  const story = {
    styles: ["ugc", "product_demo"],
    channels: ["tiktok"],
    narration: "voiceover",
    moments: [
      { startSec: 0, role: "hook", action: "Question" },
      { startSec: 4, role: "proof", action: "Show result" },
      { startSec: 11, role: "close", action: "Return" },
    ],
  };
  const detected = {
    ...portrait,
    id: "two",
    kinds: [],
    card: { ...(portrait.card as object), story },
  };
  const other = {
    ...detected,
    id: "one",
    card: { ...detected.card, story: { ...story, channels: ["youtube"] } },
  };
  expect(
    rankReferences([detected, other], {
      ...context,
      video: false,
      phone: true,
    }),
  ).toHaveLength(0);
  expect(
    rankReferences([detected, other], { ...context, channel: "tiktok" }).map(
      (r) => r.id,
    ),
  ).toEqual(["two", "one"]);
  expect(
    rankReferences([detected, other], { ...context, channel: "youtube" }).map(
      (r) => r.id,
    ),
  ).toEqual(["one", "two"]);
});

it("ignores an unusably short source without losing valid alternatives", () => {
  expect(rankReferences([source(0.01, []), demo], context)).toHaveLength(1);
});
