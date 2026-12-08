import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarSidebarSlot } from "@/app/components/sidebar/components/calendar-sidebar-slot";
import { WorkspaceCalendar } from "./workspace-calendar";

const {
  isMobileMock,
  urlUpdates,
  refreshMock,
  patchConnectionMock,
  postEventMock,
  deleteEventMock,
  patchEventMock,
} = vi.hoisted(() => ({
  isMobileMock: vi.fn(() => false),
  urlUpdates: [] as URLSearchParams[],
  refreshMock: vi.fn(),
  patchConnectionMock: vi.fn(),
  postEventMock: vi.fn(),
  deleteEventMock: vi.fn(),
  patchEventMock: vi.fn(),
}));

vi.mock("next-intl", async () => {
  const { createTestFormatter } = await import("@/test/intl-formatter");
  const formatter = createTestFormatter({ locale: "en-US" });
  return {
    useFormatter: () => formatter,
    useLocale: () => "en",
    useTranslations: () =>
      Object.assign(
        (key: string, values?: Record<string, string | number>) =>
          values ? `${key} ${JSON.stringify(values)}` : key,
        { rich: (key: string) => key },
      ),
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: refreshMock }),
}));
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => isMobileMock(),
}));
vi.mock("@/lib/ably/calendar-realtime-bridge", () => ({
  CalendarRealtimeBridge: () => null,
}));
vi.mock("@/app/tasks/components/create-task-modal", () => ({
  useCreateTaskModal: () => ({ handleOpenWithDefaults: vi.fn() }),
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({}),
}));
vi.mock("@sokosumi/core-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/core-client")>()),
  patchWorkspacesCalendarConnectionsById: (args: unknown) =>
    patchConnectionMock(args),
  postWorkspacesCalendarConnectionsByIdHide: vi.fn(),
  postWorkspacesCalendarEvents: (args: unknown) => postEventMock(args),
  patchWorkspacesCalendarEventsById: (args: unknown) => patchEventMock(args),
  deleteWorkspacesCalendarEventsById: (args: unknown) => deleteEventMock(args),
}));
vi.mock("@/lib/actions/task-schedule/action", () => ({
  createTaskSchedule: vi.fn(),
  changeTaskScheduleRun: vi.fn(),
}));
vi.mock("@/lib/actions/project/action", () => ({
  createProjectSocialPost: vi.fn(),
  scheduleProjectSocialPost: vi.fn(),
}));
vi.mock("@/lib/actions/soko-bot/action", () => ({
  changeSokoBotScheduleRunAction: vi.fn(),
}));
vi.mock("@/lib/services/company.client", () => ({ companyService: {} }));
vi.mock("@/lib/services/contacts.client", () => ({ contactsService: {} }));

const SOURCE = {
  sourceId: "workspace:11111111-1111-7111-8111-111111111111",
  sourceWorkspaceId: "11111111-1111-7111-8111-111111111111",
  sourceType: "WORKSPACE" as const,
  sourceProjectId: null,
};
const PATRICK = {
  id: "user-1",
  name: "Patrick Tobler",
  image: null,
  email: "patrick@example.com",
};
const ALBINA = {
  id: "user-2",
  name: "Albina",
  image: null,
  email: "albina@example.com",
};
const prefs = (layers: string[] = [], people: string[] = []) => ({
  layers: layers as never[],
  people,
  hidden: [],
  hideMe: false,
});
const CONNECTION = "44444444-4444-7444-8444-444444444444";

function run(
  id: string,
  at: string,
  scheduleId: string,
): WorkspaceCalendarEntry {
  return {
    id,
    kind: "RUN",
    automation: true,
    scheduleId,
    scheduleRevision: 1,
    canChangeRun: true,
    taskId: null,
    taskName: "Daily loop hygiene",
    taskStatus: null,
    taskAssigneeId: null,
    taskAssigneeUserId: null,
    taskOwnerId: PATRICK.id,
    scheduledAt: new Date(at),
    originalScheduledAt: new Date(at),
    state: "PLANNED",
    person: PATRICK,
    ...SOURCE,
  };
}

