import type { TaskSchedule } from "@sokosumi/core-client";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { changeTaskScheduleState } from "@/lib/actions/task-schedule/action";
import type { CoworkerOption } from "@/lib/types/coworker";

import { type TaskScheduleColumn, TaskScheduleRow } from "./task-schedule-row";

const { scheduleDialogMock } = vi.hoisted(() => ({
  scheduleDialogMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock("@/lib/actions/task-schedule/action", () => ({
  changeTaskScheduleState: vi.fn().mockResolvedValue({ ok: true }),
  deleteTaskSchedule: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join(", ")})` : key,
  useFormatter: () => ({ dateTime: () => "Mon, 9:00" }),
}));

vi.mock("@/components/aurora-orb", () => ({
  AssistantOrb: ({ alt }: { alt?: string }) => (
    <div data-testid="assistant-orb" aria-label={alt} />
  ),
}));

vi.mock("./task-schedule-dialog", () => ({
  TaskScheduleDialog: (props: unknown) => {
    scheduleDialogMock(props);
    return <div role="dialog" aria-label="schedule dialog" />;
  },
}));

const ELENA: CoworkerOption = {
  id: "cow_1",
  slug: "elena",
  name: "Elena",
  image: "",
  kind: "coworker",
  vendor: {
    id: "v1",
    name: "Vendor",
    slug: "vendor",
    logos: { light: null, dark: null },
  },
};

const OWNER: CoworkerOption = {
  ...ELENA,
  id: "user_1",
  slug: "maya",
  name: "Maya",
  kind: "user",
};

const PROJECT = { id: "project_1", name: "Release planning", logo: null };

function schedule(overrides: Partial<TaskSchedule> = {}): TaskSchedule {
  return {
    id: "01960001-0001-7001-8001-000000000001",
    creator: null,
    workspaceId: "11111111-1111-7111-8111-111111111111",
    organizationId: null,
    ownerId: OWNER.id,
    creatorUserId: OWNER.id,
    creatorCoworkerId: null,
    creatorSokoBotId: null,
    state: "ACTIVE",
    rule: {
      expr: "0 9 * * MON",
      timezone: "UTC",
      intervalDays: null,
      anchorAt: new Date("2030-01-07T09:00:00.000Z"),
      endsMode: "NEVER",
      endsOn: null,
      targetRunCount: null,
    },
    ruleEffectiveFrom: new Date("2030-01-01T00:00:00.000Z"),
    releasedCount: 0,
    nextRunAt: new Date("2030-01-07T09:00:00.000Z"),
    revision: 0,
    name: "Weekly report",
    description: null,
    projectId: null,
    visibility: "PUBLIC",
    assigneeId: ELENA.id,
    assigneeSokoBotId: null,
    assigneeUserId: null,
    createdAt: new Date("2030-01-01T00:00:00.000Z"),
    updatedAt: new Date("2030-01-01T00:00:00.000Z"),
    canWrite: true,
    canRunNow: true,
    canEditPlan: true,
    ...overrides,
  };
}

function renderRow(overrides: Partial<TaskSchedule> = {}) {
  return render(
    <ul>
      <TaskScheduleRow
        assigneeDisplayOptions={[ELENA, OWNER]}
        canCreatePrivate={false}
        coworkerOptions={[ELENA]}
        onChanged={vi.fn()}
        projectOptions={[PROJECT]}
        schedule={schedule(overrides)}
      />
    </ul>,
  );
}

describe("TaskScheduleRow", () => {
  it("shows the rule, the next run, the state, and its assignee", () => {
    renderRow();

    expect(screen.getByRole("link", { name: "Weekly report" })).toHaveAttribute(
      "href",
      "/schedules/01960001-0001-7001-8001-000000000001",
    );
    expect(screen.getByRole("listitem")).toHaveTextContent(
      "option.weeklyWithWeekdayTime",
    );
    expect(screen.getByText("nextRun(Mon, 9:00)")).toBeInTheDocument();
    expect(screen.getByText("state.ACTIVE")).toBeInTheDocument();
    expect(screen.getByTestId("schedule-row-assignee")).toHaveAttribute(
      "title",
      "Elena",
    );
  });

  it("marks a workspace schedule as its own source", () => {
    renderRow();

    expect(screen.getByText("workspace")).toBeInTheDocument();
    expect(screen.queryByTestId("project-avatar")).toBeNull();
  });

  it("names the project a schedule belongs to", () => {
    renderRow({ projectId: PROJECT.id });

    expect(screen.getByText(PROJECT.name)).toBeInTheDocument();
    expect(screen.getByTestId("project-avatar")).toBeInTheDocument();
  });

  it("says when nothing is scheduled and nobody is assigned", () => {
    renderRow({ nextRunAt: null, assigneeId: null });

    expect(screen.getByText("noNextRun")).toBeInTheDocument();
    expect(screen.getByText("unassigned")).toBeInTheDocument();
    // Still a face, so the row keeps the height of an assigned one.
    expect(screen.getByTestId("schedule-row-assignee")).toHaveAttribute(
      "title",
      "unassigned",
    );
  });

  it("lets the owner edit the schedule in place", async () => {
    const user = userEvent.setup();
    renderRow();

    await user.click(screen.getByRole("button", { name: "more" }));
    await user.click(screen.getByRole("menuitem", { name: "edit" }));

    expect(
      screen.getByRole("dialog", { name: "schedule dialog" }),
    ).toBeInTheDocument();
    expect(scheduleDialogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        coworkerOptions: [ELENA],
        schedule: expect.objectContaining({ name: "Weekly report" }),
      }),
    );
  });

  it("opens from anywhere on the row, with the actions left clickable", () => {
    renderRow();

    // One link per row, stretched over it — not a link per element.
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(
      screen.getByRole("link", { name: "Weekly report" }).className,
    ).toMatch(/after:inset-0/);
    expect(
      screen.getByRole("button", { name: "runNow" }).parentElement
        ?.parentElement?.className,
    ).toMatch(/z-10/);
  });

  it("offers no edit when Core says the viewer may not change it", () => {
    renderRow({ canWrite: false });

    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("lets a teammate reach the edit control with the keyboard when Core allows it", async () => {
    const user = userEvent.setup();
    renderRow({
      ownerId: "another_member",
      organizationId: "org_1",
      canWrite: true,
      canRunNow: true,
      canEditPlan: true,
    });

    await user.tab();
    expect(screen.getByRole("link", { name: "Weekly report" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "runNow" })).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "more" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("menuitem", { name: "edit" }));

    expect(
      screen.getByRole("dialog", { name: "schedule dialog" }),
    ).toBeInTheDocument();
  });

  it("shows a pause at once and takes it back when Core refuses", async () => {
    const user = userEvent.setup();
    let answer: (result: unknown) => void = () => {};
    vi.mocked(changeTaskScheduleState).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    renderRow();

    await user.click(screen.getByRole("button", { name: "pause" }));

    expect(screen.getByText("state.PAUSED")).toBeInTheDocument();
    expect(screen.getByText("noNextRun")).toBeInTheDocument();

    await act(async () => answer({ ok: false, error: { kind: "stale" } }));

    expect(screen.getByText("state.ACTIVE")).toBeInTheDocument();
    expect(screen.getByText("nextRun(Mon, 9:00)")).toBeInTheDocument();
  });

  it("does not claim there is no next run while a resume is open", async () => {
    const user = userEvent.setup();
    let answer: (result: unknown) => void = () => {};
    vi.mocked(changeTaskScheduleState).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    renderRow({ state: "PAUSED", nextRunAt: null });

    await user.click(screen.getByRole("button", { name: "resume" }));

    expect(screen.getByText("state.ACTIVE")).toBeInTheDocument();
    expect(screen.queryByText("noNextRun")).toBeNull();

    await act(async () => answer({ ok: false, error: { kind: "stale" } }));

    expect(screen.getByText("noNextRun")).toBeInTheDocument();
  });
});

describe("TaskScheduleRow in the list", () => {
  const COLUMNS: TaskScheduleColumn[] = [
    { id: "state", label: "State" },
    { id: "project", label: "Project" },
    { id: "assignee", label: "Assignee" },
    { id: "nextRun", label: "Next run" },
  ];

  function renderListRow(overrides: Partial<TaskSchedule> = {}) {
    render(
      <table>
        <tbody>
          <TaskScheduleRow
            assigneeDisplayOptions={[ELENA, OWNER]}
            canCreatePrivate={false}
            columns={COLUMNS}
            coworkerOptions={[ELENA]}
            onChanged={vi.fn()}
            projectOptions={[PROJECT]}
            schedule={schedule(overrides)}
          />
        </tbody>
      </table>,
    );
    return screen.getByRole("row");
  }

  it("puts each value under its own head, and the actions above the row's link", () => {
    const row = renderListRow({ projectId: PROJECT.id });

    const cells = within(row).getAllByRole("cell");
    expect(cells).toHaveLength(COLUMNS.length + 2);
    expect(cells[1]).toHaveTextContent("state.ACTIVE");
    expect(cells[2]).toHaveTextContent(PROJECT.name);
    expect(cells[3]).toHaveTextContent("Elena");
    expect(cells[4]).toHaveTextContent("Mon, 9:00");
    expect(within(row).getAllByRole("link")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "more" }).closest(".z-10"),
    ).not.toBeNull();
  });

  it("offers no actions when Core says the viewer may not change it", () => {
    const row = renderListRow({ canWrite: false });

    expect(within(row).queryAllByRole("button")).toHaveLength(0);
    // The actions cell stays, so the row keeps every column of its table.
    expect(within(row).getAllByRole("cell")).toHaveLength(COLUMNS.length + 2);
  });

  it("does not claim there is no next run while a resume is open", async () => {
    const user = userEvent.setup();
    let answer: (result: unknown) => void = () => {};
    vi.mocked(changeTaskScheduleState).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    renderListRow({ state: "PAUSED", nextRunAt: null });

    await user.click(screen.getByRole("button", { name: "resume" }));

    expect(screen.getByText("state.ACTIVE")).toBeInTheDocument();
    expect(screen.queryByText("noNextRun")).toBeNull();

    await act(async () => answer({ ok: false, error: { kind: "stale" } }));

    expect(screen.getByText("noNextRun")).toBeInTheDocument();
  });
});
