import { useTranslations } from "next-intl";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { SeoPageLink, SeoSection } from "./seo-shared";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** The brief's ranked pages in the audit's scope and page filter. A date range reads past checks: the brief is today's. */
export function seoBriefPriorities(model: SeoWorkspaceModel) {
  if (model.filters.from || model.filters.to) return [];
  return (
    model.brief?.data?.priorities?.filter(
      (p) =>
        model.data.scope.pageIds.includes(p.pageId) &&
        (!model.filters.pageId || p.pageId === model.filters.pageId),
    ) ?? []
  );
}

export function SeoPriorities({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const priorities = seoBriefPriorities(model);
  if (!priorities.length) return null;
  return (
    <SeoSection title={t("brief.priority")}>
      <div className={cn(HOLDER_ITEM_CLASS, "space-y-5 p-4 sm:p-6")}>
        <section aria-label={t("brief.priority")}>
          <ol className="divide-y">
            {priorities.map((p) => {
              const page = model.data.pages.find(
                (item) => item.id === p.pageId,
              );
              return (
                <li key={p.pageId} className="space-y-2 py-3 first:pt-0">
                  <p lang="en" className="text-sm font-medium">
                    {p.nextStep}
                  </p>
                  {page && <SeoPageLink url={page.url} label={page.label} />}
                  {p.why.length > 0 && (
                    <ul
                      lang="en"
                      className="space-y-1 text-sm text-muted-foreground"
                    >
                      {p.why.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      </div>
    </SeoSection>
  );
}
