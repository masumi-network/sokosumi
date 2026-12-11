import { describe, expect, it } from "vitest";
import {
  latestResult,
  scheduleResultsFileName,
  scheduleResultsMarkdown,
} from "./schedule-results-document";

describe("latestResult", () => {
  it("returns the comment the Task was last marked Completed with", () => {
    expect(
      latestResult([
        { status: "COMPLETED", comment: "old", createdAt: "2026-12-01T10:00Z" },
        { status: null, comment: "note", createdAt: "2026-12-03T10:00Z" },
        { status: "COMPLETED", comment: "new", createdAt: "2026-12-02T10:00Z" },
      ]),
    ).toEqual({ comment: "new", createdAt: "2026-12-02T10:00:00.000Z" });
  });

  it("uses the newest comment before a person marked it Completed", () => {
    expect(
      latestResult([
        { status: null, comment: "draft", createdAt: "2026-12-01T09:00Z" },
        { status: null, comment: "final", createdAt: "2026-12-01T09:30Z" },
        { status: "COMPLETED", comment: null, createdAt: "2026-12-01T10:00Z" },
        { status: null, comment: "after", createdAt: "2026-12-01T11:00Z" },
      ]),
    ).toEqual({ comment: "final", createdAt: "2026-12-01T10:00:00.000Z" });
  });

  it("is null when the Task is not done or has no comment", () => {
    expect(
      latestResult([{ status: null, comment: "hi", createdAt: "2026-12-01" }]),
    ).toBeNull();
    expect(
      latestResult([
        { status: "COMPLETED", comment: "  ", createdAt: "2026-12-01" },
      ]),
    ).toBeNull();
  });
});

describe("scheduleResultsMarkdown", () => {
  const day = (iso: string) => iso.slice(0, 10);
  const run = (taskUrl: string, finishedAt: string, result: string) => ({
    taskUrl,
    name: "Weekly scan",
    finishedAt,
    result,
  });

  it("lists runs newest first under a dated heading with a link to each Task", () => {
    expect(
      scheduleResultsMarkdown({
        openTaskLabel: "Open task",
        formatDay: day,
        runs: [
          run("https://app/tasks/a", "2026-11-27T09:00:00.000Z", "First"),
          run("https://app/tasks/b", "2026-12-04T09:00:00.000Z", "Second"),
        ],
      }),
    ).toBe(
      `${[
        "## 2026\\-12\\-04 · Weekly scan",
        "[Open task](https://app/tasks/b)",
        "Second",
        "## 2026\\-11\\-27 · Weekly scan",
        "[Open task](https://app/tasks/a)",
        "First",
      ].join("\n\n")}\n`,
    );
  });

  it("nests a result's headings and leaves code fences alone", () => {
    const markdown = scheduleResultsMarkdown({
      openTaskLabel: "Open task",
      formatDay: day,
      runs: [
        run("t", "2026-12-04T00:00:00.000Z", "# Title\n```\n# not a heading\n"),
      ],
    });
    expect(markdown).toContain("### Title\n```\n# not a heading\n```");
  });

  it("keeps a fence open past a line with text after the marker, so the next run stays outside", () => {
    const markdown = scheduleResultsMarkdown({
      openTaskLabel: "Open task",
      formatDay: day,
      runs: [
        run("a", "2026-12-04T00:00:00.000Z", "~~~\n~~~ output\n# code"),
        run("b", "2026-12-03T00:00:00.000Z", "Next"),
      ],
    });
    expect(markdown).toContain("~~~\n~~~ output\n# code\n~~~\n\n## 2026");
  });
});

describe("scheduleResultsMarkdown line endings", () => {
  it("closes a CRLF fence so the next run stays outside the code block", () => {
    const markdown = scheduleResultsMarkdown({
      openTaskLabel: "Open task",
      formatDay: (iso) => iso.slice(0, 10),
      runs: [
        {
          taskUrl: "a",
          name: "Weekly scan",
          finishedAt: "2026-12-04T00:00:00.000Z",
          result: "```\r\n# code\r\n```\r\n# Title",
        },
        {
          taskUrl: "b",
          name: "Weekly scan",
          finishedAt: "2026-12-03T00:00:00.000Z",
          result: "Next",
        },
      ],
    });
    expect(markdown).not.toContain("\r");
    expect(markdown).toContain("```\n# code\n```\n### Title\n\n## 2026");
  });
});

describe("scheduleResultsFileName", () => {
  it("makes a safe file name, numbering a retry", () => {
    expect(scheduleResultsFileName("Weekly / scan results 2026-12-04", 1)).toBe(
      "Weekly scan results 2026-12-04.md",
    );
    expect(scheduleResultsFileName("Weekly scan", 3)).toBe(
      "Weekly scan (3).md",
    );
  });
});
