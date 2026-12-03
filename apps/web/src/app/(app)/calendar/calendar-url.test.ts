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
  it("opens New event on the Calendar with the Task's id and name", () => {
    const url = new URL(
      taskBlockUrl({ id: "t-1", name: "Write Q1 plan & budget" }),
      "http://x",
    );

    expect(url.pathname).toBe("/calendar");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      block: "t-1",
      blockTitle: "Write Q1 plan & budget",
    });
  });
});
