import { TaskStatus } from "@sokosumi/core-client";
import { expectConsole } from "@sokosumi/utils/test-console";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, forwardRef, useImperativeHandle } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskForm } from "@/app/tasks/components/task-form";
import { createTask, updateTask } from "@/lib/actions/task/action";
import { loadTaskWorkspaceTags } from "@/lib/actions/task/load-workspace-tags";
import {
  createWorkspaceTag,
  fetchWorkspaceLabels,
  setWorkspaceTagColor,
} from "@/lib/utils/file-search.client";
import { TASK_STATUS_DISPLAY_ORDER } from "@/lib/utils/task-status-order";
import { workspaceTagsQueryKey } from "@/queries/workspace-tags";
import { mockCoworkerOption } from "@/test-fixtures/coworker";

const {
  markdownEditorPropsSpy,
  uploadUserFileDirectMock,
  toastCustomMock,
  toastDismissMock,
  toastErrorMock,
} = vi.hoisted(() => ({
  markdownEditorPropsSpy: vi.fn(),
  uploadUserFileDirectMock: vi.fn(),
  toastCustomMock: vi.fn(),
  toastDismissMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("@/lib/utils/file-search.client", () => ({
  createWorkspaceTag: vi.fn(),
  setWorkspaceTagColor: vi.fn(),
  fetchWorkspaceLabels: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-os-detection", () => ({
  useOSDetection: () => ({
    os: "MacOS",
    isMobile: false,
  }),
}));

vi.mock("@/lib/actions/task/load-workspace-tags", () => ({
  loadTaskWorkspaceTags: vi.fn(),
}));
vi.mock("@/lib/actions/task/action", () => ({
  createTask: vi.fn(),
  updateTask: vi.fn(),
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: {
      session: { activeOrganizationId: "org-1" },
      user: { id: "user-1" },
    },
  }),
}));

vi.mock("@/components/jobs/job-details/file-chip-with-metadata", () => ({
  FileChipWithMetadata: ({
    url,
    fileName,
  }: {
    url: string;
    fileName?: string | null;
  }) => <div>{fileName ?? url}</div>,
  FileChipMiniPreviewWithMetadata: ({
    url,
    onRemove,
    removeLabel,
  }: {
    url: string;
    onRemove?: () => void;
    removeLabel?: string;
  }) => (
    <div data-testid="file-chip-mini-preview">
      {url}
      {onRemove ? (
        <button type="button" onClick={onRemove}>
          {removeLabel ?? "Remove file"}
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("@/lib/utils/task-attachments.client", () => ({
  uploadTaskAttachment: vi.fn(() => {
    throw new Error(
      "TaskForm must not call uploadTaskAttachment for description attaches",
    );
  }),
}));

vi.mock("@/lib/utils/user-file-upload.client", () => ({
  uploadUserFileDirect: (...args: unknown[]) =>
    uploadUserFileDirectMock(...args),
  getUserFileUploadErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));

vi.mock("sonner", () => ({
  toast: {
    custom: (...args: unknown[]) => toastCustomMock(...args),
    dismiss: (...args: unknown[]) => toastDismissMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
    success: vi.fn(),
  },
}));

vi.mock("next-intl", () => ({
  useTranslations:
    (namespace: string) => (key: string, values?: { name?: string }) =>
      namespace === "App.Tasks.Tags" && key === "label"
        ? "Tags"
        : key === "createError"
          ? `${key}: ${values?.name}`
          : key,
  useFormatter: () => ({
    dateTime: (value: Date) => value.toISOString(),
  }),
}));

// Lists Tables through react-query; covered by its own test.
vi.mock("@/app/drive/tables/table-attach-dialog", () => ({
  TableAttachDialog: ({ onPick }: { onPick: (file: File) => void }) => (
    <button
      type="button"
      onClick={() => onPick(new File(["a"], "Leads (2026-11-23).csv"))}
    >
      Pick Leads
    </button>
  ),
}));

// Reads Core through react-query; covered by its own test.
vi.mock("./similar-tasks-hint", () => ({
  SimilarTasksHint: ({ brief }: { brief: string }) => (
    <div data-testid="similar-tasks-hint">{brief}</div>
  ),
}));

vi.mock("./markdown-editor", () => ({
  MarkdownEditor: forwardRef(function MockMarkdownEditor(
    {
      value,
      onChange,
      id,
      placeholder,
      onAttachClick,
      attachLabel,
      mentions,
    }: {
      value: string;
      onChange: (value: string) => void;
      id: string;
      placeholder: string;
      onAttachClick?: () => void;
      attachLabel?: string;
      mentions?: Record<string, { value: string }>;
    },
    ref,
  ) {
    markdownEditorPropsSpy({
      value,
      id,
      placeholder,
      attachLabel,
      mentions,
    });

    useImperativeHandle(ref, () => ({
      insertText: (text: string) => onChange(`${value}${text}`),
      insertLink: (label: string, url: string) =>
        onChange(`${value}[${label}](${url})`),
      openDrivePicker: () => undefined,
      focus: () => document.getElementById(id)?.focus(),
    }));
    return (
      <div>
        <textarea
          data-testid="markdown-editor"
          id={id}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        {onAttachClick ? (
          <button type="button" onClick={onAttachClick}>
            {attachLabel ?? "Attach"}
          </button>
        ) : null}
      </div>
    );
  }),
}));

vi.mock("@/app/projects/components/inline-create-project-modal", () => ({
  InlineCreateProjectModal: ({
    open,
    onCreated,
  }: {
    open: boolean;
    onCreated: (result: {
      projectId: string;
      name: string;
      project?: { designMd?: { url: string; extractionId: string | null } };
    }) => void;
  }) =>
    open ? (
      <button
        type="button"
        data-testid="confirm-inline-create"
        onClick={() =>
          onCreated({
            projectId: "project-created",
            name: "Northstar",
            project: {
              designMd: {
                url: "https://blob.example/northstar-design.md",
                extractionId: null,
              },
            },
          })
        }
      >
        confirm-create
      </button>
    ) : null,
}));

vi.mock("./task-context-attachments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./task-context-attachments")>()),
  getDefaultTaskContextSelection: (project?: { designMd?: unknown }) => ({
    brand: {
      enabled: true,
      source: project?.designMd ? "project" : "default",
      custom: null,
    },
    briefingEnabled: true,
    contextMdEnabled: true,
  }),
  getTaskContextSelectionFromDescription: (
    description: string,
    options: {
      project?: { designMd?: unknown };
    } = {},
  ) => {
    const hasDesign = description.includes("[DESIGN.md]");
    const hasBriefing = description.includes("[BRIEFING.md]");
    const hasMemory = description.includes("[CONTEXT.md]");
    const body = description
      .replace(/\[DESIGN\.md\]\([^)]*\)\n?/g, "")
      .replace(/\[BRIEFING\.md\]\([^)]*\)\n?/g, "")
      .replace(/\[CONTEXT\.md\]\([^)]*\)\n?/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return {
      body,
      selection: {
        brand: {
          enabled: hasDesign,
          source: options.project?.designMd ? "project" : "default",
          custom: null,
        },
        briefingEnabled: hasBriefing,
        contextMdEnabled: hasMemory,
      },
    };
  },
  TaskContextAttachmentsField: ({
    selection,
    onSelectionChange,
    project,
  }: {
    selection: {
      brand: {
        enabled: boolean;
        source: "project" | "default" | "custom";
        custom: null | { label: string; url: string; sourceUrl: string };
      };
      briefingEnabled: boolean;
      contextMdEnabled: boolean;
    };
    onSelectionChange: (next: {
      brand: {
        enabled: boolean;
        source: "project" | "default" | "custom";
        custom: null | { label: string; url: string; sourceUrl: string };
      };
      briefingEnabled: boolean;
      contextMdEnabled: boolean;
    }) => void;
    project?: {
      name: string;
      briefingUrl?: string | null;
      contextMd?: { updatedAt: string | Date } | null;
    };
  }) => (
    <div
      data-testid="context-attachments"
      data-brand-source={selection.brand.source}
      data-project={project?.name}
    >
      <button
        type="button"
        aria-label="context-brand"
        aria-pressed={selection.brand.enabled}
        onClick={() =>
          onSelectionChange({
            ...selection,
            brand: { ...selection.brand, enabled: !selection.brand.enabled },
          })
        }
      />
      <button
        type="button"
        aria-label="context-briefing"
        aria-pressed={selection.briefingEnabled}
        onClick={() =>
          onSelectionChange({
            ...selection,
            briefingEnabled: !selection.briefingEnabled,
          })
        }
      />
      <button
        type="button"
        aria-label="context-memory"
        aria-pressed={selection.contextMdEnabled}
        onClick={() =>
          onSelectionChange({
            ...selection,
            contextMdEnabled: !selection.contextMdEnabled,
          })
        }
      />
      <button
        type="button"
        onClick={() =>
          onSelectionChange({
            ...selection,
            brand: {
              enabled: true,
              source: "custom",
              custom: {
                label: "DESIGN.md",
                url: "https://blob.example/design-md/adhoc/user-1/hash.md",
                sourceUrl: "https://competitor.com",
              },
            },
          })
        }
      >
        set-custom-branding
      </button>
    </div>
  ),
}));

const baseLabels = {
  details: "Details",
  detailsDescription: "Describe the task",
  name: "Task name",
  namePlaceholder: "Name",
  descriptionPlaceholder: "Description",
  projectLabel: "Project",
  projectNone: "No project",
  projectPlaceholder: "Select workspace or project",
  projectRequired: "Select the workspace or a project first.",
  projectSearchPlaceholder: "Search projects...",
  projectEmptyResults: "No projects found.",
  projectCreate: "Create project...",
  coworker: "Coworker",
  unassigned: "Unassigned",
  unavailableAssignee: "Unavailable assignee",
  changeCoworker: "Change coworker…",
  noCoworkerMatches: "No coworker matches",
  status: "Status",
  statusDescription: "Pick status",
  statusDraft: "Draft",
  statusQueued: "Queued",
  untitledTask: "Untitled task",
  saveError: "Failed to save task",
  statusReady: "Ready",
  changeStatus: "Change status…",
  noStatusMatches: "No status matches",
  statusLabels: Object.fromEntries(
    TASK_STATUS_DISPLAY_ORDER.map((status) => [
      status,
      status === TaskStatus.DRAFT
        ? "Draft"
        : status === TaskStatus.READY
          ? "Ready"
          : status === TaskStatus.QUEUED
            ? "Queued"
            : status,
    ]),
  ) as Record<(typeof TaskStatus)[keyof typeof TaskStatus], string>,
  back: "Back",
  uploadFile: "Upload File",
  removeAttachment: "Remove attachment",
  submit: "Save",
  createTask: "Create Task",
  scheduleTask: "Schedule Task",
  openRunAt: "Set start time",
  cancel: "Cancel",
  ctrl: "Ctrl",
  taskCreated: "Task created",
  taskCreatedHint: {
    DRAFT: "Draft hint",
    QUEUED: "Scheduled hint",
    READY: "Ready hint",
  },
  goToTask: "Bring me to the task",
  createAnother: "Create another task",
  uploadingFile: "Uploading {fileName}",
  uploadingFiles: "Uploading {count} files",
  privateLabel: "Private",
  privateDescription: "Only you can see this.",
  privateOtherPeopleHint: "Private tasks cannot go to other people.",
};

const coworkerOptions = [
  mockCoworkerOption({
    id: "coworker-1",
    slug: "soko",
    name: "Soko",
  }),
  mockCoworkerOption({
    id: "coworker-2",
    slug: "elena",
    name: "Elena",
  }),
];

const projectOptions = [
  {
    id: "project-1",
    name: "Alpha Project",
    logo: "https://blob.example/project-logo.png",
    designMd: { url: "https://blob.example/project-design.md" },
    briefingUrl: "https://blob.example/briefing.md",
    contextMd: {
      url: "https://blob.example/context.md",
      updatedAt: new Date("2026-08-16T08:00:00.000Z"),
    },
  },
  {
    id: "project-2",
    name: "Beta Project",
  },
];

function createTaskSuccess(
  taskId: string,
  name: string,
  identifier: string | null = null,
) {
  return { ok: true as const, value: { taskId, name, identifier } };
}

function updateTaskSuccess(taskId: string) {
  return { ok: true as const, value: { taskId } };
}

async function selectTaskStatus(
  user: ReturnType<typeof userEvent.setup>,
  statusLabel: string,
) {
  await user.click(screen.getByRole("combobox", { name: /^Status/ }));
  await user.click(
    screen.getByRole("option", { name: new RegExp(`^${statusLabel}`) }),
  );
}

const RUN_AT_LOCAL = "2030-01-02T09:00";
const RUN_AT_ISO = new Date(RUN_AT_LOCAL).toISOString();

/** Opens the Run at modal and applies a local time. */
async function setRunAt(
  user: ReturnType<typeof userEvent.setup>,
  localValue = RUN_AT_LOCAL,
) {
  await user.click(screen.getByRole("button", { name: /^Set start time/ }));
  fireEvent.change(screen.getByLabelText("label", { selector: "input" }), {
    target: { value: localValue },
  });
  await user.click(screen.getByRole("button", { name: "apply" }));
}

async function chooseTagColor(
  user: ReturnType<typeof userEvent.setup>,
  hex: string,
) {
  await user.click(await screen.findByRole("button", { name: "changeColor" }));
  fireEvent.change(screen.getByRole("textbox", { name: "colorHex" }), {
    target: { value: hex },
  });
  await user.click(screen.getByRole("button", { name: "applyColor" }));
}

describe("TaskForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    markdownEditorPropsSpy.mockClear();
    vi.mocked(fetchWorkspaceLabels).mockResolvedValue([]);
    try {
      window.localStorage.clear();
    } catch {
      // Ignore environments without localStorage.
    }
  });

  function getHiddenFileInput(container: HTMLElement): HTMLInputElement {
    const input = container.querySelector('input[type="file"]');

    if (!(input instanceof HTMLInputElement)) {
      throw new Error("Expected a hidden file input");
    }

    return input;
  }

  function renderLatestUploadToast() {
    const renderToast = toastCustomMock.mock.calls.at(-1)?.[0];

    if (typeof renderToast !== "function") {
      throw new Error("Expected toast.custom to receive a render callback");
    }

    return render(renderToast("task-upload-toast"));
  }

  it("opens on the composer when only a prompt is prefilled", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ description: "Analyze competitors" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("markdown-editor")).toBeInTheDocument();
    expect(screen.getByLabelText("Task name")).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: /^assignee: Elena/i }),
    ).toBeInTheDocument();
  });

  it("opens directly on compose when a coworker is prefilled", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("markdown-editor")).toBeInTheDocument();
    expect(
      screen
        .getAllByRole("button", { name: "Upload File" })
        .some((button) => !button.classList.contains("sr-only")),
    ).toBe(true);
  });

  it("renders attachment previews from description links", () => {
    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          assigneeId: "coworker-2",
          name: "Task",
          description:
            "Body\n\n[brief.pdf](https://blob.example/users/u1/brief.pdf)",
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("file-chip-mini-preview")).toHaveTextContent(
      "https://blob.example/users/u1/brief.pdf",
    );
    expect(
      screen.getByRole("button", { name: "Remove attachment" }),
    ).toBeInTheDocument();
  });

  it("reports dirty through the latest onDirtyChange when an attachment is removed after a rerender", async () => {
    const user = userEvent.setup();
    const firstOnDirtyChange = vi.fn();
    const secondOnDirtyChange = vi.fn();
    const props = {
      mode: "edit" as const,
      showCancel: false,
      labels: baseLabels,
      coworkerOptions,
      taskId: "task-1",
      initialValues: {
        assigneeId: "coworker-2",
        name: "Task",
        description:
          "Body\n\n[brief.pdf](https://blob.example/users/u1/brief.pdf)",
      },
      onSuccess: vi.fn(),
    };

    const { rerender } = render(
      <TaskForm {...props} onDirtyChange={firstOnDirtyChange} />,
    );
    rerender(<TaskForm {...props} onDirtyChange={secondOnDirtyChange} />);

    await user.click(screen.getByRole("button", { name: "Remove attachment" }));

    expect(firstOnDirtyChange).not.toHaveBeenCalled();
    expect(secondOnDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it("does not create an empty task from Ctrl+Enter", async () => {
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialDesignMdAttachment={{
          label: "DESIGN.md",
          url: "https://blob.example/design.md",
          owner: { type: "user" },
        }}
        onSuccess={vi.fn()}
      />,
    );

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          bubbles: true,
        }),
      );
    });

    expect(createTaskMock).not.toHaveBeenCalled();
  });

  it("checks the brief for similar open Tasks on create only", () => {
    const { rerender } = render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{
          assigneeUserId: "user-1",
          description: "Launch newsletter",
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("similar-tasks-hint")).toHaveTextContent(
      "Launch newsletter",
    );

    rerender(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{ name: "Task name", description: "Launch newsletter" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("similar-tasks-hint")).not.toBeInTheDocument();
  });

  it("shows the title field on create and on edit", () => {
    const { rerender } = render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Task name")).toHaveClass("text-xl");

    rerender(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Task name")).toHaveClass(
      "text-xl",
      "font-semibold",
      "tracking-tight",
    );
  });

  it.each(["create", "edit"] as const)(
    "moves Tab from the title straight to the details on %s",
    async (mode) => {
      const user = userEvent.setup();
      render(
        <TaskForm
          mode={mode}
          showCancel={false}
          labels={baseLabels}
          coworkerOptions={coworkerOptions}
          taskId="task-1"
          initialValues={{ name: "Task name", assigneeUserId: "user-1" }}
          onSuccess={vi.fn()}
        />,
      );

      await user.click(screen.getByLabelText("Task name"));
      await user.tab();

      expect(screen.getByTestId("markdown-editor")).toHaveFocus();
    },
  );

  it("marks the Edit title's focus with a field border clear of the text", () => {
    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{ name: "Task name", assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    const title = screen.getByLabelText("Task name");
    // DESIGN.md: form fields mark focus with their border, not a ring.
    expect(title).toHaveClass(
      "border-transparent",
      "focus-visible:border-ring",
    );
    expect(title).not.toHaveClass("focus-visible:ring-2", "p-0");
  });

  it("wraps a long title over lines and keeps it one line of text", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Plan November newsletter",
          description: "Initial description",
          assigneeId: "coworker-1",
        }}
        onSuccess={vi.fn()}
      />,
    );

    const nameField = screen.getByLabelText("Task name");
    // A phone-width input cuts a long title off; a growing textarea shows all of it.
    expect(nameField.tagName).toBe("TEXTAREA");
    expect(nameField).toHaveClass("field-sizing-content", "resize-none");

    await user.type(nameField, "{Enter} launch");
    await user.paste("\nchef note");
    expect(nameField).toHaveValue("Plan November newsletter launch chef note");
  });

  it("leads with the project and keeps context beside attachments in the footer", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    const statusControl = screen.getByRole("combobox", { name: /^Status/ });
    const contextAttachments = screen.getByTestId("context-attachments");
    const projectSelect = screen.getByRole("combobox", { name: "Project" });

    expect(
      statusControl.compareDocumentPosition(contextAttachments) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      projectSelect.compareDocumentPosition(statusControl) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("puts visibility in the property row and the project in the breadcrumb", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    const row = screen.getByTestId("task-compose-meta-row");
    const projectSelect = screen.getByRole("combobox", { name: "Project" });
    const privateButton = screen.getByLabelText("Private");

    expect(row).not.toContainElement(projectSelect);
    expect(row).toContainElement(privateButton);
    expect(row).toHaveClass("flex");
    expect(privateButton).not.toHaveClass("w-full");
  });

  it("submits new and existing workspace tags together when creating a Task", async () => {
    const user = userEvent.setup();
    const tag = {
      kind: "TAG" as const,
      description: null,
      archived: false,
      vocabularyVersion: 1,
      id: "one",
      displayName: "Release",
    };
    const createdTag = {
      ...tag,
      color: "purple" as const,
      customColor: "#6341A2",
      id: "two",
      displayName: "Finance",
    };
    vi.mocked(fetchWorkspaceLabels)
      .mockResolvedValueOnce([tag])
      .mockResolvedValue([tag, createdTag]);
    vi.mocked(createWorkspaceTag).mockResolvedValue(createdTag);
    vi.mocked(createTask).mockResolvedValue(
      createTaskSuccess("task-1", "Title"),
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <TaskForm
          mode="create"
          labels={baseLabels}
          coworkerOptions={coworkerOptions}
          initialValues={{
            assigneeUserId: "user-1",
            description: "A short brief",
          }}
        />
      </QueryClientProvider>,
    );
    // The composer's tag pill reads "Tags" until a tag is picked.
    await user.click(screen.getByRole("button", { name: "Tags" }));
    await user.click(await screen.findByRole("button", { name: "Release" }));
    await user.type(screen.getByRole("textbox", { name: "search" }), "Finance");
    expect(
      screen
        .getByRole("button", { name: "changeColor" })
        .querySelector("[data-tag-color]"),
    ).toBeNull();
    await chooseTagColor(user, "#6341a2");
    await user.click(screen.getByRole("button", { name: "create" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Finance", pressed: true }),
      ).toBeInTheDocument(),
    );
    expect(createWorkspaceTag).toHaveBeenCalledWith({
      activeOrganizationId: "org-1",
      color: "#6341A2",
      displayName: "Finance",
    });
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Create Task" }));
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceTagIds: ["one", "two"] }),
    );
  });

  it("updates a workspace tag’s color on already selected tags without replacing the selection", async () => {
    const user = userEvent.setup();
    const tag = {
      id: "existing",
      kind: "TAG" as const,
      description: null,
      archived: false,
      vocabularyVersion: 1,
      displayName: "Payroll",
      color: "blue" as const,
    };
    vi.mocked(fetchWorkspaceLabels).mockResolvedValue([tag]);
    vi.mocked(setWorkspaceTagColor).mockResolvedValue({
      ...tag,
      color: "green",
      customColor: "#248F76",
    });
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <TaskForm
          mode="edit"
          labels={baseLabels}
          coworkerOptions={coworkerOptions}
          initialValues={{
            name: "Task",
            description: "A short brief",
            tags: {
              manual: ["design"],
              automatic: ["research"],
              rejected: ["writing"],
            },
            workspaceTags: [{ ...tag, source: "jev" }],
          }}
        />
      </QueryClientProvider>,
    );
    const chip = screen.getByText("Payroll").closest("[data-slot=badge]");
    expect(chip).toHaveAttribute("data-tag-color", "blue");
    const tags = screen.getByRole("region", { name: "Tags" });
    expect(within(tags).getByText("vocabulary.design")).toBeVisible();
    expect(within(tags).getByText("vocabulary.research")).toBeVisible();
    expect(
      within(tags).queryByText("vocabulary.writing"),
    ).not.toBeInTheDocument();
    expect(
      within(tags).queryByRole("img", { name: "appliedByJev" }),
    ).not.toBeInTheDocument();
    expect(within(tags).queryByText("appliedByJev")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "add" }));
    await user.click(
      await screen.findByRole("button", { name: "changeColor" }),
    );
    fireEvent.change(screen.getByRole("slider", { name: "colorBrightness" }), {
      target: { value: "20" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "colorHex" }), {
      target: { value: "#248f" },
    });
    expect(screen.getByRole("button", { name: "applyColor" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(setWorkspaceTagColor).not.toHaveBeenCalled();
    expect(chip).toHaveAttribute("data-tag-color", "blue");
    await chooseTagColor(user, "#248f76");
    await waitFor(() =>
      expect(chip).toHaveAttribute("data-tag-color", "#248F76"),
    );
    expect(setWorkspaceTagColor).toHaveBeenCalledWith({
      activeOrganizationId: "org-1",
      id: "existing",
      color: "#248F76",
    });
    await user.click(
      await screen.findByRole("button", { name: "changeColor" }),
    );
    expect(screen.getByRole("textbox", { name: "colorHex" })).toHaveValue(
      "#248F76",
    );
    vi.mocked(setWorkspaceTagColor).mockResolvedValue({
      ...tag,
      color: null,
      customColor: null,
    });
    await user.click(screen.getByRole("button", { name: "colors.auto" }));
    expect(setWorkspaceTagColor).toHaveBeenCalledTimes(2);
    expect(setWorkspaceTagColor).toHaveBeenLastCalledWith({
      activeOrganizationId: "org-1",
      id: tag.id,
      color: null,
    });
    await waitFor(() =>
      expect(chip).not.toHaveAttribute("data-tag-color", "#248F76"),
    );
    expect(updateTask).not.toHaveBeenCalled();
  });

  it("removes both parts of a merged preset badge without dismissing a same-named custom topic", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    const label = {
      kind: "TAG" as const,
      archived: false,
      description: null,
      vocabularyVersion: 1,
    };
    const preset = {
      ...label,
      id: "preset",
      displayName: "Design",
      taskTopicId: "design" as const,
    };
    const custom = { ...label, id: "custom", displayName: "Research" };
    client.setQueryData(workspaceTagsQueryKey("org-1"), [preset, custom]);
    vi.mocked(updateTask).mockResolvedValue(updateTaskSuccess("t"));
    render(
      <TaskForm
        mode="edit"
        taskId="t"
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{
          name: "Design task",
          description: "Research the latest design",
          tags: { manual: [], automatic: ["design", "research"], rejected: [] },
          workspaceTags: [preset, custom],
        }}
      />,
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    const tags = within(screen.getByRole("region", { name: "Tags" }));
    expect(tags.queryByText("vocabulary.design")).not.toBeInTheDocument();
    expect(tags.getByText("vocabulary.research")).toBeVisible();
    const badge = tags.getByText("Design").closest("[data-slot=badge]");
    if (!(badge instanceof HTMLElement))
      throw new Error("Expected the preset badge");
    await user.click(within(badge).getByRole("button", { name: "remove" }));
    expect(tags.queryByText("vocabulary.design")).not.toBeInTheDocument();
    expect(tags.getByText("Research")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(updateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceTagIds: ["custom"],
        expectedWorkspaceTagIds: ["preset", "custom"],
        dismissedTopicIds: ["design"],
      }),
    );
  });

  it("keeps the newer confirmed tag color when a closed picker’s earlier change fails", async () => {
    const user = userEvent.setup();
    const tag = {
      id: "label",
      displayName: "Payments",
      kind: "TAG" as const,
      archived: false,
      description: null,
      vocabularyVersion: 1,
    };
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    const first =
      Promise.withResolvers<Awaited<ReturnType<typeof setWorkspaceTagColor>>>();
    let saved: string | null = null;
    vi.mocked(fetchWorkspaceLabels).mockImplementation(async () => [
      { ...tag, color: "blue", customColor: saved },
    ]);
    vi.mocked(setWorkspaceTagColor)
      .mockReturnValueOnce(first.promise)
      .mockImplementationOnce(async () => {
        saved = "#248F76";
        return { ...tag, color: "blue", customColor: saved };
      });
    render(
      <TaskForm
        mode="edit"
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{
          name: "Task",
          description: "A short brief",
          workspaceTags: [{ ...tag, color: "blue" }],
        }}
      />,
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    const chip = screen.getByText("Payments").closest("[data-slot=badge]");
    await user.click(screen.getByRole("button", { name: "add" }));
    await chooseTagColor(user, "#D71260");
    await waitFor(() =>
      expect(chip).toHaveAttribute("data-tag-color", "#D71260"),
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "add" }));
    await chooseTagColor(user, "#248F76");
    await waitFor(() =>
      expect(chip).toHaveAttribute("data-tag-color", "#248F76"),
    );
    await act(async () => {
      first.reject(new Error("Write failed"));
    });
    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("colorError"),
    );
    expect(chip).toHaveAttribute("data-tag-color", "#248F76");
  });

  it.each([
    { selectAgain: true, retry: "the user's new tag choice" },
    { selectAgain: false, retry: "only the unsaved description" },
  ])(
    "reloads a conflicting tag selection and saves $retry",
    async ({ selectAgain }) => {
      const user = userEvent.setup();
      const original = {
        id: "original",
        displayName: "Design",
        taskTopicId: "design" as const,
      };
      const concurrent = { id: "later", displayName: "Later" };
      vi.mocked(loadTaskWorkspaceTags).mockResolvedValue({
        tags: { manual: [], automatic: ["design", "research"], rejected: [] },
        workspaceTags: [original, concurrent],
        workspaceTagSuggestions: [],
      });
      vi.mocked(updateTask)
        .mockResolvedValueOnce({
          ok: false,
          error: { kind: "task_workspace_tags_changed" },
        })
        .mockResolvedValueOnce({ ok: true, value: { taskId: "task" } });
      render(
        <TaskForm
          mode="edit"
          taskId="task"
          labels={baseLabels}
          coworkerOptions={coworkerOptions}
          initialValues={{
            name: "Edit task",
            description: "Initial brief",
            workspaceTags: [original],
            tags: { manual: [], automatic: ["design"], rejected: [] },
          }}
        />,
      );
      fireEvent.change(screen.getByTestId("markdown-editor"), {
        target: { value: "New unsaved brief" },
      });
      await user.click(screen.getByRole("button", { name: "remove" }));
      await user.click(screen.getByRole("button", { name: baseLabels.submit }));
      expect(updateTask).toHaveBeenLastCalledWith(
        expect.objectContaining({
          dismissedTopicIds: ["design"],
          expectedWorkspaceTagIds: ["original"],
          workspaceTagIds: [],
        }),
      );
      expect(screen.getByText("Design")).toBeVisible();
      await user.click(screen.getByRole("button", { name: "reloadTags" }));
      expect(screen.getByText("Later")).toBeVisible();
      expect(screen.getByText("vocabulary.research")).toBeVisible();
      if (selectAgain) {
        await user.click(
          within(screen.getByText("Design").parentElement!).getByRole(
            "button",
            {
              name: "remove",
            },
          ),
        );
      }
      await user.click(screen.getByRole("button", { name: baseLabels.submit }));
      const retry = vi.mocked(updateTask).mock.lastCall?.[0];
      expect(retry?.description).toBe("New unsaved brief");
      if (selectAgain) {
        expect(retry).toMatchObject({
          expectedWorkspaceTagIds: ["original", "later"],
          workspaceTagIds: ["later"],
          dismissedTopicIds: ["design"],
        });
      } else {
        expect(retry).not.toHaveProperty("workspaceTagIds");
        expect(retry).not.toHaveProperty("dismissedTopicIds");
      }
    },
  );

  it("omits name on create", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "My task"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledTimes(1);
    expect(createTaskMock.mock.calls[0]?.[0]).not.toHaveProperty("name");
  });

  describe("copy of a Task", () => {
    const bob = mockCoworkerOption({
      id: "user-2",
      slug: "bob@example.com",
      name: "Bob",
      kind: "user",
    });

    function renderCopy(
      initialValues: Record<string, unknown>,
      options = [...coworkerOptions, bob],
    ) {
      const client = new QueryClient({
        defaultOptions: {
          queries: { gcTime: Number.POSITIVE_INFINITY },
          mutations: { gcTime: Number.POSITIVE_INFINITY },
        },
      });
      render(
        <TaskForm
          mode="create"
          showCancel={false}
          labels={baseLabels}
          coworkerOptions={options}
          projectOptions={projectOptions}
          initialValues={{
            copyOfTaskId: "source-task",
            name: "Weekly report",
            description: "Summarise the week",
            visibility: "PUBLIC",
            status: TaskStatus.DRAFT,
            ...initialValues,
          }}
          onSuccess={vi.fn()}
        />,
        {
          wrapper: ({ children }) => (
            <QueryClientProvider client={client}>
              {children}
            </QueryClientProvider>
          ),
        },
      );
    }

    beforeEach(() => {
      vi.mocked(createTask)
        .mockReset()
        .mockResolvedValue(createTaskSuccess("task-2", "Weekly"));
    });

    it("shows inherited topics when an older copy has no workspace tag snapshot", async () => {
      vi.mocked(fetchWorkspaceLabels).mockResolvedValue([]);
      renderCopy({ tags: { manual: [], automatic: ["design"], rejected: [] } });
      const tags = within(screen.getByRole("region", { name: "Tags" }));
      expect(tags.getByText("vocabulary.design")).toBeVisible();
      expect(
        tags.queryByRole("button", { name: "add" }),
      ).not.toBeInTheDocument();
      expect(
        tags.queryByRole("img", { name: "appliedByJev" }),
      ).not.toBeInTheDocument();
      const user = userEvent.setup();
      await user.click(tags.getByRole("button", { name: "remove" }));
      await user.click(screen.getByRole("button", { name: "Create Task" }));
      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          copyOfTaskId: "source-task",
          dismissedTopicIds: ["design"],
        }),
      );
      expect(vi.mocked(createTask).mock.calls[0]?.[0]).not.toHaveProperty(
        "workspaceTagIds",
      );
    });

    it("retains live workspace tags and skips archived tags when editing a copy", async () => {
      const user = userEvent.setup();
      const active = {
        kind: "TAG" as const,
        archived: false,
        vocabularyVersion: 1,
        description: null,
        id: "a",
        displayName: "Current",
      };
      vi.mocked(fetchWorkspaceLabels).mockResolvedValue([
        active,
        { ...active, id: "b", displayName: "Next" },
      ]);
      renderCopy({
        tags: { manual: ["design"], automatic: ["research"], rejected: [] },
        workspaceTags: [
          { ...active, source: "jev" },
          {
            id: "old",
            displayName: "Archived",
            source: "jev",
            taskTopicId: "design",
          },
        ],
      });
      expect(await screen.findByText("Current")).toBeInTheDocument();
      expect(screen.queryByText("Archived")).not.toBeInTheDocument();
      const tags = screen.getByRole("region", { name: "Tags" });
      expect(within(tags).getByText("vocabulary.research")).toBeVisible();
      expect(within(tags).getByText("vocabulary.design")).toBeVisible();
      expect(
        within(tags).queryByRole("img", { name: "appliedByJev" }),
      ).not.toBeInTheDocument();
      expect(within(tags).queryByText("appliedByJev")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "add" }));
      await user.click(await screen.findByRole("button", { name: "Next" }));
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "Create Task" }));
      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceTagIds: ["a", "b"] }),
      );
      expect(vi.mocked(createTask).mock.calls[0]?.[0]).not.toHaveProperty(
        "dismissedWorkspaceTagIds",
      );
    });

    it("creates a reviewed private Draft and drops a project the viewer cannot pick", async () => {
      const user = userEvent.setup();
      renderCopy({
        assigneeId: "coworker-2",
        projectId: "closed-project",
        visibility: "PRIVATE",
      });

      const nameInput = screen.getByLabelText("Task name");
      expect(nameInput).toHaveValue("Weekly report");
      expect(
        screen.getByRole("combobox", { name: "Project" }),
      ).toHaveTextContent("No project");
      await user.clear(nameInput);
      // An empty name would make Core name the copy with a model call.
      expect(
        screen.getByRole("button", { name: "Create Task" }),
      ).toBeDisabled();
      await user.type(nameInput, "Weekly report, March");
      await user.click(screen.getByRole("button", { name: "Create Task" }));

      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          copyOfTaskId: "source-task",
          name: "Weekly report, March",
          description: "Summarise the week",
          assigneeId: "coworker-2",
          assigneeSokoBotId: null,
          assigneeUserId: null,
          projectId: null,
          status: TaskStatus.DRAFT,
          visibility: "PRIVATE",
        }),
      );
      expect(vi.mocked(createTask).mock.calls[0]?.[0]).not.toHaveProperty(
        "runAt",
      );
    });

    it.each([
      {
        kind: "coworker",
        initial: { assigneeId: "gone-coworker" },
        sent: {
          assigneeId: "gone-coworker",
          assigneeSokoBotId: null,
          assigneeUserId: null,
        },
      },
      {
        kind: "Soko Bot",
        initial: { assigneeSokoBotId: "gone-bot" },
        sent: {
          assigneeId: null,
          assigneeSokoBotId: "gone-bot",
          assigneeUserId: null,
        },
      },
      {
        kind: "person",
        initial: { assigneeUserId: "gone-user" },
        sent: {
          assigneeId: null,
          assigneeSokoBotId: null,
          assigneeUserId: "gone-user",
        },
      },
    ])(
      "keeps a missing $kind assignee's kind and shows it as unavailable",
      async ({ initial, sent }) => {
        const user = userEvent.setup();
        renderCopy(initial);

        expect(
          screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
        ).toHaveTextContent("Unavailable assignee");
        await user.click(screen.getByRole("button", { name: "Create Task" }));

        expect(createTask).toHaveBeenCalledWith(
          expect.objectContaining({ ...sent, status: TaskStatus.DRAFT }),
        );
      },
    );

    it.each([
      { pick: "Elena", sent: { assigneeId: "coworker-2" } },
      { pick: "Unassigned", sent: { assigneeId: null } },
    ])(
      "repairs a missing assignee with $pick and stays a Draft",
      async ({ pick, sent }) => {
        const user = userEvent.setup();
        renderCopy({ assigneeSokoBotId: "gone-bot" });

        await user.click(
          screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
        );
        await user.click(screen.getByRole("option", { name: pick }));
        await user.click(screen.getByRole("button", { name: "Create Task" }));

        expect(createTask).toHaveBeenCalledWith(
          expect.objectContaining({
            ...sent,
            assigneeSokoBotId: null,
            assigneeUserId: null,
            status: TaskStatus.DRAFT,
          }),
        );
      },
    );

    it("keeps an unassigned source unassigned and public", async () => {
      const user = userEvent.setup();
      renderCopy({});

      expect(
        screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
      ).toHaveAccessibleName(/: Unassigned$/);
      await user.click(screen.getByRole("button", { name: "Create Task" }));

      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          assigneeId: null,
          assigneeSokoBotId: null,
          assigneeUserId: null,
          status: TaskStatus.DRAFT,
        }),
      );
      expect(vi.mocked(createTask).mock.calls[0]?.[0]).not.toHaveProperty(
        "visibility",
      );
    });

    it("never publishes a private copy by picking another person", async () => {
      const user = userEvent.setup();
      renderCopy({ assigneeId: "coworker-2", visibility: "PRIVATE" });

      expect(
        screen.getByText("Private tasks cannot go to other people."),
      ).toBeInTheDocument();
      await user.click(
        screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
      );
      expect(screen.getByRole("option", { name: "Bob" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await user.click(screen.getByRole("option", { name: "Bob" }));
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "Create Task" }));

      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          assigneeId: "coworker-2",
          assigneeUserId: null,
          visibility: "PRIVATE",
        }),
      );
    });

    it("never publishes a form opened Private, such as a meeting follow-up, by picking another person", async () => {
      const user = userEvent.setup();
      renderCopy({ copyOfTaskId: undefined, visibility: "PRIVATE" });

      expect(
        screen.getByText("Private tasks cannot go to other people."),
      ).toBeInTheDocument();
      await user.click(
        screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
      );
      expect(screen.getByRole("option", { name: "Bob" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await user.click(screen.getByRole("option", { name: "Bob" }));
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "Create Task" }));

      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          assigneeUserId: null,
          visibility: "PRIVATE",
        }),
      );
    });

    it("opens a form opened Private unassigned, never on a teammate listed first", async () => {
      const user = userEvent.setup();
      renderCopy({ copyOfTaskId: undefined, visibility: "PRIVATE" }, [
        bob,
        coworkerOptions[0],
      ]);

      await user.click(screen.getByRole("button", { name: "Create Task" }));

      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          assigneeUserId: null,
          visibility: "PRIVATE",
        }),
      );
    });

    it("assigns another person only after Private is turned off", async () => {
      const user = userEvent.setup();
      renderCopy({ assigneeId: "coworker-2", visibility: "PRIVATE" });

      await user.click(screen.getByLabelText("Private"));
      await user.click(
        screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
      );
      await user.click(screen.getByRole("option", { name: "Bob" }));
      await user.click(screen.getByRole("button", { name: "Create Task" }));

      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({ assigneeUserId: "user-2" }),
      );
      expect(vi.mocked(createTask).mock.calls[0]?.[0]).not.toHaveProperty(
        "visibility",
      );
    });

    it("still asks for Private when a private copy starts with another person", async () => {
      const user = userEvent.setup();
      renderCopy({ assigneeUserId: "user-2", visibility: "PRIVATE" });

      await user.click(screen.getByRole("button", { name: "Create Task" }));

      // Core refuses a private Task for a teammate; it is never sent public.
      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          assigneeUserId: "user-2",
          visibility: "PRIVATE",
        }),
      );
    });

    it("asks for no tag suggestions", async () => {
      vi.useFakeTimers();
      const suggest = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", suggest);
      try {
        renderCopy({ assigneeId: "coworker-2" });
        await act(async () => vi.advanceTimersByTimeAsync(15_000));
        expect(suggest).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
      }
    });
  });

  it("shows the footer status pill defaulting to Draft on create", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.queryByText("Pick status")).not.toBeInTheDocument();
    expect(screen.queryAllByText("Status", { selector: "label" })).toHaveLength(
      0,
    );

    const statusControl = screen.getByRole("combobox", { name: /^Status/ });
    expect(statusControl).toHaveTextContent("Draft");
    expect(
      screen
        .getByTestId("markdown-editor")
        .compareDocumentPosition(statusControl) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      statusControl.compareDocumentPosition(
        screen.getByRole("button", { name: /^Set start time/ }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Save as Draft" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Mark as Ready" }),
    ).not.toBeInTheDocument();
  });

  it("places the status pill before the Run at label in the footer", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await setRunAt(user);

    const statusControl = screen.getByRole("combobox", { name: /^Status/ });
    const runAtLabel = screen.getByText("footer");
    expect(
      statusControl.compareDocumentPosition(runAtLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows status and the editor together from the start", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("markdown-editor")).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: /^Status/ }),
    ).toBeInTheDocument();
  });

  it("defaults status to Ready when selecting a coworker", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    );
    await user.click(screen.getAllByRole("option", { name: /Soko/ })[0]!);

    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Ready",
    );
  });

  it("submits Draft from the dropdown by default on create", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));
    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        status: TaskStatus.DRAFT,
      }),
    );
  });

  it("submits PRIVATE visibility when the private checkbox is checked", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Secret work");
    await user.click(screen.getByLabelText("Private"));
    await user.click(screen.getByRole("button", { name: "Create Task" }));
    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        visibility: "PRIVATE",
        assigneeUserId: null,
      }),
    );
  });

  it("hides the private checkbox when another human is assigned", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={[
          ...coworkerOptions,
          mockCoworkerOption({
            id: "user-2",
            slug: "bob@example.com",
            name: "Bob",
            kind: "user",
          }),
        ]}
        initialValues={{ assigneeUserId: "user-2" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText("Private")).not.toBeInTheDocument();
  });

  it("shows the private checkbox for the current user, a coworker, and a bot", () => {
    const { unmount: unmountSelf } = render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={[
          ...coworkerOptions,
          mockCoworkerOption({
            id: "user-1",
            slug: "me@example.com",
            name: "Me",
            kind: "user",
          }),
        ]}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Private")).toBeInTheDocument();
    unmountSelf();

    const { unmount: unmountCoworker } = render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Private")).toBeInTheDocument();
    unmountCoworker();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={[
          mockCoworkerOption({
            id: "bot-1",
            slug: "soko-bots",
            name: "Ada",
            kind: "sokoBot",
          }),
        ]}
        initialValues={{ assigneeSokoBotId: "bot-1" }}
        onSuccess={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Private")).toBeInTheDocument();
  });

  it("submits Ready when the dropdown is set to Ready", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await selectTaskStatus(user, "Ready");
    await user.click(screen.getByRole("button", { name: "Create Task" }));
    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        status: TaskStatus.READY,
      }),
    );
  });

  it("opens the Run at modal from the footer calendar button", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: /^Set start time/ });
    expect(trigger).toHaveAttribute("aria-pressed", "false");

    await user.click(trigger);

    expect(screen.getByRole("dialog")).toHaveTextContent("title");
    expect(
      screen.getByLabelText("label", { selector: "input" }),
    ).toHaveAttribute("type", "datetime-local");
  });

  it("creates a Queued Task with its Run at", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Ready",
    );

    await setRunAt(user);

    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Queued",
    );
    expect(screen.getByText("footer")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Set start time/ }),
    ).toHaveAttribute("aria-pressed", "true");

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: /Schedule Task/ }));

    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        status: TaskStatus.QUEUED,
        runAt: RUN_AT_ISO,
      }),
    );
  });

  it("clearing the Run at returns the status to Ready and omits it", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await setRunAt(user);
    await user.click(screen.getByRole("button", { name: /^Set start time/ }));
    await user.click(screen.getByRole("button", { name: "clear" }));

    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Ready",
    );
    expect(screen.queryByText("footer")).not.toBeInTheDocument();

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: TaskStatus.READY }),
    );
    expect(createTaskMock.mock.calls[0]?.[0]).not.toHaveProperty("runAt");
  });

  it("explains why scheduling is unavailable without an agent assignee", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={[
          ...coworkerOptions,
          mockCoworkerOption({
            id: "user-1",
            slug: "bob",
            name: "Bob",
            kind: "user",
          }),
        ]}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: /^Set start time/ });
    expect(trigger).toHaveAttribute("aria-disabled", "true");

    await user.hover(trigger);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "requiresAgent",
    );

    trigger.focus();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("clears the Run at when a non-Queued status is picked", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await setRunAt(user);
    await selectTaskStatus(user, "Draft");

    expect(screen.queryByText("footer")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Set start time/ }),
    ).toHaveAttribute("aria-pressed", "false");

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: TaskStatus.DRAFT }),
    );
    expect(createTaskMock.mock.calls[0]?.[0]).not.toHaveProperty("runAt");
  });

  it("offers Queued only once a Run at is set", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: /^Status/ }));
    expect(screen.getByRole("option", { name: /^Queued/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await user.keyboard("{Escape}");
    await setRunAt(user);

    await user.click(screen.getByRole("combobox", { name: /^Status/ }));
    expect(screen.getByRole("option", { name: /^Queued/ })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("disables Queued on edit for an agent Ready task without a Run at", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Daily sync",
          description: "Run the sync",
          assigneeId: "coworker-2",
          status: TaskStatus.READY,
          selectableStatuses: [TaskStatus.QUEUED],
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: /^Status/ }));
    expect(screen.getByRole("option", { name: /Queued/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("disables Queued on edit for a human Ready task even when the list offers it", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={[
          ...coworkerOptions,
          mockCoworkerOption({
            id: "user-1",
            slug: "bob",
            name: "Bob",
            kind: "user",
          }),
        ]}
        taskId="task-1"
        initialValues={{
          name: "Daily sync",
          description: "Run the sync",
          assigneeUserId: "user-1",
          status: TaskStatus.READY,
          selectableStatuses: [TaskStatus.QUEUED],
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: /^Status/ }));
    expect(screen.getByRole("option", { name: /Queued/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("offers only the statuses Core marked selectable on edit", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={{
          ...baseLabels,
          statusLabels: {
            ...baseLabels.statusLabels,
            [TaskStatus.INPUT_REQUIRED]: "Input required",
            [TaskStatus.COMPLETED]: "Completed",
          },
        }}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Daily sync",
          description: "Run the sync",
          assigneeId: "coworker-1",
          status: TaskStatus.READY,
          selectableStatuses: [TaskStatus.DRAFT, TaskStatus.COMPLETED],
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: /^Status/ }));
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Draft1", "Ready2", "Completed3"]);
    expect(
      screen.queryByRole("option", { name: /Input required/ }),
    ).not.toBeInTheDocument();
  });

  it("starts with a Calendar-provided Run at", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2", runAt: RUN_AT_ISO }}
        onSuccess={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: /Schedule Task/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("footer")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Queued",
    );
  });

  it("clears a Calendar-provided Run at permanently when an untouched default becomes a member", () => {
    const bob = mockCoworkerOption({
      id: "user-bob",
      slug: "bob",
      name: "Bob",
      kind: "user",
    });
    const fullOptions = [...coworkerOptions, bob];
    const renderProps = (options: typeof fullOptions) => (
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={options}
        initialValues={{ runAt: RUN_AT_ISO }}
        onSuccess={vi.fn()}
      />
    );

    const { rerender } = render(renderProps(fullOptions));

    expect(
      screen.getByRole("button", { name: /Schedule Task/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("footer")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Queued",
    );

    // Agent lookup briefly degrades to member-only options.
    rerender(renderProps([bob]));
    expect(screen.queryByText("footer")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Draft",
    );

    // Agent options recover: the cleared Run at must not resurrect.
    rerender(renderProps(fullOptions));
    expect(screen.queryByText("footer")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Ready",
    );
    expect(
      screen.getByRole("button", { name: "Create Task" }),
    ).toBeInTheDocument();
  });

  it("names the Task and keeps the input when Core refuses the create", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue({
      ok: false,
      error: { kind: "status_not_selectable" },
    });

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("createError: Write docs"),
    );
    expect(screen.getByTestId("markdown-editor")).toHaveValue("Write docs");
  });

  it("keeps the general save error when the Task was created", async () => {
    const user = userEvent.setup();
    expectConsole("error", "Failed to save task");
    vi.mocked(createTask).mockResolvedValue(
      createTaskSuccess("task-1", "Write docs"),
    );

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onCreated={() => {
          throw new Error("after create");
        }}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith(baseLabels.saveError),
    );
  });

  it("shows a queued celebration with the Run at after creating", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(
      createTaskSuccess("task-scheduled", "Scheduled docs"),
    );

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await setRunAt(user);
    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: /Schedule Task/ }));

    expect(await screen.findByText("Queued")).toBeInTheDocument();
    expect(screen.getByText("Scheduled docs")).toBeInTheDocument();
    expect(screen.getByText("footer")).toBeInTheDocument();
  });

  it("shows human assignees only after clearing a staged Run at", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={[
          ...coworkerOptions,
          mockCoworkerOption({
            id: "user-1",
            slug: "bob",
            name: "Bob",
            kind: "user",
          }),
        ]}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.DRAFT,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await setRunAt(user);
    expect(screen.getByText("footer")).toBeInTheDocument();

    await user.click(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    );
    expect(
      screen.queryByRole("option", { name: "Bob" }),
    ).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^Set start time/ }));
    await user.click(screen.getByRole("button", { name: "clear" }));
    await user.click(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    );
    await user.click(screen.getByRole("option", { name: "Bob" }));
    expect(screen.queryByText("footer")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /^Status/ })).toHaveTextContent(
      "Draft",
    );

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        assigneeUserId: "user-1",
        desiredStatus: TaskStatus.DRAFT,
      }),
    );
    expect(updateTaskMock.mock.calls[0]?.[0]).not.toHaveProperty("runAt");
  });

  it("keeps a prefilled human assignee absent from options on create (SOK-868)", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        assigneeId: null,
        assigneeUserId: "user-1",
      }),
    );
  });

  it("offers Unassigned only after clearing a staged Run at", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.DRAFT,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await setRunAt(user);
    await user.click(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    );
    expect(screen.getByRole("option", { name: "Unassigned" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^Set start time/ }));
    await user.click(screen.getByRole("button", { name: "clear" }));
    await user.click(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    );
    await user.click(screen.getByRole("option", { name: "Unassigned" }));
    expect(screen.queryByText("footer")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        assigneeId: null,
        assigneeUserId: null,
        desiredStatus: TaskStatus.DRAFT,
      }),
    );
    expect(updateTaskMock.mock.calls[0]?.[0]).not.toHaveProperty("runAt");
  });

  it("leaves status out of an edit that never touched it", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.READY,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledTimes(1);
    expect(updateTaskMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "desiredStatus",
    );
  });

  it("leaves status out when a refresh changed it under the open form", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));
    const form = (status: TaskStatus) => (
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status,
        }}
        onSuccess={vi.fn()}
      />
    );

    const { rerender } = render(form(TaskStatus.READY));
    rerender(form(TaskStatus.RUNNING));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledTimes(1);
    expect(updateTaskMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "desiredStatus",
    );
  });

  it("sends a status picked back to the one the form opened with", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));
    const form = (status: TaskStatus, selectableStatuses: TaskStatus[]) => (
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-2",
          status,
          selectableStatuses,
        }}
        onSuccess={vi.fn()}
      />
    );

    const { rerender } = render(form(TaskStatus.DRAFT, [TaskStatus.READY]));
    rerender(form(TaskStatus.READY, [TaskStatus.DRAFT]));
    await selectTaskStatus(user, "Ready");
    await selectTaskStatus(user, "Draft");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ desiredStatus: TaskStatus.DRAFT }),
    );
  });

  it("sends Draft after a Run at is set and cleared again", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));
    const form = (status: TaskStatus) => (
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-2",
          status,
        }}
        onSuccess={vi.fn()}
      />
    );

    const { rerender } = render(form(TaskStatus.DRAFT));
    rerender(form(TaskStatus.READY));
    await setRunAt(user);
    await user.click(screen.getByRole("button", { name: /^Set start time/ }));
    await user.click(screen.getByRole("button", { name: "clear" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ desiredStatus: TaskStatus.DRAFT }),
    );
  });

  it("shows a success state with a go-to-task action after creating in the modal", async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    const onSuccess = vi.fn();
    const onCreateAnother = vi.fn();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onCreated={onCreated}
        onSuccess={onSuccess}
        onCreateAnother={onCreateAnother}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    const goToTask = await screen.findByRole("button", {
      name: baseLabels.goToTask,
    });
    expect(onCreated).toHaveBeenCalledWith("task-1");
    expect(onSuccess).not.toHaveBeenCalled();

    await user.click(goToTask);
    expect(onSuccess).toHaveBeenCalledWith({
      id: "task-1",
      identifier: null,
      name: "Task one",
    });
  });

  it("hides humans and locks Unassigned on tasks with a Run at", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={[
          ...coworkerOptions,
          mockCoworkerOption({
            id: "user-1",
            slug: "bob",
            name: "Bob",
            kind: "user",
          }),
        ]}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.QUEUED,
          runAt: RUN_AT_ISO,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    );

    expect(screen.getByRole("option", { name: "Unassigned" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(
      screen.queryByRole("option", { name: "Bob" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Soko" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("keeps members unavailable for a queued task with member-only options", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={[
          mockCoworkerOption({
            id: "user-1",
            slug: "bob",
            name: "Bob",
            kind: "user",
          }),
        ]}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.QUEUED,
          runAt: RUN_AT_ISO,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    );

    expect(screen.queryByRole("option", { name: "Bob" })).toBeNull();
    expect(screen.getByRole("option", { name: "Unassigned" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it.each([TaskStatus.DRAFT, TaskStatus.READY])(
    "sends a cleared Run at when reassigning a queued task to a human as %s",
    async (desiredStatus) => {
      const user = userEvent.setup();
      const updateTaskMock = vi.mocked(updateTask);
      updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

      render(
        <TaskForm
          mode="edit"
          showCancel={false}
          labels={baseLabels}
          coworkerOptions={[
            ...coworkerOptions,
            mockCoworkerOption({
              id: "user-1",
              slug: "bob",
              name: "Bob",
              kind: "user",
            }),
          ]}
          taskId="task-1"
          initialValues={{
            name: "Task name",
            description: "Initial description",
            assigneeId: "coworker-1",
            status: TaskStatus.QUEUED,
            selectableStatuses: [TaskStatus.READY],
            runAt: RUN_AT_ISO,
          }}
          onSuccess={vi.fn()}
        />,
      );

      await user.click(screen.getByRole("button", { name: /^Set start time/ }));
      await user.click(screen.getByRole("button", { name: "clear" }));
      await user.click(
        screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
      );
      await user.click(screen.getByRole("option", { name: "Bob" }));
      if (desiredStatus === TaskStatus.READY) {
        await selectTaskStatus(user, "Ready");
      }
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(updateTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({
          assigneeUserId: "user-1",
          desiredStatus,
          runAt: null,
        }),
      );
    },
  );

  it("saves the status selected in the edit dropdown", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.DRAFT,
          selectableStatuses: [TaskStatus.READY],
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getAllByText("Soko").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    ).toBeInTheDocument();

    await selectTaskStatus(user, "Ready");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        desiredStatus: TaskStatus.READY,
      }),
    );
  });

  it("queues an edited Task at a newly set Run at", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.DRAFT,
          selectableStatuses: [TaskStatus.READY],
        }}
        onSuccess={vi.fn()}
      />,
    );

    await setRunAt(user);
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        desiredStatus: TaskStatus.QUEUED,
        runAt: RUN_AT_ISO,
      }),
    );
  });

  it("does not resend an unchanged Run at on edit", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.QUEUED,
          runAt: RUN_AT_ISO,
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByText("footer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledTimes(1);
    expect(updateTaskMock.mock.calls[0]?.[0]).not.toHaveProperty("runAt");
    expect(updateTaskMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "desiredStatus",
    );
  });

  it("sends a moved Run at on edit", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.QUEUED,
          runAt: RUN_AT_ISO,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await setRunAt(user, "2030-01-03T10:30");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        desiredStatus: TaskStatus.QUEUED,
        runAt: new Date("2030-01-03T10:30").toISOString(),
      }),
    );
  });

  it("moves a Queued Task back to Draft when its Run at is removed on edit", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.QUEUED,
          selectableStatuses: [TaskStatus.READY],
          runAt: RUN_AT_ISO,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: /^Set start time/ }));
    await user.click(screen.getByRole("button", { name: "clear" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ desiredStatus: TaskStatus.DRAFT }),
    );
    expect(updateTaskMock.mock.calls[0]?.[0]).toHaveProperty("runAt", null);
  });

  it("leaves a queued Task through the status event when Ready is selected", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.QUEUED,
          selectableStatuses: [TaskStatus.READY],
          runAt: RUN_AT_ISO,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await selectTaskStatus(user, "Ready");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ desiredStatus: TaskStatus.READY }),
    );
    expect(updateTaskMock.mock.calls[0]?.[0]).not.toHaveProperty("runAt");
  });

  it("keeps an unassigned task unassigned when saving an unrelated edit", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "",
          assigneeSokoBotId: null,
          assigneeUserId: null,
          status: TaskStatus.READY,
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByText("Unassigned")).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        assigneeId: null,
        assigneeUserId: null,
      }),
    );
  });

  it("does not limit the edit name field length", () => {
    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          status: TaskStatus.DRAFT,
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Task name")).not.toHaveAttribute("maxlength");
  });

  it("selects initialValues.projectId when project options are provided", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ projectId: "project-2", assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByRole("combobox", { name: "Project" })).toHaveTextContent(
      "Beta Project",
    );
  });

  it("shows project avatars and selects project brand context when a branded project is chosen", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ projectId: "project-2", assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    const projectSelect = screen.getByRole("combobox", { name: "Project" });
    expect(
      projectSelect.querySelector('[data-testid="project-avatar"]'),
    ).not.toBeNull();
    expect(screen.getByTestId("context-attachments")).toHaveAttribute(
      "data-brand-source",
      "default",
    );

    await user.click(projectSelect);
    await user.click(screen.getByText("Alpha Project"));

    expect(screen.getByTestId("context-attachments")).toHaveAttribute(
      "data-brand-source",
      "project",
    );
  });

  it("keeps briefing and memory toggles when switching project", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ projectId: "project-1", assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "context-memory" }));
    await user.click(screen.getByRole("button", { name: "context-briefing" }));
    expect(
      screen.getByRole("button", { name: "context-memory" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("button", { name: "context-briefing" }),
    ).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("combobox", { name: "Project" }));
    await user.click(screen.getByText("Beta Project"));

    expect(screen.getByTestId("context-attachments")).toHaveAttribute(
      "data-brand-source",
      "default",
    );
    expect(
      screen.getByRole("button", { name: "context-memory" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("button", { name: "context-briefing" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("uses the created project object for default brand context", async () => {
    const user = userEvent.setup();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Project" }));
    await user.click(screen.getByText("Create project..."));
    await user.click(screen.getByTestId("confirm-inline-create"));

    expect(screen.getByTestId("context-attachments")).toHaveAttribute(
      "data-brand-source",
      "project",
    );
    expect(screen.getByTestId("context-attachments")).toHaveAttribute(
      "data-project",
      "Northstar",
    );
  });

  it("shows default-enabled project context for a project-page prefill", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        defaultProjectId="project-1"
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("context-attachments")).toHaveAttribute(
      "data-brand-source",
      "project",
    );
    expect(
      screen.getByRole("button", { name: "context-brand" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "context-briefing" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "context-memory" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the DESIGN.md attachment field without seeding it into the description", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        initialDesignMdAttachment={{
          label: "DESIGN.md",
          url: "https://blob.example/design.md",
          owner: { type: "organization", name: "Acme Inc", logo: null },
        }}
        onSuccess={vi.fn()}
      />,
    );

    // The description stays exactly what the user sees — the attachment is
    // a separate control now, not text prepended into the editor.
    expect(screen.getByTestId("markdown-editor")).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "context-brand" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("does not touch an existing create description either", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ description: "Write docs", assigneeId: "coworker-2" }}
        initialDesignMdAttachment={{
          label: "DESIGN.md",
          url: "https://blob.example/design.md",
          owner: { type: "organization", name: "Acme Inc", logo: null },
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("markdown-editor")).toHaveValue("Write docs");
  });

  it("attaches the resolved DESIGN.md by default when creating a task", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        initialDesignMdAttachment={{
          label: "DESIGN.md",
          url: "https://blob.example/design.md",
          owner: { type: "organization", name: "Acme Inc", logo: null },
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(
      screen.getByTestId("markdown-editor"),
      "Build landing page",
    );
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledWith({
      description: "Build landing page",
      assigneeId: "coworker-2",
      assigneeSokoBotId: null,
      assigneeUserId: null,
      context: {
        brand: { enabled: true, source: "default", custom: null },
        briefingEnabled: true,
        contextMdEnabled: true,
      },
      status: TaskStatus.READY,
    });
  });

  it("skips the DESIGN.md attachment once its checkbox is unchecked", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        initialDesignMdAttachment={{
          label: "DESIGN.md",
          url: "https://blob.example/design.md",
          owner: { type: "organization", name: "Acme Inc", logo: null },
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "context-brand" }));
    await user.type(
      screen.getByTestId("markdown-editor"),
      "Build landing page",
    );
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledWith({
      description: "Build landing page",
      assigneeId: "coworker-2",
      assigneeSokoBotId: null,
      assigneeUserId: null,
      context: {
        brand: { enabled: false, source: "default", custom: null },
        briefingEnabled: true,
        contextMdEnabled: true,
      },
      status: TaskStatus.READY,
    });
  });

  it("passes a custom DESIGN.md override when branding is swapped", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        initialDesignMdAttachment={{
          label: "DESIGN.md",
          url: "https://blob.example/design.md",
          owner: { type: "organization", name: "Acme Inc", logo: null },
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "set-custom-branding" }),
    );
    await user.type(
      screen.getByTestId("markdown-editor"),
      "Build landing page",
    );
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledWith({
      description: "Build landing page",
      assigneeId: "coworker-2",
      assigneeSokoBotId: null,
      assigneeUserId: null,
      context: {
        brand: {
          enabled: true,
          source: "custom",
          custom: {
            url: "https://blob.example/design-md/adhoc/user-1/hash.md",
          },
        },
        briefingEnabled: true,
        contextMdEnabled: true,
      },
      status: TaskStatus.READY,
    });
  });

  it("shows Context on edit with selection derived from description links", () => {
    const designMdUrl = "https://blob.example/design-md/projects/p1/hash.md";
    const briefingUrl = "https://blob.example/projects/p1/BRIEFING.md";
    const contextMdUrl = "https://blob.example/projects/p1/CONTEXT.md";

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        taskId="task-1"
        initialValues={{
          name: "Launch post",
          description: [
            `[DESIGN.md](${designMdUrl})`,
            `[BRIEFING.md](${briefingUrl})`,
            `[CONTEXT.md](${contextMdUrl})`,
            "",
            "Draft the LinkedIn launch post",
          ].join("\n"),
          assigneeId: "coworker-2",
          projectId: "project-1",
          status: TaskStatus.DRAFT,
        }}
        initialDesignMdAttachment={{
          label: "DESIGN.md",
          url: "https://blob.example/design-md/org/hash.md",
          owner: { type: "organization", name: "Acme Inc", logo: null },
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("context-attachments")).toBeInTheDocument();
    expect(screen.getByTestId("markdown-editor")).toHaveValue(
      "Draft the LinkedIn launch post",
    );
    expect(
      screen.getByRole("button", { name: "context-brand" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "context-briefing" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "context-memory" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps Save enabled for Context-only tasks on edit", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));
    const designMdUrl = "https://blob.example/design-md/projects/p1/hash.md";

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        taskId="task-1"
        initialValues={{
          name: "Launch post",
          description: `[DESIGN.md](${designMdUrl})`,
          assigneeId: "coworker-2",
          projectId: "project-1",
          status: TaskStatus.DRAFT,
        }}
        initialDesignMdAttachment={{
          label: "DESIGN.md",
          url: "https://blob.example/design-md/org/hash.md",
          owner: { type: "organization", name: "Acme Inc", logo: null },
        }}
        onSuccess={vi.fn()}
      />,
    );

    expect(screen.getByTestId("markdown-editor")).toHaveValue("");
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton).toBeEnabled();

    await user.click(saveButton);

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        description: "",
        context: expect.objectContaining({
          brand: expect.objectContaining({ enabled: true }),
        }),
      }),
    );
  });

  it("sends Context selection when saving an edit", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        taskId="task-1"
        initialValues={{
          name: "Launch post",
          description: [
            "[DESIGN.md](https://blob.example/design.md)",
            "",
            "Draft the LinkedIn launch post",
          ].join("\n"),
          assigneeId: "coworker-2",
          projectId: "project-1",
          status: TaskStatus.DRAFT,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "context-brand" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateTaskMock).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "task-1",
          description: "Draft the LinkedIn launch post",
          context: {
            brand: {
              enabled: false,
              source: "project",
              custom: null,
            },
            briefingEnabled: false,
            contextMdEnabled: false,
          },
        }),
      ),
    );
  });

  it("passes projectId when creating a task from the project picker", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ projectId: "project-1", assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        context: {
          brand: { enabled: true, source: "project", custom: null },
          briefingEnabled: true,
          contextMdEnabled: true,
        },
      }),
    );
  });

  it("blocks creation while no project selection was made", async () => {
    const user = userEvent.setup();
    const onCreateTask = vi
      .fn()
      .mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ projectId: undefined, assigneeId: "coworker-2" }}
        onCreateTask={onCreateTask}
        onSuccess={vi.fn()}
      />,
    );

    const projectSelect = screen.getByRole("combobox", { name: "Project" });
    expect(projectSelect).toHaveTextContent(baseLabels.projectLabel);

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(onCreateTask).not.toHaveBeenCalled();
    const error = screen.getByText(baseLabels.projectRequired);
    expect(projectSelect).toHaveAttribute("aria-invalid", "true");
    expect(projectSelect).toHaveAttribute("aria-describedby", error.id);
    expect(projectSelect).toHaveFocus();
  });

  it("creates against an explicitly selected workspace", async () => {
    const user = userEvent.setup();
    const onCreateTask = vi
      .fn()
      .mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ projectId: null, assigneeId: "coworker-2" }}
        onCreateTask={onCreateTask}
        onSuccess={vi.fn()}
      />,
    );

    const projectSelect = screen.getByRole("combobox", { name: "Project" });
    expect(projectSelect).toHaveTextContent(baseLabels.projectNone);

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(onCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: null }),
    );
    expect(projectSelect).not.toHaveAttribute("aria-invalid");
  });

  it("clears the project error once a selection is made", async () => {
    const user = userEvent.setup();
    const onCreateTask = vi
      .fn()
      .mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ projectId: undefined, assigneeId: "coworker-2" }}
        onCreateTask={onCreateTask}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    const projectSelect = screen.getByRole("combobox", { name: "Project" });
    await user.click(projectSelect);
    await user.click(screen.getByText("Alpha Project"));

    expect(
      screen.queryByText(baseLabels.projectRequired),
    ).not.toBeInTheDocument();
    expect(projectSelect).not.toHaveAttribute("aria-invalid");

    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(onCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-1" }),
    );
  });

  it("passes unchecked project-file choices to task creation", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        initialValues={{ projectId: "project-1", assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "context-memory" }));
    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        context: {
          brand: { enabled: true, source: "project", custom: null },
          briefingEnabled: true,
          contextMdEnabled: false,
        },
      }),
    );
  });

  it("passes projectId when updating a task from the project picker", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          projectId: "project-2",
          status: TaskStatus.DRAFT,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        projectId: "project-2",
      }),
    );
  });

  it("passes null when clearing the selected project", async () => {
    const user = userEvent.setup();
    const updateTaskMock = vi.mocked(updateTask);
    updateTaskMock.mockResolvedValue(updateTaskSuccess("task-1"));

    render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        projectOptions={projectOptions}
        taskId="task-1"
        initialValues={{
          name: "Task name",
          description: "Initial description",
          assigneeId: "coworker-1",
          projectId: "project-2",
          status: TaskStatus.DRAFT,
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Project" }));
    await user.click(screen.getByText("No project"));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(updateTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        projectId: null,
      }),
    );
  });

  it("selects the Elena coworker by default on first open", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        onSuccess={vi.fn()}
      />,
    );

    // The create modal defaults to Elena (matched by slug/name), not the first
    // option.
    expect(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    ).toHaveAccessibleName(/: Elena$/);
  });

  it("passes agent mention options to MarkdownEditor", () => {
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        agentNameById={new Map([["agent-1", "Writer Agent"]])}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    expect(markdownEditorPropsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mentions: {
          "agent-1": {
            value: "Writer Agent",
          },
        },
      }),
    );
  });

  it("shows a persistent upload toast with progress for a single attachment", async () => {
    const user = userEvent.setup();
    const file = new File(["report"], "report.pdf", {
      type: "application/pdf",
    });
    let resolveUpload: (() => void) | null = null;

    uploadUserFileDirectMock.mockImplementation(
      (
        _file: File,
        options?: {
          onUploadProgress?: (progress: {
            loaded: number;
            total: number;
            percentage: number;
          }) => void;
        },
      ) =>
        new Promise<{ publicUrl: string }>((resolve) => {
          options?.onUploadProgress?.({
            loaded: 3,
            total: 6,
            percentage: 50,
          });
          resolveUpload = () => {
            options?.onUploadProgress?.({
              loaded: 6,
              total: 6,
              percentage: 100,
            });
            resolve({ publicUrl: "https://blob.example/report.pdf" });
          };
        }),
    );

    const { container } = render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          assigneeId: "coworker-2",
          name: "Task",
          description: "Body",
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.upload(getHiddenFileInput(container), file);

    await waitFor(() => {
      expect(toastCustomMock).toHaveBeenCalled();
    });

    expect(toastCustomMock.mock.calls[0]?.[1]).toMatchObject({
      duration: Infinity,
      dismissible: false,
    });

    renderLatestUploadToast();

    expect(screen.getByText("Uploading report.pdf")).toBeInTheDocument();
    expect(screen.getAllByText("50%")).toHaveLength(2);
    expect(screen.getAllByText("3 B / 6 B")).toHaveLength(2);
    expect(toastDismissMock).not.toHaveBeenCalled();

    await act(async () => {
      resolveUpload?.();
    });

    await waitFor(() => {
      expect(toastDismissMock).toHaveBeenCalledTimes(1);
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("shows a batch upload toast for multiple attachments", async () => {
    const user = userEvent.setup();
    const firstFile = new File(["one"], "first.pdf", {
      type: "application/pdf",
    });
    const secondFile = new File(["two"], "second.pdf", {
      type: "application/pdf",
    });
    Object.defineProperty(firstFile, "size", {
      value: 4,
      configurable: true,
    });
    Object.defineProperty(secondFile, "size", {
      value: 4,
      configurable: true,
    });
    let resolveSecondUpload: (() => void) | null = null;

    uploadUserFileDirectMock
      .mockImplementationOnce(
        async (
          _file: File,
          options?: {
            onUploadProgress?: (progress: {
              loaded: number;
              total: number;
              percentage: number;
            }) => void;
          },
        ) => {
          options?.onUploadProgress?.({
            loaded: 4,
            total: 4,
            percentage: 100,
          });

          return { publicUrl: "https://blob.example/first.pdf" };
        },
      )
      .mockImplementationOnce(
        (
          _file: File,
          options?: {
            onUploadProgress?: (progress: {
              loaded: number;
              total: number;
              percentage: number;
            }) => void;
          },
        ) =>
          new Promise<{ publicUrl: string }>((resolve) => {
            options?.onUploadProgress?.({
              loaded: 2,
              total: 4,
              percentage: 50,
            });
            resolveSecondUpload = () => {
              options?.onUploadProgress?.({
                loaded: 4,
                total: 4,
                percentage: 100,
              });
              resolve({ publicUrl: "https://blob.example/second.pdf" });
            };
          }),
      );

    const { container } = render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          assigneeId: "coworker-2",
          name: "Task",
          description: "Body",
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.upload(getHiddenFileInput(container), [firstFile, secondFile]);

    await waitFor(() => {
      expect(uploadUserFileDirectMock).toHaveBeenCalledTimes(2);
    });

    renderLatestUploadToast();

    expect(screen.getByText("Uploading 2 files")).toBeInTheDocument();
    expect(screen.getByText("6 B / 8 B")).toBeInTheDocument();
    expect(screen.getByText("75%")).toBeInTheDocument();
    expect(screen.getAllByText("50%")).toHaveLength(1);
    expect(screen.getAllByText("100%")).toHaveLength(1);

    await act(async () => {
      resolveSecondUpload?.();
    });

    await waitFor(() => {
      expect(toastDismissMock).toHaveBeenCalledTimes(1);
    });
  });

  it("dismisses the progress toast before showing upload errors", async () => {
    const user = userEvent.setup();
    const file = new File(["broken"], "broken.pdf", {
      type: "application/pdf",
    });

    uploadUserFileDirectMock.mockImplementation(
      async (
        _file: File,
        options?: {
          onUploadProgress?: (progress: {
            loaded: number;
            total: number;
            percentage: number;
          }) => void;
        },
      ) => {
        options?.onUploadProgress?.({
          loaded: 3,
          total: 6,
          percentage: 50,
        });
        throw new Error("Upload broke");
      },
    );

    const { container } = render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          assigneeId: "coworker-2",
          name: "Task",
          description: "Body",
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.upload(getHiddenFileInput(container), file);

    await waitFor(() => {
      expect(toastDismissMock).toHaveBeenCalledTimes(1);
      expect(toastErrorMock).toHaveBeenCalledWith("Upload broke");
    });

    expect(toastDismissMock.mock.invocationCallOrder[0]).toBeLessThan(
      toastErrorMock.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it("shows the custom cancel toast when in-progress uploads abort on unmount", async () => {
    const user = userEvent.setup();
    const file = new File(["report"], "report.pdf", {
      type: "application/pdf",
    });
    let abortSignal: AbortSignal | undefined;

    uploadUserFileDirectMock.mockImplementation(
      (
        _file: File,
        options?: {
          abortSignal?: AbortSignal;
          onUploadProgress?: (progress: {
            loaded: number;
            total: number;
            percentage: number;
          }) => void;
        },
      ) =>
        new Promise<{ publicUrl: string }>((_resolve, reject) => {
          abortSignal = options?.abortSignal;
          options?.onUploadProgress?.({
            loaded: 3,
            total: 6,
            percentage: 50,
          });

          options?.abortSignal?.addEventListener(
            "abort",
            () => {
              reject(new DOMException("Upload canceled.", "AbortError"));
            },
            { once: true },
          );
        }),
    );

    const { container, unmount } = render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          assigneeId: "coworker-2",
          name: "Task",
          description: "Body",
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.upload(getHiddenFileInput(container), file);

    await waitFor(() => {
      expect(uploadUserFileDirectMock).toHaveBeenCalledTimes(1);
      expect(abortSignal).toBeDefined();
    });

    await act(async () => {
      unmount();
    });

    await waitFor(() => {
      expect(abortSignal?.aborted).toBe(true);
      expect(toastDismissMock).toHaveBeenCalledTimes(1);
      expect(toastErrorMock).toHaveBeenCalledWith("Upload canceled.");
    });
  });

  it("uploads create-mode description attachments via user files without creating a task", async () => {
    const user = userEvent.setup();
    const file = new File(["notes"], "DESIGN.md", {
      type: "text/markdown",
    });
    const createTaskMock = vi.mocked(createTask);
    uploadUserFileDirectMock.mockResolvedValue({
      publicUrl: "https://blob.example/users/u1/DESIGN.md",
    });

    const { container } = render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.upload(getHiddenFileInput(container), file);

    await waitFor(() => {
      expect(uploadUserFileDirectMock).toHaveBeenCalledTimes(1);
      expect(toastDismissMock).toHaveBeenCalled();
    });

    expect(uploadUserFileDirectMock).toHaveBeenCalledWith(
      file,
      expect.objectContaining({
        abortSignal: expect.any(AbortSignal),
      }),
    );
    expect(createTaskMock).not.toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("uploads a picked Table for the brief like any attached file", async () => {
    const user = userEvent.setup();
    uploadUserFileDirectMock.mockResolvedValue({
      publicUrl: "https://blob.example/users/u1/Leads.csv",
    });

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    const attach = screen
      .getAllByRole("button", { name: "Upload File" })
      .find((button) => !button.classList.contains("sr-only"));
    await user.click(attach as HTMLElement);
    await user.click(
      await screen.findByRole("menuitem", { name: "fromTable" }),
    );
    await user.click(screen.getByRole("button", { name: "Pick Leads" }));

    await waitFor(() =>
      expect(uploadUserFileDirectMock).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Leads (2026-11-23).csv" }),
        expect.objectContaining({ abortSignal: expect.any(AbortSignal) }),
      ),
    );
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("uploads edit-mode description attachments via user files, not task files", async () => {
    const user = userEvent.setup();
    const file = new File(["notes"], "notes.pdf", {
      type: "application/pdf",
    });
    uploadUserFileDirectMock.mockResolvedValue({
      publicUrl: "https://blob.example/users/u1/notes.pdf",
    });

    const { container } = render(
      <TaskForm
        mode="edit"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        taskId="task-1"
        initialValues={{
          assigneeId: "coworker-2",
          name: "Task",
          description: "Body",
        }}
        onSuccess={vi.fn()}
      />,
    );

    await user.upload(getHiddenFileInput(container), file);

    await waitFor(() => {
      expect(uploadUserFileDirectMock).toHaveBeenCalledTimes(1);
      expect(toastDismissMock).toHaveBeenCalled();
    });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("uses a custom create handler when provided", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    const onCreateTask = vi
      .fn()
      .mockResolvedValue(createTaskSuccess("linked-task-1", "Linked task"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onCreateTask={onCreateTask}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(onCreateTask).toHaveBeenCalledWith({
      description: "Write docs",
      assigneeId: "coworker-2",
      assigneeSokoBotId: null,
      assigneeUserId: null,
      context: {
        brand: { enabled: true, source: "default", custom: null },
        briefingEnabled: true,
        contextMdEnabled: true,
      },
      status: TaskStatus.READY,
    });
    expect(createTaskMock).not.toHaveBeenCalled();
    expect(screen.getByText("Linked task")).toBeInTheDocument();
  });

  it("refuses a Run at that passed while the form was open", async () => {
    const user = userEvent.setup();
    const onCreateTask = vi.fn();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{
          assigneeId: "coworker-2",
          runAt: "2020-01-02T09:00:00.000Z",
        }}
        onCreateTask={onCreateTask}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Schedule Task" }));

    expect(toastErrorMock).toHaveBeenCalledWith("notInFuture");
    expect(onCreateTask).not.toHaveBeenCalled();
  });

  it("names the Task when the create throws", async () => {
    const user = userEvent.setup();
    expectConsole("error", "Failed to save task");
    const onCreateTask = vi.fn().mockRejectedValue(new Error("boom"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onCreateTask={onCreateTask}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("createError: Write docs");
    });
  });

  it("does not create a duplicate task when Ctrl+Enter is pressed on the success step", async () => {
    const user = userEvent.setup();
    const createTaskMock = vi.mocked(createTask);
    createTaskMock.mockResolvedValue(createTaskSuccess("task-1", "Task one"));

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId("markdown-editor"), "Write docs");
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTaskMock).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Bring me to the task" }),
    ).toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });

    expect(createTaskMock).toHaveBeenCalledTimes(1);
  });
});

describe("TaskForm draft tags", () => {
  const suggestTaskTags = vi.fn<typeof fetch>();
  const description =
    "Research the European market and write a detailed launch strategy for our new product";

  function renderComposer(
    onCreateTask?: ComponentProps<typeof TaskForm>["onCreateTask"],
    client?: QueryClient,
  ) {
    render(
      <TaskForm
        mode="create"
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        {...(onCreateTask ? { onCreateTask } : {})}
      />,
      client
        ? {
            wrapper: ({ children }) => (
              <QueryClientProvider client={client}>
                {children}
              </QueryClientProvider>
            ),
          }
        : undefined,
    );
    fireEvent.change(screen.getByTestId("markdown-editor"), {
      target: { value: description },
    });
  }

  it("scores an unchanged draft again after the catalog meaning changes, and keeps its score after a recolor", async () => {
    vi.useFakeTimers();
    try {
      const client = new QueryClient({
        defaultOptions: {
          queries: { gcTime: Number.POSITIVE_INFINITY },
          mutations: { gcTime: Number.POSITIVE_INFINITY },
        },
      });
      const label = {
        id: "label",
        displayName: "Procurement",
        kind: "TAG" as const,
        archived: false,
        description: "Purchasing office supplies",
        vocabularyVersion: 1,
      };
      const catalog = Promise.withResolvers<[typeof label]>();
      vi.mocked(fetchWorkspaceLabels).mockReturnValueOnce(catalog.promise);
      const queryKey = workspaceTagsQueryKey("org-1");
      vi.stubGlobal("fetch", suggestTaskTags);
      suggestTaskTags.mockReset().mockImplementation(async () =>
        Response.json({
          receipt: "receipt",
          tags: [],
          workspaceSuggestions: [{ ...label, autoApply: true }],
        }),
      );
      renderComposer(undefined, client);
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(suggestTaskTags).not.toHaveBeenCalled();
      await act(async () => {
        catalog.resolve([label]);
      });
      await act(async () => vi.advanceTimersByTimeAsync(1));
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      expect(suggestTaskTags).toHaveBeenCalledTimes(1);
      expect(screen.getByText(label.displayName)).toBeVisible();
      client.setQueryData(queryKey, [{ ...label, color: "pink" }]);
      await act(async () => vi.advanceTimersByTimeAsync(11000));
      expect(suggestTaskTags).toHaveBeenCalledTimes(1);
      client.setQueryData(queryKey, [
        {
          ...label,
          description: "Purchasing manufacturing equipment",
          vocabularyVersion: 2,
        },
      ]);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.queryByText(label.displayName)).not.toBeInTheDocument();
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      expect(suggestTaskTags).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("drops a retired draft workspace veto while keeping its built-in topic veto", async () => {
    vi.useFakeTimers();
    try {
      const client = new QueryClient({
        defaultOptions: {
          queries: { gcTime: Number.POSITIVE_INFINITY },
          mutations: { gcTime: Number.POSITIVE_INFINITY },
        },
      });
      const label = {
        id: "preset",
        displayName: "Design",
        taskTopicId: "design",
        kind: "TAG",
        archived: false,
        description: null,
        vocabularyVersion: 1,
      };
      const queryKey = workspaceTagsQueryKey("org-1");
      client.setQueryData(queryKey, [label]);
      vi.stubGlobal("fetch", suggestTaskTags);
      suggestTaskTags.mockReset().mockImplementation(async () =>
        Response.json({
          tags: ["design"],
          receipt: "receipt",
          workspaceSuggestions: [{ ...label, autoApply: true }],
        }),
      );
      const onCreateTask = vi
        .fn()
        .mockResolvedValue(createTaskSuccess("t", "Task"));
      renderComposer(onCreateTask, client);
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      fireEvent.click(screen.getByRole("button", { name: "remove" }));
      client.setQueryData(queryKey, [{ ...label, archived: true }], {
        updatedAt: Date.now() + 1,
      });
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      expect(screen.queryByText("vocabulary.design")).not.toBeInTheDocument();
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Create Task" })),
      );
      expect(onCreateTask.mock.lastCall?.[0]).toMatchObject({
        dismissedTopicIds: ["design"],
      });
      expect(onCreateTask.mock.lastCall?.[0]).not.toHaveProperty(
        "dismissedWorkspaceTagIds",
      );
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("wraps the property row and shows Jev's tags without an attribution line", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", suggestTaskTags);
    try {
      suggestTaskTags.mockReset().mockResolvedValue(
        Response.json({
          tags: ["design"],
          receipt: "receipt",
          workspaceSuggestions: [],
        }),
      );
      renderComposer();
      const row = screen.getByTestId("task-compose-meta-row");
      expect(row).toHaveClass("flex-wrap");
      expect(row).not.toHaveClass("overflow-x-auto");
      // Let the title's first-frame focus land, then type in the details.
      await act(async () => vi.advanceTimersByTimeAsync(50));
      screen.getByTestId("markdown-editor").focus();
      await act(async () => vi.advanceTimersByTimeAsync(1150));
      expect(within(row).getByText("vocabulary.design")).toBeVisible();
      expect(screen.queryByText("appliedByJev")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("img", { name: "appliedByJev" }),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("markdown-editor")).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("keeps Jev workspace matches removable after a punctuation or case edit without sending the old receipt", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", suggestTaskTags);
    try {
      suggestTaskTags.mockReset().mockResolvedValue(
        Response.json({
          tags: [],
          receipt: "old-receipt",
          workspaceSuggestions: [
            { id: "buy", displayName: "Procurement", autoApply: true },
          ],
        }),
      );
      const onCreateTask = vi
        .fn()
        .mockResolvedValue(createTaskSuccess("t", "Task"));
      renderComposer(onCreateTask);
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      for (const value of [`${description}.`, description.toUpperCase()]) {
        fireEvent.change(screen.getByTestId("markdown-editor"), {
          target: { value },
        });
        expect(screen.getByText("Procurement")).toBeVisible();
      }
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(suggestTaskTags).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole("button", { name: "remove" }));
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Create Task" })),
      );
      expect(onCreateTask).toHaveBeenCalledWith(
        expect.objectContaining({
          dismissedWorkspaceTagIds: ["buy"],
        }),
      );
      expect(onCreateTask.mock.calls[0]?.[0]).not.toHaveProperty(
        "tagSuggestionReceipt",
      );
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("adds a moderate workspace suggestion by choice and submits a declined strong match", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", suggestTaskTags);
      suggestTaskTags.mockReset().mockResolvedValue(
        Response.json({
          tags: ["research"],
          receipt: "receipt",
          workspaceSuggestions: [
            {
              id: "high",
              displayName: "Procurement",
              color: "blue",
              autoApply: true,
            },
            {
              id: "maybe",
              displayName: "Vendors",
              color: "orange",
              autoApply: false,
            },
          ],
        }),
      );
      const onCreate = vi
        .fn()
        .mockResolvedValue(createTaskSuccess("t", "Task"));
      renderComposer(onCreate);
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      const tags = within(screen.getByRole("region", { name: "Tags" }));
      const topic = tags
        .getByText("vocabulary.research")
        .closest("[data-slot=badge]");
      const workspace = tags
        .getByText("Procurement")
        .closest("[data-slot=badge]");
      expect(topic?.parentElement).toBe(workspace?.parentElement);
      expect(
        tags.queryByRole("img", { name: "appliedByJev" }),
      ).not.toBeInTheDocument();
      expect(tags.queryByText("appliedByJev")).not.toBeInTheDocument();
      expect(tags.queryByText("autoGeneratedTitle")).not.toBeInTheDocument();
      const offer = tags.getByRole("button", { name: "acceptSuggestion" });
      expect(workspace?.parentElement).not.toContainElement(offer);
      fireEvent.click(offer);
      expect(
        tags.getByText("Vendors").closest("[data-slot=badge]")?.parentElement,
      ).toBe(topic?.parentElement);
      fireEvent.click(
        screen
          .getAllByRole("button", { name: "remove" })
          .find((button) =>
            button
              .closest("[data-slot=badge]")
              ?.textContent?.includes("Procurement"),
          )!,
      );
      fireEvent.click(screen.getByRole("button", { name: "Create Task" }));
      await act(async () => {});
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          tagSuggestionReceipt: "receipt",
          workspaceTagIds: ["maybe"],
          dismissedWorkspaceTagIds: ["high"],
        }),
      );
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  /**
   * Item 3 acceptance, composer side: a Gateway outage, a policy rejection, a
   * timeout or a rate limit must never fail or slow a create, and must never put an
   * error in front of the user. Core tags the task on its next cron tick instead.
   */
  it.each([
    { label: "a hung request", reply: () => new Promise<Response>(() => {}) },
    {
      label: "a 5xx outage",
      reply: async () => Response.json({}, { status: 503 }),
    },
    {
      label: "a policy rejection",
      reply: async () => Response.json({}, { status: 403 }),
    },
    {
      label: "a rate limit",
      reply: async () =>
        Response.json({}, { status: 429, headers: { "Retry-After": "60" } }),
    },
    {
      label: "a dropped connection",
      reply: async () => {
        throw new TypeError("fetch failed");
      },
    },
  ])(
    "creates the task anyway and shows no error through $label",
    async ({ reply }) => {
      vi.useFakeTimers();
      vi.stubGlobal("fetch", suggestTaskTags);
      try {
        vi.mocked(suggestTaskTags).mockReset().mockImplementation(reply);
        vi.mocked(createTask)
          .mockReset()
          .mockResolvedValue(createTaskSuccess("task-1", "Task one"));
        renderComposer();
        await act(async () => vi.advanceTimersByTimeAsync(1200));
        expect(suggestTaskTags).toHaveBeenCalledOnce();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        const submit = screen.getByRole("button", {
          name: "Create Task",
          busy: false,
        });
        expect(submit).toBeEnabled();
        await act(async () => fireEvent.click(submit));
        expect(createTask).toHaveBeenCalledOnce();
        // No receipt, so Core classifies the row inline or on its next cron tick.
        expect(vi.mocked(createTask).mock.calls[0]?.[0]).not.toHaveProperty(
          "tagSuggestionReceipt",
        );
        expect(
          screen.getByRole("button", { name: "Bring me to the task" }),
        ).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
      }
    },
  );

  it("keeps a dismissed suggested topic off a rescored draft and submits its receipt and dismissal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", suggestTaskTags);
    try {
      vi.mocked(suggestTaskTags)
        .mockReset()
        .mockImplementation(async () =>
          Response.json({ tags: ["research"], receipt: "receipt-1" }),
        );
      const onCreateTask = vi
        .fn()
        .mockResolvedValue(createTaskSuccess("task-1", "Task one"));
      renderComposer(onCreateTask);
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      const tags = screen.getByRole("region", { name: "Tags" });
      const topic = within(tags)
        .getByText("vocabulary.research")
        .closest("[data-slot=badge]");
      if (!(topic instanceof HTMLElement))
        throw new Error("Expected the topic badge");
      // Dismissals act directly on each badge and leave the current receipt reusable.
      fireEvent.click(within(topic).getByRole("button", { name: "remove" }));
      fireEvent.change(screen.getByTestId("markdown-editor"), {
        target: { value: `${description} before Friday` },
      });
      await act(async () => vi.advanceTimersByTimeAsync(10000));
      expect(suggestTaskTags).toHaveBeenCalledTimes(2);
      expect(
        within(tags).queryByText("vocabulary.research"),
      ).not.toBeInTheDocument();
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Create Task" })),
      );
      expect(onCreateTask).toHaveBeenCalledWith(
        expect.objectContaining({
          tagSuggestionReceipt: "receipt-1",
          dismissedTopicIds: ["research"],
        }),
      );
      expect(vi.mocked(onCreateTask).mock.calls[0]?.[0]).not.toHaveProperty(
        "tagCorrections",
      );
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("keeps ready tags ticked in the create progress while the request runs", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", suggestTaskTags);
    let finishCreate: (value: ReturnType<typeof createTaskSuccess>) => void =
      () => {};
    try {
      vi.mocked(suggestTaskTags)
        .mockReset()
        .mockResolvedValue(
          Response.json({ tags: ["research"], receipt: "receipt-1" }),
        );
      const onCreateTask = vi.fn(
        () =>
          new Promise<ReturnType<typeof createTaskSuccess>>((resolve) => {
            finishCreate = resolve;
          }),
      );
      renderComposer(onCreateTask);
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Create Task" })),
      );

      expect(onCreateTask).toHaveBeenCalledWith(
        expect.objectContaining({ tagSuggestionReceipt: "receipt-1" }),
      );
      const progress = screen
        .getAllByRole("status")
        .flatMap((status) => within(status).queryAllByRole("listitem"));
      expect(progress.map((item) => item.textContent)).toEqual([
        "naming",
        "tagsReady",
        "saving",
      ]);

      await act(async () =>
        finishCreate(createTaskSuccess("task-1", "Task one")),
      );
      expect(
        screen.getByRole("button", { name: "Bring me to the task" }),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  // Items 4/5: the suggestion request has to start from the wizard's first step,
  // where an offer or a deep-linked prompt has already filled the description.
  it("asks for suggestions for a prefilled brief before anything is typed", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", suggestTaskTags);
    try {
      vi.mocked(suggestTaskTags)
        .mockReset()
        .mockResolvedValue(
          Response.json({ tags: ["research"], receipt: "receipt-1" }),
        );
      render(
        <TaskForm
          mode="create"
          labels={baseLabels}
          coworkerOptions={coworkerOptions}
          initialValues={{ description }}
        />,
      );
      await act(async () => vi.advanceTimersByTimeAsync(1200));
      expect(suggestTaskTags).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("TaskForm composer", () => {
  const withOffers = [
    coworkerOptions[0]!,
    mockCoworkerOption({
      id: "coworker-2",
      slug: "elena",
      name: "Elena",
      offers: [
        {
          title: "Competitive analysis",
          prompt: "Compare my top 3 competitors.",
        },
      ],
    }),
  ];

  beforeEach(() => {
    vi.mocked(createTask)
      .mockReset()
      .mockResolvedValue(createTaskSuccess("task-1", "Task one"));
  });

  it("sends the priority and due date it was given", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ description: "Ship the launch email" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: /^title:/ }));
    await user.click(screen.getByRole("option", { name: "levels.HIGH" }));
    await user.click(screen.getByRole("button", { name: "set" }));
    fireEvent.change(screen.getByLabelText("label", { selector: "input" }), {
      target: { value: "2026-12-04" },
    });
    await user.click(screen.getByRole("button", { name: "save" }));
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "HIGH", dueOn: "2026-12-04" }),
    );
  });

  it("leaves priority and due date out when none was set", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ description: "Ship the launch email" }}
        onSuccess={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Create Task" }));

    const input = vi.mocked(createTask).mock.calls[0]?.[0];
    expect(input).not.toHaveProperty("priority");
    expect(input).not.toHaveProperty("dueOn");
  });

  it("creates a Task from a title alone, sending the title as its brief", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        onSuccess={vi.fn()}
      />,
    );

    const create = screen.getByRole("button", { name: "Create Task" });
    expect(create).toBeDisabled();
    await user.type(screen.getByLabelText("Task name"), "Review the contract");
    await user.click(create);

    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Review the contract",
        description: "Review the contract",
      }),
    );
  });

  it("moves from the title to the description on Enter", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        onSuccess={vi.fn()}
      />,
    );

    await user.type(screen.getByLabelText("Task name"), "One line{Enter}");

    expect(screen.getByLabelText("Task name")).toHaveValue("One line");
    expect(screen.getByTestId("markdown-editor")).toHaveFocus();
  });

  it("starts on the title, or on the brief when a coworker takes the Task", async () => {
    const { unmount } = render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeUserId: "user-1" }}
        onSuccess={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Task name")).toHaveFocus(),
    );
    unmount();

    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        initialValues={{ assigneeId: "coworker-2" }}
        onSuccess={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("markdown-editor")).toHaveFocus(),
    );
  });

  it("fills the title and brief from the assignee's template", async () => {
    const user = userEvent.setup();
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={withOffers}
        onSuccess={vi.fn()}
      />,
    );

    const templates = screen.getByRole("button", { name: "templates" });
    expect(screen.getByTestId("task-compose-meta-row")).not.toContainElement(
      templates,
    );
    await user.click(templates);
    await user.click(
      screen.getByRole("button", { name: /^Competitive analysis/ }),
    );

    expect(screen.getByLabelText("Task name")).toHaveValue(
      "Competitive analysis",
    );
    expect(screen.getByTestId("markdown-editor")).toHaveValue(
      "Compare my top 3 competitors.",
    );
  });

  it("with Create more on, stays open, keeps the properties and clears the text", async () => {
    const user = userEvent.setup();
    const onDirtyChange = vi.fn();
    render(
      <TaskForm
        mode="create"
        showCancel={false}
        labels={baseLabels}
        coworkerOptions={coworkerOptions}
        onSuccess={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    );

    await user.click(screen.getByRole("switch", { name: "createMore" }));
    await user.type(screen.getByLabelText("Task name"), "First of two");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByRole("button", { name: "Create Task" }));

    await waitFor(() =>
      expect(screen.getByLabelText("Task name")).toHaveValue(""),
    );
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(
      screen.getByRole("combobox", { name: /^(Coworker|Assignee)/i }),
    ).toHaveAccessibleName(/: Elena$/);
    expect(screen.queryByText("taskCreatedHint")).not.toBeInTheDocument();
  });
});
