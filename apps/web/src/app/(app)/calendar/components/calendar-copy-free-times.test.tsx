import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormats, type HourCycle } from "@/i18n/time-format";
import { meetingEntry } from "@/test/calendar-entries";
import messages from "../../../../../messages/en.json";
import { CalendarCopyFreeTimes } from "./calendar-copy-free-times";

const { toast } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("sonner", () => ({ toast }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderCopy(
  entries: ReturnType<typeof meetingEntry>[],
  hourCycle: HourCycle = "h23",
) {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  render(
    <NextIntlClientProvider
      formats={createFormats(hourCycle)}
      locale="en"
      messages={messages}
      timeZone="UTC"
    >
      <CalendarCopyFreeTimes
        entries={entries}
        // 2026-12-07 is a Monday; the range ends before Wednesday.
        range={{ fromDay: "2026-12-07", toDay: "2026-12-09" }}
        timeZone="UTC"
        today="2026-12-01"
        viewerId="me"
      />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy free times" }));
  return writeText;
}

describe("CalendarCopyFreeTimes", () => {
  it("copies your free stretches per day with the time zone", async () => {
    const writeText = renderCopy([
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
    fireEvent.click(screen.getByRole("button", { name: "1 hour" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        [
          "Mon, Dec 7: 08:00–10:00, 11:00–18:00",
          "Tue, Dec 8: 08:00–18:00",
          "Times in UTC",
        ].join("\n"),
      ),
    );
    expect(toast.success).toHaveBeenCalledWith("Free times copied");
  });

  it("follows the 12-hour clock preference", async () => {
    const writeText = renderCopy(
      [
        meetingEntry(
          "me",
          "2026-12-08T08:00:00.000Z",
          "2026-12-08T18:00:00.000Z",
        ),
      ],
      "h12",
    );
    fireEvent.click(screen.getByRole("button", { name: "30 min" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "Mon, Dec 7: 8:00 AM–6:00 PM\nTimes in UTC",
      ),
    );
  });

  it("says so and copies nothing when the days shown are full", () => {
    const writeText = renderCopy([
      meetingEntry(
        "me",
        "2026-12-07T08:00:00.000Z",
        "2026-12-08T18:00:00.000Z",
      ),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "30 min" }));
    expect(writeText).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith(
      "No free time in the days shown. Try the next week.",
    );
  });
});
