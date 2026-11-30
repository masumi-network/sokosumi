import type { ChatFeedItem, ChatRoomMessage } from "@sokosumi/core-client";
import { CHAT_MESSAGE_PREVIEW_MAX_LENGTH } from "@sokosumi/utils";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "@/messages/en.json";

import { FeedItemRow } from "./feed-item-row";
import { groupFeedItems } from "./group-feed-items";

// The composer stands in as a plain text box that keeps what was typed for as
// long as it stays mounted, and shows whether it was asked to take focus.
vi.mock("./feed-reply-composer", () => ({
  FeedReplyComposer: ({
    focusOnMount,
    onSendStart,
    onSent,
  }: {
    focusOnMount: boolean;
    onSendStart: () => void;
    onSent: (reply: { id: string }) => void;
  }) => (
    <>
      <textarea aria-label="reply" data-focus={String(focusOnMount)} />
      <button
        type="button"
        onClick={() => {
          onSendStart();
          onSent({ id: "reply-1" });
        }}
      >
        send
      </button>
      <button type="button" onClick={onSendStart}>
        start send
      </button>
      <button type="button" onClick={() => onSent({ id: "reply-1" })}>
        finish send
      </button>
    </>
  ),
}));
vi.mock("./feed-source-line", () => ({
  FeedSourceLine: ({ item }: { item: ChatFeedItem }) => (
    <span data-testid="feed-source">{item.message.id}</span>
  ),
}));
vi.mock("@/app/chat/components/room-message-row", () => ({
  ChatMessageRow: () => null,
}));

const ME = "user-me";

function feedItem(signal: object | null = null): ChatFeedItem {
  return {
    lane: "feed",
    reason: "mention",
    before: null,
    room: { id: "room-1", name: "launch", kind: "channel" },
    message: {
      id: "m1",
      parentMessageId: null,
      signal,
      content: "Ship it?",
      sender: { type: "system", name: "Bob" },
    } as unknown as ChatRoomMessage,
  };
}

/** A question for the reader, open or closed at `loopClosedAt`. */
function question(loopClosedAt: Date | null) {
  return {
    tags: ["question"],
    addressedUserIds: [ME],
    loopClosedAt,
  };
}

function row(item = feedItem()) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <FeedItemRow
        group={groupFeedItems([item])[0]!}
        currentUserId={ME}
        scope={{ userId: ME, workspaceId: null }}
        onDone={vi.fn()}
      />
      <button type="button">elsewhere</button>
    </NextIntlClientProvider>
  );
}

/** What the row's live regions say, all together. */
function statusText() {
  return screen
    .getAllByRole("status")
    .map((region) => region.textContent)
    .join(" ");
}

function renderRow() {
  return render(row());
}

describe("FeedItemRow", () => {
  it("keeps the reply draft when Reply is closed and opened again", async () => {
    const user = userEvent.setup();
    renderRow();
    const reply = screen.getByRole("button", { name: "Reply" });

    await user.click(reply);
    await user.type(screen.getByLabelText("reply"), "on it");
    await user.click(reply);
    expect(reply).toHaveAttribute("aria-expanded", "false");
    await user.click(reply);

    expect(screen.getByLabelText("reply")).toHaveValue("on it");
  });

  it("keeps focus on Reply when it closes the composer", async () => {
    const user = userEvent.setup();
    renderRow();
    const reply = screen.getByRole("button", { name: "Reply" });
    await user.click(reply);
    screen.getByLabelText("reply").focus();

    // fireEvent does not focus the button, as a click in Safari does not.
    fireEvent.click(reply);

    expect(reply).toHaveAttribute("aria-expanded", "false");
    expect(reply).toHaveFocus();
  });

  it("closes the composer after a send and starts the next reply clean", async () => {
    const user = userEvent.setup();
    renderRow();
    const reply = screen.getByRole("button", { name: "Reply" });
    await user.click(reply);

    await user.click(screen.getByRole("button", { name: "send" }));

    expect(reply).toHaveAttribute("aria-expanded", "false");
    expect(reply).toHaveFocus();
    expect(statusText()).toContain("Reply sent.");

    await user.click(reply);
    expect(statusText()).not.toContain("Reply sent.");
  });

  // A slow save that lands after the reader closed and reopened Reply must
  // not close the new reply under them.
  it("keeps a reopened composer open when an earlier send lands", async () => {
    const user = userEvent.setup();
    renderRow();
    const reply = screen.getByRole("button", { name: "Reply" });
    await user.click(reply);

    await user.click(screen.getByRole("button", { name: "start send" }));
    await user.click(reply);
    await user.click(reply);
    await user.click(screen.getByRole("button", { name: "finish send" }));

    expect(reply).toHaveAttribute("aria-expanded", "true");
    expect(statusText()).toContain("Reply sent.");
  });

  // The signal bar already shows Done on screen; the live region speaks only
  // for a Done pressed here.
  it("announces Done only for a Done pressed in this row", async () => {
    const user = userEvent.setup();
    const closed = render(row(feedItem(question(new Date()))));
    expect(statusText()).not.toContain("Done");
    closed.unmount();

    const open = render(row(feedItem(question(null))));
    await user.click(screen.getByRole("button", { name: "Done" }));
    open.rerender(row(feedItem(question(new Date()))));
    expect(statusText()).toContain("Done");

    // A reply sent next is read on its own, without Done again.
    await user.click(screen.getByRole("button", { name: "Reply" }));
    await user.click(screen.getByRole("button", { name: "send" }));
    for (const region of screen.getAllByRole("status")) {
      expect(region.textContent).not.toMatch(
        /Done.*Reply sent|Reply sent.*Done/,
      );
    }
  });

  it("gives up focus for the composer once the reader leaves the row", async () => {
    const user = userEvent.setup();
    renderRow();

    await user.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByLabelText("reply")).toHaveAttribute(
      "data-focus",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "elsewhere" }));
    expect(screen.getByLabelText("reply")).toHaveAttribute(
      "data-focus",
      "false",
    );
  });
});

