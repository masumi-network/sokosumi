import { createHash } from "node:crypto";

import { z } from "@hono/zod-openapi";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { badGateway, unprocessableEntity } from "@/helpers/error";
import type {
  Ga4TaskFilter,
  Ga4TaskFunnel,
  Ga4TaskReport,
  SeoTaskGoogleAnalyticsRead,
  SeoTaskGoogleAnalyticsReply,
} from "@/schemas/seo-task-google-analytics.schema";
import { unwrapNativeStatistics } from "./native-statistics";
import { holdsCredentialField } from "./search-console-task-read";
import { countedSteps, pathVariants } from "./web-analytics/shared";

/** The largest GA4 body Core forwards to the worker. A larger one is refused, never cut. */
export const GA4_TASK_REPLY_MAX_BYTES = 2 * 1024 * 1024;
/** Durable per-Task budget of report and funnel calls. */
export const GA4_TASK_READ_BUDGET = 200;
const REPORT_KEYS = [
  "dimensionHeaders",
  "metricHeaders",
  "rows",
  "rowCount",
  "metadata",
];
/** The page dimensions that can limit a report to the audit's pages. */
const PAGE_FIELDS = new Set([
  "landingPage",
  "landingPagePlusQueryString",
  "pagePath",
]);

/** GA4 matches filters case-insensitively by default, so `/About` would also return `/about`. Page paths always match exactly. */
function caseSensitivePage(expression: Ga4TaskFilter): Ga4TaskFilter {
  const { filter } = expression;
  if (!PAGE_FIELDS.has(filter.fieldName)) return expression;
  return {
    filter:
      "inListFilter" in filter
        ? {
            ...filter,
            inListFilter: { ...filter.inListFilter, caseSensitive: true },
          }
        : {
            ...filter,
            stringFilter: { ...filter.stringFilter, caseSensitive: true },
          },
  };
}

/** A path, and any query after it, with no single trailing slash: `/a` and `/a/` name one audit page. */
function pathKey(value: string) {
  const at = value.indexOf("?");
  const path = at === -1 ? value : value.slice(0, at);
  const query = at === -1 ? "" : value.slice(at);
  return `${path.length > 1 && path.endsWith("/") && !path.endsWith("//") ? path.slice(0, -1) : path}${query}`;
}

function outsideAudit() {
  return unprocessableEntity(
    "Filter each Google Analytics page dimension on exact approved paths that identify a single audit hostname.",
  );
}

/** Separate apex and www paths. Independent host and path lists would also allow unapproved pairs. */
function scopedPageFilters({ filter }: Ga4TaskFilter, pages: URL[]): unknown[] {
  if ("stringFilter" in filter && filter.stringFilter.matchType !== "EXACT")
    throw outsideAudit();
  const values =
    "inListFilter" in filter
      ? filter.inListFilter.values
      : [filter.stringFilter.value];
  const hostByPath = new Map<string, string | null>();
  for (const { pathname, search, hostname } of pages) {
    const query =
      filter.fieldName === "landingPagePlusQueryString" ? search : "";
    const key = pathKey(pathname + query);
    const previous = hostByPath.get(key);
    // The worker never receives a host dimension, so a shared path would be ambiguous.
    hostByPath.set(
      key,
      previous === undefined || previous === hostname ? hostname : null,
    );
  }
  const byHost = new Map<string, string[]>();
  for (const value of values) {
    const hostname = hostByPath.get(pathKey(value));
    if (!hostname) throw outsideAudit();
    const paths = byHost.get(hostname) ?? [];
    paths.push(value);
    byHost.set(hostname, paths);
  }

  const groups = Array.from(byHost, ([hostname, paths]) => ({
    andGroup: {
      expressions: [
        "inListFilter" in filter
          ? {
              filter: {
                ...filter,
                inListFilter: { values: paths, caseSensitive: true },
              },
            }
          : { filter },
        {
          filter: {
            fieldName: "hostName",
            stringFilter: {
              matchType: "EXACT",
              value: hostname,
              caseSensitive: true,
            },
          },
        },
      ],
    },
  }));
  return groups.length === 1
    ? groups[0]!.andGroup.expressions
    : [{ orGroup: { expressions: groups } }];
}

