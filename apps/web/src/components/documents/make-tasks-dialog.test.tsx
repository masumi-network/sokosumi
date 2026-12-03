import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTask } from "@/lib/actions/task/action";
import type { DocumentTodo } from "@/lib/documents/document-todos";
import messages from "../../../messages/en.json";
import { MakeTasksDialog } from "./make-tasks-dialog";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/actions/task/action", () => ({ createTask: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const todos = [
  { line: 2, text: "Send the deck" },
  { line: 3, text: "Book the room" },
  { line: 5, text: "Draft the budget" },
];

function created(name: string, identifier: string | null = null) {
  return {
    ok: true as const,
    value: { taskId: `id-${name}`, name, identifier },
  };
}

function renderDialog(
  overrides: {
    isStillOpen?: (todo: DocumentTodo) => boolean;
    persist?: () => Promise<boolean>;
    inOrganization?: boolean;
  } = {},
) {
  const onCreated = vi.fn();
  const onOpenChange = vi.fn();
  const persist = overrides.persist ?? vi.fn(async () => true);
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <MakeTasksDialog
        open
        onOpenChange={onOpenChange}
        todos={todos}
        documentId="doc-1"
        documentName="Kickoff"
        inOrganization={overrides.inOrganization ?? true}
        isStillOpen={overrides.isStillOpen ?? (() => true)}
        onCreated={onCreated}
        persist={persist}
        onCloseFocus={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
  return { onCreated, onOpenChange, persist };
}

describe("MakeTasksDialog", () => {
  beforeEach(() => {
    vi.mocked(createTask).mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.warning).mockReset();
  });

  it("creates a private Draft Task for each ticked to-do and links each one", async () => {
    vi.mocked(createTask).mockImplementation(async (params) =>
      created(params?.name ?? ""),
    );
    const { onCreated, onOpenChange } = renderDialog();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Book the room" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Create 2 Draft Tasks" }),
    );

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(createTask).toHaveBeenCalledTimes(2);
    // Private: the Document may be shared with fewer people than the workspace.
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Send the deck",
        status: "DRAFT",
        visibility: "PRIVATE",
        description:
          "Send the deck\n\nFrom the document [Kickoff](/documents/doc-1)",
      }),
    );
    expect(onCreated.mock.calls).toEqual([
      [todos[0], "Task", "/tasks/id-Send the deck"],
      [todos[2], "Task", "/tasks/id-Draft the budget"],
    ]);
  });

  it("leaves visibility alone in a personal workspace, where Core has no private Tasks", async () => {
    vi.mocked(createTask).mockImplementation(async (params) =>
      created(params?.name ?? ""),
    );
    const { onOpenChange } = renderDialog({ inOrganization: false });

    expect(
      screen.getByText(
        "Each open to-do becomes a Draft Task. Its line in the document gets a link to the Task.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Create 3 Draft Tasks" }),
    );

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(createTask).toHaveBeenCalledTimes(3);
    for (const [params] of vi.mocked(createTask).mock.calls) {
      expect(params).not.toHaveProperty("visibility");
    }
  });

  it("stops at the first failure and links only the Tasks that exist", async () => {
    vi.mocked(createTask)
      .mockResolvedValueOnce(created("Send the deck", "SPR-7"))
      .mockResolvedValueOnce({
        ok: false,
        error: { kind: "forbidden" } as never,
      });
    const { onCreated, onOpenChange, persist } = renderDialog();

    await userEvent.click(
      screen.getByRole("button", { name: "Create 3 Draft Tasks" }),
    );

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(onCreated.mock.calls).toEqual([
      [todos[0], "SPR-7", "/tasks/id-Send the deck"],
    ]);
    // The link to the Task that exists is kept before the dialog closes.
    expect(persist).toHaveBeenCalled();
  });

  it("skips a to-do that got its Task since the dialog opened", async () => {
    vi.mocked(createTask).mockImplementation(async (params) =>
      created(params?.name ?? ""),
    );
    const { onCreated, onOpenChange } = renderDialog({
      isStillOpen: (todo) => todo.text !== "Send the deck",
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Create 3 Draft Tasks" }),
    );

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(createTask).not.toHaveBeenCalledWith(
      expect.objectContaining({ name: "Send the deck" }),
    );
    expect(onCreated).toHaveBeenCalledTimes(2);
  });

  it("saves the linked document before it offers to leave", async () => {
    vi.mocked(createTask).mockImplementation(async (params) =>
      created(params?.name ?? ""),
    );
    let saved!: (ok: boolean) => void;
    const persist = vi.fn(
      () => new Promise<boolean>((resolve) => (saved = resolve)),
    );
    const { onOpenChange } = renderDialog({ persist });

    await userEvent.click(
      screen.getByRole("button", { name: "Create 3 Draft Tasks" }),
    );

    await waitFor(() => expect(persist).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    saved(true);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("offers no way to leave when the linked document is not saved", async () => {
    vi.mocked(createTask).mockImplementation(async (params) =>
      created(params?.name ?? ""),
    );
    const { onOpenChange } = renderDialog({ persist: async () => false });

    await userEvent.click(
      screen.getByRole("button", { name: "Create 3 Draft Tasks" }),
    );

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(
      "3 Draft Tasks created, but the document is not saved yet. Stay on it until it is.",
    );
  });

  it("announces progress and offers no untranslated Close button", async () => {
    let finish!: () => void;
    vi.mocked(createTask).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(created("Send the deck"));
        }),
    );
    renderDialog();

    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Create 3 Draft Tasks" }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Creating 0 of 3…");
    finish();
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Creating 1 of 3…"),
    );
  });
});
