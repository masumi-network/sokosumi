import { z } from "zod";

import {
  SEO_WEB_ANALYTICS_MAX_ROWS,
  type SeoWebAnalyticsSite,
} from "@/schemas/seo-web-analytics.schema";
import {
  byPageviews,
  parseAnswer,
  pathVariants,
  providerRequest,
  type WebAnalyticsAccount,
  type WebAnalyticsAdapter,
  WebAnalyticsError,
  type WebAnalyticsQuery,
} from "./shared";

const API = "https://api.vercel.com";
const PAGE_SIZE = "100";
const MAX_TEAMS = 10;
const MAX_HOSTS = 50;
const teamsSchema = z.object({ teams: z.array(z.object({ id: z.string() })) });
const projectSchema = z.object({
  id: z.string().regex(/^prj_[A-Za-z0-9]+$/),
  name: z.string().max(300),
  webAnalytics: z
    .object({
      enabledAt: z.number().optional(),
      disabledAt: z.number().optional(),
      canceledAt: z.number().optional(),
    })
    .nullish(),
  targets: z
    .object({
      production: z.object({ alias: z.array(z.string()).nullish() }).nullish(),
    })
    .nullish(),
});
const projectsSchema = z.union([
  z.array(projectSchema),
  z.object({ projects: z.array(projectSchema) }).transform((v) => v.projects),
]);
const metricsShape = { pageviews: z.number(), visitors: z.number() };
const countSchema = z.object({ data: z.object(metricsShape) });
const rowsSchema = z.object({
  data: z.array(
    z.object({
      ...metricsShape,
      requestPath: z.string().nullish(),
      referrerHostname: z.string().nullish(),
    }),
  ),
});
/** Vercel puts every group past the limit into this one row. */
const REST = "Others";

/** `team/project`, with an empty team for a personal account. */
const SITE_ID = /^(team_[A-Za-z0-9]+)?\/(prj_[A-Za-z0-9]+)$/;

/** A project without a disable time after its last enable time still collects visits. */
function collects({ webAnalytics }: z.infer<typeof projectSchema>) {
  if (!webAnalytics) return false;
  const stopped = Math.max(
    webAnalytics.disabledAt ?? 0,
    webAnalytics.canceledAt ?? 0,
  );
  return !stopped || (webAnalytics.enabledAt ?? 0) > stopped;
}

async function projects(
  account: WebAnalyticsAccount,
  teamId: string | null,
): Promise<SeoWebAnalyticsSite[]> {
  const rows = parseAnswer(
    projectsSchema,
    await providerRequest(account, `${API}/v10/projects`, {
      query: { limit: PAGE_SIZE, ...(teamId && { teamId }) },
    }),
  );
  return rows.filter(collects).map(({ id, name, targets }) => ({
    id: `${teamId ?? ""}/${id}`,
    name,
    hosts: (targets?.production?.alias ?? []).slice(0, MAX_HOSTS),
  }));
}

function parameters({ site, from, to, pages }: WebAnalyticsQuery) {
  const [, teamId, projectId] = SITE_ID.exec(site.id) ?? [];
  if (!projectId)
    throw new WebAnalyticsError("failed", "The Vercel project id is invalid");
  return {
    projectId,
    ...(teamId && { teamId }),
    since: `${from}T00:00:00.000Z`,
    until: `${to}T23:59:59.999Z`,
    // OData escapes a quote by doubling it.
    ...(pages && {
      filter: `requestPath in (${pathVariants(pages)
        .map((path) => `'${path.replaceAll("'", "''")}'`)
        .join(",")})`,
    }),
  };
}

async function groups(
  account: WebAnalyticsAccount,
  input: WebAnalyticsQuery,
  by: "requestPath" | "referrerHostname",
) {
  const { data } = parseAnswer(
    rowsSchema,
    await providerRequest(
      account,
      `${API}/v1/query/web-analytics/visits/aggregate`,
      { query: { ...parameters(input), by, limit: PAGE_SIZE } },
    ),
  );
  return byPageviews(
    data.map((row) => ({
      label: row[by] || null,
      visitors: row.visitors,
      visits: null,
      pageviews: row.pageviews,
    })),
  );
}

export const vercel: WebAnalyticsAdapter = {
  async sites(account) {
    const { teams } = parseAnswer(
      teamsSchema,
      await providerRequest(account, `${API}/v2/teams`, {
        query: { limit: String(MAX_TEAMS) },
      }),
    );
    // A token can be limited to one team, so a refusal elsewhere is no failure.
    const reads = await Promise.allSettled(
      [null, ...teams.map(({ id }) => id)].map((id) => projects(account, id)),
    );
    const found = reads.flatMap((r) =>
      r.status === "fulfilled" ? [r.value] : [],
    );
    const failed = reads.find((r) => r.status === "rejected");
    if (!found.length && failed) throw failed.reason;
    // Without a team id Vercel can answer for the token's default team. Prefer the row that names the team.
    const byProject = new Map<string, SeoWebAnalyticsSite>();
    for (const site of found.flat())
      byProject.set(site.id.slice(site.id.indexOf("/")), site);
    return [...byProject.values()];
  },
  async read(account, input) {
    const [totals, pages, sources] = await Promise.all([
      input.pages
        ? null
        : providerRequest(
            account,
            `${API}/v1/query/web-analytics/visits/count`,
            { query: parameters(input) },
          ).then((data) => parseAnswer(countSchema, data).data),
      groups(account, input, "requestPath"),
      groups(account, input, "referrerHostname"),
    ]);
    return {
      totals: totals && {
        visitors: totals.visitors,
        visits: null,
        pageviews: totals.pageviews,
      },
      pages: pages
        .flatMap(({ label, ...metrics }) =>
          label?.startsWith("/")
            ? [{ host: null, path: label, ...metrics }]
            : [],
        )
        .slice(0, SEO_WEB_ANALYTICS_MAX_ROWS),
      sources: sources
        .filter(({ label }) => label !== REST)
        .map(({ label, ...metrics }) => ({ source: label, ...metrics }))
        .slice(0, SEO_WEB_ANALYTICS_MAX_ROWS),
      sampled: false,
      limited: [pages, sources].some(
        (rows) =>
          rows.length >= SEO_WEB_ANALYTICS_MAX_ROWS ||
          rows.some(({ label }) => label === REST),
      ),
    };
  },
};
