import { describe, expect, it } from "vitest";

import {
  creditsPerImageCents,
  imageOutputDimensions,
  imageOutputMegapixels,
} from "./image-credits.js";

const SQUARE_1K = { aspectRatio: "1:1", resolution: "1K" };

describe("imageOutputDimensions", () => {
  it("bounds the longest edge per tier and aligns to 32 pixels", () => {
    expect(imageOutputDimensions("16:9", "2K")).toEqual({
      width: 2048,
      height: 1152,
    });
    expect(imageOutputDimensions("4:5", "1K")).toEqual({
      width: 832,
      height: 1024,
    });
    expect(imageOutputDimensions("1:1", "0.5K")).toEqual({
      width: 512,
      height: 512,
    });
  });
});

describe("creditsPerImageCents", () => {
  it("charges the flat unit price for a per-image unit", () => {
    expect(
      creditsPerImageCents(
        { unit: "images", unitPriceUsd: 0.03 },
        { aspectRatio: "16:9", resolution: "2K" },
      ),
    ).toBe(3);
    expect(
      creditsPerImageCents(
        { unit: "generations", unitPriceUsd: 0.15 },
        SQUARE_1K,
      ),
    ).toBe(15);
  });

  it("adds no credit to a price that is a whole number of cents", () => {
    for (const [unitPriceUsd, credits] of [
      [0.07, 7],
      [0.14, 14],
      [0.28, 28],
      [0.55, 55],
    ] as const) {
      const byUnit = { unit: "images", unitPriceUsd };
      const byTier = {
        unit: "units",
        unitPriceUsd: 1,
        perImageUsd: { "1K": unitPriceUsd },
      };
      expect(creditsPerImageCents(byUnit, SQUARE_1K)).toBe(credits);
      expect(creditsPerImageCents(byTier, SQUARE_1K)).toBe(credits);
    }
    // 512x384 is 0.196608 megapixels: exactly $1.92.
    expect(
      creditsPerImageCents(
        { unit: "megapixels", unitPriceUsd: 9.765625 },
        { aspectRatio: "4:3", resolution: "0.5K" },
      ),
    ).toBe(192);
  });

  it("scales an area-priced unit by the frame the studio asks for", () => {
    // 1024x1024 is 1.048576 megapixels, so $0.03/MP rounds up to 4 credits.
    expect(
      creditsPerImageCents(
        { unit: "megapixels", unitPriceUsd: 0.03 },
        SQUARE_1K,
      ),
    ).toBe(4);
    // 2048x2048 is four times that area, and so is four times the price.
    expect(
      creditsPerImageCents(
        { unit: "megapixels", unitPriceUsd: 0.03 },
        { aspectRatio: "1:1", resolution: "2K" },
      ),
    ).toBe(13);
    // A narrower frame is less area and therefore genuinely cheaper.
    expect(
      creditsPerImageCents(
        { unit: "processed megapixels", unitPriceUsd: 0.03 },
        { aspectRatio: "16:9", resolution: "1K" },
      ),
    ).toBe(2);
  });

  it("rounds up, so a fraction of a cent is never given away", () => {
    expect(
      creditsPerImageCents({ unit: "images", unitPriceUsd: 0.025 }, SQUARE_1K),
    ).toBe(3);
  });

  it("prefers a hand-verified per-tier figure over the unit price", () => {
    // fal lists Gemini Flash at $0.08 per image and then multiplies by 1.5 at
    // 2K. The unit alone cannot say that, so the verified table wins.
    const price = {
      unit: "images",
      unitPriceUsd: 0.08,
      perImageUsd: { "0.5K": 0.06, "1K": 0.08, "2K": 0.12 },
    };
    expect(
      creditsPerImageCents(price, { aspectRatio: "1:1", resolution: "2K" }),
    ).toBe(12);
    expect(
      creditsPerImageCents(price, { aspectRatio: "1:1", resolution: "0.5K" }),
    ).toBe(6);
  });

  it("falls back to the unit price for a tier the verified table skips", () => {
    expect(
      creditsPerImageCents(
        { unit: "images", unitPriceUsd: 0.04, perImageUsd: { "2K": 0.09 } },
        SQUARE_1K,
      ),
    ).toBe(4);
  });

  it("refuses to price an area the studio did not choose", () => {
    // fal-ai/nucleus-image, 16:9 1K, $0.01/MP. The studio's own frame would be
    // 1024x576 and price 1 credit; the provider returned 1344x768 and fal billed
    // 2 cents. Charging the guess is a real undercharge, not a rounding edge.
    const price = { unit: "megapixels", unitPriceUsd: 0.01 };
    const frame = { aspectRatio: "16:9", resolution: "1K" };
    expect(creditsPerImageCents(price, frame)).toBe(1);
    expect(
      creditsPerImageCents(price, { ...frame, providerChoosesSize: true }),
    ).toBe(null);
    // A per-image unit does not care who chose the size.
    expect(
      creditsPerImageCents(
        { unit: "images", unitPriceUsd: 0.04 },
        { ...frame, providerChoosesSize: true },
      ),
    ).toBe(4);
    // Neither does a hand-verified per-tier figure, which is what rescues such a
    // model if somebody measures it.
    expect(
      creditsPerImageCents(
        { ...price, perImageUsd: { "1K": 0.02 } },
        { ...frame, providerChoosesSize: true },
      ),
    ).toBe(2);
  });

  it("refuses to guess a per-image cost for a unit that has none", () => {
    for (const unit of ["compute seconds", "units", "credits"]) {
      expect(
        creditsPerImageCents({ unit, unitPriceUsd: 0.01 }, SQUARE_1K),
      ).toBe(null);
    }
    // An override may still supply the figure a human verified by hand.
    expect(
      creditsPerImageCents(
        {
          unit: "compute seconds",
          unitPriceUsd: 0.01,
          perImageUsd: { "1K": 0.05 },
        },
        SQUARE_1K,
      ),
    ).toBe(5);
  });

  it("treats an unusable unit price as not derivable", () => {
    expect(
      creditsPerImageCents(
        { unit: "megapixels", unitPriceUsd: Number.NaN },
        SQUARE_1K,
      ),
    ).toBe(null);
  });
});

describe("imageOutputMegapixels", () => {
  it("reports the area of the aligned frame", () => {
    expect(imageOutputMegapixels("1:1", "1K")).toBeCloseTo(1.048576, 6);
  });
});
