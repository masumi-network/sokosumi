import type { SocialPostProvider } from "@sokosumi/utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createSessionMock, executeToolMock, deleteSessionMock } = vi.hoisted(
  () => ({
    createSessionMock: vi.fn(),
    executeToolMock: vi.fn(),
    deleteSessionMock: vi.fn(),
  }),
);

vi.mock("@/clients/composio.client", async (original) => ({
  ...(await original<typeof import("@/clients/composio.client")>()),
  deleteComposioToolSession: deleteSessionMock,
}));

vi.mock("@/clients/social-post-providers/tools", async (original) => ({
  ...(await original<typeof import("@/clients/social-post-providers/tools")>()),
  createComposioToolSession: createSessionMock,
  executeComposioTool: executeToolMock,
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({ ZERNIO_API_KEY: "test-key" }),
}));
afterEach(() => vi.unstubAllGlobals());

import {
  publishSocialPostFirstComment,
  socialPostFirstCommentTool,
} from "./first-comment";
import { ComposioPublishOutcomeUnknownError, ComposioToolError } from "./tools";

const base = {
  connectedAccountId: "ca_1",
  executorUserId: "user_1",
  externalAccountId: "ext_1",
  externalId: "1907",
  text: " #launch ",
};

describe("socialPostFirstCommentTool", () => {
  it("covers every Composio comment network and skips TikTok", () => {
    expect(socialPostFirstCommentTool("x")?.toolSlug).toBe(
      "TWITTER_CREATION_OF_A_POST",
    );
    expect(socialPostFirstCommentTool("linkedin")?.toolSlug).toBe(
      "LINKEDIN_CREATE_COMMENT_ON_POST",
    );
    expect(socialPostFirstCommentTool("facebook")?.toolSlug).toBe(
      "FACEBOOK_CREATE_COMMENT",
    );
    expect(socialPostFirstCommentTool("instagram")?.toolSlug).toBe(
      "INSTAGRAM_POST_IG_MEDIA_COMMENTS",
    );
    expect(socialPostFirstCommentTool("youtube")?.toolSlug).toBe(
      "YOUTUBE_POST_COMMENT",
    );
    expect(socialPostFirstCommentTool("tiktok")).toBeNull();
  });
});

