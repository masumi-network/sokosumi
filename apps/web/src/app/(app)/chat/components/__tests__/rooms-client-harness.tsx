import type {
  ChatRoom,
  ChatRoomMessage,
  ChatRoomThreadUnreadReplyCount,
  Organization,
} from "@sokosumi/core-client";
import { type RenderOptions, render } from "@testing-library/react";
import {
  type ComponentProps,
  createContext,
  type ReactElement,
  type ReactNode,
} from "react";
import { beforeEach, type Mock, vi } from "vitest";

import { TestQueryProvider } from "@/test/query-provider";

import { RoomsClient } from "../rooms-client";
import { transcriptViewportEnd } from "./transcript-viewport-stub";

/** True under the Ably provider, which is mocked. */
export const InsideAbly = createContext(false);

/**
 * Shared RoomsClient test wiring. Mocks that every `rooms-client-*.tsx` file
 * used to copy live here. A file that needs a different stub (composer, row,
 * thread panel, search) keeps that `vi.mock` next to the cases it serves.
 */
const {
  mockIsMobileMedia,
  mockHeaderRoomSlotHost,
  mockSearch,
  mockSearchParams,
  mockPathname,
  mockReplace,
  mockStreamMessages,
  mockIsStreaming,
  readStoredStreamParentMessageIdMock,
  sendStreamMessage,
  useChatRoomRealtimeMock,
  useCoworkerDirectRoomStreamMock,
  useSelectedRoomChannelHealthMock,
  listUnreadThreadReplyCountsAction,
  deleteRoomMessageAction,
  editRoomMessageAction,
  getRoomThreadAction,
  listPinnedMessagesAction,
  listRoomMessagesAction,
  listThreadMessagesAction,
  markThreadReadAction,
  pinRoomMessageAction,
  removeRoomMessageUnfurlAction,
  retryRoomMentionAction,
  sendRoomMessageAction,
  setMessageReactionAction,
  unpinRoomMessageAction,
  updateRoomAction,
  markOrganizationChatRoomReadAction,
  toast,
} = vi.hoisted(() => {
  const mockSearch = { current: "" };
  return {
    mockIsMobileMedia: vi.fn((): boolean | undefined => false),
    mockHeaderRoomSlotHost: vi.fn((): HTMLElement | null => null),
    mockSearch,
    mockSearchParams: vi.fn(() => new URLSearchParams(mockSearch.current)),
    mockPathname: vi.fn(() => "/chat/rooms/room-channel"),
    mockReplace: vi.fn(),
    mockStreamMessages: vi.fn((): ChatRoomMessage[] => []),
    mockIsStreaming: vi.fn((): boolean => false),
    readStoredStreamParentMessageIdMock: vi.fn(
      (_roomId: string): string | null => null,
    ),
    sendStreamMessage: vi.fn((): boolean => true),
    useChatRoomRealtimeMock: vi.fn(),
    useCoworkerDirectRoomStreamMock: vi.fn(),
    useSelectedRoomChannelHealthMock: vi.fn(),
    listUnreadThreadReplyCountsAction: vi.fn(async () => ({
      ok: true as const,
      value: [] as ChatRoomThreadUnreadReplyCount[],
    })) as Mock,
    deleteRoomMessageAction: vi.fn() as Mock,
    editRoomMessageAction: vi.fn() as Mock,
    getRoomThreadAction: vi.fn() as Mock,
    listPinnedMessagesAction: vi.fn(async () => ({
      ok: true as const,
      value: { items: [], nextCursor: null, total: 0 },
    })) as Mock,
    listRoomMessagesAction: vi.fn(async () => ({
      ok: true as const,
      value: { messages: [] as ChatRoomMessage[], nextCursor: null },
    })) as Mock,
    listThreadMessagesAction: vi.fn(async () => ({
      ok: true as const,
      value: { messages: [] as ChatRoomMessage[], nextCursor: null },
    })) as Mock,
    markThreadReadAction: vi.fn() as Mock,
    pinRoomMessageAction: vi.fn() as Mock,
    removeRoomMessageUnfurlAction: vi.fn() as Mock,
    retryRoomMentionAction: vi.fn() as Mock,
    sendRoomMessageAction: vi.fn() as Mock,
    setMessageReactionAction: vi.fn() as Mock,
    unpinRoomMessageAction: vi.fn() as Mock,
    updateRoomAction: vi.fn() as Mock,
    markOrganizationChatRoomReadAction: vi.fn(async (roomId: string) => ({
      ok: true as const,
      value: {
        id: roomId,
        unreadCount: 0,
        unreadMentionCount: 0,
        markedUnread: false,
      },
    })) as Mock,
    toast: { error: vi.fn(), success: vi.fn() },
  };
});

