import type { ChatFeedItem, ChatRoomMessage } from "@sokosumi/core-client";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "@/messages/en.json";

import { FeedItemRow } from "./feed-item-row";

// The composer stands in as a plain text box that keeps what was typed for as
// long as it stays mounted, and shows whether it was asked to take focus.
vi.mock("./feed-reply-composer", () => ({
  FeedReplyComposer: ({
    focusOnMount,
    onSent,
  }: {
    focusOnMount: boolean;
    onSent: (reply: { id: string }) => void;
  }) => (
    <>
      <textarea aria-label="reply" data-focus={String(focusOnMount)} />
      <button type="button" onClick={() => onSent({ id: "reply-1" })}>
        send
      </button>
    </>
  ),
}));
vi.mock("./feed-source-line", () => ({ FeedSourceLine: () => null }));
vi.mock("@/app/chat/components/room-message-row", () => ({
  ChatMessageRow: () => null,
}));

const ME = "user-me";

function feedItem(): ChatFeedItem {
  return {
    lane: "feed",
    room: { id: "room-1", name: "launch", kind: "channel" },
    message: {
      id: "m1",
      parentMessageId: null,
      signal: null,
    } as unknown as ChatRoomMessage,
  };
}

function renderRow() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <FeedItemRow
        item={feedItem()}
        currentUserId={ME}
        scope={{ userId: ME, workspaceId: null }}
        onDone={vi.fn()}
      />
      <button type="button">elsewhere</button>
    </NextIntlClientProvider>,
  );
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
    expect(screen.getByRole("status")).toHaveTextContent("Reply sent.");

    await user.click(reply);
    expect(screen.getByRole("status")).not.toHaveTextContent("Reply sent.");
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
