import type { ChatFeedItem, ChatRoomMessage } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { composeDraftKey } from "@/app/chat/utils/compose-draft-storage";
import messages from "@/messages/en.json";

import { FeedReplyComposer } from "./feed-reply-composer";

const { fetchSidebarRoom } = vi.hoisted(() => ({
  fetchSidebarRoom: vi.fn(async (id: string) => ({
    id,
    kind: "channel",
    isReadOnly: false,
    userMembers: [],
    coworkerMembers: [],
    sokoBotMembers: [],
  })),
}));
vi.mock("@/components/chat/fetch-sidebar-room-collection", () => ({
  fetchSidebarRoom,
}));
vi.mock("@/app/chat/components/room-session-composer", () => ({
  RoomSessionComposer: ({ draftKey }: { draftKey: string }) => (
    <textarea aria-label="reply" data-draft-key={draftKey} />
  ),
}));

const ME = "user-me";

function feedItem(): ChatFeedItem {
  return {
    lane: "feed",
    reason: "mention",
    before: null,
    room: { id: "room-1", name: "launch", kind: "channel" },
    message: {
      id: "root-1",
      parentMessageId: null,
      sender: { type: "user", user: { name: "Bob" } },
      signal: null,
    } as unknown as ChatRoomMessage,
  };
}

function renderComposer(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages}>
        <FeedReplyComposer
          item={feedItem()}
          scope={{ userId: ME, workspaceId: null }}
          currentUserId={ME}
          focusOnMount={false}
          onSent={vi.fn()}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("FeedReplyComposer", () => {
  // A failed read must not stand in for the room: Reply on the next message
  // of that room reads it again.
  it("reads the room again after a failed read", async () => {
    const client = new QueryClient();
    fetchSidebarRoom.mockResolvedValueOnce(null as never);
    const first = renderComposer(client);
    expect(
      await screen.findByText("Couldn't load this chat."),
    ).toBeInTheDocument();
    first.unmount();

    renderComposer(client);

    expect(await screen.findByLabelText("reply")).toBeInTheDocument();
  });

  // Swapping the focused Retry for a loader would drop keyboard focus to the
  // page, and a second failure would leave it there.
  it("keeps focus on Try again through a failed retry", async () => {
    const user = userEvent.setup();
    let failRetry: () => void = () => undefined;
    fetchSidebarRoom
      .mockResolvedValueOnce(null as never)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            failRetry = () => resolve(null as never);
          }),
      );
    renderComposer(new QueryClient());

    const retry = await screen.findByRole("button", { name: "Try again" });
    await user.click(retry);

    expect(retry).toHaveAttribute("aria-busy", "true");
    expect(retry).toHaveFocus();
    failRetry();
    await waitFor(() => expect(retry).not.toHaveAttribute("aria-busy"));
    expect(retry).toHaveFocus();
  });

  // The Thread panel of the same root clears its draft on send; sharing it
  // would let one surface load or erase the other's unsent reply.
  it("keeps its draft apart from the Thread panel of the same message", async () => {
    renderComposer(new QueryClient());

    const reply = await screen.findByLabelText("reply");
    expect(reply.getAttribute("data-draft-key")).not.toBe(
      composeDraftKey.thread("room-1", "root-1"),
    );
  });
});
