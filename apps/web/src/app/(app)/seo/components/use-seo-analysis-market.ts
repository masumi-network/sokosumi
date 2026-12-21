"use client";

import { useState } from "react";
import {
  changeSeoAnalysisMarket,
  editSeoAnalysisKeywords,
  initialSeoAnalysisMarket,
  readSeoAnalysisOptions,
  type SeoAnalysisSavedKeyword,
  type SeoMarket,
  saveSeoAnalysisOptions,
  seoAnalysisKeywordDraft,
} from "./seo-analysis-market-model";

export function useSeoAnalysisMarket(
  keywords: readonly SeoAnalysisSavedKeyword[],
  /** The most saved keywords the chosen check type takes. */
  limit?: number,
  /** The market where no saved keyword names one. */
  fallback?: SeoMarket,
  /** Per-project storage key for remembering the reader's last-chosen market. */
  storageKey?: string,
) {
  const [saved] = useState(() =>
    storageKey ? readSeoAnalysisOptions(storageKey) : undefined,
  );
  const [edited, setState] =
    useState<ReturnType<typeof initialSeoAnalysisMarket>>();
  const state = edited ?? initialSeoAnalysisMarket(keywords, fallback, saved);
  function setMarket(patch: Partial<SeoMarket>) {
    const next = changeSeoAnalysisMarket(state, patch);
    if (storageKey)
      saveSeoAnalysisOptions(storageKey, {
        countryCode: next.countryCode,
        languageCode: next.languageCode,
      });
    setState(next);
  }
  return {
    countryCode: state.countryCode,
    languageCode: state.languageCode,
    keywords: seoAnalysisKeywordDraft(state, keywords, limit),
    setMarket,
    setCountryCode: (countryCode: string) => setMarket({ countryCode }),
    setLanguageCode: (languageCode: string) => setMarket({ languageCode }),
    setKeywords: (value: string) =>
      setState(editSeoAnalysisKeywords(state, value)),
  };
}
