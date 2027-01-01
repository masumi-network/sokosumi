"use client";

import { ChartNoAxesColumn } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { SeoAnalyticsProperty } from "./seo-audit-analytics-model";
import { SeoField, SeoSelect } from "./seo-form-fields";
import { SeoSetupStatus } from "./seo-setup-review";
import type { SeoAuditAnalyticsControl } from "./use-seo-audit-analytics";

/** No property id looks like this: Google's start with "properties/". */
const WITHOUT = "without";

/** The names of the properties. Two of one name show their numbers too. */
function propertyOptions(properties: readonly SeoAnalyticsProperty[]) {
  return properties.map(({ id, name }) => ({
    value: id,
    label: properties.some((other) => other.id !== id && other.name === name)
      ? `${name} (${id.replace("properties/", "")})`
      : name,
  }));
}

/** The Google Analytics property that a full audit reads, by name, with the way to change it or go without it. */
export function SeoAuditAnalyticsField({
  analytics,
  disabled,
  onConnections,
}: {
  analytics: SeoAuditAnalyticsControl;
  disabled: boolean;
  /** Opens the Google connections, where the reader connects an account. */
  onConnections: () => void;
}) {
  const t = useTranslations("App.Seo");
  const id = useId();
  const { state } = analytics;
  if (state.status === "off") return null;
  const withoutBox = (checked: boolean) => (
    <div className="flex min-h-10 items-center gap-2 md:min-h-8">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => analytics.setWithout(next === true)}
      />
      <Label htmlFor={id}>{t("analysis.analytics.without")}</Label>
    </div>
  );
  if (state.status === "loading")
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <SeoSetupStatus found={false}>
          {t("analysis.analytics.checking")}
        </SeoSetupStatus>
        {withoutBox(state.without)}
      </div>
    );
  if (state.status === "excluded")
    return (
      <div className="text-muted-foreground flex flex-wrap items-baseline gap-x-1.5 text-xs">
        <div role="status" className="flex items-start gap-2 text-sm">
          <ChartNoAxesColumn aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t(`analysis.analytics.${state.reason}`)}
        </div>
        {state.reason === "notConnected" || state.reason === "chooseSite" ? (
          <button
            type="button"
            className="text-foreground underline underline-offset-2"
            disabled={disabled}
            onClick={onConnections}
          >
            {t("statistics.title")}
          </button>
        ) : null}
      </div>
    );
  if (state.status === "failed")
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="min-w-0 text-sm break-words">
            {t(`analysis.analytics.${state.reason}`)}
          </p>
          {state.reason === "reconnect" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={onConnections}
            >
              {t("statistics.title")}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={analytics.retrying}
              disabled={disabled || analytics.retrying}
              onClick={analytics.retry}
            >
              {t("retry")}
            </Button>
          )}
        </div>
        {withoutBox(state.without)}
      </div>
    );
  const helpId = `${id}-status`;
  const { source, site } = state;
  return (
    <SeoField id={id} label={t("analysis.analytics.label")}>
      <SeoSelect
        id={id}
        value={source === "without" ? WITHOUT : state.propertyId}
        onValueChange={(value) => {
          if (value === WITHOUT) analytics.setWithout(true);
          // Radix reports "" when the value it holds leaves its list.
          else if (value) analytics.choose(value);
        }}
        options={[
          ...propertyOptions(state.properties),
          { value: WITHOUT, label: t("analysis.analytics.without") },
        ]}
        placeholder={t("statistics.chooseProperty")}
        disabled={disabled}
        describedBy={helpId}
      />
      {source === "refused" ? (
        <p id={helpId} role="alert" className="text-destructive text-sm">
          {t("analysis.analytics.refused")}
        </p>
      ) : (
        <div id={helpId}>
          <SeoSetupStatus found={source === "matched"}>
            {t(`analysis.analytics.${source}Help`, { site })}
          </SeoSetupStatus>
        </div>
      )}
    </SeoField>
  );
}
