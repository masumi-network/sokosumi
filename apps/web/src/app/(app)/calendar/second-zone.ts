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

function offsetAt(at: Date, timeZone: string): number {
  return (
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(
      timeZone,
    ).offsetNanoseconds / 60_000_000_000
  );
}

/** Minutes `other` is ahead of `home` at one instant. */
export function shiftAt(at: Date, home: string, other: string): number {
  return offsetAt(at, other) - offsetAt(at, home);
}

/**
 * The shift at each of the day's 24 grid hours in `home`. An hour the clock
 * skips (spring forward) is `null`; a repeated hour (fall back) is its first
 * occurrence, the one `instantAt` lands on.
 */
export function dayShifts(
  day: string,
  home: string,
  other: string,
): (number | null)[] {
  return Array.from({ length: 24 }, (_, hour) => {
    const at = instantAt(day, hour, home);
    const wall = Temporal.Instant.fromEpochMilliseconds(
      at.getTime(),
    ).toZonedDateTimeISO(home);
    return wall.hour === hour && wall.toPlainDate().toString() === day
      ? shiftAt(at, home, other)
      : null;
  });
}

/**
 * How a day's shifts differ from the gutter's (the reference day's): `null`
 * when every hour matches; otherwise the day's last shift and the first hour
 * it holds from (`null` when it holds all day).
 */
export function shiftNote(
  shifts: readonly (number | null)[],
  reference: readonly (number | null)[],
): { from: number | null; shift: number } | null {
  if (shifts.every((shift, hour) => shift === reference[hour])) return null;
  const known = shifts.flatMap((shift, hour) =>
    shift === null ? [] : [{ shift, hour }],
  );
  const last = known.at(-1);
  if (!last) return null;
  const before = known.findLast(({ shift }) => shift !== last.shift);
  if (!before) return { from: null, shift: last.shift };
  const from = known.find(({ hour }) => hour > before.hour);
  return { from: from?.hour ?? null, shift: last.shift };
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
