import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changeSeoAnalysisMarket,
  editSeoAnalysisKeywords,
  initialSeoAnalysisMarket,
  localeMarket,
  readSeoAnalysisOptions,
  saveSeoAnalysisOptions,
  seoAnalysisKeywordDraft,
  seoAnalysisOptionsStorageKey,
  seoDefaultMarket,
  seoMarketDefault,
} from "./seo-analysis-market-model";
import { SEO_COUNTRIES } from "./seo-form-model";

const KEYWORDS = [
  {
    keyword: "Akku Zustand",
    countryCode: "DE",
    languageCode: "de",
    saved: true,
    version: 1,
  },
  {
    keyword: "AKKU   ZUSTAND",
    countryCode: "DE",
    languageCode: "de",
    saved: true,
    version: 1,
  },
  {
    keyword: "battery health",
    countryCode: "US",
    languageCode: "en",
    saved: true,
    version: 1,
  },
  {
    keyword: "battery charge",
    countryCode: "US",
    languageCode: "en",
    saved: false,
    version: 1,
  },
  {
    keyword: "Akkuzustand",
    countryCode: "US",
    languageCode: "de",
    saved: true,
    version: 1,
  },
];

describe("SEO analysis keyword market drafts", () => {
  it("cuts the saved keywords to what the check type takes, and leaves typed text alone", () => {
    const us = changeSeoAnalysisMarket(initialSeoAnalysisMarket(KEYWORDS), {
      countryCode: "US",
      languageCode: "en",
    });
    const saved = [
      ...KEYWORDS,
      {
        keyword: "battery wear",
        countryCode: "US",
        languageCode: "en",
        saved: true,
        version: 1,
      },
    ];
    expect(seoAnalysisKeywordDraft(us, saved)).toBe(
      "battery health\nbattery wear",
    );
    expect(seoAnalysisKeywordDraft(us, saved, 1)).toBe("battery health");
    const typed = editSeoAnalysisKeywords(us, "one\ntwo");
    expect(seoAnalysisKeywordDraft(typed, saved, 1)).toBe("one\ntwo");
  });

  it("prefills only exact saved market identities and deduplicates observed device rows", () => {
    const initial = initialSeoAnalysisMarket(KEYWORDS);
    expect(seoAnalysisKeywordDraft(initial, KEYWORDS)).toBe("Akku Zustand");
    const us = changeSeoAnalysisMarket(initial, {
      countryCode: "US",
      languageCode: "en",
    });
    expect(seoAnalysisKeywordDraft(us, KEYWORDS)).toBe("battery health");
    expect(
      seoAnalysisKeywordDraft(
        changeSeoAnalysisMarket(us, { languageCode: "de" }),
        KEYWORDS,
      ),
    ).toBe("Akkuzustand");
    expect(
      seoAnalysisKeywordDraft(
        changeSeoAnalysisMarket(us, { languageCode: "es" }),
        KEYWORDS,
      ),
    ).toBe("");
    const unicode = ["Café", "Cafe\u0301"].map((keyword) => ({
      ...KEYWORDS[0],
      keyword,
    }));
    expect(seoAnalysisKeywordDraft(initial, unicode)).toBe("Café");
  });

  it("preserves edited and intentionally empty drafts without mutating the earlier market state", () => {
    const initial = initialSeoAnalysisMarket(KEYWORDS);
    const edited = editSeoAnalysisKeywords(
      initial,
      "Mein Entwurf\nZweiter Begriff",
    );
    const us = changeSeoAnalysisMarket(edited, {
      countryCode: "US",
      languageCode: "en",
    });
    const emptied = editSeoAnalysisKeywords(us, "");
    expect(seoAnalysisKeywordDraft(emptied, KEYWORDS)).toBe("");
    const de = changeSeoAnalysisMarket(emptied, {
      countryCode: "DE",
      languageCode: "de",
    });
    expect(seoAnalysisKeywordDraft(de, KEYWORDS)).toBe(
      "Mein Entwurf\nZweiter Begriff",
    );
    expect(seoAnalysisKeywordDraft(initial, KEYWORDS)).toBe("Akku Zustand");
    expect(initial.drafts.size).toBe(0);
  });

  it("leaves the keywords a check tracks from the start out of the next check", () => {
    // No choice of the reader is stored (version 0).
    const fromCheck = KEYWORDS.map((row) => ({ ...row, version: 0 }));
    const initial = initialSeoAnalysisMarket(fromCheck, {
      countryCode: "US",
      languageCode: "en",
    });
    expect(initial).toMatchObject({ countryCode: "US", languageCode: "en" });
    expect(seoAnalysisKeywordDraft(initial, fromCheck)).toBe("");
    // The reader's own keyword of the market still fills the field.
    expect(
      seoAnalysisKeywordDraft(initial, [
        ...fromCheck,
        {
          keyword: "battery wear",
          countryCode: "US",
          languageCode: "en",
          saved: true,
          version: 3,
        },
      ]),
    ).toBe("battery wear");
  });

  it("does not infer a market from unsaved measurements", () => {
    const initial = initialSeoAnalysisMarket(
      KEYWORDS.map((row) => ({ ...row, saved: false })),
    );
    expect(initial.countryCode).toBe("");
    expect(initial.languageCode).toBe("");
    expect(seoAnalysisKeywordDraft(initial, KEYWORDS)).toBe("");
  });
});

