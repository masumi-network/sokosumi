import type { Prisma } from "@sokosumi/database";
import {
  SEO_FULL_AUDIT_MAX_PROVIDER_USD,
  seoAuditSiteHost,
  seoFullAuditAutoPages,
} from "@sokosumi/utils";
import { badRequest } from "@/helpers/error";
import { auditSitemapInput } from "@/lib/seo/audit-sitemap-input";
import type { SeoMonitorPlan } from "@/lib/seo/monitor-plan";
import { seoPageIdentityKey } from "@/lib/seo/related-page-selection";
import { selectedModules } from "@/lib/seo/seo-task-summary";
import {
  hasValidSeoLightAuditScope,
  type RequestSeoAnalysis,
  SEO_LIGHT_AUDIT_SCOPE_MESSAGE,
  SEO_MAX_COMPETITORS,
  SEO_MAX_PAGES,
} from "@/schemas/project-seo.schema";
import { SEO_LIGHT_AUDIT_PRICE } from "@/schemas/seo-audit-price.schema";
import { SEO_MAX_PACKET_CHARS } from "@/schemas/seo-task-pages.schema";
import { normalizeSeoUrl } from "./project-seo-store";
import type { PublicPageGoals } from "./seo-audit-brief-dispatch";

// Same disallowed priced operators as the public worker request protocol.
const PRICED_SEARCH_OPERATOR =
  /(?:^|[\s("'+-])(?:allinanchor|allintext|allintitle|allinurl|cache|define|definition|filetype|id|inanchor|info|intext|intitle|inurl|link|site):/i;
const keywordIdentity = (value: string) =>
  value.normalize("NFC").toLowerCase().trim().replace(/\s+/g, " ");

function normalizeSeedCompetitors(
  seedUrls: readonly string[],
  pageUrls: readonly string[],
): string[] {
  const ownHosts = new Set(
    pageUrls.flatMap((url) => {
      try {
        return [
          new URL(url).hostname
            .toLowerCase()
            .replace(/^www\./, "")
            .replace(/\.$/, ""),
        ];
      } catch {
        return [];
      }
    }),
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of seedUrls) {
    try {
      const normalized = normalizeSeoUrl(raw);
      const host = new URL(normalized).hostname
        .toLowerCase()
        .replace(/^www\./, "")
        .replace(/\.$/, "");
      if (
        !host ||
        !host.includes(".") ||
        /^\d+(?:\.\d+){3}$/.test(host) ||
        host.endsWith(".local") ||
        host.endsWith(".internal") ||
        ownHosts.has(host) ||
        [...ownHosts].some((own) => host.endsWith(`.${own}`)) ||
        seen.has(host)
      ) {
        continue;
      }
      seen.add(host);
      out.push(normalized);
      if (out.length >= SEO_MAX_COMPETITORS) break;
    } catch {
      // Skip malformed or credential-bearing project competitor URLs cleanly.
    }
  }
  return out;
}

/** The Task packet the SEO worker reads. Refuse it here when the worker would refuse it. */
export function seoTaskPacket(
  input: RequestSeoAnalysis,
  pageUrls: string[],
  requestId: string,
  context?: PublicPageGoals,
  monitor?: SeoMonitorPlan,
  excludePageUrls: string[] = [],
  seedCompetitors: readonly string[] = [],
): Prisma.InputJsonObject {
  if (
    Boolean(input.sharedBrief) !== Boolean(context) ||
    (context && input.kind !== "audit_full")
  )
    throw badRequest("Choose shared page goals for one full audit only");
  const price =
    input.fullAuditPrice ??
    (input.fullAuditCredits === undefined
      ? undefined
      : { kind: "fixed", credits: input.fullAuditCredits });
  if (
    input.kind === "audit_full" &&
    price &&
    new Set(pageUrls.map(seoPageIdentityKey)).size !== pageUrls.length
  )
    throw badRequest(
      "Select each audit page once, including equivalent URL encodings",
    );
  // Fixed, capped and previously approved monitors keep the original page limits.
  const legacyPages = Math.max(0, Math.min(4, SEO_MAX_PAGES - pageUrls.length));
  const quoted = input.fullAuditPrice;
  const maximum =
    quoted && quoted.maxCredits === undefined
      ? seoFullAuditAutoPages(
          pageUrls.length,
          quoted.version === 2 ? quoted.markets.length : 0,
        )
      : legacyPages;
  const autoPages = monitor
    ? Math.min(monitor.autoPages ?? legacyPages, maximum)
    : maximum;
  const normalizedSeeds =
    input.kind === "audit_full" && seedCompetitors.length
      ? normalizeSeedCompetitors(seedCompetitors, pageUrls)
      : [];
  const buildFullPacket = (competitors: string[]): Prisma.InputJsonObject => ({
    version: context ? 2 : 1,
    ...(context ? { context } : {}),
    requestId,
    pageUrls,
    ...(price ? { price, inspectRelated: true } : {}),
    // The worker adds pages only with this count. The stored request freezes it for the import.
    ...(price && autoPages ? { autoPages } : {}),
    // A page that a sibling audit of the batch reads is never added here too, so no page is paid for twice.
    ...(price && autoPages && excludePageUrls.length
      ? { excludePageUrls }
      : {}),
    ...auditSitemapInput(input, pageUrls),
    ...(input.keywords[0] ? { keyword: input.keywords[0] } : {}),
    ...(competitors.length ? { competitors } : {}),
    countryCode: input.countryCode,
    languageCode: input.languageCode,
    ...(input.fullAuditLimits ? { limits: input.fullAuditLimits } : {}),
  });
  let packet: Prisma.InputJsonObject =
    input.kind === "audit_full"
      ? buildFullPacket(normalizedSeeds)
      : {
          version: 1,
          requestId,
          kind: input.kind,
          ...(input.lightAudit && {
            lightAudit: true,
            price: monitor?.lightAuditPrice ?? SEO_LIGHT_AUDIT_PRICE,
          }),
          pageUrls,
          competitorUrls: input.competitorUrls.map(normalizeSeoUrl),
          keywords: input.keywords,
          countryCode: input.countryCode,
          languageCode: input.languageCode,
          devices: input.devices,
          ...(input.analyses ? { analyses: input.analyses } : {}),
          budget: {
            maxPages: pageUrls.length,
            maxKeywords: input.keywords.length,
            maxCompetitors: input.competitorUrls.length,
            maxProviderCalls: input.maxProviderCalls,
          },
        };
  // Trim optional seed competitors before failing the packet length guard so tracked competitors never block an audit.
  if (
    input.kind === "audit_full" &&
    normalizedSeeds.length &&
    JSON.stringify(packet).length > SEO_MAX_PACKET_CHARS
  ) {
    let trimmed = normalizedSeeds.slice(0, -1);
    while (trimmed.length) {
      const candidate = buildFullPacket(trimmed);
      if (JSON.stringify(candidate).length <= SEO_MAX_PACKET_CHARS) {
        packet = candidate;
        break;
      }
      trimmed = trimmed.slice(0, -1);
    }
    if (!trimmed.length) packet = buildFullPacket([]);
  }
  if (JSON.stringify(packet).length > SEO_MAX_PACKET_CHARS)
    throw badRequest(
      "The SEO request is too long for the worker. Use shorter URLs or fewer pages, keywords or competitors",
    );
  return packet;
}

export function validateSeoAnalysis(
  input: RequestSeoAnalysis,
  pageUrls: string[],
): void {
  if (!hasValidSeoLightAuditScope(input))
    throw badRequest(SEO_LIGHT_AUDIT_SCOPE_MESSAGE);
  if (
    (input.allowLimitedAudit ||
      input.searchConsolePropertyId ||
      input.includeSitemaps ||
      input.includePropertyTotals) &&
    input.kind !== "audit_full"
  )
    throw badRequest("Search Console audit choices apply only to a full audit");
  auditSitemapInput(input, pageUrls);
  if (!pageUrls.length || pageUrls.length > SEO_MAX_PAGES)
    throw badRequest("Select between one and ten pages for an analysis");
  if (new Set(input.devices).size !== input.devices.length)
    throw badRequest("Select each device once");
  if (
    new Set(input.keywords.map(keywordIdentity)).size !== input.keywords.length
  )
    throw badRequest("Select each keyword once");
  if (input.keywords.some((word) => PRICED_SEARCH_OPERATOR.test(word)))
    throw badRequest("Remove the search operator from the keyword");
  if (input.analyses && new Set(input.analyses).size !== input.analyses.length)
    throw badRequest("Select each analysis once");
  if (
    new Set(input.competitorUrls.map(normalizeSeoUrl)).size !==
    input.competitorUrls.length
  )
    throw badRequest("Select each competitor once");
  if (input.kind === "audit_full") {
    if (
      (input.fullAuditPrice || input.fullAuditCredits !== undefined) &&
      (input.fullAuditLimits?.usd ?? 0) > SEO_FULL_AUDIT_MAX_PROVIDER_USD
    )
      throw badRequest(
        "The full-audit data budget exceeds the provider allowance",
      );
    if (input.analyses || input.competitorUrls.length)
      throw badRequest("Full audits cannot use focused analysis options");
    if (input.keywords.length > 1)
      throw badRequest("A full audit accepts one optional target keyword");
    if (input.devices.length !== 2)
      throw badRequest("A full audit checks both mobile and desktop");
    if (
      new Set(pageUrls.map((url) => seoAuditSiteHost(url) ?? new URL(url).host))
        .size !== 1
    )
      throw badRequest("A full related-page audit uses pages on the same host");
    return;
  }
  if (input.fullAuditPrice || input.fullAuditCredits !== undefined)
    throw badRequest("A full-audit price applies only to full audits");
  if (input.fullAuditLimits)
    throw badRequest("Full-audit limits apply only to full audits");
  const modules = selectedModules(input);
  if (input.kind !== "audit_lite" && input.analyses)
    throw badRequest("Choose individual checks only for Audit Lite");
  if (modules.includes("keyword.refresh") && !input.keywords.length)
    throw badRequest("Add keywords for a ranking refresh");
  if (!modules.includes("links.refresh") && input.competitorUrls.length)
    throw badRequest("Competitor targets require a links refresh");
  const calls =
    (modules.includes("keyword.refresh")
      ? input.keywords.length * input.devices.length
      : 0) +
    (modules.includes("links.refresh")
      ? pageUrls.length + input.competitorUrls.length
      : 0);
  if (calls > input.maxProviderCalls)
    throw badRequest("The selected checks exceed the provider-call budget");
  if (
    input.competitorUrls.some((url) => pageUrls.includes(normalizeSeoUrl(url)))
  )
    throw badRequest("An owned page cannot also be a competitor target");
}
