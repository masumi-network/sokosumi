import type {
  ChatFeedItem,
  ChatRoom,
  ChatRoomMessage,
} from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  useFeedReply,
} from "./use-feed-item-actions";

const { sendMock, setLoopMock, toastErrorMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  setLoopMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("@/app/chat/signal-actions", () => ({
  setChatSignalLoopAction: setLoopMock,
}));
vi.mock("@/app/chat/actions", () => ({ sendRoomMessageAction: sendMock }));
vi.mock("sonner", () => ({ toast: { error: toastErrorMock } }));

const ME = "user-me";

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
    reason: "mention",
    before: null,
    room: { id: "room-1", name: "launch", kind: "channel" },
    message: msg,
  };
}

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </NextIntlClientProvider>
  );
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
  // its rollback must not reopen the other. A page read that started before
  // the save hands back the message open; it must still show done. Only a
  // saved Done takes the message off catch-up.
  it("rolls back only the failed save and outlasts a stale page", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    setLoopMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const client = new QueryClient();
    const catchUp = chatQueryKeys.catchUpSummary();
    client.setQueryData(catchUp, {});
    const { result } = renderHook(() => useFeedDone(), {
      wrapper: wrapperFor(client),
    });
    // Each read hands the hook the message as an old page holds it: open.
    const closedAt = (id: string) =>
      result.current.withDone(message(id)).signal?.loopClosedAt ?? null;

    act(() => {
      result.current.markDone(message("m1"));
      result.current.markDone(message("m2"));
    });
    await waitFor(() => expect(closedAt("m1")).not.toBeNull());
    expect(closedAt("m2")).not.toBeNull();

    await act(async () => {
      first.resolve({ ok: false, error: { message: null } });
    });
    await waitFor(() => expect(closedAt("m1")).toBeNull());
    expect(closedAt("m2")).not.toBeNull();
    expect(toastErrorMock).toHaveBeenCalledWith(
      messages.App.Channels.Feed.doneError,
    );
    expect(client.getQueryState(catchUp)?.isInvalidated).toBe(false);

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
    expect(client.getQueryState(catchUp)?.isInvalidated).toBe(true);
  });
});

describe("useFeedReply", () => {
  beforeEach(() => {
    sendMock.mockReset();
    toastErrorMock.mockReset();
  });

  // A failed send must hand the draft back (ok: false) and free the composer
  // for the next try; a second send while one is in flight is refused.
  it("refuses a second send in flight and hands a failed draft back", async () => {
    const pending = deferred<unknown>();
    sendMock.mockReturnValueOnce(pending.promise);
    const onSent = vi.fn();
    const { result } = renderHook(
      () =>
        useFeedReply({
          item: item(message("root")),
          currentUserId: ME,
          onSent,
        }),
      { wrapper: wrapperFor(new QueryClient()) },
    );
    const request = {
      content: "on it",
      mentionedIds: [],
      clientMessageId: "client-1",
    } as unknown as Parameters<typeof result.current.send>[0];
    const index = buildRoomMentionIndex(null, ME, "Everyone");

    let started!: boolean;
    act(() => {
      started = result.current.onBeforeSend();
    });
    expect(started).toBe(true);
    const sending = result.current.send(request, index);
    expect(result.current.onBeforeSend()).toBe(false);

    let outcome: unknown;
    await act(async () => {
      pending.resolve({ ok: false, error: { message: null } });
      outcome = await sending;
    });
    expect(outcome).toEqual({ ok: false });
    expect(onSent).not.toHaveBeenCalled();
    expect(toastErrorMock).toHaveBeenCalledWith(
      messages.App.Channels.Signals.Briefing.replyError,
    );
    expect(result.current.isSending).toBe(false);
    act(() => {
      started = result.current.onBeforeSend();
    });
    expect(started).toBe(true);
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
