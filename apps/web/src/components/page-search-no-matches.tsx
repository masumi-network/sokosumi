"use client";

import { useTranslations } from "next-intl";
import { PageEmpty } from "@/components/common/page-empty";
import { usePageSearchControl } from "@/components/page-list-search";
import { Button } from "@/components/ui/button";

/** Stands in for the page's lists once none of them holds a match. */
export function PageSearchNoMatches() {
  const t = useTranslations("App.PageSearch");
  const { query, clear, hits, partial } = usePageSearchControl();
  if (!query || hits > 0 || partial) return null;
  return (
    <PageEmpty
      kind="none"
      title={t("noMatches")}
      description={t("noMatchesDescription", { query })}
      action={
        clear ? (
          <Button variant="outline" onClick={clear}>
            {t("clear")}
          </Button>
        ) : null
      }
    />
  );
}
