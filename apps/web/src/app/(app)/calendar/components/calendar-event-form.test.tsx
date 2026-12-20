import type { CalendarTeamPerson } from "@sokosumi/core-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormats, type HourCycle } from "@/i18n/time-format";
import { meetingEntry } from "@/test/calendar-entries";
import messages from "../../../../../messages/en.json";
import { CalendarEventForm } from "./calendar-event-form";

const people: CalendarTeamPerson[] = [
  { id: "me", name: "Me", image: null, email: "me@example.com" },
  { id: "ana", name: "Ana Example", image: null, email: "ana@example.com" },
  { id: "ben", name: "Ben Example", image: null, email: "ben@example.com" },
];

const anaBusy = meetingEntry(
  "ana",
  "2026-12-07T08:00:00.000Z",
  "2026-12-07T10:00:00.000Z",
);
const meBusy = meetingEntry(
  "me",
  "2026-12-07T12:00:00.000Z",
  "2026-12-07T13:00:00.000Z",
);

// Loads every image URL, synchronously, so the Avatar shows the picture.
class LoadedImage {
  naturalWidth = 100;
  complete = true;
  addEventListener() {}
  removeEventListener() {}
  set src(_value: string) {}
}

afterEach(() => vi.unstubAllGlobals());

function renderForm({
  guests,
  team = people,
  entries = [anaBusy],
  range = { fromDay: "2026-12-07", toDay: "2026-12-08" },
  start = "15:00",
  end = "16:00",
  hourCycle = "h23",
}: {
  guests: string[];
  entries?: ReturnType<typeof meetingEntry>[];
  range?: { fromDay: string; toDay: string } | null;
  start?: string;
  end?: string;
  hourCycle?: HourCycle;
  team?: CalendarTeamPerson[];
}) {
  const onDraftChange = vi.fn();
  render(
    <NextIntlClientProvider
      formats={createFormats(hourCycle)}
      locale="en"
      messages={messages}
      timeZone="UTC"
    >
      <CalendarEventForm
        busy={false}
        connections={[]}
        editingId={null}
        entries={entries}
        initial={{
          title: "Plan",
          date: "2026-12-07",
          start,
          end,
          connectionId: null,
          visibility: "BUSY",
          guests,
          location: "",
          description: "",
        }}
        input={{ today: "2026-12-01", people, viewerId: "me" }}
        onClose={vi.fn()}
        onDraftChange={onDraftChange}
        onSubmit={vi.fn()}
        people={team}
        range={range ?? undefined}
        scopeError={false}
        timeZone="UTC"
      />
    </NextIntlClientProvider>,
  );
  return { onDraftChange };
}