export {
  deleteRoomMessageAction,
  editRoomMessageAction,
  getRoomThreadAction,
  listPinnedMessagesAction,
  listRoomMessagesAction,
  listThreadMessagesAction,
  listUnreadThreadReplyCountsAction,
  markOrganizationChatRoomReadAction,
  markThreadReadAction,
  mockHeaderRoomSlotHost,
  mockIsMobileMedia,
  mockIsStreaming,
  mockPathname,
  mockReplace,
  mockSearch,
  mockSearchParams,
  mockStreamMessages,
  pinRoomMessageAction,
  readStoredStreamParentMessageIdMock,
  removeRoomMessageUnfurlAction,
  retryRoomMentionAction,
  sendRoomMessageAction,
  sendStreamMessage,
  setMessageReactionAction,
  toast,
  unpinRoomMessageAction,
  updateRoomAction,
  useChatRoomRealtimeMock,
  useCoworkerDirectRoomStreamMock,
  useSelectedRoomChannelHealthMock,
};

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: mockReplace,
    refresh: vi.fn(),
  }),
  usePathname: () => mockPathname(),
  useSearchParams: () => mockSearchParams(),
}));

vi.mock("next-intl", () => {
  const translate = (key: string) => key;
  return {
    useTranslations: () => translate,
    useLocale: () => "en",
    useFormatter: () => ({
      relativeTime: (date: Date) => date.toISOString(),
    }),
  };
});

vi.mock("@/app/chat/components/day-separator", () => ({
  default: () => null,
  DayPill: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/hooks/use-is-apple-platform", () => ({
  default: () => false,
}));

vi.mock("@/hooks/use-mobile", () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobileMedia: () => mockIsMobileMedia(),
}));

vi.mock("@/app/components/header/use-header-room-slot-host", () => ({
  useHeaderRoomSlotHost: () => mockHeaderRoomSlotHost(),
}));

vi.mock("@/contexts/lazy-ably-provider", () => ({
  default: ({ children }: { children: ReactNode }) => (
    <InsideAbly value>{children}</InsideAbly>
  ),
}));

vi.mock("@/hooks/effects/use-chat-room-realtime", () => ({
  useChatRoomRealtime: useChatRoomRealtimeMock,
}));

vi.mock("@/hooks/effects/use-room-typing", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/effects/use-room-typing")>();
  return {
    ...actual,
    useRoomTypingSync: () => undefined,
  };
});

vi.mock("@/hooks/effects/use-selected-room-channel-health", () => ({
  useSelectedRoomChannelHealth: (...args: unknown[]) => {
    useSelectedRoomChannelHealthMock(...args);
  },
}));

vi.mock("@/app/chat/hooks/use-client-local-calendar-ready", () => ({
  useClientLocalCalendarReady: () => true,
}));

vi.mock(
  "@/app/chat/components/transcript-viewport",
  () => import("./transcript-viewport-stub"),
);

vi.mock("@/app/chat/hooks/use-coworker-direct-room-stream", () => ({
  readStoredStreamParentMessageId: (roomId: string) =>
    readStoredStreamParentMessageIdMock(roomId),
  useCoworkerDirectRoomStream: (...args: unknown[]) => {
    useCoworkerDirectRoomStreamMock(...args);
    return {
      streamOverlayMessages: mockStreamMessages(),
      isStreaming: mockIsStreaming(),
      activeStreamParentMessageId: null,
      sendStreamMessage,
    };
  },
}));

vi.mock("@/app/chat/actions", () => ({
  archiveRoomAction: vi.fn(),
  leaveRoomAction: vi.fn(),
  updateRoomAction,
  listUnreadThreadReplyCountsAction,
  deleteRoomMessageAction,
  editRoomMessageAction,
  getRoomThreadAction,
  listPinnedMessagesAction,
  listRoomMessagesAction,
  listThreadMessagesAction,
  markThreadReadAction,
  pinRoomMessageAction,
  removeRoomMessageUnfurlAction,
  retryRoomMentionAction,
  sendRoomMessageAction,
  setMessageReactionAction,
  unpinRoomMessageAction,
}));

