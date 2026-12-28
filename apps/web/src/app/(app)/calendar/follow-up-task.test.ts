import { describe, expect, it } from "vitest";

import { meetingEntry } from "@/test/calendar-entries";
import { type FollowUpCopy, followUpTask } from "./follow-up-task";

const copy: FollowUpCopy = {
  untitled: "Meeting",
  name: (title) => `Follow up: ${title}`,
  from: (title, when) => `Follow-up from “${title}” on ${when}.`,
  guests: "Guests",
  notes: "Notes",
  event: "Event",
};

const own = (overrides: Parameters<typeof meetingEntry>[3] = {}) =>
  meetingEntry("me", "2026-12-04T10:00:00.000Z", "2026-12-04T11:00:00.000Z", {
    own: true,
    busy: false,
    title: "Pricing call",
    ...overrides,
  });

describe("followUpTask", () => {
  it("names the Task after the meeting and says when it was", () => {
    expect(followUpTask(own(), "Fri, Dec 4 · 10:00", copy)).toEqual({
      name: "Follow up: Pricing call",
      prompt: "Follow-up from “Pricing call” on Fri, Dec 4 · 10:00.",
    });
  });

  it("carries the guests, notes and event link the meeting has", () => {
    const meeting = own({
      guests: ["Ana <ana@example.com>", "ben@example.com"],
      description: "Agreed: send the new price sheet.",
      link: "https://calendar.example.com/event/1",
    });
    expect(followUpTask(meeting, "Fri", copy).prompt).toBe(
      [
        "Follow-up from “Pricing call” on Fri.",
        "Guests: Ana <ana@example.com>, ben@example.com",
        "Notes:\nAgreed: send the new price sheet.",
        "Event: https://calendar.example.com/event/1",
      ].join("\n\n"),
    );
  });

  it("falls back to a plain name for an untitled meeting", () => {
    expect(followUpTask(own({ title: "  " }), "Fri", copy).name).toBe(
      "Follow up: Meeting",
    );
  });

  it("skips blank notes", () => {
    expect(followUpTask(own({ description: " \n " }), "Fri", copy).prompt).toBe(
      "Follow-up from “Pricing call” on Fri.",
    );
  });
});
