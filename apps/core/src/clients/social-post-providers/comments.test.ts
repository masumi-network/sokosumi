import { beforeEach, describe, expect, it, vi } from "vitest";

const composio = vi.hoisted(() => ({
  createSession: vi.fn(async () => "session-1"),
  execute: vi.fn(),
  deleteSession: vi.fn(async () => undefined),
}));
vi.mock("@/clients/social-post-providers/tools", () => ({
  createComposioToolSession: composio.createSession,
  executeComposioTool: composio.execute,
}));
vi.mock("@/clients/composio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/composio.client")>()),
  deleteComposioToolSession: composio.deleteSession,
}));

const zernio = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/clients/zernio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/zernio.client")>()),
  zernioRequest: zernio.request,
}));

import {
  listPostComments,
  listXReplies,
  replyToComment,
  type SocialCommentProvider,
  socialCommentReplyFits,
} from "./comments";

const context = (
  provider: SocialCommentProvider,
  connectedAccountId = "ca-1",
) => ({
  provider,
  connectedAccountId,
  executorUserId: "exec-1",
  externalAccountId: "brand-1",
});

describe("listPostComments", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads Instagram comments and leaves out the brand's own", async () => {
    composio.execute.mockResolvedValue({
      data: [
        {
          id: "c1",
          text: "Does it work offline?",
          username: "ana",
          timestamp: "2026-10-25T10:00:00+0000",
          from: { id: "u1", username: "ana" },
        },
        { id: "c2", text: "Thanks!", from: { id: "brand-1" } },
      ],
    });
    const comments = await listPostComments(context("instagram"), "m1");
    expect(composio.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        toolSlug: "INSTAGRAM_GET_IG_MEDIA_COMMENTS",
        arguments: expect.objectContaining({ ig_media_id: "m1" }),
      }),
    );
    expect(comments).toEqual([
      {
        externalId: "c1",
        text: "Does it work offline?",
        authorName: "ana",
        authorExternalId: "u1",
        commentedAt: new Date("2026-10-25T10:00:00Z"),
      },
    ]);
    expect(composio.deleteSession).toHaveBeenCalled();
  });

  it("reads Facebook top-level comments by message", async () => {
    composio.execute.mockResolvedValue({
      data: [
        {
          id: "p_1",
          message: "Price?",
          created_time: "2026-10-25T10:00:00+0000",
          from: { id: "u2", name: "Ben" },
        },
      ],
    });
    const [comment] = await listPostComments(context("facebook"), "page_post");
    expect(comment).toMatchObject({ externalId: "p_1", authorName: "Ben" });
  });

  it("reads YouTube comment threads", async () => {
    composio.execute.mockResolvedValue({
      items: [
        {
          snippet: {
            topLevelComment: {
              id: "yt1",
              snippet: {
                textOriginal: "Great video",
                authorDisplayName: "Cleo",
                authorChannelId: { value: "chan-9" },
                publishedAt: "2026-10-25T10:00:00Z",
              },
            },
          },
        },
      ],
    });
    const [comment] = await listPostComments(context("youtube"), "vid");
    expect(comment).toMatchObject({
      externalId: "yt1",
      text: "Great video",
      authorExternalId: "chan-9",
    });
  });
});

describe("replyToComment", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [
      "instagram",
      "INSTAGRAM_POST_IG_COMMENT_REPLIES",
      { ig_comment_id: "c1", message: "Yes!" },
    ],
    [
      "facebook",
      "FACEBOOK_CREATE_COMMENT",
      { object_id: "c1", message: "Yes!" },
    ],
    [
      "youtube",
      "YOUTUBE_CREATE_COMMENT_REPLY",
      { parentId: "c1", textOriginal: "Yes!" },
    ],
    [
      "x",
      "TWITTER_CREATION_OF_A_POST",
      { text: "Yes!", reply_in_reply_to_tweet_id: "c1" },
    ],
  ] as const)(
    "replies on %s with its own tool",
    async (provider, toolSlug, args) => {
      composio.execute.mockResolvedValue({ id: "r1" });
      await expect(
        replyToComment(
          context(provider),
          {
            externalCommentId: "c1",
            externalPostId: "p1",
            idempotencyKey: "k",
          },
          "Yes!",
        ),
      ).resolves.toBe("r1");
      expect(composio.execute).toHaveBeenCalledWith(
        expect.objectContaining({ toolSlug, arguments: args }),
      );
    },
  );
});

