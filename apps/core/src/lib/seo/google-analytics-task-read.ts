import { createHash } from "node:crypto";

import { z } from "@hono/zod-openapi";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { badGateway } from "@/helpers/error";
import type {
  Ga4TaskFilter,
  Ga4TaskReport,
  SeoTaskGoogleAnalyticsRead,
  SeoTaskGoogleAnalyticsReply,
} from "@/schemas/seo-task-google-analytics.schema";
import { unwrapNativeStatistics } from "./native-statistics";
import { holdsCredentialField } from "./search-console-task-read";

/** The largest GA4 body Core forwards to the worker. A larger one is refused, never cut. */
export const GA4_TASK_REPLY_MAX_BYTES = 2 * 1024 * 1024;
/** Durable per-Task budget of runReport calls. */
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

/**
 * Tool arguments in GA4's own names, as the production statistics read sends
 * them. The property is always Core's frozen one. Optional fields go only when
 * the worker sets them.
 */
export function ga4TaskToolArguments(
  report: Ga4TaskReport,
  propertyId: string,
  auditHost?: string,
): Record<string, unknown> {
  const filter = report.dimensionFilter;
  const expressions: unknown[] = filter
    ? ("andGroup" in filter ? filter.andGroup.expressions : [filter]).map(
        caseSensitivePage,
      )
    : [];
  // A path such as "/" also exists on other hosts in a multi-site GA4 property.
  if (auditHost)
    expressions.push({
      filter: {
        fieldName: "hostName",
        stringFilter: {
          matchType: "EXACT",
          value: auditHost,
          caseSensitive: true,
        },
      },
    });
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

/** A path, and any query after it, with no single trailing slash: `/a` and `/a/` name one audit page. */
function pathKey(value: string) {
  const at = value.indexOf("?");
  const path = at === -1 ? value : value.slice(0, at);
  const query = at === -1 ? "" : value.slice(at);
  return `${path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path}${query}`;
}

/** The paths a page filter may name: each page's path, and for the query-string field also path plus query. */
function auditPaths(pageUrls: readonly string[], field: string) {
  const paths = new Set<string>();
  for (const url of pageUrls) {
    if (!URL.canParse(url)) continue;
    const { pathname, search } = new URL(url);
    paths.add(pathKey(pathname));
    if (field === "landingPagePlusQueryString" && search)
      paths.add(pathKey(`${pathname}${search}`));
  }
  return paths;
}

/** True when this one filter keeps only rows of audit pages. */
function limitsToAuditPages(
  { filter }: Ga4TaskFilter,
  pageUrls: readonly string[],
) {
  if (!PAGE_FIELDS.has(filter.fieldName)) return false;
  const paths = auditPaths(pageUrls, filter.fieldName);
  const isAuditPath = (value: string) => paths.has(pathKey(value));
  if ("inListFilter" in filter)
    return filter.inListFilter.values.every(isAuditPath);
  return (
    filter.stringFilter.matchType === "EXACT" &&
    isAuditPath(filter.stringFilter.value)
  );
}

/**
 * A report limited to audit pages. Expressions of an andGroup are joined with
 * AND, so one page filter among them limits every row. A second page
 * dimension would list other pages of the same sessions, so every page
 * dimension the report names must be one the filter limits.
 */
export function isGa4AuditScoped(
  report: Ga4TaskReport,
  pageUrls: readonly string[],
) {
  const filter = report.dimensionFilter;
  if (!filter) return false;
  const expressions =
    "andGroup" in filter ? filter.andGroup.expressions : [filter];
  const limited = new Set(
    expressions
      .filter((expression) => limitsToAuditPages(expression, pageUrls))
      .map(({ filter }) => filter.fieldName),
  );
  const named = [
    ...report.dimensions.map(({ name }) => name),
    ...(report.orderBys ?? []).flatMap((order) =>
      "dimension" in order ? [order.dimension.dimensionName] : [],
    ),
  ];
  return (
    limited.size > 0 &&
    named.every((name) => !PAGE_FIELDS.has(name) || limited.has(name))
  );
}

const textHash = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * What one read asked for, for its audit entry. Filter values are kept as
 * their SHA-256 only, so the log holds no page path. Every other field is a
 * date, a number or an allowed name.
 */
export function ga4TaskReadRecord(read: SeoTaskGoogleAnalyticsRead) {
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

/** Bound, check and project one tool answer into GA4's native runReport body. */
export function ga4TaskReplyBody(data: unknown): SeoTaskGoogleAnalyticsReply {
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
  const body = unwrapNativeStatistics(data, REPORT_KEYS);
  if (holdsCredentialField(body))
    throw badGateway("The Google Analytics reply was refused");
  // A renamed envelope must not read as an empty report. An empty object still does.
  if (
    !REPORT_KEYS.some((key) => Object.hasOwn(body, key)) &&
    Object.keys(body).some((key) => key !== "kind")
  )
    throw badGateway("The Google Analytics reply has an unsupported format");
  const parsed = reportReplySchema.safeParse(body);
  if (!parsed.success)
    throw badGateway("The Google Analytics reply has an unsupported format");
  return { status: 200, body: parsed.data };
}
