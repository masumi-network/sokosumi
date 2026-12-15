import "./rooms-client-harness";
import type { ChatRoomMessage } from "@sokosumi/core-client";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { type ReactNode, type Ref, useImperativeHandle } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RoomComposerHandle } from "../room-composer";
import { RoomsClient } from "../rooms-client";
import type { ThreadPanel } from "../thread-panel";
import {
  listThreadMessagesAction,
  markOrganizationChatRoomReadAction,
  markThreadReadAction,
  mockSearch,
  renderWithQueryClient,
  roomsClientBaseProps,
  sendRoomMessageAction,
} from "./rooms-client-harness";

const { mockSearchHit } = vi.hoisted(() => ({
  mockSearchHit: { current: null as ChatRoomMessage | null },
}));

vi.mock("@/app/chat/components/room-search-panel", () => ({
  RoomSearchPanel: ({
    onJumpToMessage,
  }: {
    onJumpToMessage: (hit: ChatRoomMessage) => void;
  }) => {
    const hit = mockSearchHit.current;
    return hit ? (
      <button
        type="button"
        data-testid="search-hit"
        onClick={() => {
          onJumpToMessage(hit);
        }}
      />
    ) : null;
  },
}));

vi.mock("@/app/chat/components/unread-threads-panel", () => ({
  UnreadThreadsPanel: () => null,
}));

