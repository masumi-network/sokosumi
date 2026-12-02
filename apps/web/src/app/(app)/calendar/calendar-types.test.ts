import { describe, expect, it } from "vitest";
import {
  availableCalendarTypes,
  selectedCalendarTypes,
} from "./calendar-types";

describe("availableCalendarTypes", () => {
  it("offers every layer when Newsletter is on", () => {
    expect(availableCalendarTypes(true)).toEqual([
      "tasks",
      "sokoBot",
      "social",
      "newsletter",
      "marketing",
      "contacts",
      "leave",
      "meetings",
    ]);
  });

  it("hides Newsletter when the workspace has none", () => {
    expect(availableCalendarTypes(false)).not.toContain("newsletter");
  });

  it("hides Follow-ups, days away and meetings under a Project, as Core does", () => {
    expect(availableCalendarTypes(true, { projectId: "project-1" })).toEqual([
      "tasks",
      "sokoBot",
      "social",
      "newsletter",
      "marketing",
    ]);
  });
});

describe("selectedCalendarTypes", () => {
  it("falls back to every offered layer when none chosen is offered", () => {
    expect(selectedCalendarTypes(["newsletter"], ["tasks", "social"])).toEqual([
      "tasks",
      "social",
    ]);
    expect(selectedCalendarTypes(["social"], ["tasks", "social"])).toEqual([
      "social",
    ]);
  });
});
