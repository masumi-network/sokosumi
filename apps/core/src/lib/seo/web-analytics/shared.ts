import { ssrfSafeFetch } from "@sokosumi/net";
import type { z } from "zod";

import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type {
  SeoWebAnalyticsFunnelStep,
  SeoWebAnalyticsMetrics,
  SeoWebAnalyticsReport,
  SeoWebAnalyticsSite,
} from "@/schemas/seo-web-analytics.schema";

/** One step a funnel asks for. */
export type FunnelStep =
  | { type: "page"; url: string }
  | { type: "event"; name: string };
export interface WebAnalyticsQuery {
  site: SeoWebAnalyticsSite;
  from: string;
  to: string;
  /** Only these pages. Absent reads the whole site. */
  pages?: URL[];
  /** Count this funnel too. Its page steps are all in `pages`. */
  funnelSteps?: FunnelStep[];
}
export type WebAnalyticsData = Pick<
  SeoWebAnalyticsReport,
  "totals" | "pages" | "sources" | "events" | "funnels" | "sampled" | "limited"
>;
export interface WebAnalyticsAdapter {
  /** `key` is the person's API key. An adapter only passes it to `providerRequest`. */
  sites(key: string): Promise<SeoWebAnalyticsSite[]>;
  read(key: string, query: WebAnalyticsQuery): Promise<WebAnalyticsData>;
}

/** A provider refusal the owner can act on. It never holds the provider's own text. */
export class WebAnalyticsError extends Error {
  constructor(
    readonly reason: "refused" | "rate_limited" | "failed",
    message: string,
  ) {
    super(message);
    this.name = "WebAnalyticsError";
  }
}

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ANSWER_BYTES = 20 * 1024 * 1024;

/** One provider request with the person's key. The key and the provider's text stay out of every error. */
export async function providerRequest(
  key: string,
  /** A fixed https address. Callers put only checked ids in its path. */
  endpoint: `https://${string}`,
  request: { query?: Record<string, string>; body?: unknown } = {},
): Promise<unknown> {
  const url = new URL(endpoint);
  for (const [name, value] of Object.entries(request.query ?? {}))
    url.searchParams.set(name, value);
  const response = await ssrfSafeFetch(url, {
    method: request.body === undefined ? "GET" : "POST",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${key}`,
      ...(request.body !== undefined && { "Content-Type": "application/json" }),
    },
    ...(request.body !== undefined && { body: JSON.stringify(request.body) }),
    // The key goes to this address only.
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    maxResponseBytes: MAX_ANSWER_BYTES,
  });
  const { status } = response;
  if (status === 401 || status === 402 || status === 403)
    throw new WebAnalyticsError("refused", `The provider refused (${status})`);
  if (status === 429)
    throw new WebAnalyticsError("rate_limited", "The provider is rate limited");
  if (!response.ok)
    throw new WebAnalyticsError("failed", `The provider failed (${status})`);
  return response.json().catch(() => {
    throw new WebAnalyticsError("failed", "The provider answer is not JSON");
  });
}

/**
 * Events and funnels depend on the provider's plan and setup. Their failure
 * reads as not measured and never costs the person the traffic numbers.
 */
export function optional<T>(part: string, read: Promise<T>): Promise<T | null> {
  return read.catch((error: unknown) => {
    recordCoreWarning(
      { operation: "seo_web_analytics" },
      {
        message: "Events or a funnel could not be read.",
        why: "The provider refused them, failed or answered in an unknown format.",
      },
      { part, failure: messageSafeErrorFields(error) },
    );
    return null;
  });
}

/** The asked steps with the counted people, in the asked order. */
export const countedSteps = (
  steps: FunnelStep[],
  visitors: (number | null)[],
): SeoWebAnalyticsFunnelStep[] =>
  steps.map((step, index) => ({
    type: step.type,
    value: step.type === "page" ? step.url : step.name,
    visitors: visitors[index] ?? null,
  }));

export function parseAnswer<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success)
    throw new WebAnalyticsError("failed", "The provider answer is malformed");
  return parsed.data;
}

/** `www` and the bare host are one website for every provider here. */
export const siteHost = (host: string) =>
  host.toLowerCase().replace(/^www\./, "");

/** Providers list `/a` and `/a/` as two pages, and an audit names only one of them. */
export function pathVariants(pages: URL[]): string[] {
  return [
    ...new Set(
      pages.flatMap(({ pathname }) => {
        const bare = pathname.replace(/\/+$/, "");
        return bare ? [bare, `${bare}/`] : ["/"];
      }),
    ),
  ];
}

export function byPageviews<T extends SeoWebAnalyticsMetrics>(rows: T[]): T[] {
  return rows.toSorted((a, b) => (b.pageviews ?? 0) - (a.pageviews ?? 0));
}
