import { expectConsole } from "@sokosumi/utils/test-console";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  type ComponentProps,
  type ReactNode,
  Suspense,
  startTransition,
  use,
  useState,
} from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const { getMailboxes } = vi.hoisted(() => ({ getMailboxes: vi.fn() }));
vi.mock("@/lib/clients/core.browser.client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  coreClient: { getMailboxes },
}));
const {
  service,
  notFoundMock,
  redirectMock,
  refreshMock,
  pushMock,
  selectedSegment,
} = vi.hoisted(() => ({
  pushMock: vi.fn<(href: string) => void>(),
  selectedSegment: vi.fn<() => string | null>(() => null),
  refreshMock: vi.fn(),
  service: {
    isEnabled: vi.fn(),
    list: vi.fn(),
    threads: vi.fn(),
    drafts: vi.fn(),
    draft: vi.fn(),
    search: vi.fn(),
    thread: vi.fn(),
    members: vi.fn(),
    assignees: vi.fn(),
  },
  notFoundMock: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  redirectMock: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT ${path}`);
  }),
}));

vi.mock("next/form", () => ({
  default: (props: ComponentProps<"form">) => <form {...props} />,
}));
vi.mock("next/navigation", () => ({
  notFound: notFoundMock,
  unstable_rethrow: () => {},
  redirect: redirectMock,
  useRouter: () => ({ refresh: refreshMock, push: pushMock }),
  usePathname: () => "/mailboxes/mb-1/threads/t2",
  useSelectedLayoutSegment: () => selectedSegment(),
}));
vi.mock("@/i18n/client-message-boundary", () => ({
  ClientMessageBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getActiveOrganizationId: async () => "org-1",
    getOrganizationMembers: async () => [],
  },
}));
vi.mock("./[id]/members/mailbox-roster.client", () => ({
  MailboxRoster: () => <p>roster</p>,
}));
vi.mock("./[id]/new-mail-alerts.client", () => ({
  NewMailAlerts: ({ enabled }: { enabled: boolean }) => (
    <p>{`alerts ${enabled}`}</p>
  ),
}));
vi.mock("./[id]/members/mailbox-sharing.client", () => ({
  MailboxSharing: () => <p>sharing</p>,
}));
vi.mock("./[id]/threads/[threadId]/mailbox-reply.client", () => ({
  MailboxReply: ({
    email,
    forwardFiles,
    listedIds,
  }: {
    email: { emailId: string };
    forwardFiles?: { filename: string }[];
    listedIds: string[];
  }) => (
    <li>
      <p data-testid="reply" data-listed={listedIds.join()}>
        {`reply ${email.emailId}`}
      </p>
      {forwardFiles ? (
        <p>{`forward ${email.emailId}: ${forwardFiles.map((file) => file.filename)}`}</p>
      ) : null}
    </li>
  ),
}));
vi.mock("./[id]/threads/[threadId]/internal-note.client", () => ({
  NoteForm: () => <li>note form</li>,
  DeleteNote: ({ noteId }: { noteId: string }) => <p>{`delete ${noteId}`}</p>,
}));
vi.mock("./[id]/threads/[threadId]/mailbox-email-body.client", () => ({
  MailboxEmailBody: ({ children }: { children: ReactNode }) => (
    <div data-testid="formattable">{children}</div>
  ),
}));
vi.mock("./[id]/threads/[threadId]/message-teammate.client", () => ({
  MessageTeammate: ({ userId, name }: { userId: string; name: string }) => (
    <button type="button">{`${name} ${userId}`}</button>
  ),
}));
vi.mock("./[id]/threads/[threadId]/thread-state.client", () => ({
  ThreadState: (props: object) => (
    <p data-testid="state">{JSON.stringify(props)}</p>
  ),
}));
vi.mock("./[id]/threads/[threadId]/thread-menu.client", () => ({
  ThreadMenu: ({
    backHref,
    folder,
  }: {
    backHref: string;
    folder?: string | null;
  }) => (
    <p>
      menu {backHref} {String(folder)}
    </p>
  ),
}));
vi.mock("./[id]/threads/[threadId]/mark-thread-read.client", () => ({
  MarkThreadRead: ({ through }: { through: string }) => <p>read {through}</p>,
}));
vi.mock("./[id]/new/mailbox-compose.client", () => ({
  MailboxCompose: ({
    from,
    saved,
  }: {
    from: string;
    saved?: { id: string } | string;
  }) => (
    <>
      <p>compose {from}</p>
      <p>saved {typeof saved === "object" ? saved.id : String(saved)}</p>
    </>
  ),
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getFormatter: async () => ({ dateTime: () => "when" }),
}));
// An async Server Component, which this renderer cannot draw.
vi.mock("./[id]/compose-pause", () => ({
  ComposePause: ({ pause }: { pause: { reason: string } }) => (
    <p>paused: {pause.reason}</p>
  ),
}));
vi.mock("@/lib/auth/auth.server", () => ({
  getSession: async () => ({ user: { id: "u1" } }),
}));
vi.mock("@/lib/services/mailbox.service", () => ({ mailboxService: service }));

import { MailboxUnreadProvider } from "@/app/components/sidebar/components/mailbox-unread.client";
import { CoreApiRequestError } from "@/lib/clients/core.browser.client";
import MailboxListDefault from "./[id]/@list/default";
import MailboxListPage from "./[id]/@list/page";
import MailboxLayout from "./[id]/layout";
import { MailboxSearchForm } from "./[id]/mailbox-search-form.client";
import MailboxMembersPage from "./[id]/members/page";
import NewMailboxEmailPage from "./[id]/new/page";
import { generateMetadata as mailboxMetadata } from "./[id]/page";
import { ThreadList } from "./[id]/thread-list";
import MailboxThreadPage, {
  generateMetadata as threadMetadata,
} from "./[id]/threads/[threadId]/page";
import MailboxesLayout from "./layout";
import MailboxesPage, { generateMetadata as listMetadata } from "./page";
import {
  RETURN_REFRESH_THROTTLE_MS,
  RefreshOnFocus,
} from "./refresh-on-focus.client";

/** A right-to-left override that, unisolated, reorders the text after it. */
const RLO = "\u202E";

const MAILBOX = {
  id: "mb-1",
  address: "team@cmo.xyz",
  displayName: "Team",
  access: "read" as const,
  sharedWithEveryone: false,
  canCompose: false,
};

function thread(id: string, caution = false) {
  return {
    id,
    subject: `Subject ${id}`,
    from: `${id}@example.com`,
    to: ["team@cmo.xyz"],
    receivedAt: "2026-12-21T10:00:00.000Z",
    emailCount: 2,
    caution,
  };
}

const threadProps = (cursor?: string, list?: string) => ({
  params: Promise.resolve({ id: "mb-1", threadId: "th-1" }),
  searchParams: Promise.resolve({ cursor, list }),
});

const mailboxProps = (
  cursor?: string,
  folder?: string,
  view?: string,
  words?: string,
) => ({
  params: Promise.resolve({ id: "mb-1" }),
  searchParams: Promise.resolve({ cursor, folder, view, words }),
});

/** This renderer cannot draw the async list the page returns. */
const MailboxPage = async (props: ReturnType<typeof mailboxProps>) =>
  ThreadList((await MailboxListPage(props)).props);

const newProps = {
  params: Promise.resolve({ id: "mb-1" }),
  searchParams: Promise.resolve({}),
};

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
        {
          ...MAILBOX,
          id: "mb-2",
          displayName: "Other",
          address: "other@mail.test",
          access: null,
        },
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

  it("offers writing and Sent only to those who may write", async () => {
    service.threads.mockResolvedValue({ threads: [], nextCursor: null });
    const { unmount } = render(await MailboxPage(mailboxProps()));
    expect(screen.queryByRole("link", { name: "newEmail" })).toBeNull();
    expect(screen.queryByRole("link", { name: "sent" })).toBeNull();
    unmount();
    await expect(NewMailboxEmailPage(newProps)).rejects.toThrow(
      "NEXT_REDIRECT /mailboxes/mb-1",
    );

    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, canCompose: true }],
    });
    service.threads.mockResolvedValue({
      threads: [{ ...thread("th-1"), to: ["ann@example.com"] }],
      nextCursor: "c2",
    });
    render(await MailboxPage(mailboxProps(undefined, "sent")));
    expect(service.threads).toHaveBeenLastCalledWith("mb-1", "sent", undefined);
    expect(screen.getByRole("link", { name: "newEmail" })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1/new",
    );
    expect(screen.getByRole("link", { name: "sent" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText("toRecipient")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "olderThreads" })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1?folder=sent&cursor=c2",
    );
    render(await NewMailboxEmailPage(newProps));
    expect(screen.getByText("compose Team <team@cmo.xyz>")).toBeInTheDocument();
  });

  it("offers new-mail alerts to every reader, and none on a Core without them", async () => {
    service.threads.mockResolvedValue({ threads: [], nextCursor: null });
    const { unmount } = render(await MailboxPage(mailboxProps()));
    expect(screen.queryByText(/^alerts/)).toBeNull();
    unmount();
    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, newMailAlerts: false }],
    });
    render(await MailboxPage(mailboxProps()));
    expect(screen.getByText("alerts false")).toBeInTheDocument();
  });

  it("lists the drafts, each opening where it is written", async () => {
    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, canCompose: true }],
    });
    const draft = {
      id: "d1",
      emailId: null,
      threadId: null,
      revision: 1,
      editor: { id: "u2", name: "Bob" },
      savedAt: "2026-12-25T10:00:00.000Z",
      to: ["ann@example.com"],
      subject: "Offer",
      snippet: "Dear Ann",
    };
    service.drafts.mockResolvedValue({
      drafts: [
        draft,
        { ...draft, id: "d2", threadId: "th 9", emailId: "e1", subject: "Re" },
      ],
      hasMore: true,
    });
    render(await MailboxPage(mailboxProps(undefined, "drafts")));
    expect(service.threads).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "drafts" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const offer = screen.getByRole("link", { name: /Offer/ });
    expect(offer).toHaveAttribute("href", "/mailboxes/mb-1/new?draft=d1");
    expect(offer).toHaveTextContent("Draft.label · Bob");
    expect(screen.getByRole("link", { name: /Re Dear/ })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1/threads/th%209?list=folder%3Ddrafts",
    );
    expect(screen.getByText("draftsMore")).toBeInTheDocument();
  });

  it("opens a new email's draft, and says when it is gone or a reply", async () => {
    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, canCompose: true }],
    });
    const show = async () => {
      const { unmount } = render(
        await NewMailboxEmailPage({
          ...newProps,
          searchParams: Promise.resolve({ draft: "d1" }),
        }),
      );
      const text = screen.getByText(/^saved /).textContent;
      unmount();
      return text;
    };
    service.draft.mockResolvedValueOnce({ id: "d1", emailId: null });
    await expect(show()).resolves.toBe("saved d1");
    service.draft.mockResolvedValueOnce({ id: "d1", emailId: "e1" });
    await expect(show()).resolves.toBe("saved gone");
    service.draft.mockRejectedValueOnce(
      new CoreApiRequestError("gone", { status: 404 }),
    );
    await expect(show()).resolves.toBe("saved gone");
    service.draft.mockRejectedValueOnce(
      new CoreApiRequestError("down", { status: 503 }),
    );
    await expect(show()).resolves.toBe("saved failed");
  });

  it("names who writes a draft on the thread's row", async () => {
    service.threads.mockResolvedValue({
      threads: [
        {
          ...thread("th-1"),
          draft: { editor: { id: "u2", name: "Bob" } },
        },
      ],
      nextCursor: null,
    });
    render(await MailboxPage(mailboxProps()));
    expect(screen.getByRole("link", { name: /th-1/ })).toHaveTextContent(
      "Draft.label · Bob",
    );
  });

  it("shows Mine only to those who may reply, and each tab's own empty text", async () => {
    service.threads.mockResolvedValue({ threads: [], nextCursor: null });
    const reader = render(
      await MailboxPage(mailboxProps(undefined, undefined, "done")),
    );
    expect(service.threads).toHaveBeenLastCalledWith("mb-1", "done", undefined);
    expect(screen.queryByRole("link", { name: "mine" })).toBeNull();
    expect(screen.getByRole("link", { name: "done" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText("doneEmpty")).toBeInTheDocument();
    reader.unmount();

    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, access: "reply" }],
    });
    // Core stopped looking before it found one.
    service.threads.mockResolvedValue({ threads: [], nextCursor: "c2" });
    render(await MailboxPage(mailboxProps("c1", undefined, "mine")));
    expect(screen.getByText("viewShort")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "olderThreads" })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1?view=mine&cursor=c2",
    );
    expect(screen.getByRole("link", { name: "newestThreads" })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1?view=mine",
    );
  });

  it.each(["archive", "spam", "trash"])(
    "shows %s to everyone, from the folders menu",
    async (folder) => {
      service.threads.mockResolvedValue({ threads: [], nextCursor: null });
      render(await MailboxPage(mailboxProps(undefined, folder)));
      expect(service.threads).toHaveBeenLastCalledWith(
        "mb-1",
        folder,
        undefined,
      );
      expect(screen.getByText(`${folder}Empty`)).toBeInTheDocument();
      expect(document.querySelector("nav [aria-current]")).toBeNull();
      const button = screen.getByRole("button", { name: `folders: ${folder}` });
      fireEvent.keyDown(button, { key: "Enter" });
      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.getAttribute("href"))).toEqual([
        "/mailboxes/mb-1?folder=archive",
        "/mailboxes/mb-1?folder=spam",
        "/mailboxes/mb-1?folder=trash",
      ]);
      expect(screen.getByRole("menuitem", { name: folder })).toHaveAttribute(
        "aria-current",
        "page",
      );
    },
  );

  it("shows the assignee, done outside the Done tab, and which thread is open", async () => {
    const assignee = { id: "u-1", name: "Bea", image: null };
    service.threads.mockResolvedValue({
      threads: [
        { ...thread("t1"), assignee: null, done: false },
        { ...thread("t2"), assignee, done: true },
      ],
      nextCursor: null,
    });
    const mine = render(
      await MailboxPage(mailboxProps(undefined, undefined, "mine")),
    );
    const open = screen.getByRole("link", { name: /Subject t2/ });
    expect(open).toHaveTextContent("Thread.isDone");
    expect(open).toHaveTextContent("assignedTo");
    expect(open).toHaveAttribute("aria-current", "page");
    const other = screen.getByRole("link", { name: /Subject t1/ });
    expect(other).not.toHaveTextContent(/isDone|assignedTo/);
    expect(other).not.toHaveAttribute("aria-current");
    mine.unmount();
    render(await MailboxPage(mailboxProps(undefined, undefined, "done")));
    expect(screen.queryByText("Thread.isDone")).toBeNull();
  });

  it("puts the inbox beside a page opened by its address, without holding it back", async () => {
    const slot = await MailboxListDefault({
      params: Promise.resolve({ id: "mb-1" }),
    });
    expect(slot.type).toBe(Suspense);
    expect(slot.props.children).toMatchObject({
      type: ThreadList,
      props: { mailboxId: "mb-1", view: "open", beside: true },
    });
  });

  it("leaves a caller without access to the page beside the list", async () => {
    service.list.mockResolvedValue({ mailboxes: [] });
    service.threads.mockResolvedValue(null);
    await expect(
      ThreadList({ mailboxId: "mb-1", view: "open", beside: true }),
    ).resolves.toBeNull();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it.each([
    ["the inbox", [], ""],
    ["Mine", [undefined, undefined, "mine"], "view=mine"],
    ["Done", [undefined, undefined, "done"], "view=done"],
    ["an older page of Sent", ["c1", "sent"], "folder=sent&cursor=c1"],
    ["an older page of the trash", ["c1", "trash"], "folder=trash&cursor=c1"],
    [
      "an older page of a search",
      ["c1", undefined, undefined, "Q&A plan"],
      "words=Q%26A+plan&cursor=c1",
    ],
  ] as const)(
    "leads from a thread back to %s it was opened from",
    async (_, [cursor, folder, view, words], list) => {
      service.list.mockResolvedValue({
        mailboxes: [{ ...MAILBOX, access: "reply", canCompose: true }],
      });
      const listed = { threads: [thread("th-1")], nextCursor: null };
      service.threads.mockResolvedValue(listed);
      service.search.mockResolvedValue(listed);
      const opened = render(
        await MailboxPage(mailboxProps(cursor, folder, view, words)),
      );
      const href = screen
        .getByRole("link", { name: /Subject th-1/ })
        .getAttribute("href");
      const url = new URL(href ?? "", "https://app.test");
      expect(url.pathname).toBe("/mailboxes/mb-1/threads/th-1");
      opened.unmount();

      service.thread.mockResolvedValue({ emails: [], nextCursor: "e1" });
      render(
        await MailboxThreadPage(
          threadProps(undefined, url.searchParams.get("list") ?? undefined),
        ),
      );
      expect(
        screen.getByRole("link", { name: "backToThreads" }),
      ).toHaveAttribute("href", `/mailboxes/mb-1${list && `?${list}`}`);
      // Paging the thread keeps the way back.
      const newer = screen
        .getByRole("link", { name: "newerEmails" })
        .getAttribute("href");
      expect(
        new URL(newer ?? "", "https://app.test").searchParams.get("list") ?? "",
      ).toBe(list);
    },
  );

  describe("search", () => {
    const search = (words?: string, cursor?: string) =>
      MailboxPage(mailboxProps(cursor, undefined, undefined, words));
    const field = () => screen.getByRole("searchbox", { name: "search" });

    it("finds in the whole Mailbox, in no tab, and pages on", async () => {
      service.search.mockResolvedValue({
        threads: [{ ...thread("t1"), done: true }],
        nextCursor: "c2",
      });
      render(await search("  offer ", "c1"));
      expect(service.search).toHaveBeenCalledWith("mb-1", "offer", "c1");
      expect(service.threads).not.toHaveBeenCalled();
      expect(field()).toHaveValue("offer");
      expect(screen.getByRole("link", { name: "done" })).not.toHaveAttribute(
        "aria-current",
      );
      expect(
        screen.getByRole("link", { name: /Subject t1/ }),
      ).toHaveTextContent("Thread.isDone");
      expect(
        screen.getByRole("link", { name: "olderThreads" }),
      ).toHaveAttribute("href", "/mailboxes/mb-1?words=offer&cursor=c2");
      expect(
        screen.getByRole("link", { name: "newestThreads" }),
      ).toHaveAttribute("href", "/mailboxes/mb-1?words=offer");
    });

    it.each([
      ["nothing found", { threads: [], nextCursor: null }, "searchEmpty"],
      ["words Core refuses", "refused", "searchRefused"],
    ])("says so for %s and keeps the words", async (_, found, text) => {
      service.search.mockResolvedValue(found);
      render(await search("offer"));
      expect(screen.getByRole("status")).toHaveTextContent(text);
      expect(field()).toHaveValue("offer");
    });

    it("shows the Inbox for an empty search", async () => {
      service.threads.mockResolvedValue({ threads: [], nextCursor: null });
      render(await search("  "));
      expect(service.threads).toHaveBeenCalledWith("mb-1", "open", undefined);
      expect(service.search).not.toHaveBeenCalled();
    });

    describe("field", () => {
      /** Like Next's router: a push shows its page once ready, a later one replaces it. */
      function Router() {
        const [page, setPage] = useState<string | Promise<string>>("");
        go = (next) => startTransition(() => setPage(next));
        return (
          <MailboxSearchForm
            mailboxId="mb-1"
            label="search"
            search={typeof page === "string" ? page : use(page)}
          />
        );
      }
      let go: (page: string | Promise<string>) => void;
      let arrive: (search: string) => void;
      const type = (value: string) =>
        act(async () => {
          fireEvent.change(field(), { target: { value } });
        });
      const enter = () =>
        act(async () => {
          fireEvent.submit(screen.getByRole("search"));
        });

      beforeEach(() => {
        pushMock.mockReset();
        pushMock.mockImplementation(() => {
          go(
            new Promise((resolve) => {
              arrive = resolve;
            }),
          );
        });
        render(<Router />);
      });

      it("is busy from Enter until the result, keeps later typing, and empties with a tab", async () => {
        expect(screen.getByRole("search")).toHaveAttribute(
          "action",
          "/mailboxes/mb-1",
        );
        expect(field()).toHaveAttribute("name", "words");
        await type("offer ");
        expect(field()).not.toHaveAttribute("aria-busy");
        await enter();
        expect(pushMock).toHaveBeenCalledWith("/mailboxes/mb-1?words=offer");
        expect(field()).toHaveAttribute("aria-busy", "true");
        await type("offer 2");
        await act(async () => arrive("offer"));
        expect(field()).not.toHaveAttribute("aria-busy");
        expect(field()).toHaveValue("offer 2");
        await act(async () => go(""));
        expect(field()).toHaveValue("");
      });

      it("is neither busy nor filled when a tab is opened before the result", async () => {
        await type("offer");
        await enter();
        expect(field()).toHaveAttribute("aria-busy", "true");
        await act(async () => go(Promise.resolve("")));
        expect(field()).not.toHaveAttribute("aria-busy");
        expect(field()).toHaveValue("");
      });
    });
  });

  it("shows one pane at a time without room, and hides the list beside members at any width", async () => {
    const show = async (segment: string | null) => {
      selectedSegment.mockReturnValue(segment);
      const view = render(
        await MailboxLayout({
          list: <p>list</p>,
          children: <p>content</p>,
          params: Promise.resolve({ id: "mb-1" }),
        }),
      );
      const hidden = ["list", "content"].filter((text) =>
        screen.queryByText(text)?.parentElement?.classList.contains("hidden"),
      );
      const isBeside = screen
        .getByText("list")
        .parentElement?.classList.contains("@4xl/mail:flex");
      view.unmount();
      return { hidden, isBeside };
    };
    onTestFinished(() => void selectedSegment.mockReturnValue(null));
    expect(await show(null)).toEqual({ hidden: ["content"], isBeside: false });
    expect(await show("threads")).toEqual({ hidden: ["list"], isBeside: true });
    expect(await show("members")).toEqual({
      hidden: ["list"],
      isBeside: false,
    });
  });

  it("hands the thread's state on, and shows none a Core does not send", async () => {
    const page = { emails: [], unlisted: [], nextCursor: null };
    service.thread.mockResolvedValue(page);
    const { unmount } = render(await MailboxThreadPage(threadProps()));
    expect(screen.queryByTestId("state")).toBeNull();
    expect(screen.queryByText(/^menu /)).toBeNull();
    unmount();
    const state = { assignee: null, done: false, doneThrough: "e1" };
    service.thread.mockResolvedValue({
      ...page,
      ...state,
      folder: null,
      canMarkUnread: true,
    });
    service.assignees.mockResolvedValue([]);
    render(await MailboxThreadPage(threadProps()));
    expect(JSON.parse(screen.getByTestId("state").textContent ?? "")).toEqual({
      ...state,
      mailboxId: "mb-1",
      threadId: "th-1",
      assignees: [],
    });
    // Someone who only reads may not move it.
    expect(
      screen.getByText("menu /mailboxes/mb-1 undefined"),
    ).toBeInTheDocument();
  });

  it.each([
    ["the inbox", null, true],
    ["the archive", "archive", true],
    ["spam", "spam", false],
    ["the trash", "trash", false],
  ])("a thread in %s: menu, notice and replies", async (_, folder, answers) => {
    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, access: "reply", canCompose: true }],
    });
    service.thread.mockResolvedValue({
      emails: [
        {
          id: "e1",
          direction: "inbound",
          from: "a@example.com",
          replyTo: [],
          to: [],
          cc: [],
          subject: "Hello",
          text: "Hi",
          receivedAt: "2026-12-21T10:00:00.000Z",
          guard: null,
          forwardFiles: [],
        },
      ],
      notes: [],
      folder,
      canMarkUnread: false,
      nextCursor: null,
    });
    render(await MailboxThreadPage(threadProps()));
    expect(
      screen.getByText(`menu /mailboxes/mb-1 ${folder}`),
    ).toBeInTheDocument();
    const shown = answers ? 1 : 0;
    expect(screen.queryAllByText("reply e1")).toHaveLength(shown);
    expect(screen.queryAllByText("note form")).toHaveLength(shown);
    expect(
      screen.queryAllByRole("button", { name: /reply|forward|note/i }).length >
        0,
    ).toBe(answers);
    expect(screen.queryAllByRole("status").map((el) => el.textContent)).toEqual(
      answers ? [] : [`FolderNotice.${folder}FolderNotice.${folder}Hint`],
    );
  });

  it("says why new emails are paused and still opens the form", async () => {
    service.threads.mockResolvedValue({ threads: [], nextCursor: null });
    service.list.mockResolvedValue({
      mailboxes: [
        {
          ...MAILBOX,
          canCompose: true,
          composePause: { reason: "bounced", until: new Date() },
        },
      ],
    });
    const { unmount } = render(await MailboxPage(mailboxProps()));
    expect(screen.getByText("paused: bounced")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "newEmail" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "sent" })).toBeInTheDocument();
    unmount();
    render(await NewMailboxEmailPage(newProps));
    expect(screen.getByText("paused: bounced")).toBeInTheDocument();
    expect(screen.getByText(/^compose /)).toBeInTheDocument();
  });

  it("keeps the tabs and search when the list cannot be read", async () => {
    service.threads.mockRejectedValue(new Error("busy"));
    // React reports what the boundary caught.
    expectConsole("error", "");
    render(await MailboxPage(mailboxProps()));
    expect(screen.getByRole("link", { name: "done" })).toBeInTheDocument();
    expect(screen.getByRole("search")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Error.retrying");
    expect(screen.queryByText("threadsEmpty")).toBeNull();
  });

  it("says the inbox was deleted in Resend instead of an empty list", async () => {
    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, canCompose: true }],
    });
    service.threads.mockResolvedValue({
      threads: [],
      nextCursor: null,
      inboxDeleted: true,
    });
    render(await MailboxPage(mailboxProps()));
    expect(screen.getByRole("status")).toHaveTextContent("inboxDeleted");
    expect(screen.getByText("team@cmo.xyz")).toBeInTheDocument();
    expect(screen.queryByText("threadsEmpty")).toBeNull();
    // Nothing can be written from it, and Sent is gone with it.
    expect(screen.queryByRole("link", { name: "newEmail" })).toBeNull();
    expect(screen.queryByRole("link", { name: "sent" })).toBeNull();
  });

  it("links managers, and only them, to each Mailbox's members", async () => {
    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, access: null }],
      cap: 3,
      count: 1,
    });
    const { unmount } = render(await MailboxesPage());
    expect(
      screen.getByRole("link", { name: "manageMembersOf" }),
    ).toHaveAttribute("href", "/mailboxes/mb-1/members");
    unmount();

    service.list.mockResolvedValue({ mailboxes: [MAILBOX] });
    render(await MailboxesPage());
    expect(screen.queryByRole("link", { name: "manageMembersOf" })).toBeNull();
  });

  it("shows the roster to managers and sends anyone else back to the list", async () => {
    const props = { params: Promise.resolve({ id: "mb-1" }) };
    service.members.mockResolvedValue([]);
    const { unmount } = render(await MailboxMembersPage(props));
    expect(screen.getByText("roster")).toBeInTheDocument();
    unmount();

    // Shared with everyone: only the switch, since the roster decides nothing.
    service.list.mockResolvedValueOnce({
      mailboxes: [{ ...MAILBOX, sharedWithEveryone: true }],
    });
    const shared = render(await MailboxMembersPage(props));
    expect(screen.getByText("sharing")).toBeInTheDocument();
    expect(screen.queryByText("roster")).toBeNull();
    shared.unmount();

    service.members.mockResolvedValue(null);
    await expect(MailboxMembersPage(props)).rejects.toThrow(
      "NEXT_REDIRECT /mailboxes",
    );
    service.list.mockResolvedValue(null);
    await expect(MailboxMembersPage(props)).rejects.toThrow("NEXT_NOT_FOUND");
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

  it("answers 404 without a hop through the list while the gate is closed", async () => {
    service.isEnabled.mockResolvedValue(false);
    service.list.mockResolvedValue(null);
    service.threads.mockResolvedValue(null);
    service.thread.mockResolvedValue(null);
    await expect(MailboxPage(mailboxProps())).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(MailboxThreadPage(threadProps())).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("titles every page with the static title, never mail content", async () => {
    for (const metadata of [listMetadata, mailboxMetadata, threadMetadata]) {
      await expect(metadata()).resolves.toEqual({ title: "title" });
    }
  });

  it("counts unread threads on the Mailboxes the reader can open", async () => {
    service.list.mockResolvedValue({
      mailboxes: [
        { ...MAILBOX, unreadThreadCount: 4 },
        {
          ...MAILBOX,
          id: "mb-2",
          displayName: "Quiet",
          address: "quiet@mail.test",
          unreadThreadCount: 0,
        },
        {
          ...MAILBOX,
          id: "mb-3",
          displayName: "Other",
          address: "other@mail.test",
          access: null,
          unreadThreadCount: null,
        },
      ],
    });
    render(await MailboxesPage());
    expect(screen.getByRole("row", { name: /Team/ })).toHaveTextContent("4");
    expect(screen.getAllByText(/unreadMailThreads/)).toHaveLength(1);
  });

  it.each([
    [
      "the count the navigation polled",
      () =>
        getMailboxes.mockResolvedValue({
          data: { mailboxes: [{ id: "mb-1", unreadThreadCount: 7 }] },
        }),
      "7",
    ],
    [
      "no count once the reader lost their last Mailbox",
      () =>
        getMailboxes.mockRejectedValue(
          new CoreApiRequestError("none", { status: 404 }),
        ),
      null,
    ],
  ])("shows %s, not what the page was sent", async (_case, answer, shown) => {
    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, unreadThreadCount: 1 }],
    });
    answer();
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const page = await MailboxesPage();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MailboxUnreadProvider
          scope={{ userId: "user-1", organizationId: "org-1" }}
          mailboxes={{
            openable: [
              {
                id: "mb-1",
                displayName: "Team",
                address: "team@mail.test",
                unreadThreadCount: 1,
              },
            ],
            manages: false,
          }}
        >
          {page}
        </MailboxUnreadProvider>
      </QueryClientProvider>,
    );
    const row = screen.getByRole("row", { name: /Team/ });
    expect(row).toHaveTextContent("1");
    await act(() => vi.advanceTimersByTimeAsync(60_010));
    if (shown) expect(row).toHaveTextContent(shown);
    else expect(row).not.toHaveTextContent(/unreadMailThreads/);
  });

  it("draws an unread thread bold, and says so", async () => {
    service.threads.mockResolvedValue({
      threads: [
        { ...thread("t1"), unread: true },
        { ...thread("t2"), unread: false },
      ],
      nextCursor: null,
    });
    render(await MailboxPage(mailboxProps()));
    const unread = screen.getByRole("link", { name: /^unread, / });
    expect(unread).toHaveAttribute("href", "/mailboxes/mb-1/threads/t1");
    expect(unread).toHaveClass("font-semibold");
    expect(screen.getByRole("link", { name: /Subject t2/ })).not.toHaveClass(
      "font-semibold",
    );
  });

  it("marks a thread read only when it has unread mail", async () => {
    const unread = {
      emails: [],
      unlisted: [],
      nextCursor: null,
      unreadThrough: new Date("2026-12-21T10:00:00.000Z"),
    };
    service.thread.mockResolvedValue(unread);
    const { unmount } = render(await MailboxThreadPage(threadProps()));
    expect(
      screen.getByText("read 2026-12-21T10:00:00.000Z"),
    ).toBeInTheDocument();
    unmount();

    service.thread.mockResolvedValue({ ...unread, unreadThrough: null });
    render(await MailboxThreadPage(threadProps()));
    expect(screen.queryByText(/^read /)).toBeNull();
  });

  it("isolates mail text in the list so a bidi override cannot spoof it", async () => {
    service.threads.mockResolvedValue({
      threads: [
        {
          ...thread("t1"),
          from: `${RLO}evil@example.com`,
          subject: `${RLO}Hi`,
        },
      ],
      nextCursor: null,
    });
    render(await MailboxPage(mailboxProps()));
    expect(screen.getByText(`${RLO}evil@example.com`).tagName).toBe("BDI");
    expect(screen.getByText(`${RLO}Hi`).tagName).toBe("BDI");
    expect(screen.getByText("Team").tagName).toBe("BDI");
  });

  it("marks no sender in the list, flags caution and pages by cursor", async () => {
    service.threads.mockResolvedValue({
      threads: [thread("t1"), thread("t2", true)],
      nextCursor: "next",
    });
    render(await MailboxPage(mailboxProps("c1")));
    expect(service.threads).toHaveBeenCalledWith("mb-1", "open", "c1");
    expect(screen.queryByText(/^senderCheck\./)).toBeNull();
    expect(screen.getAllByText("caution")).toHaveLength(1);
    expect(screen.getByRole("link", { name: /Subject t2/ })).toHaveTextContent(
      "caution",
    );
    expect(
      screen.getByRole("navigation", { name: "pagination" }),
    ).toBeInTheDocument();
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
          from: `${RLO}a@example.com`,
          replyTo: [`${RLO}b@example.com`],
          to: ["team@cmo.xyz"],
          cc: [],
          subject: `${RLO}Hello`,
          text: "<img src=x onerror=alert(1)>\nsecond line",
          receivedAt: "2026-12-21T10:00:00.000Z",
          guard: null,
          sentByName: null,
          truncated: true,
        },
      ],
      nextCursor: null,
    });
    const { container } = render(await MailboxThreadPage(threadProps()));
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/onerror=alert/)).toBeInTheDocument();
    // Each mail field is isolated: <bdi> per field, dir="auto" on the body.
    for (const text of [
      `${RLO}a@example.com`,
      `${RLO}b@example.com`,
      `${RLO}Hello`,
    ])
      expect(screen.getByText(text).tagName).toBe("BDI");
    expect(screen.getByText(/onerror=alert/)).toHaveAttribute("dir", "auto");
    expect(screen.queryByText(/senderCheck|verified/i)).toBeNull();
    expect(screen.getByText("truncated")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "newerEmails" })).toBeNull();
  });

  it("offers the formatted version only where there is one, and lists the files", async () => {
    const email = {
      direction: "inbound",
      from: "a@example.com",
      replyTo: [],
      to: [],
      cc: [],
      subject: "Hello",
      receivedAt: "2026-12-21T10:00:00.000Z",
      guard: null,
      sentByName: null,
      truncated: false,
    };
    service.thread.mockResolvedValue({
      emails: [
        {
          ...email,
          id: "e1",
          text: "with html",
          hasHtml: true,
          attachments: [
            {
              id: "a1",
              filename: `${RLO}offer.pdf`,
              size: 2048,
              contentType: "application/pdf",
            },
          ],
          attachmentsLeftOut: ["setup.exe", "setup.exe"],
        },
        {
          ...email,
          id: "e2",
          text: "text only",
          hasHtml: false,
          attachments: [],
          attachmentsLeftOut: [],
        },
      ],
      nextCursor: null,
    });
    render(await MailboxThreadPage(threadProps()));
    expect(screen.getAllByTestId("formattable")).toHaveLength(1);
    expect(screen.getByTestId("formattable")).toHaveTextContent("with html");
    expect(screen.getByText("text only")).toBeInTheDocument();
    const file = screen.getByRole("link", { name: /offer\.pdf/ });
    expect(file).toHaveAttribute(
      "href",
      "/api/mailboxes/mb-1/threads/th-1/emails/e1/attachments/a1",
    );
    expect(file).toHaveAttribute("download");
    expect(screen.getByText(`${RLO}offer.pdf`).tagName).toBe("BDI");
    expect(screen.getAllByRole("list", { name: "attachments" })).toHaveLength(
      1,
    );
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    for (const name of screen.getAllByText("setup.exe"))
      expect(name.tagName).toBe("BDI");
    expect(screen.queryByRole("link", { name: /setup/ })).toBeNull();
  });

  describe("a thread of several emails", () => {
    const email = (id: string, rest: Record<string, unknown> = {}) => ({
      id,
      direction: "inbound",
      from: `${id}@example.com`,
      replyTo: [],
      to: ["team@cmo.xyz"],
      cc: [],
      subject: "Hello",
      text: `Text ${id}`,
      receivedAt: "2026-12-21T10:00:00.000Z",
      guard: null,
      sentByName: null,
      truncated: false,
      unread: false,
      ...rest,
    });
    const show = async (
      emails: unknown[],
      nextCursor: string | null = null,
    ) => {
      service.thread.mockResolvedValue({ emails, unlisted: [], nextCursor });
      return render(await MailboxThreadPage(threadProps()));
    };
    const scrolledTo = vi.fn();
    beforeEach(() => {
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolledTo(this.textContent);
      };
      scrolledTo.mockClear();
    });

    it("folds no email and opens at the first unread", async () => {
      await show([
        email("e1"),
        email("e2", { direction: "outbound" }),
        email("e3", { unread: true }),
        email("e4", { unread: true }),
      ]);
      expect(screen.queryByLabelText("showQuoted")).toBeNull();
      for (const id of ["e1", "e2", "e3", "e4"])
        expect(screen.getByText(`Text ${id}`)).toBeVisible();
      expect(scrolledTo).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("Text e3"),
      );
      expect(document.activeElement).toHaveTextContent(
        /^receivedfrom e3@example\.comwhen$/,
      );
    });

    it("opens a read thread at its last email", async () => {
      await show([email("e1"), email("e2"), email("e3")]);
      expect(scrolledTo).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("Text e3"),
      );
    });

    it("does not move what is on screen once it is marked read", async () => {
      const view = await show([email("e1"), email("e2", { unread: true })]);
      service.thread.mockResolvedValue({
        emails: [email("e1"), email("e2")],
        unlisted: [],
        nextCursor: null,
      });
      view.rerender(await MailboxThreadPage(threadProps()));
      expect(scrolledTo).toHaveBeenCalledOnce();
    });

    it("does not move or take the focus when mail arrives later, even into a one-email thread", async () => {
      for (const first of [[email("e1")], [email("e1"), email("e2")]]) {
        const view = await show(first);
        (document.activeElement as HTMLElement).blur();
        scrolledTo.mockClear();
        service.thread.mockResolvedValue({
          emails: [...first, email("e9", { unread: true })],
          unlisted: [],
          nextCursor: null,
        });
        view.rerender(await MailboxThreadPage(threadProps()));
        expect(screen.getByText("Text e9")).toBeInTheDocument();
        expect(scrolledTo).not.toHaveBeenCalled();
        expect(document.body).toHaveFocus();
        view.unmount();
      }
    });

    it("shows a reply address that differs from the sender", async () => {
      await show([email("e1", { replyTo: ["other@evil.test"] })]);
      expect(screen.getByText("other@evil.test")).toBeVisible();
    });

    it("folds only the quote that ends a reply, and marks one it cannot match", async () => {
      const first = "Could you send us the offer for forty chairs by Friday?";
      await show([
        email("e1", { text: first }),
        email("e2", { text: `Here it is.\n> ${first}` }),
        email("e3", { text: `> ${first}\nThe answer below.` }),
        email("e4", { text: `Hi\n> ${first.replace("forty", "fifty")}` }),
      ]);
      const [matched, changed, ...others] = screen
        .getAllByLabelText("showQuoted")
        .map((node) => node.closest("details"));
      expect(others).toHaveLength(0);
      expect(matched).not.toHaveAttribute("open");
      expect(matched).toHaveTextContent(first);
      expect(matched).not.toHaveTextContent(">");
      expect(matched).not.toHaveTextContent("quotedUnchecked");
      expect(changed).toHaveTextContent("quotedUnchecked");
      expect(changed).toHaveTextContent("fifty chairs");
      expect(
        screen
          .getByText(/The answer below\./, { selector: "p" })
          .closest("details"),
      ).toBeNull();
    });

    it("says whose each email is and who of us wrote it", async () => {
      const ours = { direction: "outbound" };
      await show([
        email("e1"),
        email("e2", { ...ours, sentByName: "Bea", sentByUserId: "u-bea" }),
        email("e3", { ...ours, sentByName: "Gone", sentByUserId: null }),
        // A Core deployed before this page sends no id.
        email("e4", { ...ours, sentByName: "Old" }),
        email("e5", ours),
      ]);
      const items = screen.getAllByRole("listitem").slice(0, 5);
      expect(
        items.map(
          (item) => item.querySelector("[tabindex] > div")?.textContent,
        ),
      ).toEqual([
        "receivedfrom e1@example.comwhen",
        "sentByUsBea u-beaasMailbox · team@cmo.xyzwhen",
        "sentByUsGoneasMailbox · team@cmo.xyzwhen",
        "sentByUsOldasMailbox · team@cmo.xyzwhen",
        "sentByUsauthorUnknownasMailbox · team@cmo.xyzwhen",
      ]);
      expect(screen.getAllByRole("button")).toHaveLength(1);
    });

    it("calls files that went out attached, not missing", async () => {
      await show([
        email("e1", { attachmentsLeftOut: ["setup.exe"] }),
        email("e2", {
          direction: "outbound",
          attachmentsLeftOut: ["offer.pdf"],
        }),
      ]);
      expect(screen.getByText("setup.exe").closest("p")).toHaveTextContent(
        "attachmentsLeftOut setup.exe",
      );
      expect(screen.getByText("offer.pdf").closest("p")).toHaveTextContent(
        "attached offer.pdf",
      );
    });

    it("shows a sender's name before the address, never instead of it", async () => {
      await show([email("e1", { from: '"Ann Lee" <ann@example.com>' })]);
      expect(screen.getByText("Ann Lee")).toBeVisible();
      expect(screen.getByText("ann@example.com")).toBeVisible();
    });

    it("keeps To and Cc closed until asked, saying how many are in Cc", async () => {
      await show([email("e1", { cc: ["Jonas <jonas@example.com>"] })]);
      const summary = screen.getByText("recipientsWithCc");
      const details = summary.closest("details");
      expect(details).not.toHaveAttribute("open");
      expect(screen.getByText("Jonas <jonas@example.com>")).not.toBeVisible();
      fireEvent.click(summary);
      expect(screen.getByText("to").nextSibling).toHaveTextContent(
        "team@cmo.xyz",
      );
      expect(screen.getByText("cc").nextSibling).toHaveTextContent(
        "Jonas <jonas@example.com>",
      );
      expect(screen.getByText("Jonas <jonas@example.com>")).toBeVisible();
    });

    it("does not call a capped Cc count the total", async () => {
      const cc = Array.from({ length: 50 }, (_, i) => `cc${i}@example.com`);
      await show([email("e1", { cc, truncated: true })]);
      expect(screen.getByText("recipientsWithMoreCc")).toBeInTheDocument();
      expect(screen.queryByText("recipientsWithCc")).toBeNull();
    });

    it("offers a reply to every received email the guards let through, on any page", async () => {
      service.list.mockResolvedValue({
        mailboxes: [{ ...MAILBOX, access: "reply" }],
      });
      await show(
        [
          email("e1"),
          email("e2"),
          email("e3", { guard: "auto_reply" }),
          email("e4", { direction: "outbound" }),
        ],
        "e4",
      );
      const replies = screen.getAllByTestId("reply");
      // The header button of each, and nothing else to press.
      expect(
        screen.getAllByRole("button", { name: "Reply.openTo" }),
      ).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "Reply.more" })).toBeNull();
      expect(screen.queryByText("Reply.bar")).toBeNull();
      expect(replies.map((reply) => reply.textContent)).toEqual([
        "reply e1",
        "reply e2",
      ]);
      expect(replies[0]?.closest("li")?.previousSibling).toHaveTextContent(
        "Text e4",
      );
    });

    it("ends with every form and the reply bar, also when mail comes in", async () => {
      service.list.mockResolvedValue({
        mailboxes: [{ ...MAILBOX, access: "reply" }],
      });
      const order = () =>
        screen
          .getAllByText(/^(Text |reply |Reply\.bar)/)
          .map((item) => item.textContent);
      const ours = email("e3", { direction: "outbound" });
      const view = await show([email("e1"), email("e2"), ours]);
      expect(order()).toEqual([
        "Text e1",
        "Text e2",
        "Text e3",
        "reply e1",
        "reply e2",
        "Reply.bar",
      ]);
      const form = screen.getByText("reply e2");
      service.thread.mockResolvedValue({
        emails: [email("e1"), email("e2"), ours, email("e4")],
        unlisted: [],
        nextCursor: null,
      });
      view.rerender(await MailboxThreadPage(threadProps()));
      expect(order().slice(2)).toEqual([
        "Text e3",
        "Text e4",
        "reply e1",
        "reply e2",
        "reply e4",
        "Reply.bar",
      ]);
      expect(screen.getByText("reply e2")).toBe(form);
    });

    it("offers a forward of every received email, automatic ones too", async () => {
      const files = [{ filename: "invoice.pdf", allowed: true }];
      const emails = [
        email("e1", { forwardFiles: [] }),
        email("e2", { guard: "auto_reply", forwardFiles: files }),
        email("e3", { direction: "outbound", forwardFiles: [] }),
        // A Core deployed before this page names no files.
        email("e4"),
      ];
      const list = (mailbox: object) =>
        service.list.mockResolvedValue({
          mailboxes: [{ ...MAILBOX, ...mailbox }],
        });
      list({ access: "reply", canCompose: true });
      const { unmount } = await show(emails);
      expect(
        screen.getAllByText(/^forward /).map((item) => item.textContent),
      ).toEqual(["forward e1: ", "forward e2: invoice.pdf"]);
      // e1 and e2 for Forward, e4 for Reply all.
      expect(
        screen.getAllByRole("button", { name: "Reply.more" }),
      ).toHaveLength(3);
      expect(
        screen.getAllByRole("button", { name: "Reply.openTo" }),
      ).toHaveLength(2);
      unmount();
      // Without the compose switch nothing goes to new people.
      list({ access: "reply" });
      await show(emails);
      expect(screen.queryByText(/^forward /)).toBeNull();
    });

    describe("internal notes", () => {
      const note = (id: string, time: string, rest: object = {}) => ({
        id,
        author: { id: "u-2", name: "Bea", image: null },
        text: `Note ${id}`,
        createdAt: new Date(`2026-12-21T${time}:00.000Z`),
        mine: false,
        ...rest,
      });
      const showNotes = async (
        emails: unknown[],
        notes: unknown[] | undefined,
        access = "reply",
        nextCursor: string | null = null,
      ) => {
        service.list.mockResolvedValue({ mailboxes: [{ ...MAILBOX, access }] });
        service.thread.mockResolvedValue({
          emails,
          notes,
          unlisted: [],
          nextCursor,
        });
        return render(await MailboxThreadPage(threadProps()));
      };
      const button = () => screen.queryByRole("button", { name: "Note.name" });

      it("stands between the emails by time, apart from what a reply lists", async () => {
        await showNotes(
          [
            email("e1"),
            email("e2", { receivedAt: "2026-12-21T12:00:00.000Z" }),
          ],
          [
            note("n1", "09:00"),
            note("n2", "11:00", { author: null }),
            note("n3", "13:00", { mine: true }),
          ],
        );
        expect(
          screen.getAllByText(/^(Text |Note )/).map((item) => item.textContent),
        ).toEqual(["Note n1", "Text e1", "Note n2", "Text e2", "Note n3"]);
        const card = screen.getByText("Note n2").closest("li");
        expect(card).toHaveTextContent("Note.name");
        expect(card).toHaveTextContent("Note.deletedAccount");
        expect(screen.getByText("Note n1").closest("li")).toHaveTextContent(
          "Bea",
        );
        // Only the reader's own can be deleted.
        expect(
          screen.getAllByText(/^delete /).map((item) => item.textContent),
        ).toEqual(["delete n3"]);
        for (const reply of screen.getAllByTestId("reply"))
          expect(reply).toHaveAttribute("data-listed", "e1,e2");
      });

      it("shows a reader the cards only", async () => {
        await showNotes(
          [email("e1")],
          [note("n1", "11:00", { mine: true })],
          "read",
        );
        expect(screen.getByText("Note n1")).toBeInTheDocument();
        expect(screen.queryByText(/^(delete |note form)/)).toBeNull();
        expect(button()).toBeNull();
      });

      it("can be added where nothing can be answered, but not to an older Core", async () => {
        const ours = [email("e1", { direction: "outbound" })];
        const { unmount } = await showNotes(ours, []);
        expect(button()).toBeInTheDocument();
        expect(screen.getByText("note form")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Reply.bar" })).toBeNull();
        unmount();
        await showNotes(ours, undefined);
        expect(button()).toBeNull();
      });

      it("is added on the last page, and keeps an open form when a page is added", async () => {
        await showNotes([email("e1")], [], "reply", "c2");
        expect(button()).toBeNull();
        expect(screen.getByText("note form")).toBeInTheDocument();
      });
    });

    it("keeps the reply form mounted when new mail adds a page", async () => {
      service.list.mockResolvedValue({
        mailboxes: [{ ...MAILBOX, access: "reply" }],
      });
      const view = await show([email("e1")]);
      const form = screen.getByTestId("reply");
      service.thread.mockResolvedValue({
        emails: [email("e1")],
        unlisted: [],
        nextCursor: "e1",
      });
      view.rerender(await MailboxThreadPage(threadProps()));
      expect(screen.getByTestId("reply")).toBe(form);
    });
  });

  it.each([
    ["the open Mailbox again", "", 1],
    ["no search again", "?words=offer", 0],
  ])("reads %s when the polled count goes up", async (_, query, times) => {
    window.history.replaceState(null, "", `/mailboxes/mb-1${query}`);
    onTestFinished(() => window.history.replaceState(null, "", "/"));
    service.threads.mockResolvedValue({ threads: [], nextCursor: null });
    getMailboxes.mockResolvedValue({
      data: { mailboxes: [{ id: "mb-1", unreadThreadCount: 2 }] },
    });
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const page = await MailboxLayout({
      list: null,
      children: null,
      params: Promise.resolve({ id: "mb-1" }),
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MailboxUnreadProvider
          scope={{ userId: "user-1", organizationId: "org-1" }}
          mailboxes={{
            openable: [
              {
                id: "mb-1",
                displayName: "Team",
                address: "team@mail.test",
                unreadThreadCount: 1,
              },
            ],
            manages: false,
          }}
        >
          {page}
        </MailboxUnreadProvider>
      </QueryClientProvider>,
    );
    expect(refreshMock).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(60_010));
    expect(refreshMock).toHaveBeenCalledTimes(times);
  });

  it("offers a reply only to who may reply, and names who sent ours", async () => {
    const email = {
      direction: "inbound",
      from: "a@example.com",
      replyTo: [],
      to: [],
      cc: [],
      subject: "Hello",
      text: "Hi",
      receivedAt: "2026-12-21T10:00:00.000Z",
      guard: null,
      sentByName: null,
      truncated: false,
    };
    service.thread.mockResolvedValue({
      emails: [
        { ...email, id: "e1" },
        { ...email, id: "e2", guard: "auto_reply" },
        {
          ...email,
          id: "e3",
          direction: "outbound",
          sentByName: "Bea",
          deliveryProblem: "bounced",
        },
        { ...email, id: "e4", direction: "outbound", delivered: true },
      ],
      unlisted: [
        {
          id: "r1",
          sentByName: "Bea",
          sentAt: email.receivedAt,
          confirmed: true,
        },
        {
          id: "r2",
          sentByName: "Bea",
          sentAt: email.receivedAt,
          confirmed: false,
        },
      ],
      nextCursor: null,
    });
    const reader = render(await MailboxThreadPage(threadProps()));
    expect(screen.queryByText(/^reply /)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reply\./ })).toBeNull();
    expect(screen.getByText("replyUnlisted")).toBeInTheDocument();
    expect(screen.getByText("replyUnconfirmed")).toBeInTheDocument();
    expect(screen.getAllByText("Bea")).toHaveLength(1);
    expect(screen.getAllByText(/^DeliveryProblem\./)).toHaveLength(1);
    expect(screen.getByText("DeliveryProblem.bounced")).toBeInTheDocument();
    expect(screen.getAllByText("delivered")).toHaveLength(1);
    reader.unmount();

    service.list.mockResolvedValue({
      mailboxes: [{ ...MAILBOX, access: "reply" }],
    });
    render(await MailboxThreadPage(threadProps()));
    expect(screen.getAllByText(/^reply /)).toHaveLength(1);
    // Replies known only by a line below the emails count as shown too.
    expect(screen.getByText("reply e1")).toHaveAttribute(
      "data-listed",
      "e1,e2,e3,e4,r1,r2",
    );
  });

  it("names whom an email to several people did not reach, and its Bcc", async () => {
    const email = {
      direction: "outbound",
      from: "team@cmo.xyz",
      replyTo: [],
      to: ["ann@example.com"],
      cc: ["bea@example.com"],
      bcc: ["cleo@example.com"],
      subject: "Hello",
      text: "Hi",
      receivedAt: "2026-12-21T10:00:00.000Z",
      guard: null,
      sentByName: "Bea",
      truncated: false,
      deliveryProblem: "complained",
    };
    service.thread.mockResolvedValue({
      emails: [
        {
          ...email,
          id: "e1",
          failedRecipients: [
            { address: "bea@example.com", problem: "bounced" },
            { address: "cleo@example.com", problem: "complained" },
          ],
        },
        { ...email, id: "e2", failedRecipients: [] },
      ],
      unlisted: [],
      nextCursor: null,
    });
    render(await MailboxThreadPage(threadProps()));
    expect(screen.getAllByText("bcc")).toHaveLength(2);
    expect(screen.getByText(/^DeliveryProblem\.missed/)).toHaveTextContent(
      "DeliveryProblem.missed bea@example.com",
    );
    expect(screen.getByText(/^DeliveryProblem\.reportedBy/)).toHaveTextContent(
      "DeliveryProblem.reportedBy cleo@example.com",
    );
    expect(screen.getAllByText("DeliveryProblem.someone")).toHaveLength(1);
    expect(screen.queryByText("DeliveryProblem.complained")).toBeNull();
  });

  it("pages a thread by cursor, on to newer emails and back to the first", async () => {
    service.thread.mockResolvedValue({
      emails: [
        {
          id: "e1",
          direction: "inbound",
          from: "a@example.com",
          replyTo: [],
          to: [],
          cc: [],
          subject: "Hello",
          text: "Hi",
          receivedAt: "2026-12-21T10:00:00.000Z",
          guard: null,
          sentByName: null,
          truncated: false,
        },
      ],
      nextCursor: "e1",
    });
    render(await MailboxThreadPage(threadProps("e0")));
    expect(service.thread).toHaveBeenCalledWith("mb-1", "th-1", "e0");
    expect(screen.queryByText("truncated")).toBeNull();
    expect(screen.getByRole("link", { name: "newerEmails" })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1/threads/th-1?cursor=e1",
    );
    expect(screen.getByRole("link", { name: "firstEmails" })).toHaveAttribute(
      "href",
      "/mailboxes/mb-1/threads/th-1",
    );
  });

  it("refreshes on focus at most once per 30 s", () => {
    vi.useFakeTimers();
    try {
      render(<RefreshOnFocus />);
      act(() => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("focus"));
      });
      expect(refreshMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(RETURN_REFRESH_THROTTLE_MS - 1);
      act(() => window.dispatchEvent(new Event("focus")));
      expect(refreshMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      act(() => window.dispatchEvent(new Event("focus")));
      expect(refreshMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [
      "the tab is hidden",
      () => {
        const spy = vi
          .spyOn(document, "visibilityState", "get")
          .mockReturnValue("hidden");
        return () => spy.mockRestore();
      },
    ],
    [
      "a dialog is open",
      () => {
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "alertdialog");
        dialog.dataset.state = "open";
        document.body.append(dialog);
        return () => dialog.remove();
      },
    ],
    [
      "a search is shown",
      () => {
        window.history.replaceState(null, "", "?words=offer");
        return () => window.history.replaceState(null, "", "/");
      },
    ],
    [
      "a thread opened from a search is shown",
      () => {
        window.history.replaceState(null, "", "?list=words%3Doffer");
        return () => window.history.replaceState(null, "", "/");
      },
    ],
  ])("does not refresh on focus while %s", (_case, arrange) => {
    const undo = arrange();
    try {
      render(<RefreshOnFocus />);
      act(() => window.dispatchEvent(new Event("focus")));
      expect(refreshMock).not.toHaveBeenCalled();
    } finally {
      undo();
    }
    // A skipped focus does not use up the 30 s.
    act(() => window.dispatchEvent(new Event("focus")));
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("drops a thread Core no longer shows", async () => {
    service.thread.mockResolvedValue(null);
    await expect(MailboxThreadPage(threadProps())).rejects.toThrow(
      "NEXT_REDIRECT /mailboxes",
    );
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
