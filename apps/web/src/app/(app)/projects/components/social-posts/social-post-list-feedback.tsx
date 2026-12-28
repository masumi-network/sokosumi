import { useTranslations } from "next-intl";
import { parseAsString, useQueryState } from "nuqs";
import { PageEmpty } from "@/components/common/page-empty";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export function SocialPostNoMatches() {
  const t = useTranslations("App.PageSearch");
  // The search runs on the server, so clearing it asks for the page again.
  const [query, setQuery] = useQueryState(
    "q",
    parseAsString.withDefault("").withOptions({ shallow: false }),
  );
  return (
    <PageEmpty
      kind="none"
      title={t("noMatches")}
      description={t("noMatchesDescription", { query: query.trim() })}
      action={
        <Button
          type="button"
          variant="outline"
          onClick={() => void setQuery(null)}
        >
          {t("clear")}
        </Button>
      }
    />
  );
}

/** Same boxes as a list row so Load more does not jump the page. */
export function SocialPostRowSkeleton() {
  return (
    <li
      aria-hidden
      className="bg-background border-border flex items-start gap-3 rounded-lg border p-3"
      data-testid="social-post-row-skeleton"
    >
      <Skeleton className="size-9 shrink-0 rounded-md" />
      <div className="min-w-48 flex-1 space-y-1.5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-3 w-24" />
      </div>
    </li>
  );
}
