import { describe, expect, it } from "vitest";
import { fillSeries } from "./sheet-fill";

describe("fillSeries", () => {
  it("continues number steps", () => {
    expect(fillSeries(["1", "2"], 3)).toEqual(["3", "4", "5"]);
    expect(fillSeries(["10", "20", "30"], 2)).toEqual(["40", "50"]);
  });
  it("copies a single value or text", () => {
    expect(fillSeries(["7"], 2)).toEqual(["7", "7"]);
    expect(fillSeries(["a", "b"], 3)).toEqual(["a", "b", "a"]);
  });
  it("continues weekdays and months, wrapping", () => {
    expect(fillSeries(["Sat"], 3)).toEqual(["Sun", "Mon", "Tue"]);
    expect(fillSeries(["Nov", "Dec"], 2)).toEqual(["Jan", "Feb"]);
  });
  it("continues ISO dates by their gap", () => {
    expect(fillSeries(["2026-01-01", "2026-01-08"], 2)).toEqual([
      "2026-01-15",
      "2026-01-22",
    ]);
  });
});
