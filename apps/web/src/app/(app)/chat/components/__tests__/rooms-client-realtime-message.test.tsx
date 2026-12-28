import "./rooms-client-harness";
import type { ChatRoomMessage } from "@sokosumi/core-client";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ChatRoomMessageEventData,
  chatRoomMessageEventDataSchema,
} from "@/lib/ably/schema";
import { RoomsClient } from "../rooms-client";
import type { ThreadPanel } from "../thread-panel";
import {
  channelRoom,
  coworkerParticipant,
  listThreadMessagesAction,
  listUnreadThreadReplyCountsAction,
  markThreadReadAction,
  mockIsStreaming,
  renderWithQueryClient,
  roomsClientBaseProps,
  useChatRoomRealtimeMock,
} from "./rooms-client-harness";

/**
 * Drives the handler RoomsClient hands to `useChatRoomRealtime`: each event
 * shape reaches the room rows, the open thread, or only the unread count.
 */

vi.mock("@/app/chat/components/room-search-panel", () => ({
  RoomSearchPanel: () => null,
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
  RoomSessionComposer: () => null,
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
      data-testid="room-row"
      data-message-id={message.id}
      data-reactions={message.reactions.length}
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
    parentMessage,
    replies,
  }: ComponentProps<typeof ThreadPanel>) => (
    <div data-testid="thread-panel">
      <span
        data-testid="thread-parent"
        data-reactions={parentMessage?.reactions.length}
      >
        {parentMessage?.content}
      </span>
      {replies.map((reply) => (
        <span
          key={reply.id}
          data-testid="thread-reply"
          data-reactions={reply.reactions.length}
        >
          {`${reply.id}:${reply.content}`}
        </span>
      ))}
    </div>
  ),
}));
vi.mock("../edit-channel-dialog", () => ({
  EditChannelDialog: () => null,
}));

function message(
  id: string,
  overrides: Partial<ChatRoomMessage> = {},
): ChatRoomMessage {
  return {
    id,
    roomId: "room-channel",
    parentMessageId: null,
    content: `body ${id}`,
    createdAt: new Date("2026-07-01T12:01:00.000Z"),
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
        name: "Grace",
        email: "grace@example.com",
        image: null,
        presence: "online",
      },
    },
    ...overrides,
  };
}

const reply = (id: string, overrides: Partial<ChatRoomMessage> = {}) =>
  message(id, { parentMessageId: "p1", ...overrides });

function parse(data: unknown): ChatRoomMessageEventData {
  return chatRoomMessageEventDataSchema.parse(JSON.parse(JSON.stringify(data)));
}

async function deliver(data: unknown) {
  const onMessage = useChatRoomRealtimeMock.mock.calls.at(-1)?.[0].onMessage;
  await act(async () => onMessage(parse(data)));
}

function rowContents() {
  return screen
    .getAllByTestId("room-row")
    .map((row) => `${row.getAttribute("data-message-id")}:${row.textContent}`);
}

function replyContents() {
  return screen.queryAllByTestId("thread-reply").map((row) => row.textContent);
}

const reaction = {
  emoji: "+1",
  count: 1,
  reactedByCurrentUser: false,
  users: [],
};

describe("RoomsClient realtime message handler", () => {
  beforeEach(() => {
    listUnreadThreadReplyCountsAction.mockClear();
    markThreadReadAction.mockReset().mockResolvedValue({
      ok: true as const,
      value: { lookedAt: new Date().toISOString() },
    });
    listThreadMessagesAction.mockReset().mockResolvedValue({
      ok: true as const,
      value: { messages: [reply("r1"), reply("r2")], nextCursor: null },
    });
  });

  async function openThread() {
    renderWithQueryClient(
      <RoomsClient
        {...roomsClientBaseProps({
          messages: [
            message("p1", { threadReplyCount: 2 }),
            message("m2", { createdAt: new Date("2026-07-01T12:02:00.000Z") }),
          ],
        })}
      />,
    );
    const parentRow = screen
      .getAllByTestId("room-row")
      .find((row) => row.getAttribute("data-message-id") === "p1");
    if (!parentRow) throw new Error("parent row missing");
    fireEvent.click(parentRow);
    await waitFor(() => {
      expect(replyContents()).toEqual(["r1:body r1", "r2:body r2"]);
    });
  }

  it("applies a deleted id envelope to the room and the open thread", async () => {
    await openThread();

    await deliver({
      eventType: "delete",
      messageId: "r1",
      roomId: "room-channel",
      parentMessageId: "p1",
    });
    await deliver({
      eventType: "delete",
      messageId: "m2",
      roomId: "room-channel",
      parentMessageId: null,
    });

    // A deleted message with no replies leaves both lists.
    expect(replyContents()).toEqual(["r2:body r2"]);
    expect(rowContents()).toEqual(["p1:body p1"]);
  });

  it("patches a loaded reply and the thread parent, and invents no row", async () => {
    await openThread();

    await deliver({
      eventType: "reaction",
      messageId: "r2",
      roomId: "room-channel",
      parentMessageId: "p1",
      patch: { reactions: [reaction] },
    });
    await deliver({
      eventType: "reaction",
      messageId: "p1",
      roomId: "room-channel",
      parentMessageId: null,
      patch: { reactions: [reaction] },
    });
    await deliver({
      eventType: "reaction",
      messageId: "not-loaded",
      roomId: "room-channel",
      parentMessageId: null,
      patch: { reactions: [reaction] },
    });

    expect(
      screen
        .getAllByTestId("thread-reply")
        .map((row) => row.getAttribute("data-reactions")),
    ).toEqual(["0", "1"]);
    expect(
      screen
        .getAllByTestId("room-row")
        .map((row) => row.getAttribute("data-reactions")),
    ).toEqual(["1", "0"]);
    expect(
      screen.getByTestId("thread-parent").getAttribute("data-reactions"),
    ).toBe("1");
    expect(rowContents()).toEqual(["p1:body p1", "m2:body m2"]);
  });

  it("puts a live reply in the open thread and never in the room", async () => {
    await openThread();

    await deliver({ eventType: "create", message: reply("r3") });

    expect(replyContents()).toEqual(["r1:body r1", "r2:body r2", "r3:body r3"]);
    expect(rowContents()).toEqual(["p1:body p1", "m2:body m2"]);
  });

  it("moves the unread thread count while a coworker streams, and holds the transcript", async () => {
    mockIsStreaming.mockReturnValue(true);
    const roomId = "room-coworker";
    renderWithQueryClient(
      <RoomsClient
        {...roomsClientBaseProps({
          rooms: [
            channelRoom({
              id: roomId,
              name: "Ada, Eve",
              slug: "direct",
              kind: "direct",
              discoverability: "private",
              coworkerMembers: [coworkerParticipant("coworker-1", "Eve")],
            }),
          ],
          selectedRoomId: roomId,
          messages: [message("m1", { roomId })],
        })}
      />,
    );
    await waitFor(() => {
      expect(listUnreadThreadReplyCountsAction).toHaveBeenCalledTimes(1);
    });

    await deliver({
      eventType: "create",
      message: message("r9", { roomId, parentMessageId: "m1" }),
    });
    await deliver({ eventType: "create", message: message("m2", { roomId }) });

    await waitFor(() => {
      expect(listUnreadThreadReplyCountsAction).toHaveBeenCalledTimes(2);
    });
    expect(rowContents()).toEqual(["m1:body m1"]);
  });
});
