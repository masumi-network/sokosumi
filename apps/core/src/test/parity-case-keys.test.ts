import { describe, expect, it } from "vitest";
import { recordedCaseChanges } from "./parity-case-keys";

describe("recorded case inventory", () => {
  it.each([
    { keys: ["old", "added"], added: ["added"], removed: [] },
    { keys: [], added: [], removed: ["old"] },
    { keys: ["renamed"], added: ["renamed"], removed: ["old"] },
  ])("lists added and removed keys for $keys", ({ keys, added, removed }) => {
    const fixtures = new Map([
      [
        "fixture.json",
        Buffer.from(
          JSON.stringify({
            today: { old: { result: 1 } },
            __recordedOnHead: true,
          }),
        ),
      ],
    ]);
    expect(
      recordedCaseChanges(
        [{ fixture: "fixture.json", parent: ["today"], keys }],
        fixtures,
      ),
    ).toEqual([
      { fixture: "fixture.json", parent: ["today"], keys, added, removed },
    ]);
  });

  it("unions case-at-a-time keys across layouts and excludes metadata", () => {
    const fixtures = new Map([
      [
        "fixture.json",
        Buffer.from(JSON.stringify({ a: 1, b: 2, __recordedOnHead: true })),
      ],
    ]);
    const changes = recordedCaseChanges(
      ["a", "b", "a", "__recordedOnHead"].map((key) => ({
        fixture: "fixture.json",
        parent: [],
        keys: [key],
      })),
      fixtures,
    );
    expect(changes).toEqual([
      {
        fixture: "fixture.json",
        parent: [],
        keys: ["a", "b"],
        added: [],
        removed: [],
      },
    ]);
  });
});
