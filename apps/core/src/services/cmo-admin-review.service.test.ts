import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  post: null as Record<string, unknown> | null,
  update: vi.fn(),
  schedule: vi.fn(),
  letter: vi.fn(),
  stamp: {} as { reviewedLetteringStale?: true },
  cuso: { sokoBotId: "bot-1", projectId: "project-1", workspaceId: "ws-1" },
}));

vi.mock("@/lib/db/prisma", () => {
  const socialPost = {
    findUnique: async () => m.post,
    updateMany: async (args: unknown) => {
      m.update(args);
      return { count: 1 };
    },
  };
  return {
    default: {
      $transaction: async (fn: (tx: unknown) => unknown) => fn({ socialPost }),
      socialPost,
      sokoBot: { findFirst: async () => ({ id: m.cuso.sokoBotId }) },
    },
  };
});

vi.mock("@/services/cmo-cuso.service", () => ({
  cmoBusinessNameFromUrl: (url: string) => url,
  findCusoForBot: async () => m.cuso,
  LIVE_CUSO_WHERE: {},
  startCmoProduction: vi.fn(),
}));

vi.mock("@/services/cmo-media-maker.service", () => ({
  cmoReviewStamp: async () => m.stamp,
  letterApprovedCmoPost: m.letter,
  scheduleApprovedCmoPost: m.schedule,
}));

vi.mock("@/helpers/cmo-post-plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/cmo-post-plan")>()),
  requireCompleteCmoPostMedia: () => undefined,
}));

import {
  approveAdminCmoReviewPost,
  regenerateAdminCmoReviewPost,
  rewriteAdminCmoReviewPost,
} from "@/services/cmo-admin-review.service";
import { expectCoreLog } from "@/test/core-log";

function remadeDraft(previousStatus?: string) {
  return {
    id: "post-1",
    projectId: "project-1",
    provider: "instagram",
    marketingStrategyId: "strategy-1",
    media: [],
    status: "DRAFT",
    revision: 4,
    planning: {
      id: "entry-1",
      humanReview: {
        status: "regenerating",
        reviewerName: "Alexa",
        reviewedAt: "2026-12-22T09:00:00.000Z",
        requestedRevision: 3,
        requestedTarget: "visual",
        ...(previousStatus ? { previousStatus } : {}),
      },
    },
  };
}

function updatedStatus(): unknown {
  return (m.update.mock.calls[0]?.[0] as { data: { status?: unknown } }).data
    .status;
}

describe("approveAdminCmoReviewPost", () => {
  beforeEach(() => {
    m.update.mockReset();
    m.schedule.mockReset();
  });

  it("puts a remade post that was scheduled back on its slot", async () => {
    m.post = remadeDraft("SCHEDULED");
    await approveAdminCmoReviewPost("post-1");
    expect(updatedStatus()).toBeUndefined();
    expect(m.schedule).toHaveBeenCalledWith(m.cuso, "post-1");
  });

  it("hands a remake without a known status to the owner", async () => {
    m.post = remadeDraft();
    await approveAdminCmoReviewPost("post-1");
    expect(updatedStatus()).toBe("NEEDS_APPROVAL");
    expect(m.schedule).not.toHaveBeenCalled();
  });

  it("leaves a draft nobody held as it is", async () => {
    m.post = { ...remadeDraft(), planning: { id: "entry-1" } };
    await approveAdminCmoReviewPost("post-1");
    expect(updatedStatus()).toBeUndefined();
    expect(m.schedule).not.toHaveBeenCalled();
  });

  it("hands a remade post that waited for the owner back to him", async () => {
    m.post = remadeDraft("NEEDS_APPROVAL");
    await approveAdminCmoReviewPost("post-1");
    expect(updatedStatus()).toBe("NEEDS_APPROVAL");
    expect(m.schedule).not.toHaveBeenCalled();
  });

  it("leaves a remade post that was a draft as a draft", async () => {
    m.post = remadeDraft("DRAFT");
    await approveAdminCmoReviewPost("post-1");
    expect(updatedStatus()).toBeUndefined();
    expect(m.schedule).not.toHaveBeenCalled();
  });

  it("does not touch a post that is already scheduled", async () => {
    m.post = { ...remadeDraft("SCHEDULED"), status: "SCHEDULED" };
    await approveAdminCmoReviewPost("post-1");
    expect(updatedStatus()).toBeUndefined();
    expect(m.schedule).not.toHaveBeenCalled();
  });
});

describe("rewriteAdminCmoReviewPost", () => {
  const rewrite = async (stamp: typeof m.stamp) => {
    m.letter.mockReset().mockResolvedValue(true);
    m.stamp = stamp;
    m.post = {
      ...remadeDraft(),
      status: "SCHEDULED",
      marketingStrategyId: null,
      text: "540M last month.",
      planning: { id: "entry-1" },
      socialConnection: null,
    };
    return rewriteAdminCmoReviewPost("post-1", { text: "480M in May." });
  };

  it("letters the new words on the picture at once and returns the revision that left", async () => {
    const result = await rewrite({ reviewedLetteringStale: true });
    expect(m.letter).toHaveBeenCalledExactlyOnceWith(m.cuso, "post-1");
    expect(result.revision).toBe(6);
  });

  it("leaves a picture whose lettering did not change", async () => {
    const result = await rewrite({});
    expect(m.letter).not.toHaveBeenCalled();
    expect(result.revision).toBe(5);
  });

  it("keeps the rewrite when the lettering cannot start", async () => {
    expectCoreLog(
      "warn",
      "A rewritten post's picture was not lettered again at once",
    );
    const running = rewrite({ reviewedLetteringStale: true });
    m.letter.mockReset().mockRejectedValue(new Error("db down"));
    expect((await running).revision).toBe(5);
  });
});

describe("regenerateAdminCmoReviewPost", () => {
  beforeEach(() => m.update.mockReset());

  function savedPreviousStatus(): unknown {
    const data = (
      m.update.mock.calls[0]?.[0] as {
        data: { planning: { humanReview: { previousStatus?: unknown } } };
      }
    ).data;
    return data.planning.humanReview.previousStatus;
  }

  it("keeps where the post stood before the remake", async () => {
    m.post = {
      ...remadeDraft(),
      status: "SCHEDULED",
      marketingStrategyId: null,
      planning: { id: "entry-1" },
    };
    await regenerateAdminCmoReviewPost("post-1", { target: "visual" });
    expect(savedPreviousStatus()).toBe("SCHEDULED");
  });

  it("keeps the first status through a second remake", async () => {
    m.post = { ...remadeDraft("NEEDS_APPROVAL"), marketingStrategyId: null };
    await regenerateAdminCmoReviewPost("post-1", { target: "visual" });
    expect(savedPreviousStatus()).toBe("NEEDS_APPROVAL");
  });
});
