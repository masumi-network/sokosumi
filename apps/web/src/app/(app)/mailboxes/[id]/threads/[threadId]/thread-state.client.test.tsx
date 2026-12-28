import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { change, refreshUnread, toastError } = vi.hoisted(() => ({
  change: vi.fn(),
  refreshUnread: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/actions/mailbox/action", () => ({
  changeMailboxThreadAction: change,
}));
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/app/components/sidebar/components/mailbox-unread.client", () => ({
  useRefreshMailboxUnread: () => refreshUnread,
}));
// Radix opens on pointer events this DOM does not have.
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    disabled,
    onValueChange,
    children,
  }: {
    value: string;
    disabled: boolean;
    onValueChange: (value: string) => void;
    children: ReactNode;
  }) => (
    <select
      value={value}
      disabled={disabled}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

import { ThreadState } from "./thread-state.client";

const ANN = { id: "u-ann", name: "Ann", image: null };
const BEA = { id: "u-bea", name: "Bea", image: null };
const props = {
  mailboxId: "mb-1",
  threadId: "th-1",
  assignee: ANN,
  done: false,
  doneThrough: "e2",
  assignees: [ANN, BEA],
};
const thread = { mailboxId: "mb-1", threadId: "th-1" };

describe("ThreadState", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    change.mockResolvedValue({ ok: true, data: { changed: true } });
  });

  it("assigns against the assignee it showed, and unassigns", async () => {
    render(<ThreadState {...props} />);
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: BEA.id } });
    await waitFor(() =>
      expect(change).toHaveBeenLastCalledWith({
        ...thread,
        change: { assigneeUserId: BEA.id, expectedAssigneeUserId: ANN.id },
      }),
    );
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.change(select, { target: { value: "unassigned" } });
    await waitFor(() =>
      expect(change).toHaveBeenLastCalledWith({
        ...thread,
        change: { assigneeUserId: null, expectedAssigneeUserId: ANN.id },
      }),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["mailbox_assignee_changed", "assigneeChanged"],
    [undefined, "failed"],
  ])("goes back to the assignee and says why (%s)", async (kind, message) => {
    change.mockResolvedValue({ ok: false, error: { code: "X", kind } });
    render(<ThreadState {...props} />);
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: BEA.id } });
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(message));
    await waitFor(() => expect(select).toHaveValue(ANN.id));
  });

  it("marks done up to what was shown, reopens, and reads the unread counts again", async () => {
    const view = render(<ThreadState {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "done" }));
    await waitFor(() => expect(refreshUnread).toHaveBeenCalledOnce());
    expect(change).toHaveBeenLastCalledWith({
      ...thread,
      change: { doneThrough: "e2" },
    });
    view.rerender(<ThreadState {...props} done />);
    fireEvent.click(await screen.findByRole("button", { name: "reopen" }));
    await waitFor(() =>
      expect(change).toHaveBeenLastCalledWith({
        ...thread,
        change: { doneThrough: null },
      }),
    );
  });

  it("offers no Done where Core takes none, but still Reopen", () => {
    const view = render(<ThreadState {...props} doneThrough={null} />);
    expect(screen.queryByRole("button")).toBeNull();
    view.rerender(<ThreadState {...props} doneThrough={null} done />);
    expect(screen.getByRole("button", { name: "reopen" })).toBeEnabled();
  });

  it("shows a reader the state without a control", () => {
    render(<ThreadState {...props} done assignees={null} />);
    expect(screen.getByText("Ann")).toBeInTheDocument();
    expect(screen.getByText("isDone")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
