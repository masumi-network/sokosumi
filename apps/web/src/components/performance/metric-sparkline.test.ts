import { describe, expect, it } from "vitest";

import { sparklineSeries, sparklineSpan } from "./metric-sparkline";

describe("metric sparkline", () => {
  it("keeps a short sparkline daily and sums a long range by week", () => {
    const daily = [1, null, 3];
    expect(sparklineSeries(daily)).toBe(daily);
    const long = [
      1,
      null,
      2,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      4,
      null,
      5,
    ];
    expect(sparklineSeries(long)).toEqual([3, null, 9]);
  });

  it("spans a partial sparkline across the measured stretch", () => {
    expect(sparklineSpan([null, null, 1, 2, null])).toEqual([1, 2]);
    expect(sparklineSpan([null, 1, null, 4, null])).toEqual([1, null, 4]);
    expect(sparklineSpan([1, 2, 3])).toEqual([1, 2, 3]);
    expect(sparklineSpan([null, null])).toEqual([]);
  });
});
