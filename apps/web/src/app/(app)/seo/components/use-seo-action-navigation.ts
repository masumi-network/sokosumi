"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useRef, useState } from "react";
import { seoActionKey } from "@/lib/actions/seo/types";
import { SEO_FILTER_RESETS, type useSeoFilters } from "./use-seo-filters";

export type SeoMoveTarget =
  | { kind: "content"; id: string }
  | { kind: "seasonal"; keyword: string };

/** Keep jump targets local. Keyword text and action identifiers stay out of shared URLs. */
export function useSeoActionNavigation(
  data: ProjectSeoWorkspace,
  {
    filters,
    setFilters,
  }: Pick<ReturnType<typeof useSeoFilters>, "filters" | "setFilters">,
) {
  const [shownMove, setShownMove] = useState<SeoMoveTarget | null>(null);
  const [shownStrategy, setShownStrategy] = useState<
    false | "strategy" | "list"
  >(false);
  // Only an explicit jump may move focus. Restoring a tab or a URL must not.
  const requestedSection = useRef<"promotion" | "dismissed" | null>(null);
  function showStrategy(places: boolean) {
    requestedSection.current = places ? "promotion" : null;
    setShownStrategy(places ? false : "strategy");
    void setFilters({
      ...SEO_FILTER_RESETS.actions,
      actions: places ? "promotion" : "fixes",
    });
  }
  function showActions() {
    setShownStrategy("list");
    void setFilters({ ...SEO_FILTER_RESETS.actions, actions: null });
  }
  const [shownAction, setShownAction] = useState<string | null>(null);
  const [highlightedAction, setHighlightedAction] = useState<string | null>(
    null,
  );
  const [prevTab, setPrevTab] = useState(filters.tab);
  const hasActionKey = (key: string) =>
    data.actions.some((action) => seoActionKey(action) === key);
  if (prevTab !== filters.tab) {
    setPrevTab(filters.tab);
    if (prevTab === "actions") {
      setShownMove(null);
      if (shownAction !== null) setShownAction(null);
      if (highlightedAction !== null) setHighlightedAction(null);
      if (shownStrategy !== false) setShownStrategy(false);
    }
  } else if (filters.tab === "actions") {
    // Clear the request when the action leaves the list (even if it was the last action and the list unmounts).
    if (shownAction !== null && !hasActionKey(shownAction))
      setShownAction(null);
    if (highlightedAction !== null && !hasActionKey(highlightedAction))
      setHighlightedAction(null);
  }
  const showAction = (key: string) => {
    setHighlightedAction(null);
    setShownAction(key);
    void setFilters({ ...SEO_FILTER_RESETS.actions, actions: "fixes" });
  };
  const highlightAction = (key: string) => {
    setShownAction(null);
    setHighlightedAction(key);
    void setFilters({ ...SEO_FILTER_RESETS.actions, actions: "fixes" });
  };
  return {
    requestedSection,
    shownMove,
    setShownMove,
    shownStrategy,
    setShownStrategy,
    showStrategy,
    showActions,
    shownAction,
    setShownAction,
    showAction,
    highlightedAction,
    setHighlightedAction,
    highlightAction,
  };
}
