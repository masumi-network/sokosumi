import { beforeEach, describe, expect, it, vi } from "vitest";

const { socialPostFindMany, scheduleSocialPost, updateSocialPost } = vi.hoisted(
  () => ({
    socialPostFindMany: vi.fn(),
    scheduleSocialPost: vi.fn(),
    updateSocialPost: vi.fn(),
  }),
);

vi.mock("@/lib/db/prisma", () => ({
  default: { socialPost: { findMany: socialPostFindMany } },
}));
vi.mock("@/services/marketing-strategy.service", () => ({
  planTimeZones: async () => new Map([["proj-1", "UTC"]]),
}));
vi.mock("@/services/social-posts.service", () => ({
  scheduleSocialPost,
  updateSocialPost,
}));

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
  planning: { id: id },
  scheduledByUserId: "owner-1",
  creatorUserId: null,
  project: {
    name: "CMO.xyz · acme.com",
    workspace: { userId: "owner-1", organizationId: "org-1" },
  },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("respaceCmoUpcomingPosts", () => {
  it("plans without moving, and moves each post through Social keeping its status", async () => {
    socialPostFindMany.mockResolvedValue([
      row("a", "08:41"),
      row("b", "10:33"),
      row("c", "12:03", { status: "NEEDS_APPROVAL" }),
      row("d", "12:20", { planning: null }),
    ]);
    const planned = await respaceCmoUpcomingPosts({ apply: false, now });
    expect(planned.moves.map((move) => move.id)).toEqual(["b", "c"]);
    expect(scheduleSocialPost).not.toHaveBeenCalled();

    const applied = await respaceCmoUpcomingPosts({ apply: true, now });
    expect(applied.moves.every((move) => move.applied)).toBe(true);
    expect(scheduleSocialPost).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        postId: "b",
        revision: 3,
        userId: "owner-1",
        scheduledAt: applied.moves[0]!.to,
      }),
    );
    expect(updateSocialPost).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        postId: "c",
        scheduledAt: applied.moves[1]!.to,
      }),
    );
    expect(updateSocialPost.mock.calls[0]![0]).not.toHaveProperty("agent");
  });
});
