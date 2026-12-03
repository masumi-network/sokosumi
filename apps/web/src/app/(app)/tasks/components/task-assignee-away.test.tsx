import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFormats } from "@/i18n/time-format";
import en from "@/messages/en.json";

const setTaskDueOn = vi.fn();
vi.mock("@/lib/actions/task/action", () => ({
  setTaskDueOn: (input: unknown) => setTaskDueOn(input),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { TaskAssigneeAway } = await import("./task-assignee-away");

function intl(children: ReactNode) {
  return (
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      formats={createFormats()}
      messages={{ App: { Tasks: { Away: en.App.Tasks.Away } } }}
    >
      {children}
    </NextIntlClientProvider>
  );
}

const AWAY = { from: "2026-12-08", to: "2026-12-12" };

beforeEach(() => {
  setTaskDueOn.mockResolvedValue({ ok: true });
});

describe("TaskAssigneeAway", () => {
  it("says until when the leave ends", () => {
    render(intl(<TaskAssigneeAway away={AWAY} />));
    expect(screen.getByText("Away until Dec 12")).toBeInTheDocument();
  });

  it("names the whole stretch when it covers the due date", () => {
    render(intl(<TaskAssigneeAway away={AWAY} overDue variant="row" />));
    // Exact spaces: Node's ICU puts thin spaces in a range and browsers do
    // not, so a formatted range would break hydration.
    expect(
      screen.getByText("Away Dec 8 – Dec 12, including the due date"),
    ).toBeInTheDocument();
  });

  it("names one day when the leave is a single day", () => {
    render(
      intl(
        <TaskAssigneeAway
          away={{ from: "2026-12-12", to: "2026-12-12" }}
          overDue
          variant="row"
        />,
      ),
    );
    expect(
      screen.getByText("Away Dec 12, including the due date"),
    ).toBeInTheDocument();
  });

  it("moves the due date to the day after the leave, with undo", async () => {
    render(
      intl(
        <TaskAssigneeAway
          away={AWAY}
          overDue
          variant="row"
          move={{ taskId: "task-1", dueOn: "2026-12-10" }}
        />,
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Move due date to Dec 13" }),
    );
    await waitFor(() =>
      expect(setTaskDueOn).toHaveBeenCalledWith({
        taskId: "task-1",
        dueOn: "2026-12-13",
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const [message, options] = toast.success.mock.lastCall ?? [];
    expect(message).toBe("Due date moved to Dec 13");
    await act(async () => options.action.onClick());
    expect(setTaskDueOn).toHaveBeenLastCalledWith({
      taskId: "task-1",
      dueOn: "2026-12-10",
    });
  });

  it("offers no move when it only covers today", () => {
    render(
      intl(
        <TaskAssigneeAway
          away={AWAY}
          variant="row"
          move={{ taskId: "task-1", dueOn: "2026-12-20" }}
        />,
      ),
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
