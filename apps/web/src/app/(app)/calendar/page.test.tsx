import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

const redirectMock = vi.fn();
const loadWorkspaceCalendarPageMock = vi.fn();
const getTaskMock = vi.fn();

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    redirectMock(url);
    throw new Error("NEXT_REDIRECT");
  },
  useRouter: () => ({ refresh: vi.fn() }),
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message === "NEXT_REDIRECT")
      throw error;
  },
}));
vi.mock("@/app/tasks/utils/private-task-detail-cache", () => ({
  getPrivateCachedTask: (id: string) => getTaskMock(id),
}));
vi.mock("./load-calendar-page", () => ({
  loadWorkspaceCalendarPage: (query: unknown) =>
    loadWorkspaceCalendarPageMock(query),
}));
vi.mock("@/app/social/components/social-calendar-preview", () => ({
  SocialCalendarPreviewProvider: ({
    children,
  }: {
    children: React.ReactNode;
  }) => <>{children}</>,
}));
vi.mock("@/app/tasks/components/create-task-modal", () => ({
  CreateTaskModalProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/components/refresh-prefetched-page.client", () => ({
  RefreshPrefetchedPage: () => null,
}));
vi.mock("@/app/calendar/components/workspace-calendar", () => ({
  WorkspaceCalendar: (props: {
    items: { id: string }[];
    people: { id: string }[];
    connections: unknown[];
    canViewAs: boolean;
    blockTask?: { id: string; name: string; href: string } | null;
  }) => (
    <div
      data-block={props.blockTask ? JSON.stringify(props.blockTask) : ""}
      data-can-view-as={String(props.canViewAs)}
      data-connections={props.connections.length}
      data-items={props.items.map((item) => item.id).join(",")}
      data-people={props.people.map((person) => person.id).join(",")}
      data-testid="workspace-calendar"
    />
  ),
}));
vi.mock("@/app/calendar/components/calendar-create-task-modal", () => ({
  CalendarCreateTaskModal: () => <div data-testid="create-task-modal" />,
}));

import CalendarPage from "./page";

const PAGE = {
  activeOrganizationId: "org",
  currentUserId: "user",
  workspaceId: "ws",
  calendarKey: "key",
  coworkerOptions: [],
  initialDate: "2026-12-01",
  todayKey: "2026-11-30",
  view: "week",
  items: [{ id: "run-1" }, { id: "meeting-1" }],
  latestDate: "2027-02-28",
  newsletterEnabled: true,
  project: null,
  projectOptions: [],
  range: { fromDay: "2026-11-30", toDay: "2026-12-07" },
  renderedTimezone: "UTC",
  sources: [],
  people: [{ id: "user" }, { id: "user-2" }],
  canViewAs: true,
  connections: [{ id: "c1" }],
};

describe("CalendarPage", () => {
  beforeEach(() => {
    redirectMock.mockClear();
    loadWorkspaceCalendarPageMock.mockReset();
    loadWorkspaceCalendarPageMock.mockResolvedValue(PAGE);
    getTaskMock.mockReset();
  });

  it("reads a Block time Task through Core and hands the Calendar its id, plain name and link", async () => {
    getTaskMock.mockResolvedValue({
      id: "t-1",
      identifier: null,
      name: "Plan **Q1**",
    });
    render(
      await CalendarPage({ searchParams: Promise.resolve({ block: "t-1" }) }),
    );
    expect(getTaskMock).toHaveBeenCalledWith("t-1");
    expect(
      JSON.parse(
        screen.getByTestId("workspace-calendar").getAttribute("data-block")!,
      ),
    ).toEqual({ id: "t-1", name: "Plan Q1", href: "/tasks/t-1" });
  });

  it("keeps the sign-in redirect a Core 401 throws while reading the Task", async () => {
    getTaskMock.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(
      CalendarPage({ searchParams: Promise.resolve({ block: "t-1" }) }),
    ).rejects.toThrow("NEXT_REDIRECT");
  });

  it("opens the Calendar without a block when the Task cannot be read", async () => {
    getTaskMock.mockRejectedValue(new Error("Core 503"));
    render(
      await CalendarPage({ searchParams: Promise.resolve({ block: "t-1" }) }),
    );
    expect(screen.getByTestId("workspace-calendar")).toHaveAttribute(
      "data-block",
      "",
    );
  });

  it("renders the one calendar with its entries, the team and the viewer's connections", async () => {
    render(
      await CalendarPage({
        searchParams: Promise.resolve({
          view: "month",
          types: "social,contacts",
        }),
      }),
    );
    expect(redirectMock).not.toHaveBeenCalled();
    const query =
      await loadWorkspaceCalendarPageMock.mock.calls[0][0].searchParams;
    expect(query).toEqual({ view: "month", types: "social,contacts" });
    const calendar = screen.getByTestId("workspace-calendar");
    expect(calendar).toHaveAttribute("data-items", "run-1,meeting-1");
    expect(calendar).toHaveAttribute("data-people", "user,user-2");
    expect(calendar).toHaveAttribute("data-connections", "1");
    expect(calendar).toHaveAttribute("data-can-view-as", "true");
    expect(screen.getByTestId("create-task-modal")).toBeInTheDocument();
  });

  it("turns the retired socialOnly switch into the social layer", async () => {
    await expect(
      CalendarPage({ searchParams: Promise.resolve({ socialOnly: "true" }) }),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(redirectMock).toHaveBeenCalledWith("/calendar?types=social");
  });
});
