import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CreateTaskModal,
  CreateTaskModalProvider,
  useCreateTaskModal,
} from "./create-task-modal";
import { getStoredTasksReturnPath } from "./task-navigation";

const {
  taskFormPropsSpy,
  taskFormModalPropsSpy,
  routerReplaceMock,
  routerRefreshMock,
  loadCreateTaskModalDataMock,
} = vi.hoisted(() => ({
  taskFormPropsSpy: vi.fn(),
  taskFormModalPropsSpy: vi.fn(),
  routerRefreshMock: vi.fn(),
  routerReplaceMock: vi.fn(),
  loadCreateTaskModalDataMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/calendar",
  useRouter: () => ({
    push: vi.fn(),
    replace: routerReplaceMock,
    refresh: routerRefreshMock,
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () =>
    Object.assign((key: string) => key, {
      raw: (key: string) => key,
      has: () => true,
    }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

vi.mock("@/app/tasks/actions", () => ({
  loadCreateTaskModalData: loadCreateTaskModalDataMock,
}));

vi.mock("./task-form-modal", () => ({
  TaskFormModal: (props: { children: React.ReactNode }) => {
    taskFormModalPropsSpy(props);
    return <div>{props.children}</div>;
  },
}));

vi.mock("./task-form", () => ({
  TaskForm: (props: unknown) => {
    taskFormPropsSpy(props);
    return null;
  },
}));

const RUN_AT = {
  localIso: "2030-01-02T09:00",
  timezone: "UTC",
};

function CalendarSlotButton({
  defaults,
}: {
  defaults: {
    projectId?: string | null;
    followUp?: { name: string; prompt: string };
    returnFocus?: () => HTMLElement | null;
  };
}) {
  const { handleOpenWithDefaults } = useCreateTaskModal();

  return (
    <button
      type="button"
      onClick={() => handleOpenWithDefaults({ ...defaults, runAt: RUN_AT })}
    >
      open
    </button>
  );
}

function getLatestTaskFormProps() {
  return taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
    agentNameById: Map<string, string>;
    projectOptions?: { id: string; name: string }[];
  };
}

function getLatestProjectId() {
  const props = taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
    initialValues: { projectId?: string | null };
  };
  return props.initialValues.projectId;
}

async function openFromCalendar(
  defaults: Parameters<typeof CalendarSlotButton>[0]["defaults"],
  { initialProjectId }: { initialProjectId?: string | null } = {},
) {
  const user = userEvent.setup();
  render(
    <CreateTaskModalProvider initialProjectId={initialProjectId ?? null}>
      <CalendarSlotButton defaults={defaults} />
      <CreateTaskModal coworkerOptions={[]} projectOptions={[]} />
    </CreateTaskModalProvider>,
  );

  await user.click(screen.getByRole("button", { name: "open" }));
}

describe("CreateTaskModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    loadCreateTaskModalDataMock.mockResolvedValue({
      agentNameById: { "agent-1": "Agent One" },
      designMdAttachment: null,
      projectOptions: [{ id: "project-1", name: "Sokosumi" }],
    });
  });

  it("returns to the scoped board after opening a newly created task", () => {
    window.history.replaceState(
      {},
      "",
      "/tasks?projectId=project-1&status=READY&create=true&assignee=cow&prompt=hello",
    );
    render(
      <CreateTaskModalProvider initialOpen initialProjectId="project-1">
        <CreateTaskModal coworkerOptions={[]} projectOptions={[]} />
      </CreateTaskModalProvider>,
    );
    const props = taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
      onSuccess: (task: { id: string; identifier: null; name: string }) => void;
    };
    act(() =>
      props.onSuccess({ id: "task-new", identifier: null, name: "New task" }),
    );

    expect(getStoredTasksReturnPath()).toBe(
      "/tasks?projectId=project-1&status=READY",
    );
    window.history.replaceState({}, "", "/");
  });

  it("reports the created task without a second page render", async () => {
    const onTaskCreated = vi.fn();
    await act(async () =>
      render(
        <CreateTaskModalProvider initialOpen onTaskCreated={onTaskCreated}>
          <CreateTaskModal coworkerOptions={[]} projectOptions={[]} />
        </CreateTaskModalProvider>,
      ),
    );
    const props = taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
      onCreated: (taskId: string) => void;
    };
    act(() => props.onCreated("task-new"));

    expect(onTaskCreated).toHaveBeenCalledWith("task-new");
    expect(routerRefreshMock).not.toHaveBeenCalled();
  });

  it("leaves the project unselected for an unfiltered Calendar", async () => {
    await openFromCalendar({ projectId: undefined });

    expect(getLatestProjectId()).toBeUndefined();
  });

  it("preselects the Workspace for an explicit Workspace source", async () => {
    await openFromCalendar({ projectId: null });

    expect(getLatestProjectId()).toBeNull();
  });

  it("preselects the Project for an explicit Project source", async () => {
    await openFromCalendar({ projectId: "project-1" });

    expect(getLatestProjectId()).toBe("project-1");
  });

  it("falls back to the route Project on a Project Calendar", async () => {
    await openFromCalendar({}, { initialProjectId: "project-1" });

    expect(getLatestProjectId()).toBe("project-1");
  });

  it("prefills the Run at from the clicked Calendar slot", async () => {
    await openFromCalendar({ projectId: null });

    const props = taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
      initialValues: { runAt?: string | null };
    };
    expect(props.initialValues.runAt).toBe("2030-01-02T09:00:00.000Z");
  });

  it("opens a meeting follow-up Private and a Draft, with its name and brief", async () => {
    await openFromCalendar({
      followUp: {
        name: "Follow up: Board call",
        prompt: "Follow-up from the meeting",
      },
    });

    const props = taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
      initialValues: Record<string, unknown>;
    };
    expect(props.initialValues).toMatchObject({
      name: "Follow up: Board call",
      description: "Follow-up from the meeting",
      visibility: "PRIVATE",
      status: "DRAFT",
    });
  });

  it("returns focus to the caller's target when the modal closes", async () => {
    const target = document.createElement("button");
    document.body.append(target);
    await openFromCalendar({
      followUp: { name: "n", prompt: "p" },
      returnFocus: () => target,
    });

    const { onCloseAutoFocus } = taskFormModalPropsSpy.mock.calls.at(
      -1,
    )?.[0] as {
      onCloseAutoFocus: (event: Event) => void;
    };
    const event = new Event("focusout", { cancelable: true });
    onCloseAutoFocus(event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(target);
    target.remove();
  });

  it("leaves focus to the dialog when no target is given", async () => {
    await openFromCalendar({});

    const { onCloseAutoFocus } = taskFormModalPropsSpy.mock.calls.at(
      -1,
    )?.[0] as {
      onCloseAutoFocus: (event: Event) => void;
    };
    const event = new Event("focusout", { cancelable: true });
    onCloseAutoFocus(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("keeps the Workspace default when a caller omits the project", async () => {
    await openFromCalendar({});

    expect(getLatestProjectId()).toBeNull();
  });

  it("opens a copy as a Draft with its name, visibility, assignee and brief, and forgets it for the next Task", async () => {
    await act(async () =>
      render(
        <CreateTaskModalProvider
          initialOpen
          initialPrompt="Summarise the week"
          initialProjectId="project-1"
          initialCopy={{
            taskId: "source-task",
            name: "Weekly report",
            visibility: "PRIVATE",
            assigneeId: null,
            assigneeSokoBotId: "bot-1",
            assigneeUserId: null,
          }}
        >
          <CreateTaskModal coworkerOptions={[]} projectOptions={[]} />
        </CreateTaskModalProvider>,
      ),
    );

    const props = taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
      initialValues: Record<string, unknown>;
      onCreateAnother: () => void;
    };
    expect(props.initialValues).toEqual({
      copyOfTaskId: "source-task",
      description: "Summarise the week",
      name: "Weekly report",
      visibility: "PRIVATE",
      status: "DRAFT",
      assigneeId: null,
      assigneeSokoBotId: "bot-1",
      assigneeUserId: null,
      projectId: "project-1",
      runAt: null,
    });

    act(() => props.onCreateAnother());

    const next = taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
      initialValues: Record<string, unknown>;
    };
    expect(next.initialValues).not.toHaveProperty("copyOfTaskId");
    expect(next.initialValues).not.toHaveProperty("name");
    expect(next.initialValues).not.toHaveProperty("status");
  });

  describe("dismiss", () => {
    afterEach(() => {
      window.history.replaceState({}, "", "/");
    });

    function dismissLatestForm() {
      const props = taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
        onCancel: () => void;
      };
      act(() => props.onCancel());
    }

    it("clears the deep-link params from the URL when opened by ?create=true", async () => {
      window.history.replaceState({}, "", "/calendar?create=true&assignee=cow");
      await act(async () =>
        render(
          <CreateTaskModalProvider initialOpen>
            <CreateTaskModal coworkerOptions={[]} initialCreateTaskOpen />
          </CreateTaskModalProvider>,
        ),
      );

      await act(async () => dismissLatestForm());

      expect(routerReplaceMock).toHaveBeenCalledWith("/calendar");
    });

    it("reports every close to the provider's onClose", () => {
      const onClose = vi.fn();
      render(
        <CreateTaskModalProvider initialOpen onClose={onClose}>
          <CreateTaskModal coworkerOptions={[]} />
        </CreateTaskModalProvider>,
      );

      dismissLatestForm();

      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("leaves the page URL alone when opened in place", () => {
      window.history.replaceState({}, "", "/calendar?create=true");
      render(
        <CreateTaskModalProvider initialOpen>
          <CreateTaskModal coworkerOptions={[]} />
        </CreateTaskModalProvider>,
      );

      dismissLatestForm();

      expect(routerReplaceMock).not.toHaveBeenCalled();
    });
  });

  it("loads agent names itself when opened without them", async () => {
    render(
      <CreateTaskModalProvider initialOpen>
        <CreateTaskModal coworkerOptions={[]} />
      </CreateTaskModalProvider>,
    );

    await waitFor(() =>
      expect(getLatestTaskFormProps().agentNameById.get("agent-1")).toBe(
        "Agent One",
      ),
    );
    expect(loadCreateTaskModalDataMock).toHaveBeenCalledTimes(1);
  });

  it("loads workspace projects when the caller omits projectOptions", async () => {
    render(
      <CreateTaskModalProvider initialOpen>
        <CreateTaskModal coworkerOptions={[]} />
      </CreateTaskModalProvider>,
    );

    await waitFor(() =>
      expect(getLatestTaskFormProps().projectOptions).toEqual([
        { id: "project-1", name: "Sokosumi" },
      ]),
    );
  });

  it("does not load create data when the caller owns it", async () => {
    render(
      <CreateTaskModalProvider initialOpen>
        <CreateTaskModal
          coworkerOptions={[]}
          agentNameById={new Map([["agent-2", "Agent Two"]])}
        />
      </CreateTaskModalProvider>,
    );

    await waitFor(() =>
      expect(getLatestTaskFormProps().agentNameById.get("agent-2")).toBe(
        "Agent Two",
      ),
    );
    expect(loadCreateTaskModalDataMock).not.toHaveBeenCalled();
  });

  it("shows a loading state instead of the form while the wizard lists load", () => {
    render(
      <CreateTaskModalProvider initialOpen>
        <CreateTaskModal coworkerOptions={[]} isLoadingOptions />
      </CreateTaskModalProvider>,
    );

    expect(screen.getByTestId("new-task-wizard-loading")).toBeInTheDocument();
    expect(
      screen.getByRole("status", { name: "Actions.loading" }),
    ).toBeInTheDocument();
    expect(taskFormPropsSpy).not.toHaveBeenCalled();
  });
});
