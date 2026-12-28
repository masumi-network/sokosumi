import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import { leaveEntry, meetingEntry } from "@/test/calendar-entries";
import messages from "../../../../../messages/en.json";
import { meetingsOnDays } from "../company-view";
import { LeaveMeetings } from "./leave-meetings";

const { getWorkspaceCalendar, getWorkspaceCalendarConnections } = vi.hoisted(
  () => ({
    getWorkspaceCalendar: vi.fn(),
    getWorkspaceCalendarConnections: vi.fn(),
  }),
);
vi.mock("@/lib/clients/core.browser.client", () => ({
  coreClient: { getWorkspaceCalendar, getWorkspaceCalendarConnections },
}));
vi.mock("../use-company", () => ({ useCompanyOrganization: () => "org-1" }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T09:15:00.000Z"));
  getWorkspaceCalendarConnections.mockResolvedValue({
    data: [{ status: "CONNECTED" }],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

const NONE = /No meetings on these days/;

function mine(day: string, title: string, overrides = {}) {
  return meetingEntry("me", `${day}T10:00:00.000Z`, `${day}T11:00:00.000Z`, {
    own: true,
    busy: false,
    title,
    ...overrides,
  });
}

function calendars(state: "loading" | "unreadable", who: string) {
  const row = {
    connectionId: "connection-1",
    provider: "googlecalendar",
    person: { id: who, name: who, image: null },
  };
  return {
    data: [],
    meta: {
      pagination: {
        nextCursor: null,
        connectedCalendars: { loading: [], unreadable: [], [state]: [row] },
      },
    },
  };
}

function renderMeetings(from: string, to: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider
        formats={createFormats("h23")}
        locale="en"
        messages={messages}
        timeZone="UTC"
      >
        <LeaveMeetings from={from} to={to} viewerUserId="me" />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("meetingsOnDays", () => {
  it("keeps your own meetings only", () => {
    const own = mine("2026-12-09", "Customer call");
    expect(
      meetingsOnDays(
        [
          own,
          meetingEntry(
            "ana",
            "2026-12-09T10:00:00.000Z",
            "2026-12-09T11:00:00.000Z",
          ),
          mine("2026-12-09", "Office", { eventType: "workingLocation" }),
          mine("2026-12-09", "Away", { eventType: "outOfOffice" }),
          leaveEntry("me", "2026-12-09"),
        ],
        "2026-12-09",
        "2026-12-10",
      ),
    ).toEqual([own]);
  });

  it("places an all-day event by its date, not by the hour the read starts", () => {
    const allDay = (from: string, to: string) =>
      meetingEntry("me", `${from}T00:00:00.000Z`, `${to}T00:00:00.000Z`, {
        own: true,
        allDay: true,
        title: from,
      });
    expect(
      meetingsOnDays(
        [
          allDay("2026-12-08", "2026-12-09"),
          allDay("2026-12-07", "2026-12-10"),
          allDay("2026-12-10", "2026-12-11"),
          allDay("2026-12-11", "2026-12-12"),
        ],
        "2026-12-09",
        "2026-12-10",
      ).map(({ title }) => title),
    ).toEqual(["2026-12-07", "2026-12-10"]);
  });
});

describe("LeaveMeetings", () => {
  it("lists five meetings that open on the Calendar and links to the rest", async () => {
    getWorkspaceCalendar.mockResolvedValue({
      data: Array.from({ length: 7 }, (_, index) =>
        mine("2026-12-09", `Call ${index + 1}`, { id: `m${index + 1}` }),
      ),
      meta: {},
    });
    renderMeetings("2026-12-08", "2026-12-10");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Checking your meetings…",
    );
    expect(
      await screen.findByText("You have 7 meetings on these days."),
    ).toBeInTheDocument();
    expect(getWorkspaceCalendar).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date("2026-12-08T00:00:00.000Z"),
        to: new Date("2026-12-11T00:00:00.000Z"),
        types: "meetings",
      }),
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    const first = screen.getByRole("link", { name: /Call 1/ });
    expect(first).toHaveTextContent("Wed, Dec 9, 10:00");
    expect(first).toHaveAttribute(
      "href",
      "/calendar?date=2026-12-09&view=week&entry=m1",
    );
    expect(first).toHaveAttribute("target", "_blank");
    expect(
      screen.getByRole("link", { name: /See 2 more in the Calendar/ }),
    ).toBeInTheDocument();
  });

  it("says there are none only after a complete read", async () => {
    getWorkspaceCalendar
      .mockResolvedValueOnce(calendars("loading", "me"))
      .mockResolvedValue({ data: [], meta: {} });
    renderMeetings("2026-12-08", "2026-12-10");
    await waitFor(() => expect(getWorkspaceCalendar).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();
    expect(
      await screen.findByText(NONE, {}, { timeout: 3_000 }),
    ).toBeInTheDocument();
    expect(getWorkspaceCalendar).toHaveBeenCalledTimes(2);
  });

  it("says the check failed when your calendar cannot be read, and checks again", async () => {
    getWorkspaceCalendar.mockResolvedValueOnce(calendars("unreadable", "me"));
    renderMeetings("2026-12-08", "2026-12-10");
    const retry = await screen.findByRole("button", { name: "Check again" });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Failed to check your meetings. You can still",
    );
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();
    getWorkspaceCalendar.mockResolvedValue({ data: [], meta: {} });
    fireEvent.click(retry);
    expect(await screen.findByText(NONE)).toBeInTheDocument();
  });

  it.each([
    ["no other meetings", []],
    ["other meetings", [mine("2026-12-09", "Customer call")]],
  ])(
    "asks to reconnect a calendar that lost access, with %s",
    async (_, data) => {
      getWorkspaceCalendar.mockResolvedValue({ data, meta: {} });
      getWorkspaceCalendarConnections.mockResolvedValue({
        data: [{ status: "CONNECTED" }, { status: "NEEDS_RECONNECT" }],
      });
      renderMeetings("2026-12-08", "2026-12-10");
      expect(
        await screen.findByRole("link", { name: /Open connected calendars/ }),
      ).toHaveAttribute("href", "/calendar/connections");
      expect(screen.getByRole("status")).toHaveTextContent(
        "A connected calendar needs reconnecting",
      );
      expect(screen.queryByText(NONE)).not.toBeInTheDocument();
      expect(screen.queryByText("Customer call")).not.toBeInTheDocument();
      // Reconnected in the other tab: the same form can check again.
      getWorkspaceCalendarConnections.mockResolvedValue({
        data: [{ status: "CONNECTED" }],
      });
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      expect(
        await screen.findByText(data.length ? "Customer call" : NONE),
      ).toBeInTheDocument();
    },
  );

  it("says the check failed when the connections cannot be read", async () => {
    getWorkspaceCalendar.mockResolvedValue({ data: [], meta: {} });
    getWorkspaceCalendarConnections.mockRejectedValue(new Error("offline"));
    renderMeetings("2026-12-08", "2026-12-10");
    await screen.findByRole("button", { name: "Check again" });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Failed to check your meetings. You can still",
    );
  });

  it("reads nothing while a date is cleared", () => {
    renderMeetings("", "2026-12-20");
    renderMeetings("2026-12-08", "");
    expect(getWorkspaceCalendar).not.toHaveBeenCalled();
    expect(getWorkspaceCalendarConnections).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("ignores a teammate's calendar that cannot be read", async () => {
    getWorkspaceCalendar.mockResolvedValue(calendars("unreadable", "ana"));
    renderMeetings("2026-12-08", "2026-12-10");
    expect(await screen.findByText(NONE)).toBeInTheDocument();
  });

  it("reads up to Core's limit and names the days it leaves out", async () => {
    getWorkspaceCalendar.mockResolvedValue({ data: [], meta: {} });
    renderMeetings("2027-03-01", "2027-03-31");
    await screen.findByText(NONE);
    expect(getWorkspaceCalendar).toHaveBeenCalledWith(
      expect.objectContaining({ to: new Date("2027-03-06T00:00:00.000Z") }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Days after Mar 5, 2027 can't be checked yet.",
    );
  });

  it("reads nothing and claims nothing for days beyond the limit", () => {
    renderMeetings("2027-06-01", "2027-06-05");
    expect(getWorkspaceCalendar).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(
      /^Days after Mar 5, 2027 can't be checked yet\.$/,
    );
  });

  it("shows nothing for days already over or an end before the start", () => {
    renderMeetings("2026-11-30", "2026-12-04");
    renderMeetings("2026-12-10", "2026-12-08");
    expect(getWorkspaceCalendar).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
