import { seoAuditSiteHost } from "@sokosumi/utils";

export type SeoAnalyticsProperty = { id: string; name: string };

/** Words that mark a property of a copy of the site, not of the site its visitors use. */
const NON_PRODUCTION = new Set([
  "alpha",
  "beta",
  "demo",
  "dev",
  "develop",
  "development",
  "local",
  "localhost",
  "nonprod",
  "pre",
  "preprod",
  "preproduction",
  "preview",
  "qa",
  "sandbox",
  "stage",
  "staging",
  "stg",
  "test",
  "testing",
  "tests",
  "uat",
]);
/** Words that a production property often adds to its brand. */
const NEUTRAL = new Set([
  "ga4",
  "live",
  "prod",
  "production",
  "site",
  "website",
]);
/** The second level of a country domain such as "example.co.uk". */
const COUNTRY_SECOND_LEVEL = new Set([
  "ac",
  "co",
  "com",
  "edu",
  "gov",
  "net",
  "org",
]);

const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];

/** Splits a property name at each place that names this host as a whole. Null: the name does not name it. */
function aroundHost(name: string, host: string) {
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = new RegExp(
    `(?<![\\p{L}\\p{N}.-])(?:www\\.)?${escaped}(?![\\p{L}\\p{N}:-]|\\.[\\p{L}\\p{N}])`,
    "gu",
  );
  const rest = name.replace(whole, " ");
  return rest === name ? null : rest;
}

/**
 * The brand of a site: "talesofus" of talesofus.ai. A subdomain has none, because the brand's property may leave
 * that site out.
 */
function brandOf(host: string) {
  const labels = host.split(".");
  const [brand, second, country] = labels;
  const ownsSite =
    labels.length === 2 ||
    (labels.length === 3 &&
      country.length === 2 &&
      COUNTRY_SECOND_LEVEL.has(second));
  return ownsSite ? words(brand).join("") : "";
}

/**
 * The one property that clearly belongs to this site, or "". Its name holds the exact host, or is the site's brand
 * while no other production property shares that brand. A copy of the site never counts, and a property that names
 * neither is never a guess, even when it is the only one.
 */
export function seoAnalyticsPropertyMatch(
  properties: readonly SeoAnalyticsProperty[],
  host: string,
): string {
  if (!host) return "";
  const production = properties.flatMap((property) => {
    const name = property.name.normalize("NFKC").toLowerCase();
    const rest = aroundHost(name, host);
    const parts = words(rest ?? name);
    return parts.some((part) => NON_PRODUCTION.has(part))
      ? []
      : [{ id: property.id, parts, namesHost: rest !== null }];
  });
  const exact = production.filter((property) => property.namesHost);
  if (exact.length) return exact.length === 1 ? exact[0].id : "";
  const brand = brandOf(host);
  if (!brand) return "";
  const related = production.filter((property) =>
    property.parts.join("").includes(brand),
  );
  if (related.length !== 1) return "";
  const [{ id, parts }] = related;
  return parts.join("") === brand ||
    parts.filter((part) => !NEUTRAL.has(part)).join("") === brand
    ? id
    : "";
}

/** The sites of these pages, each once: "www." and the bare domain are one site. */
export function seoAuditSites(
  pages: readonly { id: string; url: string }[],
  pageIds: readonly string[],
) {
  return [
    ...new Set(
      pages
        .filter((page) => pageIds.includes(page.id))
        .map((page) => seoAuditSiteHost(page.url) ?? page.url),
    ),
  ];
}

/** What the reader decided in this form: a property, or an audit without Google Analytics. */
export type SeoAuditAnalyticsChoice =
  | { kind: "property"; id: string }
  | { kind: "without" }
  /** Core could not read the property that was sent, so the reader decides again. */
  | { kind: "refused" };

export type SeoAuditAnalytics =
  /** This check has no use for Google Analytics. */
  | { status: "off" }
  /** The answer can take long, or never come: the reader need not wait for it. */
  | { status: "loading"; without: boolean }
  /** The audit runs without Google Analytics, and nothing here can change that. */
  | {
      status: "excluded";
      reason: "sites" | "notConnected" | "chooseSite" | "unavailable";
    }
  /** It should be there but cannot be read: the reader says when to go on without it. */
  | {
      status: "failed";
      reason: "reconnect" | "list" | "empty";
      without: boolean;
    }
  | {
      status: "ready";
      site: string;
      properties: readonly SeoAnalyticsProperty[];
      propertyId: string;
      source: "saved" | "matched" | "chosen" | "without" | "open" | "refused";
    };

export function seoAuditAnalytics({
  sites,
  connection,
  list,
  savedId,
  choice,
}: {
  sites: readonly string[];
  connection: "loading" | "failed" | string | undefined;
  /** The properties this Google account can read. Undefined while they load, null when they cannot be read. */
  list:
    | { status: string; properties: readonly SeoAnalyticsProperty[] }
    | null
    | undefined;
  savedId: string | undefined;
  choice: SeoAuditAnalyticsChoice | null;
}): SeoAuditAnalytics {
  if (!sites.length) return { status: "off" };
  // One request carries one property, and it must never be read for another site.
  if (sites.length > 1) return { status: "excluded", reason: "sites" };
  const without = choice?.kind === "without";
  if (connection === "loading") return { status: "loading", without };
  if (connection === "failed")
    return { status: "failed", reason: "list", without };
  if (connection === "needs_reconnect")
    return { status: "failed", reason: "reconnect", without };
  if (connection === "not_connected" || connection === "pending")
    return { status: "excluded", reason: "notConnected" };
  if (connection !== "connected")
    return { status: "excluded", reason: "unavailable" };
  if (list === undefined) return { status: "loading", without };
  // A list that was cut short still offers its properties; it cannot show that one match is the only match.
  const complete = list?.status === "available";
  if (!list || (!complete && list.status !== "partial"))
    return { status: "failed", reason: "list", without };
  const { properties } = list;
  if (!properties.length) return { status: "failed", reason: "empty", without };
  const [site] = sites;
  const ready = (
    source: Extract<SeoAuditAnalytics, { status: "ready" }>["source"],
    propertyId = "",
  ): SeoAuditAnalytics => ({
    status: "ready",
    site,
    properties,
    propertyId,
    source,
  });
  const listed = (id: string | undefined) =>
    properties.some((property) => property.id === id);
  if (without) return ready("without");
  if (choice?.kind === "refused") return ready("refused");
  if (choice?.kind === "property" && listed(choice.id))
    return ready("chosen", choice.id);
  if (savedId && listed(savedId)) return ready("saved", savedId);
  const match = complete ? seoAnalyticsPropertyMatch(properties, site) : "";
  return match ? ready("matched", match) : ready("open");
}

/** Whether the audit can start: the reader has seen the property it reads, or knows that it reads none. */
export function seoAuditAnalyticsSettled(analytics: SeoAuditAnalytics) {
  if (analytics.status === "loading" || analytics.status === "failed")
    return analytics.without;
  return (
    analytics.status !== "ready" ||
    Boolean(analytics.propertyId) ||
    analytics.source === "without"
  );
}
