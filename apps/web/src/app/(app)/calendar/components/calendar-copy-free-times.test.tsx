import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormats, type HourCycle } from "@/i18n/time-format";
import { meetingEntry } from "@/test/calendar-entries";
import messages from "../../../../../messages/en.json";
import { CalendarCopyFreeTimes } from "./calendar-copy-free-times";

const { toast, getWorkspaceCalendar } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  getWorkspaceCalendar: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/clients/core.browser.client", () => ({
  coreClient: { getWorkspaceCalendar },
}));

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Monday 2026-12-07, 09:15 UTC: today's free time starts at 09:30.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T09:15:00.000Z"));
  writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function renderCopy(
  entries: ReturnType<typeof meetingEntry>[],
  hourCycle: HourCycle = "h23",
) {
  getWorkspaceCalendar.mockResolvedValue({ data: entries, meta: {} });
  render(
    <NextIntlClientProvider
      formats={createFormats(hourCycle)}
      locale="en"
      messages={messages}
      timeZone="UTC"
    >
      <CalendarCopyFreeTimes timeZone="UTC" viewerId="me" />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy free times" }));
}

describe("CalendarCopyFreeTimes", () => {
  it("reads your next two weeks and copies five weekdays of free time", async () => {
    renderCopy([
      meetingEntry(
        "me",
        "2026-12-07T10:00:00.000Z",
        "2026-12-07T11:00:00.000Z",
      ),
      meetingEntry(
        "ana",
        "2026-12-08T08:00:00.000Z",
        "2026-12-08T18:00:00.000Z",
      ),
    ]);
    expect(
      screen.getByRole("dialog", { name: "Copy free times" }),
    ).toBeInTheDocument();
    expect(getWorkspaceCalendar).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date("2026-12-07T00:00:00.000Z"),
        to: new Date("2026-12-21T00:00:00.000Z"),
        types: "meetings,leave",
        timeZone: "UTC",
      }),
    );
    const thirty = screen.getByRole("button", { name: "30 min" });
    await waitFor(() => expect(thirty).not.toHaveAttribute("aria-busy"));
    fireEvent.click(thirty);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        [
          "Mon, Dec 7: 09:30–10:00, 11:00–18:00",
          "Tue, Dec 8: 08:00–18:00",
          "Wed, Dec 9: 08:00–18:00",
          "Thu, Dec 10: 08:00–18:00",
          "Fri, Dec 11: 08:00–18:00",
          "Times in UTC",
        ].join("\n"),
      ),
    );
    expect(toast.success).toHaveBeenCalledWith("Free times copied");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("follows the 12-hour clock preference", async () => {
    renderCopy(
      [
        // Busy Tuesday to Friday: Monday after 10:00 and next Monday remain.
        meetingEntry(
          "me",
          "2026-12-08T00:00:00.000Z",
          "2026-12-12T00:00:00.000Z",
        ),
      ],
      "h12",
    );
    expect(
      screen.getByText(/in the next two weeks, 8:00 AM–6:00 PM\./),
    ).toBeInTheDocument();
    const hour = screen.getByRole("button", { name: "1 hour" });
    await waitFor(() => expect(hour).not.toHaveAttribute("aria-busy"));
    fireEvent.click(hour);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "Mon, Dec 7: 9:30 AM–6:00 PM\nMon, Dec 14: 8:00 AM–6:00 PM\nTue, Dec 15: 8:00 AM–6:00 PM\nWed, Dec 16: 8:00 AM–6:00 PM\nThu, Dec 17: 8:00 AM–6:00 PM\nTimes in UTC",
      ),
    );
  });

  it("says so and copies nothing when two weeks are full", async () => {
    renderCopy([
      meetingEntry(
        "me",
        "2026-12-07T00:00:00.000Z",
        "2026-12-21T00:00:00.000Z",
      ),
    ]);
    const thirty = screen.getByRole("button", { name: "30 min" });
    await waitFor(() => expect(thirty).not.toHaveAttribute("aria-busy"));
    fireEvent.click(thirty);
    expect(writeText).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith(
      "No free time in the next two weeks.",
    );
  });

  it("closes with an error when the calendar cannot be read", async () => {
    getWorkspaceCalendar.mockRejectedValue(new Error("offline"));
    render(
      <NextIntlClientProvider
        formats={createFormats("h23")}
        locale="en"
        messages={messages}
        timeZone="UTC"
      >
        <CalendarCopyFreeTimes timeZone="UTC" viewerId="me" />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy free times" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't read your calendar. Try again.",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("waits for a connected calendar still loading before it copies", async () => {
    getWorkspaceCalendar
      .mockResolvedValueOnce({
        data: [],
        meta: {
          pagination: {
            nextCursor: null,
            connectedCalendars: {
              loading: [
                {
                  connectionId: "connection-1",
                  provider: "googlecalendar",
                  person: { id: "me", name: "Me", image: null },
                },
              ],
              unreadable: [],
            },
          },
        },
      })
      .mockResolvedValue({ data: [], meta: {} });
    render(
      <NextIntlClientProvider
        formats={createFormats("h23")}
        locale="en"
        messages={messages}
        timeZone="UTC"
      >
        <CalendarCopyFreeTimes timeZone="UTC" viewerId="me" />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy free times" }));
    await waitFor(() => expect(getWorkspaceCalendar).toHaveBeenCalledTimes(2), {
      timeout: 3_000,
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("refuses to copy when a connected calendar cannot be read", async () => {
    getWorkspaceCalendar.mockResolvedValue({
      data: [],
      meta: {
        pagination: {
          nextCursor: null,
          connectedCalendars: {
            loading: [],
            unreadable: [
              {
                connectionId: "connection-1",
                provider: "outlook",
                person: { id: "me", name: "Me", image: null },
              },
            ],
          },
        },
      },
    });
    render(
      <NextIntlClientProvider
        formats={createFormats("h23")}
        locale="en"
        messages={messages}
        timeZone="UTC"
      >
        <CalendarCopyFreeTimes timeZone="UTC" viewerId="me" />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy free times" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't read your calendar. Try again.",
      ),
    );
  });

  it("reads every page again when a later page is still loading a calendar", async () => {
    const loadingPage = {
      data: [],
      meta: {
        pagination: {
          nextCursor: null,
          connectedCalendars: {
            loading: [
              {
                connectionId: "connection-1",
                provider: "googlecalendar",
                person: { id: "me", name: "Me", image: null },
              },
            ],
            unreadable: [],
          },
        },
      },
    };
    getWorkspaceCalendar
      .mockResolvedValueOnce({
        data: [],
        meta: { pagination: { nextCursor: "c2" } },
      })
      .mockResolvedValueOnce(loadingPage)
      .mockResolvedValue({ data: [], meta: {} });
    render(
      <NextIntlClientProvider
        formats={createFormats("h23")}
        locale="en"
        messages={messages}
        timeZone="UTC"
      >
        <CalendarCopyFreeTimes timeZone="UTC" viewerId="me" />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy free times" }));
    await waitFor(() => expect(getWorkspaceCalendar).toHaveBeenCalledTimes(3), {
      timeout: 3_000,
    });
    // The third read starts over from the first page.
    expect(getWorkspaceCalendar.mock.calls[2]?.[0]).not.toHaveProperty(
      "cursor",
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("refuses to copy when a later page cannot read a calendar", async () => {
    getWorkspaceCalendar
      .mockResolvedValueOnce({
        data: [],
        meta: { pagination: { nextCursor: "c2" } },
      })
      .mockResolvedValue({
        data: [],
        meta: {
          pagination: {
            nextCursor: null,
            connectedCalendars: {
              loading: [],
              unreadable: [
                {
                  connectionId: "connection-1",
                  provider: "outlook",
                  person: { id: "me", name: "Me", image: null },
                },
              ],
            },
          },
        },
      });
    render(
      <NextIntlClientProvider
        formats={createFormats("h23")}
        locale="en"
        messages={messages}
        timeZone="UTC"
      >
        <CalendarCopyFreeTimes timeZone="UTC" viewerId="me" />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy free times" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't read your calendar. Try again.",
      ),
    );
  });

  it("copies from the live clock when the Calendar stayed open past midnight", async () => {
    // Opened Monday 23:50; copied Tuesday 09:15.
    vi.setSystemTime(new Date("2026-12-07T23:50:00.000Z"));
    renderCopy([]);
    expect(getWorkspaceCalendar).toHaveBeenCalledWith(
      expect.objectContaining({ from: new Date("2026-12-07T00:00:00.000Z") }),
    );
    const hour = screen.getByRole("button", { name: "1 hour" });
    await waitFor(() => expect(hour).not.toHaveAttribute("aria-busy"));
    vi.setSystemTime(new Date("2026-12-08T09:15:00.000Z"));
    fireEvent.click(hour);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        [
          "Tue, Dec 8: 09:30–18:00",
          "Wed, Dec 9: 08:00–18:00",
          "Thu, Dec 10: 08:00–18:00",
          "Fri, Dec 11: 08:00–18:00",
          "Mon, Dec 14: 08:00–18:00",
          "Times in UTC",
        ].join("\n"),
      ),
    );
  });
});
