import { z } from "zod";

import {
  SEO_FUNNEL_MAX_STEPS,
  SEO_WEB_ANALYTICS_MAX_ROWS,
  SEO_WEB_ANALYTICS_MAX_SITES,
  type SeoWebAnalyticsReport,
} from "@/schemas/seo-web-analytics.schema";
import {
  countedSteps,
  type FunnelStep,
  optional,
  parseAnswer,
  pathVariants,
  providerRequest,
  type WebAnalyticsAdapter,
  WebAnalyticsError,
  type WebAnalyticsQuery,
} from "./shared";

const CLOUD_API = "https://api.umami.is/v1";
const CLOUD_HOSTS = new Set(["umami.is", "cloud.umami.is", "api.umami.is"]);
/** Umami's own pages. A person copies the address from one of them. */
const DASHBOARD =
  /\/(?:api|login|dashboard|websites|boards|links|pixels|settings|teams|admin|console)(?:\/.*)?$/;
/** The minutes a person has between two steps. Umami's own default. */
const FUNNEL_WINDOW = "60";
const MAX_SAVED_FUNNELS = 10;

/** Databases behind Umami answer counts as numbers or as strings. */
const count = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^\d+(?:\.\d+)?$/)
      .transform(Number),
  ])
  .pipe(z.number().nonnegative());
const uuid = z.guid();
const websitesSchema = z.object({
  data: z.array(
    z.object({
      id: uuid,
      name: z.string().max(300),
      domain: z.string().nullish(),
    }),
  ),
});
const statsSchema = z.object({
  pageviews: count,
  visitors: count,
  visits: count,
});
const rowsSchema = z.array(
  z.object({
    name: z.string().nullable(),
    pageviews: count,
    visitors: count,
    visits: count,
  }),
);
const stepType = z.enum(["path", "event"]);
const savedFunnelsSchema = z.object({
  data: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      parameters: z.object({
        steps: z.array(z.object({ type: stepType, value: z.string() })),
      }),
    }),
  ),
});
const funnelSchema = z
  .array(z.object({ type: stepType, value: z.string(), visitors: count }))
  .min(1)
  .max(SEO_FUNNEL_MAX_STEPS);
const secretSchema = z.object({
  api: z
    .string()
    .startsWith("https://")
    .transform((value) => value as `https://${string}`),
  key: z.string().min(1),
});

/** The API address and the key as one secret, or null when the address is not usable. */
export function umamiSecret(address: string, key: string): string | null {
  const text = address.includes("://") ? address : `https://${address}`;
  const url = URL.parse(text);
  // Plain http would show the key to everyone on the way.
  if (url?.protocol !== "https:" || url.username || url.password) return null;
  const base = url.pathname.replace(DASHBOARD, "").replace(/\/+$/, "");
  return JSON.stringify({
    api: CLOUD_HOSTS.has(url.hostname) ? CLOUD_API : `${url.origin}${base}/api`,
    key,
  });
}

async function request(
  secret: string,
  path: `/${string}`,
  query: Record<string, string>,
) {
  const { api, key } = secretSchema.parse(JSON.parse(secret));
  return providerRequest(key, `${api}${path}`, { query });
}

const sitePath = ({ site }: WebAnalyticsQuery) =>
  `/websites/${parseAnswer(uuid, site.id)}` as const;
const period = ({ from, to }: WebAnalyticsQuery) => ({
  startAt: String(Date.parse(`${from}T00:00:00.000Z`)),
  endAt: String(Date.parse(`${to}T23:59:59.999Z`)),
});

async function rows(
  secret: string,
  input: WebAnalyticsQuery,
  type: "path" | "referrer" | "event",
) {
  // A comma separates the values, and Umami has no way to escape it.
  const paths = input.pages
    ? pathVariants(input.pages).filter((path) => !path.includes(","))
    : null;
  if (paths && !paths.length) return [];
  return parseAnswer(
    rowsSchema,
    await request(secret, `${sitePath(input)}/metrics/expanded`, {
      ...period(input),
      type,
      limit: String(SEO_WEB_ANALYTICS_MAX_ROWS),
      ...(paths && { path: `eq.${paths.join(",")}` }),
    }),
  );
}

const reported = (
  name: string | null,
  steps: z.infer<typeof funnelSchema>,
): NonNullable<SeoWebAnalyticsReport["funnels"]>[number] => ({
  name,
  ordered: true,
  steps: steps.map(({ type, value, visitors }) => ({
    type: type === "path" ? "page" : "event",
    value,
    visitors,
  })),
});

type Step = { type: string; value: string };
const sameSteps = (a: Step[], b: Step[]) =>
  a.length === b.length &&
  a.every(({ type, value }, i) => type === b[i]!.type && value === b[i]!.value);

