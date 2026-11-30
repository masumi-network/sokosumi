import type { ChatFeedItem, ChatRoomMessage } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { composeDraftKey } from "@/app/chat/utils/compose-draft-storage";
import messages from "@/messages/en.json";

import { FeedReplyComposer } from "./feed-reply-composer";

vi.mock("@/components/chat/fetch-sidebar-room-collection", () => ({
  fetchSidebarRoom: async (id: string) => ({
    id,
    kind: "channel",
    isReadOnly: false,
    userMembers: [],
    coworkerMembers: [],
    sokoBotMembers: [],
  }),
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
    room: { id: "room-1", name: "launch", kind: "channel" },
    message: {
      id: "root-1",
      parentMessageId: null,
      signal: null,
    } as unknown as ChatRoomMessage,
  };
}

describe("FeedReplyComposer", () => {
  // The Thread panel of the same root clears its draft on send; sharing it
  // would let one surface load or erase the other's unsent reply.
  it("keeps its draft apart from the Thread panel of the same message", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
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

    const reply = await screen.findByLabelText("reply");
    expect(reply.getAttribute("data-draft-key")).not.toBe(
      composeDraftKey.thread("room-1", "root-1"),
    );
  });
});
