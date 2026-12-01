import type { CompanyLeaveCalendarItem } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import { FeatureCalendarEvent } from "./feature-calendar-event";

function leave(
  leaveKind: CompanyLeaveCalendarItem["leaveKind"],
): CompanyLeaveCalendarItem {
  return {
    kind: "companyLeave",
    id: "leave:1:2026-12-10",
    scheduledAt: new Date("2026-12-10T00:00:00.000Z"),
    leaveId: "22222222-2222-7222-8222-222222222222",
    personId: "33333333-3333-7333-8333-333333333333",
    personName: "Anna",
    userId: "user-anna",
    leaveKind,
    date: "2026-12-10",
    from: "2026-12-08",
    to: "2026-12-12",
    allDay: true,
    sourceId: "workspace",
    sourceProjectId: null,
    sourceWorkspaceId: "11111111-1111-7111-8111-111111111111",
    sourceType: "WORKSPACE",
  };
}

function renderLeave(item: CompanyLeaveCalendarItem) {
  render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ App: { Calendar: en.App.Calendar } }}
    >
      <FeatureCalendarEvent item={item} source={undefined} timeText="" />
    </NextIntlClientProvider>,
  );
}

describe("FeatureCalendarEvent, Company leave", () => {
  it("says Away on a teammate's leave and links nowhere", () => {
    renderLeave(leave(null));
    expect(screen.getByText("Away")).toBeInTheDocument();
    expect(screen.queryByText("Sick leave")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("names the kind and opens Holidays when the reader may see it", () => {
    renderLeave(leave("SICK"));
    expect(screen.getByText("Sick leave")).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/company/holidays",
    );
  });
});
