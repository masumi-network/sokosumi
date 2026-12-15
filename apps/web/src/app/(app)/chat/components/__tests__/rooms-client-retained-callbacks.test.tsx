import "./rooms-client-harness";
import type { ChatRoomMessage } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode, Ref } from "react";
import { useImperativeHandle } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomComposerHandle } from "@/app/chat/components/room-composer";
import type {
  RoomSessionSendRequest,
  RoomSessionSendResult,
} from "@/app/chat/components/room-session-composer";
import { getRoomMessageAction } from "@/app/chat/message-actions";
import type { RoomTranscriptEntry } from "@/app/chat/utils/room-transcript-cache";
import { clearMembershipVisibleRoomsSnapshot } from "@/components/chat/membership-visible-rooms-store";
import { clearRoomReadOverlays } from "@/components/chat/room-read-overlay";
import { chatRoomMessageEventDataSchema } from "@/lib/ably/schema";
import { chatQueryKeys } from "@/queries/chat";
import { RoomCacheProvider } from "../room-cache-provider";
import { RoomsClient } from "../rooms-client";
import {
  channelRoom,
  coworkerParticipant,
  listRoomMessagesAction,
  mockPathname,
  mockSearch,
  type RoomsClientProps,
  roomsClientBaseProps,
  sendRoomMessageAction,
  useChatRoomRealtimeMock,
  useCoworkerDirectRoomStreamMock,
  useSelectedRoomChannelHealthMock,
} from "./rooms-client-harness";

/**
 * A room shown in every workspace stays mounted when the reader switches
 * workspace, and its transcript moves to the new workspace's cache (ADR-0059).
 * The callbacks RoomsClient hands to realtime, the coworker stream, the
 * channel health hook and the rows must write to that cache, never to the one
 * the room opened with. Rows are memoized, so an unrelated render must hand
 * them the same callbacks.
 */

const { rowRenders, fetchRoomMessagesMock } = vi.hoisted(() => ({
  rowRenders: new Map<string, number>(),
  fetchRoomMessagesMock: vi.fn(),
}));

