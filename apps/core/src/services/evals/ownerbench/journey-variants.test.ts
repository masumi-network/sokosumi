import { describe, expect, it } from "vitest";
import {
  OWNER_STEP_VARIANTS,
  ownerStepWording,
  wordingForRepeat,
} from "./journey-variants";
import { OWNER_JOURNEYS } from "./journeys";

/**
 * Names and words a rewording must keep when its original has them, and must
 * not add when it does not: the world's accounts, projects, people and
 * networks, and the words that decide what a request leaves open.
 */
const NAMES = [
  "Codepat",
  "CodePat",
  "Mira",
  "jami",
  "Padierfind",
  "Sokosumi Marketing",
  "Sokosumi Updates",
  "Sokosumi",
  "Soko Bots",
  "Sokobots",
  "utxo AG",
  "LinkedIn",
  "Instagram",
  "YouTube",
  "Cal.com Routing Forms AI",
  "Berlin",
  "December",
  "Europe",
  "EU",
  "Monday",
  "Tuesday",
  "Thursday",
  "Friday",
  "Files",
  "personal account",
  "launch week",
  "sales teams",
];

/** Quoted text, links, @handles, times and numbers: kept word for word. */
function exactParts(message: string): string[] {
  return [
    ...(message.match(/"[^"]+"/g) ?? []),
    ...(message.match(/https?:\/\/\S+[^\s.,)]/g) ?? []),
    ...(message.match(/@\w+/g) ?? []),
    ...(message.match(/\$?\d+(?:[,:]\d+)*/g) ?? []),
  ];
}

const has = (text: string, name: string) =>
  new RegExp(`(^|[^\\w])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(
    text,
  );

const ownerSteps = OWNER_JOURNEYS.filter(
  (journey) => !journey.id.startsWith("owner-holdout-"),
).flatMap((journey) =>
  journey.steps.flatMap((step, index) =>
    step.kind === "owner"
      ? [{ journeyId: journey.id, index, message: step.message }]
      : [],
  ),
);

describe("B8 wording variants", () => {
  it("covers every dev owner step with two distinct rewordings, and nothing else", () => {
    const covered = Object.entries(OWNER_STEP_VARIANTS).flatMap(
      ([journeyId, steps]) =>
        Object.keys(steps).map((index) => `${journeyId}#${index}`),
    );
    expect(covered.sort()).toEqual(
      ownerSteps.map((step) => `${step.journeyId}#${step.index}`).sort(),
    );
    for (const { journeyId, index, message } of ownerSteps) {
      const variants = OWNER_STEP_VARIANTS[journeyId]![index]!;
      expect(new Set([message, ...variants]).size, journeyId).toBe(3);
      for (const variant of variants)
        expect(variant.trim(), journeyId).not.toBe("");
    }
  });

  it.each(ownerSteps)(
    "$journeyId step $index keeps its facts and adds no name",
    ({ journeyId, index, message }) => {
      for (const variant of OWNER_STEP_VARIANTS[journeyId]![index]!) {
        for (const part of exactParts(message))
          expect(variant, `keeps ${part}`).toContain(part);
        for (const part of exactParts(variant))
          expect(message, `adds ${part}`).toContain(part);
        for (const name of NAMES)
          expect(has(variant, name), `${name} in "${variant}"`).toBe(
            has(message, name),
          );
      }
    },
  );

  it("leaves open what the original leaves open", () => {
    // No account or whole Project name where the owner named none.
    for (const variant of [
      ...OWNER_STEP_VARIANTS["owner-which-x-account"]![0]!,
      ...OWNER_STEP_VARIANTS["owner-pdf-to-x-posts"]![0]!,
    ])
      expect(variant).not.toMatch(/@|Sokosumi Marketing|Padierfind/);
    // A bare "launch something new" and "more on Instagram" stay bare.
    for (const variant of OWNER_STEP_VARIANTS["owner-cuso-launch"]![0]!)
      expect(variant.length).toBeLessThan(45);
    for (const variant of OWNER_STEP_VARIANTS["owner-cuso-ambiguous-more"]![0]!)
      expect(variant).not.toMatch(/post|reel|story|week|\d/i);
  });

  it("sends the original on repeat 1, then each variant, and only when switched on", () => {
    expect(
      [1, 2, 3, 4].map((repeat) => wordingForRepeat(repeat, true)),
    ).toEqual([0, 1, 2, 0]);
    expect([1, 2, 3].map((repeat) => wordingForRepeat(repeat, false))).toEqual([
      0, 0, 0,
    ]);
    const [first] = ownerSteps;
    const variants = OWNER_STEP_VARIANTS[first!.journeyId]![first!.index]!;
    expect(
      [0, 1, 2].map((wording) =>
        ownerStepWording(
          first!.journeyId,
          first!.index,
          first!.message,
          wording,
        ),
      ),
    ).toEqual([first!.message, ...variants]);
    // A journey or step without variants (held-out) keeps its words.
    expect(ownerStepWording("owner-holdout-anything", 0, "Same words", 2)).toBe(
      "Same words",
    );
  });
});