vi.mock("@/components/chat/organization-chat-list.actions", () => ({
  markOrganizationChatRoomReadAction,
}));

vi.mock("../chat-participant-hover-card", () => ({
  ChatParticipantHoverCard: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock(
  import("@/components/chat/channel-discoverability-icon"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    ChannelDiscoverabilityIcon: () => (
      <span data-testid="channel-discoverability-icon" />
    ),
  }),
);

vi.mock("@/components/chat/live-member-presence-dot", () => ({
  LiveMemberPresenceDot: () => null,
  LiveMemberPresenceText: () => null,
}));

vi.mock("sonner", () => ({
  toast,
}));

export function userParticipant(
  id: string,
  name: string,
): ChatRoom["userMembers"][number] {
  return {
    id,
    name,
    email: `${id}@example.com`,
    image: null,
    presence: "offline",
  };
}

export function coworkerParticipant(
  id: string,
  name: string,
): ChatRoom["coworkerMembers"][number] {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    caption: null,
    image: null,
    presence: "online",
  };
}

export function channelRoom(overrides: Partial<ChatRoom> = {}): ChatRoom {
  return {
    id: "room-channel",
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
    createdAt: new Date("2026-07-01T12:00:00.000Z"),
    updatedAt: new Date("2026-07-01T12:00:00.000Z"),
    unreadCount: 0,
    unreadMentionCount: 0,
    starredAt: null,
    mutedAt: null,
    markedUnread: false,
    myAccess: "member",
    userMembers: [userParticipant("user-1", "Ada")],
    coworkerMembers: [],
    sokoBotMembers: [],
    ...overrides,
  };
}

export function sampleMessage(
  content = "history body",
  id = "msg-real",
): ChatRoomMessage {
  return {
    id,
    roomId: "room-channel",
    parentMessageId: null,
    content,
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
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    },
  };
}

export const organization = {
  id: "org-1",
  name: "Acme",
  slug: "acme",
} as Organization;

export type RoomsClientProps = ComponentProps<typeof RoomsClient>;

export function roomsClientBaseProps(
  overrides: Partial<RoomsClientProps> = {},
): RoomsClientProps {
  return {
    activeOrganization: organization,
    rooms: [channelRoom()],
    organizationMembers: [],
    currentUserId: "user-1",
    isOrgOwnerOrAdmin: false,
    coworkers: [],
    selectedRoomId: "room-channel",
    messageLoadFailed: false,
    membersLoadFailed: false,
    messages: [],
    messagesNextCursor: null,
    ...overrides,
  };
}

export function resetRoomsClientMocks() {
  mockSearch.current = "";
  mockIsMobileMedia.mockReset();
  mockIsMobileMedia.mockReturnValue(false);
  mockHeaderRoomSlotHost.mockReset();
  mockHeaderRoomSlotHost.mockReturnValue(null);
  mockSearchParams.mockReset();
  mockSearchParams.mockImplementation(
    () => new URLSearchParams(mockSearch.current),
  );
  mockPathname.mockReset();
  mockPathname.mockImplementation(() => "/chat/rooms/room-channel");
  mockReplace.mockReset();
  mockStreamMessages.mockReset();
  mockStreamMessages.mockReturnValue([]);
  mockIsStreaming.mockReset();
  mockIsStreaming.mockReturnValue(false);
  readStoredStreamParentMessageIdMock.mockReset();
  readStoredStreamParentMessageIdMock.mockReturnValue(null);
  sendStreamMessage.mockReset();
  sendStreamMessage.mockReturnValue(true);
  useChatRoomRealtimeMock.mockReset();
  useCoworkerDirectRoomStreamMock.mockReset();
  useSelectedRoomChannelHealthMock.mockReset();
  transcriptViewportEnd.openAtEnd = true;
}

beforeEach(() => {
  resetRoomsClientMocks();
});

export function createRoomsClient(
  overrides?: Partial<RoomsClientProps>,
): ReactElement {
  return <RoomsClient {...roomsClientBaseProps(overrides)} />;
}

/**
 * A room view reads through react-query, whose client the app layout gives
 * it. A test that brings its own wrapper brings its own client.
 */
export function renderWithQueryClient(
  ui: ReactElement,
  options?: RenderOptions,
) {
  return render(ui, { wrapper: TestQueryProvider, ...options });
}

export function renderRoomsClient(
  overrides?: Partial<RoomsClientProps>,
  options?: RenderOptions,
) {
  return renderWithQueryClient(createRoomsClient(overrides), options);
}
