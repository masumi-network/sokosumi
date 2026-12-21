import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { service, notFoundMock, redirectMock } = vi.hoisted(() => ({
  service: {
    isEnabled: vi.fn(),
    list: vi.fn(),
    threads: vi.fn(),
    thread: vi.fn(),
  },
  notFoundMock: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  redirectMock: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT ${path}`);
  }),
}));

vi.mock("next/navigation", () => ({
  notFound: notFoundMock,
  redirect: redirectMock,
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getFormatter: async () => ({ dateTime: () => "when" }),
}));
vi.mock("@/lib/services/mailbox.service", () => ({ mailboxService: service }));

import MailboxPage from "./[id]/page";
import MailboxThreadPage from "./[id]/threads/[threadId]/page";
import MailboxesLayout from "./layout";
import MailboxesPage from "./page";

const MAILBOX = {
  id: "mb-1",
  address: "team@cmo.xyz",
  displayName: "Team",
  access: "read" as const,
};

function thread(id: string, automated = false) {
  return {
    id,
    subject: `Subject ${id}`,
    from: `${id}@example.com`,
    receivedAt: "2026-12-21T10:00:00.000Z",
    emailCount: 2,
    senderCheck: "verified" as const,
    automated,
  };
}

const mailboxProps = (cursor?: string) => ({
  params: Promise.resolve({ id: "mb-1" }),
  searchParams: Promise.resolve({ cursor }),
});

describe("Mailbox pages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.isEnabled.mockResolvedValue(true);
    service.list.mockResolvedValue({ mailboxes: [MAILBOX] });
  });

  it("does not exist while the gate is closed", async () => {
    service.isEnabled.mockResolvedValue(false);
    service.list.mockResolvedValue(null);
    await expect(MailboxesPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("lists the caller's Mailboxes, linking only those it reads", async () => {
    service.list.mockResolvedValue({
      mailboxes: [
        MAILBOX,
        { ...MAILBOX, id: "mb-2", displayName: "Other", access: null },
      ],
    });
    render(await MailboxesPage());
    expect(screen.getByRole("link", { name: /Team/ })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1",
    );
    expect(screen.queryByRole("link", { name: /Other/ })).toBeNull();
    expect(screen.getByText("noAccess")).toBeInTheDocument();
  });

  it("drops a Mailbox Core no longer shows (switch, 403 or 404)", async () => {
    service.threads.mockResolvedValue(null);
    await expect(MailboxPage(mailboxProps())).rejects.toThrow(
      "NEXT_REDIRECT /mailboxes",
    );

    service.threads.mockResolvedValue({ threads: [], nextCursor: null });
    service.list.mockResolvedValue({ mailboxes: [] });
    await expect(MailboxPage(mailboxProps())).rejects.toThrow(
      "NEXT_REDIRECT /mailboxes",
    );
  });

  it("folds automated mail and pages by cursor", async () => {
    service.threads.mockResolvedValue({
      threads: [thread("t1"), thread("t2", true)],
      nextCursor: "next",
    });
    render(await MailboxPage(mailboxProps("c1")));
    expect(service.threads).toHaveBeenCalledWith("mb-1", "c1");
    expect(
      screen.getByRole("link", { name: /Subject t1/ }).closest("details"),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: /Subject t2/ }).closest("details"),
    ).not.toBeNull();
    expect(screen.getByRole("link", { name: "olderThreads" })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1?cursor=next",
    );
  });

  it("shows a thread as plain text, never as markup", async () => {
    service.thread.mockResolvedValue({
      emails: [
        {
          id: "e1",
          direction: "inbound",
          from: "a@example.com",
          replyTo: ["b@example.com"],
          to: ["team@cmo.xyz"],
          cc: [],
          subject: "Hello",
          text: "<img src=x onerror=alert(1)>\nsecond line",
          receivedAt: "2026-12-21T10:00:00.000Z",
          senderCheck: "mismatch",
          guard: null,
        },
      ],
    });
    const { container } = render(
      await MailboxThreadPage({
        params: Promise.resolve({ id: "mb-1", threadId: "th-1" }),
      }),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/onerror=alert/)).toBeInTheDocument();
    expect(screen.getByText("b@example.com")).toBeInTheDocument();
    expect(screen.getByText("senderCheck.mismatch")).toBeInTheDocument();
  });

  it("drops a thread Core no longer shows", async () => {
    service.thread.mockResolvedValue(null);
    await expect(
      MailboxThreadPage({
        params: Promise.resolve({ id: "mb-1", threadId: "th-1" }),
      }),
    ).rejects.toThrow("NEXT_REDIRECT /mailboxes");
  });

  it("keeps Mailbox pages out of session replay", () => {
    const { container } = render(
      <MailboxesLayout>
        <p>mail</p>
      </MailboxesLayout>,
    );
    expect(container.querySelector("[data-sentry-block]")).not.toBeNull();
  });
});