/** Null is reserved for an explicitly approved property-wide report. */
export function ga4TaskToolArguments(
  report: Ga4TaskReport,
  propertyId: string,
  pageUrls: readonly string[] | null,
): Record<string, unknown> {
  const filter = report.dimensionFilter;
  const filters = filter
    ? ("andGroup" in filter ? filter.andGroup.expressions : [filter]).map(
        caseSensitivePage,
      )
    : [];
  const pages = pageUrls === null ? null : pageUrls.map((url) => new URL(url));
  if (pages) {
    const limited = new Set<string>(
      filters
        .map(({ filter }) => filter.fieldName)
        .filter((name) => PAGE_FIELDS.has(name)),
    );
    // A second page dimension could list other pages of the same sessions.
    const named = [
      ...report.dimensions.map(({ name }) => name),
      ...(report.orderBys ?? []).flatMap((order) =>
        "dimension" in order ? [order.dimension.dimensionName] : [],
      ),
    ];
    if (
      !limited.size ||
      named.some((name) => PAGE_FIELDS.has(name) && !limited.has(name))
    )
      throw outsideAudit();
  }
  const expressions = filters.flatMap((expression) =>
    pages && PAGE_FIELDS.has(expression.filter.fieldName)
      ? scopedPageFilters(expression, pages)
      : [expression],
  );
  return {
    property: propertyId,
    dateRanges: report.dateRanges,
    dimensions: report.dimensions,
    metrics: report.metrics,
    ...(expressions.length && {
      dimensionFilter:
        expressions.length === 1 && !(filter && "andGroup" in filter)
          ? expressions[0]
          : { andGroup: { expressions } },
    }),
    ...(report.orderBys?.length && { orderBys: report.orderBys }),
    limit: report.limit,
    ...(report.offset && { offset: report.offset }),
  };
}

/**
 * One closed GA4 funnel. Page steps name audit pages only. Null page URLs are
 * an approved property-wide read, which alone may count events without a page.
 */
export function ga4TaskFunnelArguments(
  { dateRange, steps }: Ga4TaskFunnel,
  propertyId: string,
  pageUrls: readonly string[],
  propertyWide: boolean,
): Record<string, unknown> {
  const pages = new Set(pageUrls.map((url) => new URL(url).href));
  const urls = steps.flatMap((step) =>
    step.type === "page" ? [new URL(step.url).href] : [],
  );
  if ((!urls.length && !propertyWide) || urls.some((url) => !pages.has(url)))
    throw unprocessableEntity(
      "A Google Analytics funnel needs a page step, and each page step must be an audit page.",
    );
  const field = (fieldName: string, values: string[]) => ({
    funnelFieldFilter: {
      fieldName,
      inListFilter: { values, caseSensitive: true },
    },
  });
  return {
    property: propertyId,
    dateRanges: [dateRange],
    funnel: {
      steps: steps.map((step, index) => {
        const name = `Step ${index + 1}`;
        if (step.type === "event")
          return {
            name,
            filterExpression: { funnelEventFilter: { eventName: step.name } },
          };
        const url = new URL(step.url);
        return {
          name,
          filterExpression: {
            andGroup: {
              expressions: [
                field("hostName", [url.hostname]),
                // The funnel API has no `pagePath`. On a website this is the path without its query.
                field("unifiedPagePathScreen", pathVariants([url])),
              ],
            },
          },
        };
      }),
    },
  };
}

const textHash = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * What one read asked for, for its audit entry. Filter values are kept as
 * their SHA-256 only, so the log holds no page path. Every other field is a
 * date, a number or an allowed name.
 */
export function ga4TaskReadRecord(read: SeoTaskGoogleAnalyticsRead) {
  if (read.operation === "runFunnelReport")
    return {
      operation: read.operation,
      funnel: {
        dateRange: read.funnel.dateRange,
        steps: read.funnel.steps.map((step) => ({
          type: step.type,
          valueSha256: textHash(step.type === "page" ? step.url : step.name),
        })),
      },
    };
  const { dimensionFilter, ...report } = read.report;
  const expressions = !dimensionFilter
    ? []
    : "andGroup" in dimensionFilter
      ? dimensionFilter.andGroup.expressions
      : [dimensionFilter];
  return {
    operation: read.operation,
    report: {
      ...report,
      dimensions: report.dimensions.map(({ name }) => name),
      metrics: report.metrics.map(({ name }) => name),
      ...(dimensionFilter && {
        filters: expressions.map(({ filter }) =>
          "inListFilter" in filter
            ? {
                fieldName: filter.fieldName,
                valuesSha256: filter.inListFilter.values.map(textHash),
              }
            : {
                fieldName: filter.fieldName,
                matchType: filter.stringFilter.matchType,
                valueSha256: textHash(filter.stringFilter.value),
              },
        ),
      }),
    },
  };
}

