import { describe, expect, it } from "vitest";

import { parseQuickAdd, repeatCron } from "./quick-add-parser";

const input = {
  // A Monday.
  today: "2026-11-30",
  people: [
    { id: "pt", name: "Patrick Tobler" },
    { id: "al", name: "Albina" },
    { id: "jana", name: "Jana Keller" },
  ],
  viewerId: "pt",
};

describe("parseQuickAdd", () => {
  it("makes a weekly task schedule from 'every Monday 9:00'", () => {
    expect(parseQuickAdd("Competitor report every Monday 9:00", input)).toEqual(
      {
        kind: "tasks",
        personId: "pt",
        date: "2026-11-30",
        dateGiven: true,
        to: null,
        time: { hour: 9, minute: 0 },
        repeat: { weekday: 0 },
        title: "Competitor report",
        allDay: false,
      },
    );
    expect(repeatCron({ weekday: 0 }, { hour: 9, minute: 0 })).toBe(
      "0 9 * * 1",
    );
    expect(repeatCron("daily", null)).toBe("0 9 * * 1-5");
  });

  it("makes a draft post from a weekday and a time", () => {
    expect(
      parseQuickAdd("Post LinkedIn teaser Thu 14:00", input),
    ).toMatchObject({
      kind: "social",
      date: "2026-12-03",
      time: { hour: 14, minute: 0 },
      title: "Post LinkedIn teaser",
      repeat: null,
    });
  });

  it("makes a meeting for the viewer, with am/pm", () => {
    expect(parseQuickAdd("Call with Jana Tue 10am", input)).toMatchObject({
      kind: "meetings",
      personId: "jana",
      date: "2026-12-01",
      time: { hour: 10, minute: 0 },
      title: "Call with Jana",
    });
  });

  it("makes an all-day follow-up on the contact's day", () => {
    expect(
      parseQuickAdd("Follow up with Jana at Brand Lab on Friday", input),
    ).toMatchObject({
      kind: "contacts",
      date: "2026-12-04",
      allDay: true,
      time: null,
      title: "Follow up with Jana at Brand Lab",
    });
  });

  it("makes days away for a named person over a range", () => {
    expect(parseQuickAdd("Albina off Dec 21–23", input)).toMatchObject({
      kind: "leave",
      personId: "al",
      date: "2026-12-21",
      to: "2026-12-23",
      allDay: true,
      title: "Albina off",
    });
    expect(parseQuickAdd("Holiday 2-4 Jan", input)).toMatchObject({
      kind: "leave",
      personId: "pt",
      date: "2027-01-02",
      to: "2027-01-04",
    });
  });

  it("reads today, tomorrow and a bare number as not a time", () => {
    expect(parseQuickAdd("SEO audit today", input)).toMatchObject({
      kind: "tasks",
      date: "2026-11-30",
      time: null,
    });
    expect(parseQuickAdd("Send 3 decks tomorrow 15:30", input)).toMatchObject({
      date: "2026-12-01",
      time: { hour: 15, minute: 30 },
      title: "Send 3 decks",
    });
  });

  it("is an event in the viewer's calendar unless a word says otherwise", () => {
    expect(parseQuickAdd("Board prep Wed 11:00", input)).toMatchObject({
      kind: "meetings",
      personId: "pt",
      date: "2026-12-02",
      time: { hour: 11, minute: 0 },
      title: "Board prep",
    });
    expect(
      parseQuickAdd("Competitor report every day 8:00", input),
    ).toMatchObject({
      kind: "tasks",
      repeat: "daily",
    });
  });

  it("is null for an empty sentence", () => {
    expect(parseQuickAdd("   ", input)).toBeNull();
  });

  it("marks whether the sentence named a day, so a default never overrides the slot", () => {
    const input = { today: "2026-12-01", people: [], viewerId: null };
    expect(parseQuickAdd("Sokosumi calendar test", input)?.dateGiven).toBe(
      false,
    );
    expect(parseQuickAdd("Lunch tomorrow 12:30", input)?.dateGiven).toBe(true);
  });
});
