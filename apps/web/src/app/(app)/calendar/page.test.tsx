import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

const redirectMock = vi.fn();
const loadWorkspaceCalendarPageMock = vi.fn();

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    redirectMock(url);
    throw new Error("NEXT_REDIRECT");
  },
  useRouter: () => ({ refresh: vi.fn() }),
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
  CreateTaskModal: () => <div data-testid="create-task-modal" />,
  CreateTaskModalProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/components/refresh-prefetched-page.client", () => ({
  RefreshPrefetchedPage: () => null,
}));
vi.mock("@/app/calendar/components/calendar-url-adapter", () => ({
  CalendarUrlAdapter: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/app/calendar/components/workspace-calendar", () => ({
  WorkspaceCalendar: (props: {
    items: { id: string }[];
    people: { id: string }[];
    connections: unknown[];
    canViewAs: boolean;
  }) => (
    <div
      data-can-view-as={String(props.canViewAs)}
      data-connections={props.connections.length}
      data-items={props.items.map((item) => item.id).join(",")}
      data-people={props.people.map((person) => person.id).join(",")}
      data-testid="workspace-calendar"
    />
  ),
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