describe("SEO check default market", () => {
  const page = (id: string, url: string) => ({ id, url });
  const workspace = (
    pages: { id: string; url: string }[],
    observations: object[] = [],
  ) =>
    ({
      pages,
      scope: { pageIds: pages.map((row) => row.id) },
      observations,
    }) as unknown as Parameters<typeof seoDefaultMarket>[0];

  it("uses the page language and preserves regional choices", () => {
    expect(
      seoDefaultMarket(workspace([page("a", "https://example.co.uk/")]), "en"),
    ).toEqual({ countryCode: "GB", languageCode: "en" });
    expect(
      seoDefaultMarket(workspace([page("a", "https://example.com/")]), "pt-BR"),
    ).toEqual({ countryCode: "BR", languageCode: "pt" });
    expect(
      seoDefaultMarket(workspace([page("a", "https://example.com/")]), "de"),
    ).toEqual({ countryCode: "DE", languageCode: "de" });
  });
  it.each([
    // A region or a country domain names the country; a language alone gives a likely one.
    ["de-AT", "com", "AT", false],
    ["de", "ch", "CH", false],
    ["de", "com", "DE", true],
    ["pt", "com", "BR", true],
    ["en-AU", "com", "US", true],
    // A likely country counts only when a check can search there.
    ...[
      ["ja", "JP"],
      ["ko", "KR"],
      ["sv", "SE"],
      ["pl", "PL"],
    ].map(
      ([language, country]) =>
        [
          language,
          "com",
          SEO_COUNTRIES.find((code) => code === country) ?? "US",
          true,
        ] as const,
    ),
  ] as const)(
    "reads %s on .%s as a page for %s (guessed: %s)",
    (locale, domain, countryCode, countryGuessed) => {
      expect(localeMarket(locale, domain)).toEqual({
        market: { countryCode, languageCode: locale.split("-")[0] },
        countryGuessed,
      });
    },
  );
  it("lets the page's language win over an earlier check in US English only", () => {
    const pages = [page("a", "https://example.com/")];
    const check = (countryCode: string, languageCode: string) => ({
      observedAt: new Date("2026-02-01T00:00:00Z"),
      countryCode,
      languageCode,
    });
    expect(
      seoMarketDefault(workspace(pages, [check("US", "en")]), "de"),
    ).toMatchObject({
      market: { countryCode: "DE", languageCode: "de" },
      source: "page",
    });
    expect(
      seoMarketDefault(workspace(pages, [check("FR", "fr")]), "de"),
    ).toEqual({
      market: { countryCode: "FR", languageCode: "fr" },
      source: "check",
    });
    // The old Hebrew code gets its current one.
    expect(seoMarketDefault(workspace(pages), "iw").market.languageCode).toBe(
      "he",
    );
  });
  it("takes the newest check's market, then the country of the page's domain, then US English", () => {
    expect(
      seoDefaultMarket(workspace([page("a", "https://example.com/")])),
    ).toEqual({ countryCode: "US", languageCode: "en" });
    expect(
      seoDefaultMarket(workspace([page("a", "https://www.beispiel.at/x")])),
    ).toEqual({ countryCode: "AT", languageCode: "de" });
    // The newest check decides, in whatever order Core lists them. A check without a language,
    // or in a country the form cannot choose, does not.
    const checks = [
      {
        observedAt: new Date("2026-02-01T00:00:00Z"),
        countryCode: "FR",
        languageCode: "fr",
      },
      {
        observedAt: new Date("2026-03-01T00:00:00Z"),
        countryCode: "DE",
        languageCode: null,
      },
      {
        observedAt: new Date("2026-04-01T00:00:00Z"),
        countryCode: "JP",
        languageCode: "ja",
      },
      {
        observedAt: new Date("2026-01-01T00:00:00Z"),
        countryCode: "ES",
        languageCode: "es",
      },
    ];
    expect(
      seoDefaultMarket(workspace([page("a", "https://beispiel.de/")], checks)),
    ).toEqual({ countryCode: "FR", languageCode: "fr" });
  });

  it("reads the domain of a selected page, not of a page outside the selection", () => {
    const data = workspace([
      page("a", "https://example.fr/"),
      page("b", "https://example.it/"),
    ]);
    data.scope.pageIds = ["b"];
    expect(seoDefaultMarket(data)).toEqual({
      countryCode: "IT",
      languageCode: "it",
    });
    // A page without a readable address names no country.
    expect(seoDefaultMarket(workspace([page("a", "not a url")]))).toEqual({
      countryCode: "US",
      languageCode: "en",
    });
  });
});

