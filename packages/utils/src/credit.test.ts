import { describe, expect, it } from "vitest";

import {
  convertCentsToCredits,
  convertCreditsToCents,
  floorCentsToCreditHundredths,
  floorToDecimals,
  usdToCreditsRoundedUp,
} from "./credit";

describe("convertCentsToCredits", () => {
  it("converts cents to credits", () => {
    expect(convertCentsToCredits(25_000_000_000n)).toBe(2.5);
  });

  it("supports values above Number.MAX_SAFE_INTEGER", () => {
    expect(convertCentsToCredits(10_000_000_000_000_000_000n)).toBe(
      1_000_000_000,
    );
  });
});

describe("usdToCreditsRoundedUp", () => {
  it("rounds the exact amount up, at any rate", () => {
    expect(usdToCreditsRoundedUp(0.07)).toBe(7);
    expect(usdToCreditsRoundedUp(0.0701)).toBe(8);
    expect(usdToCreditsRoundedUp(1.1, 50)).toBe(55);
  });
});

describe("floorToDecimals", () => {
  it("keeps a whole number of cents a float floor drops", () => {
    expect(floorToDecimals(2.01, 2)).toBe(2.01);
    expect(floorToDecimals(2.019, 2)).toBe(2.01);
  });
});

describe("convertCreditsToCents", () => {
  it("converts credits to cents", () => {
    expect(convertCreditsToCents(2.5)).toBe(25_000_000_000n);
  });

  it("rounds half up when more than 10 decimal places are provided", () => {
    expect(convertCreditsToCents(0.12345678905)).toBe(1_234_567_891n);
  });
});

describe("floorCentsToCreditHundredths", () => {
  it("keeps exact hundredths that a float floor drops", () => {
    expect(floorCentsToCreditHundredths(2_900_000_000n)).toBe(0.29);
    expect(floorCentsToCreditHundredths(11_500_000_000n)).toBe(1.15);
    expect(floorCentsToCreditHundredths(3_719_200_000_000n)).toBe(371.92);
  });

  it("rounds down, never up", () => {
    expect(floorCentsToCreditHundredths(2_960_000_000n)).toBe(0.29);
    expect(floorCentsToCreditHundredths(99_999_999n)).toBe(0);
  });

  it("shows zero for a negative or empty amount", () => {
    expect(floorCentsToCreditHundredths(0n)).toBe(0);
    expect(floorCentsToCreditHundredths(-5n)).toBe(0);
  });
});
