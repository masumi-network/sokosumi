"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { AGENT_TILE_GRID_CLASS } from "@/components/agents/directory/agent-tile";
import { AgentsNote } from "@/components/agents/directory/agents-page";
import {
  usePageListSearch,
  usePageSearchQuery,
} from "@/components/page-list-search";

export interface SearchableTile {
  primary: (string | null | undefined)[];
  secondary?: (string | null | undefined)[];
  /** The rendered `li`, so its translations and actions stay on the server. */
  content: ReactNode;
}

/** A section's cards, narrowed by the page's one search. */
export function SearchableTiles({
  tiles,
  children,
}: {
  tiles: SearchableTile[];
  /** Cards that are no result, such as "set up your own bot". */
  children?: ReactNode;
}) {
  const t = useTranslations("App.Agents.Directory");
  const query = usePageSearchQuery();
  const shown = usePageListSearch(tiles, (tile) => tile);

  if (query && shown.length === 0)
    return <AgentsNote>{t("noMatch")}</AgentsNote>;
  return (
    <ul className={AGENT_TILE_GRID_CLASS}>
      {shown.map((tile) => tile.content)}
      {query ? null : children}
    </ul>
  );
}
