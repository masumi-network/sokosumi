export function calendarTimeZone(timeZone: string | undefined): string {
  // The Calendar already accepts Intl aliases such as CST and fixed offsets.
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone ?? "UTC",
  }).resolvedOptions().timeZone;
}

/** Start where all counts whose representative can follow `at` are visible. */
export function calendarDayStart(at: Date, timeZone: string): Date {
  const local = Temporal.Instant.fromEpochMilliseconds(
    at.getTime(),
  ).toZonedDateTimeISO(timeZone);
  const start = local.startOfDay();
  const transition = start.getTimeZoneTransition("next");
  // Some historical rollbacks shortly after midnight repeat part of yesterday.
  const lower =
    transition &&
    Temporal.PlainDate.compare(transition.toPlainDate(), local.toPlainDate()) <
      0
      ? transition.startOfDay()
      : start;
  return new Date(lower.epochMilliseconds);
}

export interface CalendarDay {
  date: string;
  from: Date;
  to: Date;
}

export function* calendarDays(
  from: Date,
  to: Date,
  timeZone: string,
): Generator<CalendarDay> {
  let start = from;
  while (start < to) {
    const local = Temporal.Instant.fromEpochMilliseconds(
      start.getTime(),
    ).toZonedDateTimeISO(timeZone);
    const date = local.toPlainDate();
    const midnight =
      date.add({ days: 1 }).toZonedDateTime("UTC").epochMilliseconds -
      local.offsetNanoseconds / 1_000_000;
    const transition = local.getTimeZoneTransition("next");
    const end = new Date(
      Math.min(
        to.getTime(),
        midnight,
        transition?.epochMilliseconds ?? Infinity,
      ),
    );
    yield { date: date.toString(), from: start, to: end };
    start = end;
  }
}