describe("CalendarEventForm find a time", () => {
  it("says nothing until a teammate is a guest, or when the read cannot tell", () => {
    renderForm({ guests: [] });
    expect(screen.queryByTestId("calendar-find-a-time")).toBeNull();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("offers no times when the page read no availability", () => {
    renderForm({ guests: ["ana@example.com"], range: null });
    expect(screen.queryByTestId("calendar-find-a-time")).toBeNull();
  });

  it("offers the first times with no visible conflict and sets the time on a click", () => {
    const { onDraftChange } = renderForm({
      guests: ["ana@example.com", "ben@example.com"],
      entries: [anaBusy, meBusy],
    });
    const box = screen.getByTestId("calendar-find-a-time");
    expect(box).toHaveTextContent("No conflicts we can see");
    expect(screen.getByRole("status")).toHaveTextContent("3 times found");
    const first = screen.getByRole("button", { name: "Mon, Dec 7, 10:00" });
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(box).toHaveTextContent("Calendars we can't see: Ben Example.");

    fireEvent.click(first);

    expect(onDraftChange).toHaveBeenLastCalledWith({
      date: "2026-12-07",
      start: "10:00",
      end: "11:00",
    });
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(first.className).toContain("aria-pressed:border-foreground");
  });

  it("shows a face for you and each teammate guest, with their picture", () => {
    vi.stubGlobal("Image", LoadedImage);
    renderForm({
      guests: ["ana@example.com", "kim@outside.example"],
      team: people.map((person) =>
        person.id === "ana"
          ? { ...person, image: "https://example.com/ana.png" }
          : person,
      ),
    });
    const faces = screen.getByTestId("calendar-find-a-time-faces");
    expect(faces.querySelector("img")).toHaveAttribute(
      "src",
      "https://example.com/ana.png",
    );
    expect(faces.querySelectorAll("[data-slot=avatar]")).toHaveLength(2);
    expect(faces).toHaveTextContent(/^MA$/);
  });

  it("names the host and outside guests it cannot check", () => {
    renderForm({ guests: ["ana@example.com", "kim@outside.example"] });
    expect(screen.getByTestId("calendar-find-a-time")).toHaveTextContent(
      "Calendars we can't see: you, kim@outside.example.",
    );
  });

  it("shows times in the viewer's 12-hour clock", () => {
    renderForm({ guests: ["ana@example.com"], hourCycle: "h12" });
    expect(
      screen.getByRole("button", { name: "Mon, Dec 7, 10:00 AM" }),
    ).toBeInTheDocument();
  });

  it("counts a 23:00 to 23:59 draft as a full hour", () => {
    const { onDraftChange } = renderForm({
      guests: ["ana@example.com"],
      start: "23:00",
      end: "23:59",
    });
    fireEvent.click(screen.getByRole("button", { name: "Mon, Dec 7, 10:00" }));
    expect(onDraftChange).toHaveBeenLastCalledWith({
      date: "2026-12-07",
      start: "10:00",
      end: "11:00",
    });
  });

  it("keeps an End typed by hand, even 23:59", () => {
    const { onDraftChange } = renderForm({
      guests: ["ana@example.com"],
      start: "22:00",
      end: "23:00",
    });
    fireEvent.change(screen.getByLabelText("End"), {
      target: { value: "23:59" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mon, Dec 7, 10:00" }));
    expect(onDraftChange).toHaveBeenLastCalledWith({
      date: "2026-12-07",
      start: "10:00",
      end: "11:59",
    });
  });

  it("puts the times after the guest field, which stays one group", () => {
    renderForm({ guests: ["ana@example.com"] });
    const input = screen.getByRole("textbox", {
      name: "Add an e-mail address",
    });
    expect(
      input.compareDocumentPosition(
        screen.getByTestId("calendar-find-a-time"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("says so, out loud too, when nobody has a free hour", () => {
    renderForm({
      guests: ["ana@example.com"],
      entries: [
        meetingEntry(
          "ana",
          "2026-12-07T00:00:00.000Z",
          "2026-12-07T23:00:00.000Z",
        ),
      ],
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "No free time we can see in this view. Try a later date.",
    );
    expect(screen.getByTestId("calendar-find-a-time")).not.toHaveTextContent(
      "No conflicts we can see",
    );
  });
});

describe("CalendarEventForm start time", () => {
  it("moves the event keeping its duration when Start moves past End", () => {
    const { onDraftChange } = renderForm({
      guests: [],
      start: "04:00",
      end: "05:00",
    });

    fireEvent.change(screen.getByLabelText("Start"), {
      target: { value: "10:00" },
    });

    expect(screen.getByLabelText("Start")).toHaveValue("10:00");
    expect(screen.getByLabelText("End")).toHaveValue("11:00");
    expect(onDraftChange).toHaveBeenLastCalledWith({
      date: "2026-12-07",
      start: "10:00",
      end: "11:00",
    });
  });

  it("preserves a non-hour duration when Start moves to or past End", () => {
    const { onDraftChange } = renderForm({
      guests: [],
      start: "09:00",
      end: "10:30",
    });

    fireEvent.change(screen.getByLabelText("Start"), {
      target: { value: "10:30" },
    });

    expect(screen.getByLabelText("Start")).toHaveValue("10:30");
    expect(screen.getByLabelText("End")).toHaveValue("12:00");
    expect(onDraftChange).toHaveBeenLastCalledWith({
      date: "2026-12-07",
      start: "10:30",
      end: "12:00",
    });
  });

  it("caps the moved End at 23:59", () => {
    const { onDraftChange } = renderForm({
      guests: [],
      start: "09:00",
      end: "11:00",
    });

    fireEvent.change(screen.getByLabelText("Start"), {
      target: { value: "23:00" },
    });

    expect(screen.getByLabelText("Start")).toHaveValue("23:00");
    expect(screen.getByLabelText("End")).toHaveValue("23:59");
    expect(onDraftChange).toHaveBeenLastCalledWith({
      date: "2026-12-07",
      start: "23:00",
      end: "23:59",
    });
  });

  it("leaves End alone when Start stays before End", () => {
    const { onDraftChange } = renderForm({
      guests: [],
      start: "09:00",
      end: "11:00",
    });

    fireEvent.change(screen.getByLabelText("Start"), {
      target: { value: "10:00" },
    });

    expect(screen.getByLabelText("Start")).toHaveValue("10:00");
    expect(screen.getByLabelText("End")).toHaveValue("11:00");
    expect(onDraftChange).toHaveBeenLastCalledWith({
      date: "2026-12-07",
      start: "10:00",
      end: "11:00",
    });
  });
});
