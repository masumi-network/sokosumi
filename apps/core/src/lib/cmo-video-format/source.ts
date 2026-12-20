import { ssrfSafeFetch } from "@sokosumi/net";
import { z } from "zod";

export const MAX_REFERENCE_VIDEO_BYTES = 50 * 1024 * 1024;
const LOOKUP_MAX_BYTES = 1024 * 1024;
const LOOKUP_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

/** A failure whose message an admin can read as is. */
export class ReferenceVideoError extends Error {}

export interface XStatusLink {
  user: string;
  statusId: string;
  /** The link every spelling of the post shares, so duplicates collapse. */
  canonicalUrl: string;
}

/** Reads an X post link (x.com or twitter.com), or null for any other link. */
export function parseXStatusLink(raw: string): XStatusLink | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!X_HOSTS.has(url.hostname.toLowerCase())) return null;
  const match = url.pathname.match(
    /^\/(?:i\/web|i|([A-Za-z0-9_]{1,15}))\/status(?:es)?\/(\d{1,25})(?:\/|$)/,
  );
  if (!match?.[2]) return null;
  const user = match[1] ?? "i";
  return {
    user,
    statusId: match[2],
    canonicalUrl: `https://x.com/${user}/status/${match[2]}`,
  };
}

const fxTweetSchema = z.object({
  tweet: z.object({
    media: z
      .object({
        videos: z.array(z.object({ url: z.url() })).optional(),
      })
      .nullish(),
  }),
});

async function resolveXVideoUrl(link: XStatusLink): Promise<string> {
  let body: unknown;
  try {
    const response = await ssrfSafeFetch(
      `https://api.fxtwitter.com/${link.user}/status/${link.statusId}`,
      {
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
        maxResponseBytes: LOOKUP_MAX_BYTES,
      },
    );
    if (response.status === 404)
      throw new ReferenceVideoError("That X post was not found.");
    if (!response.ok)
      throw new ReferenceVideoError(
        `Could not read the X post (${response.status}).`,
      );
    body = await response.json();
  } catch (error) {
    if (error instanceof ReferenceVideoError) throw error;
    throw new ReferenceVideoError("Could not read the X post.", {
      cause: error,
    });
  }
  const parsed = fxTweetSchema.safeParse(body);
  const video = parsed.success ? parsed.data.tweet.media?.videos?.[0] : null;
  if (!video) throw new ReferenceVideoError("That X post has no video.");
  return video.url;
}

async function downloadMp4(url: string): Promise<Buffer> {
  try {
    const response = await ssrfSafeFetch(url, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      maxResponseBytes: MAX_REFERENCE_VIDEO_BYTES,
    });
    if (!response.ok)
      throw new ReferenceVideoError(
        `The video download failed (${response.status}).`,
      );
    return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof ReferenceVideoError) throw error;
    throw new ReferenceVideoError(
      "The video download failed or is larger than 50 MB.",
      { cause: error },
    );
  }
}

/** Downloads the MP4 behind a stored source link. */
export async function downloadReferenceVideo(
  sourceUrl: string,
): Promise<Buffer> {
  const link = parseXStatusLink(sourceUrl);
  if (!link) throw new ReferenceVideoError("Only X links for now.");
  return downloadMp4(await resolveXVideoUrl(link));
}
