import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { markUnread, calls, router, refreshUnread, toastError } = vi.hoisted(
  () => {
    const calls: string[] = [];
    return {
      calls,
      markUnread: vi.fn(),
      router: {
        push: (href: string) => calls.push(`push ${href}`),
        refresh: () => calls.push("refresh"),
      },
      refreshUnread: () => calls.push("counts"),
      toastError: vi.fn(),
    };
  },
);
vi.mock("@/lib/actions/mailbox/action", () => ({
  markMailboxThreadUnreadAction: markUnread,
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/app/components/sidebar/components/mailbox-unread.client", () => ({
  useRefreshMailboxUnread: () => refreshUnread,
}));

import { ThreadMenu } from "./thread-menu.client";

async function clickMarkUnread() {
  const user = userEvent.setup();
  render(
    <ThreadMenu
      mailboxId="mb-1"
      threadId="th-1"
      backHref="/mailboxes/mb-1?view=mine"
    />,
  );
  await user.click(screen.getByRole("button", { name: "more" }));
  await user.click(await screen.findByRole("menuitem", { name: "markUnread" }));
  return user;
}

describe("ThreadMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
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
});
