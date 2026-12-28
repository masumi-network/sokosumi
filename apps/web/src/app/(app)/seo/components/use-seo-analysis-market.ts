"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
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
  seoAnalysisOptionsStorageKey,
} from "./seo-analysis-market-model";
import { seoKeywordOwn } from "./seo-keyword-rows-model";

/** Setup and review share one market even if browser storage is blocked. */
export function useSeoMarketPreference(
  viewer: string,
  workspace: ProjectSeoWorkspace,
) {
  const key = seoAnalysisOptionsStorageKey(viewer, workspace);
  const read = () => ({
    key,
    saved: readSeoAnalysisOptions(key) as Partial<SeoMarket> | undefined,
  });
  const [preference, setPreference] = useState(read);
  const current = preference.key === key ? preference : read();
  if (current !== preference) setPreference(current);
  function save({ countryCode, languageCode }: SeoMarket) {
    const saved = { countryCode, languageCode };
    setPreference({ key, saved });
    saveSeoAnalysisOptions(key, saved);
  }
  return { ...current, save };
}

export function useSeoAnalysisMarket(
  keywords: readonly SeoAnalysisSavedKeyword[],
  /** The most saved keywords the chosen check type takes. */
  limit?: number,
  /** The market where no saved keyword names one. */
  fallback?: SeoMarket,
  preference?: ReturnType<typeof useSeoMarketPreference>,
  /** The page is still read, and its language can replace the fallback. */
  pending = false,
) {
  const saved = preference?.saved;
  const [edited, setState] =
    useState<ReturnType<typeof initialSeoAnalysisMarket>>();
  // A half chosen while the page is still read: the page can fill only the other half.
  const [early, setEarly] = useState<Partial<SeoMarket>>({});
  const state = edited ?? {
    ...initialSeoAnalysisMarket(keywords, fallback, saved),
    ...early,
  };
  const own = keywords.some(seoKeywordOwn);
  const waits = (key: keyof SeoMarket) =>
    pending && !edited && !own && !saved?.[key] && !early[key];
  const countryPending = waits("countryCode");
  const languagePending = waits("languageCode");
  function setMarket(patch: Partial<SeoMarket>) {
    if (
      (countryPending && !patch.countryCode) ||
      (languagePending && !patch.languageCode)
    ) {
      setEarly({ ...early, ...patch });
      return;
    }
    const next = changeSeoAnalysisMarket(state, patch);
    preference?.save(next);
    setState(next);
  }
  return {
    countryCode: state.countryCode,
    languageCode: state.languageCode,
    countryPending,
    languagePending,
    detecting: countryPending || languagePending,
    /** The reader, a remembered choice or an own keyword names the language. */
    chosen: Boolean(edited || own || saved?.languageCode || early.languageCode),
    keywords: seoAnalysisKeywordDraft(state, keywords, limit),
    setMarket,
    setCountryCode: (countryCode: string) => setMarket({ countryCode }),
    setLanguageCode: (languageCode: string) => setMarket({ languageCode }),
    setKeywords: (value: string) =>
      setState(editSeoAnalysisKeywords(state, value)),
  };
}
