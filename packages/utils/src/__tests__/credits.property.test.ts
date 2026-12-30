import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  convertCentsToCredits,
  convertCreditsToCents,
  floorCentsToCreditHundredths,
  floorToDecimals,
} from "../credit";
import {
  getCreditTopUpLookupKeyByCredits,
  getCreditTopUpTotalMinorUnits,
  STANDARD_CREDIT_TOPUP_TIERS,
  selectCreditTopUpTier,
} from "../credit-topup-pricing";
import { creditsPerImageCents, imageOutputDimensions } from "../image-credits";
import { seoCreditsForCents } from "../seo-credits";
import {
  creditsPerShortVideoCents,
  creditsPerTalkingVideoCents,
  TALKING_VIDEO_PRICE,
  talkingVideoQuotedSeconds,
} from "../talking-video-credits";
import { creditsPerVideoCents } from "../video-credits";

// Fixed, so a run on an unrelated change cannot fail on a new input. Await
// every `fc.assert`: it reports a failure through its promise.
fc.configureGlobal({ seed: 20261230 });

const CENTS_PER_CREDIT = 10n ** 10n;
const CENTS_PER_HUNDREDTH = CENTS_PER_CREDIT / 100n;

const wholeCredits = fc.integer({ min: 0, max: 1_000_000_000 });
const topUpCredits = fc.integer({ min: 1, max: 1_000_000 });
/** Tenths of a US cent, the finest step of a list price. */
const tenthsOfACent = fc.integer({ min: 1, max: 5_000 });

function ceilTenths(tenths: number): number {
  return Math.floor((tenths + 9) / 10);
}

describe("credit conversion", () => {
  const keepsHundredths = (min: bigint, max: bigint) =>
    fc.property(fc.bigInt({ min, max }), (hundredths) => {
      const cents = hundredths * CENTS_PER_HUNDREDTH;
      expect(convertCreditsToCents(convertCentsToCredits(cents))).toBe(cents);
    });

  it("keeps every amount of up to two decimals through cents and back", async () => {
    await fc.assert(keepsHundredths(-90_000_000n, 10n ** 11n));
  });

  it("keeps larger negative amounts too", async () => {
    await fc.assert(keepsHundredths(-(10n ** 11n), -90_000_001n));
  });

  it("converts parts to the same cents as their total", async () => {
    await fc.assert(
      fc.property(fc.array(wholeCredits, { maxLength: 20 }), (parts) => {
        const total = parts.reduce((sum, part) => sum + part, 0);
        const cents = parts.reduce(
          (sum, part) => sum + convertCreditsToCents(part),
          0n,
        );
        expect(cents).toBe(convertCreditsToCents(total));
      }),
    );
  });

  it("shows a balance rounded down by less than a hundredth, never below zero", async () => {
    await fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 19n), max: 10n ** 19n }),
        (cents) => {
          const shown = convertCreditsToCents(
            floorCentsToCreditHundredths(cents),
          );
          const held = cents > 0n ? cents : 0n;
          expect(shown >= 0n && shown <= held).toBe(true);
          expect(held - shown < CENTS_PER_HUNDREDTH).toBe(true);
        },
      ),
    );
  });
});

describe("an amount cut to cents", () => {
  it("keeps whole cents and never goes up", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000 }), (tenths) => {
        expect(floorToDecimals(tenths / 1000, 2)).toBe(
          Math.floor(tenths / 10) / 100,
        );
      }),
    );
  });
});

