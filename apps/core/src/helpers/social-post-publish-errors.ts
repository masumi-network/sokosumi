import type { SocialPostProvider } from "@sokosumi/utils";
import { socialPostProviderLabel } from "@sokosumi/utils";

import { ComposioApiError } from "@/clients/composio.client";
import {
  ComposioPublishOutcomeUnknownError,
  ComposioToolError,
} from "@/clients/social-post-providers/tools";
import { SocialPostMediaError } from "@/helpers/social-post-media";

const SUMMARY_LIMIT = 300;
const UNKNOWN_SUMMARY = "Unexpected error while publishing";

export class SocialPostTextLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SocialPostTextLimitError";
  }
}

export interface PublishErrorClassification {
  /** Short machine kind stored on the attempt row. */
  kind: string;
  /** Whether a retry within the window may succeed. */
  transient: boolean;
  /** Human-readable, non-secret summary for `lastError`. */
  summary: string;
}

/**
 * A network's monthly cap on our app's posting (X's pay-per-use spend cap):
 * our account's limit, never the owner's, and it lifts when we raise it or
 * the month turns.
 */
const PLATFORM_PAUSE = /spend.?cap|usage.?cap|UsageCapExceeded/i;

/** What `lastError` says while a network pauses our posting: our words, no cap. */
export function platformPausedSummary(provider: SocialPostProvider): string {
  return `${socialPostProviderLabel(provider)} paused our posting for now. We try again every hour.`;
}

export const PLATFORM_PAUSED = "platform_paused";

/**
 * YouTube's daily upload quota of our shared Google project: it resets at
 * midnight Pacific time, so a post waits for the reset instead of failing.
 * Only the Data API's `quotaExceeded` reason or a per-day / Video Uploads
 * metric counts; Google's per-minute 429s keep the short retries.
 */
function isYouTubeDailyQuota(text: string): boolean {
  if (/per.?minute/i.test(text)) return false;
  return (
    /\bquotaExceeded\b/.test(text) ||
    (/quota exceeded/i.test(text) && /per day|video uploads/i.test(text))
  );
}

export const DAILY_QUOTA_KIND = "daily_quota";
export const YOUTUBE_QUOTA_TIME_ZONE = "America/Los_Angeles";

/** What `lastError` says on a due post held while its CMO plan is unpaid. */
export const CMO_PLAN_PAUSED_HOLD = "Paused until your CMO plan is paid.";

/** What `lastError` says while a post waits for YouTube's daily reset. */
export const YOUTUBE_DAILY_LIMIT_SUMMARY =
  "YouTube's daily upload limit is reached; this goes out after it resets.";

function dailyQuota(
  provider: SocialPostProvider,
  text: string,
): PublishErrorClassification | null {
  if (provider !== "youtube" || !isYouTubeDailyQuota(text)) return null;
  return {
    kind: DAILY_QUOTA_KIND,
    transient: true,
    summary: YOUTUBE_DAILY_LIMIT_SUMMARY,
  };
}

/**
 * Composio's words for a connected account that no longer exists, expired or
 * was switched off: the account is gone on its side whatever status we store,
 * and only a new sign-in brings it back.
 */
const CONNECTION_GONE =
  /no active connection found|connected[ _]?account(?:[ _]?(?:not[ _]?found|expired|disabled)|\b.{0,60}?\b(?:not found|does not exist|expired|disabled|inactive|not active))/i;

export const CONNECTION_GONE_KIND = "connection_gone";

/** What `lastError` says while a post waits for its account's new sign-in. */
export function connectionGoneSummary(provider: SocialPostProvider): string {
  return `${socialPostProviderLabel(provider)} needs reconnecting in Channels. This post goes out after you reconnect.`;
}

/** Whether Composio answered that the connected account behind a call is gone. */
export function isConnectionGone(error: unknown): boolean {
  if (
    !(error instanceof ComposioApiError || error instanceof ComposioToolError)
  ) {
    return false;
  }
  return CONNECTION_GONE.test(
    `${error.message} ${error.providerMessage ?? ""}`,
  );
}

function connectionGone(
  provider: SocialPostProvider,
): PublishErrorClassification {
  return {
    kind: CONNECTION_GONE_KIND,
    transient: false,
    summary: connectionGoneSummary(provider),
  };
}

function summarize(value: string | null | undefined): string {
  const flat = (value ?? "").replace(/\s+/g, " ").trim();
  return flat ? flat.slice(0, SUMMARY_LIMIT) : UNKNOWN_SUMMARY;
}

function isXImageRejection(message: string): boolean {
  return (
    message.startsWith("X could not upload the image") &&
    [
      "The image type was rejected. Try a JPEG or PNG image.",
      "The image file is too large. Use an image under 5 MB.",
      "The image upload request has invalid parameters. Try again or use a different image.",
      "The image file is invalid or damaged. Try a different image.",
      "The image file is missing. Attach it again.",
    ].some((reason) => message.endsWith(`: ${reason}`))
  );
}

