import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { impactWindowReadyOn } from "@/lib/seo/impact-window";
import { searchConsoleDay } from "@/lib/seo/native-statistics";
import type { CmoSeoOutcome } from "@/schemas/cmo-seo.schema";
import type { Cuso } from "./cmo-cuso.service";
import {
  searchConsoleAccount,
  storedSearchConsole,
} from "./cmo-seo-research.service";
import { isTestCopyProject } from "./project-test-copy";
import {
  type HistoryVerdictRow,
  projectSeoHistoryVerdict,
  seoHistorySiteKey,
  utcDay,
} from "./seo-task-plan-history-projection";

export function changeOutcome(
  change: Pick<CmoSeoOutcome, "pageUrl" | "doneAt" | "verifiedAt">,
  impact: (HistoryVerdictRow & { measuredUrl?: string | null }) | undefined,
  site: string,
  running: boolean,
): Pick<CmoSeoOutcome, "verdict" | "readyOn"> {
  if (
    !change.verifiedAt ||
    !impact ||
    impact.changeSource !== "cuso_done" ||
    impact.pageUrl !== change.pageUrl ||
    impact.changedAt.toISOString() !== change.doneAt
  )
    return {};
  const measured = projectSeoHistoryVerdict(
    { ...impact, pageUrl: impact.measuredUrl ?? impact.pageUrl },
    site,
  );
  if (measured) {
    const { outcome, direction, controlled, windowStart, windowEnd } = measured;
    return {
      verdict: { outcome, direction, controlled, windowStart, windowEnd },
    };
  }
  if (running && impact.state === "waiting_window" && impact.windowEnd)
    return { readyOn: impactWindowReadyOn(utcDay(impact.windowEnd)) };
  return {};
}

/** The cache contains top query/page pairs. Never label their sum as a page total. */
export function articleSearch(
  url: string,
  verifiedAt: Date,
  report: {
    from: string;
    to: string;
    rows: { pageUrl: string; impressions: number; clicks: number }[];
  },
) {
  if (report.from <= searchConsoleDay(verifiedAt) || report.to < report.from)
    return;
  const matches = report.rows.filter((row) => row.pageUrl === url);
  if (!matches.length) return;
  return {
    from: report.from,
    to: report.to,
    clicks: matches.reduce((n, r) => n + r.clicks, 0),
    impressions: matches.reduce((n, r) => n + r.impressions, 0),
  };
}

/** Only the project's own changes. A test copy cannot inherit its source's results. */
export async function cmoSeoOutcomes(
  {
    projectId,
    websiteUrl,
    sokoBotId,
  }: Pick<Cuso, "projectId" | "websiteUrl"> & Partial<Pick<Cuso, "sokoBotId">>,
  connected?: boolean,
): Promise<CmoSeoOutcome[]> {
  const site = seoHistorySiteKey(websiteUrl);
  if (!site) return [];
  const rows = await prisma.projectSeoSuggestion.findMany({
    where: {
      projectId,
      kind: { in: ["page_change", "article"] },
      status: { in: ["done", "verified"] },
      doneAt: { not: null },
      pageUrl: { not: null },
    },
    orderBy: [{ doneAt: "desc" }, { id: "desc" }],
    take: 5,
    select: {
      id: true,
      kind: true,
      title: true,
      pageUrl: true,
      doneAt: true,
      verifiedAt: true,
      impactVerdicts: {
        where: { projectId, changeSource: "cuso_done" },
        orderBy: { changedAt: "desc" },
        take: 1,
        select: {
          id: true,
          pageUrl: true,
          changeSource: true,
          measuredUrl: true,
          changedAt: true,
          verdictAt: true,
          updatedAt: true,
          windowStart: true,
          windowEnd: true,
          state: true,
          verdict: true,
          reason: true,
          title: true,
          kind: true,
        },
      },
    },
  });
  const gsc =
    sokoBotId &&
    rows.some((row) => row.kind === "article" && row.verifiedAt) &&
    !(await isTestCopyProject(projectId)) &&
    (connected ?? (await searchConsoleAccount(sokoBotId)))
      ? await storedSearchConsole(projectId)
      : null;
  const env = getEnv();
  return rows.flatMap<CmoSeoOutcome>((row) => {
    if (!row.pageUrl || !row.doneAt || seoHistorySiteKey(row.pageUrl) !== site)
      return [];
    const change = {
      suggestionId: row.id,
      title: row.title,
      pageUrl: row.pageUrl,
      doneAt: row.doneAt.toISOString(),
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
    };
    if (row.kind === "article") {
      const search =
        row.verifiedAt && gsc
          ? articleSearch(row.pageUrl, row.verifiedAt, gsc.payload)
          : undefined;
      return [{ ...change, article: true, search }];
    }
    return [
      {
        ...change,
        ...changeOutcome(
          change,
          row.impactVerdicts[0],
          site,
          env.SEO_IMPACT_TRACKING_ENABLED && env.SEO_IMPACT_DISPATCH_ENABLED,
        ),
      },
    ];
  });
}
