import { z } from "@hono/zod-openapi";
import {
  type SocialPostProvider,
  socialPostProviderLabel,
} from "@sokosumi/utils";

import {
  ComposioApiError,
  deleteComposioToolSession,
  projectComposioFetch,
  projectComposioResponse,
  record,
} from "@/clients/composio.client";
import { facebookInsightShareCount } from "@/clients/social-post-providers/facebook-shares";
import { zernioPostMetrics } from "@/clients/social-post-providers/statistics";
import {
  ComposioToolError,
  createComposioToolSession,
  executeComposioTool,
} from "@/clients/social-post-providers/tools";
import { getZernioAccountId, zernioRequest } from "@/clients/zernio.client";
import {
  EVAL_ACCOUNT_FOLLOWERS,
  isEvalSocialAccount,
} from "@/lib/evals/eval-social-account";
import type {
  SocialAccountMetric,
  SocialAccountPostMedia,
} from "@/schemas/social-account-statistics.schema";
import type { SocialPostMetrics } from "@/schemas/social-post-statistics.schema";

export interface XIncrementalSyncPlan {
  /** Highest stored numeric X post ID; only newer posts are fetched from the timeline. */
  sinceId: string;
  /** Stored post IDs due for age-decayed single-pass metric refresh. */
  refreshIds: string[];
}

export interface SocialAccountStatisticsContext {
  provider: SocialPostProvider;
  connectedAccountId: string;
  executorUserId: string;
  externalAccountId: string;
  externalHandle: string | null;
  cursor: string | null;
  includeProfile: boolean;
  xIncrementalSync?: XIncrementalSyncPlan;
  signal?: AbortSignal;
}
interface AccountPost {
  externalId: string;
  text: string;
  contentType: "text" | "image" | "video" | "carousel" | "link" | "unknown";
  postKind: "post" | "reply" | "quote" | "repost" | "unknown";
  media: SocialAccountPostMedia[];
  publishedAt: string | null;
  url: string | null;
  metrics: SocialPostMetrics;
  additionalMetrics: SocialAccountMetric[];
}
interface AccountPage {
  accountMetrics: SocialAccountMetric[] | null;
  subscriptionType: string | null;
  accountError: string | null;
  posts: AccountPost[];
  nextCursor: string | null;
  historyError: string | null;
  metricWarning: string | null;
}
type ReadTool = (
  slug: string,
  args: Record<string, unknown>,
) => Promise<Record<string, unknown> | null>;

const YOUTUBE_QUOTA_ERROR =
  "YouTube API quota is exhausted. Daily quota resets at midnight Pacific Time. Try syncing after the reset, or ask the administrator to review the connector's Google API quota.";

function isYouTubeQuotaError(error: unknown): boolean {
  return (
    error instanceof ComposioToolError &&
    /quotaExceeded|exceeded.{0,150}quota/i.test(error.providerMessage ?? "")
  );
}

/** Tool errors keep more than a user should read. */
const PROVIDER_MESSAGE_SHOWN_LIMIT = 300;

function statisticsFailureMessage(error: unknown, fallback: string): string {
  if (error instanceof ComposioToolError && error.providerMessage) {
    return `${fallback} ${error.providerMessage.slice(0, PROVIDER_MESSAGE_SHOWN_LIMIT)}`;
  }
  if (error instanceof ComposioApiError) {
    return `${fallback} Connector request failed (HTTP ${error.httpStatus}).`;
  }
  return fallback;
}

// Exact slugs/inputs verified in Composio's official embedded toolkit schemas.
const TOOLS = {
  x: ["TWITTER_USER_LOOKUP_ME"],
  instagram: [
    "INSTAGRAM_GET_USER_INFO",
    "INSTAGRAM_GET_USER_INSIGHTS",
    "INSTAGRAM_GET_IG_USER_MEDIA",
    "INSTAGRAM_GET_IG_MEDIA_INSIGHTS",
  ],
  facebook: [
    "FACEBOOK_GET_PAGE_DETAILS",
    "FACEBOOK_GET_PAGE_INSIGHTS",
    "FACEBOOK_GET_POST_INSIGHTS",
  ],
  youtube: [
    "YOUTUBE_LIST_CHANNELS",
    "YOUTUBE_QUERY_ANALYTICS",
    "YOUTUBE_LIST_CHANNEL_VIDEOS",
    "YOUTUBE_GET_VIDEO_DETAILS_BATCH",
  ],
  tiktok: [
    "TIKTOK_GET_USER_STATS",
    "TIKTOK_LIST_VIDEOS",
    "TIKTOK_QUERY_VIDEOS",
  ],
  linkedin: ["LINKEDIN_GET_MY_INFO"],
};
// Current version in Meta’s official facebook-python-business-sdk/apiconfig.py.
const FACEBOOK_GRAPH_VERSION = "v26.0";

