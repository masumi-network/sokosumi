import { z } from "zod";
import {
  GA4_STATS_TOOL,
  ga4ReportSchema,
  SEO_STATS_MAX_ROWS,
  unwrapNativeStatistics,
} from "@/lib/seo/native-statistics";
import { type TrackedLink, trackedPostLinks } from "@/lib/social-post-writing";
import { measurementAccount } from "./cmo-seo-research.service";
import {
  type ComposioIntegrationAccount,
  listIntegrationTools,
} from "./composio-integration-tools.service";
import {
  propertyChoices,
  readNativeSeoTool,
} from "./project-seo-statistics.service";

export interface Outcomes {
  sessions?: number;
  keyEvents?: number;
  signups?: number;
  leads?: number;
  qualifiedLeads?: number;
  orders?: number;
  revenue?: number;
  currency?: string;
}
export interface PostOutcomes extends Outcomes {
  trackedLinks?: (TrackedLink & Outcomes)[];
}
type Demand = Outcomes & { clicks: number | null };
export function compareDemand(a: Demand, b: Demand) {
  return (
    (b.revenue ?? 0) - (a.revenue ?? 0) ||
    (b.orders ?? 0) - (a.orders ?? 0) ||
    (b.qualifiedLeads ?? 0) - (a.qualifiedLeads ?? 0) ||
    (b.signups ?? 0) - (a.signups ?? 0) ||
    (b.leads ?? 0) - (a.leads ?? 0) ||
    (b.clicks ?? 0) - (a.clicks ?? 0)
  );
}

export function hasConversion(item: Outcomes) {
  return !!(
    item.revenue ||
    item.orders ||
    item.qualifiedLeads ||
    item.signups ||
    item.leads
  );
}

const summaryMetrics = ["sessions", "keyEvents", "purchaseRevenue"];
const eventMetrics = ["eventCount"];
function completeReport(raw: unknown, metrics: string[]) {
  const report = ga4ReportSchema.safeParse(raw).data;
  if (
    !report ||
    (report.rowCount ?? report.rows.length) !== report.rows.length ||
    report.metadata?.subjectToThresholding ||
    report.metadata?.dataLossFromOtherRow ||
    report.metadata?.samplingMetadatas?.length ||
    report.metricHeaders.map((h) => h.name).join(",") !== metrics.join(",")
  )
    return;
  return report;
}

const orderSchema = z.object({
  id: z.union([z.string(), z.number()]),
  landing_site: z.string().nullish(),
  utm_content: z.string().nullish(),
  financial_status: z.enum(["paid", "partially_refunded"]),
  cancelled_at: z.null().optional(),
  test: z.literal(false).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  current_total_price: z.string().optional(),
  total_price: z.string().optional(),
});
const eventFields = new Map<
  string,
  keyof Pick<Outcomes, "signups" | "leads" | "qualifiedLeads">
>([
  ["sign_up", "signups"],
  ["signup", "signups"],
  ["generate_lead", "leads"],
  ["qualify_lead", "qualifiedLeads"],
  ["qualified_lead", "qualifiedLeads"],
]);

type TrackedPost = Parameters<typeof trackedPostLinks>[0] & {
  project?: { websiteUrl: string | null };
};
export function joinOutcomes(
  posts: readonly TrackedPost[],
  data: {
    summary?: unknown;
    events?: unknown;
    orders?: unknown[];
    shopify?: boolean;
  },
): Map<string, PostOutcomes> {
  const byPost = new Map<string, PostOutcomes>();
  const byTag = new Map<string, Outcomes[]>();
  for (const post of posts) {
    const links: (TrackedLink & Outcomes)[] = trackedPostLinks(
      post,
      post.project?.websiteUrl,
    );
    if (!links.length) continue;
    const result: PostOutcomes = { trackedLinks: links };
    byPost.set(post.id, result);
    for (const link of links) byTag.set(link.utmContent, [link, result]);
  }
  const sales: { tag: string; amount: number; currency: string }[] = [];
  const summary = completeReport(data.summary, summaryMetrics);
  for (const row of summary?.rows ?? []) {
    const tag = row.dimensionValues[0]?.value;
    const [sessions, keyEvents, revenue] = row.metricValues;
    if (!tag || !sessions || !keyEvents || !byTag.has(tag)) continue;
    for (const item of byTag.get(tag) ?? []) {
      item.sessions = (item.sessions ?? 0) + sessions.value;
      item.keyEvents = (item.keyEvents ?? 0) + keyEvents.value;
    }
    const currency = summary?.metadata?.currencyCode;
    if (!data.shopify && currency && revenue && revenue.value > 0)
      sales.push({ tag, amount: revenue.value, currency });
  }
  for (const row of completeReport(data.events, eventMetrics)?.rows ?? []) {
    const [tag, event] = row.dimensionValues;
    const field = eventFields.get(event?.value ?? "");
    const count = row.metricValues[0]?.value;
    if (!tag || !field || count === undefined || !Number.isSafeInteger(count))
      continue;
    for (const item of byTag.get(tag.value) ?? [])
      item[field] = (item[field] ?? 0) + count;
  }
  const seen = new Set<string>();
  for (const raw of data.orders ?? []) {
    const order = orderSchema.safeParse(raw).data;
    if (!order || seen.has(String(order.id))) continue;
    const tag =
      order.utm_content ??
      URL.parse(
        order.landing_site ?? "",
        "https://shop.invalid",
      )?.searchParams.get("utm_content");
    if (!tag || !byTag.has(tag)) continue;
    seen.add(String(order.id));
    for (const item of byTag.get(tag) ?? [])
      item.orders = (item.orders ?? 0) + 1;
    const price =
      order.current_total_price ??
      (order.financial_status === "paid" ? order.total_price : undefined);
    if (
      price &&
      /^\d+(?:\.\d+)?$/.test(price) &&
      Number.isFinite(Number(price))
    )
      sales.push({ tag, amount: Number(price), currency: order.currency });
  }
  if (new Set(sales.map((s) => s.currency)).size === 1)
    for (const sale of sales) {
      for (const item of byTag.get(sale.tag) ?? []) {
        item.currency = sale.currency;
        item.revenue = Number(((item.revenue ?? 0) + sale.amount).toFixed(6));
      }
    }
  return byPost;
}

