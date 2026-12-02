import { TaskStatus } from "@sokosumi/database";
import { describe, expect, it } from "vitest";
import { seoActiveCheck } from "./project-seo-analysis-concurrency";

const slot = {
  id: "a1",
  kind: "page_check",
  status: "requested",
  taskId: "t1",
  pageIds: ["p1"],
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
};
const task = (status: TaskStatus, archivedAt: Date | null = null) => [
  { id: "t1", status, archivedAt },
];

describe("seoActiveCheck", () => {
  it("follows the Task read the check rows share", () => {
    expect(seoActiveCheck([slot], task(TaskStatus.READY))).toMatchObject({
      status: "requested",
      taskId: "t1",
      needsAttention: false,
    });
    expect(
      seoActiveCheck([slot], task(TaskStatus.INPUT_REQUIRED)),
    ).toMatchObject({ status: "requested", needsAttention: true });
    expect(seoActiveCheck([slot], task(TaskStatus.RUNNING))).toMatchObject({
      status: "running",
      needsAttention: false,
    });
  });

  it("shows no check whose Task that read shows ended or archived", () => {
    for (const status of [
      TaskStatus.COMPLETED,
      TaskStatus.FAILED,
      TaskStatus.CANCELED,
    ])
      expect(seoActiveCheck([slot], task(status))).toBeNull();
    expect(
      seoActiveCheck([slot], task(TaskStatus.READY, new Date())),
    ).toBeNull();
  });

  it("shows no failed check, also while its Task holds the slot", () => {
    const failed = { ...slot, status: "failed" };
    expect(seoActiveCheck([failed], task(TaskStatus.RUNNING))).toBeNull();
    expect(seoActiveCheck([failed], [])).toBeNull();
  });

  it("lets the stored status speak for a Task the reader cannot see", () => {
    expect(seoActiveCheck([slot], [])).toMatchObject({
      status: "requested",
      taskId: null,
      needsAttention: false,
    });
  });
});
