import type {
  ProjectSeoKeyword,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { z } from "zod";
import { formLines, SEO_COUNTRIES, seoScopePage } from "./seo-form-model";
import { seoKeywordOwn } from "./seo-keyword-rows-model";

export type SeoAnalysisSavedKeyword = Pick<
  ProjectSeoKeyword,
  "keyword" | "saved" | "countryCode" | "languageCode" | "version"
>;
export interface SeoAnalysisMarketState {
  countryCode: string;
  languageCode: string;
  drafts: ReadonlyMap<string, string>;
}

function marketKey(
  state: Pick<SeoAnalysisMarketState, "countryCode" | "languageCode">,
) {
  return JSON.stringify([state.countryCode, state.languageCode]);
}

export type SeoMarket = Pick<
  SeoAnalysisMarketState,
  "countryCode" | "languageCode"
>;
const SEO_FALLBACK_MARKET: SeoMarket = {
  countryCode: "US",
  languageCode: "en",
};
/** The market a country domain names. A site on another domain gets the last check's market or the fallback. */
const SEO_DOMAIN_MARKETS: Record<string, SeoMarket> = {
  de: { countryCode: "DE", languageCode: "de" },
  at: { countryCode: "AT", languageCode: "de" },
  ch: { countryCode: "CH", languageCode: "de" },
  fr: { countryCode: "FR", languageCode: "fr" },
  es: { countryCode: "ES", languageCode: "es" },
  it: { countryCode: "IT", languageCode: "it" },
  nl: { countryCode: "NL", languageCode: "nl" },
  br: { countryCode: "BR", languageCode: "pt" },
  pt: { countryCode: "PT", languageCode: "pt" },
  uk: { countryCode: "GB", languageCode: "en" },
};

/** Page language codes a search knows under another code: old Hebrew, and both written forms of Norwegian. */
const SEARCH_LANGUAGE_CODES: Record<string, string> = {
  iw: "he",
  nb: "no",
  nn: "no",
};

/** The country where most readers of a language live, if a check can search there: `ja` names Japan. */
function likelyCountry(languageCode: string) {
  try {
    const { region } = new Intl.Locale(languageCode).maximize();
    return SEO_COUNTRIES.find((country) => country === region);
  } catch {
    // A code Intl does not accept names no country.
    return undefined;
  }
}

/**
 * The market a page locale names: its own region, then the site's country domain. A language alone gives only a
 * likely country, which the reader has to check.
 */
export function localeMarket(
  value: string,
  domain = "",
): { market: SeoMarket; countryGuessed: boolean } {
  const [code, region] = value.split("-");
  const languageCode = SEARCH_LANGUAGE_CODES[code] ?? code;
  const countryCode =
    SEO_COUNTRIES.find((country) => country === region) ??
    SEO_DOMAIN_MARKETS[domain]?.countryCode;
  return {
    market: {
      countryCode:
        countryCode ??
        likelyCountry(languageCode) ??
        SEO_FALLBACK_MARKET.countryCode,
      languageCode,
    },
    countryGuessed: !countryCode,
  };
}

export interface SeoMarketDefault {
  market: SeoMarket;
  /** What names the market: an earlier check, the page's language, the site's country domain, or nothing. */
  source:
    | "check"
    | "page"
    | "domain"
    | "default"
    | "shipping"
    | "traffic"
    | "outcomes";
  /** The page names a language, and neither its region nor the site's domain names a supported country. */
  countryGuessed?: boolean;
}

/**
 * The market a check opens on when no saved keyword names one, so the reader
 * does not have to choose: the newest check's market, then the page's own
 * language, then the country of that page's domain, then US English.
 * The automatic first page check stores US English without asking, so an earlier
 * check in US English never outranks what the page says.
 */
export function seoMarketDefault(
  workspace: Pick<ProjectSeoWorkspace, "observations" | "pages" | "scope">,
  primaryLocale?: string,
  /** The page the check starts on. */
  pageUrl = seoScopePage(workspace)?.url,
): SeoMarketDefault {
  let last: SeoMarket | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;
  for (const row of workspace.observations) {
    const at = new Date(row.observedAt).getTime();
    if (
      at > lastAt &&
      row.languageCode &&
      SEO_COUNTRIES.some((country) => country === row.countryCode)
    ) {
      last = {
        countryCode: row.countryCode ?? "",
        languageCode: row.languageCode,
      };
      lastAt = at;
    }
  }
  if (last && marketKey(last) !== marketKey(SEO_FALLBACK_MARKET))
    return { market: last, source: "check" };
  let domain = "";
  try {
    domain = new URL(pageUrl ?? "").hostname.split(".").at(-1) ?? "";
  } catch {
    // A page without a readable address names no country.
  }
  if (primaryLocale)
    return { ...localeMarket(primaryLocale, domain), source: "page" };
  if (last) return { market: last, source: "default" };
  const named = SEO_DOMAIN_MARKETS[domain];
  return named
    ? { market: named, source: "domain" }
    : { market: SEO_FALLBACK_MARKET, source: "default" };
}

export function seoDefaultMarket(
  ...args: Parameters<typeof seoMarketDefault>
): SeoMarket {
  return seoMarketDefault(...args).market;
}

export function initialSeoAnalysisMarket(
  keywords: readonly SeoAnalysisSavedKeyword[],
  fallback: SeoMarket = { countryCode: "", languageCode: "" },
  saved?: Partial<SeoMarket>,
): SeoAnalysisMarketState {
  // Only the reader's own keywords: the keywords a check tracks from the start never fill a check
  // by themselves, or every check would grow with the last one.
  const first = keywords.find(seoKeywordOwn);
  return {
    countryCode:
      saved?.countryCode ?? first?.countryCode ?? fallback.countryCode,
    languageCode:
      saved?.languageCode ?? first?.languageCode ?? fallback.languageCode,
    drafts: new Map(),
  };
}

const SEO_LANGUAGE_CODE = /^[a-z]{2}$/;
const countrySchema = z.enum(SEO_COUNTRIES);
const languageSchema = z.string().regex(SEO_LANGUAGE_CODE);

export interface SeoAnalysisSavedOptions {
  countryCode?: (typeof SEO_COUNTRIES)[number];
  languageCode?: string;
}

export function seoAnalysisOptionsStorageKey(
  viewerKey: string,
  workspace: Pick<ProjectSeoWorkspace, "projectId" | "auditId">,
) {
  return JSON.stringify([
    "seo-analysis-options",
    viewerKey,
    workspace.projectId,
    workspace.auditId,
  ]);
}

export function seoFreeAnalysisMarket(
  keywords: readonly SeoAnalysisSavedKeyword[],
  fallback: SeoMarket,
): SeoMarket {
  const saved = initialSeoAnalysisMarket(keywords, fallback);
  return SEO_COUNTRIES.some((country) => country === saved.countryCode) &&
    SEO_LANGUAGE_CODE.test(saved.languageCode)
    ? saved
    : fallback;
}

export function readSeoAnalysisOptions(
  key: string,
): SeoAnalysisSavedOptions | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    const result: SeoAnalysisSavedOptions = {};
    const country = countrySchema.safeParse(record.countryCode);
    if (country.success) result.countryCode = country.data;
    const language = languageSchema.safeParse(record.languageCode);
    if (language.success) result.languageCode = language.data;
    return Object.keys(result).length > 0 ? result : undefined;
  } catch {
    return undefined;
  }
}

