import { describe, expect, it } from "vitest";

import { createVisitLog } from "./visit-log";

const { append } = createVisitLog<string>({
  prefix: "test.visit-log",
  cap: 20,
  parseItem: (item) => (typeof item === "string" ? item : null),
  keyOf: (id) => id,
});

describe("append", () => {
  it("puts the newest visit first", () => {
    expect(append(["a", "b"], "c")).toEqual(["c", "a", "b"]);
  });

  it("moves a revisited item back to the front instead of repeating it", () => {
    expect(append(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
  });

  it("drops the oldest visit past the cap", () => {
    expect(append(["a", "b", "c"], "d", 3)).toEqual(["d", "a", "b"]);
  });

  it("starts a log from an empty one", () => {
    expect(append([], "a")).toEqual(["a"]);
  });
});
