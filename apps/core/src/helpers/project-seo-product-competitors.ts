import type {
  SeoProductCompetitor,
  SeoStrategyBusiness,
} from "@/schemas/project-seo-product-competitors.schema";
import type { SeoStrategyPayload } from "@/schemas/project-seo-strategy.schema";

export interface TrackedProjectCompetitorInput {
  id: string;
  name: string;
  websiteUrl: string | null;
  pricingUrl: string | null;
}

const SEO_BUSINESS_HOST_MAX = 255;
const SEO_BUSINESS_URL_MAX = 2048;
const PUBLIC_HOSTNAME_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_LITERAL_PATTERN = /^\d+(?:\.\d+){3}$/;

function normalizeHost(value: string): string | null {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const parsed = trimmed.includes("://")
      ? new URL(trimmed)
      : new URL(`https://${trimmed}/`);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.replace(/^www\./, "").replace(/\.$/, "");
    if (
      !host ||
      host.length > SEO_BUSINESS_HOST_MAX ||
      !PUBLIC_HOSTNAME_PATTERN.test(host) ||
      IPV4_LITERAL_PATTERN.test(host)
    ) {
      return null;
    }
    return host;
  } catch {
    return null;
  }
}

function cleanWebUrl(
  value: unknown,
  validateUrl: (raw: string) => string | null,
): string | null {
  if (typeof value !== "string") return null;
  const valid = validateUrl(value);
  return valid && valid.length <= SEO_BUSINESS_URL_MAX ? valid : null;
}

const VALID_MODELS = new Set([
  "free",
  "freemium",
  "subscription",
  "one-time",
  "unknown",
]);

function normalizeModel(value: unknown): SeoStrategyBusiness["site"]["model"] {
  return typeof value === "string" && VALID_MODELS.has(value)
    ? (value as SeoStrategyBusiness["site"]["model"])
    : "unknown";
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * Extracts and validates `strategy.business` from a raw seo-bot site report.
 * Returns undefined when absent or malformed so older reports continue importing cleanly.
 */
export function publicSeoBusiness(
  rawBusiness: unknown,
  validateUrl: (raw: string) => string | null,
): SeoStrategyBusiness | undefined {
  if (!rawBusiness || typeof rawBusiness !== "object") return undefined;
  const candidate = rawBusiness as {
    site?: { model?: unknown; quote?: unknown };
    competitors?: unknown;
    conflict?: unknown;
  };
  if (
    !candidate.site ||
    typeof candidate.site !== "object" ||
    !Array.isArray(candidate.competitors)
  ) {
    return undefined;
  }
  const seen = new Set<string>();
  const competitors: SeoStrategyBusiness["competitors"] = [];
  for (const entry of candidate.competitors) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.host !== "string" || typeof row.product !== "boolean")
      continue;
    const host = normalizeHost(row.host);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    const url = cleanWebUrl(row.url, validateUrl) ?? undefined;
    const pricingUrl =
      row.pricingUrl === null
        ? null
        : (cleanWebUrl(row.pricingUrl, validateUrl) ?? undefined);
    const source =
      row.source === "owner" || row.source === "discovered"
        ? row.source
        : undefined;
    competitors.push({
      host,
      product: row.product,
      name: cleanText(row.name, 80),
      model: normalizeModel(row.model),
      quote: cleanText(row.quote, 300),
      ...(url !== undefined ? { url } : {}),
      ...(pricingUrl !== undefined ? { pricingUrl } : {}),
      ...(source !== undefined ? { source } : {}),
    });
    if (competitors.length >= 30) break;
  }
  return {
    site: {
      model: normalizeModel(candidate.site.model),
      quote: cleanText(candidate.site.quote, 300),
    },
    competitors,
    conflict: cleanText(candidate.conflict, 400),
  };
}

/**
 * Builds the workspace's Product Competitors list primarily from seo-bot's audit output
 * (`strategy.business`, enriched/backfilled by `strategy.markets.hosts` and `strategy.rivalKeywords`),
 * cross-linked with the linked project's tracked Competitors list from Marketing -> Competitors.
 */
