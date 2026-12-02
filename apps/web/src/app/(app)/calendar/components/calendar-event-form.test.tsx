import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import { CalendarEventForm } from "./calendar-event-form";

const people = [
  { id: "me", name: "Me", image: null, email: "me@example.com" },
  { id: "ana", name: "Ana Example", image: null, email: "ana@example.com" },
  { id: "ben", name: "Ben Example", image: null, email: "ben@example.com" },
];

const anaBusy = {
  id: "m1",
  kind: "meeting",
  eventType: "meeting",
  allDay: false,
  scheduledAt: new Date("2026-12-07T08:00:00.000Z"),
  endsAt: new Date("2026-12-07T10:00:00.000Z"),
  person: { id: "ana", name: "Ana Example", image: null },
} as unknown as WorkspaceCalendarEntry;

function renderForm(guests: string[]) {
  const onDraftChange = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CalendarEventForm
        busy={false}
        connections={[]}
        editingId={null}
        entries={[anaBusy]}
        initial={{
          title: "Plan",
          date: "2026-12-07",
          start: "15:00",
          end: "16:00",
          connectionId: null,
          guests,
          location: "",
          description: "",
        }}
        input={{ today: "2026-12-01", people, viewerId: "me" }}
        onClose={vi.fn()}
        onDraftChange={onDraftChange}
        onSubmit={vi.fn()}
        people={people}
        range={{ fromDay: "2026-12-07", toDay: "2026-12-08" }}
        scopeError={false}
        timeZone="UTC"
      />
    </NextIntlClientProvider>,
  );
  return { onDraftChange };
}

describe("CalendarEventForm find a time", () => {
  it("says nothing until a teammate is a guest", () => {
    renderForm([]);
    expect(screen.queryByTestId("calendar-find-a-time")).toBeNull();
  });

  it("offers the first free hours and sets the time on a click", () => {
    const { onDraftChange } = renderForm([
      "ana@example.com",
      "ben@example.com",
    ]);
    const box = screen.getByTestId("calendar-find-a-time");
    const first = screen.getByRole("button", { name: "Mon, Dec 7, 10:00" });
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(box).toHaveTextContent(
      "No meetings visible for Ben Example. Their calendar may be private or not connected.",
    );

    fireEvent.click(first);

    expect(onDraftChange).toHaveBeenLastCalledWith({
      date: "2026-12-07",
      start: "10:00",
      end: "11:00",
    });
    expect(first).toHaveAttribute("aria-pressed", "true");
  });
});