describe("credit top-up price", () => {
  it("is the exact product at a whole rate", async () => {
    await fc.assert(
      fc.property(
        topUpCredits,
        fc.integer({ min: 1, max: 10_000 }),
        (credits, rate) => {
          expect(getCreditTopUpTotalMinorUnits(credits, rate)).toBe(
            credits * rate,
          );
        },
      ),
    );
  });

  it("is never below the rate times the credits", async () => {
    await fc.assert(
      fc.property(topUpCredits, tenthsOfACent, (credits, tenths) => {
        expect(
          getCreditTopUpTotalMinorUnits(credits, tenths / 10),
        ).toBeGreaterThanOrEqual(ceilTenths(credits * tenths));
      }),
    );
  });

  it("is the exact product rounded up at a decimal rate", async () => {
    // Tens of credits: every total is whole, where a rounding error shows.
    const tens = fc.integer({ min: 1, max: 1_000 }).map((n) => n * 10);
    await fc.assert(
      fc.property(
        fc.oneof(topUpCredits, tens),
        tenthsOfACent,
        (credits, tenths) => {
          expect(getCreditTopUpTotalMinorUnits(credits, tenths / 10)).toBe(
            ceilTenths(credits * tenths),
          );
        },
      ),
    );
  });

  it("shows the tier that is charged", async () => {
    const tiers = STANDARD_CREDIT_TOPUP_TIERS.map((tier, index) => ({
      minCredits: tier.minCredits,
      amountPerCredit: index,
    }));
    const nearATier = fc
      .tuple(
        fc.constantFrom(...tiers.map((tier) => tier.minCredits)),
        fc.integer({ min: -2, max: 2 }),
      )
      .map(([minCredits, offset]) => Math.max(1, minCredits + offset));

    await fc.assert(
      fc.property(
        fc.oneof(topUpCredits, nearATier),
        fc.shuffledSubarray(tiers, { minLength: tiers.length }),
        (credits, shuffled) => {
          const shown = selectCreditTopUpTier(shuffled, credits);
          expect(
            STANDARD_CREDIT_TOPUP_TIERS[shown.amountPerCredit]?.lookupKey,
          ).toBe(getCreditTopUpLookupKeyByCredits(credits));
        },
      ),
    );
  });
});

describe("paid data price", () => {
  const cost = fc.integer({ min: 0, max: 1_000_000_000 });

  it("is the cost plus half, rounded up by less than one credit", async () => {
    await fc.assert(
      fc.property(cost, (cents) => {
        const twice = 2 * seoCreditsForCents(cents);
        expect(twice).toBeGreaterThanOrEqual(3 * cents);
        expect(twice - 3 * cents).toBeLessThan(2);
      }),
    );
  });

  it("never gets cheaper by splitting one cost in two", async () => {
    await fc.assert(
      fc.property(cost, cost, (a, b) => {
        expect(
          seoCreditsForCents(a) + seoCreditsForCents(b),
        ).toBeGreaterThanOrEqual(seoCreditsForCents(a + b));
      }),
    );
  });
});

