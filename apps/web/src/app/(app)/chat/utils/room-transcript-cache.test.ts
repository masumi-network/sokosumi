import type { ChatRoom, ChatRoomMessage } from "@sokosumi/core-client";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchRoomMessages } from "@/components/chat/fetch-room-messages";
import { rememberPinnedRooms } from "@/components/chat/remembered-pinned-rooms";
import {
  noteChatReadThrottled,
  resetChatReadThrottleForTests,
} from "@/lib/chat/chat-read-throttle";
import { chatQueryKeys } from "@/queries/chat";
import { RoomTranscriptCache } from "./room-transcript-cache";

vi.mock("@/components/chat/fetch-room-messages", () => ({
  fetchRoomMessages: vi.fn(),
}));

const activeCaches: RoomTranscriptCache[] = [];

function createTestCache(
  userId = "reader",
  workspaceId: string | null = "workspace",
) {
  const cache = new RoomTranscriptCache(new QueryClient(), userId, workspaceId);
  activeCaches.push(cache);
  return cache;
}

afterEach(() => {
  for (const cache of activeCaches.splice(0)) {
    cache.clear();
    cache.client.clear();
  }
});

function message(index: number): ChatRoomMessage {
  return {
    id: `m${index}`,
    roomId: "room",
    parentMessageId: null,
    content: `Message ${index}`,
    createdAt: new Date(index * 1000),
    deletedAt: null,
    editedAt: null,
    pinnedAt: null,
    sender: { type: "unknown" },
    mentions: [],
    reactions: [],
    threadReplyCount: 0,
    threadLastReplyAt: null,
    metadata: null,
    quote: null,
    membership: null,
    groupNameChange: null,
    unfurls: null,
  };
}
function retained() {
  const cache = createTestCache();
  const entry = cache.seed({
    activeOrganization: null,
    rooms: [],
    organizationMembers: [],
    currentUserId: "reader",
    isOrgOwnerOrAdmin: false,
    coworkers: [],
    selectedRoomId: "room",
    messageLoadFailed: false,
    membersLoadFailed: false,
    messages: [message(1), message(10), message(11), message(12), message(90)],
    messagesNextCursor: "m1",
  });
  cache.client.setQueryData(cache.key("room"), entry);
  cache.setPosition("room", entry.lifetime, {
    anchorId: "m10",
    anchorCreatedAt: 10000,
    offset: 0,
    atLiveEdge: false,
    visibleMessageIds: ["m10", "m11", "m12"],
  });
  cache.markDirty("room");
  return { cache, lifetime: entry.lifetime };
}
const head = { messages: [message(90)], nextCursor: "m90" };

