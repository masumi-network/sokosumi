import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

/** Opened from a plain button's handler, like the New Task wizard. */
function OpenedFromCode({
  keepOpener = true,
  focusOnClose,
}: {
  keepOpener?: boolean;
  /** The caller's own destination, focused without `preventDefault`. */
  focusOnClose?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <h2 id="task-list" tabIndex={-1}>
        Tasks
      </h2>
      {keepOpener || !open ? (
        <button type="button" onClick={() => setOpen(true)}>
          Start a task
        </button>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          onCloseAutoFocus={() => {
            if (focusOnClose) document.getElementById(focusOnClose)?.focus();
          }}
        >
          <DialogTitle>New task</DialogTitle>
          <input aria-label="Task name" />
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("DialogContent", () => {
  // Radix returns focus only to a DialogTrigger, so a keyboard user who
  // closed a dialog opened from code landed on <body>.
  it("returns focus to the control that opened it without a trigger", async () => {
    const user = userEvent.setup();
    render(<OpenedFromCode />);
    const opener = screen.getByRole("button", { name: "Start a task" });

    await user.click(opener);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await waitFor(() => expect(opener).toHaveFocus());
  });

  // A flow that removes its opener names where focus goes instead.
  it("keeps the caller's destination when the opener is gone", async () => {
    const user = userEvent.setup();
    render(<OpenedFromCode keepOpener={false} focusOnClose="task-list" />);

    await user.click(screen.getByRole("button", { name: "Start a task" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Tasks" })).toHaveFocus(),
    );
  });

  // Callers that focus their own target without `preventDefault` keep it.
  it("never overrides focus the caller moved on close", async () => {
    const user = userEvent.setup();
    render(<OpenedFromCode focusOnClose="task-list" />);

    await user.click(screen.getByRole("button", { name: "Start a task" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    const heading = screen.getByRole("heading", { name: "Tasks" });
    await waitFor(() => expect(heading).toHaveFocus());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(heading).toHaveFocus();
  });

  // Safari leaves focus where it was when a button is clicked; Radix must
  // still return to its own trigger, not to that earlier element.
  it("keeps Radix's return to a DialogTrigger", async () => {
    render(
      <>
        <input aria-label="Earlier field" />
        <Dialog>
          <DialogTrigger>Open preview</DialogTrigger>
          <DialogContent>
            <DialogTitle>Preview</DialogTitle>
          </DialogContent>
        </Dialog>
      </>,
    );
    screen.getByRole("textbox", { name: "Earlier field" }).focus();
    const trigger = screen.getByRole("button", { name: "Open preview" });

    fireEvent.click(trigger);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