export function saveSeoAnalysisOptions(
  key: string,
  patch: Partial<{
    countryCode: string;
    languageCode: string;
  }>,
) {
  if (typeof window === "undefined") return;
  try {
    const current = readSeoAnalysisOptions(key) ?? {};
    const next: SeoAnalysisSavedOptions = { ...current };
    let changed = false;
    if (patch.countryCode !== undefined || patch.languageCode !== undefined) {
      const country = countrySchema.safeParse(patch.countryCode);
      const language = languageSchema.safeParse(patch.languageCode);
      if (country.success && language.success) {
        next.countryCode = country.data;
        next.languageCode = language.data;
        changed = true;
      }
    }
    if (!changed) return;
    window.localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // The dialog still works in memory when browser storage is unavailable.
  }
}

/**
 * Same identity as Core's analysis validation. Keep the first saved display text.
 * A check type that takes fewer keywords gets the first saved ones; the reader's own text stays as typed.
 */
export function seoAnalysisKeywordDraft(
  state: SeoAnalysisMarketState,
  keywords: readonly SeoAnalysisSavedKeyword[],
  limit = Number.POSITIVE_INFINITY,
): string {
  const draft = state.drafts.get(marketKey(state));
  if (draft !== undefined) return draft;
  const seen = new Set<string>();
  return formLines(
    keywords
      .filter(
        (row) =>
          seoKeywordOwn(row) &&
          row.countryCode === state.countryCode &&
          row.languageCode === state.languageCode,
      )
      .map((row) => row.keyword)
      .join("\n"),
  )
    .filter((keyword) => {
      const identity = keyword
        .normalize("NFC")
        .toLowerCase()
        .replace(/\s+/g, " ");
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    })
    .slice(0, limit)
    .join("\n");
}

export function changeSeoAnalysisMarket(
  state: SeoAnalysisMarketState,
  market: Partial<Pick<SeoAnalysisMarketState, "countryCode" | "languageCode">>,
): SeoAnalysisMarketState {
  return { ...state, ...market };
}

export function editSeoAnalysisKeywords(
  state: SeoAnalysisMarketState,
  value: string,
): SeoAnalysisMarketState {
  const drafts = new Map(state.drafts);
  drafts.set(marketKey(state), value);
  return { ...state, drafts };
}
