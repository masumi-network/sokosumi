import "./rooms-client-harness";
import type { ChatRoom, ChatRoomMessage } from "@sokosumi/core-client";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, type Ref, useImperativeHandle } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearMembershipVisibleRoomsSnapshot,
  publishMembershipVisibleRooms,
} from "@/components/chat/membership-visible-rooms-store";
import { TestQueryProvider } from "@/test/query-provider";
import type { RoomComposerHandle } from "../room-composer";
import { RoomsClient } from "../rooms-client";
import {
  mockPathname,
  mockReplace,
  mockSearchParams,
  organization,
  renderRoomsClient,
  sampleMessage,
} from "./rooms-client-harness";

// The decisions entry loads through a server action; a DOM test has no server
// to run it on. The room has none to list.
vi.mock("@/app/chat/signal-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/chat/signal-actions")>()),
  listChatRoomDecisionsAction: async () => ({
    ok: true as const,
    value: { messages: [], nextCursor: null },
  }),
}));

vi.mock("@/app/chat/components/room-search-panel", () => ({
  RoomSearchPanel: ({
    mobileTrigger,
  }: Parameters<
    typeof import("@/app/chat/components/room-search-panel").RoomSearchPanel
  >[0]) => (
    <>
      <button type="button" data-testid="room-search-trigger" />
      <div className="md:hidden">{mobileTrigger?.(() => undefined, null)}</div>
    </>
  ),
}));

vi.mock("@/app/chat/components/unread-threads-panel", () => ({
  UnreadThreadsPanel: ({
    onToggle,
    isOpen,
  }: {
    onToggle: () => void;
    isOpen: boolean;
  }) => (
    <button
      type="button"
      data-testid="unread-threads-trigger"
      aria-expanded={isOpen}
      onClick={onToggle}
    />
  ),
}));

