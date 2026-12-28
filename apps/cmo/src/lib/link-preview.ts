import type { Metadata } from "next";

/** The share card cmo.xyz uses, so a link into the app looks the same. */
export const SHARE_IMAGE = {
  url: "https://www.cmo.xyz/assets/og-image.png?v=4",
  width: 1200,
  height: 630,
  alt: "Meet Cuso, your AI CMO.",
} as const;

export const SHARE_TITLE =
  "CMO.XYZ | Your AI CMO. Marketing for busy founders.";
export const SHARE_DESCRIPTION =
  "Meet Cuso, your AI Chief Marketing Officer. Drop your website and Cuso plans, creates, publishes, and improves your marketing every week.";

/** Open Graph and X card tags for a page, with the CMO.XYZ share image. */
export function shareMetadata(
  title: string = SHARE_TITLE,
  description: string = SHARE_DESCRIPTION,
): Pick<Metadata, "openGraph" | "twitter"> {
  return {
    openGraph: {
      type: "website",
      siteName: "CMO.XYZ",
      title,
      description,
      images: [SHARE_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [SHARE_IMAGE.url],
    },
  };
}

/**
 * Apps that fetch a link to draw its preview card: iMessage sends
 * facebookexternalhit with Twitterbot, the rest name themselves.
 */
const LINK_PREVIEW_BOT =
  /facebookexternalhit|facebot|twitterbot|slackbot|linkedinbot|whatsapp|telegrambot|discordbot|skypeuripreview|redditbot|pinterest|embedly|iframely|vkshare|bluesky|mastodon|applebot/i;

export function isLinkPreviewBot(userAgent: string | null): boolean {
  return Boolean(userAgent && LINK_PREVIEW_BOT.test(userAgent));
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
}

/**
 * What a preview bot gets for a page that needs sign in. Sent on to sign in
 * it landed on Sokosumi's sign-in page and drew that, with no picture, for
 * every link into the app.
 */
export function linkPreviewPage(url: string): string {
  const tags = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="CMO.XYZ" />`,
    `<meta property="og:title" content="${escapeAttribute(SHARE_TITLE)}" />`,
    `<meta property="og:description" content="${escapeAttribute(SHARE_DESCRIPTION)}" />`,
    `<meta property="og:url" content="${escapeAttribute(url)}" />`,
    `<meta property="og:image" content="${SHARE_IMAGE.url}" />`,
    `<meta property="og:image:width" content="${SHARE_IMAGE.width}" />`,
    `<meta property="og:image:height" content="${SHARE_IMAGE.height}" />`,
    `<meta property="og:image:alt" content="${escapeAttribute(SHARE_IMAGE.alt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeAttribute(SHARE_TITLE)}" />`,
    `<meta name="twitter:description" content="${escapeAttribute(SHARE_DESCRIPTION)}" />`,
    `<meta name="twitter:image" content="${SHARE_IMAGE.url}" />`,
  ];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>${escapeAttribute(SHARE_TITLE)}</title><meta name="description" content="${escapeAttribute(SHARE_DESCRIPTION)}" /><meta name="robots" content="noindex, nofollow" />${tags.join("")}</head><body><a href="https://www.cmo.xyz/">CMO.XYZ</a></body></html>`;
}