/** The funnels the owner built in Umami. A page-limited read shows only those about its pages. */
async function savedFunnels(secret: string, input: WebAnalyticsQuery) {
  const { data } = parseAnswer(
    savedFunnelsSchema,
    await request(secret, `${sitePath(input)}/funnels`, {
      pageSize: String(SEO_WEB_ANALYTICS_MAX_ROWS),
    }),
  );
  // Umami counts a path without its query, and reads `*` as a wildcard.
  const named =
    input.pages &&
    new Set(
      pathVariants(input.pages.filter(({ search }) => !search)).filter(
        (path) => !path.includes("*"),
      ),
    );
  const wanted = data.filter(
    ({ parameters: { steps } }) =>
      !named ||
      // Each step counts a part of the step before it.
      (steps[0]?.type === "path" &&
        steps.every(({ type, value }) => type === "event" || named.has(value))),
  );
  const read = await Promise.all(
    wanted.slice(0, MAX_SAVED_FUNNELS).map(({ id, name, parameters }) =>
      optional(
        "umami saved funnel",
        request(
          secret,
          `${sitePath(input)}/funnels/${id}/stats`,
          period(input),
        ).then((answer) => {
          const counted = parseAnswer(funnelSchema, answer);
          // The owner can edit the funnel between the two requests.
          if (!sameSteps(counted, parameters.steps))
            throw new WebAnalyticsError("failed", "The saved funnel changed");
          return reported(name.slice(0, 300), counted);
        }),
      ),
    ),
  );
  return {
    funnels: read.filter((funnel) => funnel !== null),
    limited: wanted.length > MAX_SAVED_FUNNELS,
  };
}

/** A path step matches one spelling only, so it takes the one Umami counted more often. */
async function askedFunnel(
  secret: string,
  input: WebAnalyticsQuery,
  steps: FunnelStep[],
  pages: z.infer<typeof rowsSchema>,
) {
  const asked = steps.map((step) => {
    if (step.type === "event") return { type: "event", value: step.name };
    const url = new URL(step.url);
    const spellings = new Set(pathVariants([url]));
    const counted = pages
      .filter(({ name }) => name !== null && spellings.has(name))
      .toSorted((a, b) => b.pageviews - a.pageviews)[0]?.name;
    return { type: "path", value: counted ?? url.pathname };
  });
  // Umami reads `*` as a wildcard, which would count other pages and events.
  if (asked.some(({ value }) => value.includes("*")))
    throw new WebAnalyticsError("failed", "Umami cannot match this step");
  const answer = parseAnswer(
    funnelSchema.length(steps.length),
    await request(secret, `${sitePath(input)}/funnels/stats`, {
      ...period(input),
      window: FUNNEL_WINDOW,
      steps: JSON.stringify(asked),
    }),
  );
  if (!sameSteps(answer, asked))
    throw new WebAnalyticsError("failed", "Umami counted other steps");
  return {
    name: null,
    ordered: true,
    steps: countedSteps(
      steps,
      answer.map(({ visitors }) => visitors),
    ),
  };
}

const metricsOf = (row: z.infer<typeof statsSchema>) => ({
  visitors: row.visitors,
  visits: row.visits,
  pageviews: row.pageviews,
});

/**
 * Umami has a name field for the domain, so it can hold any text. Parsing
 * decodes and lowers it, which can spell out a key the raw answer hid.
 */
function hostsOf(domain: string | null | undefined, secret: string) {
  const host = domain && URL.parse(`https://${domain}`)?.hostname;
  const { key } = secretSchema.parse(JSON.parse(secret));
  return host && host.length <= 253 && !host.includes(key.toLowerCase())
    ? [host]
    : [];
}

export const umami: WebAnalyticsAdapter = {
  async sites(secret) {
    try {
      const { data } = parseAnswer(
        websitesSchema,
        await request(secret, "/websites", {
          includeTeams: "true",
          pageSize: String(SEO_WEB_ANALYTICS_MAX_SITES),
        }),
      );
      return data.map(({ id, name, domain }) => ({
        id,
        name,
        hosts: hostsOf(domain, secret),
      }));
    } catch (error) {
      if (error instanceof WebAnalyticsError && error.reason !== "failed")
        throw error;
      // The person typed the address, so an unreachable or unknown server is theirs to correct.
      throw new WebAnalyticsError("refused", "No Umami API at this address");
    }
  },
  async read(secret, input) {
    const { funnelSteps } = input;
    const [totals, pages, sources, events, saved] = await Promise.all([
      input.pages
        ? null
        : request(secret, `${sitePath(input)}/stats`, period(input)).then(
            (answer) => metricsOf(parseAnswer(statsSchema, answer)),
          ),
      rows(secret, input, "path"),
      rows(secret, input, "referrer"),
      optional("umami events", rows(secret, input, "event")),
      optional("umami saved funnels", savedFunnels(secret, input)),
    ]);
    const asked =
      funnelSteps &&
      (await optional(
        "umami funnel",
        askedFunnel(secret, input, funnelSteps, pages),
      ));
    return {
      totals,
      pages: pages.flatMap(({ name, ...row }) =>
        name ? [{ host: null, path: name, ...metricsOf(row) }] : [],
      ),
      sources: sources.map(({ name, ...row }) => ({
        source: name || null,
        ...metricsOf(row),
      })),
      events:
        events?.flatMap(({ name, visitors, pageviews }) =>
          // Umami puts the number of events into this field.
          name ? [{ name, visitors, count: pageviews }] : [],
        ) ?? null,
      funnels:
        saved || asked
          ? [...(asked ? [asked] : []), ...(saved?.funnels ?? [])]
          : null,
      sampled: false,
      limited:
        Boolean(saved?.limited) ||
        [pages, sources, events ?? []].some(
          (list) => list.length >= SEO_WEB_ANALYTICS_MAX_ROWS,
        ),
    };
  },
};