const ITEMS: WorkspaceCalendarEntry[] = [
  {
    id: "run-1",
    kind: "RUN",
    scheduleId: "33333333-3333-7333-8333-333333333333",
    scheduleRevision: 1,
    canChangeRun: true,
    taskId: null,
    taskName: "Competitor report",
    taskStatus: null,
    taskAssigneeId: null,
    taskAssigneeUserId: null,
    taskOwnerId: PATRICK.id,
    scheduledAt: new Date("2026-12-01T09:00:00.000Z"),
    originalScheduledAt: new Date("2026-12-01T09:00:00.000Z"),
    state: "PLANNED",
    person: PATRICK,
    ...SOURCE,
  },
  {
    id: "meeting:c1:e1",
    kind: "meeting",
    scheduledAt: new Date("2026-12-01T09:10:00.000Z"),
    endsAt: new Date("2026-12-01T10:10:00.000Z"),
    allDay: false,
    connectionId: "55555555-4444-7444-8444-444444444444",
    provider: "googlecalendar",
    eventId: "e1",
    busy: true,
    eventType: "meeting",
    workingLocation: null,
    title: null,
    own: false,
    visibility: null,
    location: null,
    guests: [],
    description: null,
    link: null,
    joinUrl: null,
    person: ALBINA,
    ...SOURCE,
  },
  {
    id: "meeting:c0:e2",
    kind: "meeting",
    scheduledAt: new Date("2026-12-01T14:00:00.000Z"),
    endsAt: new Date("2026-12-01T15:00:00.000Z"),
    allDay: false,
    connectionId: CONNECTION,
    provider: "googlecalendar",
    eventId: "e2",
    busy: false,
    eventType: "meeting",
    workingLocation: null,
    title: "Board call",
    own: true,
    visibility: "BUSY",
    location: "Google Meet",
    guests: ["sascha@example.com"],
    description: "Q4 numbers",
    link: "https://calendar.google.com/e/2",
    joinUrl: "https://meet.google.com/abc",
    person: PATRICK,
    ...SOURCE,
  },
  {
    id: "meeting:c0:wl",
    kind: "meeting",
    scheduledAt: new Date("2026-12-01T00:00:00.000Z"),
    endsAt: new Date("2026-12-02T00:00:00.000Z"),
    allDay: true,
    connectionId: CONNECTION,
    provider: "googlecalendar",
    eventId: "wl",
    busy: false,
    eventType: "workingLocation",
    workingLocation: "home",
    title: "Home",
    own: true,
    visibility: "BUSY",
    location: null,
    guests: [],
    description: null,
    link: null,
    joinUrl: null,
    person: PATRICK,
    ...SOURCE,
  },
  run("loop-1", "2026-12-01T07:00:00.000Z", "loop"),
  run("loop-2", "2026-12-01T12:00:00.000Z", "loop"),
  run("loop-3", "2026-12-01T18:00:00.000Z", "loop"),
  {
    id: "leave:1:2026-12-02",
    kind: "companyLeave",
    scheduledAt: new Date("2026-12-02T00:00:00.000Z"),
    leaveId: "55555555-5555-7555-8555-555555555555",
    personId: "66666666-6666-7666-8666-666666666666",
    personName: "Albina",
    userId: ALBINA.id,
    leaveKind: "HOLIDAY",
    date: "2026-12-02",
    from: "2026-12-02",
    to: "2026-12-04",
    allDay: true,
    person: ALBINA,
    ...SOURCE,
  },
];

function renderCalendar(
  search = "",
  props: Partial<React.ComponentProps<typeof WorkspaceCalendar>> = {},
) {
  urlUpdates.length = 0;
  return render(calendarTree(search, props));
}

function calendarTree(
  search = "",
  props: Partial<React.ComponentProps<typeof WorkspaceCalendar>> = {},
) {
  return (
    <NuqsTestingAdapter
      onUrlUpdate={({ searchParams }) => urlUpdates.push(searchParams)}
      searchParams={search}
    >
      <CalendarSidebarSlot />
      <WorkspaceCalendar
        activeOrganizationId="org"
        canViewAs
        connections={[
          {
            id: CONNECTION,
            provider: "googlecalendar",
            name: "Google Calendar",
            calendarVisibility: "BUSY",
            hiddenEventCount: 0,
            status: "CONNECTED",
            connectedAt: null,
          },
        ]}
        currentUserId={PATRICK.id}
        initialDate="2026-12-01"
        items={ITEMS}
        latestDate="2027-02-28"
        loadedView="week"
        newsletterEnabled
        people={[PATRICK, ALBINA]}
        renderedTimezone="UTC"
        sources={[]}
        todayKey="2026-11-30"
        workspaceId="ws"
        {...props}
      />
    </NuqsTestingAdapter>
  );
}