vi.mock("@/app/chat/message-actions", () => ({
  getRoomMessageAction: vi.fn(),
}));
vi.mock("@/app/chat/components/room-search-panel", () => ({
  RoomSearchPanel: () => null,
}));
vi.mock("@/app/chat/components/unread-threads-panel", () => ({
  UnreadThreadsPanel: () => null,
}));
vi.mock("@/components/chat/fetch-room-messages", () => ({
  fetchRoomMessages: fetchRoomMessagesMock,
}));
vi.mock("../room-file-drop-zone", () => ({
  RoomFileDropZone: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("../room-session-composer", () => ({
  RoomSessionComposer: ({
    ref,
    onSend,
  }: {
    ref?: Ref<RoomComposerHandle>;
    onSend?: (
      request: RoomSessionSendRequest,
    ) => Promise<RoomSessionSendResult>;
  }) => {
    useImperativeHandle(ref, () => ({
      attachFiles: () => undefined,
      focus: () => undefined,
    }));
    return (
      <button
        type="button"
        onClick={() =>
          void onSend?.({
            content: "shell body",
            attachments: [],
            mentionedIds: [],
            clientMessageId: "turn-1",
          })
        }
      >
        Send
      </button>
    );
  },
}));
vi.mock("../room-message-row", async () => {
  // Factory is hoisted before this file's imports; memo must load here.
  const { memo } = await import("react");
  return {
    ChannelMessageText: () => null,
    ChatMessageRow: memo(function ChatMessageRowStub({
      message,
      isPinned,
      onRemoveOutbound,
    }: {
      message: ChatRoomMessage;
      isPinned?: boolean;
      onRemoveOutbound?: (message: ChatRoomMessage) => void;
    }) {
      rowRenders.set(message.id, (rowRenders.get(message.id) ?? 0) + 1);
      return (
        <div
          data-testid="chat-message-row"
          data-message-id={message.id}
          data-pinned={String(Boolean(isPinned))}
        >
          {message.content}
          <button type="button" onClick={() => onRemoveOutbound?.(message)}>
            {`Remove ${message.content}`}
          </button>
        </div>
      );
    }),
  };
});
vi.mock("../thread-panel", () => ({ ThreadPanel: () => null }));
vi.mock("../edit-channel-dialog", () => ({
  EditChannelDialog: ({ children }: { children?: ReactNode }) => (
    <>{children}</>
  ),
}));

function message(
  id: string,
  minute: number,
  roomId = "room-channel",
): ChatRoomMessage {
  return {
    id,
    roomId,
    parentMessageId: null,
    content: `body ${id}`,
    createdAt: new Date(
      `2026-07-01T12:${String(minute).padStart(2, "0")}:00.000Z`,
    ),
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
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    },
  };
}

const messages = [message("m1", 1), message("m2", 2), message("m3", 3)];
// Starred: listed in every workspace, so a switch keeps it open.
const props = roomsClientBaseProps({
  rooms: [channelRoom({ starredAt: new Date("2026-07-01T11:00:00.000Z") })],
  messages,
});
const coworkerRoomId = "room-coworker";
const coworkerMessages = [
  message("m1", 1, coworkerRoomId),
  message("m2", 2, coworkerRoomId),
  message("m3", 3, coworkerRoomId),
];
// Pinned coworker Direct: streaming is enabled and the room stays open across workspace switches.
const coworkerProps = roomsClientBaseProps({
  rooms: [
    channelRoom({
      id: coworkerRoomId,
      name: "Ada, Eve",
      slug: "direct",
      kind: "direct",
      discoverability: "private",
      starredAt: new Date("2026-07-01T11:00:00.000Z"),
      coworkerMembers: [coworkerParticipant("coworker-1", "Eve")],
    }),
  ],
  selectedRoomId: coworkerRoomId,
  messages: coworkerMessages,
});

function transcriptKey(workspaceId: string, roomId = "room-channel") {
  return chatQueryKeys.transcript({ userId: "user-1", workspaceId }, roomId);
}

let queryClient: QueryClient;

function Shell({
  workspaceId,
  clientProps = props,
}: {
  workspaceId: string;
  clientProps?: RoomsClientProps;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <RoomCacheProvider currentUserId="user-1" workspaceId={workspaceId}>
        <RoomsClient {...clientProps} />
      </RoomCacheProvider>
    </QueryClientProvider>
  );
}

function entry(workspaceId: string, roomId = "room-channel") {
  return queryClient.getQueryData<RoomTranscriptEntry>(
    transcriptKey(workspaceId, roomId),
  );
}

function latestOptions<T>(mock: { mock: { calls: unknown[][] } }): T {
  const options = mock.mock.calls.at(-1)?.[0];
  if (!options) throw new Error("hook was not called");
  return options as T;
}

function realtime() {
  return latestOptions<{
    onMessage?: (event: unknown) => void;
    onPinnedMessage?: (event: unknown) => void;
  }>(useChatRoomRealtimeMock);
}

function stream() {
  return latestOptions<{
    enabled: boolean;
    onStreamSettled: (roomId: string) => Promise<boolean>;
  }>(useCoworkerDirectRoomStreamMock);
}

function health() {
  return latestOptions<{ onContinuityLost: (roomId: string) => void }>(
    useSelectedRoomChannelHealthMock,
  );
}

function rendersSince(before: Map<string, number>) {
  const delta: Record<string, number> = {};
  for (const [id, count] of rowRenders) {
    delta[id] = count - (before.get(id) ?? 0);
  }
  return delta;
}

function rowIds() {
  return screen
    .getAllByTestId("chat-message-row")
    .map((row) => row.getAttribute("data-message-id"));
}

/** The room's transcript, already read, in the cache of the workspace it opened in. */
function seedOrg1(clientProps = props) {
  const roomId = clientProps.selectedRoomId ?? "room-channel";
  mockPathname.mockReturnValue(`/chat/rooms/${roomId}`);
  queryClient.setQueryData<RoomTranscriptEntry>(
    transcriptKey("org-1", roomId),
    {
      bootstrap: clientProps,
      transcript: {
        messages: clientProps.messages,
        rangeEdges: [],
        oldestHasMore: false,
      },
      resolved: true,
      failed: false,
      dirtyIds: [],
      revision: 0,
      lifetime: {},
    },
  );
  return roomId;
}

async function mountAndSwitchWorkspace(clientProps = props) {
  const roomId = seedOrg1(clientProps);
  const view = render(<Shell workspaceId="org-1" clientProps={clientProps} />);
  await act(async () => {});
  view.rerender(<Shell workspaceId="org-2" clientProps={clientProps} />);
  await act(async () => {});
  expect(
    entry("org-2", roomId)?.transcript.messages.map(({ id }) => id),
  ).toEqual(["m1", "m2", "m3"]);
  return view;
}

describe("RoomsClient callbacks on a room kept across a workspace switch", () => {
  beforeEach(() => {
    clearRoomReadOverlays();
    clearMembershipVisibleRoomsSnapshot();
    rowRenders.clear();
    vi.clearAllMocks();
    fetchRoomMessagesMock
      .mockReset()
      .mockResolvedValue({ messages, nextCursor: null });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      },
    });
  });

  afterEach(() => {
    clearMembershipVisibleRoomsSnapshot();
    vi.restoreAllMocks();
  });

  it("shows a realtime message once, in the cache the room moved to", async () => {
    await mountAndSwitchWorkspace();
    const event = chatRoomMessageEventDataSchema.parse(
      JSON.parse(
        JSON.stringify({ eventType: "create", message: message("m4", 4) }),
      ),
    );

    await act(async () => {
      realtime().onMessage?.(event);
    });

    expect(rowIds()).toEqual(["m1", "m2", "m3", "m4"]);
    expect(entry("org-2")?.transcript.messages.map(({ id }) => id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
  });

  it("marks a realtime pin in the cache the room moved to", async () => {
    await mountAndSwitchWorkspace();

    await act(async () => {
      realtime().onPinnedMessage?.({
        action: "pin",
        roomId: "room-channel",
        messageId: "m2",
        pinnedMessageCount: 1,
      });
    });

    expect(
      screen
        .getAllByTestId("chat-message-row")
        .map((row) => row.getAttribute("data-pinned")),
    ).toEqual(["false", "true", "false"]);
  });

  it("reads the room once per settled stream and merges it into the cache the room moved to", async () => {
    fetchRoomMessagesMock.mockResolvedValue({
      messages: coworkerMessages,
      nextCursor: null,
    });
    const view = await mountAndSwitchWorkspace(coworkerProps);
    expect(stream().enabled).toBe(true);
    listRoomMessagesAction.mockResolvedValue({
      ok: true,
      value: {
        messages: [...coworkerMessages, message("m4", 4, coworkerRoomId)],
        nextCursor: null,
      },
    });
    const readsBefore = listRoomMessagesAction.mock.calls.length;

    view.rerender(<Shell workspaceId="org-2" clientProps={coworkerProps} />);
    await act(async () => {});
    expect(listRoomMessagesAction.mock.calls.length).toBe(readsBefore);

    let settled = false;
    await act(async () => {
      settled = await stream().onStreamSettled(coworkerRoomId);
    });

    expect(settled).toBe(true);
    expect(listRoomMessagesAction.mock.calls.length).toBe(readsBefore + 1);
    expect(rowIds()).toEqual(["m1", "m2", "m3", "m4"]);
    expect(
      entry("org-2", coworkerRoomId)?.transcript.messages.map(({ id }) => id),
    ).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("keeps an edit received while the settled stream reads the transcript", async () => {
    fetchRoomMessagesMock.mockResolvedValue({
      messages: coworkerMessages,
      nextCursor: null,
    });
    await mountAndSwitchWorkspace(coworkerProps);
    expect(stream().enabled).toBe(true);
    const pending =
      Promise.withResolvers<
        Awaited<ReturnType<typeof listRoomMessagesAction>>
      >();
    const edited = {
      ...message("m2", 2, coworkerRoomId),
      content: "edited m2",
    };
    const savedReply = message("m4", 4, coworkerRoomId);
    listRoomMessagesAction
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({
        ok: true,
        value: {
          messages: [
            coworkerMessages[0],
            edited,
            coworkerMessages[2],
            savedReply,
          ],
          nextCursor: null,
        },
      });
    const settling = stream().onStreamSettled(coworkerRoomId);
    const event = chatRoomMessageEventDataSchema.parse(
      JSON.parse(JSON.stringify({ eventType: "update", message: edited })),
    );
    await act(async () => {
      realtime().onMessage?.(event);
    });
    expect(screen.getByText("edited m2")).toBeTruthy();

    await act(async () => {
      pending.resolve({
        ok: true,
        value: {
          messages: [...coworkerMessages, savedReply],
          nextCursor: null,
        },
      });
      expect(await settling).toBe(true);
    });

    expect(screen.queryByText("body m2")).toBeNull();
    expect(screen.getByText("edited m2")).toBeTruthy();
    expect(screen.getByText("body m4")).toBeTruthy();
  });

  it("merges a notification's jump window into the cache the room moved to", async () => {
    const view = await mountAndSwitchWorkspace();
    vi.mocked(getRoomMessageAction).mockResolvedValue({
      ok: true as const,
      value: message("m0", 0),
    });
    listRoomMessagesAction.mockResolvedValue({
      ok: true,
      value: { messages: [message("m0", 0), ...messages], nextCursor: null },
    });
    const readsBefore = listRoomMessagesAction.mock.calls.length;

    mockSearch.current = "message=m0";
    view.rerender(<Shell workspaceId="org-2" />);

    await waitFor(() => {
      expect(rowIds()).toEqual(["m0", "m1", "m2", "m3"]);
    });
    expect(
      listRoomMessagesAction.mock.calls
        .slice(readsBefore)
        .filter(([, options]) => options?.around === "m0"),
    ).toHaveLength(1);
  });

  it("lands a jump whose window read was in flight during the workspace switch", async () => {
    seedOrg1();
    const view = render(<Shell workspaceId="org-1" />);
    await act(async () => {});
    vi.mocked(getRoomMessageAction).mockResolvedValue({
      ok: true as const,
      value: message("m0", 0),
    });
    const pending =
      Promise.withResolvers<
        Awaited<ReturnType<typeof listRoomMessagesAction>>
      >();
    listRoomMessagesAction.mockImplementation((_roomId, options) =>
      options?.around === "m0"
        ? pending.promise
        : Promise.resolve({ ok: true, value: { messages, nextCursor: null } }),
    );
    mockSearch.current = "message=m0";
    view.rerender(<Shell workspaceId="org-1" />);
    await waitFor(() => {
      expect(
        listRoomMessagesAction.mock.calls.some(
          ([, options]) => options?.around === "m0",
        ),
      ).toBe(true);
    });

    view.rerender(<Shell workspaceId="org-2" />);
    await act(async () => {});
    await act(async () => {
      pending.resolve({
        ok: true,
        value: { messages: [message("m0", 0), ...messages], nextCursor: null },
      });
    });

    await waitFor(() => {
      expect(rowIds()).toEqual(["m0", "m1", "m2", "m3"]);
    });
    expect(entry("org-2")?.transcript.messages.map(({ id }) => id)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
    ]);
  });

  it("joins the unread window into the cache the room moved to when it lands in the switch's render", async () => {
    const unreadProps = roomsClientBaseProps({
      rooms: [
        channelRoom({
          starredAt: new Date("2026-07-01T11:00:00.000Z"),
          unreadCount: 1,
          channelUnreadCount: 1,
        }),
      ],
      messages,
    });
    seedOrg1();
    const seeded = entry("org-1");
    queryClient.setQueryData<RoomTranscriptEntry>(transcriptKey("org-1"), {
      ...(seeded as RoomTranscriptEntry),
      bootstrap: unreadProps,
      transcript: { messages: [], rangeEdges: [], oldestHasMore: false },
      resolved: false,
    });
    const head = Promise.withResolvers<{
      messages: ChatRoomMessage[];
      nextCursor: string | null;
    }>();
    fetchRoomMessagesMock.mockImplementation(
      (_roomId, _parent, options?: { openAtUnread?: boolean }) =>
        options?.openAtUnread ? Promise.resolve(null) : head.promise,
    );
    const view = render(
      <Shell workspaceId="org-1" clientProps={unreadProps} />,
    );
    await act(async () => {});

    await act(async () => {
      head.resolve({ messages, nextCursor: "m1" });
      await vi.waitFor(() => expect(entry("org-1")?.resolved).toBe(true));
    });
    const unreadQuery = queryClient.getQueryCache().find({
      queryKey: chatQueryKeys.openAtUnread("room-channel", 0).slice(0, -1),
      exact: false,
    });
    if (!unreadQuery) throw new Error("Open-at-unread query was not mounted");

    // The unread window lands and the workspace switches in one render: the
    // join runs during that render, before the switch's layout effects.
    act(() => {
      queryClient.setQueryData(unreadQuery.queryKey, {
        messages: [message("m0", 0)],
        nextCursor: null,
        firstUnreadMessageId: "m0",
      });
      view.rerender(<Shell workspaceId="org-2" clientProps={unreadProps} />);
    });

    expect(entry("org-2")?.transcript.messages.map(({ id }) => id)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
    ]);
  });

  const unloadedReactionRow: ChatRoomMessage = {
    ...message("m0", 0),
    reactions: [
      { emoji: "👍", count: 1, reactedByCurrentUser: false, reactors: [] },
    ],
  };

  it.each([
    {
      event: "a delete of an unloaded row",
      deliver: () =>
        realtime().onMessage?.(
          chatRoomMessageEventDataSchema.parse(
            JSON.parse(
              JSON.stringify({
                eventType: "delete",
                message: message("m0", 0),
              }),
            ),
          ),
        ),
      freshMessages: messages,
      expectedReads: 2,
    },
    {
      event: "an id-envelope delete of an unloaded row",
      deliver: () =>
        realtime().onMessage?.(
          chatRoomMessageEventDataSchema.parse({
            eventType: "delete",
            roomId: "room-channel",
            messageId: "m0",
            parentMessageId: null,
          }),
        ),
      freshMessages: messages,
      expectedReads: 2,
    },
    {
      event: "a reaction patch on an unloaded row",
      deliver: () =>
        realtime().onMessage?.(
          chatRoomMessageEventDataSchema.parse({
            eventType: "reaction",
            roomId: "room-channel",
            messageId: unloadedReactionRow.id,
            parentMessageId: null,
            patch: { reactions: unloadedReactionRow.reactions },
          }),
        ),
      freshMessages: [unloadedReactionRow, ...messages],
      expectedReads: 2,
    },
    {
      event: "a pin on an unloaded row",
      deliver: () =>
        realtime().onPinnedMessage?.({
          action: "pin",
          roomId: "room-channel",
          messageId: "m0",
          pinnedMessageCount: 1,
        }),
      freshMessages: [
        { ...message("m0", 0), pinnedAt: new Date("2026-07-01T12:05:00Z") },
        ...messages,
      ],
      expectedReads: 2,
    },
    {
      // A reply is never a room row, so its patch leaves the room read alone.
      event: "a reaction patch on a thread reply",
      deliver: () =>
        realtime().onMessage?.(
          chatRoomMessageEventDataSchema.parse({
            eventType: "reaction",
            roomId: "room-channel",
            messageId: "reply-1",
            parentMessageId: "m2",
            patch: { reactions: unloadedReactionRow.reactions },
          }),
        ),
      freshMessages: [message("m0", 0), ...messages],
      expectedReads: 1,
    },
    {
      event: "an unchanged reaction on a loaded row",
      deliver: () =>
        realtime().onMessage?.(
          chatRoomMessageEventDataSchema.parse({
            eventType: "reaction",
            roomId: "room-channel",
            messageId: "m2",
            parentMessageId: null,
            patch: { reactions: [] },
          }),
        ),
      freshMessages: [message("m0", 0), ...messages],
      expectedReads: 1,
    },
  ])(
    "completes a jump after $event in $expectedReads read(s)",
    async ({ deliver, freshMessages, expectedReads }) => {
      fetchRoomMessagesMock.mockResolvedValue({ messages, nextCursor: "m1" });
      seedOrg1();
      const view = render(<Shell workspaceId="org-1" />);
      await act(async () => {});
      vi.mocked(getRoomMessageAction).mockResolvedValue({
        ok: true as const,
        value: message("m0", 0),
      });
      const stale =
        Promise.withResolvers<
          Awaited<ReturnType<typeof listRoomMessagesAction>>
        >();
      const around = vi
        .fn()
        .mockReturnValueOnce(stale.promise)
        .mockResolvedValue({
          ok: true,
          value: { messages: freshMessages, nextCursor: null },
        });
      listRoomMessagesAction.mockImplementation((_roomId, options) =>
        options?.around === "m0"
          ? around()
          : Promise.resolve({
              ok: true,
              value: { messages, nextCursor: null },
            }),
      );
      mockSearch.current = "message=m0";
      view.rerender(<Shell workspaceId="org-1" />);
      await waitFor(() => expect(around).toHaveBeenCalledOnce());

      await act(async () => deliver());
      await act(async () => {
        stale.resolve({
          ok: true,
          value: {
            messages: [message("m0", 0), ...messages],
            nextCursor: null,
          },
        });
      });

      expect(around).toHaveBeenCalledTimes(expectedReads);
      await waitFor(() => {
        expect(rowIds()).toEqual(freshMessages.map(({ id }) => id));
      });
      expect(entry("org-1")?.transcript.messages).toEqual(freshMessages);
    },
  );

  it("marks the room dirty in the cache the room moved to when continuity is lost", async () => {
    await mountAndSwitchWorkspace();
    expect(entry("org-2")?.dirtyIds).toEqual([]);

    await act(async () => {
      health().onContinuityLost("room-channel");
    });

    expect(entry("org-2")?.dirtyIds).toEqual(["m1", "m2", "m3"]);
  });

  it("keeps row callbacks across an unrelated render and removes a failed send from the cache the room moved to", async () => {
    const view = await mountAndSwitchWorkspace();
    sendRoomMessageAction.mockResolvedValue({
      ok: false,
      error: { message: "refused" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(screen.getByText("shell body")).toBeTruthy();
    expect(sendRoomMessageAction).toHaveBeenCalledTimes(1);

    const shellId = rowIds()[3] ?? "";
    const before = new Map(rowRenders);
    view.rerender(<Shell workspaceId="org-2" />);
    await act(async () => {});
    expect(rendersSince(before)).toEqual({
      m1: 0,
      m2: 0,
      m3: 0,
      [shellId]: 0,
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Remove shell body" }),
      );
    });

    expect(screen.queryByText("shell body")).toBeNull();
    expect(rowIds()).toEqual(["m1", "m2", "m3"]);
    expect(sendRoomMessageAction).toHaveBeenCalledTimes(1);
  });
});

/**
 * The app shell's loading frame renders the room page before the room cache
 * provider mounts, so RoomsClient runs there on its own transcript. Its reads
 * need the same fence as the retained ones.
 */
describe("RoomsClient without a room cache", () => {
  beforeEach(() => {
    clearRoomReadOverlays();
    clearMembershipVisibleRoomsSnapshot();
    vi.clearAllMocks();
    mockPathname.mockReturnValue(`/chat/rooms/${coworkerRoomId}`);
    fetchRoomMessagesMock.mockReset().mockResolvedValue(null);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  });

  afterEach(() => {
    clearMembershipVisibleRoomsSnapshot();
    vi.restoreAllMocks();
  });

  it("keeps an edit received while the settled stream reads the transcript", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <RoomsClient {...coworkerProps} />
      </QueryClientProvider>,
    );
    await act(async () => {});
    expect(rowIds()).toEqual(["m1", "m2", "m3"]);
    expect(stream().enabled).toBe(true);
    const pending =
      Promise.withResolvers<
        Awaited<ReturnType<typeof listRoomMessagesAction>>
      >();
    const edited = {
      ...message("m2", 2, coworkerRoomId),
      content: "edited m2",
    };
    const savedReply = message("m4", 4, coworkerRoomId);
    listRoomMessagesAction
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({
        ok: true,
        value: {
          messages: [
            coworkerMessages[0],
            edited,
            coworkerMessages[2],
            savedReply,
          ],
          nextCursor: null,
        },
      });
    const settling = stream().onStreamSettled(coworkerRoomId);
    const event = chatRoomMessageEventDataSchema.parse(
      JSON.parse(JSON.stringify({ eventType: "update", message: edited })),
    );
    await act(async () => {
      realtime().onMessage?.(event);
    });
    expect(screen.getByText("edited m2")).toBeTruthy();

    await act(async () => {
      pending.resolve({
        ok: true,
        value: {
          messages: [...coworkerMessages, savedReply],
          nextCursor: null,
        },
      });
      expect(await settling).toBe(true);
    });

    expect(screen.queryByText("body m2")).toBeNull();
    expect(screen.getByText("edited m2")).toBeTruthy();
    expect(screen.getByText("body m4")).toBeTruthy();
  });

  it("keeps a same-room server snapshot received while the settled stream reads the transcript", async () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RoomsClient {...coworkerProps} />
      </QueryClientProvider>,
    );
    await act(async () => {});
    expect(stream().enabled).toBe(true);
    const stale =
      Promise.withResolvers<
        Awaited<ReturnType<typeof listRoomMessagesAction>>
      >();
    const edited = {
      ...message("m2", 2, coworkerRoomId),
      content: "edited m2",
    };
    const fresh = [coworkerMessages[0], edited, coworkerMessages[2]];
    listRoomMessagesAction
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue({
        ok: true,
        value: { messages: fresh, nextCursor: null },
      });
    const settling = stream().onStreamSettled(coworkerRoomId);
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <RoomsClient {...coworkerProps} messages={fresh} />
      </QueryClientProvider>,
    );
    await act(async () => {});
    expect(screen.getByText("edited m2")).toBeTruthy();

    await act(async () => {
      stale.resolve({
        ok: true,
        value: { messages: coworkerMessages, nextCursor: null },
      });
      expect(await settling).toBe(true);
    });

    expect(listRoomMessagesAction).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("body m2")).toBeNull();
    expect(screen.getByText("edited m2")).toBeTruthy();
  });

  it("keeps the unread window joined while the settled stream reads the transcript", async () => {
    const unreadProps = {
      ...coworkerProps,
      rooms: coworkerProps.rooms.map((room) => ({
        ...room,
        unreadCount: 1,
        channelUnreadCount: 1,
      })),
    };
    const edited = {
      ...message("m2", 2, coworkerRoomId),
      content: "edited m2",
      editedAt: new Date("2026-07-01T12:30:00.000Z"),
    };
    const unreadWindow = Promise.withResolvers<unknown>();
    fetchRoomMessagesMock.mockImplementation(
      (_roomId, _parent, options?: { openAtUnread?: boolean }) =>
        options?.openAtUnread ? unreadWindow.promise : Promise.resolve(null),
    );
    render(
      <QueryClientProvider client={queryClient}>
        <RoomsClient {...unreadProps} />
      </QueryClientProvider>,
    );
    await act(async () => {});
    expect(stream().enabled).toBe(true);
    const stale =
      Promise.withResolvers<
        Awaited<ReturnType<typeof listRoomMessagesAction>>
      >();
    listRoomMessagesAction
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue({
        ok: true,
        value: {
          messages: [coworkerMessages[0], edited, coworkerMessages[2]],
          nextCursor: null,
        },
      });
    const settling = stream().onStreamSettled(coworkerRoomId);
    await act(async () => {
      unreadWindow.resolve({
        messages: [edited, coworkerMessages[2]],
        nextCursor: "m2",
        firstUnreadMessageId: "m2",
      });
    });
    await waitFor(() => expect(screen.getByText("edited m2")).toBeTruthy());

    await act(async () => {
      stale.resolve({
        ok: true,
        value: { messages: coworkerMessages, nextCursor: null },
      });
      expect(await settling).toBe(true);
    });

    expect(listRoomMessagesAction).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("body m2")).toBeNull();
    expect(screen.getByText("edited m2")).toBeTruthy();
  });
});