const headerSchema = z.object({
  name: z.string(),
  type: z.string().optional(),
});
const valueSchema = z.object({ value: z.string().optional() });
/** GA4's documented runReport reply. Unknown keys are dropped, never forwarded. */
const reportReplySchema = z.object({
  dimensionHeaders: z.array(headerSchema).optional(),
  metricHeaders: z.array(headerSchema).optional(),
  rows: z
    .array(
      z.object({
        dimensionValues: z.array(valueSchema).optional(),
        metricValues: z.array(valueSchema).optional(),
      }),
    )
    .optional(),
  rowCount: z.number().int().nonnegative().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  kind: z.string().max(100).optional(),
});

/** Bound and check one tool answer, then unwrap it to the object with one of `keys`. */
function replyObject(data: unknown, keys: string[]) {
  const size = Buffer.byteLength(
    typeof data === "string" ? data : (JSON.stringify(data) ?? ""),
  );
  if (size > GA4_TASK_REPLY_MAX_BYTES)
    throw badGateway(
      "The Google Analytics reply is larger than Core forwards",
      {
        kind: CORE_API_ERROR_KINDS.SEO_GA4_RESPONSE_TOO_LARGE,
      },
    );
  const body = unwrapNativeStatistics(data, keys);
  if (holdsCredentialField(body))
    throw badGateway("The Google Analytics reply was refused");
  return body;
}

const unsupported = () =>
  badGateway("The Google Analytics reply has an unsupported format");

/** One tool answer as GA4's native runReport body. */
export function ga4TaskReplyBody(data: unknown): SeoTaskGoogleAnalyticsReply {
  const body = replyObject(data, REPORT_KEYS);
  // A renamed envelope must not read as an empty report. An empty object still does.
  if (
    !REPORT_KEYS.some((key) => Object.hasOwn(body, key)) &&
    Object.keys(body).some((key) => key !== "kind")
  )
    throw unsupported();
  const parsed = reportReplySchema.safeParse(body);
  if (!parsed.success) throw unsupported();
  return { status: 200, body: parsed.data };
}

const funnelReplySchema = z.object({
  funnelTable: z.object({
    dimensionHeaders: z.array(headerSchema).default([]),
    metricHeaders: z.array(headerSchema).default([]),
    rows: reportReplySchema.shape.rows,
    metadata: z
      .object({ samplingMetadatas: z.array(z.unknown()).optional() })
      .optional(),
  }),
});

/** One funnel answer as the asked steps. Google's alpha funnel table never reaches the worker. */
export function ga4TaskFunnelReplyBody(
  data: unknown,
  steps: Ga4TaskFunnel["steps"],
): SeoTaskGoogleAnalyticsReply {
  const parsed = funnelReplySchema.safeParse(
    replyObject(data, ["funnelTable"]),
  );
  if (!parsed.success) throw unsupported();
  const { dimensionHeaders, metricHeaders, rows, metadata } =
    parsed.data.funnelTable;
  const nameAt = dimensionHeaders.findIndex(
    ({ name }) => name === "funnelStepName",
  );
  const usersAt = metricHeaders.findIndex(({ name }) => name === "activeUsers");
  if (rows?.length && (nameAt === -1 || usersAt === -1)) throw unsupported();
  const users = new Map<string, number>();
  for (const { dimensionValues, metricValues } of rows ?? []) {
    // Google names a step "1. Step 1". Its rows come in any order.
    const step = /^(\d+)\. /.exec(dimensionValues?.[nameAt]?.value ?? "")?.[1];
    const value = metricValues?.[usersAt]?.value ?? "";
    if (!step || !/^\d+$/.test(value) || users.has(step)) throw unsupported();
    users.set(step, Number(value));
  }
  return {
    status: 200,
    body: {
      // A step without a row is not measured. It is never read as zero people.
      steps: countedSteps(
        steps,
        steps.map((_, index) => users.get(String(index + 1)) ?? null),
      ),
      sampled: Boolean(metadata?.samplingMetadatas?.length),
    },
  };
}
