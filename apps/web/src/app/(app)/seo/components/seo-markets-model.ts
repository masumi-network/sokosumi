import type { ProjectSeoWorkspace } from "@sokosumi/core-client";

/** Search Console's key for impressions it names no country for. */
export const SEO_UNKNOWN_COUNTRY = "ZZZ";

/** The alpha-2 region of a stored country key: Kosovo stays Google's XKX, as it has no ISO alpha-2 code (XK is user-assigned). */
export const seoCountryRegion = (key: string) => (key === "XKX" ? "XK" : key);

export const countryName = (code: string, locale = "en") => {
  const regions = new Intl.DisplayNames([locale], { type: "region" });
  const region = seoCountryRegion(code);
  return /^[A-Z]{2}$/.test(region) ? (regions.of(region) ?? code) : code;
};
export const marketName = (country: string, language: string, locale = "en") =>
  [
    countryName(country, locale),
    /^[a-z]{2,3}$/i.test(language)
      ? (new Intl.DisplayNames([locale], { type: "language" }).of(language) ??
        language)
      : language,
  ].join(" · ");

export function seoMarketEvidence(
  data: ProjectSeoWorkspace,
  pageId?: string | null,
) {
  const selected = new Set(pageId ? [pageId] : data.scope.pageIds);
  const observations = data.observations
    .filter(
      (observation) =>
        observation.pageIds.length &&
        observation.pageIds.every((id) => selected.has(id)),
    )
    .sort(
      (a, b) =>
        new Date(b.observedAt).valueOf() - new Date(a.observedAt).valueOf(),
    );
  const strategy = data.strategy;
  const site =
    !pageId || observations.some((o) => o.id === strategy?.observationId)
      ? strategy
      : null;
  const page = observations.find((o) => o.pageMarketEvidence);
  const selectedUrls = new Set(
    data.pages.filter((p) => selected.has(p.id)).map((p) => p.url),
  );
  const captured = new Map(
    data.auditSearchConsole
      ?.filter(
        (e) =>
          e.countries &&
          e.coverage !== "unavailable" &&
          e.pageUrls.length &&
          e.pageUrls.every((url) => selectedUrls.has(url)),
      )
      .map((e) => [e.taskId, e]),
  );
  // The comparison may belong to an older full audit. Never borrow a more recent
  // report's Google metrics, even if the country and selected URLs match.
  const strategyTask = observations.find(
    (o) => o.kind === "audit_full" && o.id === site?.observationId,
  )?.sourceTaskId;
  const rankingSearch = strategyTask ? captured.get(strategyTask) : undefined;
  const observation = observations.find(
    (o) =>
      o.kind === "audit_full" &&
      o.countryCode &&
      o.sourceTaskId &&
      captured.has(o.sourceTaskId),
  );
  const evidence = observation?.sourceTaskId
    ? captured.get(observation.sourceTaskId)
    : undefined;
  const primaryCountryCode =
    observation?.countryCode ??
    site?.markets?.rows.find((row) => row.start)?.country ??
    null;
  const primaryRegion = observation?.countryCode
    ? seoCountryRegion(observation.countryCode)
    : null;
  const primaryRow =
    evidence?.countries?.rows.find(
      (row) => seoCountryRegion(row.key) === primaryRegion,
    ) ?? null;
  const foreign =
    evidence?.countries?.rows
      .filter(
        (row) =>
          seoCountryRegion(row.key) !== primaryRegion &&
          row.key !== SEO_UNKNOWN_COUNTRY &&
          (row.impressions > 0 || row.clicks > 0),
      )
      .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks) ??
    [];
  const primaryImpressions = primaryRow?.impressions ?? 0;
  const foreignImpressions = foreign.reduce(
    (sum, row) => sum + row.impressions,
    0,
  );
  // Rows Search Console names no country for (ZZZ) stay out of the shares; the card says how many impressions that leaves out.
  const unidentifiedImpressions =
    evidence?.countries?.rows
      .filter((row) => row.key === SEO_UNKNOWN_COUNTRY)
      .reduce((sum, row) => sum + row.impressions, 0) ?? 0;
  const totalImpressions = primaryImpressions + foreignImpressions;
  const internationalShare =
    totalImpressions > 0 && primaryRow
      ? foreignImpressions / totalImpressions
      : null;
  const primaryShare =
    internationalShare !== null ? 1 - internationalShare : null;
  const foreignWithShare = foreign.map((row) => ({
    ...row,
    share: totalImpressions > 0 ? row.impressions / totalImpressions : null,
  }));
  const candidates = site?.markets?.rows.filter((row) => row.candidate) ?? [];
  const rows = site?.markets?.rows ?? [];
  const primaryLanguage = rows.find((row) => row.start)?.language;
  const compareLanguages = rows.some(
    (row) =>
      row.language !== primaryLanguage &&
      (row.candidate || row.hasLanguage || row.regionVersion),
  );
  const languages = compareLanguages
    ? rows.filter(
        (row) =>
          !row.candidate && (row.regionVersion || row.hasLanguage || row.start),
      )
    : [];
  const others = rows.filter(
    (row) => !row.candidate && !languages.includes(row),
  );
  const versions = page?.pageMarketEvidence?.regionalVersions ?? [];
  const pageUrl =
    page && data.pages.find(({ id }) => id === page.pageIds[0])?.url;
  return {
    site,
    page,
    pageUrl,
    evidence,
    rankingSearch,
    foreign: foreignWithShare,
    primaryCountryCode,
    primaryRow,
    primaryImpressions,
    foreignImpressions,
    unidentifiedImpressions,
    totalImpressions,
    primaryShare,
    internationalShare,
    candidates,
    languages,
    others,
    versions,
  };
}

/** The markets section has something to show: page or site evidence, or the audit's countries. */
export function seoMarketsShown(
  market: Pick<
    ReturnType<typeof seoMarketEvidence>,
    "page" | "site" | "evidence"
  >,
) {
  return Boolean(market.page || market.site || market.evidence?.countries);
}
