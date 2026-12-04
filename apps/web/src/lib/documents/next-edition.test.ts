import { describe, expect, it } from "vitest";
import { nextEditionText, nextEditionTitle } from "./next-edition";

const today = new Date(2026, 11, 4);
const lines = (...l: string[]) => l.join("\n");

describe("nextEditionTitle", () => {
  it("moves a date in the title to today", () => {
    expect(nextEditionTitle("Standup 2026-11-27", today)).toBe(
      "Standup 2026-12-04",
    );
  });

  it("finds the date in a name Files stored with underscores", () => {
    expect(nextEditionTitle("Team_standup_2026-11-27", today)).toBe(
      "Team_standup_2026-12-04",
    );
  });

  it("adds today's date when the title has none", () => {
    expect(nextEditionTitle("Weekly update", today)).toBe(
      "Weekly update 2026-12-04",
    );
  });
});

describe("nextEditionText", () => {
  it("leaves ticked to-dos behind and carries open ones", () => {
    expect(
      nextEditionText(
        lines("# Notes", "- [x] Send deck", "- [ ] Book venue", "Keep this"),
      ),
    ).toBe(lines("# Notes", "- [ ] Book venue", "Keep this"));
  });

  it("carries what sits under a ticked to-do, moved up to its place", () => {
    expect(
      nextEditionText(
        lines(
          "* [X] Hire designer",
          "  - [ ] Write brief",
          "    more detail",
          "- [ ] Next",
        ),
      ),
    ).toBe(lines("- [ ] Write brief", "  more detail", "- [ ] Next"));
  });

  it("drops a ticked sub-to-do and keeps its open parent", () => {
    expect(
      nextEditionText(lines("- [ ] Launch", "  - [x] Venue", "  - [ ] Guests")),
    ).toBe(lines("- [ ] Launch", "  - [ ] Guests"));
  });

  it("treats numbered to-dos the same", () => {
    expect(nextEditionText(lines("1. [x] Done", "2. [ ] Open"))).toBe(
      "2. [ ] Open",
    );
  });

  it("keeps to-dos inside code blocks as text", () => {
    const fenced = lines("~~~", "```", "- [x] example", "```", "~~~");
    expect(nextEditionText(fenced)).toBe(fenced);
    const indented = lines("Example:", "", "    - [x] example");
    expect(nextEditionText(indented)).toBe(indented);
  });

  it("keeps code under a ticked to-do as code", () => {
    const next = nextEditionText(
      lines("- [x] Done", "", "      - [x] literal"),
    );
    expect(next).toBe(lines("", "    - [x] literal"));
    // Still code, not a ticked to-do: the edition after it keeps it too.
    expect(nextEditionText(next)).toBe(next);
  });

  it("is never empty, so Files can store it", () => {
    expect(nextEditionText("- [x] Done")).toBe("\n");
    expect(nextEditionText("")).toBe("\n");
  });
});
