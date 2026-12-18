import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { assertAdminSessionMock, claimMock, reviewMock, refreshMock } =
  vi.hoisted(() => ({
    assertAdminSessionMock: vi.fn(),
    claimMock: vi.fn(),
    reviewMock: vi.fn(),
    refreshMock: vi.fn(),
  }));

vi.mock("next/cache", () => ({ refresh: () => refreshMock() }));

vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    (handler: (params: unknown) => Promise<unknown>) =>
    async (params: unknown) =>
      await handler(params),
}));

vi.mock("@/lib/auth/admin-access", () => ({
  assertAdminSession: (...args: unknown[]) => assertAdminSessionMock(...args),
}));

vi.mock("@/lib/services/admin-reference-library.service", () => ({
  adminReferenceLibraryService: {
    claim: (...args: unknown[]) => claimMock(...args),
    review: (...args: unknown[]) => reviewMock(...args),
  },
}));

import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { AdminAccessRequiredError } from "@/lib/auth/errors";

import {
  bulkReviewReferenceImagesAction,
  claimReferenceImagesAction,
  reviewReferenceImagesAction,
} from "./action";

const ID = "11111111-1111-4111-8111-111111111111";

describe("reference library actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertAdminSessionMock.mockImplementation(() => undefined);
  });

  it("claims cards for an admin", async () => {
    claimMock.mockResolvedValue([]);

    const result = await claimReferenceImagesAction({
      input: { limit: 20, priorities: [1], kind: "poster" },
    });

    expect(claimMock).toHaveBeenCalledWith({
      limit: 20,
      priorities: [1],
      kind: "poster",
    });
    expect(result).toEqual({ ok: true, value: [] });
  });

  it("reviews ids for an admin", async () => {
    reviewMock.mockResolvedValue({ status: "REMOVED", updated: 1 });

    const result = await reviewReferenceImagesAction({
      input: { ids: [ID], status: "REMOVED" },
    });

    expect(reviewMock).toHaveBeenCalledWith({ ids: [ID], status: "REMOVED" });
    expect(result).toEqual({
      ok: true,
      value: { status: "REMOVED", updated: 1 },
    });
    // The deck keeps its own state: no page re-render, no second claim.
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("re-renders the grid page after a bulk review, not after a failure", async () => {
    reviewMock.mockResolvedValueOnce({ status: "KEPT", updated: 1 });
    await bulkReviewReferenceImagesAction({
      input: { ids: [ID], status: "KEPT" },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);

    reviewMock.mockRejectedValueOnce(new Error("core down"));
    const failed = await bulkReviewReferenceImagesAction({
      input: { ids: [ID], status: "KEPT" },
    });
    expect(failed.ok).toBe(false);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a non-admin with UNAUTHORIZED", async () => {
    assertAdminSessionMock.mockImplementation(() => {
      throw new AdminAccessRequiredError();
    });

    const claim = await claimReferenceImagesAction({ input: {} });
    const review = await reviewReferenceImagesAction({
      input: { ids: [ID], status: "KEPT" },
    });

    for (const result of [claim, review]) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe(CommonErrorCode.UNAUTHORIZED);
      }
    }
    expect(claimMock).not.toHaveBeenCalled();
    expect(reviewMock).not.toHaveBeenCalled();
  });

  it.each([
    ["no ids", { ids: [], status: "KEPT" }],
    ["more than 100 ids", { ids: Array(101).fill(ID), status: "KEPT" }],
    ["an id that is not a uuid", { ids: ["nope"], status: "KEPT" }],
    ["an unknown status", { ids: [ID], status: "DELETED" }],
  ])("rejects a review with %s as BAD_INPUT", async (_case, input) => {
    const result = await reviewReferenceImagesAction({ input });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(CommonErrorCode.BAD_INPUT);
    }
    expect(reviewMock).not.toHaveBeenCalled();
  });

  it("rejects a claim with a priority out of range as BAD_INPUT", async () => {
    const result = await claimReferenceImagesAction({
      input: { priorities: [5] },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(CommonErrorCode.BAD_INPUT);
    }
    expect(claimMock).not.toHaveBeenCalled();
  });
});
