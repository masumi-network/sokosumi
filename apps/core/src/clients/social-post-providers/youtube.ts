import { socialPostProviderLabel, splitYouTubePostText } from "@sokosumi/utils";

import { deleteComposioToolSession } from "@/clients/composio.client";
import { socialPostPublishedUrl } from "@/clients/social-post-providers/published-url";
import {
  ComposioPublishOutcomeUnknownError,
  ComposioToolError,
  createComposioToolSession,
  executeComposioTool,
  guardSocialCreateOutcome,
  stageSocialPublishFile,
} from "@/clients/social-post-providers/tools";
import type {
  SocialPostPublishContext,
  SocialPostPublishResult,
} from "@/clients/social-post-providers/types";
import { downloadSocialPostMedia } from "@/helpers/social-post-media";

const YOUTUBE_UPLOAD_TOOL_SLUG = "YOUTUBE_UPLOAD_VIDEO";
/** Lists the channel's uploads playlist: 1 quota unit a page. */
const YOUTUBE_LIST_UPLOADS_TOOL_SLUG = "YOUTUBE_LIST_CHANNEL_VIDEOS";
/** Slack for clock skew between our attempt start and YouTube's upload time. */
const UPLOAD_MATCH_SLACK_MS = 2 * 60_000;
/** People & Blogs; YouTube requires a category id. */
const YOUTUBE_DEFAULT_CATEGORY_ID = "22";

function videoIdOf(data: Record<string, unknown> | null): string | null {
  const candidates = [data?.id, data?.videoId, data?.video_id];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate) return candidate;
  }
  return null;
}

function uploadMetadata(text: string): { title: string; description: string } {
  const { title, description } = splitYouTubePostText(text);
  return { title: title || "Untitled", description };
}

/** The title an upload of this post text gets on YouTube. */
export function youTubeUploadTitle(text: string): string {
  return uploadMetadata(text).title;
}

/**
 * Finds the video an unconfirmed upload of this post made, in the channel's
 * uploads since `since`, by the exact title it was uploaded with (the post
 * may have been edited since). Null when none is there. Read
 * errors throw, so the caller never uploads again on a failed check.
 */
export async function findYouTubeUpload(
  context: SocialPostPublishContext,
  since: Date,
  title: string,
): Promise<SocialPostPublishResult | null> {
  const sessionId = await createComposioToolSession({
    toolkitSlug: "youtube",
    connectedAccountId: context.connectedAccountId,
    executorUserId: context.executorUserId,
    toolSlugs: [YOUTUBE_LIST_UPLOADS_TOOL_SLUG],
    context: "create Project YouTube upload check session",
    signal: context.signal,
  });
  try {
    const listed = await executeComposioTool({
      sessionId,
      toolSlug: YOUTUBE_LIST_UPLOADS_TOOL_SLUG,
      arguments: {
        channelId: context.externalAccountId,
        part: "snippet,contentDetails",
        maxResults: 50,
      },
      context: "list YouTube uploads",
      refused: "YouTube refused the uploads list",
      signal: context.signal,
    });
    if (!Array.isArray(listed?.items))
      throw new ComposioToolError({
        message: "YouTube returned no uploads list",
      });
    const after = since.getTime() - UPLOAD_MATCH_SLACK_MS;
    for (const item of listed.items as unknown[]) {
      const snippet = (item as { snippet?: Record<string, unknown> } | null)
        ?.snippet;
      const resource = snippet?.resourceId as { videoId?: unknown } | undefined;
      const videoId =
        typeof resource?.videoId === "string" ? resource.videoId : null;
      const addedAt =
        typeof snippet?.publishedAt === "string"
          ? Date.parse(snippet.publishedAt)
          : Number.NaN;
      const sameTitle =
        typeof snippet?.title === "string" &&
        snippet.title.trim() === title.trim();
      if (!videoId || !sameTitle || !(addedAt >= after)) continue;
      return {
        externalId: videoId,
        publishedUrl: socialPostPublishedUrl(
          "youtube",
          context.externalHandle,
          videoId,
        ),
        providerOutcome: "public, found after an unconfirmed upload",
        toolSlug: YOUTUBE_LIST_UPLOADS_TOOL_SLUG,
      };
    }
    return null;
  } finally {
    await deleteComposioToolSession(
      sessionId,
      "delete Project YouTube upload check session",
    );
  }
}

/**
 * Uploads the single attached video through a staged file and publishes it
 * public with metadata derived from the post text.
 */
export async function publishYouTubeVideo(
  context: SocialPostPublishContext,
): Promise<SocialPostPublishResult> {
  const label = socialPostProviderLabel("youtube");
  const sessionId = await createComposioToolSession({
    toolkitSlug: "youtube",
    connectedAccountId: context.connectedAccountId,
    executorUserId: context.executorUserId,
    toolSlugs: [YOUTUBE_UPLOAD_TOOL_SLUG],
    context: "create Project YouTube publish session",
    signal: context.signal,
  });
  try {
    const downloaded = await downloadSocialPostMedia(
      "youtube",
      context.media,
      context.signal,
    );
    const video = downloaded[0];
    if (!video) {
      throw new ComposioToolError({ message: "YouTube requires a video" });
    }
    const s3key = await stageSocialPublishFile({
      toolkitSlug: "youtube",
      toolSlug: YOUTUBE_UPLOAD_TOOL_SLUG,
      file: video,
      signal: context.signal,
    });
    const { title, description } = uploadMetadata(context.text);
    const uploaded = await guardSocialCreateOutcome(label, () =>
      executeComposioTool({
        sessionId,
        toolSlug: YOUTUBE_UPLOAD_TOOL_SLUG,
        arguments: {
          title,
          description,
          tags: [],
          categoryId: YOUTUBE_DEFAULT_CATEGORY_ID,
          privacyStatus: "public",
          videoFilePath: {
            name: video.name,
            mimetype: video.mimeType,
            s3key,
          },
        },
        context: "upload YouTube video",
        refused: "YouTube refused the upload",
        timeoutMs: 180_000,
        signal: context.signal,
      }),
    );
    const externalId = videoIdOf(uploaded);
    if (!externalId) throw new ComposioPublishOutcomeUnknownError(label);
    return {
      externalId,
      publishedUrl: socialPostPublishedUrl(
        "youtube",
        context.externalHandle,
        externalId,
      ),
      providerOutcome: "public",
      toolSlug: YOUTUBE_UPLOAD_TOOL_SLUG,
    };
  } finally {
    await deleteComposioToolSession(
      sessionId,
      "delete Project YouTube publish session",
    );
  }
}
