"use client";

import { useNow, useTranslations } from "next-intl";
import {
  type ScheduleWhen,
  upcomingRuns,
  whenToSelection,
} from "@/lib/schedules/schedule-when";
import { SeoDate } from "./seo-date";

/** The day and time a new schedule starts, in its own time zone. Nothing while the rule is incomplete. */
export function SeoScheduleFirstRun({ when }: { when: ScheduleWhen }) {
  const t = useTranslations("App.Seo.monitor");
  // A run time that passes while the dialog is open gives way to the next one.
  const now = useNow({ updateInterval: 30_000 });
  const [first] = upcomingRuns(whenToSelection(when), 1, now);
  if (!first) return null;
  return (
    <p className="text-muted-foreground text-sm" data-testid="seo-first-run">
      {t("firstRun")}{" "}
      <span className="text-foreground">
        <SeoDate value={first} timeZone={when.timezone} />
      </span>
    </p>
  );
}
