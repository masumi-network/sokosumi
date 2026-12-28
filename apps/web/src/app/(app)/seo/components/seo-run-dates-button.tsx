"use client";

import { CalendarRange } from "lucide-react";
import { useTranslations } from "next-intl";
import { SeoRunCalendar } from "./seo-run-calendar";
import { seoRunDays } from "./seo-runs-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** "Other dates" in the page header: the calendar that picks a check day or a range for the timeline under it. */
export function SeoRunDatesButton({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  const { days, picked, checkDays } = seoRunDays(model.data, model.filters);
  const { from, to } = model.filters;
  // A range the reader set in the calendar: no one check is in view then.
  const ranged = Boolean(from || (to && !picked));
  const inView = days.find((entry) => entry.selected);
  return (
    <SeoRunCalendar
      model={model}
      checkDays={checkDays}
      shownDay={model.invalidDates || from ? undefined : inView?.day}
    >
      <button
        type="button"
        data-active={ranged}
        className="text-muted-foreground hover:text-foreground data-[state=open]:text-foreground data-[active=true]:text-foreground focus-visible:ring-ring hit-area inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2"
      >
        <CalendarRange aria-hidden className="size-3.5" />
        {t("runs.dates")}
      </button>
    </SeoRunCalendar>
  );
}
