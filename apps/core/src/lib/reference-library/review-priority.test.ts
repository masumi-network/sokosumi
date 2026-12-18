import { describe, expect, it } from "vitest";

import {
  type ReviewScanRow,
  reviewOrder,
  reviewPriority,
} from "./review-priority";

const clean: ReviewScanRow = {
  width: 1200,
  height: 1600,
  usable: 4,
  textAmount: "little",
  hasEmbedding: true,
  description: "A woman in a red coat holds an umbrella over a bold headline.",
  technique: "lithograph, flat colour",
  layout: "big central figure, headline across the top",
  era: "1950s",
  suits: ["promo"],
  inUse: false,
  duplicateSource: false,
};

describe("reviewPriority", () => {
  it("puts an in-loop usable 4 without flags at 2", () => {
    expect(reviewPriority(clean)).toEqual({ priority: 2, flags: [] });
  });

  it("puts an in-loop usable 5 without flags at 3", () => {
    expect(reviewPriority({ ...clean, usable: 5 })).toEqual({
      priority: 3,
      flags: [],
    });
  });

  it.each([
    ["usable below 4", { usable: 3 }],
    ["lots of text", { textAmount: "lots" }],
    ["no embedding", { hasEmbedding: false }],
  ] as const)("puts a row out of the loop (%s) at 4", (_name, patch) => {
    expect(reviewPriority({ ...clean, ...patch }).priority).toBe(4);
  });

  it("keeps the flags of a row out of the loop", () => {
    expect(
      reviewPriority({ ...clean, usable: 2, width: 300, height: 400 }),
    ).toEqual({
      priority: 4,
      flags: ["low_res"],
    });
  });

  it.each([
    ["in_use", { inUse: true }],
    ["low_res", { width: 599, height: 400 }],
    ["extreme_aspect", { width: 2600, height: 1000 }],
    ["extreme_aspect", { width: 700, height: 1800 }],
    ["doubt_words", { description: "A photograph of a poster on a wall." }],
    ["doubt_words", { technique: "offset print, faded colours" }],
    ["doubt_words", { layout: "a book spread across two pages" }],
    ["doubt_words", { description: "A torn label with a WATERMARK." }],
    ["doubt_words", { description: "A label stamped twice, watermarked." }],
    ["unknown_era", { era: "unknown" }],
    ["unknown_era", { era: " " }],
    ["no_suits", { suits: [] }],
    ["duplicate_source", { duplicateSource: true }],
  ] as const)("flags %s and puts an in-loop row at 1", (flag, patch) => {
    expect(reviewPriority({ ...clean, usable: 5, ...patch })).toEqual({
      priority: 1,
      flags: [flag],
    });
  });

  it("keeps a side of exactly 600 and a ratio of exactly 2.5 unflagged", () => {
    expect(reviewPriority({ ...clean, width: 600, height: 240 }).flags).toEqual(
      [],
    );
  });

  it("does not match a doubt word inside another word", () => {
    expect(
      reviewPriority({ ...clean, description: "A stampede of horses." }).flags,
    ).toEqual([]);
  });

  it("lists several flags in a fixed order", () => {
    expect(
      reviewPriority({
        ...clean,
        era: "unknown",
        inUse: true,
        width: 500,
        height: 300,
      }).flags,
    ).toEqual(["in_use", "low_res", "unknown_era"]);
  });
});

describe("reviewOrder", () => {
  it("is the same for an id on every run, and a positive 32-bit integer", () => {
    const id = "01a1eb53-3608-720e-8fa1-84dcd2eb5ec9";
    expect(reviewOrder(id)).toBe(reviewOrder(id));
    expect(Number.isInteger(reviewOrder(id))).toBe(true);
    expect(reviewOrder(id)).toBeGreaterThanOrEqual(0);
    expect(reviewOrder(id)).toBeLessThanOrEqual(2 ** 31 - 1);
  });

  it("shuffles ids that were loaded one after another", () => {
    const ids = Array.from(
      { length: 50 },
      (_, at) => `01a1eb53-3608-720e-8fa1-${String(at).padStart(12, "0")}`,
    );
    const shuffled = [...ids].sort((a, b) => reviewOrder(a) - reviewOrder(b));
    expect(shuffled).not.toEqual(ids);
    expect(new Set(ids.map(reviewOrder)).size).toBe(ids.length);
  });
});
