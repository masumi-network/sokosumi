import { describe, expect, it } from "vitest";

import {
  buildRetroMarkdown,
  retroDate,
  retroDateKey,
  retroFileName,
} from "./project-retro";

describe("retroFileName", () => {
  it("names a retro by its day and its Project", () => {
    expect(retroFileName("2026-12-07", "Launch site", 1)).toBe(
      "Retro 2026-12-07 - Launch site.md",
    );
  });

  it("gives two Projects different names on the same day", () => {
    expect(retroFileName("2026-12-07", "Launch site", 1)).not.toBe(
      retroFileName("2026-12-07", "Spring sale", 1),
    );
  });

  it("numbers a second retro of the same Project on the same day", () => {
    expect(retroFileName("2026-12-07", "Launch site", 2)).toBe(
      "Retro 2026-12-07 - Launch site (2).md",
    );
  });

  it("keeps slashes and line breaks out of the name", () => {
    expect(retroFileName("2026-12-07", " Q1/Q2\n  plan ", 1)).toBe(
      "Retro 2026-12-07 - Q1-Q2- plan.md",
    );
  });

  it("falls back to the day alone for a blank Project name", () => {
    expect(retroFileName("2026-12-07", "  ", 1)).toBe("Retro 2026-12-07.md");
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
  });

  it("ignores files that are not retros", () => {
    expect(retroDateKey("Retro notes.md")).toBeNull();
    expect(retroDateKey("Untitled.md")).toBeNull();
    expect(retroDateKey("Retro 2026-12-07 - x.pdf")).toBeNull();
  });
});

describe("retroDate", () => {
  it("reads the day as UTC midnight, never as the browser's midnight", () => {
    expect(retroDate("2026-12-07").toISOString()).toBe(
      "2026-12-07T00:00:00.000Z",
    );
  });
});

describe("buildRetroMarkdown", () => {
  const headings = {
    title: "Retro: Launch site",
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
        "# Retro: Launch site",
        "",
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
