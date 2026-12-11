import type { ChatRoom } from "@sokosumi/core-client";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markThreadReadAction } from "@/app/chat/actions";
import { ORGANIZATION_CHAT_ROOMS_CHANGED_EVENT } from "@/components/chat/organization-chat-events";
import { markOrganizationChatRoomReadAction } from "@/components/chat/organization-chat-list.actions";
import {
  applyRoomReadOverlays,
  clearRoomReadOverlays,
  rememberRoomRead,
} from "@/components/chat/room-read-overlay";

import { useRoomReadAttention } from "./use-room-read-attention";

vi.mock("@/app/chat/actions", () => ({ markThreadReadAction: vi.fn() }));
vi.mock("@/components/chat/organization-chat-list.actions", () => ({
  markOrganizationChatRoomReadAction: vi.fn(),
}));

function room(id = "room-1"): ChatRoom {
  return {
    id,
    organizationId: "org-1",
    organizationName: "Acme",
    name: "general",
    slug: "general",
    kind: "channel",
    isSelfDirect: false,
    isGroupDirect: false,
    isReadOnly: false,
    formerUserMembers: [],
    groupName: null,
    directKey: null,
    topic: null,
    discoverability: "public",
    createdByUserId: "user-1",
    createdAt: new Date("2026-09-07T12:00:00.000Z"),
    updatedAt: new Date("2026-09-07T12:00:00.000Z"),
    unreadCount: 4,
    unreadMentionCount: 1,
    starredAt: null,
    mutedAt: null,
    markedUnread: false,
    myAccess: "member",
    userMembers: [],
    coworkerMembers: [],
    sokoBotMembers: [],
  };
}

function options() {
  return {
    room: room(),
    committedRoomId: "room-1" as string | null,
    messagesPending: false,
    messageLoadFailed: false,
    messages: [{ id: "message-1", content: "Hello" }],
    openThreadParentId: null as string | null,
    threadMessages: [] as { id: string; content: string }[],
    isThreadLoading: false,
    transcriptAtEnd: true,
  };
}