vi.mock("../room-file-drop-zone", () => ({
  RoomFileDropZone: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("../room-session-composer", () => ({
  RoomSessionComposer: ({
    ref,
    focusOnMount,
    placeholder,
  }: {
    ref?: Ref<RoomComposerHandle>;
    focusOnMount?: boolean;
    placeholder?: string;
  }) => {
    useImperativeHandle(ref, () => ({
      attachFiles: () => undefined,
      focus: () => undefined,
    }));
    return (
      <div
        data-testid="room-session-composer"
        data-focus-on-mount={String(Boolean(focusOnMount))}
        data-placeholder={placeholder}
      />
    );
  },
}));

vi.mock("../room-message-row", () => ({
  ChatMessageRow: ({
    message,
    onQuote,
    onOpenThread,
    onToggleReaction,
    onStartEdit,
  }: {
    message: ChatRoomMessage;
    onQuote?: unknown;
    onOpenThread?: (message: ChatRoomMessage) => void;
    onToggleReaction?: unknown;
    onStartEdit?: unknown;
  }) => (
    <div
      data-testid="chat-message-row"
      data-can-quote={String(Boolean(onQuote))}
      data-can-open-thread={String(Boolean(onOpenThread))}
      data-can-react={String(Boolean(onToggleReaction))}
      data-can-edit={String(Boolean(onStartEdit))}
    >
      {message.content}
      {typeof onOpenThread === "function" ? (
        <button
          type="button"
          aria-label={`open thread ${message.id}`}
          onClick={() => onOpenThread(message)}
        />
      ) : null}
    </div>
  ),
}));

vi.mock("../thread-panel", () => ({
  ThreadPanel: ({ canQuote }: { canQuote?: boolean }) => (
    <aside
      data-testid="thread-panel"
      data-can-quote={String(Boolean(canQuote))}
    />
  ),
}));

vi.mock("../thread-list-panel", () => ({
  ThreadListPanel: ({ labels }: { labels: { emptyHint?: string } }) => (
    <aside
      data-testid="thread-list-panel"
      data-empty-hint={labels.emptyHint ?? ""}
    />
  ),
}));

vi.mock("../edit-channel-dialog", () => ({
  EditChannelDialog: ({
    children,
    open,
  }: {
    children?: ReactNode;
    open?: boolean;
  }) => (
    <>
      {children}
      <div data-testid="edit-channel-dialog-probe" data-open={String(open)} />
    </>
  ),
}));

function participant(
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

function channelRoom(): ChatRoom {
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
    userMembers: [
      participant("user-1", "Ada"),
      participant("user-2", "Bob"),
      participant("user-3", "Cara"),
    ],
    coworkerMembers: [],
    sokoBotMembers: [],
  };
}

function humanDirectRoom(): ChatRoom {
  return {
    ...channelRoom(),
    id: "room-direct",
    name: "Ada, Bob",
    slug: "direct",
    kind: "direct",
    userMembers: [participant("user-1", "Ada"), participant("user-2", "Bob")],
  };
}

function groupDirectRoom(): ChatRoom {
  return {
    ...humanDirectRoom(),
    id: "room-group",
    name: "Ada, Bob, Cara",
    userMembers: [
      participant("user-1", "Ada"),
      participant("user-2", "Bob"),
      participant("user-3", "Cara"),
    ],
  };
}

function roomClientProps(room: ChatRoom, isOrgOwnerOrAdmin = false) {
  return {
    activeOrganization: organization,
    rooms: [room],
    organizationMembers: [] as [],
    currentUserId: "user-1",
    isOrgOwnerOrAdmin,
    coworkers: [] as [],
    selectedRoomId: room.id,
    messageLoadFailed: false,
    membersLoadFailed: false,
    messages: [] as [],
    messagesNextCursor: null,
  };
}

function renderRoom(
  room: ChatRoom,
  {
    isOrgOwnerOrAdmin = false,
    messages = [],
  }: { isOrgOwnerOrAdmin?: boolean; messages?: ChatRoomMessage[] } = {},
) {
  return renderRoomsClient(
    { ...roomClientProps(room, isOrgOwnerOrAdmin), messages },
    { wrapper: TestQueryProvider },
  );
}

function rowFor(content: string) {
  const row = screen
    .getAllByTestId("chat-message-row")
    .find((element) => element.textContent === content);
  if (!row) throw new Error(`No row for ${content}`);
  return row;
}

describe("RoomsClient read-only Direct updates", () => {
  afterEach(() => {
    cleanup();
    clearMembershipVisibleRoomsSnapshot();
  });

  it("replaces the composer when the sidebar refresh learns the peer left", async () => {
    const room = humanDirectRoom();
    await act(async () => renderRoom(room));
    expect(screen.getByTestId("room-session-composer")).toBeInTheDocument();

    act(() => {
      publishMembershipVisibleRooms(
        [
          {
            ...room,
            isReadOnly: true,
            userMembers: [participant("user-1", "Ada")],
            formerUserMembers: [
              {
                id: "user-2",
                name: "Bob",
                email: "bob@example.com",
                image: null,
              },
            ],
          },
        ],
        organization.id,
        "user-1",
      );
    });

    await waitFor(() => {
      expect(screen.queryByTestId("room-session-composer")).toBeNull();
      expect(screen.getByText("readOnlyDirectNotice")).toBeInTheDocument();
    });
    expect(screen.getByTestId("room-open-title")).toHaveTextContent("Bob");
  });

  it("restores the composer when a later room fetch includes the returning peer", async () => {
    const room = humanDirectRoom();
    await act(async () =>
      renderRoom({
        ...room,
        isReadOnly: true,
        userMembers: [participant("user-1", "Ada")],
        formerUserMembers: [
          { id: "user-2", name: "Bob", email: "bob@example.com", image: null },
        ],
      }),
    );
    expect(screen.queryByTestId("room-session-composer")).toBeNull();

    act(() => {
      publishMembershipVisibleRooms([room], organization.id, "user-1");
    });

    await waitFor(() => {
      expect(screen.getByTestId("room-session-composer")).toBeInTheDocument();
      expect(screen.queryByText("readOnlyDirectNotice")).toBeNull();
    });
  });

  it("uses a refreshed page roster ahead of a stale read-only sidebar snapshot", async () => {
    const room = humanDirectRoom();
    const readOnlyRoom = {
      ...room,
      isReadOnly: true,
      userMembers: [participant("user-1", "Ada")],
      formerUserMembers: [
        { id: "user-2", name: "Bob", email: "bob@example.com", image: null },
      ],
    };
    const view = await act(async () => renderRoom(readOnlyRoom));
    act(() => {
      publishMembershipVisibleRooms([readOnlyRoom], organization.id, "user-1");
    });
    await act(async () =>
      view.rerender(<RoomsClient {...roomClientProps(room)} />),
    );

    expect(screen.getByTestId("room-session-composer")).toBeInTheDocument();
    expect(screen.queryByText("readOnlyDirectNotice")).toBeNull();
  });

  it("ignores attention-only updates to the sidebar's older roster", async () => {
    const room = humanDirectRoom();
    publishMembershipVisibleRooms([room], organization.id, "user-1");
    await act(async () =>
      renderRoom({
        ...room,
        isReadOnly: true,
        userMembers: [participant("user-1", "Ada")],
        formerUserMembers: [
          { id: "user-2", name: "Bob", email: "bob@example.com", image: null },
        ],
      }),
    );

    act(() => {
      publishMembershipVisibleRooms(
        [{ ...room, unreadCount: 0, markedUnread: false }],
        organization.id,
        "user-1",
      );
    });

    expect(screen.queryByTestId("room-session-composer")).toBeNull();
    expect(screen.getByText("readOnlyDirectNotice")).toBeInTheDocument();
  });

  it("keeps a fresh read-only page disabled when the sidebar still has the old roster", async () => {
    const room = humanDirectRoom();
    publishMembershipVisibleRooms([room], organization.id, "user-1");
    await act(async () =>
      renderRoom({
        ...room,
        isReadOnly: true,
        userMembers: [participant("user-1", "Ada")],
        formerUserMembers: [
          { id: "user-2", name: "Bob", email: "bob@example.com", image: null },
        ],
      }),
    );

    expect(screen.queryByTestId("room-session-composer")).toBeNull();
    expect(screen.getByText("readOnlyDirectNotice")).toBeInTheDocument();
    expect(screen.getByTestId("room-open-title")).toHaveTextContent("Bob");
  });
  it("offers no Quote, Reaction or new Thread on a read-only Direct", async () => {
    await act(async () =>
      renderRoom(
        {
          ...humanDirectRoom(),
          isReadOnly: true,
          userMembers: [participant("user-1", "Ada")],
          formerUserMembers: [
            {
              id: "user-2",
              name: "Bob",
              email: "bob@example.com",
              image: null,
            },
          ],
        },
        {
          messages: [
            { ...sampleMessage("no replies", "msg-1"), roomId: "room-direct" },
            {
              ...sampleMessage("has replies", "msg-2"),
              roomId: "room-direct",
              threadReplyCount: 2,
            },
          ],
        },
      ),
    );

    const plain = rowFor("no replies");
    expect(plain).toHaveAttribute("data-can-quote", "false");
    expect(plain).toHaveAttribute("data-can-react", "false");
    expect(plain).toHaveAttribute("data-can-open-thread", "false");
    // RoomsClient still hands over the edit handler; the row itself limits
    // it to the viewer's own messages.
    expect(plain).toHaveAttribute("data-can-edit", "true");

    // An existing Thread stays readable, but nothing can be added to it.
    const withReplies = rowFor("has replies");
    expect(withReplies).toHaveAttribute("data-can-open-thread", "true");
    expect(withReplies).toHaveAttribute("data-can-quote", "false");
    expect(withReplies).toHaveAttribute("data-can-react", "false");
    await act(async () =>
      fireEvent.click(screen.getByLabelText("open thread msg-2")),
    );
    expect(screen.getByTestId("thread-panel")).toHaveAttribute(
      "data-can-quote",
      "false",
    );
  });

  it("gives a read-only Direct's empty Threads no hint to start one", async () => {
    const user = userEvent.setup();
    await act(async () =>
      renderRoom({
        ...humanDirectRoom(),
        isReadOnly: true,
        userMembers: [participant("user-1", "Ada")],
        formerUserMembers: [
          { id: "user-2", name: "Bob", email: "bob@example.com", image: null },
        ],
      }),
    );

    await user.click(screen.getByTestId("unread-threads-trigger"));
    expect(screen.getByTestId("thread-list-panel")).toHaveAttribute(
      "data-empty-hint",
      "",
    );
  });

  it("tells a writable Direct's empty Threads how one starts", async () => {
    const user = userEvent.setup();
    await act(async () => renderRoom(humanDirectRoom()));

    await user.click(screen.getByTestId("unread-threads-trigger"));
    expect(screen.getByTestId("thread-list-panel")).toHaveAttribute(
      "data-empty-hint",
      "UnreadThreads.emptyHint",
    );
  });

  it("keeps Quote, Reactions and Threads on a writable Direct", async () => {
    await act(async () =>
      renderRoom(humanDirectRoom(), {
        messages: [
          { ...sampleMessage("no replies", "msg-1"), roomId: "room-direct" },
        ],
      }),
    );

    const row = rowFor("no replies");
    expect(row).toHaveAttribute("data-can-quote", "true");
    expect(row).toHaveAttribute("data-can-react", "true");
    expect(row).toHaveAttribute("data-can-open-thread", "true");
    await act(async () =>
      fireEvent.click(screen.getByLabelText("open thread msg-1")),
    );
    expect(screen.getByTestId("thread-panel")).toHaveAttribute(
      "data-can-quote",
      "true",
    );
  });
});

/** An organization owner or admin, whose channel title opens the settings. */
const AS_ADMIN = { isOrgOwnerOrAdmin: true };

describe("RoomsClient edit channel deep link", () => {
  it("labels Self Direct You and shows its private-notes empty state", () => {
    renderRoom({
      ...humanDirectRoom(),
      isSelfDirect: true,
      isGroupDirect: false,
      groupName: null,
      userMembers: [participant("user-1", "Ada")],
      organizationId: null,
    });
    expect(screen.getByTestId("room-open-title")).toHaveTextContent(
      "SelfDirect.you",
    );
    expect(screen.getByTestId("dm-sidebar-avatar-user-1")).toBeInTheDocument();
    expect(screen.getByText("SelfDirect.description")).toBeInTheDocument();
    expect(screen.queryByTestId("room-roster-trigger")).toBeNull();
  });

  // Put the implementations back, not one fixed return: a stable
  // `searchParams` identity would quietly stop effects keyed on it from
  // re-running in the describes below.
  afterEach(() => {
    mockSearchParams.mockImplementation(() => new URLSearchParams());
    mockPathname.mockImplementation(() => "/chat/rooms/room-channel");
    mockReplace.mockClear();
  });

  // The channel row's overflow menu asks for the dialog on the URL, because
  // the sidebar it lives in has neither the roster nor the reader's role.
  it("opens the edit dialog the URL asks for", () => {
    mockSearchParams.mockReturnValueOnce(new URLSearchParams("edit=1"));

    renderRoom(channelRoom(), AS_ADMIN);

    expect(screen.getByTestId("edit-channel-dialog-probe")).toHaveAttribute(
      "data-open",
      "true",
    );
  });

  // Settings are an owner's or admin's; anyone else's ask gets the members
  // panel, where they manage who is in the channel.
  it("opens the members panel the URL asks for a reader who cannot change settings", async () => {
    mockSearchParams.mockReturnValueOnce(new URLSearchParams("edit=1"));

    renderRoom(channelRoom());

    expect(await screen.findByTestId("room-roster-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("edit-channel-dialog-probe")).toBeNull();
  });

  it("leaves the dialog shut when the URL asks for nothing", () => {
    renderRoom(channelRoom(), AS_ADMIN);

    expect(screen.getByTestId("edit-channel-dialog-probe")).toHaveAttribute(
      "data-open",
      "false",
    );
  });

  // A direct room has no dialog to open, so it has no ask to read. Reachable
  // by hand, since the row that asks is on channels only.
  it("ignores the ask on a direct room", () => {
    mockSearchParams.mockReturnValue(new URLSearchParams("edit=1"));
    mockPathname.mockReturnValue("/chat/rooms/room-direct");

    renderRoom(humanDirectRoom());

    expect(screen.queryByTestId("edit-channel-dialog-probe")).toBeNull();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe("RoomsClient room header chrome", () => {
  it("makes the channel title the settings trigger and keeps search with the right actions", () => {
    renderRoom(channelRoom(), AS_ADMIN);

    const title = screen.getByTestId("room-open-title");
    const search = screen.getByTestId("room-search-trigger");
    const threads = screen.getByTestId("unread-threads-trigger");

    expect(title.tagName).toBe("BUTTON");
    expect(title).toHaveAttribute("title", "editChannel");
    expect(title).toHaveAccessibleName("general");
    expect(title).toContainElement(
      screen.getByTestId("channel-discoverability-icon"),
    );
    expect(title).toHaveClass("text-foreground");
    expect(title.className).toContain("[@media(hover:hover)]:hover:bg-");
    expect(title.className).toContain("focus-visible:ring-inset");
    expect(search.parentElement).toContainElement(threads);
    expect(title.parentElement).not.toContainElement(search);
    expect(screen.getByRole("button", { name: "general" })).toBe(title);
    expect(screen.getByTestId("edit-channel-dialog-probe")).toBeTruthy();
  });

  // Screen readers list headings and the route announcer reads the first
  // one; without it a room was "Sokosumi - Chat" like every other room.
  it("makes the room name the page's heading", () => {
    renderRoom(channelRoom());
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "general",
    );

    cleanup();
    renderRoom(humanDirectRoom());
    const direct = screen.getByRole("heading", { level: 1 });
    expect(direct).toHaveTextContent("Bob");
    // A heading holds phrasing content only.
    expect(direct.querySelector("div, p")).toBeNull();

    // The self Direct's face is decoration: its initials stay out of the name.
    cleanup();
    renderRoom({
      ...humanDirectRoom(),
      isSelfDirect: true,
      isGroupDirect: false,
      groupName: null,
      userMembers: [participant("user-1", "Ada")],
      organizationId: null,
    });
    const self = screen.getByRole("heading", { level: 1 });
    expect(self).toHaveAccessibleName("SelfDirect.youNamed");
    expect(self.querySelector("div, p")).toBeNull();
  });

  it("opens the members panel from a plain member's channel title", async () => {
    const user = userEvent.setup();
    renderRoom(channelRoom());

    const title = screen.getByTestId("room-open-title");
    expect(title.tagName).toBe("BUTTON");
    expect(title).toHaveAttribute("title", "RoomRoster.open");
    expect(title).toHaveAttribute("aria-controls", "room-roster-panel");
    expect(screen.queryByTestId("edit-channel-dialog-probe")).toBeNull();

    await user.click(title);

    expect(screen.getByTestId("room-roster-panel")).toBeInTheDocument();
    expect(title).toHaveAttribute("aria-expanded", "true");
  });

  it("shows a Channel topic on the line under the title, not inside the edit trigger", () => {
    renderRoom({ ...channelRoom(), topic: "Weekly launch planning" }, AS_ADMIN);

    const title = screen.getByTestId("room-open-title");
    const subtitle = screen.getByTestId("room-open-subtitle");

    expect(subtitle).toHaveTextContent("Weekly launch planning");
    expect(title).not.toContainElement(subtitle);
    expect(title).toHaveAccessibleName("general");
    expect(title).toHaveAttribute("title", "editChannel");
    expect(subtitle).toHaveAttribute("title", "Weekly launch planning");
    // Beside the heading, not in it: the topic is not part of the room's name.
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).not.toContainElement(subtitle);
    expect(heading.parentElement).toContainElement(subtitle);
    expect(subtitle.tagName).not.toBe("BUTTON");
    expect(
      screen.queryByRole("button", { name: "Weekly launch planning" }),
    ).toBeNull();
  });

  it("keeps the Channel name as identity when a topic is present", () => {
    renderRoom({
      ...channelRoom(),
      name: "Everyone",
      topic: "General discussions & updates",
    });

    expect(screen.getByTestId("room-open-title")).toHaveAccessibleName(
      "Everyone",
    );
    expect(screen.getByTestId("room-open-subtitle")).toHaveTextContent(
      "General discussions & updates",
    );
  });

  it("trims a Channel topic for display", () => {
    renderRoom({ ...channelRoom(), topic: "  Weekly launch planning  " });

    const subtitle = screen.getByTestId("room-open-subtitle");
    expect(subtitle).toHaveTextContent("Weekly launch planning");
    expect(subtitle).toHaveAttribute("title", "Weekly launch planning");
  });

  it.each([
    ["a Channel without a topic", { ...channelRoom(), topic: null }],
    ["a Channel with a blank topic", { ...channelRoom(), topic: "   " }],
    ["a group Direct", { ...groupDirectRoom(), isGroupDirect: true }],
  ])("counts the members of %s on the second line", (_name, room) => {
    renderRoom(room);

    expect(screen.getByTestId("room-open-subtitle")).toHaveTextContent(
      "Browse.memberCount",
    );
  });

  it("names a 1:1 Direct on the second line, never a topic", () => {
    renderRoom({ ...humanDirectRoom(), topic: "Should stay hidden" });

    expect(screen.getByTestId("room-open-subtitle")).toHaveTextContent(
      "headerDirect",
    );
    expect(screen.queryByText("Should stay hidden")).toBeNull();
    expect(screen.getByTestId("room-open-title").tagName).not.toBe("BUTTON");
  });

  it("shows a 1:1 Direct's face beside its name at every width, not in the heading's name", () => {
    renderRoom(humanDirectRoom());

    const heading = screen.getByRole("heading", { level: 1 });
    const face = screen.getByTestId("room-title-face");
    expect(heading).toContainElement(face);
    // Tablet hides the sidebar, so the header is the room's identity there
    // too: no width swaps the face for the generic Direct icon.
    expect(face.className).not.toMatch(/(^|\s)\w+:hidden/);
    expect(heading.querySelector("svg")).toBeNull();
    // The face fills its mark box: 24 px on a phone, the 20 px box from md.
    expect(face.querySelector("[data-slot=avatar]")).toHaveClass(
      "size-6",
      "md:size-5",
    );
    expect(face).toHaveAttribute("aria-hidden", "true");
    expect(heading).toHaveAccessibleName("Bob");
    // Only the face: presence or a bot's status hidden here would be seen
    // but never heard, so none of it is drawn.
    expect(face.querySelector("[data-testid^='dm-sidebar-']")).toBeNull();
    expect(face.textContent).toBe("BO");
  });

  it("names a self Direct on the second line", () => {
    renderRoom({
      ...humanDirectRoom(),
      isSelfDirect: true,
      userMembers: [participant("user-1", "Ada")],
    });

    expect(screen.getByTestId("room-open-subtitle")).toHaveTextContent(
      "headerSelfDirect",
    );
  });

  it("asks for a note in a self Direct's composer", () => {
    renderRoom({
      ...humanDirectRoom(),
      isSelfDirect: true,
      userMembers: [participant("user-1", "Ada")],
    });

    expect(screen.getByTestId("room-session-composer")).toHaveAttribute(
      "data-placeholder",
      "SelfDirect.composerPlaceholder",
    );
  });

  it("names the other person in a 1:1 Direct's composer", () => {
    renderRoom(humanDirectRoom());

    expect(screen.getByTestId("room-session-composer")).toHaveAttribute(
      "data-placeholder",
      "directComposerPlaceholder",
    );
  });

  it("keeps Direct titles static and still puts search with the right actions", () => {
    renderRoom(humanDirectRoom());

    const title = screen.getByTestId("room-open-title");
    const search = screen.getByTestId("room-search-trigger");
    const threads = screen.getByTestId("unread-threads-trigger");

    expect(title.tagName).not.toBe("BUTTON");
    expect(search.parentElement).toContainElement(threads);
    expect(screen.queryByRole("button", { name: "editChannel" })).toBeNull();
    expect(screen.queryByTestId("edit-channel-dialog-probe")).toBeNull();
  });

  it("opens the Members rail from the face stack and yields the rail to threads", async () => {
    const user = userEvent.setup();
    renderRoom(channelRoom());

    const trigger = await screen.findByTestId("room-roster-trigger");
    expect(trigger).toHaveAttribute("aria-controls", "room-roster-panel");
    expect(trigger).toHaveAttribute("title", "RoomRoster.open");
    await user.click(trigger);
    expect(screen.getByTestId("room-roster-panel")).toHaveAttribute(
      "id",
      "room-roster-panel",
    );

    await user.click(screen.getByTestId("unread-threads-trigger"));
    expect(screen.queryByTestId("room-roster-panel")).toBeNull();
    expect(screen.getByTestId("thread-list-panel")).toBeTruthy();

    await user.click(trigger);
    expect(screen.queryByTestId("thread-list-panel")).toBeNull();
    expect(screen.getByTestId("room-roster-panel")).toBeTruthy();
  });

  it("offers Message on a person in the roster from the personal workspace", async () => {
    const user = userEvent.setup();
    const group = { ...groupDirectRoom(), organizationId: null };
    renderRoomsClient(
      { ...roomClientProps(group), activeOrganization: null },
      { wrapper: TestQueryProvider },
    );

    await user.click(await screen.findByTestId("room-roster-trigger"));

    const bobRow = screen
      .getAllByTestId("room-roster-member")
      .find((row) => within(row).queryByText("Bob"));
    expect(bobRow).toBeDefined();
    expect(within(bobRow!).getByTitle("RoomRoster.message")).toBeEnabled();
  });

  it("hides the roster control on human 1:1 directs", async () => {
    renderRoom(humanDirectRoom());
    await screen.findByTestId("unread-threads-trigger");
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("room-roster-trigger")).toBeNull();
    expect(screen.queryByTestId("edit-channel-dialog-probe")).toBeNull();
  });

  it("closes the Members rail when a group Direct shrinks to 1:1", async () => {
    const user = userEvent.setup();
    const group = groupDirectRoom();
    const { rerender } = renderRoom(group);

    const trigger = await screen.findByTestId("room-roster-trigger");
    await user.click(trigger);
    expect(screen.getByTestId("room-roster-panel")).toBeTruthy();

    const pair: ChatRoom = {
      ...group,
      userMembers: group.userMembers.slice(0, 2),
    };
    rerender(<RoomsClient {...roomClientProps(pair)} />);

    await waitFor(() => {
      expect(screen.queryByTestId("room-roster-panel")).toBeNull();
      expect(screen.queryByTestId("room-roster-trigger")).toBeNull();
    });
  });

  it("gathers search, pinned, decisions, threads and members into one mobile menu", async () => {
    const user = userEvent.setup();
    renderRoom(channelRoom());

    const menu = screen.getByTestId("room-header-menu-trigger");
    expect(menu).toHaveAccessibleName("headerMore");
    // Desktop keeps its own buttons; CSS shows one set per breakpoint.
    expect(menu.closest(".md\\:hidden")).not.toBeNull();
    expect(
      screen.getByTestId("pinned-messages-trigger").parentElement,
    ).toHaveClass("hidden", "md:contents");

    await user.click(menu);
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "RoomSearch.open",
      "PinnedMessages.open",
      "Signals.Decisions.open",
      "UnreadThreads.open",
      "RoomRoster.open",
    ]);

    await user.click(
      screen.getByRole("menuitem", { name: "UnreadThreads.open" }),
    );
    expect(screen.getByTestId("thread-list-panel")).toBeTruthy();

    await user.click(menu);
    await user.click(screen.getByRole("menuitem", { name: "RoomRoster.open" }));
    expect(screen.getByTestId("room-roster-panel")).toBeTruthy();

    await user.click(menu);
    await user.keyboard("{ArrowDown}");
    await user.click(
      screen.getByRole("menuitem", { name: "Signals.Decisions.open" }),
    );
    expect(await screen.findByTestId("room-decisions-panel")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("room-decisions-panel")).toBeNull(),
    );
    expect(menu).toHaveFocus();
  });

  it("opens the decisions log only once the mobile menu has closed", async () => {
    const user = userEvent.setup();
    renderRoom(channelRoom());

    await user.click(screen.getByTestId("room-header-menu-trigger"));
    // The menu animates out, as in the browser, so it lingers after the pick.
    screen.getByRole("menu").style.animationName = "menu-exit";
    await user.click(
      screen.getByRole("menuitem", { name: "Signals.Decisions.open" }),
    );
    // A mouse leaving the picked item hands focus back to the closing menu.
    // A log already open then takes that as focus outside and closes.
    const menu = screen.getByRole("menu", { hidden: true });
    expect(screen.queryByTestId("room-decisions-panel")).toBeNull();

    fireEvent.animationEnd(menu, { animationName: "menu-exit" });
    expect(await screen.findByTestId("room-decisions-panel")).toBeTruthy();
  });

  it("keeps the fix-a-tag note out of an empty decisions log", async () => {
    const user = userEvent.setup();
    renderRoom(channelRoom());

    await user.click(await screen.findByTestId("room-decisions-trigger"));
    const panel = await screen.findByTestId("room-decisions-panel");
    expect(await within(panel).findByText(/Decisions\.empty$/)).toBeTruthy();
    expect(within(panel).queryByText(/Decisions\.note$/)).toBeNull();
  });

  it("offers search and threads in a 1:1 Direct's mobile menu", async () => {
    const user = userEvent.setup();
    renderRoom(humanDirectRoom());

    await user.click(screen.getByTestId("room-header-menu-trigger"));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["RoomSearch.open", "UnreadThreads.open"]);
  });

  it("shows the roster control on group directs without channel settings", async () => {
    renderRoom(groupDirectRoom());
    expect(await screen.findByTestId("room-roster-trigger")).toBeTruthy();
    expect(screen.queryByTestId("edit-channel-dialog-probe")).toBeNull();
  });
});
