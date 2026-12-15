import { describe, expect, it } from "vitest";
import { shedLargestPart } from "./shed-largest-part";

describe("shedLargestPart", () => {
  it("drops a section's largest field and names its path", () => {
    const result = shedLargestPart({
      strategy: { summary: "Plan", goals: "g".repeat(500) },
      today: "2026-12-11",
    });
    expect(result).toEqual({
      context: {
        strategy: { summary: "Plan" },
        today: "2026-12-11",
        storedNotShown: ["strategy.goals"],
      },
      shed: "strategy.goals",
    });
  });

  it("drops a list's largest item and names the list once", () => {
    const first = shedLargestPart({
      picked: ["a".repeat(10), "b".repeat(300), "c".repeat(200)],
    });
    expect(first?.shed).toBe("picked.1");
    expect(first?.context).toEqual({
      picked: ["a".repeat(10), "c".repeat(200)],
      storedNotShown: ["picked"],
    });
    const second = shedLargestPart(first?.context ?? {});
    expect(second?.context).toEqual({
      picked: ["a".repeat(10)],
      storedNotShown: ["picked"],
    });
  });

  it("drops a top-level value that is no section or list", () => {
    expect(
      shedLargestPart({ note: "n".repeat(100), today: "2026-12-11" }),
    ).toEqual({
      context: { today: "2026-12-11", storedNotShown: ["note"] },
      shed: "note",
    });
  });

  it("takes the first of equal parts, so a shed is repeatable", () => {
    expect(
      shedLargestPart({ left: "x".repeat(50), right: "y".repeat(50) })?.shed,
    ).toBe("left");
  });

  it("never drops a kept key", () => {
    const organizer = { kind: "chat", picked: "p".repeat(1_000) };
    const result = shedLargestPart({ organizer, note: "short" }, ["organizer"]);
    expect(result?.context).toEqual({ organizer, storedNotShown: ["note"] });
    expect(shedLargestPart(result?.context ?? {}, ["organizer"])).toBeNull();
  });

  it("sheds every part, largest first, until nothing is left", () => {
    let context: Record<string, unknown> = {
      brandBrain: { voice: "v".repeat(300), offers: ["o".repeat(100)] },
      strategy: { goals: "g".repeat(200) },
    };
    const shed: string[] = [];
    for (;;) {
      const next = shedLargestPart(context);
      if (!next) break;
      context = next.context;
      shed.push(next.shed);
    }
    expect(shed).toEqual([
      "brandBrain.voice",
      "strategy.goals",
      "brandBrain.offers",
      "brandBrain",
      "strategy",
    ]);
    // An emptied section goes without a second entry: its fields are named.
    expect(context).toEqual({
      storedNotShown: [
        "brandBrain.voice",
        "strategy.goals",
        "brandBrain.offers",
      ],
    });
  });

  it("drops a section left holding only its own stored list", () => {
    const result = shedLargestPart({
      strategy: { storedNotShown: ["calendar", "weeks"] },
    });
    expect(result?.context).toEqual({ storedNotShown: ["strategy"] });
  });

  it("returns null when nothing is left to drop", () => {
    expect(shedLargestPart({})).toBeNull();
    expect(shedLargestPart({ storedNotShown: ["strategy"] })).toBeNull();
  });
});
