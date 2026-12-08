import { describe, expect, it } from "vitest";
import { MAX_LIST_LINES, parseEventList } from "./event-list";

// A Tuesday.
const input = { today: "2026-12-08", people: [], viewerId: "me" };

describe("parseEventList", () => {
  it("reads one event per line with its date, time and title", () => {
    expect(
      parseEventList("12 Jan Board meeting\nDec 18 14:30 Launch call", input),
    ).toEqual([
      {
        line: "12 Jan Board meeting",
        event: {
          date: "2027-01-12",
          to: null,
          time: null,
          title: "Board meeting",
        },
      },
      {
        line: "Dec 18 14:30 Launch call",
        event: {
          date: "2026-12-18",
          to: null,
          time: { hour: 14, minute: 30 },
          title: "Launch call",
        },
      },
    ]);
  });

  it("skips blank lines and strips bullets and tabs from spreadsheets", () => {
    const rows = parseEventList(
      "\n- 3 Feb Offsite\n\n• 2027-03-14\tQuarterly review\n",
      input,
    );
    expect(rows.map((row) => row.event?.title)).toEqual([
      "Offsite",
      "Quarterly review",
    ]);
    expect(rows[1]?.event?.date).toBe("2027-03-14");
  });

  it("reads written dates with a year, ISO and day.month.year", () => {
    expect(parseEventList("2028-01-05 Kickoff", input)[0]?.event).toMatchObject(
      {
        date: "2028-01-05",
        title: "Kickoff",
      },
    );
    expect(
      parseEventList("5.1.2028 9:00 Kickoff", input)[0]?.event,
    ).toMatchObject({
      date: "2028-01-05",
      time: { hour: 9, minute: 0 },
      title: "Kickoff",
    });
  });

  it("reads a day before the month even when a time follows", () => {
    expect(
      parseEventList("12 Jan 14:00 Board meeting", input)[0]?.event,
    ).toMatchObject({
      date: "2027-01-12",
      time: { hour: 14, minute: 0 },
      title: "Board meeting",
    });
    expect(parseEventList("4-8 Jan Ski week", input)[0]?.event).toMatchObject({
      date: "2027-01-04",
      to: "2027-01-08",
    });
  });

  it("reads a day written with a dot before the month", () => {
    expect(
      parseEventList("12. Jan Board meeting", input)[0]?.event,
    ).toMatchObject({ date: "2027-01-12", title: "Board meeting" });
  });

  it("reads German and Spanish month names", () => {
    expect(
      parseEventList("24. Dez Weihnachtsfeier", input)[0]?.event,
    ).toMatchObject({ date: "2026-12-24", title: "Weihnachtsfeier" });
    expect(parseEventList("3 de marzo Cena", input)[0]?.event).toMatchObject({
      date: "2027-03-03",
      title: "Cena",
    });
    // The Spanish example in the hint reads as it says.
    expect(
      parseEventList("12 ene 14:00 Reunión del consejo", input)[0]?.event,
    ).toMatchObject({
      date: "2027-01-12",
      time: { hour: 14, minute: 0 },
      title: "Reunión del consejo",
    });
    // A month word away from a day stays as typed.
    expect(parseEventList("5 Jan Mai Tai night", input)[0]?.event?.title).toBe(
      "Mai Tai night",
    );
    // A word that only starts like a month stays a word.
    expect(parseEventList("Jan 5 Maintenance", input)[0]?.event?.title).toBe(
      "Maintenance",
    );
  });

  it("keeps a stretch of days as one event", () => {
    expect(parseEventList("Jan 4-8 Ski week", input)[0]?.event).toMatchObject({
      date: "2027-01-04",
      to: "2027-01-08",
      title: "Ski week",
    });
  });

  it("marks a line without a day it can read, and never guesses one", () => {
    expect(parseEventList("Board meeting", input)).toEqual([
      { line: "Board meeting", event: null, problem: "noDate" },
    ]);
    // No 30 February written with a month name either.
    expect(parseEventList("30 Feb Standup", input)[0]?.event).toBeNull();
    // A stretch that ends before it starts.
    expect(parseEventList("Jan 8-4 Ski week", input)[0]?.event).toBeNull();
    // Slashes could be day/month or month/day.
    expect(parseEventList("03/04/2027 Review", input)[0]?.event).toBeNull();
    // No 30 February.
    expect(parseEventList("30.2.2027 Review", input)[0]?.event).toBeNull();
    // A repeat is not one day.
    expect(parseEventList("every monday standup", input)[0]?.event).toBeNull();
  });

  it("keeps a year written after the day", () => {
    for (const line of ["Jan 5 2028 Kickoff", "5 Jan 2028 Kickoff"])
      expect(parseEventList(line, input)[0]?.event).toMatchObject({
        date: "2028-01-05",
        title: "Kickoff",
      });
    expect(
      parseEventList("29 Feb 2028 Leap party", input)[0]?.event,
    ).toMatchObject({ date: "2028-02-29" });
    expect(parseEventList("29 Feb 2027 Nope", input)[0]?.event).toBeNull();
  });

  it("refuses a stretch of days with a time rather than drop the days", () => {
    for (const line of ["Jan 4-8 14:00 Ski week", "4-8 Jan 14:00 Ski week"])
      expect(parseEventList(line, input)).toEqual([
        { line, event: null, problem: "timedRange" },
      ]);
  });

  it("leaves a year in the title alone when it is not part of the date", () => {
    expect(
      parseEventList("tomorrow 2025 budget review", input)[0]?.event,
    ).toMatchObject({ date: "2026-12-09", title: "2025 budget review" });
    expect(
      parseEventList("Jan 5 Review 2025 budget", input)[0]?.event,
    ).toMatchObject({ date: "2027-01-05", title: "Review 2025 budget" });
  });

  it("refuses a time the clocks skip in the calendar's zone", () => {
    const zoned = { ...input, timeZone: "America/Los_Angeles" };
    expect(parseEventList("2027-03-14 02:30 Launch", zoned)).toEqual([
      { line: "2027-03-14 02:30 Launch", event: null, problem: "noSuchTime" },
    ]);
    expect(
      parseEventList("2027-03-14 03:30 Launch", zoned)[0]?.event,
    ).toMatchObject({ date: "2027-03-14", time: { hour: 3, minute: 30 } });
  });

  it("reads weekdays, today and tomorrow like the title line", () => {
    expect(
      parseEventList("tomorrow 9am Dentist", input)[0]?.event,
    ).toMatchObject({ date: "2026-12-09", title: "Dentist" });
    expect(parseEventList("Friday Drinks", input)[0]?.event).toMatchObject({
      date: "2026-12-11",
      title: "Drinks",
    });
  });

  it(`reads at most ${MAX_LIST_LINES} lines`, () => {
    const text = Array.from(
      { length: 60 },
      (_, i) => `Jan ${(i % 28) + 1} E${i}`,
    ).join("\n");
    expect(parseEventList(text, input)).toHaveLength(MAX_LIST_LINES);
  });
});
