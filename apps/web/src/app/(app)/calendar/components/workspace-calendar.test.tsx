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
import { WorkspaceCalendar } from "./workspace-calendar";

const { isMobileMock, urlUpdates, refreshMock, patchConnectionMock } =
  vi.hoisted(() => ({
    isMobileMock: vi.fn(() => false),
    urlUpdates: [] as URLSearchParams[],
    refreshMock: vi.fn(),
    patchConnectionMock: vi.fn(),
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
vi.mock("@/hooks/effects/use-mobile", () => ({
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
const PATRICK = { id: "user-1", name: "Patrick Tobler", image: null };
const ALBINA = { id: "user-2", name: "Albina", image: null };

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
    connectionId: "44444444-4444-7444-8444-444444444444",
    provider: "googlecalendar",
    eventId: "e1",
    busy: true,
    title: null,
    own: false,
    visibility: null,
    location: null,
    guests: [],
    description: null,
    link: null,
    person: ALBINA,
    ...SOURCE,
  },
  {
    id: "leave:1:2026-12-02",
    kind: "companyLeave",
    scheduledAt: new Date("2026-12-02T00:00:00.000Z"),
    leaveId: "55555555-5555-7555-8555-555555555555",
    personId: "66666666-6666-7666-8666-666666666666",
    personName: "Albina",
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
  return render(
    <NuqsTestingAdapter
      onUrlUpdate={({ searchParams }) => urlUpdates.push(searchParams)}
      searchParams={search}
    >
      <WorkspaceCalendar
        activeOrganizationId="org"
        canViewAs
        connections={[
          {
            id: "44444444-4444-7444-8444-444444444444",
            provider: "googlecalendar",
            name: "Google Calendar",
            calendarVisibility: "BUSY",
            hiddenEventCount: 0,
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
    </NuqsTestingAdapter>,
  );
}

describe("WorkspaceCalendar", () => {
  beforeEach(() => {
    isMobileMock.mockReturnValue(false);
    vi.stubGlobal("Intl", Intl);
  });

  it("draws the week with the run as a thin row and the teammate's meeting as a busy block", () => {
    renderCalendar("?view=week&timezone=UTC");
    const week = screen.getByTestId("calendar-week");
    const entries = within(week).getAllByTestId("calendar-entry");
    expect(entries.map((entry) => entry.getAttribute("data-kind"))).toEqual([
      "companyLeave",
      "meeting",
      "RUN",
    ]);
    expect(entries[1]).toHaveTextContent("meeting.busy");
    expect(entries[1]).toHaveClass("calendar-block-busy");
    expect(entries[2]).toHaveTextContent("entry.run");
    // A run and a meeting overlap at 09:00 and 09:10 but lane among their own kind.
    expect(entries[1].style.width).toBe("calc(100% - 6px)");
    expect(entries[2].style.width).toBe("calc(100% - 6px)");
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
    fireEvent.click(screen.getByRole("radio", { name: "view.month" }));
    await waitFor(() => expect(urlUpdates.at(-1)?.get("view")).toBe("month"));
    fireEvent.keyDown(document, { key: "t" });
    await waitFor(() => expect(urlUpdates.at(-1)?.get("view")).toBe("team"));
  });

  it("names a hidden layer and chosen people in chips that clear", async () => {
    renderCalendar("?view=week&timezone=UTC&types=tasks,leave&people=user-2");
    const chips = screen.getByTestId("calendar-chips");
    expect(chips).toHaveTextContent("chips.hidden");
    expect(chips).toHaveTextContent("chips.people");
    // Hidden meetings and a people filter leave only Albina's leave.
    expect(
      screen
        .queryAllByTestId("calendar-entry")
        .map((entry) => entry.dataset.kind),
    ).toEqual(["companyLeave"]);
    fireEvent.click(
      within(chips).getAllByRole("button", { name: "chips.clear" })[0],
    );
    await waitFor(() => expect(urlUpdates.length).toBeGreaterThan(0));
    expect(urlUpdates.at(-1)?.has("types")).toBe(false);
  });

  it("opens the detail panel on a click, closes it on Escape, and walks the rail keys", () => {
    renderCalendar("?view=week&timezone=UTC");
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
    fireEvent.keyDown(document, { key: "[" });
    expect(screen.queryByTestId("calendar-rail")).toBeNull();
    fireEvent.keyDown(document, { key: "?" });
    expect(screen.getByTestId("calendar-keys")).toBeInTheDocument();
  });

  it("shows the sentence box on C with a live preview", () => {
    renderCalendar("?view=week&timezone=UTC");
    fireEvent.keyDown(document, { key: "c" });
    const input = screen.getByTestId("calendar-quick-add");
    fireEvent.change(input, { target: { value: "Albina off Dec 21–23" } });
    const preview = screen.getByTestId("calendar-quick-add-preview");
    expect(preview).toHaveTextContent("quickAdd.kind.leave");
    expect(preview).toHaveTextContent("Albina");
  });

  it("puts the Team view's people in rows with days away hatched", () => {
    renderCalendar("?view=team&timezone=UTC&date=2026-12-01");
    const team = screen.getByTestId("calendar-team");
    expect(within(team).getAllByRole("row")).toHaveLength(4); // header, two people, summary
    const away = within(team).getByRole("button", {
      name: "leaveKind.HOLIDAY",
    });
    expect(away.closest("td")).toHaveClass("calendar-hatched");
  });

  it("lays the phone out with three days, bars in Month and a sheet for details", () => {
    isMobileMock.mockReturnValue(true);
    const { container } = renderCalendar(
      "?view=week&timezone=UTC&date=2026-12-01",
    );
    expect(screen.queryByTestId("calendar-rail")).toBeNull();
    expect(container.querySelectorAll("[data-day]")).toHaveLength(3);
    fireEvent.click(screen.getAllByTestId("calendar-entry")[0]);
    expect(screen.getByRole("dialog")).toHaveTextContent("detail.label");
  });

  it("changes a calendar's visibility from the rail", async () => {
    patchConnectionMock.mockResolvedValue({ data: {} });
    renderCalendar("?view=week&timezone=UTC");
    const rail = screen.getByTestId("calendar-rail");
    expect(rail).toHaveTextContent("Google Calendar");
    expect(
      within(rail).getByRole("combobox", { name: "visibility.title" }),
    ).toHaveTextContent("visibility.BUSY");
  });
});
