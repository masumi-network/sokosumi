import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CoreApiRequestError } from "@/lib/clients/core.browser.client";

const { getMailboxes } = vi.hoisted(() => ({ getMailboxes: vi.fn() }));
vi.mock("@/lib/clients/core.browser.client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  coreClient: { getMailboxes },
}));

import {
  MailboxUnreadProvider,
  useMailboxesWithUnread,
  useRefreshMailboxUnread,
} from "./mailbox-unread.client";

const mailboxes = {
  openable: [
    {
      id: "mb-1",
      displayName: "Support",
      address: "support@mail.test",
      unreadThreadCount: 2,
    },
  ],
  manages: false,
};

function Count() {
  const refresh = useRefreshMailboxUnread();
  const current = useMailboxesWithUnread(mailboxes);
  return (
    <button type="button" onClick={refresh}>
      {current?.openable[0]?.unreadThreadCount}
    </button>
  );
}

function renderCount(openable = mailboxes.openable) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MailboxUnreadProvider
        scope={{ userId: "user-1", organizationId: "org-1" }}
        mailboxes={{ ...mailboxes, openable }}
      >
        <Count />
      </MailboxUnreadProvider>
    </QueryClientProvider>,
  );
}

const answer = (unreadThreadCount: number) => ({
  data: { mailboxes: [{ id: "mb-1", unreadThreadCount }] },
});

beforeEach(() => {
  vi.useFakeTimers();
  getMailboxes.mockReset();
});
afterEach(() => vi.useRealTimers());

it("starts from the page's counts and picks up new mail on its own", async () => {
  getMailboxes.mockResolvedValue(answer(3));
  renderCount();
  expect(screen.getByRole("button")).toHaveTextContent("2");
  expect(getMailboxes).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(60_010));
  expect(screen.getByRole("button")).toHaveTextContent("3");
});

it("asks again after the reader read a thread", async () => {
  getMailboxes.mockResolvedValue(answer(1));
  renderCount();
  fireEvent.click(screen.getByRole("button"));
  await act(() => vi.advanceTimersByTimeAsync(10));
  expect(screen.getByRole("button")).toHaveTextContent("1");
});

it("clears the counts once the reader can open no Mailbox, and keeps them on an error", async () => {
  getMailboxes.mockRejectedValueOnce(new Error("offline"));
  renderCount();
  await act(() => vi.advanceTimersByTimeAsync(60_010));
  expect(screen.getByRole("button")).toHaveTextContent("2");
  getMailboxes.mockRejectedValue(
    new CoreApiRequestError("none", { status: 404 }),
  );
  await act(() => vi.advanceTimersByTimeAsync(60_010));
  expect(screen.getByRole("button")).toHaveTextContent("0");
});

it("never asks for someone who can open none", async () => {
  renderCount([]);
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  expect(getMailboxes).not.toHaveBeenCalled();
});
