import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useQueryState } from "nuqs";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarSidebarSlot } from "@/app/components/sidebar/components/calendar-sidebar-slot";
import { WorkspaceCalendar } from "./workspace-calendar";

const {
  isMobileMock,
  localeMock,
  urlUpdates,
  urlOptions,
  refreshMock,
  pushMock,
  pendingPathnameMock,
  patchConnectionMock,
  postEventMock,
  deleteEventMock,
  patchEventMock,
  openTaskMock,
} = vi.hoisted(() => ({
  isMobileMock: vi.fn(() => false),
  localeMock: vi.fn(() => "en-US"),
  urlUpdates: [] as URLSearchParams[],
  urlOptions: [] as { shallow?: boolean }[],
  refreshMock: vi.fn(),
  pushMock: vi.fn(),
  pendingPathnameMock: vi.fn((): string | null => null),
  patchConnectionMock: vi.fn(),
  postEventMock: vi.fn(),
  deleteEventMock: vi.fn(),
  patchEventMock: vi.fn(),
  openTaskMock: vi.fn(),
}));

vi.mock("next-intl", async () => {
  const { createTestFormatter } = await import("@/test/intl-formatter");
  const formatters = new Map(
    ["en-US", "de"].map((locale) => [locale, createTestFormatter({ locale })]),
  );
  return {
    useFormatter: () => formatters.get(localeMock())!,
    useLocale: () => "en",
    useNow: () => new Date(),
    useTranslations: () =>
      Object.assign(
        (key: string, values?: Record<string, string | number>) =>
          values ? `${key} ${JSON.stringify(values)}` : key,
        { rich: (key: string) => key },
      ),
  };
});
// Next's Link calls onNavigate only for a same-tab click under an app router;
// this stand-in keeps that contract without one.
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    onClick,
    onNavigate,
    prefetch: _prefetch,
    scroll: _scroll,
    replace: _replace,
    ...rest
  }: React.ComponentProps<"a"> & {
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
    prefetch?: unknown;
    scroll?: unknown;
    replace?: unknown;
  }) => (
    <a
      {...rest}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        // The test never leaves the page; a browser would open a new tab.
        event.preventDefault();
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        onNavigate?.({ preventDefault: () => undefined });
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, refresh: refreshMock }),
}));
vi.mock("@/components/navigation-progress.client", () => ({
  usePendingPathname: pendingPathnameMock,
}));
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => isMobileMock(),
}));
vi.mock("@/lib/ably/calendar-realtime-bridge", () => ({
  CalendarRealtimeBridge: () => null,
}));
vi.mock("@/app/tasks/components/create-task-modal", () => ({
  useCreateTaskModal: () => ({ handleOpenWithDefaults: openTaskMock }),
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

/** Sets `entry` from inside the page, as a Search link does on an open Calendar. */
let linkToEntry: (entry: string) => void = () => {};
function LinkFromSearch() {
  const [, setEntry] = useQueryState("entry");
  linkToEntry = (entry) => void setEntry(entry);
  return null;
}

function renderCalendar(
  search = "",
  props: Partial<React.ComponentProps<typeof WorkspaceCalendar>> = {},
) {
  urlUpdates.length = 0;
  urlOptions.length = 0;
  return render(
    <NuqsTestingAdapter
      onUrlUpdate={({ searchParams, options }) => {
        urlUpdates.push(searchParams);
        urlOptions.push(options);
      }}
      searchParams={search}
    >
      <CalendarSidebarSlot />
      <LinkFromSearch />
      <WorkspaceCalendar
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
            sync: null,
          },
        ]}
        currentUserId={PATRICK.id}
        initialDate="2026-12-01"
        items={ITEMS}
        latestDate="2027-02-28"
        newsletterEnabled
        people={[PATRICK, ALBINA]}
        renderedTimezone="UTC"
        todayKey="2026-11-30"
        workspaceId="ws"
        {...props}
      />
    </NuqsTestingAdapter>,
  );
}

