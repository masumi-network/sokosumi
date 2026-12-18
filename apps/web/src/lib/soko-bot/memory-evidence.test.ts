import { describe, expect, it } from "vitest";
import { memoryForOwner } from "./memory-evidence";

const confirmed = (times: number) => `confirmed ${times}×`;

describe("memoryForOwner", () => {
  it("shows how often a rule held up and hides the bracket", () => {
    expect(
      memoryForOwner(
        [
          "## Decisions",
          "- When a post is ready, schedule it. [confirmed ×3, last 2026-12-18]",
          "- When asked for a summary, write five bullets. [unconfirmed since 2026-12-01]",
          "- A rule from before evidence",
          "",
          "## Preferences",
          "- Pricing stays at 49 EUR [confirmed by Anna on Monday]",
        ].join("\n"),
        confirmed,
      ),
    ).toBe(
      [
        "## Decisions",
        "- When a post is ready, schedule it. *(confirmed 3×)*",
        "- When asked for a summary, write five bullets.",
        "- A rule from before evidence",
        "",
        "## Preferences",
        "- Pricing stays at 49 EUR [confirmed by Anna on Monday]",
      ].join("\n"),
    );
  });

  it("leaves a memory without evidence as it is", () => {
    const markdown = "## Decisions\n- None\n";
    expect(memoryForOwner(markdown, confirmed)).toBe(markdown);
  });
});