vi.mock("../room-file-drop-zone", () => ({
  RoomFileDropZone: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("../room-session-composer", () => ({
  RoomSessionComposer: ({ ref }: { ref?: Ref<RoomComposerHandle> }) => {
    useImperativeHandle(ref, () => ({
      attachFiles: () => undefined,
      focus: () => undefined,
    }));
    return <div data-testid="room-session-composer" />;
  },
}));

vi.mock("../room-message-row", () => ({
  ChatMessageRow: ({
    message,
    onOpenThread,
  }: {
    message: ChatRoomMessage;
    onOpenThread?: (message: ChatRoomMessage) => void;
  }) => (
    <button
      type="button"
      data-testid={`open-thread-${message.id}`}
      onClick={() => onOpenThread?.(message)}
    >
      {message.content}
    </button>
  ),
}));

vi.mock("../thread-list-panel", () => ({
  ThreadListPanel: () => null,
}));

vi.mock("../thread-panel", () => ({
  ThreadPanel: ({
    isLoading,
    replies,
    onSendReply,
  }: React.ComponentProps<typeof ThreadPanel>) => (
    <div data-testid="thread-panel">
      <span data-testid="thread-loading">{String(isLoading)}</span>
      <span data-testid="thread-reply-ids">
        {replies.map((reply) => reply.id).join(",")}
      </span>
      <button
        type="button"
        data-testid="thread-send"
        onClick={() =>
          onSendReply(
            {
              content: "Sent from history",
              clientMessageId: crypto.randomUUID(),
              attachments: [],
              mentionedIds: [],
            },
            null,
          )
        }
      >
        send
      </button>
    </div>
  ),
}));

vi.mock("../edit-channel-dialog", () => ({
  EditChannelDialog: () => null,
}));

function parentMessage(): ChatRoomMessage {
  return {
    id: "parent-1",
    roomId: "room-channel",
    parentMessageId: null,
    content: "Parent with replies",
    createdAt: new Date("2026-07-01T12:01:00.000Z"),
    editedAt: null,
    pinnedAt: null,
    deletedAt: null,
    mentions: [],
    reactions: [],
    threadReplyCount: 2,
    threadLastReplyAt: new Date("2026-07-01T12:02:00.000Z"),
    metadata: null,
    quote: null,
    membership: null,
    groupNameChange: null,
    unfurls: null,
    sender: {
      type: "user",
      user: {
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    },
  };
}

function replyMessage(id: string): ChatRoomMessage {
  return {
    ...parentMessage(),
    id,
    parentMessageId: "parent-1",
    content: `Reply ${id}`,
    threadReplyCount: 0,
    threadLastReplyAt: null,
  };
}

type ThreadPageResult = {
  ok: true;
  value: { messages: ChatRoomMessage[]; nextCursor: string | null };
};

const baseProps = roomsClientBaseProps({ messages: [parentMessage()] });

function replyIds(): string[] {
  const text = screen.getByTestId("thread-reply-ids").textContent ?? "";
  return text.length > 0 ? text.split(",") : [];
}

describe("RoomsClient replies sent from a historical thread window", () => {
  beforeEach(() => {
    mockSearchHit.current = replyMessage("r-old");
    mockSearch.current = "";
    markThreadReadAction.mockReset();
    markThreadReadAction.mockResolvedValue({
      ok: true as const,
      value: { lookedAt: new Date().toISOString() },
    });
    listThreadMessagesAction.mockReset();
    markOrganizationChatRoomReadAction.mockReset();
    markOrganizationChatRoomReadAction.mockResolvedValue({
      ok: true as const,
      value: {
        id: "room-channel",
        unreadCount: 0,
        unreadMentionCount: 0,
        markedUnread: false,
      },
    });
    // Sends stay in flight, so each reply is still a pending row.
    sendRoomMessageAction.mockReset();
    sendRoomMessageAction.mockImplementation(() => new Promise(() => {}));
  });

  it("keeps both pending replies when two quick sends each swap in the live page", async () => {
    const livePages: Array<(value: ThreadPageResult) => void> = [];
    let holdLive = false;
    listThreadMessagesAction.mockImplementation(
      async (_roomId, _parentId, options?: { around?: string }) => {
        if (options?.around) {
          return {
            ok: true as const,
            value: { messages: [replyMessage("r-old")], nextCursor: "c-old" },
          };
        }
        if (!holdLive) {
          return {
            ok: true as const,
            value: { messages: [replyMessage("r-live")], nextCursor: null },
          };
        }
        return new Promise<ThreadPageResult>((resolve) => {
          livePages.push(resolve);
        });
      },
    );

    renderWithQueryClient(<RoomsClient {...baseProps} />);
    fireEvent.click(screen.getByTestId("open-thread-parent-1"));
    await waitFor(() => {
      expect(screen.getByTestId("thread-loading").textContent).toBe("false");
    });

    fireEvent.click(screen.getByTestId("search-hit"));
    await waitFor(() => {
      expect(replyIds()).toEqual(["r-old"]);
    });
    holdLive = true;

    // Both sends start from the historical window, so each one fetches the
    // live page before it adds its pending row.
    fireEvent.click(screen.getByTestId("thread-send"));
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() => {
      expect(livePages).toHaveLength(2);
    });

    const livePage: ThreadPageResult = {
      ok: true,
      value: { messages: [replyMessage("r-live")], nextCursor: null },
    };
    await act(async () => {
      livePages[0]?.(livePage);
    });
    await act(async () => {
      livePages[1]?.(livePage);
    });

    await waitFor(() => {
      expect(replyIds()).toHaveLength(3);
    });
    const ids = replyIds();
    expect(ids[0]).toBe("r-live");
    expect(ids.filter((id) => id !== "r-live")).toHaveLength(2);
  });

  it("keeps a pending reply when a search jump swaps in a historical window", async () => {
    let resolveAround!: (value: ThreadPageResult) => void;
    listThreadMessagesAction.mockImplementation(
      async (_roomId, _parentId, options?: { around?: string }) => {
        if (options?.around) {
          return new Promise<ThreadPageResult>((resolve) => {
            resolveAround = resolve;
          });
        }
        return {
          ok: true as const,
          value: { messages: [replyMessage("r-live")], nextCursor: null },
        };
      },
    );

    renderWithQueryClient(<RoomsClient {...baseProps} />);
    fireEvent.click(screen.getByTestId("open-thread-parent-1"));
    await waitFor(() => {
      expect(screen.getByTestId("thread-loading").textContent).toBe("false");
    });

    fireEvent.click(screen.getByTestId("search-hit"));
    await waitFor(() => {
      expect(listThreadMessagesAction).toHaveBeenCalledWith(
        "room-channel",
        "parent-1",
        { around: "r-old" },
      );
    });

    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() => {
      expect(replyIds()).toHaveLength(2);
    });

    await act(async () => {
      resolveAround({
        ok: true,
        value: { messages: [replyMessage("r-old")], nextCursor: "c-old" },
      });
    });

    await waitFor(() => {
      expect(replyIds()[0]).toBe("r-old");
    });
    expect(replyIds()).toHaveLength(2);
  });
});
