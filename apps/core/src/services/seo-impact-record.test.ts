import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("@/config/env", () => ({ getEnv: () => ({}) }));

import { trackedSeoChange } from "./seo-impact-record";

const suggestion = {
  id: "change",
  projectId: "project",
  kind: "page_change",
  status: "verified",
  doneAt: null,
  pageUrl: "https://acme.test/",
  title: "Title",
};
const project = { workspaceId: "workspace", testCopyOfProjectId: null };
const foundLive = {
  earliest: new Date("2026-12-07T06:00:00Z"),
  latest: new Date("2026-12-14T06:00:00Z"),
};

describe("trackedSeoChange", () => {
  it("tracks a change the audit found live from the two audits it went live between", () => {
    expect(trackedSeoChange(suggestion, project, foundLive)).toMatchObject({
      changeSource: "audit_recheck",
      suggestionId: "change",
      changedAt: foundLive.earliest,
      changeEarliest: foundLive.earliest,
      changeLatest: foundLive.latest,
    });
  });

  it("tracks nothing with no done time and no audit that found it, or for a test copy", () => {
    expect(trackedSeoChange(suggestion, project)).toBeNull();
    expect(
      trackedSeoChange(
        { ...suggestion, status: "approved" },
        project,
        foundLive,
      ),
    ).toBeNull();
    expect(
      trackedSeoChange(
        suggestion,
        { ...project, testCopyOfProjectId: "original" },
        foundLive,
      ),
    ).toBeNull();
  });

  it("keeps the owner's done time when there is one", () => {
    const doneAt = new Date("2026-12-10T09:00:00Z");
    expect(
      trackedSeoChange({ ...suggestion, doneAt }, project, foundLive),
    ).toMatchObject({ changeSource: "cuso_done", changedAt: doneAt });
  });
});