describe("authoritative retained history reconciliation", () => {
  it("shares query defaults across cleared user and workspace scopes", () => {
    const client = new QueryClient();
    const registerDefaults = vi.spyOn(client, "setQueryDefaults");
    const first = new RoomTranscriptCache(
      client,
      "first-user",
      "first-workspace",
    );
    first.clear();
    const second = new RoomTranscriptCache(client, "second-user", null);
    expect(registerDefaults.mock.calls.map(([key]) => key)).toEqual([
      chatQueryKeys.anyTranscript(),
      chatQueryKeys.anyTranscript(),
    ]);
    expect(client.getQueryDefaults(second.key("room"))).toMatchObject({
      gcTime: 30 * 60 * 1000,
      enabled: false,
      structuralSharing: false,
    });
    second.clear();
  });
  beforeEach(() => vi.mocked(fetchRoomMessages).mockReset());
  it("advances the revision only when a write changes the transcript", () => {
    const { cache, lifetime } = retained();
    const revision = () => cache.get("room")?.revision;
    const before = revision();

    // A realtime update for a row this transcript has not loaded rebuilds
    // the array with the same rows. A read in flight must not retry for it.
    cache.setTranscript("room", lifetime, (transcript) => ({
      ...transcript,
      messages: [...transcript.messages],
    }));
    expect(revision()).toBe(before);

    cache.setTranscript("room", lifetime, (transcript) => ({
      ...transcript,
      messages: transcript.messages.slice(1),
    }));
    expect(revision()).toBe((before ?? 0) + 1);
  });

  it("follows older pagination before removing an absent historical message", async () => {
    const { cache, lifetime } = retained();
    vi.mocked(fetchRoomMessages)
      .mockResolvedValueOnce(head)
      .mockResolvedValueOnce({
        messages: [message(12), message(13)],
        nextCursor: "m12",
      })
      .mockResolvedValueOnce({
        messages: [{ ...message(10), content: "edited while away" }],
        nextCursor: "m10",
      });
    await cache.refresh("room", lifetime, () => true);
    expect(
      cache.get("room")?.transcript.messages.map((row) => row.content),
    ).toEqual([
      "Message 1",
      "edited while away",
      "Message 12",
      "Message 13",
      "Message 90",
    ]);
    cache.clear();
  });

  it("preserves cached rows when historical coverage is incomplete", async () => {
    const { cache, lifetime } = retained();
    vi.mocked(fetchRoomMessages)
      .mockResolvedValueOnce(head)
      .mockResolvedValueOnce({
        messages: [message(12), message(13)],
        nextCursor: "m12",
      })
      .mockResolvedValueOnce(null);
    await cache.refresh("room", lifetime, () => true);
    expect(cache.get("room")?.transcript.messages.map((row) => row.id)).toEqual(
      ["m1", "m10", "m11", "m12", "m90"],
    );
    // A subsequent scheduler pass retries the unproven window.
    vi.mocked(fetchRoomMessages)
      .mockResolvedValueOnce(head)
      .mockResolvedValueOnce({
        messages: [message(10), message(12)],
        nextCursor: "m10",
      });
    await cache.refresh("room", lifetime, () => true);
    expect(cache.get("room")?.transcript.messages.map((row) => row.id)).toEqual(
      ["m1", "m10", "m12", "m90"],
    );
    cache.clear();
  });

  it("uses a surviving upper boundary when the saved anchor was removed", async () => {
    const { cache, lifetime } = retained();
    vi.mocked(fetchRoomMessages)
      .mockResolvedValueOnce(head)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        messages: [message(11), message(90)],
        nextCursor: "m11",
      })
      .mockResolvedValueOnce({ messages: [message(10)], nextCursor: "m10" });
    await cache.refresh("room", lifetime, () => true);
    expect(cache.get("room")?.transcript.messages.map((row) => row.id)).toEqual(
      ["m1", "m10", "m11", "m90"],
    );
    cache.clear();
  });

  it("advances the transcript revision when reconciliation writes", async () => {
    const { cache, lifetime } = retained();
    const before = cache.get("room")?.transcript;
    const revision = cache.get("room")!.revision;
    const position = cache.getPosition("room");
    vi.mocked(fetchRoomMessages).mockResolvedValueOnce({
      messages: [message(90)],
      nextCursor: null,
    });
    await cache.refresh("room", lifetime, () => true);
    expect(cache.get("room")?.transcript).not.toBe(before);
    expect(cache.get("room")?.revision).toBeGreaterThan(revision);
    expect(cache.getPosition("room")).toBe(position);
    cache.clear();
  });

  it("does not resurrect a realtime deletion received during a snapshot", async () => {
    const { cache, lifetime } = retained();
    let finish!: (page: typeof head) => void;
    vi.mocked(fetchRoomMessages).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const refreshing = cache.refresh("room", lifetime, () => true);
    cache.setTranscript("room", lifetime, (current) => ({
      ...current,
      messages: current.messages.filter((row) => row.id !== "m90"),
    }));
    finish(head);
    expect(await refreshing).toBe("stale");
    expect(
      cache.get("room")?.transcript.messages.some((row) => row.id === "m90"),
    ).toBe(false);
    cache.clear();
  });

  it("does not restore cleared-session history from an outstanding request", async () => {
    const { cache, lifetime } = retained();
    const position = cache.getPosition("room")!;
    let finish!: (page: typeof head) => void;
    vi.mocked(fetchRoomMessages).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const refreshing = cache.refresh("room", lifetime, () => true);
    cache.clear();
    finish(head);
    await refreshing;
    expect(cache.get("room")).toBeUndefined();
    cache.setPosition("room", lifetime, position);
    expect(cache.getPosition("room")).toBeUndefined();
  });
  it("starts a separate read after leaving and rejoining during an old request", async () => {
    const { cache, lifetime } = retained();
    let finish!: (page: typeof head) => void;
    vi.mocked(fetchRoomMessages).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const oldRead = cache.refresh("room", lifetime, () => true);
    const props = cache.get("room")!.bootstrap;
    cache.evict("room");
    cache.joined("room");
    const rejoined = cache.seed(props);
    cache.client.setQueryData(cache.key("room"), rejoined);
    cache.setPosition("room", lifetime, {
      anchorId: "m10",
      anchorCreatedAt: 10000,
      offset: 42,
      atLiveEdge: false,
      visibleMessageIds: ["m10"],
    });
    expect(cache.getPosition("room")).toBeUndefined();
    vi.mocked(fetchRoomMessages).mockResolvedValueOnce({
      messages: [{ ...message(90), content: "after rejoin" }],
      nextCursor: null,
    });
    await cache.refresh("room", rejoined.lifetime, () => true);
    finish(head);
    await oldRead;
    expect(
      cache.get("room")?.transcript.messages.map((row) => row.content),
    ).toEqual(["after rejoin"]);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);
    cache.clear();
  });
});

