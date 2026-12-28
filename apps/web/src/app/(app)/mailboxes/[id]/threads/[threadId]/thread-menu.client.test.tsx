import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  markUnread,
  move,
  calls,
  router,
  refreshUnread,
  toastError,
  toastSuccess,
  saveOpenDrafts,
} = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    markUnread: vi.fn(),
    move: vi.fn(),
    router: {
      push: (href: string) => calls.push(`push ${href}`),
      refresh: () => calls.push("refresh"),
    },
    refreshUnread: () => calls.push("counts"),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    saveOpenDrafts: vi.fn(),
  };
});
vi.mock("@/lib/actions/mailbox/action", () => ({
  markMailboxThreadUnreadAction: markUnread,
  moveMailboxThreadAction: move,
}));
vi.mock("@/hooks/effects/use-mailbox-draft-autosave", () => ({
  saveOpenDrafts,
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("sonner", () => ({
  toast: { error: toastError, success: toastSuccess },
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/app/components/sidebar/components/mailbox-unread.client", () => ({
  useRefreshMailboxUnread: () => refreshUnread,
}));

import type { ComponentProps } from "react";
import { ThreadMenu } from "./thread-menu.client";

type Folder = ComponentProps<typeof ThreadMenu>["folder"];

async function openMenu(folder: Folder, canMarkUnread = false) {
  const user = userEvent.setup();
  render(
    <ThreadMenu
      mailboxId="mb-1"
      threadId="th-1"
      folder={folder}
      canMarkUnread={canMarkUnread}
      backHref="/mailboxes/mb-1?view=mine"
    />,
  );
  await user.click(screen.getByRole("button", { name: "more" }));
  await screen.findByRole("menu");
  return user;
}

async function clickMarkUnread() {
  const user = await openMenu(undefined, true);
  await user.click(await screen.findByRole("menuitem", { name: "markUnread" }));
  return user;
}

describe("ThreadMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    saveOpenDrafts.mockResolvedValue(true);
  });

  it("stays on the thread while a typed reply cannot be saved", async () => {
    saveOpenDrafts.mockResolvedValue(false);
    const user = await openMenu(null, true);
    await user.click(screen.getByRole("menuitem", { name: "markUnread" }));
    await waitFor(() =>
      expect(toastError).toHaveBeenLastCalledWith("draftNotSaved"),
    );
    await user.click(screen.getByRole("button", { name: "more" }));
    await user.click(await screen.findByRole("menuitem", { name: "archive" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(2));
    expect(markUnread).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("marks unread, then leaves for the list before it refreshes anything", async () => {
    markUnread.mockResolvedValue({ ok: true, data: { unread: true } });
    await clickMarkUnread();
    await waitFor(() =>
      expect(calls).toEqual([
        "push /mailboxes/mb-1?view=mine",
        "refresh",
        "counts",
      ]),
    );
    expect(markUnread).toHaveBeenCalledExactlyOnceWith({
      mailboxId: "mb-1",
      threadId: "th-1",
    });
  });

  it("asks once, also when the keyboard opens the menu again meanwhile", async () => {
    const answer = Promise.withResolvers<{ ok: boolean }>();
    markUnread.mockReturnValue(answer.promise);
    const user = await clickMarkUnread();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /more/ })).toHaveFocus(),
    );
    await user.keyboard("{Enter}");
    await screen.findByRole("menuitem", { name: "markUnread" });
    await user.keyboard("{Enter}");
    answer.resolve({ ok: true });
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(markUnread).toHaveBeenCalledOnce();
  });

  it.each([
    ["refused", () => Promise.resolve({ ok: false, error: { code: "X" } })],
    ["unreachable", () => Promise.reject(new Error("offline"))],
  ])("stays in the thread and says so when %s", async (_case, answer) => {
    markUnread.mockImplementation(answer);
    await clickMarkUnread();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("failed"));
    expect(calls).toEqual([]);
  });

  it.each<[string, Folder, boolean, string[]]>([
    ["a reader", undefined, true, ["markUnread"]],
    [
      "the inbox",
      null,
      true,
      ["archive", "markUnread", "reportSpam", "delete"],
    ],
    ["the archive", "archive", false, ["moveToInbox", "reportSpam", "delete"]],
    ["spam", "spam", false, ["moveToInbox", "archive", "delete"]],
    ["the trash", "trash", false, ["moveToInbox", "archive", "reportSpam"]],
  ])("offers what fits %s", async (_case, folder, canMarkUnread, items) => {
    await openMenu(folder, canMarkUnread);
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(items);
  });

  it.each<[Folder, string]>([
    [null, "inbox"],
    // Moved by someone else since the page was shown.
    [null, "trash"],
    ["spam", "inbox"],
  ])(
    "archives, leaves for the list, and Undo of a thread shown in %s moves it back to %s",
    async (folder, from) => {
      move.mockResolvedValue({ ok: true, value: { from } });
      const user = await openMenu(folder);
      await user.click(screen.getByRole("menuitem", { name: "archive" }));
      await waitFor(() => expect(toastSuccess).toHaveBeenCalledOnce());
      const thread = { mailboxId: "mb-1", threadId: "th-1" };
      expect(move).toHaveBeenCalledExactlyOnceWith({
        ...thread,
        folder: "archive",
      });
      const left = ["push /mailboxes/mb-1?view=mine", "refresh", "counts"];
      expect(calls).toEqual(left);

      const [message, { action }] = toastSuccess.mock.calls[0] ?? [];
      expect([message, action.label]).toEqual(["Moved.archive", "undo"]);
      await action.onClick();
      expect(move).toHaveBeenLastCalledWith({ ...thread, folder: from });
      expect(calls).toEqual([...left, "refresh", "counts"]);

      move.mockRejectedValue(new Error("offline"));
      await action.onClick();
      expect(toastError).toHaveBeenCalledExactlyOnceWith("moveFailed");
    },
  );

  it.each<[string, Folder, string | null]>([
    ["was there already", "trash", "archive"],
    ["was in a folder Core does not know", "trash", null],
    ["was in a folder Core does not know", null, null],
  ])(
    "says it moved, without Undo, when the thread %s (shown in %s)",
    async (_case, folder, from) => {
      move.mockResolvedValue({ ok: true, value: { from } });
      const user = await openMenu(folder);
      await user.click(screen.getByRole("menuitem", { name: "archive" }));
      await waitFor(() =>
        expect(toastSuccess).toHaveBeenCalledExactlyOnceWith(
          "Moved.archive",
          undefined,
        ),
      );
      expect(calls).toEqual([
        "push /mailboxes/mb-1?view=mine",
        "refresh",
        "counts",
      ]);
    },
  );

  it("deletes only after asking", async () => {
    move.mockResolvedValue({ ok: true, value: { from: "inbox" } });
    const user = await openMenu(null);
    await user.click(screen.getByRole("menuitem", { name: "delete" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "Delete.description",
    );
    await user.click(screen.getByRole("button", { name: "Delete.keep" }));
    expect(move).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "more" })).toHaveFocus();

    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name: "delete" }));
    await user.click(
      await screen.findByRole("button", { name: "Delete.confirm" }),
    );
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(move).toHaveBeenCalledExactlyOnceWith({
      mailboxId: "mb-1",
      threadId: "th-1",
      folder: "trash",
    });
  });

  it("stays in the thread when a move is not confirmed", async () => {
    move.mockResolvedValue({ ok: false, error: { code: "X" } });
    const user = await openMenu("trash");
    await user.click(screen.getByRole("menuitem", { name: "moveToInbox" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("moveFailed"));
    expect(calls).toEqual([]);
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});
