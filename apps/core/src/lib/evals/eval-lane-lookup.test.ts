import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  evalLane: { findFirst: vi.fn(), findUnique: vi.fn() },
  project: { findUnique: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ default: db }));

import { isEvalProjectNow } from "./eval-lane-lookup";
import { runInEvalWorld } from "./eval-world-context";

beforeEach(() => {
  vi.resetAllMocks();
  db.project.findUnique.mockResolvedValue({ workspaceId: "ws-1" });
});

describe("isEvalProjectNow", () => {
  it("is false for a customer's Project, so the real path runs unchanged", async () => {
    db.evalLane.findFirst.mockResolvedValue(null);
    db.evalLane.findUnique.mockResolvedValue(null);
    await expect(isEvalProjectNow("project-customer")).resolves.toBe(false);
    expect(db.evalLane.findUnique).toHaveBeenCalledWith({
      where: { workspaceId: "ws-1" },
      select: { lane: true },
    });
  });

  it("is true for a registered lane's Cuso Project or a Project in a lane's workspace", async () => {
    db.evalLane.findFirst.mockResolvedValueOnce({ lane: 2 });
    await expect(isEvalProjectNow("project-cuso")).resolves.toBe(true);
    db.evalLane.findFirst.mockResolvedValueOnce(null);
    db.evalLane.findUnique.mockResolvedValueOnce({ lane: 2 });
    await expect(isEvalProjectNow("project-in-lane")).resolves.toBe(true);
  });

  it("is true inside a lane turn's eval-world mark without a lookup", async () => {
    await expect(
      runInEvalWorld("ws-eval", () => isEvalProjectNow("project-x")),
    ).resolves.toBe(true);
    expect(db.evalLane.findFirst).not.toHaveBeenCalled();
  });
});
