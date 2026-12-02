import { describe, expect, it } from "vitest";

import {
  CALENDAR_TYPES,
  companyLeaveCalendarItemSchema,
  contactFollowUpCalendarItemSchema,
  marketingPieceCalendarItemSchema,
  meetingCalendarItemSchema,
  newsletterIssueCalendarItemSchema,
  socialPostCalendarItemSchema,
  sokoBotRunCalendarItemSchema,
  workspaceCalendarItemSchema,
} from "./workspace-calendar.schema";

describe("workspace calendar entries", () => {
  it("every kind carries a person", () => {
    for (const schema of [
      workspaceCalendarItemSchema,
      socialPostCalendarItemSchema,
      newsletterIssueCalendarItemSchema,
      contactFollowUpCalendarItemSchema,
      marketingPieceCalendarItemSchema,
      sokoBotRunCalendarItemSchema,
      companyLeaveCalendarItemSchema,
      meetingCalendarItemSchema,
    ]) {
      expect(Object.keys(schema.shape)).toContain("person");
    }
  });

  it("only runs carry a count", () => {
    expect(Object.keys(workspaceCalendarItemSchema.shape)).toContain("count");
    expect(Object.keys(sokoBotRunCalendarItemSchema.shape)).toContain("count");
    expect(Object.keys(socialPostCalendarItemSchema.shape)).not.toContain(
      "count",
    );
  });

  it("meetings are a Calendar type", () => {
    expect(CALENDAR_TYPES).toContain("meetings");
  });
});
