import type { ChatRoomMessage, ChatSignalTag } from "@sokosumi/core-client";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en.json";

import { MessageSignalBar } from "./message-signal-bar";

const { touch, correctMock, loopMock, wizard } = vi.hoisted(() => ({
  touch: { current: false },
  correctMock: vi.fn(),
  loopMock: vi.fn(),
  wizard: {
    current: null as null | { openNewTaskWizard: ReturnType<typeof vi.fn> },
  },
}));

vi.mock("@/hooks/effects/use-media-query", () => ({
  useMediaQuery: () => touch.current,
}));
vi.mock("@/app/chat/signal-actions", () => ({
  correctChatSignalTagAction: correctMock,
  setChatSignalLoopAction: loopMock,
  suggestChatCoworkersAction: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/app/components/new-task-wizard-provider", () => ({
  useOptionalNewTaskWizard: () => wizard.current,
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

function tagged(tags: ChatSignalTag[]): ChatRoomMessage {
  return {
    id: "m-1",
    roomId: "room-1",
    parentMessageId: null,
    content: "We launch Monday",
    createdAt: new Date("2026-11-08T09:00:00.000Z"),
    editedAt: null,
    pinnedAt: null,
    deletedAt: null,
    mentions: [],
    reactions: [],
    threadReplyCount: 0,
    threadLastReplyAt: null,
    metadata: null,
    quote: null,
    membership: null,
    groupNameChange: null,
    unfurls: null,
    sender: {
      type: "user",
      user: {
        id: "user-2",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    },
    signal: {
      tags,
      probabilities: {},
      addressedUserIds: [],
      commitmentDueAt: null,
      loopClosedAt: null,
      loopTaskId: null,
      correctedTags: [],
    },
  };
}

function bar(message: ChatRoomMessage) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <MessageSignalBar message={message} currentUserId="user-1" />
    </NextIntlClientProvider>
  );
}

/** The bar inside a message row, as the room draws it. */
function row(message: ChatRoomMessage, { actions = true } = {}) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <article>
        <MessageSignalBar message={message} currentUserId="user-1" />
        {actions ? (
          <button type="button" data-message-actions-trigger>
            Message actions
          </button>
        ) : null}
      </article>
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  touch.current = false;
  wizard.current = null;
});