export function buildSeoProductCompetitors(
  strategy:
    | Pick<SeoStrategyPayload, "business" | "markets" | "rivalKeywords">
    | null
    | undefined,
  trackedCompetitors: readonly TrackedProjectCompetitorInput[] = [],
): SeoProductCompetitor[] {
  const etvByHost = new Map<string, number | null>();
  for (const hostRow of strategy?.markets?.hosts ?? []) {
    if (hostRow.role !== "product") continue;
    const host = normalizeHost(hostRow.host);
    if (!host) continue;
    etvByHost.set(host, hostRow.etv);
  }

  const keywordsByHost = new Map<string, number | null>();
  for (const rival of strategy?.rivalKeywords ?? []) {
    const host = normalizeHost(rival.host);
    if (!host) continue;
    keywordsByHost.set(host, rival.total);
  }

  const trackedByHost = new Map<string, TrackedProjectCompetitorInput>();
  for (const tracked of trackedCompetitors) {
    const host = tracked.websiteUrl ? normalizeHost(tracked.websiteUrl) : null;
    if (host && !trackedByHost.has(host)) {
      trackedByHost.set(host, tracked);
    }
  }

  const notProductHosts = new Set<string>();
  const auditProducts = new Map<string, SeoProductCompetitor>();
  const matchedTrackedIds = new Set<string>();

  const registerAuditHost = (
    rawHost: string,
    fields: {
      name?: string | null;
      url?: string | null;
      pricingUrl?: string | null;
      priceModel?: SeoProductCompetitor["priceModel"];
      priceQuote?: string | null;
    },
  ) => {
    const host = normalizeHost(rawHost);
    if (!host || auditProducts.has(host)) return;
    const tracked = trackedByHost.get(host);
    if (tracked) matchedTrackedIds.add(tracked.id);
    const etv = etvByHost.get(host) ?? null;
    const keywordCount = keywordsByHost.get(host) ?? null;
    auditProducts.set(host, {
      id: tracked?.id ?? `audit:${host}`,
      name: fields.name?.trim() || tracked?.name || host,
      host,
      websiteUrl: fields.url ?? tracked?.websiteUrl ?? `https://${host}/`,
      pricingUrl: fields.pricingUrl ?? tracked?.pricingUrl ?? null,
      source: tracked ? "both" : "audit",
      priceModel: fields.priceModel ?? null,
      priceQuote: fields.priceQuote ?? null,
      estimatedMonthlyVisits: etv,
      keywordCount,
      trackedCompetitorId: tracked?.id ?? null,
      auditStatus: "product",
    });
  };

  if (strategy?.business) {
    for (const item of strategy.business.competitors) {
      const host = normalizeHost(item.host);
      if (!host) continue;
      if (!item.product) {
        notProductHosts.add(host);
        continue;
      }
      registerAuditHost(host, {
        name: item.name ?? null,
        url: item.url ?? null,
        pricingUrl: item.pricingUrl ?? null,
        priceModel: item.model,
        priceQuote: item.quote,
      });
    }
  }

  // Backfill for already-ingested audits that stored markets.hosts / rivalKeywords before business ingestion.
  for (const host of etvByHost.keys()) {
    if (!notProductHosts.has(host)) {
      registerAuditHost(host, {});
    }
  }
  for (const host of keywordsByHost.keys()) {
    if (!notProductHosts.has(host)) {
      registerAuditHost(host, {});
    }
  }

  const orderedAudit = [...auditProducts.values()].sort((left, right) => {
    const sourceRank = (value: SeoProductCompetitor["source"]) =>
      value === "both" ? 0 : 1;
    return (
      sourceRank(left.source) - sourceRank(right.source) ||
      (right.estimatedMonthlyVisits ?? -1) -
        (left.estimatedMonthlyVisits ?? -1) ||
      (right.keywordCount ?? -1) - (left.keywordCount ?? -1) ||
      left.name.localeCompare(right.name)
    );
  });

  const projectOnly: SeoProductCompetitor[] = [];
  for (const tracked of trackedCompetitors) {
    if (matchedTrackedIds.has(tracked.id)) continue;
    const host = tracked.websiteUrl ? normalizeHost(tracked.websiteUrl) : null;
    const auditStatus =
      host && auditProducts.has(host)
        ? "product"
        : host && notProductHosts.has(host)
          ? "not_product"
          : "unchecked";
    projectOnly.push({
      id: tracked.id,
      name: tracked.name,
      host,
      websiteUrl: tracked.websiteUrl,
      pricingUrl: tracked.pricingUrl,
      source: "project",
      priceModel: null,
      priceQuote: null,
      estimatedMonthlyVisits: null,
      keywordCount: null,
      trackedCompetitorId: tracked.id,
      auditStatus,
    });
  }

  projectOnly.sort((left, right) => {
    const statusRank = (value: SeoProductCompetitor["auditStatus"]) =>
      value === "unchecked" ? 0 : 1;
    return (
      statusRank(left.auditStatus) - statusRank(right.auditStatus) ||
      left.name.localeCompare(right.name)
    );
  });

  return [...orderedAudit, ...projectOnly];
}