describe("WorkspaceCalendar", () => {
  beforeEach(() => {
    document.cookie = "sokosumi.calendar=; path=/; max-age=0";
    isMobileMock.mockReturnValue(false);
    localeMock.mockReturnValue("en-US");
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

  it("opens and focuses the search on Cmd+F or Ctrl+F, and leaves the browser's find alone otherwise", async () => {
    renderCalendar("?view=week&timezone=UTC");
    expect(
      fireEvent.keyDown(document, { key: "f", altKey: true, metaKey: true }),
    ).toBe(true);
    const field = screen.getByRole("searchbox", { name: "toolbar.search" });
    expect(field).not.toHaveFocus();

    expect(fireEvent.keyDown(document, { key: "f", ctrlKey: true })).toBe(
      false,
    );
    await waitFor(() => expect(field).toHaveFocus());

    fireEvent.change(field, { target: { value: "standup" } });
    field.blur();
    expect(fireEvent.keyDown(document, { key: "f", metaKey: true })).toBe(
      false,
    );
    await waitFor(() => expect(field).toHaveFocus());
  });

  it("filters an embed by the host page's search and draws no second one", () => {
    const url = "?view=week&timezone=UTC&date=2026-12-02";
    const entries = () => screen.queryAllByTestId("calendar-away").length;
    const own = renderCalendar(url, { preset: "leave" });
    expect(
      screen.getByRole("button", { name: "toolbar.search" }),
    ).toBeInTheDocument();
    own.unmount();

    const matching = renderCalendar(url, {
      preset: "leave",
      pageQuery: "albina",
    });
    expect(
      screen.queryByRole("button", { name: "toolbar.search" }),
    ).not.toBeInTheDocument();
    expect(entries()).toBeGreaterThan(0);
    matching.unmount();

    renderCalendar(url, { preset: "leave", pageQuery: "nobody" });
    expect(entries()).toBe(0);
  });

  it("draws one column in Day view", () => {
    const { container } = renderCalendar(
      "?view=day&timezone=UTC&date=2026-12-01",
    );
    expect(container.querySelectorAll("[data-grid]")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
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
    // The phone's calendar stops above the floating tab bar, not behind it: it
    // fills only what the app shell leaves, and the shell reserves the bar.
    const calendar = screen.getByTestId("workspace-calendar");
    expect(calendar).toHaveClass("flex-1", "basis-0");
    expect(calendar.className).not.toContain("100dvh");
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

  it("opens a linked entry's details on arrival and drops the link on close", async () => {
    renderCalendar(
      `?view=week&timezone=UTC&date=2026-12-01&entry=${encodeURIComponent("meeting:c0:e2")}`,
    );
    const detail = screen.getByTestId("calendar-detail");
    expect(detail).toHaveTextContent("Board call");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("calendar-detail")).toBeNull();
    await waitFor(() => expect(urlUpdates.at(-1)?.has("entry")).toBe(false));
  });

  it("opens a linked entry's details when the Calendar is already open", async () => {
    renderCalendar("?view=week&timezone=UTC&date=2026-12-01");
    expect(screen.queryByTestId("calendar-detail")).toBeNull();
    act(() => linkToEntry("meeting:c0:e2"));
    expect(await screen.findByTestId("calendar-detail")).toHaveTextContent(
      "Board call",
    );
  });

  it("lets a link replace details the person opened on the same day", async () => {
    renderCalendar("?view=week&timezone=UTC&date=2026-12-01", {
      prefs: prefs(["tasks"]),
    });
    fireEvent.click(
      screen
        .getAllByTestId("calendar-entry")
        .find((entry) => entry.dataset.kind === "RUN")!,
    );
    expect(screen.getByTestId("calendar-detail")).toHaveTextContent(
      "Competitor report",
    );
    act(() => linkToEntry("meeting:c0:e2"));
    expect(await screen.findByTestId("calendar-detail")).toHaveTextContent(
      "Board call",
    );
  });

  it("opens a linked entry from a calendar switched off in the sidebar", () => {
    renderCalendar(
      `?view=week&timezone=UTC&date=2026-12-01&hideCal=${CONNECTION}&entry=${encodeURIComponent("meeting:c0:e2")}`,
    );
    expect(
      screen
        .queryAllByTestId("calendar-entry")
        .some((entry) => entry.textContent?.includes("Board call")),
    ).toBe(false);
    expect(screen.getByTestId("calendar-detail")).toHaveTextContent(
      "Board call",
    );
  });

  it("moves focus into a linked entry's details on arrival", async () => {
    renderCalendar("?view=week&timezone=UTC&date=2026-12-01");
    act(() => linkToEntry("meeting:c0:e2"));
    const detail = await screen.findByTestId("calendar-detail");
    await waitFor(() =>
      expect(detail.contains(document.activeElement)).toBe(true),
    );
  });

  it("returns focus to the linked block when its details close", async () => {
    renderCalendar("?view=week&timezone=UTC&date=2026-12-01");
    act(() => linkToEntry("meeting:c0:e2"));
    const detail = await screen.findByTestId("calendar-detail");
    await waitFor(() =>
      expect(detail.contains(document.activeElement)).toBe(true),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("calendar-detail")).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('[data-entry-id="meeting:c0:e2"]'),
      ),
    );
  });

  it("returns focus to the heading when the linked block is not shown", async () => {
    renderCalendar(
      `?view=week&timezone=UTC&date=2026-12-01&hideCal=${CONNECTION}&entry=${encodeURIComponent("meeting:c0:e2")}`,
    );
    fireEvent.keyDown(screen.getByTestId("calendar-detail"), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.queryByTestId("calendar-detail")).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector("[data-calendar-heading]"),
      ),
    );
  });

  describe("follow up", () => {
    // Board call runs 2026-12-01 14:00–15:00 UTC.
    function at(iso: string) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(iso));
    }
    afterEach(() => {
      vi.useRealTimers();
    });

    it("follows up a started own meeting with a private Draft prefilled from it", () => {
      at("2026-12-02T09:00:00.000Z");
      openTaskMock.mockClear();
      renderCalendar("?view=week&timezone=UTC");
      fireEvent.click(
        screen
          .getAllByTestId("calendar-entry")
          .find((entry) => entry.textContent?.includes("Board call"))!,
      );
      fireEvent.click(
        within(screen.getByTestId("calendar-detail")).getByRole("button", {
          name: "detail.followUp",
        }),
      );
      expect(openTaskMock).toHaveBeenCalledTimes(1);
      const [defaults] = openTaskMock.mock.calls[0];
      // An unscoped Calendar starts the follow-up in the Workspace, no pick needed.
      expect(defaults.projectId).toBeNull();
      const { name, prompt } = defaults.followUp;
      expect(name).toBe('followUp.name {"title":"Board call"}');
      expect(prompt).toContain('"title":"Board call"');
      expect(prompt).toContain("detail.guests: sascha@example.com");
      expect(prompt).toContain("detail.notes:\nQ4 numbers");
      expect(prompt).toContain(
        "followUp.event: https://calendar.google.com/e/2",
      );
      // Focus goes back to the meeting when the detail is gone.
      const entry = screen
        .getAllByTestId("calendar-entry")
        .find((el) => el.textContent?.includes("Board call"));
      fireEvent.keyDown(document, { key: "Escape" });
      expect(defaults.returnFocus()).toBe(entry);
    });

    it("offers a follow-up from the minute the meeting starts", () => {
      at("2026-12-01T14:00:00.000Z");
      renderCalendar("?view=week&timezone=UTC");
      fireEvent.click(
        screen
          .getAllByTestId("calendar-entry")
          .find((entry) => entry.textContent?.includes("Board call"))!,
      );
      expect(
        within(screen.getByTestId("calendar-detail")).getByRole("button", {
          name: "detail.followUp",
        }),
      ).toBeInTheDocument();
    });

    it("offers no follow-up before an own meeting has started", () => {
      at("2026-12-01T13:59:00.000Z");
      renderCalendar("?view=week&timezone=UTC");
      fireEvent.click(
        screen
          .getAllByTestId("calendar-entry")
          .find((entry) => entry.textContent?.includes("Board call"))!,
      );
      expect(
        within(screen.getByTestId("calendar-detail")).queryByRole("button", {
          name: "detail.followUp",
        }),
      ).toBeNull();
    });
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

  it("shows a new user the how-to-add empty state, not the filter one", () => {
    renderCalendar("?view=week&timezone=UTC", { items: [] });
    expect(screen.getByText("empty.nothingComing")).toBeInTheDocument();
    expect(screen.queryByText("empty.filtered")).toBeNull();
  });

  // Exact text: Node's Intl pads the dash with thin spaces and browsers may
  // not, so anything but plain spaces would break hydration.
  const heading = () => screen.getByRole("heading", { level: 2 }).textContent;

  it.each([
    ["en-US", "2026-12-16", "Dec 14 – 20 2026"],
    ["en-US", "2026-12-02", "Nov 30 – Dec 6 2026"],
    ["en-US", "2026-12-30", "Dec 28, 2026 – Jan 3, 2027"],
    ["de", "2026-12-16", "14.–20. Dez. 2026"],
  ])("heads the %s week of %s the locale's way", (locale, date, expected) => {
    localeMock.mockReturnValue(locale);
    renderCalendar(`?view=week&timezone=UTC&date=${date}`);
    expect(heading()).toBe(expected);
  });

  describe("the picked day", () => {
    const marked = () =>
      Array.from(
        document.querySelectorAll('[data-head] button[aria-pressed="true"]'),
      ).map((node) => node.textContent);
    const miniDay = (name: string) =>
      screen.getAllByRole("button", { name })[0]!;

    it("is marked in the week and follows a mini-calendar pick", async () => {
      renderCalendar("?view=week&timezone=UTC&date=2026-12-01");
      expect(marked()).toEqual(["1"]);
      fireEvent.click(miniDay("3"));
      await waitFor(() => expect(marked()).toEqual(["3"]));
    });

    it("is not marked again in Day view, which shows only that day", () => {
      renderCalendar("?view=day&timezone=UTC&date=2026-12-01");
      expect(marked()).toEqual([]);
      expect(document.querySelector("[data-head] button[aria-pressed]")).toBe(
        null,
      );
    });

    it("keeps today's fill when today is the picked day", () => {
      renderCalendar("?view=week&timezone=UTC&date=2026-11-30");
      const today = document.querySelector<HTMLElement>(
        '[data-head] button[aria-pressed="true"]',
      )!;
      expect(today).toHaveTextContent("30");
      expect(today).toHaveClass("bg-primary", "ring-foreground");
      // The hover tint would turn today's light text unreadable.
      expect(today).not.toHaveClass("hover:bg-quinary");
    });

    it("tints a picked day that is not today on hover and keeps its ring", () => {
      renderCalendar("?view=week&timezone=UTC&date=2026-12-01");
      expect(
        document.querySelector<HTMLElement>(
          '[data-head] button[aria-pressed="true"]',
        ),
      ).toHaveClass("hover:bg-quinary", "ring-foreground");
    });

    it("dims the grid and holds back the empty message while the week loads", async () => {
      renderCalendar("?view=week&timezone=UTC&date=2026-12-01", {
        items: [],
      });
      const root = screen.getByTestId("workspace-calendar");
      // The test adapter settles a URL update at once, so watch for the busy flash.
      const busyFrames: boolean[] = [];
      const watch = new MutationObserver(() => {
        if (root.querySelector('[aria-busy="true"]'))
          busyFrames.push(!!screen.queryByText("empty.nothingComing"));
      });
      watch.observe(root, {
        attributes: true,
        attributeFilter: ["aria-busy"],
        subtree: true,
      });
      expect(screen.getByText("empty.nothingComing")).toBeInTheDocument();
      fireEvent.click(miniDay("10"));
      await waitFor(() => expect(marked()).toEqual(["10"]));
      await waitFor(() =>
        expect(root.querySelector('[aria-busy="true"]')).toBeNull(),
      );
      watch.disconnect();
      expect(busyFrames.length).toBeGreaterThan(0);
      expect(busyFrames.every((empty) => !empty)).toBe(true);
      expect(screen.getByText("empty.nothingComing")).toBeInTheDocument();
    });

    it("picks a day inside the loaded week without asking the server or dimming", async () => {
      renderCalendar("?view=week&timezone=UTC&date=2026-12-01", {
        items: [],
      });
      const root = screen.getByTestId("workspace-calendar");
      let dimmed = false;
      const watch = new MutationObserver(() => {
        if (root.querySelector('[aria-busy="true"]')) dimmed = true;
      });
      watch.observe(root, {
        attributes: true,
        attributeFilter: ["aria-busy"],
        subtree: true,
      });
      fireEvent.click(miniDay("3"));
      await waitFor(() => expect(marked()).toEqual(["3"]));
      watch.disconnect();
      expect(urlUpdates.at(-1)?.get("date")).toBe("2026-12-03");
      // shallow: the URL changes, the server page is not read again.
      expect(urlOptions.at(-1)?.shallow).toBe(true);
      expect(dimmed).toBe(false);
    });

    it("loads the server range when the picked day is in another week", async () => {
      renderCalendar("?view=week&timezone=UTC&date=2026-12-01");
      fireEvent.click(miniDay("10"));
      await waitFor(() => expect(marked()).toEqual(["10"]));
      expect(urlOptions.at(-1)?.shallow).toBe(false);
    });

    // [view, phone, date shown, day picked, whether it stays in the loaded range]
    it.each([
      ["day", false, "2026-12-01", "2", false],
      ["month", false, "2026-12-01", "10", true],
      ["month", false, "2026-12-01", "31", true],
      ["week", false, "2026-12-01", "3", true],
      ["week", false, "2026-12-01", "10", false],
    ] as const)(
      "%s view (phone %s) on %s: picking day %s inside the range is shallow: %s",
      async (view, phone, date, pick, shallow) => {
        isMobileMock.mockReturnValue(phone);
        renderCalendar(`?view=${view}&timezone=UTC&date=${date}`);
        fireEvent.click(miniDay(pick));
        await waitFor(() => expect(urlUpdates.length).toBeGreaterThan(0));
        expect(urlOptions.at(-1)?.shallow).toBe(shallow);
        isMobileMock.mockReturnValue(false);
      },
    );

    it("reads the server again when a phone's 3-day week steps inside the same week", async () => {
      isMobileMock.mockReturnValue(true);
      renderCalendar("?view=week&timezone=UTC&date=2026-12-01");
      // Dec 4 is in the loaded week, but Dec 4 to 6 is not all of it on a phone.
      fireEvent.wheel(screen.getByTestId("calendar-week"), {
        deltaX: 200,
        deltaY: 4,
      });
      await waitFor(() =>
        expect(urlUpdates.at(-1)?.get("date")).toBe("2026-12-04"),
      );
      expect(urlOptions.at(-1)?.shallow).toBe(false);
    });

    it("does not dim the grid when the date shown is picked again", () => {
      renderCalendar("?view=week&timezone=UTC&date=2026-12-01", {
        items: [],
      });
      fireEvent.click(miniDay("1"));
      expect(screen.getByText("empty.nothingComing")).toBeInTheDocument();
      expect(
        screen.getByTestId("workspace-calendar").querySelector("[aria-busy]"),
      ).toHaveAttribute("aria-busy", "false");
    });
  });

  it("shows both years of a phone's range across New Year", () => {
    isMobileMock.mockReturnValue(true);
    renderCalendar("?view=week&timezone=UTC&date=2026-12-30");
    expect(heading()).toBe("Dec 30, 2026 – Jan 1, 2027");
    // Wraps, so the phone's narrow row cannot cut the end year off.
    expect(screen.getByRole("heading", { level: 2 })).toHaveClass(
      "max-md:whitespace-normal",
    );
  });

  it("opens a fresh sheet when a phone's tap lands while one is closing", async () => {
    isMobileMock.mockReturnValue(true);
    // jsdom runs no CSS: name an animation per state, so a closing sheet stays
    // mounted until its `animationend`, as in a browser.
    const computed = window.getComputedStyle.bind(window);
    const styles = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation((node, pseudo) => {
        const style = computed(node, pseudo);
        return new Proxy(style, {
          // Radix keeps the style object, so read the state on each access.
          get: (target, key) => {
            const state = node.getAttribute("data-state");
            return key === "animationName" && state
              ? `sheet-${state}`
              : Reflect.get(target, key);
          },
        });
      });
    const part = (name: string) =>
      document.querySelector(`[data-slot="sheet-${name}"]`);
    // Radix listens for outside presses one tick after a sheet opens.
    const tick = () => act(() => new Promise((resolve) => setTimeout(resolve)));
    renderCalendar("?view=week&timezone=UTC");
    const [newEvent] = screen.getAllByRole("button", {
      name: "toolbar.newEvent",
    });
    fireEvent.click(newEvent!);
    await tick();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    // The overlay's shorter animation ends first; the content is still leaving.
    const ended = new Event("animationend", { bubbles: true });
    Object.defineProperty(ended, "animationName", { value: "sheet-closed" });
    fireEvent(part("overlay")!, ended);
    expect(part("overlay")).toBeNull();
    expect(part("content")).toHaveAttribute("data-state", "closed");

    // A finger tap; jsdom has no PointerEvent, so `pointerType` is set by hand.
    const down = new MouseEvent("pointerdown", { bubbles: true, button: 0 });
    Object.defineProperty(down, "pointerType", { value: "touch" });
    fireEvent(newEvent!, down);
    fireEvent.click(newEvent!);

    // Still open, and the scrim is under the sheet, not over it.
    expect(part("content")).toHaveAttribute("data-state", "open");
    expect(part("overlay")!.compareDocumentPosition(part("content")!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    styles.mockRestore();
  });

  it("says when the browser is offline", () => {
    const online = vi.spyOn(window.navigator, "onLine", "get");
    online.mockReturnValue(false);
    renderCalendar("?view=week&timezone=UTC");
    expect(screen.getByText("offline")).toBeInTheDocument();
    online.mockRestore();
  });

  it("says while meetings load, and names whose calendar could not be read", () => {
    const calendar = (name: string) => ({
      connectionId: `connection-${name}`,
      provider: "googlecalendar" as const,
      person: { id: name, name, image: null },
    });
    const { unmount } = renderCalendar("?view=week&timezone=UTC", {
      missingCalendars: { loading: [calendar("Ada")], unreadable: [] },
    });
    expect(screen.getByTestId("calendar-missing-meetings")).toHaveTextContent(
      "meetingsLoading",
    );
    unmount();
    renderCalendar("?view=week&timezone=UTC", {
      missingCalendars: {
        loading: [calendar("Ada")],
        unreadable: [calendar("Albina"), calendar("Patrick")],
      },
    });
    expect(screen.getByTestId("calendar-missing-meetings")).toHaveTextContent(
      'meetingsUnreadable {"names":"Albina and Patrick"}',
    );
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
    postEventMock.mockReset().mockResolvedValue({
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
    // The day shown is the day saved: a refresh, and no navigation beside it.
    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    expect(urlUpdates).toHaveLength(0);
  });

  /** Saves an event on Thursday Dec 3 from Tuesday Dec 1. */
  function saveOnThursday() {
    refreshMock.mockClear();
    pushMock.mockReset();
    postEventMock.mockResolvedValue({
      data: { data: { eventId: "e9", link: null } },
    });
    renderCalendar("?view=week&timezone=UTC");
    fireEvent.keyDown(document, { key: "c" });
    fireEvent.change(screen.getByTestId("calendar-event-title"), {
      target: { value: "Call with Albina Thu 10:00" },
    });
    expect(screen.getByLabelText("form.date")).toHaveValue("2026-12-03");
    fireEvent.click(screen.getByRole("button", { name: "form.create" }));
  }

  it("opens another day the event was saved on, then refreshes, with no delayed write", async () => {
    saveOnThursday();
    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock.mock.calls[0]?.[0]).toContain("date=2026-12-03");
    expect(pushMock.mock.invocationCallOrder[0]).toBeLessThan(
      refreshMock.mock.invocationCallOrder[0]!,
    );
    expect(urlUpdates).toHaveLength(0);
  });

  it("refreshes and opens no day when the reader leaves before the save lands", async () => {
    pendingPathnameMock.mockReturnValue("/tasks");
    saveOnThursday();
    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    pendingPathnameMock.mockReturnValue(null);
    expect(pushMock).not.toHaveBeenCalled();
    expect(urlUpdates).toHaveLength(0);
  });

  it("refreshes once when opening the saved day fails", async () => {
    const failed = vi.fn((event: ErrorEvent) => event.preventDefault());
    window.addEventListener("error", failed);
    const error = new Error("no router");
    saveOnThursday();
    pushMock.mockImplementation(() => {
      throw error;
    });
    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    window.removeEventListener("error", failed);

    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ error }),
    );
    // The event is saved, so it is not written again.
    expect(postEventMock).toHaveBeenCalledTimes(1);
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

  it("remembers the Calendar before opening a task, so the task's Back returns here", () => {
    window.history.replaceState({}, "", "/calendar?view=agenda&timezone=UTC");
    window.sessionStorage.clear();
    renderCalendar("?view=agenda&timezone=UTC", {
      prefs: prefs(["tasks"]),
      items: [
        {
          ...ITEMS[0]!,
          id: "run-at-1",
          kind: "RUN_AT",
          taskId: "task-9",
          scheduledAt: new Date("2026-12-01T09:00:00.000Z"),
        } as WorkspaceCalendarEntry,
      ],
    });
    fireEvent.click(screen.getAllByTestId("calendar-agenda-row")[0]!);
    const open = screen.getByRole("link", { name: "detail.openTask" });
    // A new-tab click leaves this tab's Back alone.
    fireEvent.click(open, { metaKey: true });
    expect(
      window.sessionStorage.getItem("sokosumi.tasks.returnPath"),
    ).toBeNull();
    fireEvent.click(open);
    expect(window.sessionStorage.getItem("sokosumi.tasks.returnPath")).toBe(
      "/calendar?view=agenda&timezone=UTC",
    );
    expect(window.sessionStorage.getItem("sokosumi.tasks.returnTask")).toBe(
      "/tasks/task-9",
    );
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
      sync: null,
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
  });
});