describe("FeedItemRow action description", () => {
  // A long answer must not be read again in full on each action.
  it("describes Reply with the start of a long message only", () => {
    const item = feedItem();
    const long = "a".repeat(CHAT_MESSAGE_PREVIEW_MAX_LENGTH + 10);
    render(row({ ...item, message: { ...item.message, content: long } }));

    expect(
      screen.getByRole("button", { name: "Reply" }),
    ).toHaveAccessibleDescription(
      `Bob: ${"a".repeat(CHAT_MESSAGE_PREVIEW_MAX_LENGTH - 1)}\u2026`,
    );
  });

  // A quote-only reply of a long answer must not read the whole answer.
  it("describes Reply on a long quote with its start only", () => {
    const item = feedItem();
    const long = "a".repeat(CHAT_MESSAGE_PREVIEW_MAX_LENGTH + 10);
    render(
      row({
        ...item,
        message: { ...item.message, content: "", quote: { snippet: long } },
      } as never),
    );

    expect(
      screen.getByRole("button", { name: "Reply" }),
    ).toHaveAccessibleDescription(
      `Bob: ${"a".repeat(CHAT_MESSAGE_PREVIEW_MAX_LENGTH - 1)}\u2026`,
    );
  });

  // A quote-only reply must not be described by its sender alone.
  it("describes Reply on a quote-only message by its quote", () => {
    const item = feedItem();
    render(
      row({
        ...item,
        message: {
          ...item.message,
          content: "",
          quote: { snippet: "The pricing draft" },
        } as never,
      }),
    );

    expect(
      screen.getByRole("button", { name: "Reply" }),
    ).toHaveAccessibleDescription("Bob: The pricing draft");
  });
});