describe("media price", () => {
  const seconds = fc.integer({ min: 1, max: 60 });
  const videoCredits = (tenths: number, durationSeconds: number) =>
    creditsPerVideoCents(
      { perSecondUsd: { "720p": tenths / 1000 } },
      { resolution: "720p", durationSeconds },
    );
  const imageCredits = (tenths: number) =>
    creditsPerImageCents(
      { unit: "images", unitPriceUsd: tenths / 1000 },
      { aspectRatio: "1:1", resolution: "1K" },
    );

  it("is never below the list price", async () => {
    await fc.assert(
      fc.property(tenthsOfACent, seconds, (tenths, duration) => {
        expect(videoCredits(tenths, duration)).toBeGreaterThanOrEqual(
          ceilTenths(tenths * duration),
        );
        expect(imageCredits(tenths)).toBeGreaterThanOrEqual(ceilTenths(tenths));
      }),
    );
  });

  it("is the list price rounded up", async () => {
    await fc.assert(
      fc.property(tenthsOfACent, seconds, (tenths, duration) => {
        expect(videoCredits(tenths, duration)).toBe(
          ceilTenths(tenths * duration),
        );
        expect(imageCredits(tenths)).toBe(ceilTenths(tenths));
      }),
    );
  });

  it("is the exact price of an image's area rounded up", async () => {
    // Millionths of a dollar. Multiples of 5^10 make whole credits at these
    // frames, where a rounding error shows.
    const price = fc.oneof(
      fc.integer({ min: 1, max: 5_000_000 }),
      fc.integer({ min: 1, max: 100 }).map((n) => n * 5 ** 10),
      fc.integer({ min: 1, max: 100 }).map((n) => n * 5 ** 10 + 1),
    );
    await fc.assert(
      fc.property(
        price,
        fc.constantFrom("megapixels", "processed megapixels"),
        fc.constantFrom("1:1", "16:9", "4:3", "4:5"),
        fc.constantFrom("0.5K", "1K", "2K"),
        (millionths, unit, aspectRatio, resolution) => {
          const { width, height } = imageOutputDimensions(
            aspectRatio,
            resolution,
          );
          const scaled = BigInt(millionths) * BigInt(width * height);
          const scale = 10n ** 10n;
          expect(
            creditsPerImageCents(
              { unit, unitPriceUsd: millionths / 1_000_000 },
              { aspectRatio, resolution },
            ),
          ).toBe(Number((scaled + scale - 1n) / scale));
        },
      ),
    );
  });

  it("is the sum of a spoken short's parts rounded up, tags included", async () => {
    // The listed lengths and whole-cent music give whole credits, where a
    // rounding error shows.
    const length = fc.oneof(
      fc.integer({ min: 1, max: 600 }),
      fc.constantFrom(20, 36, 110, 146, 155, 191, 265, 301, 420, 546),
    );
    const music = fc.oneof(
      fc.integer({ min: 1, max: 500 }),
      fc.integer({ min: 1, max: 50 }).map((cents) => cents * 10),
    );
    await fc.assert(
      fc.property(
        length,
        fc.constantFrom("", "[excited]", "[warm] "),
        music,
        (characters, tag, musicTenths) => {
          const script = tag + "x".repeat(characters);
          const seconds = talkingVideoQuotedSeconds(script);
          // In 1/3000 of a tenth of a cent, so every part is a whole number.
          const parts =
            3000 * musicTenths + 3 * script.length * 80 + 50 * seconds * 8;
          const price = {
            ...TALKING_VIDEO_PRICE,
            musicUsd: musicTenths / 1000,
          };
          expect(creditsPerShortVideoCents(price, script, "voiceover")).toBe(
            Math.floor((parts + 29_999) / 30_000),
          );
          expect(creditsPerShortVideoCents(price, script, "slideshow")).toBe(
            ceilTenths(musicTenths),
          );
        },
      ),
    );
  });

  it("is the sum of a talking video's parts rounded up", async () => {
    const extras = fc.record({
      siteShots: fc.boolean(),
      broll: fc.boolean(),
      music: fc.boolean(),
      captions: fc.boolean(),
    });
    // Whole cents and hundreds of characters: many totals land on a whole
    // credit, where a rounding error shows.
    const price = fc.integer({ min: 1, max: 100 }).map((cents) => cents * 10);
    const length = fc.oneof(
      fc.integer({ min: 1, max: 1_500 }),
      fc.integer({ min: 1, max: 15 }).map((hundreds) => hundreds * 100),
    );
    await fc.assert(
      fc.property(
        fc.tuple(price, price, price, price, price, price),
        length,
        extras,
        (
          [second, voice, captions, cutout, broll, music],
          characters,
          extra,
        ) => {
          const script = "x".repeat(characters);
          const seconds = talkingVideoQuotedSeconds(script);
          // In 1/3000 of a tenth of a cent, so every part is a whole number.
          const parts =
            3000 * seconds * second +
            3 * characters * voice +
            (extra.captions ? 50 * seconds * captions : 0) +
            (extra.siteShots ? 3000 * seconds * cutout : 0) +
            (extra.broll ? 3000 * broll : 0) +
            (extra.music ? 3000 * music : 0);
          expect(
            creditsPerTalkingVideoCents(
              {
                perSecondUsd: second / 1000,
                voicePer1000CharactersUsd: voice / 1000,
                captionsPerMinuteUsd: captions / 1000,
                cutoutPerSecondUsd: cutout / 1000,
                brollUsd: broll / 1000,
                musicUsd: music / 1000,
              },
              script,
              extra,
            ),
          ).toBe(Math.floor((parts + 29_999) / 30_000));
        },
      ),
    );
  });
});
