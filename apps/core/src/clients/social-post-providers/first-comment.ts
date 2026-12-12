import {
  type SocialPostProvider,
  socialPostFirstCommentLimit,
  socialPostProviderLabel,
  socialPostTextLength,
} from "@sokosumi/utils";

import { z } from "zod";
import {
  ComposioApiError,
  deleteComposioToolSession,
} from "@/clients/composio.client";
import {
  ComposioPublishOutcomeUnknownError,
  ComposioToolError,
  createComposioToolSession,
  executeComposioTool,
  guardSocialCreateOutcome,
} from "@/clients/social-post-providers/tools";
import {
  getZernioAccountId,
  ZernioApiError,
  zernioRequest,
} from "@/clients/zernio.client";
import { linkedInAuthorUrn } from "@/helpers/linkedin-person";
import { isEvalSocialAccount } from "@/lib/evals/eval-social-account";

// Zernio v2 createComment replaces v1 /inbox/comments/{postId}. A reply has its own endpoint.
const createdComment = z.object({
  id: z.string().trim().min(1),
  platformCommentId: z.string().trim().min(1),
  platform: z.string(),
  isReply: z.literal(false),
});

const FIRST_COMMENT_TOOLS = {
  x: {
    toolkitSlug: "twitter",
    toolSlug: "TWITTER_CREATION_OF_A_POST",
  },
  linkedin: {
    toolkitSlug: "linkedin",
    toolSlug: "LINKEDIN_CREATE_COMMENT_ON_POST",
  },
  facebook: {
    toolkitSlug: "facebook",
    toolSlug: "FACEBOOK_CREATE_COMMENT",
  },
  instagram: {
    toolkitSlug: "instagram",
    toolSlug: "INSTAGRAM_POST_IG_MEDIA_COMMENTS",
  },
  youtube: {
    toolkitSlug: "youtube",
    toolSlug: "YOUTUBE_POST_COMMENT",
  },
} as const satisfies Partial<
  Record<SocialPostProvider, { toolkitSlug: string; toolSlug: string }>
>;

export interface PublishSocialPostFirstCommentInput {
  provider: SocialPostProvider;
  connectedAccountId: string;
  executorUserId: string;
  externalAccountId: string;
  externalId: string;
  text: string;
  subscriptionType?: string | null;
  signal?: AbortSignal;
}

function linkedInCommentUrn(externalId: string): string | null {
  if (
    externalId.startsWith("urn:li:share:") ||
    externalId.startsWith("urn:li:ugcPost:")
  ) {
    return externalId;
  }
  if (externalId.startsWith("urn:li:")) return null;
  return `urn:li:share:${externalId}`;
}

function commentArguments(
  input: PublishSocialPostFirstCommentInput,
): Record<string, unknown> | null {
  switch (input.provider) {
    case "x":
      return {
        text: input.text,
        reply_in_reply_to_tweet_id: input.externalId,
      };
    case "linkedin": {
      const urn = linkedInCommentUrn(input.externalId);
      if (!urn) return null;
      return {
        actor: linkedInAuthorUrn(input.externalAccountId),
        object: urn,
        target_urn: urn,
        message: { text: input.text },
      };
    }
    case "facebook":
      return { message: input.text, object_id: input.externalId };
    case "instagram":
      return { message: input.text, ig_media_id: input.externalId };
    case "youtube":
      return {
        videoId: input.externalId,
        channelId: input.externalAccountId,
        textOriginal: input.text,
      };
    case "tiktok":
      return null;
  }
}

/** Comment tool for a provider, or `null` when Composio cannot post one. */
export function socialPostFirstCommentTool(
  provider: SocialPostProvider,
): { toolkitSlug: string; toolSlug: string } | null {
  if (provider === "tiktok") return null;
  return FIRST_COMMENT_TOOLS[provider];
}

/**
 * Posts the stored first comment after the post exists. Callers must not treat
 * a refusal here as an unpublished post.
 */
export async function publishSocialPostFirstComment(
  input: PublishSocialPostFirstCommentInput,
): Promise<"sent" | "manual" | "unknown"> {
  const tool = socialPostFirstCommentTool(input.provider);
  const limit = socialPostFirstCommentLimit(
    input.provider,
    input.subscriptionType,
  );
  const text = input.text.trim();
  if (
    !tool ||
    limit === null ||
    text.length === 0 ||
    socialPostTextLength(input.provider, text) > limit
  ) {
    return "manual";
  }
  if (isEvalSocialAccount(input.connectedAccountId)) return "sent";
  const label = socialPostProviderLabel(input.provider);
  const accountId = getZernioAccountId(input.connectedAccountId);
  if (accountId) {
    try {
      const receipt = await zernioRequest("/comments", {
        method: "POST",
        signal: input.signal,
        idempotencyKey: `first-comment:${accountId}:${input.externalId}`,
        body: { accountId, postId: input.externalId, text },
      });
      const result = createdComment.safeParse(receipt);
      return result.success && result.data.platform === input.provider
        ? "sent"
        : "unknown";
    } catch (error) {
      if (
        error instanceof ZernioApiError &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 409
      )
        throw error;
      throw new ComposioPublishOutcomeUnknownError(label);
    }
  }
  const args = commentArguments({ ...input, text });
  if (!args) return "manual";
  const sessionId = await createComposioToolSession({
    toolkitSlug: tool.toolkitSlug,
    connectedAccountId: input.connectedAccountId,
    executorUserId: input.executorUserId,
    toolSlugs: [tool.toolSlug],
    context: `create Project ${label} first-comment session`,
    signal: input.signal,
  });
  try {
    const receipt = await guardSocialCreateOutcome(label, () =>
      executeComposioTool({
        sessionId,
        toolSlug: tool.toolSlug,
        arguments: args,
        context: `publish ${label} first comment`,
        refused: `${label} refused the first comment`,
        signal: input.signal,
      }),
    );
    if (
      !receipt ||
      receipt.successful === false ||
      receipt.error ||
      (Array.isArray(receipt.errors) ? receipt.errors.length : receipt.errors)
    )
      return "unknown";
    return [
      receipt.id,
      receipt.urn,
      receipt.commentId,
      receipt.comment_id,
      receipt.tweet_id,
    ].some(
      (id) =>
        (typeof id === "string" && id.trim() && id !== input.externalId) ||
        (typeof id === "number" &&
          Number.isSafeInteger(id) &&
          id > 0 &&
          String(id) !== input.externalId),
    )
      ? "sent"
      : "unknown";
  } catch (error) {
    const status =
      error instanceof ComposioApiError
        ? (error.providerStatus ?? error.httpStatus)
        : error instanceof ComposioToolError
          ? error.providerStatus
          : null;
    if (status === 408 || status === 409 || (status !== null && status >= 500))
      throw new ComposioPublishOutcomeUnknownError(label);
    throw error;
  } finally {
    await deleteComposioToolSession(
      sessionId,
      `delete Project ${label} first-comment session`,
    ).catch(() => undefined);
  }
}
