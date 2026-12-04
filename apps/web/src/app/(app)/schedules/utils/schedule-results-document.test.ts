import { describe, expect, it } from "vitest";
import {
  latestResult,
  scheduleResultsFileName,
  scheduleResultsMarkdown,
} from "./schedule-results-document";

describe("latestResult", () => {
  it("returns the newest done comment and who wrote it", () => {
    expect(
      latestResult([
        {
          status: "COMPLETED",
          comment: "old",
          createdAt: "2026-12-01T10:00:00Z",
          actor: { type: "user", user: { name: "Ana" } },
        },
        { status: null, comment: "note", createdAt: "2026-12-03T10:00:00Z" },
        {
          status: "COMPLETED",
          comment: "new",
          createdAt: "2026-12-02T10:00:00Z",
          actor: { type: "coworker", coworker: { name: "Scout" } },
        },
      ]),
    ).toEqual({
      comment: "new",
      createdAt: "2026-12-02T10:00:00.000Z",
      by: "Scout",
    });
  });

  it("is null without a done comment", () => {
    expect(
      latestResult([
        { status: "COMPLETED", comment: "  ", createdAt: "2026-12-01" },
        { status: "RUNNING", comment: "hi", createdAt: "2026-12-01" },
      ]),
    ).toBeNull();
  });
});

describe("scheduleResultsMarkdown", () => {
  const labels = { openSchedule: "Open schedule", openTask: "Open task" };
  const day = (iso: string) => iso.slice(0, 10);

  it("lists runs newest first under a dated heading with a link to each Task", () => {
    const markdown = scheduleResultsMarkdown({
      scheduleUrl: "https://app/schedules/s1",
      labels,
      formatDay: day,
      runs: [
        {
          taskUrl: "https://app/tasks/a",
          name: "Weekly scan",
          finishedAt: "2026-11-27T09:00:00.000Z",
          by: null,
          result: "First",
        },
        {
          taskUrl: "https://app/tasks/b",
          name: "Weekly scan",
          finishedAt: "2026-12-04T09:00:00.000Z",
          by: "Scout",
          result: "Second",
        },
      ],
    });
    expect(markdown).toBe(
      [
        "[Open schedule](https://app/schedules/s1)",
        "## 2026\\-12\\-04 · Weekly scan",
        "Scout · [Open task](https://app/tasks/b)",
        "Second",
        "## 2026\\-11\\-27 · Weekly scan",
        "[Open task](https://app/tasks/a)",
        "First",
      ].join("\n\n") + "\n",
    );
  });

  it("nests a result's own headings below its run and leaves code fences alone", () => {
    const markdown = scheduleResultsMarkdown({
      scheduleUrl: "u",
      labels,
      formatDay: day,
      runs: [
        {
          taskUrl: "t",
          name: "Run",
          finishedAt: "2026-12-04T00:00:00.000Z",
          by: null,
          result: "# Title\n```\n# not a heading\n",
        },
      ],
    });
    expect(markdown).toContain("### Title\n```\n# not a heading\n```");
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
