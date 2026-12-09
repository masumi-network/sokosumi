import { render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/back-link", () => ({
  BackLink: ({
    children,
    href,
    ...props
  }: React.ComponentProps<"a"> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const getScheduleMock = vi.fn();
const listUpcomingRunsMock = vi.fn();
const listManualRunsMock = vi.fn();
const listTasksMock = vi.fn();
const getSessionMock = vi.fn();
const getProjectFilterOptionsMock = vi.fn();
const loadTaskScheduleAssigneeOptionsMock = vi.fn();
const projectScopeMarkerMock = vi.fn();

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
}));

vi.mock("next/server", () => ({
  connection: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string, values?: object) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  getFormatter: async () => ({
    dateTime: (date: Date) => date.toISOString(),
    number: (value: number) => String(value),
  }),
}));

vi.mock("@/app/components/project-scope/project-scope-marker", () => ({
  ProjectScopeMarker: (props: unknown) => {
    projectScopeMarkerMock(props);
    return null;
  },
}));

vi.mock("@/app/tasks/components/task-schedule-actions", () => ({
  TaskScheduleActions: () => <button type="button">schedule actions</button>,
}));

vi.mock("@/app/tasks/components/task-schedule-state-badge", () => ({
  TaskScheduleStateBadge: () => null,
}));

vi.mock("@/app/tasks/utils/task-schedule-view", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/app/tasks/utils/task-schedule-view")
  >()),
  formatTaskScheduleRule: () => "rule",
}));

vi.mock("@/app/tasks/utils/task-schedule-assignee-options", () => ({
  loadTaskScheduleAssigneeOptions: (organizationId: string | null) =>
    loadTaskScheduleAssigneeOptionsMock(organizationId),
}));

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: () => getSessionMock(),
}));

vi.mock("@/lib/helpers/project-filter-options", () => ({
  getProjectFilterOptions: (projectId: string | null) =>
    getProjectFilterOptionsMock(projectId),
}));

vi.mock("@/lib/services/task.service", () => ({
  taskService: {
    listTasks: (params: unknown) => listTasksMock(params),
  },
}));

vi.mock("@/lib/services/task-schedule.service", () => ({
  taskScheduleService: {
    getSchedule: (scheduleId: string) => getScheduleMock(scheduleId),
    listUpcomingRuns: (scheduleId: string, params: unknown) =>
      listUpcomingRunsMock(scheduleId, params),
    listManualRuns: (scheduleId: string, params: unknown) =>
      listManualRunsMock(scheduleId, params),
  },
}));

vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getMyMembersWithOrganizations: () => Promise.resolve([]),
  },
}));

import TaskScheduleDetailPage, { generateMetadata } from "./page";

const SCHEDULE = {
  id: "schedule-1",
  name: "Weekly report",
  description: null,
  ownerId: "user-owner",
  canWrite: false,
  state: "ACTIVE",
  visibility: "PUBLIC",
  nextRunAt: null,
  releasedCount: 0,
  rule: {
    timezone: "UTC",
    endsMode: "NEVER",
    endsOn: null,
    targetRunCount: null,
  },
};

/** The page wraps its async content in Suspense; render that content. */
async function renderPage() {
  const page = TaskScheduleDetailPage({
    params: Promise.resolve({ scheduleId: SCHEDULE.id }),
  });
  const content = page.props.children as ReactElement<object>;
  const Content = content.type as (props: object) => Promise<ReactNode>;
  render(await Content(content.props));
}

