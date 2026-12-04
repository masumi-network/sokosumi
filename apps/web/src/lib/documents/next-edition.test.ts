import { describe, expect, it } from "vitest";
import {
  documentFolders,
  nextEditionText,
  nextEditionTitle,
} from "./next-edition";

const today = new Date(2026, 11, 4);

describe("nextEditionTitle", () => {
  it("moves a date in the title to today", () => {
    expect(nextEditionTitle("Standup 2026-11-27", today)).toBe(
      "Standup 2026-12-04",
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
        ["# Notes", "- [x] Send deck", "- [ ] Book venue", "Keep this"].join(
          "\n",
        ),
      ),
    ).toBe(["# Notes", "- [ ] Book venue", "Keep this"].join("\n"));
  });

  it("drops what sits under a ticked to-do, keeps what follows", () => {
    expect(
      nextEditionText(
        [
          "* [X] Hire designer",
          "  - [ ] Write brief",
          "    more detail",
          "- [ ] Next",
        ].join("\n"),
      ),
    ).toBe("- [ ] Next");
  });

  it("keeps ticked lines inside code fences", () => {
    const text = ["```", "- [x] example", "```"].join("\n");
    expect(nextEditionText(text)).toBe(text);
  });
});

describe("documentFolders", () => {
  it("drops the storage prefix, scope, owner and file name", () => {
    expect(documentFolders("drive/users/u1/Team/Weekly/Standup.md")).toEqual([
      "Team",
      "Weekly",
    ]);
    expect(documentFolders("drive/organizations/o1/Standup.md")).toEqual([]);
  });
});
