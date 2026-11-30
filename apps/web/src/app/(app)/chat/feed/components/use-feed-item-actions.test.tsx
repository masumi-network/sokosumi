import type {
  ChatFeed,
  ChatFeedItem,
  ChatRoom,
  ChatRoomMessage,
} from "@sokosumi/core-client";
import {
  type InfiniteData,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROOM_MENTION_ALL_ID } from "@/app/chat/components/room-helpers";
import { buildRoomMentionIndex } from "@/app/chat/components/room-mention-index";
import messages from "@/messages/en.json";
import { chatQueryKeys } from "@/queries/chat";

import {
  canMarkFeedMessageDone,
  feedReplySend,
  useFeedDone,
} from "./use-feed-item-actions";

const { setLoopMock, toastErrorMock } = vi.hoisted(() => ({
  setLoopMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("@/app/chat/signal-actions", () => ({
  setChatSignalLoopAction: setLoopMock,
}));
vi.mock("@/app/chat/actions", () => ({ sendRoomMessageAction: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastErrorMock } }));

const ME = "user-me";
const SCOPE = { userId: ME, workspaceId: "org-1" };

function message(id: string, overrides: Partial<ChatRoomMessage> = {}) {
  return {
    id,
    parentMessageId: null,
    signal: {
      tags: ["question"],
      addressedUserIds: [ME],
      loopClosedAt: null,
    },
    ...overrides,
  } as unknown as ChatRoomMessage;
}

function item(msg: ChatRoomMessage): ChatFeedItem {
  return {
    lane: "feed",
    room: { id: "room-1", name: "launch", kind: "channel" },
    message: msg,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("canMarkFeedMessageDone", () => {
  it("offers Done only on an open message that waits on this reader", () => {
    expect(canMarkFeedMessageDone(message("m"), ME)).toBe(true);
    expect(canMarkFeedMessageDone(message("m"), "user-other")).toBe(false);
    expect(
      canMarkFeedMessageDone(
        message("m", {
          signal: {
            tags: ["question"],
            addressedUserIds: [ME],
            loopClosedAt: new Date(),
          },
        } as Partial<ChatRoomMessage>),
        ME,
      ),
    ).toBe(false);
  });
});

describe("useFeedDone", () => {
  beforeEach(() => {
    setLoopMock.mockReset();
    toastErrorMock.mockReset();
  });

  // Two Done clicks in flight: the one that fails must come back open, and
  // its rollback must not reopen the other.
  it("rolls back only the message whose save failed", async () => {
    const client = new QueryClient();
    const key = chatQueryKeys.feedPages(SCOPE);
    client.setQueryData<InfiniteData<ChatFeed, string | undefined>>(key, {
      pages: [
        {
          items: [item(message("m1")), item(message("m2"))],
          nextCursor: null,
          unreadCount: 2,
        },
      ],
      pageParams: [undefined],
    });
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    setLoopMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale="en" messages={messages}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </NextIntlClientProvider>
    );
    const { result } = renderHook(() => useFeedDone(SCOPE), { wrapper });
    const closedAt = (id: string) =>
      client
        .getQueryData<InfiniteData<ChatFeed>>(key)
        ?.pages[0]?.items.find((entry) => entry.message.id === id)?.message
        .signal?.loopClosedAt ?? null;

    act(() => {
      result.current(message("m1"));
      result.current(message("m2"));
    });
    await waitFor(() => expect(closedAt("m1")).not.toBeNull());
    expect(closedAt("m2")).not.toBeNull();

    await act(async () => {
      first.resolve({ ok: false, error: { message: null } });
    });
    await waitFor(() => expect(closedAt("m1")).toBeNull());
    expect(closedAt("m2")).not.toBeNull();
    expect(toastErrorMock).toHaveBeenCalledWith(
      messages.App.Channels.Signals.error,
    );

    const saved = message("m2", {
      signal: {
        tags: ["question"],
        addressedUserIds: [ME],
        loopClosedAt: new Date("2026-11-30T10:00:00Z"),
      },
    } as Partial<ChatRoomMessage>);
    await act(async () => {
      second.resolve({ ok: true, value: saved });
    });
    await waitFor(() =>
      expect(closedAt("m2")).toEqual(new Date("2026-11-30T10:00:00Z")),
    );
    expect(closedAt("m1")).toBeNull();
  });
});

describe("feedReplySend", () => {
  const roster = {
    kind: "channel",
    userMembers: [
      { id: ME, name: "Me", email: "me@example.test", image: null },
      { id: "user-ana", name: "Ana", email: "ana@example.test", image: null },
    ],
    coworkerMembers: [
      { id: "cw-1", name: "Writer", slug: "writer", image: null },
    ],
    sokoBotMembers: [{ id: "bot-1", name: "Ops Bot", image: null }],
  } as unknown as ChatRoom;
  const index = buildRoomMentionIndex(roster, ME, "Everyone");
  const request = {
    content: "@all:all on it, @Ana",
    mentionedIds: [ROOM_MENTION_ALL_ID, "user-ana", "cw-1", "bot-1", ME],
    clientMessageId: "client-1",
  };

  it("answers a top-level message in its own Thread, with each mention in its list", () => {
    expect(feedReplySend(item(message("root")), request, index, ME)).toEqual({
      roomId: "room-1",
      // @all travels in the text; it is no member id.
      content: "@all:all on it, @Ana",
      mentionedCoworkerIds: ["cw-1"],
      options: {
        parentMessageId: "root",
        mentionedUserIds: ["user-ana"],
        mentionedSokoBotIds: ["bot-1"],
        clientMessageId: "client-1",
      },
    });
  });

  it("answers a reply in the Thread it belongs to", () => {
    const reply = message("reply-2", { parentMessageId: "root" });
    expect(
      feedReplySend(item(reply), request, index, ME).options.parentMessageId,
    ).toBe("root");
  });
});