function classifyApiError(
  error: ComposioApiError,
  provider: SocialPostProvider,
): PublishErrorClassification {
  const text = error.providerMessage
    ? `${error.message}: ${error.providerMessage}`
    : error.message;
  if (PLATFORM_PAUSE.test(text)) {
    return {
      kind: PLATFORM_PAUSED,
      transient: true,
      summary: platformPausedSummary(provider),
    };
  }
  if (isConnectionGone(error)) return connectionGone(provider);
  const quota = dailyQuota(provider, text);
  if (quota) return quota;
  const summary = summarize(text);
  const status = error.providerStatus ?? error.httpStatus;
  const imageMessage = error.message.startsWith("X could not upload the image")
    ? error.message
    : "";
  if (status === 429 || /rate.?limit/i.test(imageMessage)) {
    return { kind: "rate_limited", transient: true, summary };
  }
  if (
    status === 401 ||
    (status === 403 && !isXImageRejection(error.message)) ||
    /unauthori[sz]ed|missing permission/i.test(imageMessage)
  ) {
    return { kind: "unauthorized", transient: false, summary };
  }
  if (/timed out|timeout/i.test(imageMessage)) {
    return { kind: "timeout", transient: true, summary };
  }
  if (status >= 500 || /temporarily/i.test(imageMessage)) {
    return {
      kind: /timed out|timeout/i.test(error.message)
        ? "timeout"
        : "provider_unavailable",
      transient: true,
      summary,
    };
  }
  return { kind: "rejected", transient: false, summary };
}

function classifyToolError(
  error: ComposioToolError,
  provider: SocialPostProvider,
): PublishErrorClassification {
  const providerMessage = error.providerMessage ?? "";
  const status = error.providerStatus;
  if (PLATFORM_PAUSE.test(`${providerMessage} ${error.message}`)) {
    return {
      kind: PLATFORM_PAUSED,
      transient: true,
      summary: platformPausedSummary(provider),
    };
  }
  if (isConnectionGone(error)) return connectionGone(provider);
  const quota = dailyQuota(provider, `${error.message} ${providerMessage}`);
  if (quota) return quota;
  const label = socialPostProviderLabel(provider);
  const summary = summarize(
    provider === "x" && error.message.startsWith("X could not upload the image")
      ? error.message
      : providerMessage
        ? `${label} rejected the post${status ? ` (${status})` : ""}: ${providerMessage}`
        : error.message,
  );
  const isXMediaStep = provider === "x" && /media|upload/i.test(error.message);
  if (
    status === 401 ||
    (status === 403 &&
      ((isXMediaStep && !isXImageRejection(error.message)) ||
        /permission|scope|forbidden|unauthori[sz]ed/i.test(providerMessage))) ||
    (isXMediaStep && /\b40[13]\b/.test(providerMessage)) ||
    /unauthori[sz]ed|expired.?token|token.*expired|missing.?permission|missing.?scope/i.test(
      providerMessage,
    )
  ) {
    return { kind: "unauthorized", transient: false, summary };
  }
  if (status === 429 || /rate.?limit|\b429\b/i.test(providerMessage)) {
    return { kind: "rate_limited", transient: true, summary };
  }
  if (/time.?out|timed out/i.test(providerMessage)) {
    return { kind: "timeout", transient: true, summary };
  }
  if (status === 503 || /\b503\b|temporarily/i.test(providerMessage)) {
    return { kind: "provider_unavailable", transient: true, summary };
  }
  return { kind: "rejected", transient: false, summary };
}

/**
 * Whether a publish failure means the account's own login expired or lost
 * permissions, so its connection should be flagged for reconnect.
 */
export function shouldRequestReauthorization(
  error: unknown,
  classified: PublishErrorClassification,
): boolean {
  if (classified.kind === CONNECTION_GONE_KIND) return true;
  // Only provider refusals: a ComposioApiError 401/403 can be our own API key or a platform outage.
  return (
    classified.kind === "unauthorized" && error instanceof ComposioToolError
  );
}

/**
 * Maps a publish failure to a retry decision. Unknown errors count as
 * transient so a bug does not burn a post on its first try; the attempt cap
 * still bounds them.
 */
export function classifyPublishError(
  error: unknown,
  provider: SocialPostProvider,
): PublishErrorClassification {
  if (error instanceof SocialPostTextLimitError) {
    return { kind: "text_limit", transient: false, summary: error.message };
  }
  if (error instanceof ComposioPublishOutcomeUnknownError) {
    return { kind: "unknown", transient: false, summary: error.message };
  }
  if (error instanceof ComposioApiError)
    return classifyApiError(error, provider);
  if (error instanceof ComposioToolError)
    return classifyToolError(error, provider);
  if (error instanceof SocialPostMediaError) {
    return { kind: error.kind, transient: false, summary: error.message };
  }
  return {
    kind: "unknown",
    transient: true,
    summary: summarize(error instanceof Error ? error.message : null),
  };
}
