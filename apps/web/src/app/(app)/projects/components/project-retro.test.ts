import { describe, expect, it } from "vitest";

import {
  buildRetroMarkdown,
  retroDateKey,
  retroFileName,
  retroTitle,
} from "./project-retro";

describe("retroFileName", () => {
  // UUIDv7: two Projects made minutes apart share every timestamp block.
  const ID = "019af3c2-7b10-7c4e-9a1d-2f6e8b3c4d51";
  const SAME_TIME_ID = "019af3c2-7b10-7f02-b8c3-91d0e4a7f6a2";

  it("names a first retro by its day and its Project, readably", () => {
    expect(retroFileName("2026-12-07", "Launch site", ID, 1)).toBe(
      "Retro 2026-12-07 - Launch site.md",
    );
  });

  it("adds the random end of the Project id once the name is taken", () => {
    expect(retroFileName("2026-12-07", "Launch site", ID, 2)).toBe(
      "Retro 2026-12-07 - Launch site (2f6e8b3c4d51).md",
    );
    expect(retroFileName("2026-12-07", "Launch site", ID, 3)).toBe(
      "Retro 2026-12-07 - Launch site (2f6e8b3c4d51 2).md",
    );
  });

  it("keeps Projects made at the same time apart, even with names that read alike", () => {
    // Both start at the same readable name; every later try differs.
    for (let attempt = 2; attempt <= 10; attempt += 1) {
      expect(retroFileName("2026-12-07", "A/B", ID, attempt)).not.toBe(
        retroFileName("2026-12-07", "A-B", SAME_TIME_ID, attempt),
      );
    }
  });

  it("gives one Project ten different names on one day", () => {
    const names = Array.from({ length: 10 }, (_, index) =>
      retroFileName("2026-12-07", "Launch site", ID, index + 1),
    );
    expect(new Set(names).size).toBe(10);
  });

  it("keeps slashes and line breaks out of the name", () => {
    expect(retroFileName("2026-12-07", " Q1/Q2\n  plan ", ID, 1)).toBe(
      "Retro 2026-12-07 - Q1-Q2- plan.md",
    );
  });

  it("falls back to the day for a blank Project name", () => {
    expect(retroFileName("2026-12-07", "  ", ID, 1)).toBe(
      "Retro 2026-12-07.md",
    );
    expect(retroFileName("2026-12-07", "  ", ID, 2)).toBe(
      "Retro 2026-12-07 (2f6e8b3c4d51).md",
    );
  });

  it("stays inside Drive's 255-character name limit", () => {
    expect(
      retroFileName("2026-12-07", "x".repeat(300), ID, 10).length,
    ).toBeLessThanOrEqual(255);
  });
});

describe("retroDateKey", () => {
  it("reads the date back from a retro's name", () => {
    expect(retroDateKey("Retro 2026-12-07 - Launch site.md")).toBe(
      "2026-12-07",
    );
    expect(retroDateKey("Retro 2026-12-07 - Launch site (2).md")).toBe(
      "2026-12-07",
    );
    expect(retroDateKey("Retro 2026-12-07.md")).toBe("2026-12-07");
    expect(retroDateKey("Retro 2026-12-07 (2f6e8b3c4d51).md")).toBe(
      "2026-12-07",
    );
  });

  it("ignores files that are not retros", () => {
    expect(retroDateKey("Retro notes.md")).toBeNull();
    expect(retroDateKey("Untitled.md")).toBeNull();
    expect(retroDateKey("Retro 2026-12-07 - x.pdf")).toBeNull();
  });
});

describe("retroTitle", () => {
  it("is the name the Document shows, without .md", () => {
    expect(retroTitle("Retro 2026-12-07 - Launch site.md")).toBe(
      "Retro 2026-12-07 - Launch site",
    );
    expect(retroTitle("Retro 2026-12-07 - Launch site (2f6e8b3c4d51).md")).toBe(
      "Retro 2026-12-07 - Launch site (2f6e8b3c4d51)",
    );
  });
});

describe("buildRetroMarkdown", () => {
  const headings = {
    wentWell: "Went well",
    didNotGoWell: "Didn't go well",
    tryNext: "Try next",
    tasks: "Tasks in this Project",
  };

  it("writes each answer line as a bullet under its heading", () => {
    expect(
      buildRetroMarkdown({
        headings,
        wentWell: "Shipped on time\n\n  Good copy  ",
        didNotGoWell: "",
        tryNext: "Start the brand earlier",
        tasks: [],
      }),
    ).toBe(
      [
        "## Went well",
        "",
        "- Shipped on time",
        "- Good copy",
        "",
        "## Didn't go well",
        "",
        "-",
        "",
        "## Try next",
        "",
        "- Start the brand earlier",
        "",
      ].join("\n"),
    );
  });

  it("keeps an answer's own bullets instead of doubling them", () => {
    const markdown = buildRetroMarkdown({
      headings,
      wentWell: "- one\n* two",
      didNotGoWell: "",
      tryNext: "",
      tasks: [],
    });
    expect(markdown).toContain("- one\n- two");
  });

  it("lists the Tasks the retro looked back on", () => {
    const markdown = buildRetroMarkdown({
      headings,
      wentWell: "x",
      didNotGoWell: "",
      tryNext: "",
      tasks: [
        { name: "Write homepage", failed: false },
        { name: "Book ads", failed: true },
      ],
      failedLabel: "failed",
    });
    expect(markdown).toContain(
      "## Tasks in this Project\n\n- Write homepage\n- Book ads (failed)\n",
    );
  });
});