function number(value: unknown): number | null {
  const parsed =
    typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)
      ? Number(value)
      : value;
  return typeof parsed === "number" &&
    Number.isFinite(parsed) &&
    Math.abs(parsed) <= Number.MAX_SAFE_INTEGER
    ? parsed
    : null;
}
function counter(value: unknown): number | null {
  const parsed = number(value);
  return parsed !== null && Number.isSafeInteger(parsed) && parsed >= 0
    ? parsed
    : null;
}
function metrics(): SocialPostMetrics {
  return {
    views: null,
    impressions: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
  };
}
function metric(
  key: string,
  value: unknown,
  period: string | null = "lifetime",
  unit: string | null = "count",
): SocialAccountMetric {
  return { key, value: number(value), period, unit };
}
function counts(
  data: Record<string, unknown> | null,
  keys: string[],
): SocialAccountMetric[] {
  return keys.map((key) => metric(key, counter(data?.[key])));
}
function string(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
function cursor(value: unknown): string | null {
  const parsed = string(value);
  // Tokens are data, never a URL or query. Provider tokens use URL-safe/base64 alphabets.
  return parsed &&
    parsed.length <= 9000 &&
    /^[A-Za-z0-9_=.~+\/-]+$/.test(parsed)
    ? parsed
    : null;
}
function date(value: unknown): string | null {
  // Graph dates can use +0000; normalize that offset before ISO validation.
  if (typeof value === "string")
    value = value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  if (
    typeof value !== "string" ||
    !z.iso.datetime({ offset: true }).safeParse(value).success
  )
    return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}
function epoch(value: unknown): string | null {
  const parsed = counter(value);
  if (parsed === null) return null;
  const result = new Date(parsed * 1000);
  return Number.isFinite(result.getTime()) ? result.toISOString() : null;
}
function url(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    return ["https:", "http:"].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      ![...parsed.searchParams.keys()].some((key) =>
        /^(access_token|refresh_token|authorization|api_key)$/i.test(key),
      )
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}
function objects(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value
        .map(record)
        .filter((item): item is Record<string, unknown> => item !== null)
    : [];
}
function previewMedia(
  kind: SocialAccountPostMedia["kind"],
  source: unknown,
  thumbnail: unknown = null,
): SocialAccountPostMedia[] {
  const mediaUrl = url(source) ?? url(thumbnail);
  return mediaUrl
    ? [{ kind, url: mediaUrl, thumbnailUrl: url(thumbnail) }]
    : [];
}

function inferredContentType(entry: AccountPost): AccountPost["contentType"] {
  if (entry.media.length > 1) return "carousel";
  if (entry.media.some((item) => item.kind === "video" || item.kind === "gif"))
    return "video";
  if (entry.media.length) return "image";
  return /https?:\/\/\S+/i.test(entry.text) ? "link" : "text";
}

function instagramMedia(
  item: Record<string, unknown>,
): SocialAccountPostMedia[] {
  const children = objects(record(item.children)?.data);
  const items = children.length ? children : [item];
  return items
    .flatMap((child) =>
      previewMedia(
        child.media_type === "VIDEO" ? "video" : "image",
        child.media_url,
        child.thumbnail_url,
      ),
    )
    .slice(0, 20);
}

function facebookMedia(
  item: Record<string, unknown>,
): SocialAccountPostMedia[] {
  return objects(record(item.attachments)?.data)
    .flatMap((attachment) => {
      const children = objects(record(attachment.subattachments)?.data);
      return (children.length ? children : [attachment]).flatMap((child) => {
        const media = record(child.media);
        return previewMedia(
          typeof child.type === "string" && child.type.includes("video")
            ? "video"
            : "image",
          media?.source ?? record(media?.image)?.src,
          record(media?.image)?.src,
        );
      });
    })
    .slice(0, 20);
}

function xMedia(item: Record<string, unknown>, data: Record<string, unknown>) {
  const keys = record(item.attachments)?.media_keys;
  if (!Array.isArray(keys)) return [];
  const expanded = objects(record(data.includes)?.media);
  return keys
    .flatMap((key) => {
      const media = expanded.find((candidate) => candidate.media_key === key);
      if (!media) return [];
      const kind =
        media.type === "video"
          ? "video"
          : media.type === "animated_gif"
            ? "gif"
            : "image";
      const variant = objects(media.variants)
        .filter((candidate) => candidate.content_type === "video/mp4")
        .sort(
          (left, right) =>
            (counter(right.bit_rate) ?? 0) - (counter(left.bit_rate) ?? 0),
        )[0];
      return previewMedia(
        kind,
        variant?.url ?? media.url,
        media.preview_image_url,
      );
    })
    .slice(0, 20);
}

function xPostKind(
  item: Record<string, unknown>,
  accountId: string,
): AccountPost["postKind"] {
  const references = objects(item.referenced_tweets ?? item.referenced_posts);
  if (
    references.some(
      (reference) =>
        reference.type === "retweeted" || reference.type === "reposted",
    )
  )
    return "repost";
  if (references.some((reference) => reference.type === "replied_to"))
    return item.in_reply_to_user_id === accountId ? "post" : "reply";
  if (references.some((reference) => reference.type === "quoted"))
    return "quote";
  return "post";
}

function post(
  item: Record<string, unknown>,
  text: unknown,
  publishedAt: string | null,
  link: unknown,
): AccountPost | null {
  const id = string(item.id);
  return id && id.length <= 500
    ? {
        externalId: id,
        text: typeof text === "string" ? text : "",
        contentType: "unknown",
        postKind: "post",
        media: [],
        publishedAt,
        url: url(link),
        metrics: metrics(),
        additionalMetrics: [],
      }
    : null;
}
function requiredList(
  data: Record<string, unknown> | null,
  key: string,
  max = 100,
): Record<string, unknown>[] {
  if (!Array.isArray(data?.[key]))
    throw new TypeError("Invalid statistics response");
  return objects(data[key]).slice(0, max);
}

function isXRepost(item: Record<string, unknown>): boolean {
  return objects(item.referenced_tweets).some(
    (ref) => string(ref.type) === "retweeted",
  );
}

function xShareCount(count: Record<string, unknown> | null): number | null {
  return counter(
    count?.organic_repost_count ?? count?.repost_count ?? count?.retweet_count,
  );
}
function insights(data: Record<string, unknown> | null): SocialAccountMetric[] {
  const result: SocialAccountMetric[] = [];
  for (const item of requiredList(data, "data")) {
    const name = string(item.name);
    if (!name || name.length > 100) continue;
    const total = record(item.total_value);
    if (total)
      result.push(metric(name, total.value, string(item.period), "count"));
    else
      for (const itemValue of objects(item.values)) {
        const end = date(itemValue.end_time);
        result.push(
          metric(
            name,
            itemValue.value,
            end
              ? `${string(item.period) ?? "day"}:${end}`
              : string(item.period),
            "count",
          ),
        );
      }
  }
  return result.slice(0, 80);
}

function windowInsights(
  data: Record<string, unknown> | null,
): SocialAccountMetric[] {
  return requiredList(data, "data").flatMap((item) => {
    const name = string(item.name);
    if (!name || name.length > 100) return [];
    const values = objects(item.values).map((value) => number(value.value));
    const sum =
      values.length && values.every((value) => value !== null)
        ? values.reduce<number>((total, value) => total + (value ?? 0), 0)
        : null;
    return [metric(name, sum, "sum_daily_last_28_days")];
  });
}

/** Fixed read-only native endpoints where toolkit inputs cannot paginate. No caller endpoint/header is accepted.
 * https://docs.composio.dev/reference/api-reference/tools/postToolsExecuteProxy
 */
class ProxyDomainMismatchError extends TypeError {}
class XOrganicMetricsForbiddenError extends TypeError {}

const X_BACKFILL_WINDOW_DAYS = 90;
const X_DISCOVERY_MAX_RESULTS = 100;
const X_DISCOVERY_MAX_PAGES = 5;
const X_BATCH_LOOKUP_MAX_IDS = 100;
const X_TIMELINE_FIELDS =
  "created_at,public_metrics,note_post,referenced_tweets,attachments,author_id,in_reply_to_user_id";
const X_BATCH_FIELDS_WITH_ORGANIC =
  "created_at,public_metrics,organic_metrics,note_tweet,referenced_tweets,attachments,author_id,in_reply_to_user_id";
const X_BATCH_FIELDS_PUBLIC_ONLY =
  "created_at,public_metrics,note_tweet,referenced_tweets,attachments,author_id,in_reply_to_user_id";

async function readNativeHistory(
  context: SocialAccountStatisticsContext,
): Promise<Record<string, unknown>> {
  if (
    !/^[0-9]+$/.test(context.externalAccountId) ||
    (context.cursor !== null && cursor(context.cursor) === null)
  )
    throw new TypeError("Invalid statistics account or cursor");
  const isX = context.provider === "x";
  if (!isX && context.provider !== "facebook")
    throw new TypeError("Unsupported native statistics endpoint");
  const endpoint = isX
    ? `https://api.x.com/2/users/${context.externalAccountId}/tweets`
    : `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${context.externalAccountId}/posts`;
  const parameters = isX
    ? [
        { name: "max_results", value: "100", type: "query" },
        {
          name: "start_time",
          value: new Date(
            Date.now() - X_BACKFILL_WINDOW_DAYS * 86_400_000,
          ).toISOString(),
          type: "query",
        },
        {
          name: "post.fields",
          value: X_TIMELINE_FIELDS,
          type: "query",
        },
        {
          name: "expansions",
          value: "attachments.media_keys",
          type: "query",
        },
        {
          name: "media.fields",
          value: "type,url,preview_image_url,variants,public_metrics",
          type: "query",
        },
      ]
    : [
        { name: "limit", value: "10", type: "query" },
        {
          name: "fields",
          value:
            "id,message,created_time,permalink_url,shares,reactions.summary(true),comments.summary(true),is_published,attachments{media,type,subattachments}",
          type: "query",
        },
      ];
  if (context.cursor)
    parameters.push({
      name: isX ? "pagination_token" : "after",
      value: context.cursor,
      type: "query",
    });
  return readNativeJson(
    context,
    endpoint,
    parameters,
    isX
      ? `https://api.twitter.com/2/users/${context.externalAccountId}/tweets`
      : undefined,
  );
}

async function executeNativeJson(
  context: SocialAccountStatisticsContext,
  endpoint: string,
  parameters: { name: string; value: string; type: string }[],
  aliasEndpoint?: string,
): Promise<{
  status: number | undefined;
  data: Record<string, unknown> | null;
}> {
  const request = async (target: string) => {
    const response = await projectComposioFetch(
      "/api/v3.1/tools/execute/proxy",
      {
        method: "POST",
        signal: context.signal,
        jsonBody: {
          connected_account_id: context.connectedAccountId,
          endpoint: target,
          method: "GET",
          parameters,
        },
      },
    );
    if (aliasEndpoint && [400, 403, 422].includes(response.status)) {
      const detail = await response.clone().text();
      if (
        /(same[- ]domain|cross[- ]domain|domain.{0,100}(match|allowed|mismatch)|(?:match|allowed).{0,100}domain)/i.test(
          detail,
        )
      )
        throw new ProxyDomainMismatchError("Proxy toolkit domain mismatch");
    }
    return projectComposioResponse<{ status?: number; data?: unknown }>(
      response,
      "read account published history",
    );
  };
  let result: { status?: number; data?: unknown };
  try {
    result = await request(endpoint);
  } catch (error) {
    context.signal?.throwIfAborted();
    // Composio rejects hosts outside the toolkit's configured domain. Older
    // Twitter auth configs use twitter.com; retry only this fixed trusted alias
    // and only on the proxy's domain-validation rejection, never API failures.
    if (!aliasEndpoint || !(error instanceof ProxyDomainMismatchError))
      throw error;
    result = await request(aliasEndpoint);
  }
  return { status: result.status, data: record(result.data) };
}

async function readNativeJson(
  context: SocialAccountStatisticsContext,
  endpoint: string,
  parameters: { name: string; value: string; type: string }[],
  aliasEndpoint?: string,
): Promise<Record<string, unknown>> {
  const { status, data } = await executeNativeJson(
    context,
    endpoint,
    parameters,
    aliasEndpoint,
  );
  if (
    status !== 200 ||
    !data ||
    data.error ||
    (Array.isArray(data.errors) && data.errors.length > 0)
  )
    throw new TypeError("Account history unavailable");
  return data;
}

function parseXTweet(
  item: Record<string, unknown>,
  data: Record<string, unknown>,
  externalAccountId: string,
): AccountPost | null {
  if (
    item.author_id !== undefined &&
    item.author_id !== externalAccountId &&
    !isXRepost(item)
  )
    return null;
  const entry = post(
    item,
    record(item.note_post)?.text ?? record(item.note_tweet)?.text ?? item.text,
    date(item.created_at),
    `https://x.com/i/status/${string(item.id) ?? ""}`,
  );
  if (!entry) return null;
  entry.postKind = xPostKind(item, externalAccountId);
  entry.media = xMedia(item, data);
  entry.contentType = inferredContentType(entry);
  const count = record(item.public_metrics);
  const organic = record(item.organic_metrics);
  const publicShares = xShareCount(count);
  const organicShares = xShareCount(organic);
  const shares =
    publicShares !== null && organicShares !== null
      ? Math.max(publicShares, organicShares)
      : (organicShares ?? publicShares);
  const clicks = counter(organic?.url_link_clicks);
  entry.metrics = {
    ...metrics(),
    impressions:
      counter(count?.impression_count) ?? counter(organic?.impression_count),
    likes: counter(count?.like_count) ?? counter(organic?.like_count),
    comments: counter(count?.reply_count) ?? counter(organic?.reply_count),
    shares,
    saves: counter(count?.bookmark_count),
    ...(clicks !== null ? { clicks } : {}),
  };
  const mediaKeys = record(item.attachments)?.media_keys;
  const videoViews = Array.isArray(mediaKeys)
    ? objects(record(data.includes)?.media)
        .filter(
          (media) =>
            media.type === "video" && mediaKeys.includes(media.media_key),
        )
        .map((media) => counter(record(media.public_metrics)?.view_count))
    : [];
  if (videoViews.length === 1) entry.metrics.views = videoViews[0];
  entry.additionalMetrics = counts(count, ["quote_count"]);
  return entry;
}

function isXNotFoundError(err: Record<string, unknown>): boolean {
  const title = string(err.title) ?? "";
  const type = string(err.type) ?? "";
  return title === "Not Found Error" || /resource-not-found/i.test(type);
}

function isXOrganicMetricsAuthError(err: Record<string, unknown>): boolean {
  const title = string(err.title) ?? "";
  const type = string(err.type) ?? "";
  const isAuthError =
    title === "Authorization Error" ||
    title === "Forbidden" ||
    /not-authorized/i.test(type);
  if (!isAuthError) return false;
  const contextText = [
    string(err.field),
    string(err.parameter),
    string(err.detail),
    title,
  ]
    .filter(Boolean)
    .join(" ");
  return /organic_metrics/i.test(contextText);
}

async function readXBatchLookupChunk(
  context: SocialAccountStatisticsContext,
  ids: string[],
  includeOrganic: boolean,
): Promise<Record<string, unknown>> {
  const { status, data } = await executeNativeJson(
    context,
    "https://api.x.com/2/tweets",
    [
      { name: "ids", value: ids.join(","), type: "query" },
      {
        name: "tweet.fields",
        value: includeOrganic
          ? X_BATCH_FIELDS_WITH_ORGANIC
          : X_BATCH_FIELDS_PUBLIC_ONLY,
        type: "query",
      },
      {
        name: "expansions",
        value: "attachments.media_keys",
        type: "query",
      },
      {
        name: "media.fields",
        value: "type,url,preview_image_url,variants,public_metrics",
        type: "query",
      },
    ],
    "https://api.twitter.com/2/tweets",
  );
  if (includeOrganic && status === 403) {
    throw new XOrganicMetricsForbiddenError("X organic_metrics forbidden");
  }
  if (status !== 200 || !data || data.error) {
    throw new TypeError("Account history unavailable");
  }
  const errors = Array.isArray(data.errors) ? objects(data.errors) : [];
  if (errors.length === 0) return data;
  if (includeOrganic && errors.some(isXOrganicMetricsAuthError)) {
    throw new XOrganicMetricsForbiddenError("X organic_metrics unauthorized");
  }
  if (errors.every(isXNotFoundError)) {
    return {
      ...data,
      data: Array.isArray(data.data) ? data.data : [],
    };
  }
  if (Array.isArray(data.data) && data.data.length > 0) {
    return data;
  }
  throw new TypeError("Account history unavailable");
}

/**
 * Steady-state X head sync: discovers only new posts via `since_id` (paginated
 * up to 5 pages of 100 so active days never drop tweets) and refreshes due
 * posts in one batched `/2/tweets` lookup (public + organic metrics together,
 * falling back to `public_metrics` only on HTTP 403 or organic Authorization
 * Error, never on deleted-tweet Not Found partial errors).
 */
async function readXIncrementalHistory(
  context: SocialAccountStatisticsContext,
  plan: XIncrementalSyncPlan,
  result: AccountPage,
) {
  if (
    !/^[0-9]+$/.test(context.externalAccountId) ||
    !/^\d{1,19}$/.test(plan.sinceId)
  )
    throw new TypeError("Invalid statistics account or cursor");

  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let nextToken: string | null = null;
  for (let page = 0; page < X_DISCOVERY_MAX_PAGES; page += 1) {
    const parameters: { name: string; value: string; type: string }[] = [
      {
        name: "max_results",
        value: String(X_DISCOVERY_MAX_RESULTS),
        type: "query",
      },
      { name: "since_id", value: plan.sinceId, type: "query" },
      { name: "post.fields", value: X_TIMELINE_FIELDS, type: "query" },
      {
        name: "expansions",
        value: "attachments.media_keys",
        type: "query",
      },
      {
        name: "media.fields",
        value: "type,url,preview_image_url,variants,public_metrics",
        type: "query",
      },
    ];
    if (nextToken) {
      parameters.push({
        name: "pagination_token",
        value: nextToken,
        type: "query",
      });
    }
    const discovery = await readNativeJson(
      context,
      `https://api.x.com/2/users/${context.externalAccountId}/tweets`,
      parameters,
      `https://api.twitter.com/2/users/${context.externalAccountId}/tweets`,
    );
    if (
      discovery.data === undefined &&
      record(discovery.meta)?.result_count === 0
    )
      discovery.data = [];
    const items = requiredList(discovery, "data", X_DISCOVERY_MAX_RESULTS);
    for (const item of items) {
      const entry = parseXTweet(item, discovery, context.externalAccountId);
      if (!entry || seenIds.has(entry.externalId)) continue;
      seenIds.add(entry.externalId);
      result.posts.push(entry);
    }
    const pageNext = cursor(record(discovery.meta)?.next_token);
    if (!pageNext || items.length === 0 || seenCursors.has(pageNext)) break;
    seenCursors.add(pageNext);
    nextToken = pageNext;
  }

  const refreshQueue: string[] = [];
  const queued = new Set<string>();
  for (const id of plan.refreshIds) {
    if (!/^\d{1,19}$/.test(id) || seenIds.has(id) || queued.has(id)) continue;
    queued.add(id);
    refreshQueue.push(id);
  }

  let includeOrganic = true;
  let refreshFailed = false;
  for (
    let start = 0;
    start < refreshQueue.length;
    start += X_BATCH_LOOKUP_MAX_IDS
  ) {
    const chunk = refreshQueue.slice(start, start + X_BATCH_LOOKUP_MAX_IDS);
    let data: Record<string, unknown> | null = null;
    if (includeOrganic) {
      try {
        data = await readXBatchLookupChunk(context, chunk, true);
      } catch (error) {
        context.signal?.throwIfAborted();
        if (error instanceof XOrganicMetricsForbiddenError) {
          includeOrganic = false;
        } else {
          refreshFailed = true;
          continue;
        }
      }
    }
    if (!data) {
      try {
        data = await readXBatchLookupChunk(context, chunk, false);
      } catch {
        context.signal?.throwIfAborted();
        refreshFailed = true;
        continue;
      }
    }
    if (data.data === undefined && record(data.meta)?.result_count === 0)
      data.data = [];
    if (!Array.isArray(data.data)) continue;
    for (const item of requiredList(data, "data", X_BATCH_LOOKUP_MAX_IDS)) {
      const entry = parseXTweet(item, data, context.externalAccountId);
      if (!entry || seenIds.has(entry.externalId)) continue;
      seenIds.add(entry.externalId);
      result.posts.push(entry);
    }
  }
  if (refreshFailed) {
    result.metricWarning =
      "X published posts were imported, but some post insights are unavailable.";
  }
}

/** Public timeline stays usable when organic metrics are denied. */
async function enrichXOrganicReposts(
  context: SocialAccountStatisticsContext,
  posts: AccountPost[],
) {
  const cutoff = Date.now() - 30 * 86_400_000;
  const eligible = posts.filter(
    (entry) =>
      /^\d{1,19}$/.test(entry.externalId) &&
      entry.publishedAt !== null &&
      new Date(entry.publishedAt).getTime() > cutoff,
  );
  if (!eligible.length) return;
  try {
    const data = await readNativeJson(
      context,
      "https://api.x.com/2/tweets",
      [
        {
          name: "ids",
          value: eligible.map((entry) => entry.externalId).join(","),
          type: "query",
        },
        { name: "post.fields", value: "organic_metrics", type: "query" },
      ],
      "https://api.twitter.com/2/tweets",
    );
    for (const item of requiredList(data, "data")) {
      const entry = eligible.find((post) => post.externalId === item.id);
      const counts = record(item.organic_metrics);
      const clicks = counter(counts?.url_link_clicks);
      if (entry && clicks !== null) entry.metrics.clicks = clicks;
      const organic = xShareCount(counts);
      if (
        !entry ||
        organic === null ||
        (entry.metrics.shares !== null && entry.metrics.shares >= organic)
      )
        continue;
      entry.metrics.shares = organic;
    }
  } catch {
    context.signal?.throwIfAborted();
  }
}

async function profile(
  context: SocialAccountStatisticsContext,
  read: ReadTool,
  result: AccountPage,
) {
  switch (context.provider) {
    case "x": {
      const data = await read("TWITTER_USER_LOOKUP_ME", {
        user_fields: ["public_metrics", "subscription_type"],
      });
      if (data?.id !== context.externalAccountId)
        throw new TypeError("Connected identity mismatch");
      result.subscriptionType = string(data.subscription_type);
      const publicMetrics = record(data.public_metrics);
      result.accountMetrics = counts(
        {
          ...publicMetrics,
          post_count: publicMetrics?.post_count ?? publicMetrics?.tweet_count,
          posts_liked_count: publicMetrics?.like_count,
        },
        [
          "followers_count",
          "following_count",
          "post_count",
          "listed_count",
          "media_count",
          "posts_liked_count",
        ],
      );
      break;
    }
    case "instagram": {
      const data = await read("INSTAGRAM_GET_USER_INFO", {
        ig_user_id: context.externalAccountId,
        fields: "id,followers_count,follows_count,media_count",
      });
      result.accountMetrics = counts(data, [
        "followers_count",
        "follows_count",
        "media_count",
      ]);
      try {
        result.accountMetrics.push(
          ...insights(
            await read("INSTAGRAM_GET_USER_INSIGHTS", {
              ig_user_id: context.externalAccountId,
              metric: [
                "reach",
                "views",
                "accounts_engaged",
                "total_interactions",
                "likes",
                "comments",
                "shares",
                "saves",
                "replies",
                "profile_links_taps",
                "reposts",
              ],
              period: "day",
              metric_type: "total_value",
              since: Math.floor(Date.now() / 1000) - 28 * 86400,
              until: Math.floor(Date.now() / 1000),
            }),
          ).map((item) => ({ ...item, period: "last_28_days" })),
        );
      } catch {
        context.signal?.throwIfAborted();
        result.accountError =
          "Instagram account insights are unavailable. Profile totals are still available.";
      }
      break;
    }
    case "facebook": {
      result.accountMetrics = counts(
        await read("FACEBOOK_GET_PAGE_DETAILS", {
          page_id: context.externalAccountId,
          fields: "id,fan_count,followers_count",
        }),
        ["fan_count", "followers_count"],
      );
      try {
        result.accountMetrics.push(
          ...windowInsights(
            await read("FACEBOOK_GET_PAGE_INSIGHTS", {
              page_id: context.externalAccountId,
              metrics:
                "page_media_view,page_post_engagements,page_video_views,page_daily_follows_unique,page_daily_unfollows_unique,page_total_actions,page_total_media_view_unique",
              period: "day",
              since: new Date(Date.now() - 28 * 86400000)
                .toISOString()
                .slice(0, 10),
              until: new Date().toISOString().slice(0, 10),
            }),
          ),
        );
      } catch {
        context.signal?.throwIfAborted();
        result.accountError =
          "Facebook account insights are unavailable. Profile totals are still available.";
      }
      break;
    }
    case "youtube": {
      const channel = requiredList(
        await read("YOUTUBE_LIST_CHANNELS", {
          id: context.externalAccountId,
          part: "snippet,statistics",
        }),
        "items",
      ).find((item) => item.id === context.externalAccountId);
      if (!channel) throw new TypeError("Channel unavailable");
      const statistics = record(channel.statistics);
      result.accountMetrics = counts(statistics, ["viewCount", "videoCount"]);
      result.accountMetrics.push(
        metric(
          "subscriberCount",
          statistics?.hiddenSubscriberCount === true
            ? null
            : counter(statistics?.subscriberCount),
        ),
      );
      const startDate = date(record(channel.snippet)?.publishedAt)?.slice(
        0,
        10,
      );
      if (startDate)
        try {
          const endDate = new Date().toISOString().slice(0, 10);
          const data = await read("YOUTUBE_QUERY_ANALYTICS", {
            ids: `channel==${context.externalAccountId}`,
            startDate,
            endDate,
            metrics:
              "views,likes,dislikes,comments,shares,subscribersGained,subscribersLost,estimatedMinutesWatched,averageViewDuration,averageViewPercentage",
            maxResults: 1,
          });
          const headers = requiredList(data, "columnHeaders");
          const rows = Array.isArray(data?.rows) ? data.rows : [];
          const values: unknown[] = Array.isArray(rows[0]) ? rows[0] : [];
          headers.forEach((header, index) => {
            const name = string(header.name);
            if (name && name.length <= 100)
              result.accountMetrics?.push(
                metric(
                  name,
                  values[index],
                  `${startDate}/${endDate}`,
                  name === "estimatedMinutesWatched"
                    ? "minutes"
                    : name === "averageViewDuration"
                      ? "seconds"
                      : name === "averageViewPercentage"
                        ? "percent"
                        : "count",
                ),
              );
          });
        } catch {
          context.signal?.throwIfAborted();
          result.accountError =
            "YouTube Analytics is unavailable. Channel totals are still available.";
        }
      break;
    }
    case "tiktok": {
      const data = await read("TIKTOK_GET_USER_STATS", {
        fields: [
          "follower_count",
          "following_count",
          "likes_count",
          "video_count",
        ],
      });
      result.accountMetrics = counts(record(data?.user) ?? data, [
        "follower_count",
        "following_count",
        "likes_count",
        "video_count",
      ]);
      break;
    }
    case "linkedin": {
      await read("LINKEDIN_GET_MY_INFO", {});
      result.accountMetrics = [];
      result.accountError =
        "LinkedIn personal account statistics are not available through this connection.";
      break;
    }
  }
  if (
    result.accountMetrics?.length &&
    result.accountMetrics.every((item) => item.value === null)
  ) {
    result.accountMetrics = null;
    result.accountError = `${socialPostProviderLabel(context.provider)} account totals are unavailable. Check the connection permissions.`;
  }
}

async function history(
  context: SocialAccountStatisticsContext,
  read: ReadTool,
  result: AccountPage,
  mediaTypes: Map<string, string>,
) {
  if (context.cursor !== null && cursor(context.cursor) === null)
    throw new TypeError("Invalid history cursor");
  switch (context.provider) {
    case "x": {
      if (context.xIncrementalSync) {
        await readXIncrementalHistory(
          context,
          context.xIncrementalSync,
          result,
        );
        break;
      }
      const data = await readNativeHistory(context);
      if (data.data === undefined && record(data.meta)?.result_count === 0)
        data.data = [];
      for (const item of requiredList(data, "data")) {
        const entry = parseXTweet(item, data, context.externalAccountId);
        if (entry) result.posts.push(entry);
      }
      await enrichXOrganicReposts(context, result.posts);
      result.nextCursor = cursor(record(data.meta)?.next_token);
      if (record(data.meta)?.next_token && !result.nextCursor)
        throw new TypeError("Invalid history pagination");
      break;
    }
    case "facebook": {
      const data = await readNativeHistory(context);
      for (const item of requiredList(data, "data", 10)) {
        if (
          item.is_published === false ||
          !string(item.id)?.startsWith(`${context.externalAccountId}_`)
        )
          continue;
        const entry = post(
          item,
          item.message,
          date(item.created_time),
          item.permalink_url,
        );
        if (!entry) continue;
        entry.media = facebookMedia(item);
        const attachments = objects(record(item.attachments)?.data).flatMap(
          (value) => {
            const children = objects(record(value.subattachments)?.data);
            return children.length ? children : [value];
          },
        );
        const attachmentType = string(attachments[0]?.type);
        entry.contentType =
          attachments.length > 1
            ? "carousel"
            : attachmentType?.includes("video")
              ? "video"
              : attachmentType === "photo"
                ? "image"
                : attachmentType === "share" || attachmentType === "link"
                  ? "link"
                  : inferredContentType(entry);
        entry.metrics.likes = counter(
          record(record(item.reactions)?.summary)?.total_count,
        );
        entry.metrics.comments = counter(
          record(record(item.comments)?.summary)?.total_count,
        );
        entry.metrics.shares = counter(record(item.shares)?.count);
        result.posts.push(entry);
      }
      const paging = record(data.paging);
      if (paging?.next) {
        result.nextCursor = cursor(record(paging.cursors)?.after);
        if (!result.nextCursor)
          throw new TypeError("Invalid history pagination");
      }
      break;
    }
    case "instagram": {
      const data = await read("INSTAGRAM_GET_IG_USER_MEDIA", {
        ig_user_id: context.externalAccountId,
        limit: 10,
        fields:
          "id,caption,timestamp,permalink,like_count,comments_count,media_product_type,media_type,media_url,thumbnail_url,children{media_type,media_url,thumbnail_url}",
        ...(context.cursor ? { after: context.cursor } : {}),
      });
      for (const item of requiredList(data, "data", 10)) {
        const entry = post(
          item,
          item.caption,
          date(item.timestamp),
          item.permalink,
        );
        if (!entry) continue;
        entry.media = instagramMedia(item);
        entry.contentType =
          item.media_type === "CAROUSEL_ALBUM"
            ? "carousel"
            : item.media_type === "VIDEO" || item.media_product_type === "REELS"
              ? "video"
              : item.media_type === "IMAGE"
                ? "image"
                : inferredContentType(entry);
        if (typeof item.media_product_type === "string")
          mediaTypes.set(entry.externalId, item.media_product_type);
        entry.metrics.likes = counter(item.like_count);
        entry.metrics.comments = counter(item.comments_count);
        result.posts.push(entry);
      }
      const paging = record(data?.paging);
      if (paging?.next) {
        result.nextCursor = cursor(record(paging.cursors)?.after);
        if (!result.nextCursor)
          throw new TypeError("Invalid history pagination");
      }
      break;
    }
    case "youtube": {
      const data = await read("YOUTUBE_LIST_CHANNEL_VIDEOS", {
        channelId: context.externalAccountId,
        part: "snippet,contentDetails",
        maxResults: 50,
        ...(context.cursor ? { pageToken: context.cursor } : {}),
      });
      const listed = requiredList(data, "items", 50);
      const entries = listed.flatMap((item) => {
        const snippet = record(item.snippet);
        const id = string(record(snippet?.resourceId)?.videoId);
        if (
          !id ||
          (snippet?.videoOwnerChannelId !== undefined &&
            snippet.videoOwnerChannelId !== context.externalAccountId)
        )
          return [];
        const entry = post(
          { id },
          snippet?.description ?? snippet?.title,
          date(record(item.contentDetails)?.videoPublishedAt),
          `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
        );
        if (entry) {
          entry.contentType = "video";
          const thumbnails = record(snippet?.thumbnails);
          entry.media = previewMedia(
            "image",
            record(thumbnails?.high)?.url ??
              record(thumbnails?.medium)?.url ??
              record(thumbnails?.default)?.url,
          );
        }
        return entry ? [entry] : [];
      });
      const ids = entries.map((entry) => entry.externalId);
      if (ids.length)
        try {
          const details = requiredList(
            await read("YOUTUBE_GET_VIDEO_DETAILS_BATCH", {
              id: ids,
              parts: ["snippet", "statistics", "contentDetails"],
            }),
            "items",
            50,
          );
          for (const entry of entries) {
            const detail = details.find((item) => item.id === entry.externalId);
            const snippet = record(detail?.snippet);
            if (!detail || snippet?.channelId !== context.externalAccountId)
              continue;
            entry.text =
              typeof snippet.description === "string"
                ? snippet.description
                : typeof snippet.title === "string"
                  ? snippet.title
                  : entry.text;
            entry.publishedAt = date(snippet.publishedAt) ?? entry.publishedAt;
            const thumbnails = record(snippet.thumbnails);
            const thumbnail =
              record(thumbnails?.maxres)?.url ??
              record(thumbnails?.high)?.url ??
              record(thumbnails?.medium)?.url ??
              record(thumbnails?.default)?.url;
            if (thumbnail) entry.media = previewMedia("image", thumbnail);
            const count = record(detail.statistics);
            entry.metrics.views = counter(count?.viewCount);
            entry.metrics.likes = counter(count?.likeCount);
            entry.metrics.comments = counter(count?.commentCount);
            // YouTube Data API does not report shares; omit rather than store 0.
            entry.additionalMetrics = counts(count, ["dislikeCount"]);
          }
        } catch {
          context.signal?.throwIfAborted();
          result.metricWarning =
            "YouTube published videos were imported, but video details are unavailable.";
        }
      result.posts.push(...entries);
      result.nextCursor = cursor(data?.nextPageToken);
      if (data?.nextPageToken && !result.nextCursor)
        throw new TypeError("Invalid history pagination");
      break;
    }
    case "tiktok": {
      const next = context.cursor ? counter(context.cursor) : null;
      if (context.cursor && next === null)
        throw new TypeError("Invalid TikTok cursor");
      const data = await read("TIKTOK_LIST_VIDEOS", {
        max_count: 20,
        ...(next !== null ? { cursor: next } : {}),
      });
      const videos = requiredList(data, "videos", 20);
      const ids = videos
        .map((item) => string(item.id))
        .filter((id): id is string => id !== null)
        .slice(0, 20);
      let details: Record<string, unknown>[] = [];
      if (ids.length)
        try {
          details = requiredList(
            await read("TIKTOK_QUERY_VIDEOS", { video_ids: ids }),
            "videos",
            20,
          );
        } catch {
          context.signal?.throwIfAborted();
          result.metricWarning =
            "TikTok published videos were imported, but video details are unavailable.";
        }
      for (const item of videos) {
        const detail = details.find((video) => video.id === item.id) ?? item;
        const entry = post(
          detail,
          detail.video_description ?? detail.title,
          epoch(detail.create_time),
          detail.share_url,
        );
        if (!entry) continue;
        entry.contentType = "video";
        entry.media = previewMedia(
          "image",
          detail.cover_image_url ?? item.cover_image_url,
        );
        entry.metrics = {
          ...metrics(),
          views: counter(detail.view_count),
          likes: counter(detail.like_count),
          comments: counter(detail.comment_count),
          shares: counter(detail.share_count),
        };
        result.posts.push(entry);
      }
      if (data?.has_more === true) {
        const nextCursor = counter(data.cursor);
        if (nextCursor === null)
          throw new TypeError("Invalid history pagination");
        result.nextCursor = String(nextCursor);
      } else if (data?.has_more !== false)
        throw new TypeError("Invalid history pagination");
      break;
    }
    case "linkedin":
      result.historyError =
        "LinkedIn personal published history is not available through this connection.";
      break;
  }
  if (result.nextCursor !== null && result.nextCursor === context.cursor)
    throw new TypeError("History cursor did not advance");
}

/** Ten Meta posts per page keeps media-specific enrichment bounded. */
async function enrichMetaHistory(
  context: SocialAccountStatisticsContext,
  read: ReadTool,
  result: AccountPage,
  mediaTypes: Map<string, string>,
) {
  if (context.provider !== "instagram" && context.provider !== "facebook")
    return;
  let failed = false;
  for (let start = 0; start < result.posts.length; start += 3) {
    await Promise.all(
      result.posts.slice(start, start + 3).map(async (entry) => {
        try {
          const payload = await read(
            context.provider === "instagram"
              ? "INSTAGRAM_GET_IG_MEDIA_INSIGHTS"
              : "FACEBOOK_GET_POST_INSIGHTS",
            context.provider === "instagram"
              ? {
                  ig_media_id: entry.externalId,
                  metric: [
                    "views",
                    "reach",
                    "saved",
                    "likes",
                    "comments",
                    "shares",
                    "total_interactions",
                    "reposts",
                  ],
                  period: "lifetime",
                }
              : {
                  post_id: entry.externalId,
                  metrics:
                    "post_media_view,post_total_media_view_unique,post_activity_by_action_type",
                  period: "lifetime",
                },
          );
          const values = insights(payload);
          const lookup = new Map(values.map((item) => [item.key, item.value]));
          entry.metrics.views = counter(
            lookup.get(
              context.provider === "instagram" ? "views" : "post_media_view",
            ),
          );
          if (context.provider === "instagram") {
            entry.metrics.likes =
              counter(lookup.get("likes")) ?? entry.metrics.likes;
            entry.metrics.comments =
              counter(lookup.get("comments")) ?? entry.metrics.comments;
            entry.metrics.shares = counter(lookup.get("shares"));
            entry.metrics.saves = counter(lookup.get("saved"));
          } else {
            entry.metrics.shares =
              facebookInsightShareCount(payload) ?? entry.metrics.shares;
          }
          entry.additionalMetrics = values.filter(
            (item) =>
              ![
                "views",
                "likes",
                "comments",
                "shares",
                "saved",
                "post_media_view",
                "post_activity_by_action_type",
              ].includes(item.key),
          );
          if (
            context.provider === "instagram" &&
            mediaTypes.get(entry.externalId) === "REELS"
          ) {
            const reelValues = insights(
              await read("INSTAGRAM_GET_IG_MEDIA_INSIGHTS", {
                ig_media_id: entry.externalId,
                metric: [
                  "ig_reels_video_view_total_time",
                  "ig_reels_avg_watch_time",
                  "reels_skip_rate",
                  "facebook_views",
                  "crossposted_views",
                ],
                period: "lifetime",
              }),
            );
            entry.additionalMetrics.push(
              ...reelValues.map((item) => ({
                ...item,
                unit:
                  item.key.includes("watch_time") ||
                  item.key.includes("view_total_time")
                    ? "milliseconds"
                    : item.key === "reels_skip_rate"
                      ? "percent"
                      : "count",
              })),
            );
          }
        } catch {
          context.signal?.throwIfAborted();
          failed = true;
        }
      }),
    );
  }
  if (failed)
    result.metricWarning = `${socialPostProviderLabel(context.provider)} published posts were imported, but some post insights are unavailable.`;
}

/**
 * The widest window Zernio reads in one list: the last 366 days, today
 * included. Zernio refuses a cursor sent with another window, so a page
 * cursor carries the window it was issued for: `fromDate~toDate~cursor`.
 */
function zernioHistoryPage(pageCursor: string | null): Record<
  string,
  string
> & {
  fromDate: string;
  toDate: string;
} {
  if (pageCursor) {
    const [fromDate, toDate] = pageCursor.split("~", 2);
    if (
      !fromDate ||
      !toDate ||
      !z.iso.date().safeParse(fromDate).success ||
      !z.iso.date().safeParse(toDate).success
    )
      throw new Error("Invalid history cursor");
    const next = pageCursor.slice(fromDate.length + toDate.length + 2);
    if (!next) throw new Error("Invalid history cursor");
    return { fromDate, toDate, cursor: next };
  }
  const day = (offset: number) =>
    new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
  return { fromDate: day(365), toDate: day(0) };
}

/** A Zernio account is one identity: a TikTok creator, or the LinkedIn Page or profile picked at sign-in. */
async function readZernioStatistics(
  context: SocialAccountStatisticsContext,
  platform: "tiktok" | "linkedin",
  accountId: string,
  result: AccountPage,
) {
  const label = socialPostProviderLabel(platform);
  if (context.includeProfile) {
    try {
      const query = new URLSearchParams({
        accountId,
        metrics:
          platform === "tiktok"
            ? "followers,following,profileLikes,videoCount"
            : "followers",
      });
      const data = record(
        await zernioRequest(`/metrics/accounts?${query}`, {
          signal: context.signal,
        }),
      );
      const account = objects(data?.data).find(
        (entry) => entry.accountId === accountId && entry.platform === platform,
      );
      if (!account) throw new Error("Account statistics unavailable");
      const stats = record(account.metrics);
      result.accountMetrics = [
        metric("follower_count", counter(stats?.followers)),
        ...(platform === "tiktok"
          ? [
              metric("following_count", counter(stats?.following)),
              metric("likes_count", counter(stats?.profileLikes)),
              metric("video_count", counter(stats?.videoCount)),
            ]
          : []),
      ];
    } catch {
      context.signal?.throwIfAborted();
      result.accountError = `${label} account statistics are unavailable through Zernio.`;
    }
  }
  try {
    if (context.cursor !== null && cursor(context.cursor) === null)
      throw new Error("Invalid history cursor");
    const page = zernioHistoryPage(context.cursor);
    const query = new URLSearchParams({
      accountId,
      ...page,
      include: "post",
      limit: "50",
    });
    const data = record(
      await zernioRequest(`/metrics/posts?${query}`, {
        signal: context.signal,
      }),
    );
    const pagination = record(data?.pagination);
    if (typeof pagination?.hasMore !== "boolean")
      throw new Error("Invalid history pagination");
    for (const row of requiredList(data, "data", 50)) {
      if (row.accountId !== accountId || row.platform !== platform) continue;
      const content = record(row.post);
      const imported = post(
        { id: row.postId ?? row.externalPostId },
        content?.content,
        date(row.publishedAt),
        row.platformPostUrl,
      );
      if (!imported) continue;
      imported.contentType =
        content?.mediaType === "carousel" ||
        content?.mediaType === "image" ||
        content?.mediaType === "video"
          ? content.mediaType
          : "unknown";
      imported.media = objects(content?.mediaItems)
        .slice(0, 20)
        .flatMap((media) =>
          media.type === "image" || media.type === "video"
            ? previewMedia(media.type, media.url, media.thumbnail)
            : [],
        );
      imported.metrics = zernioPostMetrics(
        platform,
        row.syncStatus === "synced" && row.metrics,
      );
      result.posts.push(imported);
    }
    const next = pagination.hasMore ? cursor(pagination.nextCursor) : null;
    result.nextCursor = next ? `${page.fromDate}~${page.toDate}~${next}` : null;
  } catch {
    context.signal?.throwIfAborted();
    result.historyError = `${label} published history is unavailable through Zernio.`;
  }
  return result;
}

export async function fetchSocialAccountStatisticsPage(
  context: SocialAccountStatisticsContext,
): Promise<AccountPage> {
  const result: AccountPage = {
    accountMetrics: null,
    subscriptionType: null,
    accountError: null,
    posts: [],
    nextCursor: null,
    historyError: null,
    metricWarning: null,
  };
  if (isEvalSocialAccount(context.connectedAccountId))
    return {
      ...result,
      accountMetrics: context.includeProfile
        ? [metric("followers_count", EVAL_ACCOUNT_FOLLOWERS)]
        : null,
    };
  const accountId =
    (context.provider === "tiktok" || context.provider === "linkedin") &&
    getZernioAccountId(context.connectedAccountId);
  if (accountId) {
    return readZernioStatistics(
      context,
      context.provider === "linkedin" ? "linkedin" : "tiktok",
      accountId,
      result,
    );
  }
  const label = socialPostProviderLabel(context.provider);
  let sessionId: string | undefined;
  try {
    sessionId = await createComposioToolSession({
      toolkitSlug: context.provider === "x" ? "twitter" : context.provider,
      connectedAccountId: context.connectedAccountId,
      executorUserId: context.executorUserId,
      toolSlugs: TOOLS[context.provider],
      context: "create account statistics session",
      signal: context.signal,
    });
    const activeSession = sessionId;
    const read: ReadTool = async (toolSlug, args) => {
      const payload = await executeComposioTool({
        sessionId: activeSession,
        toolSlug,
        arguments: args,
        context: "read social account statistics",
        refused: `${label} account statistics are unavailable.`,
        signal: context.signal,
      });
      const error = record(payload?.error);
      if (error && error.code !== "ok")
        throw new TypeError("Provider statistics unavailable");
      return payload;
    };
    const mediaTypes = new Map<string, string>();
    if (context.includeProfile)
      try {
        await profile(context, read, result);
      } catch (error) {
        context.signal?.throwIfAborted();
        if (context.provider === "youtube" && isYouTubeQuotaError(error)) {
          result.accountError = YOUTUBE_QUOTA_ERROR;
          result.historyError = YOUTUBE_QUOTA_ERROR;
          return result;
        }
        result.accountError = statisticsFailureMessage(
          error,
          `${label} account statistics are unavailable. Check the connection permissions or try again later.`,
        );
      }
    try {
      await history(context, read, result, mediaTypes);
      await enrichMetaHistory(context, read, result, mediaTypes);
    } catch (error) {
      context.signal?.throwIfAborted();
      if (result.posts.length > 0) {
        result.metricWarning = `${label} published posts were imported, but some post insights are unavailable.`;
      } else {
        result.posts = [];
        result.nextCursor = null;
        result.historyError =
          context.provider === "youtube" && isYouTubeQuotaError(error)
            ? YOUTUBE_QUOTA_ERROR
            : statisticsFailureMessage(
                error,
                `${label} published history is unavailable. Check the connection permissions or try again later.`,
              );
      }
    }
  } catch (error) {
    context.signal?.throwIfAborted();
    if (context.includeProfile)
      result.accountError = statisticsFailureMessage(
        error,
        `${label} account statistics are unavailable. Check the connection permissions or try again later.`,
      );
    result.historyError = statisticsFailureMessage(
      error,
      `${label} published history is unavailable. Check the connection permissions or try again later.`,
    );
  } finally {
    if (sessionId)
      await deleteComposioToolSession(
        sessionId,
        "delete account statistics session",
      );
  }
  return result;
}
