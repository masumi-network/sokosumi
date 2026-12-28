import {
  assertGa4LandingHost,
  ga4LandingHostArguments,
  ga4LandingOutcomeArguments,
  ga4LandingPageArguments,
  ga4LandingPlan,
  normalizeGa4LandingOutcomes,
  normalizeGa4LandingPages,
} from "@/lib/seo/native-ga4-landing";
import {
  GA4_STATS_TOOL,
  type NativeStatisticsQuery,
  unwrapNativeStatistics,
} from "@/lib/seo/native-statistics";
import type { CmoSeoOutcome } from "@/schemas/cmo-seo.schema";
import { cmoLandingAccess } from "./cmo-audit-access";
import type { Cuso } from "./cmo-cuso.service";
import { listIntegrationTools } from "./composio-integration-tools.service";
import { readNativeSeoTool } from "./project-seo-statistics.service";
import { utcDay } from "./seo-task-plan-history-projection";

/** A landing session belongs to its URL. Never count it again for another edit to that page. */
export function joinOrganic(
  changes: CmoSeoOutcome[],
  query: NativeStatisticsQuery,
  landing: unknown,
  events: unknown,
) {
  const report = normalizeGa4LandingPages(query, landing);
  if (!report.timeZone) return changes;
  const localDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: report.timeZone,
  });
  let named: ReturnType<typeof normalizeGa4LandingOutcomes> | undefined;
  if (events) {
    try {
      named = normalizeGa4LandingOutcomes(query, events);
    } catch {
      /* An incomplete named event report does not invalidate measured sessions. */
    }
  }
  const seen = new Set<string>();
  return changes.map((change) => {
    const url = change.pageUrl;
    if (seen.has(url)) return change;
    seen.add(url);
    if (
      !change.verifiedAt ||
      localDay.format(new Date(change.verifiedAt)) >= query.from
    )
      return change;
    const row = report.rows.find((row) => row.pageUrl === url);
    if (!row || !Number.isSafeInteger(row.sessions) || row.sessions <= 0)
      return change;
    const count = (event: string) =>
      named?.timeZone === report.timeZone
        ? named?.rows.find((r) => r.pageUrl === url && r.event === event)?.count
        : undefined;
    return {
      ...change,
      organic: {
        from: query.from,
        to: query.to,
        sessions: row.sessions,
        keyEvents: row.keyEvents,
        signups: count("sign_up"),
        purchases: count("purchase"),
      },
    };
  });
}

export function organicLandingUrls(
  changes: CmoSeoOutcome[],
  websiteUrl: string,
  from: string,
) {
  const host = new URL(websiteUrl).hostname;
  const urls = new Set<string>();
  for (const change of changes) {
    if (!change.verifiedAt || change.verifiedAt.slice(0, 10) > from) continue;
    const url = URL.parse(change.pageUrl);
    if (url?.hostname === host && !url.search) urls.add(change.pageUrl);
  }
  return [...urls];
}

/** Interactive Results only. Use one closed week with three days for Analytics to settle. */
export async function organicOutcomes(
  cuso: Cuso,
  userId: string,
  changes: CmoSeoOutcome[],
  now: Date,
  deadline: AbortSignal,
) {
  const day = (ago: number) =>
    utcDay(new Date(now.getTime() - ago * 86_400_000));
  const from = day(9);
  const pageUrls = organicLandingUrls(changes, cuso.websiteUrl, from);
  if (!pageUrls.length) return changes;
  const access = await cmoLandingAccess(cuso, userId);
  if (!access || deadline.aborted) return changes;
  const selected = ga4LandingPlan({
    provider: "ga4",
    propertyId: access.propertyId,
    from,
    to: day(3),
    channel: "organic",
    pageUrls,
  });
  if (!selected?.query.pageUrls.length) return changes;
  const { query } = selected;
  const tools = await listIntegrationTools(access.integration, { limit: 100 });
  const read = async (args: Record<string, unknown>) =>
    unwrapNativeStatistics(
      await readNativeSeoTool(access.integration, GA4_STATS_TOOL, args, tools),
      ["metricHeaders"],
    );
  if (deadline.aborted) return changes;
  assertGa4LandingHost(query, await read(ga4LandingHostArguments(query)));
  if (!(await access.stillApproved()) || deadline.aborted) return changes;
  const [landing, events] = await Promise.all([
    read(ga4LandingPageArguments(query)),
    read(ga4LandingOutcomeArguments(query)).catch(() => undefined),
  ]);
  if (!(await access.stillApproved()) || deadline.aborted) return changes;
  return joinOrganic(changes, query, landing, events);
}