describe("FeedItemRow context", () => {
  const before = (content: string) =>
    ({
      id: "m0",
      roomId: "room-1",
      content,
      sender: {
        type: "user",
        user: { id: "user-2", name: "Ada Lovelace", email: "ada@example.com" },
      },
    }) as unknown as ChatRoomMessage;

  function contextItem(
    overrides: Partial<ChatFeedItem>,
    parentMessageId: string | null = null,
  ): ChatFeedItem {
    const item = feedItem();
    return {
      ...item,
      ...overrides,
      message: { ...item.message, parentMessageId },
    };
  }

  // Each reason Core sends needs its own words. A missing key shows the
  // reader a raw message path instead of why the message is here.
  it.each([
    ["mention", "Mentioned you"],
    ["asked", "Asked you"],
    ["answer", "Answered you"],
    ["direct", "Direct message"],
  ] as const)("says why a %s item needs the reader", (reason, label) => {
    render(row(contextItem({ reason })));

    expect(screen.getByTestId("feed-reason")).toHaveTextContent(label);
  });

  // While a deploy rolls, an older Core sends no reason. The card must not
  // show a raw message path then.
  it("shows no reason when Core sends none", () => {
    render(
      row(
        contextItem({ reason: undefined as unknown as ChatFeedItem["reason"] }),
      ),
    );

    expect(screen.queryByTestId("feed-reason")).toBeNull();
  });

  // A Thread reply's before message is its Thread start; calling it the
  // message before it would misread the Thread as the room.
  it("names a Thread reply's before message the Thread start", () => {
    render(row(contextItem({ before: before("The pricing draft") }, "m0")));

    expect(screen.getByTestId("feed-before-line")).toHaveTextContent(
      "Thread start:Ada LovelaceThe pricing draft",
    );
  });

  // The line is the reader's way to the full context. A link to the Feed
  // message itself, or to the room alone, drops them past what came before.
  it("opens the before message in its room", () => {
    render(row(contextItem({ before: before("The pricing draft") }, "m0")));

    expect(screen.getByTestId("feed-before-line")).toHaveAttribute(
      "href",
      "/chat/rooms/room-1?message=m0",
    );
  });

  it("shows the room's message before a room message", () => {
    render(row(contextItem({ before: before("Launch copy v3") })));

    expect(screen.getByTestId("feed-before-line")).toHaveTextContent(
      "Before:Ada LovelaceLaunch copy v3",
    );
  });

  // A message with only a file has no text to show; the line must not be
  // left with a name and nothing said.
  it("names the file of a before message that holds only a file", () => {
    render(
      row(
        contextItem({
          before: before("[plan.pdf](https://files.example.com/plan.pdf)"),
        }),
      ),
    );

    expect(screen.getByTestId("feed-before-line")).toHaveTextContent(
      "plan.pdf",
    );
  });

  it("shows the quote of a before message that holds only a quote", () => {
    render(
      row(
        contextItem({
          before: {
            ...before(""),
            quote: {
              messageId: "m-1",
              authorName: "Grace Hopper",
              snippet: "Ship on Friday",
            },
          },
        }),
      ),
    );

    expect(screen.getByTestId("feed-before-line")).toHaveTextContent(
      "Before:Ada LovelaceShip on Friday",
    );
  });

  // A quote of a file-only message has no snippet; the line names the file.
  it("names the quoted file of a before message that quotes only a file", () => {
    render(
      row(
        contextItem({
          before: {
            ...before(""),
            quote: {
              messageId: "m-1",
              authorName: "Grace Hopper",
              snippet: "",
              attachments: [
                {
                  fileName: "budget.xlsx",
                  url: "https://files.example.com/budget.xlsx",
                  mediaKind: "file",
                },
              ],
            },
          },
        }),
      ),
    );

    expect(screen.getByTestId("feed-before-line")).toHaveTextContent(
      "Before:Ada Lovelacebudget.xlsx",
    );
  });

  // One Thread's replies share a card. Each reply still needs its own Reply,
  // and the shared header and Thread start show once, not once per reply.
  it("shows one Thread start and each reply's own actions", () => {
    const reply = (id: string) => ({
      ...contextItem({ before: before("The pricing draft") }, "m0"),
      message: {
        id,
        parentMessageId: "m0",
        signal: null,
        content: `Text of ${id}`,
        sender: { type: "system", name: "Bob" },
      } as never,
    });
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <FeedItemRow
          group={groupFeedItems([reply("r2"), reply("r1")])[0]!}
          currentUserId={ME}
          scope={{ userId: ME, workspaceId: null }}
          onDone={vi.fn()}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getAllByTestId("feed-before-line")).toHaveLength(1);
    expect(screen.getAllByTestId("feed-reason")).toHaveLength(1);
    const replies = screen.getAllByRole("button", { name: "Reply" });
    expect(replies).toHaveLength(2);
    // Two Reply buttons in one card; each says which reply it answers.
    expect(replies[0]).toHaveAccessibleDescription("Bob: Text of r1");
    expect(replies[1]).toHaveAccessibleDescription("Bob: Text of r2");
    // The card sits where its newest reply sits; its header opens that reply.
    expect(screen.getByTestId("feed-source")).toHaveTextContent("r2");
  });

  // Show more can put an older reply above one the reader is writing to;
  // the draft must stay with its own reply.
  it("keeps a reply's draft when an older reply joins the card", async () => {
    const user = userEvent.setup();
    const reply = (id: string) => ({
      ...contextItem({ before: before("The pricing draft") }, "m0"),
      message: {
        id,
        parentMessageId: "m0",
        signal: null,
        content: `Text of ${id}`,
        sender: { type: "system", name: "Bob" },
      } as never,
    });
    const card = (items: ChatFeedItem[]) => (
      <NextIntlClientProvider locale="en" messages={messages}>
        <FeedItemRow
          group={groupFeedItems(items)[0]!}
          currentUserId={ME}
          scope={{ userId: ME, workspaceId: null }}
          onDone={vi.fn()}
        />
      </NextIntlClientProvider>
    );
    const view = render(card([reply("r2")]));
    await user.click(screen.getByRole("button", { name: "Reply" }));
    await user.type(screen.getByLabelText("reply"), "on it");

    view.rerender(card([reply("r2"), reply("r1")]));

    const [olderReply, newerReply] = screen.getAllByRole("button", {
      name: "Reply",
    });
    expect(olderReply).toHaveAttribute("aria-expanded", "false");
    expect(newerReply).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("reply")).toHaveValue("on it");
  });

  // Done in a shared card closes the reply it sits under, not the card's
  // newest one.
  it("marks the reply under Done as done", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const reply = (id: string, signal: object | null) => ({
      ...contextItem({ before: before("The pricing draft") }, "m0"),
      message: {
        id,
        parentMessageId: "m0",
        signal,
        content: `Text of ${id}`,
        sender: { type: "system", name: "Bob" },
      } as never,
    });
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <FeedItemRow
          group={
            groupFeedItems([reply("r2", null), reply("r1", question(null))])[0]!
          }
          currentUserId={ME}
          scope={{ userId: ME, workspaceId: null }}
          onDone={onDone}
        />
      </NextIntlClientProvider>,
    );

    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toHaveAccessibleDescription("Bob: Text of r1");
    // The summary is only for the actions, not a second line under the reply.
    expect(screen.getByText("Bob: Text of r1")).not.toBeVisible();
    await user.click(done);

    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ id: "r1" }));
  });

  it("shows no before line when there is no message before", () => {
    render(row(contextItem({ before: null })));

    expect(screen.queryByTestId("feed-before-line")).toBeNull();
  });
});
