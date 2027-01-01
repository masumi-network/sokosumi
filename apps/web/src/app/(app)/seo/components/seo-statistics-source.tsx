"use client";

import { RotateCw } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SeoField, SeoSelect } from "./seo-form-fields";
import type { SeoSourceCaption } from "./seo-source-row";
import { SEO_DEFAULT_STATISTICS_DAYS } from "./seo-statistics-model";
import type { useSeoStatistics } from "./use-seo-statistics";

export type SeoStatisticsForm = ReturnType<typeof useSeoStatistics>;

/** The property a connected source reads, or what the reader has to do first. Null while that loads. */
export function seoStatisticsCaption(
  form: SeoStatisticsForm,
  chooseProperty: boolean,
  t: ReturnType<typeof useTranslations<"App.Seo">>,
): SeoSourceCaption | null {
  const { properties, eligibleProperties } = form;
  if (!form.connected || properties.isPending) return null;
  if (form.propertiesUnavailable)
    return { text: t("statistics.propertiesFailed"), tone: "warning" };
  // A partial list can miss a property, so it never says that there is none.
  const complete = properties.data?.status === "available";
  if (!complete && !eligibleProperties.length) return null;
  if (!eligibleProperties.length || form.sitesWithoutProperty.length)
    return { text: t("connections.connectedNoData"), tone: "warning" };
  const property =
    chooseProperty && !form.selectedPropertyId
      ? undefined
      : eligibleProperties.find(({ id }) => id === form.propertyId);
  return property
    ? { text: property.name, tone: "ok" }
    : { text: t("statistics.chooseProperty"), tone: "warning" };
}

/**
 * The property settings of one connected Google source, inside its row of the
 * statistics dialog. The row has the name and the account.
 */
export function SeoStatisticsSource({
  form,
  chooseProperty = false,
}: {
  form: SeoStatisticsForm;
  chooseProperty?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const format = useFormatter();
  const { provider, eligibleProperties } = form;
  const properties = form.properties.data;
  const propertyId =
    chooseProperty && !form.selectedPropertyId ? "" : form.propertyId;
  const id = `seo-statistics-property-${provider}`;
  // After an approval the saved answer still says "not connected" until the new read ends.
  const reading =
    form.properties.isPending ||
    (form.properties.isFetching && properties?.status === "not_connected");
  if (!form.connected) return null;
  return (
    <div className="space-y-2">
      {reading ? (
        // The line of the one property, or its field, as bones; the status text is for a screen reader.
        <div role="status" className="space-y-2">
          <p className="sr-only">{t("statistics.propertiesLoading")}</p>
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : form.propertiesUnavailable ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm">{t("statistics.propertiesFailed")}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={form.properties.isFetching}
            onClick={() => {
              void form.properties.refetch();
            }}
          >
            <RotateCw />
            {t("retry")}
          </Button>
        </div>
      ) : form.sitesWithoutProperty.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("statistics.propertyNotMatching", {
            sites: format.list(form.sitesWithoutProperty),
          })}
        </p>
      ) : eligibleProperties.length === 1 &&
        propertyId ? // One property: nothing to choose, and the row names it.
      null : eligibleProperties.length > 0 ? (
        <SeoField id={id} label={t("statistics.property")}>
          <SeoSelect
            id={id}
            value={propertyId}
            onValueChange={form.setPropertyId}
            placeholder={t("statistics.chooseProperty")}
            required
            options={eligibleProperties.map((property) => ({
              value: property.id,
              label: property.name,
            }))}
          />
        </SeoField>
      ) : (
        <p className="text-muted-foreground text-sm">
          {t("statistics.noProperties")}
        </p>
      )}
      {properties?.reason ? (
        <p className="text-muted-foreground text-sm">{properties.reason}</p>
      ) : null}
      {propertyId ? (
        // The period and the traffic are set: the reader has no range or channel to choose.
        <p
          className="text-muted-foreground text-sm"
          data-testid={`seo-statistics-reads-${provider}`}
        >
          {t(
            provider === "search_console"
              ? "statistics.readsSearch"
              : form.channel === "organic"
                ? "statistics.readsOrganic"
                : form.channel === "ai_assistant"
                  ? "statistics.readsAiAssistant"
                  : "statistics.readsAll",
            { days: SEO_DEFAULT_STATISTICS_DAYS },
          )}
        </p>
      ) : null}
    </div>
  );
}
