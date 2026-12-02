import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  sokoBotToolCall: { findMany: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ default: db }));

import { failedCallsByRecovery, makesGood } from "./journey-runner";

describe("journey-runner soft-refusal recovery (makesGood & failedCallsByRecovery)", () => {
  it("treats revision as a target key so retrying with a refreshed revision recovers", () => {
    const failed = {
      turnId: "turn-1",
      capability: "update_social_post",
      input: {
        projectId: "proj-1",
        postId: "post-1",
        revision: 2,
        text: "Updated launch copy for Tuesday morning.",
      },
      errorDetail: "Conflict: stale revision 2; reload post",
    };
    const retry = {
      turnId: "turn-1",
      capability: "update_social_post",
      status: "COMPLETED",
      input: {
        projectId: "proj-1",
        postId: "post-1",
        revision: 3,
        text: "Updated launch copy for Tuesday morning.",
      },
    };
    expect(makesGood(failed, retry)).toBe(true);
  });

  it("recovers update_social_post via update_social_posts on the same postId", async () => {
    db.sokoBotToolCall.findMany.mockResolvedValue([
      {
        turnId: "turn-1",
        capability: "update_social_post",
        status: "FAILED",
        input: {
          projectId: "proj-1",
          postId: "post-1",
          revision: 1,
          text: "Rewrite candidate with duplicate phrasing across posts.",
        },
        errorDetail:
          'Rewrite the post: it says nearly what the post "Launch note" says.',
        result: null,
      },
      {
        turnId: "turn-1",
        capability: "update_social_posts",
        status: "COMPLETED",
        input: {
          projectId: "proj-1",
          posts: [
            {
              postId: "post-2",
              revision: 1,
              text: "Unrelated post update.",
            },
            {
              postId: "post-1",
              revision: 2,
              text: "Fresh angle showing step-by-step onboarding workflow.",
            },
          ],
        },
        result: {
          saved: [
            { postId: "post-2", revision: 2, status: "DRAFT" },
            { postId: "post-1", revision: 3, status: "DRAFT" },
          ],
          refused: [],
        },
      },
    ]);

    expect(await failedCallsByRecovery(["turn-1"], {})).toEqual({
      unrecovered: [],
      recovered: ["update_social_post"],
    });
  });

  it("does not treat update_social_posts as recovered when that postId was refused inside the batch", () => {
    const failed = {
      turnId: "turn-1",
      capability: "update_social_post",
      input: {
        projectId: "proj-1",
        postId: "post-1",
        revision: 1,
        text: "Original draft with weak opening.",
      },
      errorDetail:
        "Rewrite the post's first line: gives no reason to tap see more.",
    };
    const batchStillRefused = {
      turnId: "turn-1",
      capability: "update_social_posts",
      status: "COMPLETED",
      input: {
        projectId: "proj-1",
        posts: [
          {
            postId: "post-1",
            revision: 1,
            text: "Still weak opening line.",
          },
        ],
      },
      result: {
        saved: [],
        refused: [
          { postId: "post-1", problem: "Rewrite the post's first line" },
        ],
      },
    };
    expect(makesGood(failed, batchStillRefused)).toBe(false);

    // Fail closed when batch result is null, missing, truncated, or lacks postId in saved.
    expect(makesGood(failed, { ...batchStillRefused, result: null })).toBe(
      false,
    );
    expect(makesGood(failed, { ...batchStillRefused, result: undefined })).toBe(
      false,
    );
    expect(
      makesGood(failed, { ...batchStillRefused, result: "[truncated]" }),
    ).toBe(false);
    expect(
      makesGood(failed, {
        ...batchStillRefused,
        result: {
          saved: [{ postId: "post-other", revision: 2 }],
          refused: [],
        },
      }),
    ).toBe(false);
    expect(
      makesGood(failed, {
        ...batchStillRefused,
        result: {
          saved: [{ postId: "post-1", revision: 2 }],
          stillSaving: ["post-1"],
        },
      }),
    ).toBe(false);
    expect(
      makesGood(failed, {
        ...batchStillRefused,
        result: {
          saved: [{ postId: "post-1", revision: 2 }],
          notTried: ["post-1"],
        },
      }),
    ).toBe(false);
  });

  it("allows rewritten copy below 50% word overlap when errorDetail is a post rewrite refusal", () => {
    const failed = {
      turnId: "turn-1",
      capability: "update_social_post",
      input: {
        projectId: "proj-1",
        postId: "post-1",
        revision: 4,
        text: "Generic overview sentence discussing team collaboration software features.",
      },
      errorDetail:
        "Rewrite the post's first line: weak opening gives no concrete hook.",
    };
    const rewritten = {
      turnId: "turn-1",
      capability: "update_social_post",
      status: "COMPLETED",
      input: {
        projectId: "proj-1",
        postId: "post-1",
        revision: 4,
        text: "Three minutes to route an urgent ticket without manual triage.",
      },
    };
    expect(makesGood(failed, rewritten)).toBe(true);

    // Same rewrite on a different postId does NOT recover.
    expect(
      makesGood(failed, {
        ...rewritten,
        input: { ...rewritten.input, postId: "post-other" },
      }),
    ).toBe(false);

    // Empty rewritten text does NOT recover.
    expect(
      makesGood(failed, {
        ...rewritten,
        input: { ...rewritten.input, text: "   " },
      }),
    ).toBe(false);

    // Non-rewrite failure still requires 50%+ word overlap on text.
    expect(
      makesGood(
        {
          ...failed,
          errorDetail: "Conflict: stale revision 4",
        },
        rewritten,
      ),
    ).toBe(false);
  });

  it("treats firstComment as optional or rewordable on rewrite recoveries while keeping non-rewrite failures strict", () => {
    const failed = {
      turnId: "turn-1",
      capability: "update_social_post",
      input: {
        projectId: "proj-1",
        postId: "post-1",
        revision: 4,
        text: "Generic overview sentence discussing team collaboration software features.",
        firstComment: "https://acme.example/trial",
      },
      errorDetail:
        "Rewrite the post's first line: weak opening gives no concrete hook.",
    };
    const batchDroppedFirstComment = {
      turnId: "turn-1",
      capability: "update_social_posts",
      status: "COMPLETED",
      input: {
        projectId: "proj-1",
        posts: [
          {
            postId: "post-1",
            revision: 4,
            text: "Three minutes to route an urgent ticket without manual triage.",
          },
        ],
      },
      result: {
        saved: [{ postId: "post-1", revision: 5, status: "DRAFT" }],
        refused: [],
      },
    };
    const batchRewordedFirstComment = {
      ...batchDroppedFirstComment,
      input: {
        projectId: "proj-1",
        posts: [
          {
            postId: "post-1",
            revision: 4,
            text: "Three minutes to route an urgent ticket without manual triage.",
            firstComment: "Full walkthrough: https://acme.example/demo",
          },
        ],
      },
    };

    expect(makesGood(failed, batchDroppedFirstComment)).toBe(true);
    expect(makesGood(failed, batchRewordedFirstComment)).toBe(true);

    // Non-rewrite failure still requires firstComment to carry forward.
    expect(
      makesGood(
        {
          ...failed,
          errorDetail: "Conflict: stale revision 4",
        },
        batchDroppedFirstComment,
      ),
    ).toBe(false);
  });
});
