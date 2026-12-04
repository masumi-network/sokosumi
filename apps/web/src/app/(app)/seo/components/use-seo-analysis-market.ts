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
  const [state, setState] = useState(() =>
    initialSeoAnalysisMarket(
      keywords,
      fallback,
      storageKey ? readSeoAnalysisOptions(storageKey) : undefined,
    ),
  );
  return {
    countryCode: state.countryCode,
    languageCode: state.languageCode,
    keywords: seoAnalysisKeywordDraft(state, keywords, limit),
    setCountryCode: (countryCode: string) => {
      if (storageKey) {
        saveSeoAnalysisOptions(storageKey, {
          countryCode,
          languageCode: state.languageCode,
        });
      }
      setState((previous) =>
        changeSeoAnalysisMarket(previous, { countryCode }),
      );
    },
    setLanguageCode: (languageCode: string) => {
      if (storageKey) {
        saveSeoAnalysisOptions(storageKey, {
          countryCode: state.countryCode,
          languageCode,
        });
      }
      setState((previous) =>
        changeSeoAnalysisMarket(previous, { languageCode }),
      );
    },
    setKeywords: (value: string) =>
      setState((previous) => editSeoAnalysisKeywords(previous, value)),
  };
}

/** Persists the reader's Search Console inclusion choice per SEO project. */
export function useSeoIncludeGoogle(storageKey?: string) {
  const [includeGoogle, setIncludeGoogleState] = useState(
    () =>
      (storageKey ? readSeoAnalysisOptions(storageKey)?.includeGoogle : null) ??
      true,
  );
  return [
    includeGoogle,
    (next: boolean) => {
      if (storageKey) {
        saveSeoAnalysisOptions(storageKey, { includeGoogle: next });
      }
      setIncludeGoogleState(next);
    },
  ] as const;
}
