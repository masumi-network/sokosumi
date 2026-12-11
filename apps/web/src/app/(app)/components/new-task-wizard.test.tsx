import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  loadCreateTaskModalDataMock,
  loadNewTaskWizardOptionsMock,
  taskFormPropsSpy,
  toastErrorMock,
} = vi.hoisted(() => ({
  loadCreateTaskModalDataMock: vi.fn(),
  loadNewTaskWizardOptionsMock: vi.fn(),
  taskFormPropsSpy: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/chat",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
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
  toast: { error: toastErrorMock },
}));

vi.mock("@/app/tasks/actions", () => ({
  loadCreateTaskModalData: loadCreateTaskModalDataMock,
  loadNewTaskWizardOptions: loadNewTaskWizardOptionsMock,
}));

vi.mock("@/app/tasks/components/task-form-modal", () => ({
  TaskFormModal: ({
    open,
    children,
  }: {
    open: boolean;
    children: React.ReactNode;
  }) => (
    <div data-testid="task-form-modal" data-open={String(open)}>
      {children}
    </div>
  ),
}));

vi.mock("@/app/tasks/components/task-form", () => ({
  TaskForm: (props: unknown) => {
    taskFormPropsSpy(props);
    return null;
  },
}));

import { NewTaskWizard } from "./new-task-wizard";

const COWORKER = {
  id: "coworker-1",
  slug: "coworker-one",
  name: "Coworker One",
  image: "",
  vendor: { id: "vendor-1", name: "Vendor", slug: "vendor", logos: {} },
};
const PROJECT = {
  id: "project-1",
  name: "Project One",
  contextMd: "Project context",
};

function renderWizard(defaultProjectId?: string | null) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { gcTime: Number.POSITIVE_INFINITY },
            mutations: { gcTime: Number.POSITIVE_INFINITY },
          },
        })
      }
    >
      <NewTaskWizard instance={1} defaultProjectId={defaultProjectId} />
    </QueryClientProvider>,
  );
}

function getLatestTaskFormProps() {
  return taskFormPropsSpy.mock.calls.at(-1)?.[0] as {
    coworkerOptions: Array<{ id: string }>;
    projectOptions: Array<{ id: string }>;
    agentNameById: Map<string, string>;
    initialDesignMdAttachment: { url: string } | null;
    initialValues: { projectId: string | null };
  };
}

describe("NewTaskWizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens with a loading state, then shows the form with everything from one call", async () => {
    loadNewTaskWizardOptionsMock.mockResolvedValue({
      coworkerOptions: [COWORKER],
      projectOptions: [PROJECT],
      agentNameById: { "agent-1": "Agent One" },
      designMdAttachment: { url: "https://example.com/design.md" },
    });

    renderWizard();

    expect(screen.getByTestId("task-form-modal")).toHaveAttribute(
      "data-open",
      "true",
    );
    expect(screen.getByTestId("new-task-wizard-loading")).toBeInTheDocument();
    expect(taskFormPropsSpy).not.toHaveBeenCalled();

    await waitFor(() => expect(taskFormPropsSpy).toHaveBeenCalled());

    expect(screen.queryByTestId("new-task-wizard-loading")).toBeNull();
    expect(getLatestTaskFormProps().coworkerOptions.map((o) => o.id)).toEqual([
      "coworker-1",
    ]);
    expect(getLatestTaskFormProps().projectOptions.map((o) => o.id)).toEqual([
      "project-1",
    ]);
    expect(getLatestTaskFormProps().agentNameById.get("agent-1")).toBe(
      "Agent One",
    );
    expect(getLatestTaskFormProps().initialDesignMdAttachment).toEqual({
      url: "https://example.com/design.md",
    });
    expect(loadCreateTaskModalDataMock).not.toHaveBeenCalled();
  });

  it.each([
    { projectId: PROJECT.id, expected: PROJECT.id },
    { projectId: null, expected: null },
  ])(
    "defaults the task to $expected for project $projectId",
    async ({ projectId, expected }) => {
      loadNewTaskWizardOptionsMock.mockImplementation(
        async (selectedProjectId?: string | null) => ({
          coworkerOptions: [COWORKER],
          projectOptions: selectedProjectId === PROJECT.id ? [PROJECT] : [],
          agentNameById: {},
          designMdAttachment: null,
        }),
      );
      renderWizard(projectId);
      await waitFor(() => expect(taskFormPropsSpy).toHaveBeenCalled());
      expect(getLatestTaskFormProps().initialValues.projectId).toBe(expected);
      expect(loadNewTaskWizardOptionsMock).toHaveBeenCalledWith(projectId);
      expect(getLatestTaskFormProps().projectOptions).toEqual(
        projectId ? [PROJECT] : [],
      );
    },
  );

  it("closes with an error toast when the lists fail to load", async () => {
    loadNewTaskWizardOptionsMock.mockRejectedValue(new Error("core down"));
    const onClose = vi.fn();

    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: {
              queries: { gcTime: Number.POSITIVE_INFINITY },
              mutations: { gcTime: Number.POSITIVE_INFINITY },
            },
          })
        }
      >
        <NewTaskWizard instance={1} onClose={onClose} />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("loadCreateTask"),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("task-form-modal")).toHaveAttribute(
      "data-open",
      "false",
    );
    expect(taskFormPropsSpy).not.toHaveBeenCalled();
  });

  it("does not toast or close when unmounted before the options load rejects", async () => {
    const pending = Promise.withResolvers<never>();
    loadNewTaskWizardOptionsMock.mockReturnValue(pending.promise);
    const onClose = vi.fn();

    const { unmount } = render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: {
              queries: { gcTime: Number.POSITIVE_INFINITY },
              mutations: { gcTime: Number.POSITIVE_INFINITY },
            },
          })
        }
      >
        <NewTaskWizard instance={2} onClose={onClose} />
      </QueryClientProvider>,
    );

    unmount();
    pending.reject(new Error("late failure"));
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