describe("publishSocialPostFirstComment", () => {
  it.each([408, 409, 503])(
    "does not offer a blind retry after an ambiguous %i",
    async (providerStatus) => {
      executeToolMock.mockRejectedValue(
        new ComposioToolError({ message: "uncertain", providerStatus }),
      );
      await expect(
        publishSocialPostFirstComment({ ...base, provider: "x" }),
      ).rejects.toBeInstanceOf(ComposioPublishOutcomeUnknownError);
      expect(deleteSessionMock).toHaveBeenCalledOnce();
    },
  );
  it("requires a comment receipt, even if the parent succeeded", async () => {
    executeToolMock.mockResolvedValue({});
    await expect(
      publishSocialPostFirstComment({ ...base, provider: "x" }),
    ).resolves.toBe("unknown");
    await expect(
      publishSocialPostFirstComment({ ...base, provider: "tiktok" }),
    ).resolves.toBe("manual");
  });
  describe("Zernio v2 createComment", () => {
    const input = {
      ...base,
      provider: "linkedin" as const,
      connectedAccountId: "zernio:acct",
      externalId: "zernio-post",
    };
    const receipt = {
      id: "acct:post:comment",
      platformCommentId: "urn:li:comment:(activity:123,456)",
      platform: "linkedin",
      isReply: false,
    };
    it("posts a top-level comment with the Zernio post id and reuses the key on retry", async () => {
      const request = vi
        .fn<typeof fetch>()
        .mockImplementation(async () =>
          Response.json(receipt, { status: 201 }),
        );
      vi.stubGlobal("fetch", request);
      await expect(publishSocialPostFirstComment(input)).resolves.toBe("sent");
      await expect(publishSocialPostFirstComment(input)).resolves.toBe("sent");
      expect(request).toHaveBeenCalledTimes(2);
      for (const [url, options] of request.mock.calls) {
        expect(url).toBe("https://api.zernio.com/v2/comments");
        expect(options).toMatchObject({
          method: "POST",
          headers: {
            "Idempotency-Key": "first-comment:acct:zernio-post",
            "Content-Type": "application/json",
          },
        });
        expect(JSON.parse(String(options?.body))).toEqual({
          accountId: "acct",
          postId: "zernio-post",
          text: "#launch",
        });
      }
      expect(createSessionMock).not.toHaveBeenCalled();
    });
    it.each([
      { id: "job" },
      { data: { commentId: "legacy" } },
      { ...receipt, id: " " },
      { ...receipt, platformCommentId: "" },
      { ...receipt, isReply: true },
      { ...receipt, platform: "facebook" },
    ])("does not confirm a partial or unrelated receipt %j", async (body) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(Response.json(body, { status: 201 })),
      );
      await expect(publishSocialPostFirstComment(input)).resolves.toBe(
        "unknown",
      );
    });
  });
  beforeEach(() => {
    vi.resetAllMocks();
    createSessionMock.mockResolvedValue("sess_1");
    executeToolMock.mockResolvedValue({ id: "c1" });
    deleteSessionMock.mockResolvedValue(undefined);
  });

  it("skips TikTok, blank text, and over-limit Instagram comments", async () => {
    await publishSocialPostFirstComment({
      ...base,
      provider: "tiktok",
    });
    await publishSocialPostFirstComment({
      ...base,
      provider: "x",
      text: "   ",
    });
    await publishSocialPostFirstComment({
      ...base,
      provider: "instagram",
      text: "x".repeat(301),
    });
    expect(createSessionMock).not.toHaveBeenCalled();
  });

  it("replies on X with the published tweet id", async () => {
    await publishSocialPostFirstComment({ ...base, provider: "x" });
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolkitSlug: "twitter",
        toolSlugs: ["TWITTER_CREATION_OF_A_POST"],
      }),
    );
    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolSlug: "TWITTER_CREATION_OF_A_POST",
        arguments: {
          text: "#launch",
          reply_in_reply_to_tweet_id: "1907",
        },
      }),
    );
    expect(deleteSessionMock).toHaveBeenCalled();
  });

  it.each(["Basic", "Premium", "PremiumPlus"])(
    "sends a long X reply for %s",
    async (subscriptionType) => {
      const text = "x".repeat(5000);
      await publishSocialPostFirstComment({
        ...base,
        provider: "x",
        subscriptionType,
        text,
      });
      expect(executeToolMock).toHaveBeenCalledWith(
        expect.objectContaining({
          arguments: { text, reply_in_reply_to_tweet_id: "1907" },
        }),
      );
    },
  );

  it("uses weighted X reply length, including shortened URLs and emoji sequences", async () => {
    const text = `${"x".repeat(250)} 👨‍👩‍👧‍👦 https://example.com/${"p".repeat(100)}`;
    await publishSocialPostFirstComment({ ...base, provider: "x", text });
    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        arguments: { text, reply_in_reply_to_tweet_id: "1907" },
      }),
    );
  });

  it.each([null, "None"])(
    "skips a long reply without an eligible X tier: %s",
    async (subscriptionType) => {
      await publishSocialPostFirstComment({
        ...base,
        provider: "x",
        subscriptionType,
        text: "x".repeat(5000),
      });
      expect(createSessionMock).not.toHaveBeenCalled();
    },
  );

  it("comments on LinkedIn with a share URN", async () => {
    await publishSocialPostFirstComment({
      ...base,
      provider: "linkedin",
      externalId: "urn:li:ugcPost:99",
    });
    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        toolSlug: "LINKEDIN_CREATE_COMMENT_ON_POST",
        arguments: {
          actor: "urn:li:person:ext_1",
          object: "urn:li:ugcPost:99",
          target_urn: "urn:li:ugcPost:99",
          message: { text: "#launch" },
        },
      }),
    );
  });

  it("sends LinkedIn comment text unescaped", async () => {
    const text = "Thanks (all) @team #launch snake_case";
    await publishSocialPostFirstComment({
      ...base,
      provider: "linkedin",
      externalId: "urn:li:share:99",
      text,
    });
    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        arguments: expect.objectContaining({ message: { text } }),
      }),
    );
  });

  it.each([
    ["a bare stored id", "ext_1"],
    ["a legacy full-URN stored id", "urn:li:person:ext_1"],
  ])(
    "comments on LinkedIn as the person from %s",
    async (_, externalAccountId) => {
      await publishSocialPostFirstComment({
        ...base,
        provider: "linkedin",
        externalAccountId,
        externalId: "urn:li:share:7",
      });
      expect(executeToolMock).toHaveBeenCalledWith(
        expect.objectContaining({
          arguments: expect.objectContaining({ actor: "urn:li:person:ext_1" }),
        }),
      );
    },
  );

  it("wraps a bare LinkedIn id and skips activity URNs", async () => {
    await publishSocialPostFirstComment({
      ...base,
      provider: "linkedin",
      externalId: "abc",
    });
    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        arguments: expect.objectContaining({
          object: "urn:li:share:abc",
          target_urn: "urn:li:share:abc",
        }),
      }),
    );
    executeToolMock.mockClear();
    createSessionMock.mockClear();
    await publishSocialPostFirstComment({
      ...base,
      provider: "linkedin",
      externalId: "urn:li:activity:1",
    });
    expect(createSessionMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      "facebook",
      "FACEBOOK_CREATE_COMMENT",
      { message: "#launch", object_id: "1907" },
    ],
    [
      "instagram",
      "INSTAGRAM_POST_IG_MEDIA_COMMENTS",
      { message: "#launch", ig_media_id: "1907" },
    ],
    [
      "youtube",
      "YOUTUBE_POST_COMMENT",
      {
        videoId: "1907",
        channelId: "ext_1",
        textOriginal: "#launch",
      },
    ],
  ] as const)(
    "posts a %s first comment",
    async (provider, toolSlug, arguments_) => {
      await publishSocialPostFirstComment({
        ...base,
        provider: provider as SocialPostProvider,
      });
      expect(executeToolMock).toHaveBeenCalledWith(
        expect.objectContaining({
          toolSlug,
          arguments: arguments_,
        }),
      );
    },
  );

  it("deletes the session when the comment tool refuses", async () => {
    const { ComposioToolError } = await import("./tools");
    executeToolMock.mockRejectedValue(
      new ComposioToolError({ message: "refused" }),
    );
    await expect(
      publishSocialPostFirstComment({ ...base, provider: "x" }),
    ).rejects.toThrow("refused");
    expect(deleteSessionMock).toHaveBeenCalled();
  });
});
