import "./rooms-client-harness";
import { act, fireEvent, screen } from "@testing-library/react";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
} from "react";
import { describe, expect, it, vi } from "vitest";
import type {
  RoomSessionComposerHandle,
  RoomSessionSendRequest,
} from "../room-session-composer";
import {
  channelRoom,
  renderRoomsClient,
  sampleMessage,
  sendRoomMessageAction,
  userParticipant,
} from "./rooms-client-harness";

const addMention = vi.fn();
const catchUpMounts = vi.fn();

vi.mock("@/components/chat/signals/room-catch-up-line", () => ({
  RoomCatchUpLine: () => {
    useEffect(() => {
      catchUpMounts();
    }, []);
    return <div>catch-up</div>;
  },
}));

vi.mock("@/app/chat/components/room-search-panel", () => ({
  RoomSearchPanel: () => null,
}));

vi.mock("@/app/chat/components/unread-threads-panel", () => ({
  UnreadThreadsPanel: () => null,
}));

vi.mock("../room-message-row", () => ({
  ChatMessageRow: ({ message }: { message: { id: string } }) => (
    <div>{message.id}</div>
  ),
}));

vi.mock("../room-session-composer", () => ({
  RoomSessionComposer: ({
    ref,
    aboveCard,
    onSend,
  }: {
    ref?: Ref<RoomSessionComposerHandle>;
    aboveCard?: ReactNode;
    onSend: (request: RoomSessionSendRequest) => unknown;
  }) => {
    useImperativeHandle(ref, () => ({
      attachFiles: () => undefined,
      focus: () => undefined,
      focusAtEnd: () => undefined,
      addText: () => undefined,
      addMention,
    }));
    return (
      <div data-testid="room-session-composer">
        {aboveCard}
        <button
          type="button"
          onClick={() =>
            onSend({
              content: "Hi, what is your name?",
              attachments: [],
              mentionedIds: [],
              clientMessageId: "client-1",
            })
          }
        >
          send
        </button>
      </div>
    );
  },
}));

const BOT_ID = "01a2262c-0000-7000-8000-000000000001";

function botRoom(sharedRoomId: string | null) {
  return channelRoom({
    name: "Studio Helper",
    userMembers: [userParticipant("user-1", "Ada")],
    sokoBotMembers: [
      {
        id: BOT_ID,
        name: "Studio Helper",
        caption: null,
        image: null,
        avatarSeed: null,
        ownerUserId: null,
        scope: "workspace",
        sharedRoomId,
        presence: "online",
      },
    ],
  });
}

const myPlainMessage = {
  ...sampleMessage("Hi, what is your name?"),
  sender: { type: "user" as const, user: userParticipant("user-1", "Ada") },
};

describe("RoomsClient in a shared bot's own room", () => {
  it("says my plain message needs a mention and mentions the bot on request", () => {
    renderRoomsClient({
      rooms: [botRoom("room-channel")],
      selectedRoomId: "room-channel",
      messages: [myPlainMessage],
    });

    expect(screen.getByText("answersWhenMentioned")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "mention" }));
    expect(addMention).toHaveBeenCalledWith(`@${BOT_ID}:studio-helper`);
  });

  it("keeps a busy room's catch-up line through my send and shows the hint beside it", async () => {
    sendRoomMessageAction.mockReturnValue(new Promise(() => {}));
    renderRoomsClient({
      rooms: [{ ...botRoom("room-channel"), unreadCount: 8 }],
      selectedRoomId: "room-channel",
      messages: [],
    });
    expect(screen.getByText("catch-up")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "send" }));
      await Promise.resolve();
    });

    expect(screen.getByText("answersWhenMentioned")).toBeInTheDocument();
    expect(screen.getByText("catch-up")).toBeInTheDocument();
    expect(catchUpMounts).toHaveBeenCalledTimes(1);
  });

  it("says nothing in another room the bot is in", () => {
    renderRoomsClient({
      rooms: [botRoom("room-elsewhere")],
      selectedRoomId: "room-channel",
      messages: [myPlainMessage],
    });

    expect(screen.queryByText("answersWhenMentioned")).not.toBeInTheDocument();
  });
});