describe("MessageSignalBar on a touch screen", () => {
  it("opens the tag's actions on a tap, and the tap alone keeps the tag", async () => {
    touch.current = true;
    const user = userEvent.setup();
    render(bar(tagged(["decisionMade", "announcement"])));

    expect(
      screen.queryByRole("button", { name: "Remove tag: Decision" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Decision" }));

    const sheet = await screen.findByRole("dialog", { name: "Decision tag" });
    expect(sheet).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open in Decisions" }),
    ).toHaveAttribute("href", "/chat/catch-up/decisions");
    expect(correctMock).not.toHaveBeenCalled();
  });

  it("removes only that tag from the sheet", async () => {
    touch.current = true;
    const user = userEvent.setup();
    const message = tagged(["decisionMade", "announcement"]);
    correctMock.mockResolvedValue({
      ok: true,
      value: {
        ...message,
        signal: { ...message.signal, tags: ["announcement"] },
      },
    });
    render(bar(message));

    await user.click(screen.getByRole("button", { name: "Decision" }));
    await user.click(await screen.findByRole("button", { name: "Remove tag" }));

    expect(correctMock).toHaveBeenCalledExactlyOnceWith(
      "m-1",
      "decisionMade",
      false,
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Decision" }),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "Announcement" }),
    ).toBeInTheDocument();
  });

  it("offers Open in Decisions only on a Decision tag", async () => {
    touch.current = true;
    const user = userEvent.setup();
    render(bar(tagged(["announcement"])));

    await user.click(screen.getByRole("button", { name: "Announcement" }));

    expect(
      await screen.findByRole("button", { name: "Remove tag" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Open in Decisions" }),
    ).toBeNull();
  });

  it("keeps the × on a pointer screen", () => {
    render(bar(tagged(["decisionMade"])));

    expect(
      screen.getByRole("button", { name: "Remove tag: Decision" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Decision" })).toBeNull();
  });

  it("gives focus back to the chip when the sheet closes without a change", async () => {
    touch.current = true;
    const user = userEvent.setup();
    render(bar(tagged(["decisionMade"])));
    const chip = screen.getByRole("button", { name: "Decision" });

    await user.click(chip);
    await screen.findByRole("dialog", { name: "Decision tag" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(chip).toHaveFocus();

    await user.click(chip);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(chip).toHaveFocus();
    expect(correctMock).not.toHaveBeenCalled();
  });

  it("moves focus to the message's actions once a tag is removed", async () => {
    touch.current = true;
    const user = userEvent.setup();
    const message = tagged(["decisionMade", "announcement"]);
    correctMock.mockResolvedValue({
      ok: true,
      value: {
        ...message,
        signal: { ...message.signal, tags: ["announcement"] },
      },
    });
    render(row(message));

    await user.click(screen.getByRole("button", { name: "Decision" }));
    await user.click(await screen.findByRole("button", { name: "Remove tag" }));

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Message actions" }),
      ).toHaveFocus();
    });
  });

  it("keeps focus in the row when the last chip goes with the bar", async () => {
    touch.current = true;
    const user = userEvent.setup();
    const message = tagged(["decisionMade"]);
    correctMock.mockResolvedValue({
      ok: true,
      value: { ...message, signal: { ...message.signal, tags: [] } },
    });
    render(row(message));

    await user.click(screen.getByRole("button", { name: "Decision" }));
    await user.click(await screen.findByRole("button", { name: "Remove tag" }));

    await waitFor(() => {
      expect(screen.queryByTestId("message-signal-bar")).toBeNull();
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Message actions" }),
      ).toHaveFocus();
    });
  });

  it("keeps focus in the row when the last chip goes after the sheet closed", async () => {
    touch.current = true;
    const user = userEvent.setup();
    const message = tagged(["decisionMade"]);
    let settle: (value: unknown) => void = () => {};
    correctMock.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );
    render(row(message));

    await user.click(screen.getByRole("button", { name: "Decision" }));
    await user.click(await screen.findByRole("button", { name: "Remove tag" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const actions = screen.getByRole("button", { name: "Message actions" });
    await waitFor(() => expect(actions).toHaveFocus());

    settle({
      ok: true,
      value: { ...message, signal: { ...message.signal, tags: [] } },
    });
    await waitFor(() => {
      expect(screen.queryByTestId("message-signal-bar")).toBeNull();
    });
    expect(actions).toHaveFocus();
  });

  it("falls back to the row itself when it has no actions button", async () => {
    touch.current = true;
    const user = userEvent.setup();
    const message = tagged(["decisionMade"]);
    correctMock.mockResolvedValue({
      ok: true,
      value: { ...message, signal: { ...message.signal, tags: [] } },
    });
    render(row(message, { actions: false }));

    await user.click(screen.getByRole("button", { name: "Decision" }));
    await user.click(await screen.findByRole("button", { name: "Remove tag" }));

    await waitFor(() => {
      expect(screen.getByRole("article")).toHaveFocus();
    });
  });

  it("draws no drag handle on a sheet that cannot be dragged", async () => {
    touch.current = true;
    const user = userEvent.setup();
    render(bar(tagged(["decisionMade"])));

    await user.click(screen.getByRole("button", { name: "Decision" }));
    const sheet = await screen.findByRole("dialog", { name: "Decision tag" });
    expect(sheet.querySelector(".rounded-full")).toBeNull();
  });
});

describe("MessageSignalBar tag editor", () => {
  it("lists the message's tags first with a word, and the rest under More tags without numbers", async () => {
    const user = userEvent.setup();
    const message = tagged(["decisionMade", "announcement", "bug"]);
    if (!message.signal) throw new Error("tagged message has a signal");
    message.signal.probabilities = {
      decisionMade: 0.97,
      announcement: 0.7,
      question: 0.02,
    };
    render(bar(message));

    await user.click(screen.getByRole("button", { name: "Edit tags" }));
    const [applied, more] = await screen.findAllByRole("list");

    expect(applied).toHaveAccessibleName("Tags for this message");
    expect(applied).toHaveTextContent(
      "Decision madeVery likelyAnnouncementLikelyReports a bug",
    );
    expect(more).toHaveAccessibleName("More tags");
    expect(more).not.toHaveTextContent(/%|\d/);
    expect(more).toHaveTextContent("Asks someone a question");
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it("keeps a ticked tag in place while the editor is open", async () => {
    const user = userEvent.setup();
    correctMock.mockResolvedValue({
      ok: true,
      value: {
        signal: {
          tags: ["decisionMade", "question"],
          probabilities: {},
          addressedUserIds: [],
          commitmentDueAt: null,
          loopClosedAt: null,
          loopTaskId: null,
          correctedTags: ["question"],
        },
      },
    });
    render(bar(tagged(["decisionMade"])));

    await user.click(screen.getByRole("button", { name: "Edit tags" }));
    await user.click(
      screen.getByRole("checkbox", { name: "Asks someone a question" }),
    );

    await waitFor(() => expect(correctMock).toHaveBeenCalled());
    const more = screen.getByRole("list", { name: "More tags" });
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Asks someone a question" }),
      ).toBeChecked(),
    );
    expect(more).toContainElement(
      screen.getByRole("checkbox", { name: "Asks someone a question" }),
    );
  });
});

describe("on the name line", () => {
  function nameLineBar(message: ChatRoomMessage) {
    return (
      <NextIntlClientProvider locale="en" messages={messages}>
        <MessageSignalBar
          message={message}
          currentUserId="user-1"
          placement="nameLine"
        />
      </NextIntlClientProvider>
    );
  }

  beforeEach(() => {
    touch.current = false;
  });

  it("offers the tags it folds, shows them all on a tap, and focuses the first one shown", async () => {
    render(nameLineBar(tagged(["decisionMade", "announcement", "review"])));

    const more = screen.getByRole("button", { name: "+2 Show all" });
    expect(screen.getByTestId("message-signal-bar")).not.toHaveAttribute(
      "data-expanded",
    );

    await userEvent.click(more);

    expect(screen.getByTestId("message-signal-bar")).toHaveAttribute(
      "data-expanded",
    );
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Remove tag: Announcement" }),
    );
  });

  it("shows a narrow line's first tag as its icon, named in full, until expanded", async () => {
    touch.current = true;
    render(nameLineBar(tagged(["decisionMade", "announcement"])));

    const first = screen.getByRole("button", { name: "Decision" });
    expect(first).toHaveAttribute("title", "Decision");
    expect(first.querySelector("span")).toHaveClass("@max-3xl:sr-only");

    await userEvent.click(screen.getByRole("button", { name: /Show all/ }));

    expect(first.querySelector("span")).not.toHaveClass("@max-3xl:sr-only");
  });

  it("folds nothing when there is one tag", () => {
    render(nameLineBar(tagged(["decisionMade"])));

    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });
});

describe("MessageSignalBar after a correction", () => {
  // The Feed's Done closes the loop on the message it passes in; a tag
  // correction made before must not keep the bar on the open loop.
  it("shows a loop closed on the message after a tag correction", async () => {
    const user = userEvent.setup();
    const open = tagged(["question", "urgent"]);
    const message: ChatRoomMessage = {
      ...open,
      signal: open.signal && { ...open.signal, addressedUserIds: ["user-1"] },
    };
    correctMock.mockResolvedValue({
      ok: true,
      value: {
        ...message,
        signal: message.signal && { ...message.signal, tags: ["question"] },
      },
    });
    const { rerender } = render(bar(message));

    await user.click(
      screen.getByRole("button", { name: "Remove tag: Urgent" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Urgent" }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByText("Needs you")).toBeInTheDocument();

    rerender(
      bar({
        ...message,
        signal: message.signal && {
          ...message.signal,
          loopClosedAt: new Date("2026-11-09T09:00:00.000Z"),
        },
      }),
    );

    expect(screen.queryByText("Needs you")).toBeNull();
    expect(screen.getByText("Done")).toBeInTheDocument();
  });

  // The message here is the one the correction answered: a reopen since
  // comes back in the correction's answer and must win.
  it("shows the loop as the correction answered it", async () => {
    const user = userEvent.setup();
    const open = tagged(["commitment", "urgent"]);
    const closed: ChatRoomMessage = {
      ...open,
      signal: open.signal && {
        ...open.signal,
        loopClosedAt: new Date("2026-11-09T09:00:00.000Z"),
      },
    };
    correctMock.mockResolvedValue({
      ok: true,
      value: {
        ...open,
        signal: open.signal && { ...open.signal, tags: ["commitment"] },
      },
    });
    render(bar(closed));
    expect(screen.getByText("Done")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Remove tag: Urgent" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("Done")).toBeNull();
    });
  });

  // A Task made here closed the loop; a room read that started before it
  // must not offer Make a task again.
  it("keeps a Task made here after the message changes", async () => {
    const user = userEvent.setup();
    const open = tagged(["commitment"]);
    wizard.current = {
      openNewTaskWizard: vi.fn(({ onTaskCreated }) => onTaskCreated("task-1")),
    };
    loopMock.mockResolvedValue({
      ok: true,
      value: {
        ...open,
        signal: open.signal && {
          ...open.signal,
          loopClosedAt: new Date("2026-11-09T09:00:00.000Z"),
          loopTaskId: "task-1",
        },
      },
    });
    const { rerender } = render(bar(open));

    await user.click(screen.getByRole("button", { name: "Make a task" }));
    await screen.findByRole("link", { name: "Task created" });
    rerender(bar({ ...open, signal: open.signal && { ...open.signal } }));

    expect(screen.getByRole("link", { name: "Task created" })).toHaveAttribute(
      "href",
      "/tasks/task-1",
    );
    expect(screen.queryByRole("button", { name: "Make a task" })).toBeNull();
  });
});