describe("room open prefetched on click", () => {
  function opening() {
    const cache = createTestCache();
    const seed = () => {
      const entry = cache.seed({
        activeOrganization: null,
        rooms: [],
        organizationMembers: [],
        currentUserId: "reader",
        isOrgOwnerOrAdmin: false,
        coworkers: [],
        selectedRoomId: "room",
        messageLoadFailed: false,
        membersLoadFailed: false,
        messages: [],
        messagesNextCursor: null,
        loadHistoryOnClient: true,
      });
      cache.client.setQueryData(cache.key("room"), entry);
      return entry.lifetime;
    };
    return { cache, seed };
  }
  beforeEach(() => {
    vi.mocked(fetchRoomMessages).mockReset();
    vi.useRealTimers();
    resetChatReadThrottleForTests();
  });

  it("serves the open's first head read from the click's read", async () => {
    const { cache, seed } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.prefetch("room");
    expect(fetchRoomMessages).toHaveBeenCalledTimes(1);
    const lifetime = seed();
    await cache.refresh("room", lifetime, () => true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(1);
    expect(cache.get("room")?.resolved).toBe(true);
    expect(cache.get("room")?.transcript.messages).toEqual([message(90)]);

    await cache.refresh("room", lifetime, () => true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);
  });

  it("does not prefetch a room already painted from cache", () => {
    const { cache } = retained();
    cache.prefetch("room");
    expect(fetchRoomMessages).not.toHaveBeenCalled();
  });

  it("reads again with access handling when the click's read failed", async () => {
    const { cache, seed } = opening();
    vi.mocked(fetchRoomMessages)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(head);
    cache.prefetch("room");
    await cache.refresh("room", seed(), () => true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchRoomMessages).mock.calls[1][3]).toEqual(
      expect.any(Function),
    );
    expect(cache.get("room")?.transcript.messages).toEqual([message(90)]);
  });

  it("drops a click's read the transcript has moved past", async () => {
    const { cache, seed } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.prefetch("room");
    const lifetime = seed();
    cache.setTranscript("room", lifetime, (transcript) => ({
      ...transcript,
      messages: [message(90)],
    }));
    await cache.refresh("room", lifetime, () => true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);
  });

  function provisional() {
    return vi.fn(() => ({
      activeOrganization: { id: "workspace", slug: null },
      rooms: [],
      organizationMembers: [],
      currentUserId: "reader",
      isOrgOwnerOrAdmin: false,
      coworkers: [],
      selectedRoomId: "room",
      messageLoadFailed: false,
      membersLoadFailed: false,
      messages: [],
      messagesNextCursor: null,
      loadHistoryOnClient: true,
    }));
  }

  it("paints a room from the click's read before its page registers", async () => {
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    const props = provisional();
    cache.prefetch("room", props);
    await vi.waitFor(() => expect(cache.get("room")).toBeDefined());
    const entry = cache.get("room")!;
    expect(entry.resolved).toBe(true);
    expect(entry.transcript.messages).toEqual([message(90)]);
    expect(entry.bootstrap.selectedRoomId).toBe("room");

    // The room's mount read is the click's read, not a second request.
    await cache.refresh("room", entry.lifetime, () => true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(1);
  });

  it("does not paint a room whose click read was refused", async () => {
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(null);
    const props = provisional();
    cache.prefetch("room", props);
    await vi.waitFor(() => expect(fetchRoomMessages).toHaveBeenCalled());
    await Promise.resolve();
    expect(props).not.toHaveBeenCalled();
    expect(cache.get("room")).toBeUndefined();
  });

  it("keeps the page's bootstrap when it registers before the click's read", async () => {
    const { cache, seed } = opening();
    let land: (page: typeof head) => void = () => {};
    vi.mocked(fetchRoomMessages).mockReturnValue(
      new Promise((resolve) => {
        land = resolve;
      }),
    );
    const props = provisional();
    cache.prefetch("room", props);
    seed();
    land(head);
    await Promise.resolve();
    await Promise.resolve();
    expect(props).not.toHaveBeenCalled();
    expect(cache.get("room")?.bootstrap.activeOrganization).toBeNull();
  });

  it("lets the click take the read an approach started, and paint from it", async () => {
    const { cache } = opening();
    const props = provisional();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.approach("room", true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);
    expect(props).not.toHaveBeenCalled();
    expect(cache.get("room")).toBeUndefined();

    cache.prefetch("room", props);
    cache.prefetchUnreadWindow("room");
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    expect(cache.get("room")?.transcript.messages).toEqual([message(90)]);
    await expect(cache.takeUnreadWindow("room")).resolves.toEqual(head);
  });

  it("reads again on a click that comes too late to leave the room time to mount", () => {
    vi.useFakeTimers();
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.approach("room", true);
    vi.advanceTimersByTime(2_001);
    cache.prefetch("room");
    cache.prefetchUnreadWindow("room");
    expect(fetchRoomMessages).toHaveBeenCalledTimes(4);
  });

  it("reads again on a click after an approach whose read failed", async () => {
    const { cache } = opening();
    const props = provisional();
    vi.mocked(fetchRoomMessages)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(head);
    cache.approach("room", false);
    await Promise.resolve();
    cache.prefetch("room", props);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    expect(cache.get("room")?.transcript.messages).toEqual([message(90)]);
  });

  it("stops reading for approaches once they have used the window's share", () => {
    vi.useFakeTimers();
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    for (let room = 0; room < 10; room++) cache.approach(`room-${room}`, false);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(6);
    // A click still reads: the limit is on guesses only.
    cache.prefetch("room-9");
    expect(fetchRoomMessages).toHaveBeenCalledTimes(7);

    vi.advanceTimersByTime(10_001);
    cache.approach("room-9", false);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(8);
  });

  it("reads once for a cursor that stays near one room", () => {
    vi.useFakeTimers();
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.approach("room", true);
    // Past the reuse window and past the open window: still the same guess.
    vi.advanceTimersByTime(2_001);
    cache.approach("room", true);
    vi.advanceTimersByTime(10_001);
    cache.approach("room", true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(60_001);
    cache.approach("room", true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(4);
  });

  it("does not read for an approach to a room it could only half read", () => {
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    for (let room = 0; room < 5; room++) cache.approach(`room-${room}`, false);
    cache.approach("unread", true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(5);
  });

  it("spends none of the approaches' share while chat reads are throttled", () => {
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    noteChatReadThrottled(30);
    for (let room = 0; room < 6; room++) cache.approach(`room-${room}`, false);
    expect(fetchRoomMessages).not.toHaveBeenCalled();

    resetChatReadThrottleForTests();
    for (let room = 0; room < 6; room++) cache.approach(`room-${room}`, false);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(6);
  });

  it("reads nothing for an approach to a room already painted from cache", () => {
    const { cache } = retained();
    cache.approach("room", false);
    expect(fetchRoomMessages).not.toHaveBeenCalled();
  });

  it("lets go of an approach's reads no open took", async () => {
    vi.useFakeTimers();
    const { cache, seed } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.approach("room", true);
    vi.advanceTimersByTime(10_001);
    cache.approach("other", false);
    vi.setSystemTime(Date.now() - 10_001);
    // Back inside the first read's window: it is gone, not merely too old.
    expect(cache.takeUnreadWindow("room")).toBeUndefined();
    await cache.refresh("room", seed(), () => true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(4);
  });

  it("hands the click's open-at-unread read to one visit", async () => {
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.prefetchUnreadWindow("room");
    expect(vi.mocked(fetchRoomMessages).mock.calls[0]?.[2]).toEqual({
      openAtUnread: true,
      signal: expect.any(AbortSignal),
    });

    await expect(cache.takeUnreadWindow("room")).resolves.toEqual(head);
    expect(cache.takeUnreadWindow("room")).toBeUndefined();
  });

  it("aborts in-flight fetch signals when cleared and issues a fresh signal after activate", () => {
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.prefetch("room");
    const firstSignal = vi.mocked(fetchRoomMessages).mock.calls[0]?.[2]?.signal;
    expect(firstSignal).toBeInstanceOf(AbortSignal);
    expect(firstSignal?.aborted).toBe(false);

    cache.clear();
    expect(firstSignal?.aborted).toBe(true);

    cache.activate();
    cache.prefetch("room");
    const secondSignal =
      vi.mocked(fetchRoomMessages).mock.calls[1]?.[2]?.signal;
    expect(secondSignal).toBeInstanceOf(AbortSignal);
    expect(secondSignal?.aborted).toBe(false);
  });

  it("skips the prefetched read fallback after clear and activate instead of issuing a GET on the new controller", async () => {
    const { cache, seed } = opening();
    const prefetched = Promise.withResolvers<typeof head | null>();
    vi.mocked(fetchRoomMessages).mockReturnValueOnce(prefetched.promise);

    cache.prefetch("room");
    const lifetime = seed();
    const refreshPromise = cache.refresh("room", lifetime, () => true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(1);

    cache.clear();
    cache.activate();

    prefetched.resolve(null);
    await refreshPromise;

    expect(fetchRoomMessages).toHaveBeenCalledTimes(1);
  });

  it("drops a click's open-at-unread read after the open window or an eviction", () => {
    vi.useFakeTimers();
    const { cache } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.prefetchUnreadWindow("room");
    vi.advanceTimersByTime(10_001);
    expect(cache.takeUnreadWindow("room")).toBeUndefined();

    cache.prefetchUnreadWindow("room");
    cache.evict("room");
    expect(cache.takeUnreadWindow("room")).toBeUndefined();
  });

  it("does not hand an old click's read to a later open", async () => {
    vi.useFakeTimers();
    const { cache, seed } = opening();
    vi.mocked(fetchRoomMessages).mockResolvedValue(head);
    cache.prefetch("room");
    vi.advanceTimersByTime(10_001);
    await cache.refresh("room", seed(), () => true);
    expect(fetchRoomMessages).toHaveBeenCalledTimes(2);
  });
});

describe("RoomTranscriptCache.forWorkspace", () => {
  beforeEach(() => {
    rememberPinnedRooms("", []);
  });

  function cacheWithOpenRoom(starredAt: Date | null) {
    const cache = new RoomTranscriptCache(new QueryClient(), "reader", "org-2");
    const entry = cache.seed({
      activeOrganization: null,
      rooms: [
        {
          id: "room",
          organizationId: "org-2",
          kind: "channel",
          discoverability: "public",
          myAccess: "member",
          coworkerMembers: [],
          sokoBotMembers: [],
          starredAt,
        } as Partial<ChatRoom> as ChatRoom,
      ],
      organizationMembers: [],
      currentUserId: "reader",
      isOrgOwnerOrAdmin: false,
      coworkers: [],
      selectedRoomId: "room",
      messageLoadFailed: false,
      membersLoadFailed: false,
      messages: [message(1)],
      messagesNextCursor: null,
    });
    cache.client.setQueryData(cache.key("room"), entry);
    return { cache, entry };
  }

  it("keeps a pinned room painted on a switch to a third workspace", () => {
    const { cache, entry } = cacheWithOpenRoom(
      new Date("2026-08-01T00:00:00.000Z"),
    );

    expect(cache.forWorkspace("org-3", "room").get("room")).toBe(entry);
  });

  it("keeps a room pinned since it opened painted on a switch", () => {
    const { cache, entry } = cacheWithOpenRoom(null);
    rememberPinnedRooms("reader", [{ id: "room" } as ChatRoom]);

    expect(cache.forWorkspace("org-3", "room").get("room")).toBe(entry);
  });

  it("drops an unpinned room on a switch to a third workspace", () => {
    const { cache } = cacheWithOpenRoom(null);

    expect(cache.forWorkspace("org-3", "room").get("room")).toBeUndefined();
  });
});

describe("RoomTranscriptCache top-level normalisation", () => {
  it("strips leaked thread replies before publishing to the cache", async () => {
    const cache = new RoomTranscriptCache(
      new QueryClient(),
      "reader",
      "workspace",
    );
    const root = message(1);
    const leakedReply = { ...message(2), parentMessageId: root.id };
    const entry = cache.seed({
      activeOrganization: null,
      rooms: [],
      organizationMembers: [],
      currentUserId: "reader",
      isOrgOwnerOrAdmin: false,
      coworkers: [],
      selectedRoomId: "room",
      messageLoadFailed: false,
      membersLoadFailed: false,
      messages: [root, leakedReply],
      messagesNextCursor: null,
    });
    expect(entry.transcript.messages.map((row) => row.id)).toEqual(["m1"]);

    cache.client.setQueryData(cache.key("room"), entry);
    cache.setTranscript("room", entry.lifetime, (current) => ({
      ...current,
      messages: [...current.messages, leakedReply],
    }));
    expect(cache.get("room")?.transcript.messages.map((row) => row.id)).toEqual(
      ["m1"],
    );

    vi.mocked(fetchRoomMessages).mockResolvedValueOnce({
      messages: [root, leakedReply, message(3)],
      nextCursor: null,
    });
    await cache.refresh("room", entry.lifetime, () => true);
    expect(cache.get("room")?.transcript.messages.map((row) => row.id)).toEqual(
      ["m1", "m3"],
    );
    cache.clear();
  });
});
