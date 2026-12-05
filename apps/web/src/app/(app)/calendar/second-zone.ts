import { Temporal } from "temporal-polyfill";

/** The instant a wall-clock hour (fractions are minutes) of a `yyyy-MM-dd` day is in a zone. */
export function instantAt(day: string, hour: number, timeZone: string): Date {
  const minutes = Math.round(hour * 60);
  return new Date(
    Temporal.PlainDate.from(day)
      .toPlainDateTime({ hour: 0 })
      .add({ minutes })
      .toZonedDateTime(timeZone).epochMilliseconds,
  );
}

function offsetMinutes(day: string, timeZone: string): number {
  return (
    Temporal.PlainDate.from(day).toZonedDateTime({
      plainTime: "12:00",
      timeZone,
    }).offsetNanoseconds / 60_000_000_000
  );
}

/** Minutes `other` is ahead of `home` at noon of a day; each zone keeps its own clock changes. */
export function zoneShift(day: string, home: string, other: string): number {
  return offsetMinutes(day, other) - offsetMinutes(day, home);
}

/** `+6h`, `−5h`, `+5:30h`; zero is `±0h`. */
export function shiftLabel(minutes: number): string {
  const sign = minutes > 0 ? "+" : minutes < 0 ? "−" : "±";
  const abs = Math.abs(minutes);
  const rest = abs % 60;
  return `${sign}${Math.floor(abs / 60)}${rest ? `:${String(rest).padStart(2, "0")}` : ""}h`;
}

/** The day the second gutter's labels are true for: today when shown, else the first day. */
export function referenceDay(days: readonly string[], todayKey: string) {
  return days.includes(todayKey) ? todayKey : (days[0] ?? todayKey);
}