function threadReadResult() {
  return {
    ok: true as const,
    value: { parentMessageId: "thread-1", lastReadAt: new Date() },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

let visibility: DocumentVisibilityState = "visible";

async function showTab(eventName = "visibilitychange") {
  await act(async () => {
    visibility = "visible";
    if (eventName === "focus") window.dispatchEvent(new Event("focus"));
    else document.dispatchEvent(new Event("visibilitychange"));
  });
}

describe("useRoomReadAttention", () => {
  beforeEach(() => {
    clearRoomReadOverlays();
    vi.resetAllMocks();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    vi.mocked(markOrganizationChatRoomReadAction).mockImplementation(
      async (id) => ({
        ok: true,
        value: { ...room(id), unreadCount: 0, unreadMentionCount: 0 },
      }),
    );
    vi.mocked(markThreadReadAction).mockResolvedValue(threadReadResult());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("waits for the room route to commit, even with a ready transcript", async () => {
    const props = { ...options(), openThreadParentId: "thread-1" };
    const { rerender } = renderHook(useRoomReadAttention, {
      initialProps: { ...props, committedRoomId: null as string | null },
    });
    await showTab("focus");
    expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
    expect(markThreadReadAction).not.toHaveBeenCalled();

    rerender(props);
    await waitFor(() => {
      expect(markOrganizationChatRoomReadAction).toHaveBeenCalledWith("room-1");
    });
    expect(markThreadReadAction).toHaveBeenCalledWith("room-1", "thread-1");
  });

  it("rechecks read attention on new content and room switches", async () => {
    vi.mocked(markOrganizationChatRoomReadAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", message: "failed" },
    });
    const props = options();
    const { rerender } = renderHook(useRoomReadAttention, {
      initialProps: props,
    });
    await act(async () => {});
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledExactlyOnceWith(
      "room-1",
    );

    // The failed write leaves the room eligible to retry. New metadata for
    // the same room must still wait for a read trigger.
    const renamed = { ...props, room: { ...props.room, name: "Renamed" } };
    rerender(renamed);
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);

    const messages = [
      ...props.messages,
      { id: "message-2", content: "New message" },
    ];
    rerender({ ...renamed, messages });
    await act(async () => {});
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(2);
    expect(markOrganizationChatRoomReadAction).toHaveBeenLastCalledWith(
      "room-1",
    );

    rerender({
      ...renamed,
      messages,
      room: room("room-2"),
      committedRoomId: "room-2",
    });
    await act(async () => {});
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(3);
    expect(markOrganizationChatRoomReadAction).toHaveBeenLastCalledWith(
      "room-2",
    );
  });

  it.each(["visibilitychange", "focus"])(
    "reads a hidden mount on %s without a changed message ID",
    async (eventName) => {
      visibility = "hidden";
      renderHook(() => useRoomReadAttention(options()));
      expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
      await showTab(eventName);
      expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
      await showTab(eventName);
      expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
    },
  );

  it("defers hidden room messages until visibility returns", async () => {
    const { rerender } = renderHook(useRoomReadAttention, {
      initialProps: options(),
    });
    await act(async () => {});
    vi.mocked(markOrganizationChatRoomReadAction).mockClear();
    visibility = "hidden";
    rerender({
      ...options(),
      messages: [{ id: "message-2", content: "New message" }],
    });
    expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
    await showTab();
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
  });

  it("defers a final answer with the same message ID until visible", async () => {
    const { rerender } = renderHook(useRoomReadAttention, {
      initialProps: options(),
    });
    await act(async () => {});
    vi.mocked(markOrganizationChatRoomReadAction).mockClear();
    visibility = "hidden";
    rerender({
      ...options(),
      messages: [{ id: "message-1", content: "Final answer" }],
    });
    expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
    await showTab();
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
  });

  it.each(["messages", "threadMessages"] as const)(
    "reads an earlier completed answer in %s, deferring it while hidden",
    async (field) => {
      const props = {
        ...options(),
        openThreadParentId: field === "threadMessages" ? "thread-1" : null,
        [field]: [
          { id: "earlier", content: "" },
          { id: "newest", content: "Later question" },
        ],
      };
      const { rerender } = renderHook(useRoomReadAttention, {
        initialProps: props,
      });
      await act(async () => {});
      vi.mocked(markOrganizationChatRoomReadAction).mockClear();
      const completed = {
        ...props,
        [field]: [
          { id: "earlier", content: "First answer" },
          { id: "newest", content: "Later question" },
        ],
      };
      rerender(completed);
      await act(async () => {});
      expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
      vi.mocked(markOrganizationChatRoomReadAction).mockClear();
      visibility = "hidden";
      rerender({
        ...completed,
        [field]: [
          { id: "earlier", content: "Another completed answer" },
          { id: "newest", content: "Later question" },
        ],
      });
      expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
      await showTab();
      expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["messagesPending", "messageLoadFailed"] as const)(
    "does not read on visibility or focus while %s",
    async (field) => {
      const props = { ...options(), [field]: true };
      const { rerender } = renderHook(useRoomReadAttention, {
        initialProps: props,
      });
      await showTab();
      await showTab("focus");
      expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
      rerender({ ...props, [field]: false });
      await waitFor(() =>
        expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1),
      );
    },
  );

  it("looks at hidden thread content before resyncing room attention when visible", async () => {
    visibility = "hidden";
    const props = {
      ...options(),
      openThreadParentId: "thread-1",
      threadMessages: [{ id: "reply-1", content: "Reply" }],
    };
    renderHook(() => useRoomReadAttention(props));
    expect(markThreadReadAction).not.toHaveBeenCalled();
    expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
    await showTab();
    expect(markThreadReadAction).toHaveBeenCalledWith("room-1", "thread-1");
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(markThreadReadAction).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(markOrganizationChatRoomReadAction).mock.invocationCallOrder[0],
    );
  });

  it("defers the explicit thread-open path while hidden and loading", async () => {
    visibility = "hidden";
    const props = {
      ...options(),
      openThreadParentId: "thread-1",
      isThreadLoading: true,
    };
    const { result, rerender } = renderHook(useRoomReadAttention, {
      initialProps: props,
    });
    await act(async () => {
      expect(await result.current.markThreadRead("room-1", "thread-1")).toBe(
        false,
      );
    });
    rerender({ ...props, isThreadLoading: false });
    expect(markThreadReadAction).not.toHaveBeenCalled();
    await showTab();
    expect(markThreadReadAction).toHaveBeenCalledTimes(1);
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
  });

  it("does not start a room write if the tab hides during a thread write", async () => {
    const pending =
      deferred<Awaited<ReturnType<typeof markThreadReadAction>>>();
    vi.mocked(markThreadReadAction).mockReturnValueOnce(pending.promise);
    renderHook(() =>
      useRoomReadAttention({ ...options(), openThreadParentId: "thread-1" }),
    );
    expect(markThreadReadAction).toHaveBeenCalledTimes(1);
    visibility = "hidden";
    await act(async () => pending.resolve(threadReadResult()));
    expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
    await showTab();
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
  });

  it("retries a failed thread look on focus without losing remaining thread unread", async () => {
    vi.mocked(markThreadReadAction).mockResolvedValueOnce({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", message: "failed" },
    });
    vi.mocked(markOrganizationChatRoomReadAction).mockResolvedValue({
      ok: true,
      value: { ...room(), unreadCount: 3, unreadMentionCount: 0 },
    });
    renderHook(() =>
      useRoomReadAttention({ ...options(), openThreadParentId: "thread-1" }),
    );
    await act(async () => {});
    expect(applyRoomReadOverlays([room()])[0].unreadCount).toBe(3);
    await showTab("focus");
    expect(markThreadReadAction).toHaveBeenCalledTimes(2);
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(2);
  });

  it("does not resync for an old message after a newer thread look completed", async () => {
    const pending =
      deferred<Awaited<ReturnType<typeof markThreadReadAction>>>();
    vi.mocked(markThreadReadAction).mockReturnValueOnce(pending.promise);
    const props = { ...options(), openThreadParentId: "thread-1" };
    const { rerender } = renderHook(useRoomReadAttention, {
      initialProps: props,
    });
    rerender({
      ...props,
      threadMessages: [{ id: "reply-2", content: "Reply" }],
    });
    await act(async () => {});
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(threadReadResult()));
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
  });

  it("does not start an old room write after navigation during thread look", async () => {
    const pending =
      deferred<Awaited<ReturnType<typeof markThreadReadAction>>>();
    vi.mocked(markThreadReadAction).mockReturnValueOnce(pending.promise);
    const { rerender } = renderHook(useRoomReadAttention, {
      initialProps: {
        ...options(),
        openThreadParentId: "thread-1" as string | null,
      },
    });
    rerender({ ...options(), room: room("room-2"), committedRoomId: "room-2" });
    await act(async () => pending.resolve(threadReadResult()));
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledWith("room-2");
  });

  it("does not resync a closed thread when its opening read resolves", async () => {
    const pending =
      deferred<Awaited<ReturnType<typeof markThreadReadAction>>>();
    vi.mocked(markThreadReadAction).mockReturnValueOnce(pending.promise);
    const props = {
      ...options(),
      openThreadParentId: "thread-1" as string | null,
      isThreadLoading: true,
    };
    const { result, rerender } = renderHook(useRoomReadAttention, {
      initialProps: props,
    });
    let completion!: Promise<boolean>;
    act(() => {
      completion = result.current.markThreadRead("room-1", "thread-1");
    });
    rerender({ ...props, openThreadParentId: null });
    await act(async () => {
      pending.resolve(threadReadResult());
      await completion;
    });
    expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
  });

  it("defers post-thread resync while hidden and retains leftover thread unread", async () => {
    const { result } = renderHook(() => useRoomReadAttention(options()));
    await act(async () => {});
    vi.mocked(markOrganizationChatRoomReadAction).mockClear();
    vi.mocked(markOrganizationChatRoomReadAction).mockResolvedValue({
      ok: true,
      value: { ...room(), unreadCount: 3, unreadMentionCount: 0 },
    });
    visibility = "hidden";
    await act(async () =>
      result.current.syncRoomAttentionAfterThreadLook("room-1"),
    );
    expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
    await showTab();
    expect(applyRoomReadOverlays([room()])[0].unreadCount).toBe(3);
  });

  it("keeps the marker through a post-thread sync above the end, so the Thread is not Looked again", async () => {
    const props = {
      ...options(),
      openThreadParentId: "thread-1" as string | null,
      transcriptAtEnd: false,
    };
    const { result, rerender } = renderHook(useRoomReadAttention, {
      initialProps: props,
    });
    await act(async () => {});
    expect(markThreadReadAction).toHaveBeenCalledTimes(1);

    await act(async () =>
      result.current.syncRoomAttentionAfterThreadLook("room-1"),
    );
    await showTab("focus");

    expect(markThreadReadAction).toHaveBeenCalledTimes(1);
    expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();

    rerender({ ...props, transcriptAtEnd: true });
    await act(async () => {});
    expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(1);
  });

  it("tells the sidebar about a Look above the end, where the room is not read", async () => {
    const changes: unknown[] = [];
    const record = (event: Event) =>
      changes.push((event as CustomEvent).detail);
    window.addEventListener(ORGANIZATION_CHAT_ROOMS_CHANGED_EVENT, record);
    try {
      renderHook(() =>
        useRoomReadAttention({
          ...options(),
          openThreadParentId: "thread-1",
          transcriptAtEnd: false,
        }),
      );
      await act(async () => {});

      expect(markThreadReadAction).toHaveBeenCalledTimes(1);
      expect(markOrganizationChatRoomReadAction).not.toHaveBeenCalled();
      // The sidebar's inset Thread row only drops once it refetches the room.
      expect(changes).toEqual([{ collections: ["active"], roomId: "room-1" }]);
    } finally {
      window.removeEventListener(ORGANIZATION_CHAT_ROOMS_CHANGED_EVENT, record);
    }
  });

  it("does not let an older failed request replace a newer successful read", async () => {
    const pending =
      deferred<
        Awaited<ReturnType<typeof markOrganizationChatRoomReadAction>>
      >();
    vi.mocked(markOrganizationChatRoomReadAction).mockReturnValueOnce(
      pending.promise,
    );
    const { rerender } = renderHook(useRoomReadAttention, {
      initialProps: options(),
    });
    vi.mocked(markOrganizationChatRoomReadAction).mockResolvedValue({
      ok: true,
      value: { ...room(), unreadCount: 2, unreadMentionCount: 0 },
    });
    rerender({
      ...options(),
      messages: [{ id: "message-2", content: "New message" }],
    });
    await act(async () => {});
    await act(async () =>
      pending.resolve({
        ok: false,
        error: { code: "INTERNAL_SERVER_ERROR", message: "failed" },
      }),
    );
    expect(applyRoomReadOverlays([room()])[0].unreadCount).toBe(2);
  });

  it("restores prior attention after rejection even after unmount", async () => {
    const pending =
      deferred<
        Awaited<ReturnType<typeof markOrganizationChatRoomReadAction>>
      >();
    vi.mocked(markOrganizationChatRoomReadAction).mockReturnValueOnce(
      pending.promise,
    );
    const dispatch = vi.spyOn(window, "dispatchEvent");
    const { unmount } = renderHook(() => useRoomReadAttention(options()));
    expect(applyRoomReadOverlays([room()])[0].unreadCount).toBe(0);
    unmount();
    await act(async () =>
      pending.resolve({
        ok: false,
        error: { code: "INTERNAL_SERVER_ERROR", message: "failed" },
      }),
    );
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "organization-chat-room-read",
        detail: expect.objectContaining({
          room: expect.objectContaining({ unreadCount: 4 }),
        }),
      }),
    );
    expect(applyRoomReadOverlays([room()])[0].unreadCount).toBe(4);
  });
  it.each(["failed result", "rejected request"])(
    "restores settled attention when overlapping reads end with a %s",
    async (failure) => {
      type ReadResult = Awaited<
        ReturnType<typeof markOrganizationChatRoomReadAction>
      >;
      const first = Promise.withResolvers<ReadResult>();
      const second = Promise.withResolvers<ReadResult>();
      vi.mocked(markOrganizationChatRoomReadAction)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const dispatch = vi.spyOn(window, "dispatchEvent");
      // A prior successful read left thread unread; the room props are stale.
      rememberRoomRead({ ...room(), unreadCount: 2 });
      const { rerender } = renderHook(useRoomReadAttention, {
        initialProps: options(),
      });
      rerender({
        ...options(),
        messages: [{ id: "message-2", content: "New message" }],
      });
      expect(markOrganizationChatRoomReadAction).toHaveBeenCalledTimes(2);
      await act(async () => {
        const error = {
          ok: false as const,
          error: { code: "INTERNAL_SERVER_ERROR" as const, message: "failed" },
        };
        first.resolve(error);
        if (failure === "failed result") second.resolve(error);
        else second.reject(new Error("failed"));
      });
      const event = dispatch.mock.calls.at(-1)?.[0] as CustomEvent<{
        room: ChatRoom;
      }>;
      expect(event.detail.room.unreadCount).toBe(2);
      expect(applyRoomReadOverlays([room()])[0].unreadCount).toBe(2);
    },
  );

  it("preserves rollback attention across a remount while the first read is pending", async () => {
    type ReadResult = Awaited<
      ReturnType<typeof markOrganizationChatRoomReadAction>
    >;
    const first = Promise.withResolvers<ReadResult>();
    const second = Promise.withResolvers<ReadResult>();
    vi.mocked(markOrganizationChatRoomReadAction)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const dispatch = vi.spyOn(window, "dispatchEvent");
    const { unmount } = renderHook(() => useRoomReadAttention(options()));
    unmount();
    renderHook(() => useRoomReadAttention(options()));
    await act(async () => {
      const error = {
        ok: false as const,
        error: { code: "INTERNAL_SERVER_ERROR" as const, message: "failed" },
      };
      second.resolve(error);
      first.resolve(error);
    });
    const event = dispatch.mock.calls.at(-1)?.[0] as CustomEvent<{
      room: ChatRoom;
    }>;
    expect(event.detail.room.unreadCount).toBe(4);
    expect(applyRoomReadOverlays([room()])[0].unreadCount).toBe(4);
  });
  it("preserves restored activity through the failure notification listener", async () => {
    const settled = {
      ...room(),
      updatedAt: new Date("2026-09-07T12:05:00.000Z"),
      unreadCount: 2,
    };
    rememberRoomRead(settled);
    vi.mocked(markOrganizationChatRoomReadAction).mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", message: "failed" },
    });
    function handleRead(event: Event) {
      const { room: updatedRoom } = (event as CustomEvent<{ room: ChatRoom }>)
        .detail;
      rememberRoomRead(updatedRoom);
    }
    // Both sidebar consumers repeat room-read events into the shared store.
    window.addEventListener("organization-chat-room-read", handleRead);
    try {
      renderHook(() => useRoomReadAttention(options()));
      await act(async () => {});
      expect(
        applyRoomReadOverlays([
          {
            ...room(),
            updatedAt: new Date("2026-09-07T12:03:00.000Z"),
          },
        ])[0].unreadCount,
      ).toBe(2);
    } finally {
      window.removeEventListener("organization-chat-room-read", handleRead);
    }
  });

  it("reports every Look that reaches Core, including the automatic one", async () => {
    const onThreadLooked = vi.fn();
    visibility = "hidden";
    const { result } = renderHook(() =>
      useRoomReadAttention({
        ...options(),
        openThreadParentId: "thread-1",
        onThreadLooked,
      }),
    );

    // Hidden tab: the automatic read is refused, so nothing has been looked.
    expect(onThreadLooked).not.toHaveBeenCalled();

    await showTab("focus");
    expect(markThreadReadAction).toHaveBeenCalledWith("room-1", "thread-1");
    expect(onThreadLooked).toHaveBeenCalledTimes(1);
    // Names the thread, so the transcript can clear that parent's reply bar.
    expect(onThreadLooked).toHaveBeenCalledWith("thread-1");

    // An asked-for Look reports too, and a refused one never does.
    vi.mocked(markThreadReadAction).mockResolvedValueOnce({
      ok: false,
      error: { message: "nope", code: "BAD_INPUT" },
    } as Awaited<ReturnType<typeof markThreadReadAction>>);
    await act(async () => {
      await result.current.markThreadRead("room-1", "thread-1");
    });
    expect(onThreadLooked).toHaveBeenCalledTimes(1);
  });
});