describe("SEO analysis remembered options", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        clear: () => store.clear(),
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists valid market and Google choices per project while ignoring partial or corrupt values", () => {
    const key = seoAnalysisOptionsStorageKey("org:user", {
      projectId: "proj-1",
      auditId: "audit-1",
    });
    const otherKey = seoAnalysisOptionsStorageKey("org:user", {
      projectId: "proj-2",
      auditId: null,
    });
    // Rejecting a partial market (valid country + 1-char language) on an empty key must not write a half-pair to storage.
    saveSeoAnalysisOptions(otherKey, { countryCode: "DE", languageCode: "f" });
    expect(store.has(otherKey)).toBe(false);

    saveSeoAnalysisOptions(key, {
      countryCode: "GB",
      languageCode: "en",
    });
    // Typing an intermediate 1-char language code must not overwrite the saved valid market pair.
    saveSeoAnalysisOptions(key, { countryCode: "GB", languageCode: "f" });
    expect(readSeoAnalysisOptions(key)).toEqual({
      countryCode: "GB",
      languageCode: "en",
    });
    expect(readSeoAnalysisOptions(otherKey)).toBeUndefined();

    // Corrupt JSON is safely ignored, and one invalid field does not discard valid sibling fields.
    store.set(otherKey, "{not-json");
    expect(readSeoAnalysisOptions(otherKey)).toBeUndefined();
    store.set(
      otherKey,
      JSON.stringify({
        countryCode: "ZZ",
        includeGoogle: false,
        languageCode: "fr",
      }),
    );
    expect(readSeoAnalysisOptions(otherKey)).toEqual({
      languageCode: "fr",
    });
  });

  it("handles SSR (no window) and throwing storage gracefully", () => {
    const key = seoAnalysisOptionsStorageKey("org:user", {
      projectId: "proj-ssr",
      auditId: null,
    });
    vi.stubGlobal("window", undefined);
    expect(() =>
      saveSeoAnalysisOptions(key, { countryCode: "GB", languageCode: "en" }),
    ).not.toThrow();
    expect(readSeoAnalysisOptions(key)).toBeUndefined();

    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
    });
    expect(() =>
      saveSeoAnalysisOptions(key, { countryCode: "GB", languageCode: "en" }),
    ).not.toThrow();
    expect(readSeoAnalysisOptions(key)).toBeUndefined();
  });
});
