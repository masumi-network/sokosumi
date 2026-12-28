import type { useFormatter } from "next-intl";

/** The time for today's mail, the day for this year's, the full date before that. */
export function mailDateLabel(
  format: Pick<ReturnType<typeof useFormatter>, "dateTime">,
  date: Date,
  now: Date,
): string {
  // Compared as formatted, so in the reader's time zone.
  const day = (value: Date) =>
    format.dateTime(value, {
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
  const year = (value: Date) => format.dateTime(value, { year: "numeric" });
  if (day(date) === day(now)) return format.dateTime(date, "time");
  return format.dateTime(date, {
    month: "short",
    day: "numeric",
    ...(year(date) === year(now) ? {} : { year: "numeric" }),
  });
}