describe("WorkspaceCalendar", () => {
  beforeEach(() => {
    document.cookie = "sokosumi.calendar=; path=/; max-age=0";
    isMobileMock.mockReturnValue(false);
    vi.stubGlobal("Intl", Intl);
  });

  it("opens on Me: only the viewer's own calendar, nothing of Sokosumi's, the working location beside the day", () => {
    renderCalendar("?view=week&timezone=UTC");
    const week = screen.getByTestId("calendar-week");
    const entries = within(week).getAllByTestId("calendar-entry");
    // Albina's busy block, the plan, the runs and her days away are all opt-in.
    expect(entries.map((entry) => entry.getAttribute("data-kind"))).toEqual([
      "meeting",
    ]);
    expect(entries[0]).toHaveTextContent("Board call");
    expect(within(week).queryByTestId("calendar-fold-pill")).toBeNull();
    expect(
      within(week).getByTestId("calendar-working-location"),
    ).toHaveTextContent("header.home");
    expect(screen.queryByTestId("calendar-away")).toBeNull();
    expect(within(week).queryByText("week.allDay")).toBeNull();
  });

  it("adds a teammate and a layer: her busy block hatched, runs folded to a pill, the plan on the grid", () => {
    renderCalendar("?view=week&timezone=UTC", {
      prefs: prefs(["tasks"], ["user-2"]),
    });
    const week = screen.getByTestId("calendar-week");
    const entries = within(week).getAllByTestId("calendar-entry");
    const busy = entries.find(
      (entry) =>
        entry.getAttribute("data-kind") === "meeting" &&
        entry.textContent?.includes("meeting.busy"),
    );
    expect(busy).toHaveClass("calendar-block-busy");
    expect(within(week).getByTestId("calendar-away")).toHaveTextContent(
      "Albina",
    );
    expect(within(week).getByTestId("calendar-fold-pill")).toHaveTextContent(
      'fold.runs {"count":3}',
    );
    expect(
      entries.filter((entry) => entry.getAttribute("data-kind") === "RUN"),
    ).toHaveLength(1);
  });

  it("spreads a layer's automation on the grid when the URL says so", () => {
    renderCalendar("?view=week&timezone=UTC&fold=sokoBot,social", {
      prefs: prefs(["tasks"]),
    });
    const week = screen.getByTestId("calendar-week");
    expect(within(week).queryByTestId("calendar-fold-pill")).toBeNull();
    expect(
      within(week)
        .getAllByTestId("calendar-entry")
        .filter((entry) => entry.getAttribute("data-kind") === "RUN"),
    ).toHaveLength(4);
  });

  it("opens the fold popover from a pill and spreads the layer from there", async () => {
    renderCalendar("?view=week&timezone=UTC", { prefs: prefs(["tasks"]) });
    fireEvent.click(screen.getByTestId("calendar-fold-pill"));
    const panel = screen.getByTestId("calendar-fold-panel");
    expect(panel).toHaveTextContent("Daily loop hygiene");
    fireEvent.click(within(panel).getByRole("button", { name: "fold.spread" }));
    await waitFor(() =>
      expect(urlUpdates.at(-1)?.get("fold")).toBe("sokoBot,social"),
    );
  });

  it("switches a Sokosumi layer on from Show, and remembers it in a cookie", async () => {
    renderCalendar("?view=week&timezone=UTC");
    expect(
      within(screen.getByTestId("calendar-week")).queryAllByTestId(
        "calendar-entry",
      ),
    ).toHaveLength(1);
    fireEvent.click(screen.getByTestId("calendar-show"));
    fireEvent.click(await screen.findByRole("switch", { name: /layer.tasks/ }));
    await waitFor(() =>
      expect(
        within(screen.getByTestId("calendar-week")).queryAllByTestId(
          "calendar-entry",
        ).length,
      ).toBeGreaterThan(1),
    );
    expect(decodeURIComponent(document.cookie)).toContain('"layers":["tasks"]');
  });

  it("switches views from the toolbar and the keyboard, through the URL", async () => {
    renderCalendar("?view=week&timezone=UTC");
    fireEvent.keyDown(document, { key: "k" });
    await waitFor(() =>
      expect(urlUpdates.at(-1)?.get("date")).toBe("2026-12-08"),
    );
    fireEvent.keyDown(document, { key: "." });
    await waitFor(() =>
      expect(urlUpdates.at(-1)?.get("date")).toBe("2026-11-30"),
    );
    fireEvent.click(screen.getAllByRole("radio", { name: "view.month" })[0]!);
    await waitFor(() => expect(urlUpdates.at(-1)?.get("view")).toBe("month"));
    fireEvent.keyDown(document, { key: "d" });
    await waitFor(() => expect(urlUpdates.at(-1)?.get("view")).toBe("day"));
  });

  it("draws one column in Day view", () => {
    const { container } = renderCalendar(
      "?view=day&timezone=UTC&date=2026-12-01",
    );
    expect(container.querySelectorAll("[data-grid]")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Tuesday",
    );
  });

  it("lists added people in the sidebar; unchecking one takes her off the calendar", async () => {
    renderCalendar("?view=week&timezone=UTC", {
      prefs: prefs([], ["user-2"]),
    });
    expect(screen.getByTestId("calendar-away")).toHaveTextContent("Albina");
    const rail = screen.getByTestId("calendar-rail");
    fireEvent.click(within(rail).getByRole("checkbox", { name: /Albina/ }));
    await waitFor(() =>
      expect(screen.queryByTestId("calendar-away")).toBeNull(),
    );
    expect(decodeURIComponent(document.cookie)).toContain('"people":[]');
  });

  it("lists every member in the sidebar with what they share; only the viewer is ticked", () => {
    renderCalendar("?view=week&timezone=UTC");
    const rail = screen.getByTestId("calendar-rail");
    expect(
      within(rail).getByRole("checkbox", { name: /Patrick/ }),
    ).toBeChecked();
    const albina = within(rail).getByRole("checkbox", { name: /Albina/ });
    expect(albina).not.toBeChecked();
    expect(rail).toHaveTextContent("rail.hint.BUSY");
    fireEvent.click(albina);
    expect(decodeURIComponent(document.cookie)).toContain(
      '"people":["user-2"]',
    );
  });

  it("ends the 24-hour grid at midnight with at most 16px of padding, and the calendar above the phone's tab bar", () => {
    renderCalendar("?view=week&timezone=UTC");
    const week = screen.getByTestId("calendar-week");
    const grid = week.firstElementChild as HTMLElement;
    // 24 hours of 44px, then at most the padding class (pb-2 = 8px).
    expect(grid).toHaveClass("pb-2");
    expect(week.querySelector("[data-grid]")).toHaveStyle({ height: "1056px" });
    // The phone's calendar stops above the floating tab bar, not behind it.
    expect(screen.getByTestId("workspace-calendar").className).toContain(
      "env(safe-area-inset-bottom)",
    );
  });

  it("scrolls the 24-hour grid with no Earlier or Later buttons", () => {
    renderCalendar("?view=week&timezone=UTC");
    expect(screen.queryByTestId("calendar-earlier")).toBeNull();
    expect(screen.queryByTestId("calendar-later")).toBeNull();
    expect(
      screen.getByTestId("calendar-week").querySelectorAll("[data-grid]")[0],
    ).toHaveStyle({ height: "1056px" });
  });

  it("opens the details in a popover on a click, closes it on Escape, and walks the keys", () => {
    renderCalendar("?view=week&timezone=UTC", { prefs: prefs(["tasks"]) });
    fireEvent.click(
      screen
        .getAllByTestId("calendar-entry")
        .find((entry) => entry.dataset.kind === "RUN")!,
    );
    const detail = screen.getByTestId("calendar-detail");
    expect(detail).toHaveTextContent("Competitor report");
    expect(
      within(detail).getByRole("button", { name: "event.moveRun" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("calendar-detail")).toBeNull();
    fireEvent.keyDown(document, { key: "?" });
    expect(screen.getByTestId("calendar-keys")).toBeInTheDocument();
  });

  it("shows an own meeting with Join, Edit and a menu with Delete", async () => {
    deleteEventMock.mockResolvedValue({ data: { ok: true } });
    renderCalendar("?view=week&timezone=UTC");
    fireEvent.click(
      screen
        .getAllByTestId("calendar-entry")
        .find((entry) => entry.textContent?.includes("Board call"))!,
    );
    const detail = screen.getByTestId("calendar-detail");
    expect(
      within(detail).getByRole("link", { name: "detail.join" }),
    ).toHaveAttribute("href", "https://meet.google.com/abc");
    expect(detail).toHaveTextContent("sascha@example.com");
    fireEvent.click(
      within(detail).getByRole("button", { name: "detail.edit" }),
    );
    expect(screen.getByTestId("calendar-event-title")).toHaveValue(
      "Board call",
    );
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(
      screen
        .getAllByTestId("calendar-entry")
        .find((entry) => entry.textContent?.includes("Board call"))!,
    );
    fireEvent.pointerDown(
      within(screen.getByTestId("calendar-detail")).getByRole("button", {
        name: "detail.more",
      }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "detail.delete" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "remove" }));
    await waitFor(() => expect(deleteEventMock).toHaveBeenCalled());
    expect(deleteEventMock.mock.calls[0]![0]).toMatchObject({
      path: { id: "e2" },
      query: { connectionId: CONNECTION },
    });
  });

  it("moves an own meeting by dragging it, 15 minutes at a time, and writes the new time", async () => {
    patchEventMock.mockResolvedValue({ data: {} });
    renderCalendar("?view=week&timezone=UTC");
    const block = screen
      .getAllByTestId("calendar-entry")
      .find((entry) => entry.textContent?.includes("Board call"))!;
    fireEvent.pointerDown(block, { button: 0, clientX: 10, clientY: 100 });
    // 44px an hour: 55px is an hour and a quarter, snapped to 1h15.
    fireEvent.pointerMove(document, { clientX: 10, clientY: 155 });
    fireEvent.pointerUp(document, { clientX: 10, clientY: 155 });
    await waitFor(() => expect(patchEventMock).toHaveBeenCalled());
    const body = patchEventMock.mock.calls[0]![0].body;
    expect(patchEventMock.mock.calls[0]![0].path).toEqual({ id: "e2" });
    expect(body.startsAt.toISOString()).toBe("2026-12-01T15:15:00.000Z");
    expect(body.endsAt.toISOString()).toBe("2026-12-01T16:15:00.000Z");
    // A drag is not a click: the panel stays closed.
    expect(screen.queryByTestId("calendar-detail")).toBeNull();
  });

  it("moves an own meeting with ⌥ and the arrows, a quarter hour or a day at a time", async () => {
    patchEventMock.mockResolvedValue({ data: {} });
    patchEventMock.mockClear();
    renderCalendar("?view=week&timezone=UTC");
    const block = screen
      .getAllByTestId("calendar-entry")
      .find((entry) => entry.textContent?.includes("Board call"))!;
    fireEvent.keyDown(block, { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(patchEventMock).toHaveBeenCalledTimes(1));
    const first = patchEventMock.mock.calls[0]![0].body;
    expect(first.startsAt.toISOString()).toBe("2026-12-01T14:15:00.000Z");
    fireEvent.keyDown(block, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(patchEventMock).toHaveBeenCalledTimes(2));
    const second = patchEventMock.mock.calls[1]![0].body;
    // The day moves on from where the first nudge left it.
    expect(second.startsAt.toISOString()).toBe("2026-12-02T14:15:00.000Z");
  });

  it("puts a move back on ⌘Z", async () => {
    patchEventMock.mockResolvedValue({ data: {} });
    patchEventMock.mockClear();
    renderCalendar("?view=week&timezone=UTC");
    const block = screen
      .getAllByTestId("calendar-entry")
      .find((entry) => entry.textContent?.includes("Board call"))!;
    fireEvent.keyDown(block, { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(patchEventMock).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(document, { key: "z", metaKey: true });
    await waitFor(() => expect(patchEventMock).toHaveBeenCalledTimes(2));
    expect(patchEventMock.mock.calls[1]![0].body.startsAt.toISOString()).toBe(
      "2026-12-01T14:00:00.000Z",
    );
  });

  it("walks to the previous entry with the arrows while a popover is open", () => {
    renderCalendar("?view=week&timezone=UTC", { prefs: prefs(["tasks"]) });
    fireEvent.click(
      screen
        .getAllByTestId("calendar-entry")
        .find((entry) => entry.textContent?.includes("Board call"))!,
    );
    expect(screen.getByTestId("calendar-detail")).toHaveTextContent(
      "Board call",
    );
    fireEvent.keyDown(document, { key: "ArrowLeft" });
    expect(screen.getByTestId("calendar-detail")).not.toHaveTextContent(
      "Board call",
    );
  });

  it("turns the week on a sideways swipe and ignores a vertical scroll", async () => {
    renderCalendar("?view=week&timezone=UTC&date=2026-12-01");
    const grid = screen.getByTestId("calendar-week");
    fireEvent.wheel(grid, { deltaX: 10, deltaY: 200 });
    expect(urlUpdates).toHaveLength(0);
    fireEvent.wheel(grid, { deltaX: 200, deltaY: 4 });
    await waitFor(() =>
      expect(urlUpdates.at(-1)?.get("date")).toBe("2026-12-08"),
    );
  });

  it("says when the browser is offline", () => {
    const online = vi.spyOn(window.navigator, "onLine", "get");
    online.mockReturnValue(false);
    renderCalendar("?view=week&timezone=UTC");
    expect(screen.getByText("offline")).toBeInTheDocument();
    online.mockRestore();
  });

  it("cancels a drag on Escape and writes nothing", () => {
    patchEventMock.mockClear();
    renderCalendar("?view=week&timezone=UTC");
    const block = screen
      .getAllByTestId("calendar-entry")
      .find((entry) => entry.textContent?.includes("Board call"))!;
    fireEvent.pointerDown(block, { button: 0, clientX: 10, clientY: 100 });
    fireEvent.pointerMove(document, { clientX: 10, clientY: 160 });
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.pointerUp(document, { clientX: 10, clientY: 160 });
    expect(patchEventMock).not.toHaveBeenCalled();
  });

  it("opens the event form on C, fills it from a sentence and writes the event", async () => {
    postEventMock.mockResolvedValue({
      data: { data: { eventId: "e9", link: null } },
    });
    renderCalendar("?view=week&timezone=UTC");
    fireEvent.keyDown(document, { key: "c" });
    const title = screen.getByTestId("calendar-event-title");
    fireEvent.change(title, {
      target: { value: "Call with Albina Tue 10:00" },
    });
    expect(screen.getByTestId("calendar-event-destination")).toHaveTextContent(
      'form.destEvent {"provider":"Google"}',
    );
    expect(screen.getByLabelText("form.date")).toHaveValue("2026-12-01");
    expect(screen.getByLabelText("form.start")).toHaveValue("10:00");
    expect(screen.getByLabelText("form.end")).toHaveValue("11:00");
    expect(screen.getByTestId("calendar-event-guests")).toHaveTextContent(
      "Albina",
    );
    fireEvent.click(screen.getByRole("button", { name: "form.create" }));
    await waitFor(() => expect(postEventMock).toHaveBeenCalled());
    expect(postEventMock.mock.calls[0]![0]).toMatchObject({
      body: {
        connectionId: CONNECTION,
        title: "Call with Albina",
        guests: ["albina@example.com"],
        timeZone: "UTC",
        conference: true,
      },
    });
    expect(postEventMock.mock.calls[0]![0].body.startsAt.toISOString()).toBe(
      "2026-12-01T10:00:00.000Z",
    );
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
  });

  it("says to reconnect the calendar when the write is refused for scope", async () => {
    postEventMock.mockRejectedValue({
      kind: "calendar_write_scope",
      message: "read only",
    });
    renderCalendar("?view=week&timezone=UTC");
    fireEvent.click(screen.getByTestId("calendar-new-event"));
    fireEvent.change(screen.getByTestId("calendar-event-title"), {
      target: { value: "Board prep" },
    });
    // Whatever the hour the test runs at, the event spans a real hour.
    fireEvent.change(screen.getByLabelText("form.start"), {
      target: { value: "09:00" },
    });
    fireEvent.change(screen.getByLabelText("form.end"), {
      target: { value: "10:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "form.create" }));
    const alert = await screen.findByTestId("calendar-event-scope");
    expect(alert).toHaveTextContent('form.reconnect {"provider":"Google"}');
    expect(within(alert).getByRole("link")).toHaveAttribute(
      "href",
      "/calendar/connections",
    );
  });

  it("puts the Team view's people in rows with hour bars and days away hatched", async () => {
    renderCalendar("?view=team&timezone=UTC&date=2026-12-01", {
      prefs: prefs([], ["user-2"]),
    });
    const team = screen.getByTestId("calendar-team");
    expect(within(team).getAllByRole("row")).toHaveLength(3); // header, two people
    const away = within(team).getByRole("button", {
      name: "leaveKind.HOLIDAY",
    });
    expect(away.closest("td")).toHaveClass("calendar-hatched");
    expect(
      within(team).getAllByTestId("calendar-team-bar").length,
    ).toBeGreaterThan(0);
    fireEvent.click(
      team.querySelector('[data-day="2026-12-03"][data-person="user-2"]')!,
    );
    await waitFor(() => expect(urlUpdates.at(-1)?.get("view")).toBe("day"));
    expect(urlUpdates.at(-1)?.get("people")).toBe("user-2");
  });

  it("lists plans and meetings in Agenda, never loops or busy rows, with a Join button", () => {
    renderCalendar("?view=agenda&timezone=UTC", {
      prefs: prefs(["tasks"], ["user-2"]),
    });
    const agenda = screen.getByTestId("calendar-agenda");
    const rows = within(agenda).getAllByTestId("calendar-agenda-row");
    expect(rows.map((row) => row.textContent)).not.toContain(
      expect.stringContaining("meeting.busy"),
    );
    expect(rows.some((row) => row.textContent?.includes("Board call"))).toBe(
      true,
    );
    expect(rows.some((row) => row.textContent?.includes("Daily loop"))).toBe(
      false,
    );
    expect(
      within(agenda).getByRole("link", { name: "detail.join" }),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByTestId("calendar-agenda-left-out"),
    ).toHaveTextContent('agenda.leftOut {"count":3}');
  });

  it("lays the phone out with three days, bars in Month and a sheet for details", () => {
    isMobileMock.mockReturnValue(true);
    const { container } = renderCalendar(
      "?view=week&timezone=UTC&date=2026-12-01",
    );
    expect(screen.queryByTestId("calendar-rail")).toBeNull();
    expect(container.querySelectorAll("[data-grid]")).toHaveLength(3);
    fireEvent.click(screen.getAllByTestId("calendar-entry")[0]!);
    expect(screen.getByRole("dialog")).toHaveTextContent("detail.label");
  });

  it("lists connected calendars in the sidebar, each with a checkbox and a visibility menu", async () => {
    renderCalendar("?view=week&timezone=UTC");
    const rail = screen.getByTestId("calendar-rail");
    expect(rail).toHaveTextContent("Google Calendar");
    expect(
      within(rail).getByRole("button", { name: "visibility.title" }),
    ).toBeInTheDocument();
    fireEvent.click(
      within(rail).getByRole("checkbox", { name: "Google Calendar" }),
    );
    await waitFor(() =>
      expect(decodeURIComponent(document.cookie)).toContain(CONNECTION),
    );
    // Switched off, the calendar's meetings leave the grid.
    expect(screen.queryAllByTestId("calendar-entry")).toHaveLength(0);
  });

  describe("with no connected calendar", () => {
    const SOKOSUMI = "00000000-0000-4000-8000-000000000000";
    const own = {
      id: SOKOSUMI,
      provider: "sokosumi" as const,
      name: "Sokosumi calendar",
      calendarVisibility: "BUSY" as const,
      hiddenEventCount: 0,
      status: "CONNECTED" as const,
      connectedAt: null,
    };

    it("lists the Sokosumi calendar switched on, with one quiet optional connect row", () => {
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      const rail = screen.getByTestId("calendar-rail");
      expect(
        within(rail).getByRole("checkbox", { name: "Sokosumi calendar" }),
      ).toBeChecked();
      // Its events carry their own visibility: no calendar-wide menu.
      expect(
        within(rail).queryByRole("button", { name: "visibility.title" }),
      ).toBeNull();
      expect(
        within(rail).getByRole("link", { name: "rail.connect" }),
      ).toHaveAttribute("href", "/calendar/connections");
      // The empty grid is not a gate.
      expect(screen.queryByRole("link", { name: "empty.connect" })).toBeNull();
    });

    it("creates an event in the Sokosumi calendar with its own visibility", async () => {
      postEventMock.mockResolvedValue({
        data: { data: { eventId: "e1", link: null } },
      });
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      fireEvent.keyDown(document, { key: "c" });
      fireEvent.change(screen.getByTestId("calendar-event-title"), {
        target: { value: "Lunch" },
      });
      expect(
        screen.getByTestId("calendar-event-destination"),
      ).toHaveTextContent("form.destOwn");
      fireEvent.click(screen.getByRole("button", { name: "form.create" }));
      await waitFor(() => expect(postEventMock).toHaveBeenCalled());
      expect(postEventMock.mock.calls[0]![0].body).toMatchObject({
        connectionId: SOKOSUMI,
        title: "Lunch",
        visibility: "BUSY",
      });
    });

    it("adds a pasted list as own events, one per dated line", async () => {
      postEventMock
        .mockResolvedValueOnce({
          data: { data: { eventId: "e1", link: null } },
        })
        .mockResolvedValueOnce({
          data: { data: { eventId: "e2", link: null } },
        });
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      fireEvent.keyDown(document, { key: "c" });
      // Pasting several lines into the title opens the list.
      fireEvent.paste(screen.getByTestId("calendar-event-title"), {
        clipboardData: {
          getData: () => "12 Jan Board meeting\nDec 4 14:30 Launch call\nSoon",
        },
      });
      const rows = within(
        screen.getByTestId("calendar-list-rows"),
      ).getAllByRole("listitem");
      expect(rows).toHaveLength(3);
      expect(rows[2]).toHaveTextContent("noDate");
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      await waitFor(() => expect(refreshMock).toHaveBeenCalled());
      expect(postEventMock).toHaveBeenCalledTimes(2);
      expect(postEventMock.mock.calls[0]![0].body).toMatchObject({
        connectionId: SOKOSUMI,
        title: "Board meeting",
        allDay: true,
        startsAt: new Date("2027-01-12T00:00:00Z"),
        endsAt: new Date("2027-01-13T00:00:00Z"),
        visibility: "BUSY",
      });
      expect(postEventMock.mock.calls[1]![0].body).toMatchObject({
        title: "Launch call",
        allDay: false,
        startsAt: new Date("2026-12-04T14:30:00Z"),
        endsAt: new Date("2026-12-04T15:30:00Z"),
      });
      // Done: the panel closes on the first day added.
      expect(screen.queryByTestId("calendar-list-form")).toBeNull();
    });

    it("keeps added lines when one fails and retries only the failed one", async () => {
      postEventMock
        .mockResolvedValueOnce({
          data: { data: { eventId: "e1", link: null } },
        })
        .mockRejectedValueOnce(new Error("down"))
        .mockResolvedValueOnce({
          data: { data: { eventId: "e3", link: null } },
        });
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      fireEvent.keyDown(document, { key: "c" });
      fireEvent.click(screen.getByTestId("calendar-event-list"));
      fireEvent.change(screen.getByTestId("calendar-list-text"), {
        target: { value: "Dec 4 Alpha\nDec 5 Beta" },
      });
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      await waitFor(() =>
        expect(screen.getByTestId("calendar-list-add")).toHaveTextContent(
          'retry {"count":1}',
        ),
      );
      const rows = within(
        screen.getByTestId("calendar-list-rows"),
      ).getAllByRole("listitem");
      expect(rows[0]).toHaveAttribute("data-outcome", "added");
      expect(rows[1]).toHaveAttribute("data-outcome", "failed");
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      await waitFor(() => expect(postEventMock).toHaveBeenCalledTimes(3));
      expect(postEventMock.mock.calls[2]![0].body).toMatchObject({
        title: "Beta",
      });
      await waitFor(() =>
        expect(screen.queryByTestId("calendar-list-form")).toBeNull(),
      );
    });
  });

  describe("list with a Sokosumi calendar", () => {
    const own = {
      id: "00000000-0000-4000-8000-000000000000",
      provider: "sokosumi" as const,
      name: "Sokosumi calendar",
      calendarVisibility: "BUSY" as const,
      hiddenEventCount: 0,
      status: "CONNECTED" as const,
      connectedAt: null,
    };
    const created = (eventId: string) => ({
      data: { data: { eventId, link: null } },
    });
    const openList = () => {
      fireEvent.keyDown(document, { key: "c" });
      fireEvent.click(screen.getByTestId("calendar-event-list"));
    };
    const typeList = (value: string) =>
      fireEvent.change(screen.getByTestId("calendar-list-text"), {
        target: { value },
      });

    it("keeps what was typed in New event across the list and Back", () => {
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      fireEvent.keyDown(document, { key: "c" });
      fireEvent.change(screen.getByTestId("calendar-event-title"), {
        target: { value: "Lunch" },
      });
      fireEvent.change(
        screen.getByPlaceholderText("form.wherePlaceholderOwn"),
        {
          target: { value: "Cafe" },
        },
      );
      fireEvent.click(screen.getByTestId("calendar-event-list"));
      fireEvent.click(screen.getByRole("button", { name: "back" }));
      expect(screen.getByTestId("calendar-event-title")).toHaveValue("Lunch");
      expect(
        screen.getByPlaceholderText("form.wherePlaceholderOwn"),
      ).toHaveValue("Cafe");
    });

    it("ends a late line an hour later, past midnight", async () => {
      postEventMock.mockResolvedValueOnce(created("e1"));
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      openList();
      typeList("Dec 4 23:30 Night shift");
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      await waitFor(() => expect(postEventMock).toHaveBeenCalledTimes(1));
      expect(postEventMock.mock.calls[0]![0].body).toMatchObject({
        startsAt: new Date("2026-12-04T23:30:00Z"),
        endsAt: new Date("2026-12-05T00:30:00Z"),
        allDay: false,
      });
    });

    it("shows the year it will save and never sends a timed stretch", async () => {
      postEventMock.mockResolvedValueOnce(created("e1"));
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      openList();
      typeList("Jan 4-8 14:00 Ski week\nJan 12 Board meeting");
      const rows = within(
        screen.getByTestId("calendar-list-rows"),
      ).getAllByRole("listitem");
      expect(rows[0]).toHaveTextContent("timedRange");
      expect(rows[1]).toHaveTextContent("2027");
      expect(screen.getByTestId("calendar-list-add")).toHaveTextContent(
        'add {"count":1}',
      );
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      await waitFor(() => expect(postEventMock).toHaveBeenCalledTimes(1));
      expect(postEventMock.mock.calls[0]![0].body).toMatchObject({
        title: "Board meeting",
        startsAt: new Date("2027-01-12T00:00:00Z"),
        allDay: true,
      });
    });

    it("keeps a run going when the panel closes, and a reopened list cannot send it twice", async () => {
      const pending: Array<(value: unknown) => void> = [];
      postEventMock.mockImplementation(
        () => new Promise((resolve) => pending.push(resolve)),
      );
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      openList();
      typeList("Dec 4 Alpha\nDec 5 Beta");
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      await waitFor(() => expect(pending).toHaveLength(1));
      // Escape closes the panel while the first write is still out.
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByTestId("calendar-list-form")).toBeNull();
      // Pasting the same list again opens the running list, not a new one.
      fireEvent.keyDown(document, { key: "c" });
      fireEvent.paste(screen.getByTestId("calendar-event-title"), {
        clipboardData: { getData: () => "Dec 4 Alpha\nDec 5 Beta" },
      });
      expect(screen.getByTestId("calendar-list-text")).toHaveAttribute(
        "readonly",
      );
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      pending.shift()!(created("e1"));
      await waitFor(() => expect(pending).toHaveLength(1));
      pending.shift()!(created("e2"));
      await waitFor(() =>
        expect(screen.queryByTestId("calendar-list-form")).toBeNull(),
      );
      expect(postEventMock).toHaveBeenCalledTimes(2);
      postEventMock.mockReset();
    });

    it("keeps a run across a date change that remounts the Calendar", async () => {
      const pending: Array<(value: unknown) => void> = [];
      postEventMock.mockImplementation(
        () => new Promise((resolve) => pending.push(resolve)),
      );
      const props = { connections: [own], items: [], calendarKey: "week-1" };
      const view = renderCalendar("?view=week&timezone=UTC", props);
      openList();
      typeList("Dec 4 Alpha\nDec 5 Beta");
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      await waitFor(() => expect(pending).toHaveLength(1));
      fireEvent.keyDown(document, { key: "Escape" });
      // A new date or view gives the Calendar a new key while a write is out.
      view.rerender(
        calendarTree("?view=week&timezone=UTC", {
          ...props,
          calendarKey: "week-2",
        }),
      );
      openList();
      expect(screen.getByTestId("calendar-list-text")).toHaveValue(
        "Dec 4 Alpha\nDec 5 Beta",
      );
      expect(screen.getByTestId("calendar-list-text")).toHaveAttribute(
        "readonly",
      );
      fireEvent.click(screen.getByTestId("calendar-list-add"));
      pending.shift()!(created("e1"));
      await waitFor(() => expect(pending).toHaveLength(1));
      pending.shift()!(created("e2"));
      await waitFor(() => expect(refreshMock).toHaveBeenCalled());
      expect(postEventMock).toHaveBeenCalledTimes(2);
      postEventMock.mockReset();
    });

    it("refuses a time the clocks skip in the Calendar's zone", () => {
      renderCalendar("?view=week&timezone=America/Los_Angeles", {
        connections: [own],
        items: [],
        renderedTimezone: "America/Los_Angeles",
      });
      openList();
      typeList("2027-03-14 02:30 Launch\n2027-03-14 03:30 Launch");
      const rows = within(
        screen.getByTestId("calendar-list-rows"),
      ).getAllByRole("listitem");
      expect(rows[0]).toHaveTextContent("noSuchTime");
      expect(rows[1]).toHaveTextContent("3:30");
      expect(screen.getByTestId("calendar-list-add")).toHaveTextContent(
        'add {"count":1}',
      );
    });

    it("marks every all-day row All day, stretches too", () => {
      renderCalendar("?view=week&timezone=UTC", {
        connections: [own],
        items: [],
      });
      openList();
      typeList("Dec 21-23 Team offsite");
      expect(
        within(screen.getByTestId("calendar-list-rows")).getByRole("listitem"),
      ).toHaveTextContent("allDay");
    });
  });

  it("offers the list only with a Sokosumi calendar", () => {
    renderCalendar("?view=week&timezone=UTC");
    fireEvent.keyDown(document, { key: "c" });
    expect(screen.queryByTestId("calendar-event-list")).toBeNull();
  });
});
