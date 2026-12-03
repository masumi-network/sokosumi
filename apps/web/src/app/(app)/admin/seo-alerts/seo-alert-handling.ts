import type { AdminSeoAlerts } from "@sokosumi/core-client";
import type { Format, Translate } from "./seo-alerts-cells";

type Handling = NonNullable<AdminSeoAlerts["items"][number]["handled"]>;
type ReopenCause = NonNullable<
  AdminSeoAlerts["items"][number]["reopened"]
>["cause"];

/** The message that says why Core opened a handled alert again. */
export const REOPEN_CAUSE_KEYS = {
  newRun: "reopenCauseNewRun",
  newReason: "reopenCauseNewReason",
  newEvent: "reopenCauseNewEvent",
} as const satisfies Record<ReopenCause, Parameters<Translate>[0]>;

/** The row's short line: "Handled by Ada · 2 hours ago". */
export function handledRowText(
  handling: Handling,
  { t, format, now }: { t: Translate; format: Format; now: Date },
): string {
  const ago = format.relativeTime(handling.at, now);
  return handling.byName
    ? t("handledRow", { name: handling.byName, ago })
    : t("handledRowAnonymous", { ago });
}

/**
 * Who handled the alert and on which date. `reopened` describes a handling
 * that a newer run, reason or event undid.
 */
export function handlingSummary(
  handling: Handling,
  { reopened, t, format }: { reopened: boolean; t: Translate; format: Format },
): string {
  const date = format.dateTime(handling.at, "dateTimeMedium");
  if (reopened)
    return handling.byName
      ? t("reopenedBy", { name: handling.byName, date })
      : t("reopenedOn", { date });
  return handling.byName
    ? t("handledBy", { name: handling.byName, date })
    : t("handledOn", { date });
}
