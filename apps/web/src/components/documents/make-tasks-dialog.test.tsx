import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTask } from "@/lib/actions/task/action";
import messages from "../../../messages/en.json";
import { MakeTasksDialog } from "./make-tasks-dialog";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/actions/task/action", () => ({ createTask: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const todos = [
  { line: 2, text: "Send the deck" },
  { line: 3, text: "Book the room" },
  { line: 5, text: "Draft the budget" },
];

function renderDialog() {
  const onCreated = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <MakeTasksDialog
        open
        onOpenChange={onOpenChange}
        todos={todos}
        documentId="doc-1"
        documentName="Kickoff"
        onCreated={onCreated}
      />
    </NextIntlClientProvider>,
  );
  return { onCreated, onOpenChange };
}

describe("MakeTasksDialog", () => {
  beforeEach(() => vi.mocked(createTask).mockReset());

  it("creates a Draft Task for each ticked to-do and links each one", async () => {
    vi.mocked(createTask).mockImplementation(async (params) => ({
      ok: true,
      value: {
        taskId: `id-${params?.name}`,
        name: params?.name ?? "",
        identifier: null,
      },
    }));
    const { onCreated, onOpenChange } = renderDialog();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Book the room" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Create 2 Draft Tasks" }),
    );

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Send the deck",
        status: "DRAFT",
        description:
          "Send the deck\n\nFrom the document [Kickoff](/documents/doc-1)",
      }),
    );
    expect(onCreated.mock.calls).toEqual([
      [todos[0], "Task", "/tasks/id-Send the deck"],
      [todos[2], "Task", "/tasks/id-Draft the budget"],
    ]);
  });

  it("stops at the first failure and links only the Tasks that exist", async () => {
    vi.mocked(createTask)
      .mockResolvedValueOnce({
        ok: true,
        value: { taskId: "t1", name: "Send the deck", identifier: "SPR-7" },
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { kind: "forbidden" } as never,
      });
    const { onCreated, onOpenChange } = renderDialog();

    await userEvent.click(
      screen.getByRole("button", { name: "Create 3 Draft Tasks" }),
    );

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(onCreated.mock.calls).toEqual([[todos[0], "SPR-7", "/tasks/t1"]]);
  });
});