async function googleReports(
  account: ComposioIntegrationAccount,
  tags: string[],
  from: Date,
  to: Date,
) {
  const tools = await listIntegrationTools(account, { limit: 100 });
  const { properties } = await propertyChoices(account, "ga4", tools);
  if (properties.length !== 1) return {};
  const report = async (dimensions: string[], metrics: string[]) =>
    unwrapNativeStatistics(
      await readNativeSeoTool(
        account,
        GA4_STATS_TOOL,
        {
          property: properties[0]!.id,
          dateRanges: [
            {
              startDate: from.toISOString().slice(0, 10),
              endDate: to.toISOString().slice(0, 10),
            },
          ],
          dimensions: dimensions.map((name) => ({ name })),
          metrics: metrics.map((name) => ({ name })),
          dimensionFilter: {
            filter: {
              fieldName: "sessionManualAdContent",
              inListFilter: { values: tags, caseSensitive: true },
            },
          },
          limit: SEO_STATS_MAX_ROWS,
        },
        tools,
      ),
      ["rows"],
    );
  const [summary, events] = await Promise.all([
    report(["sessionManualAdContent"], summaryMetrics).catch(() => undefined),
    report(["sessionManualAdContent", "eventName"], eventMetrics).catch(
      () => undefined,
    ),
  ]);
  return { summary, events };
}

async function shopOrders(
  account: ComposioIntegrationAccount,
  from: Date,
  to: Date,
) {
  const tools = await listIntegrationTools(account, {
    query: "orders",
    limit: 100,
  });
  const orders: unknown[] = [];
  let since: number | undefined;
  for (let page = 0; page < 10; page++) {
    const raw = await readNativeSeoTool(
      account,
      "SHOPIFY_GET_ORDERS_WITH_FILTERS",
      {
        created_at_min: from.toISOString(),
        created_at_max: to.toISOString(),
        status: "any",
        fields:
          "id,landing_site,financial_status,cancelled_at,test,currency,current_total_price,total_price",
        limit: 250,
        since_id: since ?? 0,
      },
      tools,
    );
    const batch = z
      .array(z.unknown())
      .parse(unwrapNativeStatistics(raw, ["orders"]).orders);
    orders.push(...batch);
    if (batch.length < 250) return orders;
    const last = z
      .object({ id: z.union([z.number(), z.string()]) })
      .parse(batch.at(-1));
    if (
      !Number.isSafeInteger(Number(last.id)) ||
      Number(last.id) <= (since ?? 0)
    )
      break;
    since = Number(last.id);
  }
  throw new Error("Incomplete Shopify order window");
}

export async function loadPostOutcomes(
  sokoBotId: string,
  posts: readonly TrackedPost[],
  from: Date,
  to: Date,
) {
  const tags = posts.flatMap((post) =>
    trackedPostLinks(post, post.project?.websiteUrl).map(
      (link) => link.utmContent,
    ),
  );
  if (!tags.length) return new Map<string, PostOutcomes>();
  const [ga, shop] = await Promise.all([
    measurementAccount(sokoBotId, "google_analytics"),
    measurementAccount(sokoBotId, "shopify"),
  ]);
  const [analytics, orders] = await Promise.all([
    ga ? googleReports(ga, tags, from, to).catch(() => ({})) : null,
    shop ? shopOrders(shop, from, to).catch(() => undefined) : undefined,
  ]);
  return joinOutcomes(posts, {
    ...analytics,
    orders,
    shopify: orders !== undefined,
  });
}
