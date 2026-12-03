import { describe, expect, it } from "vitest";
import { calendarUrl, taskBlockUrl } from "./calendar-url";
import type { CalendarPageSearchParams } from "./load-calendar-page";

describe("calendarUrl", () => {
  it("keeps every param the Calendar reads", () => {
    // Required<...> fails to compile when a param is added without being listed here.
    const all: Required<CalendarPageSearchParams> = {
      date: "2030-01-02",
      projectId: "p",
      types: "contacts",
      people: "u1,u2",
      viewAs: "u2",
      postStatus: "FAILED",
      view: "week",
      timezone: "UTC",
      preset: "mine",
      fold: "tasks",
      auto: "true",
      hideCal: "c1",
    };

    const query = new URL(calendarUrl(all), "http://x").searchParams;

    expect(Object.fromEntries(query)).toEqual(all);
  });

  it("turns the retired socialOnly switch into types=social", () => {
    expect(calendarUrl({ socialOnly: "true", types: "tasks" })).toBe(
      "/calendar?types=social",
    );
  });

  it("is bare without params", () => {
    expect(calendarUrl({})).toBe("/calendar");
  });
});

describe("taskBlockUrl", () => {
  it("names the Task by id only, so its title never sits in a URL", () => {
    const url = new URL(taskBlockUrl("t-1", { timezone: "UTC" }), "http://x");

    expect(url.pathname).toBe("/calendar");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      block: "t-1",
      timezone: "UTC",
    });
  });

  it("names the zone and a phone's view, so the Calendar opens without a second render", () => {
    const url = new URL(
      taskBlockUrl("t-1", { timezone: "America/Los_Angeles", view: "agenda" }),
      "http://x",
    );

    expect(Object.fromEntries(url.searchParams)).toEqual({
      block: "t-1",
      timezone: "America/Los_Angeles",
      view: "agenda",
    });
  });
});
