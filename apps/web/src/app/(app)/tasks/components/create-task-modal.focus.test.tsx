import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  CreateTaskModal,
  CreateTaskModalProvider,
  useCreateTaskModal,
} from "./create-task-modal";

vi.mock("next/navigation", () => ({
  usePathname: () => "/calendar",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () =>
    Object.assign((key: string) => key, {
      raw: (key: string) => key,
      has: () => true,
    }),
}));
vi.mock("@/app/tasks/actions", () => ({
  loadCreateTaskModalData: vi.fn(async () => ({
    agentNameById: {},
    designMdAttachment: null,
    projectOptions: [],
  })),
}));
vi.mock("./task-form", () => ({ TaskForm: () => null }));

/** The real composer window: Radix has no trigger to give focus back to. */
function TeamCellPlus() {
  const { handleOpenWithDefaults } = useCreateTaskModal();
  return (
    <button
      type="button"
      onClick={(event) =>
        handleOpenWithDefaults({
          assigneeUserId: "user-2",
          dueOn: "2030-01-03",
          returnFocus: event.currentTarget,
        })
      }
    >
      New task for Ben
    </button>
  );
}

describe("CreateTaskModal focus", () => {
  it("puts focus back on the Team cell's + when Escape closes New task", async () => {
    const user = userEvent.setup();
    render(
      <CreateTaskModalProvider>
        <TeamCellPlus />
        <CreateTaskModal coworkerOptions={[]} projectOptions={[]} />
      </CreateTaskModalProvider>,
    );
    const plus = screen.getByRole("button", { name: "New task for Ben" });

    plus.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(plus).toHaveFocus();
  });
});
