import { z } from "zod";

import {
  projectComposioFetch,
  projectComposioResponse,
} from "@/clients/composio.client";
import type {
  SeoWebAnalyticsMetrics,
  SeoWebAnalyticsReport,
  SeoWebAnalyticsSite,
} from "@/schemas/seo-web-analytics.schema";

export interface WebAnalyticsAccount {
  composioAccountId: string;
  entityId: string;
}
export interface WebAnalyticsQuery {
  site: SeoWebAnalyticsSite;
  from: string;
  to: string;
  /** Only these pages. Absent reads the whole site. */
  pages?: URL[];
}
export type WebAnalyticsData = Pick<
  SeoWebAnalyticsReport,
  "totals" | "pages" | "sources" | "sampled" | "limited"
>;
export interface WebAnalyticsAdapter {
  sites(account: WebAnalyticsAccount): Promise<SeoWebAnalyticsSite[]>;
  read(
    account: WebAnalyticsAccount,
    query: WebAnalyticsQuery,
  ): Promise<WebAnalyticsData>;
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

const proxySchema = z.object({ status: z.number(), data: z.unknown() });

/** One provider request. Composio adds the stored key, so Core never holds it. */
export async function providerRequest(
  account: WebAnalyticsAccount,
  /** A fixed https address. Callers put only checked ids in its path. */
  endpoint: `https://${string}`,
  request: { query?: Record<string, string>; body?: unknown } = {},
): Promise<unknown> {
  const response = await projectComposioFetch("/api/v3/tools/execute/proxy", {
    method: "POST",
    jsonBody: {
      connected_account_id: account.composioAccountId,
      user_id: account.entityId,
      endpoint,
      method: request.body === undefined ? "GET" : "POST",
      ...(request.body !== undefined && { body: request.body }),
      ...(request.query && {
        parameters: Object.entries(request.query).map(([name, value]) => ({
          name,
          value,
          type: "query",
        })),
      }),
    },
  });
  const proxied = proxySchema.safeParse(
    await projectComposioResponse<unknown>(response, "read web analytics"),
  );
  if (!proxied.success)
    throw new WebAnalyticsError("failed", "The proxy answer is malformed");
  const { status, data } = proxied.data;
  if (status === 401 || status === 402 || status === 403)
    throw new WebAnalyticsError("refused", `The provider refused (${status})`);
  if (status === 429)
    throw new WebAnalyticsError("rate_limited", "The provider is rate limited");
  if (status < 200 || status >= 300)
    throw new WebAnalyticsError("failed", `The provider failed (${status})`);
  return data;
}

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
