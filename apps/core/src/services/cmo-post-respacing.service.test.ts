import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { socialPostFindMany, moveSocialPostTime, projectEventCreate } =
  vi.hoisted(() => ({
    socialPostFindMany: vi.fn(),
    moveSocialPostTime: vi.fn(),
    projectEventCreate: vi.fn(),
  }));

vi.mock("@/lib/db/prisma", () => ({
  default: { socialPost: { findMany: socialPostFindMany } },
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (run: (tx: unknown) => Promise<unknown>) =>
    run({ projectEvent: { create: projectEventCreate } }),
}));
vi.mock("@/services/marketing-strategy.service", () => ({
  planTimeZones: async () => new Map([["proj-1", "UTC"]]),
}));
vi.mock("@/services/social-posts.service", () => ({ moveSocialPostTime }));

import { respaceCmoUpcomingPosts } from "./cmo-post-respacing.service";

const now = new Date("2026-12-22T06:00:00.000Z");
const row = (
  id: string,
  time: string,
  overrides: Record<string, unknown> = {},
) => ({
  id,
  projectId: "proj-1",
  workspaceId: "ws-1",
  provider: "x",
  status: "SCHEDULED",
  scheduledAt: new Date(`2026-12-23T${time}:00.000Z`),
  timezone: "UTC",
  revision: 3,
  planning: { id },
  project: { name: "CMO.xyz · acme.com" },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("respaceCmoUpcomingPosts", () => {
  it("plans without moving, then moves time only and records the admin's move", async () => {
    socialPostFindMany.mockResolvedValue([
      row("a", "08:41"),
      row("b", "10:33"),
      row("c", "12:03", { status: "NEEDS_APPROVAL" }),
      row("d", "12:20", { planning: null }),
      row("e", "12:35", {
        planning: {
          id: "e",
          humanReview: {
            status: "regenerating",
            reviewedAt: "2026-12-22T05:00:00.000Z",
            reviewerName: "Alexa",
            note: null,
          },
        },
      }),
    ]);
    const planned = await respaceCmoUpcomingPosts({
      apply: false,
      actorUserId: "admin-1",
      now,
    });
    expect(planned.moves.map((move) => move.id)).toEqual(["b", "c"]);
    expect(moveSocialPostTime).not.toHaveBeenCalled();

    const applied = await respaceCmoUpcomingPosts({
      apply: true,
      actorUserId: "admin-1",
      now,
    });
    expect(applied.moves.every((move) => move.applied)).toBe(true);
    expect(moveSocialPostTime.mock.calls.map(([input]) => input)).toEqual([
      {
        projectId: "proj-1",
        workspaceId: "ws-1",
        postId: "b",
        revision: 3,
        scheduledAt: applied.moves[0]!.to,
      },
      expect.objectContaining({ postId: "c" }),
    ]);
    expect(projectEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: "proj-1",
        kind: "POST_RESCHEDULED",
        actorUserId: "admin-1",
        reason: applied.moves[0]!.reason,
      }),
    });
  });

  it("reports a post Social refuses and goes on", async () => {
    socialPostFindMany.mockResolvedValue([
      row("a", "08:41"),
      row("b", "09:33"),
    ]);
    moveSocialPostTime.mockRejectedValueOnce(
      new HTTPException(409, { message: "Social post was modified" }),
    );
    const result = await respaceCmoUpcomingPosts({
      apply: true,
      actorUserId: "admin-1",
      now,
    });
    expect(result.moves).toEqual([
      expect.objectContaining({
        id: "b",
        applied: false,
        error: "Social post was modified",
      }),
    ]);
  });
});