describe("X replies", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads replies from the account's mentions, without its own or other threads' roots", async () => {
    composio.execute.mockResolvedValue({
      data: [
        {
          id: "r1",
          author_id: "u1",
          conversation_id: "post-1",
          created_at: "2026-11-22T01:42:43.000Z",
          text: "@nmkr_io +1, metadata is where it goes wrong",
        },
        {
          id: "r2",
          author_id: "brand-1",
          conversation_id: "post-1",
          text: "Thanks",
        },
        {
          id: "post-9",
          author_id: "u2",
          conversation_id: "post-9",
          text: "@nmkr_io hi",
        },
      ],
      includes: { users: [{ id: "u1", username: "wutzebaer1" }] },
    });
    const since = new Date("2026-11-19T09:00:43.643Z");
    const replies = await listXReplies(context("x"), {
      startTime: since,
      sinceId: "r0",
    });
    expect(composio.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ toolkitSlug: "twitter" }),
    );
    expect(composio.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        toolSlug: "TWITTER_GET_USER_MENTIONS",
        arguments: expect.objectContaining({
          id: "brand-1",
          start_time: "2026-11-19T09:00:43Z",
          since_id: "r0",
        }),
      }),
    );
    expect(replies).toEqual([
      {
        externalId: "r1",
        text: "@nmkr_io +1, metadata is where it goes wrong",
        authorName: "@wutzebaer1",
        authorExternalId: "u1",
        commentedAt: new Date("2026-11-22T01:42:43.000Z"),
        conversationId: "post-1",
      },
    ]);
  });

  it("holds an X reply to 280 characters as X counts them", () => {
    expect(socialCommentReplyFits("x", "x".repeat(280))).toEqual({
      max: 280,
      fits: true,
    });
    expect(socialCommentReplyFits("x", "x".repeat(281)).fits).toBe(false);
    expect(socialCommentReplyFits("linkedin", "x".repeat(300)).fits).toBe(true);
  });
});

describe("Zernio comments (LinkedIn, TikTok)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads a LinkedIn Page post's comments through Zernio, without the Page's own", async () => {
    zernio.request.mockResolvedValue({
      data: [
        {
          id: "acc-1:zpost-1:urn%3Ali%3Acomment%3A1",
          platformCommentId: "urn:li:comment:1",
          message: "Which chains do you support?",
          createdTime: "2026-11-21T10:00:00.000Z",
          from: { id: "urn:li:person:9", name: "Ana Ruiz" },
        },
        {
          id: "acc-1:zpost-1:urn%3Ali%3Acomment%3A2",
          platformCommentId: "urn:li:comment:2",
          message: "Cardano and more.",
          createdTime: "2026-11-21T10:05:00.000Z",
          from: { id: "urn:li:organization:7", name: "NMKR", isOwner: true },
        },
      ],
      pagination: { nextCursor: null, hasMore: false },
    });
    const comments = await listPostComments(
      context("linkedin", "zernio:acc-1"),
      "zpost-1",
    );
    expect(zernio.request).toHaveBeenCalledWith(
      "/comments?accountId=acc-1&postId=zpost-1&limit=50",
      expect.anything(),
    );
    expect(composio.execute).not.toHaveBeenCalled();
    expect(comments).toEqual([
      {
        externalId: "urn:li:comment:1",
        text: "Which chains do you support?",
        authorName: "Ana Ruiz",
        authorExternalId: "urn:li:person:9",
        commentedAt: new Date("2026-11-21T10:00:00.000Z"),
      },
    ]);
  });

  it("replies under the comment through Zernio, once per comment", async () => {
    zernio.request
      .mockResolvedValueOnce({
        platforms: [
          { accountId: "other", platform: "tiktok", platformPostId: "wrong" },
          { accountId: "acc-2", platform: "tiktok", platformPostId: "vid-1" },
        ],
      })
      .mockResolvedValueOnce({
        id: "acc-2:vid-1:urn%3Ali%3Acomment%3A3",
        platformCommentId: "urn:li:comment:3",
        platform: "tiktok",
        isReply: true,
      });
    await expect(
      replyToComment(
        context("tiktok", "zernio:acc-2"),
        {
          externalCommentId: "c-7",
          externalPostId: "zpost-1",
          idempotencyKey: "row-7",
        },
        "Thanks!",
      ),
    ).resolves.toBe("urn:li:comment:3");
    expect(zernio.request).toHaveBeenCalledWith("/posts/zpost-1", {
      signal: undefined,
    });
    expect(zernio.request).toHaveBeenCalledWith(
      `/comments/${encodeURIComponent("acc-2:vid-1:c-7")}/replies`,
      {
        method: "POST",
        idempotencyKey: "row-7",
        signal: undefined,
        body: { text: "Thanks!" },
      },
    );
  });

  it("never replies on another account's destination", async () => {
    zernio.request.mockResolvedValueOnce({
      platforms: [
        { accountId: "other", platform: "linkedin", platformPostId: "post-1" },
      ],
    });
    await expect(
      replyToComment(
        context("linkedin", "zernio:acc-2"),
        {
          externalCommentId: "c-1",
          externalPostId: "z-1",
          idempotencyKey: "row-1",
        },
        "Thanks!",
      ),
    ).rejects.toThrow();
    expect(zernio.request).toHaveBeenCalledTimes(1);
  });

  it("never reads a Composio LinkedIn account, which has no comment tool", async () => {
    await expect(
      listPostComments(context("linkedin"), "urn:li:share:1"),
    ).rejects.toThrow("not read per post");
    expect(composio.execute).not.toHaveBeenCalled();
  });
});
