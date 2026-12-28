import { beforeEach, describe, expect, it, vi } from "vitest";

const suggestion = vi.hoisted(() => ({
  findFirst: vi.fn(),
  updateMany: vi.fn(),
}));
const update = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/prisma", () => ({
  default: { projectSeoSuggestion: suggestion },
}));
vi.mock("@/services/cmo-cuso.service", () => {
  class CmoConflictError extends Error {}
  class CmoNotFoundError extends Error {}
  return {
    CmoConflictError,
    CmoNotFoundError,
    requireCuso: async () => ({ projectId: "project" }),
  };
});
vi.mock("@/services/cmo-seo.service", () => ({
  toSuggestion: (row: unknown) => row,
}));
vi.mock("@/services/seo-impact-record", () => ({
  updateSeoSuggestion: update,
}));

import {
  setCmoSeoSuggestionStatus,
  setCmoSeoSuggestionText,
} from "./cmo-seo-status.service";

const target = { userId: "user", projectId: "project" };
const row = {
  id: "change",
  kind: "page_change",
  status: "open",
  doneAt: null,
  newText: "Wording B",
};

describe("approving a page change", () => {
  beforeEach(() => {
    update.mockReset();
    suggestion.findFirst.mockResolvedValue(row);
  });

  it("refuses a yes to wording the owner did not read", async () => {
    await expect(
      setCmoSeoSuggestionStatus(
        target,
        "change",
        "approved",
        new Date(),
        "Wording A",
      ),
    ).rejects.toThrow("The wording changed");
    expect(update).not.toHaveBeenCalled();
  });

  it("approves only while the wording is still the one the owner read", async () => {
    update.mockResolvedValue({ ...row, status: "approved" });
    await setCmoSeoSuggestionStatus(
      target,
      "change",
      "approved",
      new Date(),
      "Wording B",
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ newText: "Wording B" }),
      }),
    );
  });
});

describe("the owner's own wording", () => {
  it("only replaces the wording the owner read, on a change still open", async () => {
    suggestion.updateMany.mockResolvedValue({ count: 1 });
    suggestion.findFirst.mockResolvedValue({ ...row, newText: "Mine" });
    await setCmoSeoSuggestionText(target, "change", "Mine", "Wording B");
    expect(suggestion.updateMany).toHaveBeenCalledWith({
      where: {
        id: "change",
        projectId: "project",
        kind: "page_change",
        status: "open",
        newText: "Wording B",
      },
      data: { newText: "Mine" },
    });
  });

  it("refuses when Cuso rewrote it meanwhile or it is already approved", async () => {
    suggestion.updateMany.mockResolvedValue({ count: 0 });
    suggestion.findFirst.mockResolvedValue(row);
    await expect(
      setCmoSeoSuggestionText(target, "change", "Mine", "Wording A"),
    ).rejects.toThrow("The wording changed");
    suggestion.findFirst.mockResolvedValue({ ...row, status: "approved" });
    await expect(
      setCmoSeoSuggestionText(target, "change", "Mine", "Wording B"),
    ).rejects.toThrow("waits on your OK");
  });
});
