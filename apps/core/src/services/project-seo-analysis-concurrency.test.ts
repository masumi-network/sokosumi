import { TaskStatus } from "@sokosumi/database";
import { describe, expect, it } from "vitest";
import { seoActiveCheckIsStale } from "./project-seo-analysis-concurrency";

const check = {
  analysisId: "a1",
  kind: "page_check" as const,
  status: "requested" as const,
  pageIds: ["p1"],
  createdAt: "2026-12-01T00:00:00.000Z",
  taskId: "t1",
  needsAttention: false,
};
const task = (status: TaskStatus, archivedAt: Date | null = null) => [
  { id: "t1", status, archivedAt },
];

describe("seoActiveCheckIsStale", () => {
  it("agrees with a later read that still shows the same open Task", () => {
    expect(seoActiveCheckIsStale(check, task(TaskStatus.READY))).toBe(false);
    expect(
      seoActiveCheckIsStale(
        { ...check, needsAttention: true },
        task(TaskStatus.INPUT_REQUIRED),
      ),
    ).toBe(false);
  });

  it("disagrees once the Task ended, was archived, started, or its wait for the owner changed", () => {
    expect(seoActiveCheckIsStale(check, task(TaskStatus.FAILED))).toBe(true);
    expect(
      seoActiveCheckIsStale(check, task(TaskStatus.READY, new Date())),
    ).toBe(true);
    expect(seoActiveCheckIsStale(check, task(TaskStatus.RUNNING))).toBe(true);
    expect(seoActiveCheckIsStale(check, task(TaskStatus.OUT_OF_CREDITS))).toBe(
      true,
    );
    expect(
      seoActiveCheckIsStale(
        { ...check, needsAttention: true },
        task(TaskStatus.READY),
      ),
    ).toBe(true);
  });

  it("cannot disagree about a Task the later read does not hold", () => {
    expect(
      seoActiveCheckIsStale(
        { ...check, taskId: null },
        task(TaskStatus.FAILED),
      ),
    ).toBe(false);
    expect(seoActiveCheckIsStale(check, [])).toBe(false);
  });
});
