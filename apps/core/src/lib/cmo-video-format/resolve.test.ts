import { expect, it, vi } from "vitest";
import { CreativeBudgetLedger } from "@/services/cmo-creative-harness.service";
import { resolveShortVideoReference } from "./resolve";
import type { ReferenceRow } from "./selection";

const { lookup, download, choose } = vi.hoisted(() => ({
  lookup: vi.fn(),
  download: vi.fn(),
  choose: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { cmoVideoFormat: { findMany: lookup } },
}));
vi.mock("./source", () => ({ downloadReferenceVideo: download }));
vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: () => ({ model: "model" }),
}));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: choose,
}));
function sample(id: string): ReferenceRow {
  const beats = ["hook", "reveal", "logo"].map((kind, i) => ({
    kind,
    startSec: i * 4,
    durationSec: i === 2 ? 3 : 4,
    picture: "Colour on black",
    motion: "rack focus",
    text: "New text in upper third",
  }));
  return {
    id,
    status: "READY",
    enabled: true,
    needsPresenter: false,
    kinds: ["story"],
    aspectRatio: "9:16",
    durationSec: 11,
    cutTimes: [4, 8],
    card: {
      name: "Story",
      summary: "Studio",
      examples: { objectId: "legacy-private-media" },
      frames: ["foreign-image"],
      clip: "foreign-shot",
      durationSec: 11,
      constants: ["Centred"],
      palette: "Blue",
      typography: "Thin",
      sound: "Swell",
      beats,
      direction: {
        idea: "A texture resolves into an object",
        invariants: ["Sharp reveal"],
        shots: beats.map(({ startSec, durationSec }) => ({
          startSec,
          durationSec,
          camera: "tripod",
          framing: "tight",
          light: "side light",
          movement: "tilt",
          transition: "cut",
        })),
        accents: [{ atSec: 4, cue: "tick" }],
      },
    },
    soundCard: {
      summary: "Swell",
      bpm: 110,
      genre: ["pop"],
      sections: [{ startSec: 0, endSec: 11, text: "Lift", styles: [] }],
    },
  };
}

function resolveWith(ledger: CreativeBudgetLedger) {
  return resolveShortVideoReference({
    ledger,
    brief: "Our story",
    brand: "Ceramics",
    video: true,
    phone: false,
    music: true,
    presenter: false,
    budgetUsd: 2.2,
    recent: [],
    signal: AbortSignal.timeout(30000),
  });
}
it("uses text from enabled cards without fetching or passing legacy media", async () => {
  lookup.mockResolvedValueOnce([
    sample("1"),
    { ...sample("2"), enabled: false },
    sample("3"),
  ]);
  choose.mockResolvedValueOnce({
    output: { indices: [1] },
    providerMetadata: { gateway: { cost: 0.01 } },
  });
  const ledger = new CreativeBudgetLedger(2.2);
  const choice = await resolveWith(ledger);
  expect(ledger.settledUsd()).toBe(0.01);
  expect(lookup.mock.lastCall?.[0].select).not.toHaveProperty("sourceUrl");
  expect(download).not.toHaveBeenCalled();
  const request = choose.mock.lastCall?.[0];
  expect(request).not.toHaveProperty("messages");
  expect(request.prompt).toContain("New text in upper third");
  expect(JSON.stringify([request, choice])).not.toMatch(
    /foreign-image|foreign-shot|legacy-private-media|x\.com/,
  );
  expect(choice?.reference.id).toBe("3");
  expect(choice?.reference).not.toHaveProperty("mp4");
  expect(choice?.reference.shots).toEqual([
    { direction: expect.any(String) },
    { direction: expect.stringContaining("New text in upper third") },
    { direction: expect.any(String) },
  ]);
  expect(choice?.reference.guide).toContain(
    "A texture resolves into an object",
  );
  expect(choice?.reference.shots[1]?.direction).toContain("side light");
  expect(choice?.music.accents).toEqual([{ atSec: 4, cue: "tick" }]);
  expect(choice?.reference.guide).not.toContain("x.com");
  expect(choice?.closing).toBe("card");
});
it.each([1, 2])(
  "never downloads a rejected reference from a shortlist of %i",
  async (count) => {
    lookup.mockResolvedValueOnce([sample("1"), sample("2")].slice(0, count));
    choose.mockResolvedValueOnce({
      output: { indices: [] },
      providerMetadata: { gateway: { cost: 0.01 } },
    });
    expect(await resolveWith(new CreativeBudgetLedger(2.2))).toBeNull();
    expect(download).not.toHaveBeenCalled();
  },
);
it("directs a retimed vertical video from the measured timeline of a landscape edit", async () => {
  const row = sample("long");
  const original = {
    ...row,
    durationSec: 40,
    aspectRatio: "16:9",
    cutTimes: [8, 14, 30, 31, 34, 36],
  };
  const starts = [0, ...original.cutTimes];
  original.card = {
    ...(row.card as object),
    durationSec: 40,
    beats: starts.map((startSec, i) => ({
      kind: "scene",
      startSec,
      durationSec: (starts[i + 1] ?? 40) - startSec,
      picture: "n" + i,
      text: "New text in upper third",
      motion: "moves",
    })),
  };
  Reflect.deleteProperty(original.card, "direction");
  original.soundCard = {
    summary: "Swell",
    bpm: 110,
    genre: ["pop"],
    sections: [{ startSec: 0, endSec: 40, text: "Lift", styles: [] }],
  };
  lookup.mockResolvedValueOnce([original]);
  choose.mockResolvedValueOnce({
    output: { indices: [0] },
    providerMetadata: { gateway: { cost: 0.01 } },
  });
  const choice = await resolveWith(new CreativeBudgetLedger(2.2));
  expect(lookup.mock.lastCall?.[0].where).toMatchObject({
    durationSec: { gt: 0, lte: 60 },
    aspectRatio: { not: null },
  });
  expect(download).not.toHaveBeenCalled();
  expect(choice?.reference.adaptation).toEqual({
    sourceDurationSec: 40,
    sourceShotCount: 7,
    sourceAspectRatio: "16:9",
  });
  expect(choice?.reference.shots).toHaveLength(5);
  expect(choice?.reference.guide).toContain("Recompose in vertical 9:16");
  expect(choice?.music.durationSec).toBe(15);
  expect(choice?.music.soundCard.sections.at(-1)?.endSec).toBe(15);
  expect(choice?.music.cutTimes).toEqual(choice?.reference.cutTimes);
});