describe("TaskScheduleDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org-1" },
      user: { id: "user-1" },
    });
    loadTaskScheduleAssigneeOptionsMock.mockResolvedValue({
      selectableOptions: [],
      displayOptions: [],
    });
    getProjectFilterOptionsMock.mockResolvedValue([]);
    listUpcomingRunsMock.mockResolvedValue([]);
    listManualRunsMock.mockResolvedValue([]);
    listTasksMock.mockResolvedValue({ tasks: [] });
  });

  it("reports the schedule's project to the project switchers", async () => {
    getScheduleMock.mockResolvedValue({ ...SCHEDULE, projectId: "project-1" });

    await renderPage();

    expect(projectScopeMarkerMock).toHaveBeenCalledWith({
      projectId: "project-1",
    });
  });

  it("reports the workspace for a schedule with no project", async () => {
    getScheduleMock.mockResolvedValue({ ...SCHEDULE, projectId: null });

    await renderPage();

    expect(projectScopeMarkerMock).toHaveBeenCalledWith({ projectId: null });
  });

  it.each([
    { ownerId: "user-owner", canWrite: true },
    { ownerId: "user-1", canWrite: false },
  ])(
    "uses Core's canWrite=$canWrite instead of owner identity",
    async (permission) => {
      getScheduleMock.mockResolvedValue({ ...SCHEDULE, ...permission });

      await renderPage();

      expect(
        screen.queryAllByRole("button", { name: "schedule actions" }),
      ).toHaveLength(permission.canWrite ? 1 : 0);
    },
  );

  it("labels manual Tasks from the complete Run list", async () => {
    getScheduleMock.mockResolvedValue({ ...SCHEDULE, projectId: null });
    const createdAt = new Date("2026-10-01T09:00:00Z");
    listTasksMock.mockResolvedValue({
      tasks: [
        {
          id: "manual-task",
          name: "Manual report",
          createdAt,
          status: "READY",
        },
        { id: "rule-task", name: "Rule report", createdAt, status: "READY" },
      ],
    });
    listManualRunsMock.mockResolvedValue([{ releasedTaskId: "manual-task" }]);

    await renderPage();

    expect(screen.getAllByText("Detail.taskRunNow")).toHaveLength(1);
    expect(
      screen.getByRole("link", { name: /Manual report/ }),
    ).toHaveTextContent("Detail.taskRunNow");
    expect(
      screen.getByRole("link", { name: /Rule report/ }),
    ).not.toHaveTextContent("Detail.taskRunNow");
  });

  it("says an ended schedule has ended instead of its planned end", async () => {
    getScheduleMock.mockResolvedValue({
      ...SCHEDULE,
      state: "ENDED",
      rule: { ...SCHEDULE.rule, endsMode: "AFTER", targetRunCount: 3 },
    });

    await renderPage();

    const ends = screen.getByText("Detail.ends").nextElementSibling;
    expect(ends).toHaveTextContent("state.ENDED");
    expect(ends).not.toHaveTextContent("Detail.endsAfter");
  });

  it.each([
    { state: "PAUSED", copy: "Detail.noUpcomingRunsPaused" },
    { state: "ENDED", copy: "Detail.noUpcomingRunsEnded" },
  ])("says why a $state schedule plans no runs", async ({ state, copy }) => {
    getScheduleMock.mockResolvedValue({ ...SCHEDULE, state });

    await renderPage();

    expect(screen.getByText(copy)).toBeInTheDocument();
  });

  it("says when an active schedule's first Task arrives", async () => {
    const nextRunAt = new Date(Date.now() + 86_400_000);
    getScheduleMock.mockResolvedValue({ ...SCHEDULE, nextRunAt });

    await renderPage();

    expect(
      screen.getByText(
        `Detail.firstTaskArrives {"datetime":"${nextRunAt.toISOString()}"}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Detail.noCreatedTasks")).not.toBeInTheDocument();
  });

  it.each(["PAUSED", "ENDED"])(
    "keeps the plain no-Tasks line for a $0 schedule",
    async (state) => {
      getScheduleMock.mockResolvedValue({
        ...SCHEDULE,
        state,
        nextRunAt: new Date(Date.now() + 86_400_000),
      });

      await renderPage();

      expect(screen.getByText("Detail.noCreatedTasks")).toBeInTheDocument();
      expect(
        screen.queryByText(/Detail\.firstTaskArrives/),
      ).not.toBeInTheDocument();
    },
  );

  describe("when the next run's time has passed before its Task exists", () => {
    const dueAt = new Date(Date.now() - 60_000);
    const dueRun = {
      id: "run-due",
      state: "PLANNED",
      originalScheduledAt: null,
      effectiveScheduledAt: dueAt,
    };
    const laterRun = {
      ...dueRun,
      id: "run-later",
      effectiveScheduledAt: new Date(Date.now() + 86_400_000),
    };

    it("keeps the due run in Upcoming runs and says it is due now", async () => {
      getScheduleMock.mockResolvedValue({ ...SCHEDULE, nextRunAt: dueAt });
      listUpcomingRunsMock.mockResolvedValue([dueRun, laterRun]);

      await renderPage();

      expect(listUpcomingRunsMock).toHaveBeenCalledWith(SCHEDULE.id, {
        from: dueAt,
        limit: 100,
      });
      const runs = screen.getAllByRole("listitem");
      expect(runs).toHaveLength(2);
      expect(runs[0]).toHaveTextContent("Detail.dueNow");
      expect(runs[1]).not.toHaveTextContent("Detail.dueNow");
      const nextRun = screen.getByText("Detail.nextRun").nextElementSibling;
      expect(nextRun).toHaveTextContent("Detail.dueNow");
      expect(nextRun).toHaveTextContent("Detail.dueNowHint");
      expect(
        screen.getByText("Detail.thenRun").nextElementSibling,
      ).toHaveTextContent(laterRun.effectiveScheduledAt.toISOString());
      expect(screen.getByText("Detail.noCreatedTasks")).toBeInTheDocument();
      expect(
        screen.queryByText(/Detail\.firstTaskArrives/),
      ).not.toBeInTheDocument();
    });

    it("keeps a paused schedule's next run as it is", async () => {
      getScheduleMock.mockResolvedValue({
        ...SCHEDULE,
        state: "PAUSED",
        nextRunAt: dueAt,
      });
      listUpcomingRunsMock.mockResolvedValue([laterRun]);

      await renderPage();

      expect(
        listUpcomingRunsMock.mock.calls[0]?.[1].from.getTime(),
      ).toBeGreaterThan(dueAt.getTime());
      expect(screen.queryByText(/Detail\.dueNow/)).not.toBeInTheDocument();
      expect(screen.queryByText("Detail.thenRun")).not.toBeInTheDocument();
    });
  });

  it.each([
    { schedule: SCHEDULE, title: "Weekly report" },
    { schedule: null, title: "title" },
  ])("titles the tab $title", async ({ schedule, title }) => {
    getScheduleMock.mockResolvedValue(schedule);

    await expect(
      generateMetadata({ params: Promise.resolve({ scheduleId: "s" }) }),
    ).resolves.toEqual({ title });
  });
});
