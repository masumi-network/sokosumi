import type {
  ChatPerson,
  ChatRoom,
  Coworker,
  Member,
} from "@sokosumi/core-client";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomActionResult } from "@/app/chat/actions";
import { OrganizationSeatContext } from "@/contexts/organization-seat-context";
import { CreateDirectDialog } from "./create-direct-dialog";

const {
  loadChatComposeRosterActionMock,
  createDirectRoomActionMock,
  ensureCoworkerDirectRoomActionMock,
  notifyOrganizationChatRoomsChangedMock,
  assignMock,
} = vi.hoisted(() => ({
  loadChatComposeRosterActionMock: vi.fn(),
  createDirectRoomActionMock: vi.fn(),
  ensureCoworkerDirectRoomActionMock: vi.fn(),
  notifyOrganizationChatRoomsChangedMock: vi.fn(),
  assignMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { name?: string }) =>
    values?.name ? `${key}:${values.name}` : key,
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/app/chat/actions", () => ({
  loadChatComposeRosterAction: loadChatComposeRosterActionMock,
  createDirectRoomAction: createDirectRoomActionMock,
  ensureCoworkerDirectRoomAction: ensureCoworkerDirectRoomActionMock,
  ensureSokoBotDirectRoomAction: vi.fn(),
}));

vi.mock("@/components/chat/organization-chat-events", () => ({
  notifyOrganizationChatRoomsChanged: notifyOrganizationChatRoomsChangedMock,
}));

function renderSeated(ui: ReactElement) {
  return render(
    <OrganizationSeatContext value={true}>{ui}</OrganizationSeatContext>,
  );
}

function member(id: string, name: string): Member {
  return {
    id: `member-${id}`,
    organizationId: "org-1",
    role: "member",
    seatAssignedAt: null,
    createdAt: new Date("2026-07-01T12:00:00.000Z"),
    lastSeenAt: null,
    user: {
      id,
      name,
      email: `${id}@example.com`,
      image: null,
    },
  };
}

function person(id: string, name: string): ChatPerson {
  return { id, name, email: `${id}@example.com`, image: null };
}

function room(id: string): ChatRoom {
  return { id } as ChatRoom;
}

function coworker(id: string, name: string): Coworker {
  return { id, name, slug: name.toLowerCase() } as Coworker;
}

describe("CreateDirectDialog", () => {
  beforeEach(() => {
    assignMock.mockReset();
    vi.stubGlobal("location", { assign: assignMock });
    loadChatComposeRosterActionMock.mockReset();
    createDirectRoomActionMock.mockReset();
    ensureCoworkerDirectRoomActionMock.mockReset();
    notifyOrganizationChatRoomsChangedMock.mockReset();
    loadChatComposeRosterActionMock.mockResolvedValue({
      ok: true,
      value: {
        currentUserId: "user-self",
        currentUserName: "Ada",
        currentUserImage: "https://example.com/ada.png",
        organizationName: "Acme",
        hasOrganization: true,
        canCreateExternal: false,
        members: [member("user-self", "Ada"), member("user-2", "Francis")],
        people: [person("user-2", "Francis")],
        coworkers: [],
        sokoBots: [],
        membersLoadFailed: false,
        peopleLoadFailed: false,
      },
    });
    createDirectRoomActionMock.mockResolvedValue({
      ok: true,
      value: room("room-direct"),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens self-chat with the keyboard and keeps recipient selection exclusive", async () => {
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);
    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    const self = await screen.findByRole("button", {
      name: /SelfDirect.messageYourself/,
    });
    expect(createDirectRoomActionMock).not.toHaveBeenCalled();
    const targets = screen
      .getByTestId("direct-roster-scrollport")
      .querySelectorAll("button");
    expect(targets[0]).toBe(self);
    self.focus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("button", { name: /Francis/ }).hasAttribute("disabled"),
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "Dialog.create" }));
    expect(createDirectRoomActionMock).toHaveBeenCalledWith({
      memberUserIds: ["user-self"],
    });
    expect(assignMock).toHaveBeenCalledWith("/chat/rooms/room-direct");
  });

  it.each(["SelfDirect.messageYourself", "SelfDirect.you", "Ada"])(
    "finds self by %s without using the member roster",
    async (query) => {
      loadChatComposeRosterActionMock.mockResolvedValue({
        ok: true,
        value: {
          currentUserId: "user-self",
          currentUserName: "Ada",
          currentUserImage: null,
          organizationName: "",
          hasOrganization: false,
          canCreateExternal: false,
          members: [],
          people: [],
          coworkers: [],
          sokoBots: [],
          membersLoadFailed: false,
          peopleLoadFailed: true,
        },
      });
      const user = userEvent.setup();
      renderSeated(<CreateDirectDialog />);
      await user.click(screen.getByRole("button", { name: "Draft.title" }));
      await user.type(screen.getByRole("textbox"), query);
      await user.click(
        await screen.findByRole("button", {
          name: /SelfDirect.messageYourself/,
        }),
      );
      await user.click(screen.getByRole("button", { name: "Dialog.create" }));
      expect(assignMock).toHaveBeenCalledWith("/chat/rooms/room-direct");
    },
  );

  it("keeps self selected while opening and allows retry after a transport failure", async () => {
    const pending = Promise.withResolvers<RoomActionResult<ChatRoom>>();
    createDirectRoomActionMock.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);
    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await user.click(
      await screen.findByRole("button", { name: /SelfDirect.messageYourself/ }),
    );
    await user.click(screen.getByRole("button", { name: "Dialog.create" }));
    expect(
      screen.getByRole("button", { name: "Dialog.create" }),
    ).toHaveAttribute("aria-busy", "true");
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("heading", { name: "Draft.title" }),
    ).toBeInTheDocument();
    await act(async () => pending.reject(new Error("Connection lost")));
    expect(toast.error).toHaveBeenCalledWith("Draft.openFailed");
    const create = screen.getByRole("button", { name: "Dialog.create" });
    expect(create).not.toHaveAttribute("aria-busy");
    await user.click(create);
    expect(createDirectRoomActionMock).toHaveBeenNthCalledWith(2, {
      memberUserIds: ["user-self"],
    });
    expect(assignMock).toHaveBeenCalledWith("/chat/rooms/room-direct");
  });

  it("shows the reader's own initials on Message yourself, not the label's", async () => {
    const roster = await loadChatComposeRosterActionMock();
    loadChatComposeRosterActionMock.mockResolvedValueOnce({
      ...roster,
      value: {
        ...roster.value,
        currentUserName: "Ada Tester",
        currentUserImage: null,
      },
    });
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);
    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    const self = await screen.findByRole("button", {
      name: /SelfDirect.messageYourself/,
    });
    expect(self).toHaveTextContent(/^AT/);
    await user.click(self);
    expect(screen.getByTestId("direct-recipient-composer")).toHaveTextContent(
      /AT\s*SelfDirect.messageYourself/,
    );
  });

  it("prevents selecting self alongside a peer", async () => {
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);
    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await user.click(await screen.findByRole("button", { name: /Francis/ }));
    expect(
      screen.getByRole("button", { name: /SelfDirect.messageYourself/ }),
    ).toBeDisabled();
  });

  it("creates a Direct without navigating away first, then opens the room", async () => {
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);

    expect(screen.queryByRole("link")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Draft.title" }));

    await screen.findByRole("heading", { name: "Draft.title" });
    await user.click(await screen.findByRole("button", { name: /Francis/ }));
    await user.click(screen.getByRole("button", { name: "Dialog.create" }));

    await waitFor(() => {
      expect(createDirectRoomActionMock).toHaveBeenCalledWith({
        memberUserIds: ["user-2"],
      });
    });
    expect(ensureCoworkerDirectRoomActionMock).not.toHaveBeenCalled();
    expect(notifyOrganizationChatRoomsChangedMock).toHaveBeenCalledWith(
      room("room-direct"),
    );
    expect(assignMock).toHaveBeenCalledWith("/chat/rooms/room-direct");
  });

  it("starts a group with people from other Organizations and External channels in the personal workspace", async () => {
    loadChatComposeRosterActionMock.mockResolvedValue({
      ok: true,
      value: {
        currentUserId: "user-self",
        currentUserName: "Ada",
        currentUserImage: null,
        organizationName: "",
        hasOrganization: false,
        canCreateExternal: false,
        members: [],
        people: [person("user-2", "Francis"), person("user-eve", "Eve")],
        coworkers: [],
        sokoBots: [],
        membersLoadFailed: false,
        peopleLoadFailed: false,
      },
    });
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);

    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await user.click(await screen.findByRole("button", { name: /Francis/ }));
    await user.click(screen.getByRole("button", { name: /Eve/ }));
    await user.click(screen.getByRole("button", { name: "Dialog.create" }));

    await waitFor(() => {
      expect(createDirectRoomActionMock).toHaveBeenCalledWith({
        memberUserIds: ["user-2", "user-eve"],
      });
    });
  });

  it("create-or-gets a coworker Direct without a first message", async () => {
    loadChatComposeRosterActionMock.mockResolvedValue({
      ok: true,
      value: {
        currentUserId: "user-self",
        currentUserName: "Ada",
        currentUserImage: "https://example.com/ada.png",
        organizationName: "",
        hasOrganization: false,
        canCreateExternal: false,
        members: [],
        people: [],
        coworkers: [coworker("coworker-1", "Hannah")],
        sokoBots: [],
        membersLoadFailed: false,
        peopleLoadFailed: false,
      },
    });
    ensureCoworkerDirectRoomActionMock.mockResolvedValue({
      ok: true,
      value: room("room-coworker"),
    });
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);

    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await user.click(await screen.findByRole("button", { name: /Hannah/ }));
    await user.click(screen.getByRole("button", { name: "Dialog.create" }));

    await waitFor(() => {
      expect(ensureCoworkerDirectRoomActionMock).toHaveBeenCalledWith(
        "coworker-1",
      );
    });
    expect(createDirectRoomActionMock).not.toHaveBeenCalled();
    expect(assignMock).toHaveBeenCalledWith("/chat/rooms/room-coworker");
  });

  it("retries a people-only roster failure through loadRoster", async () => {
    loadChatComposeRosterActionMock.mockResolvedValue({
      ok: true,
      value: {
        currentUserId: "user-self",
        currentUserName: "Ada",
        currentUserImage: "https://example.com/ada.png",
        organizationName: "Acme",
        hasOrganization: true,
        canCreateExternal: false,
        members: [],
        people: [],
        coworkers: [coworker("coworker-1", "Hannah")],
        sokoBots: [],
        membersLoadFailed: false,
        peopleLoadFailed: true,
      },
    });
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);

    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    // The people list failed, not an Organization's members.
    await screen.findByText("Empty.rosterLoadFailedTitle");
    expect(
      screen.getByText("Empty.peopleLoadFailedDescription"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Empty.membersLoadFailedTitle")).toBeNull();
    await screen.findByRole("button", { name: /Hannah/ });

    await user.click(
      screen.getByRole("button", { name: "Empty.membersLoadFailedRetry" }),
    );
    await waitFor(() => {
      expect(loadChatComposeRosterActionMock).toHaveBeenCalledTimes(2);
    });
  });

  it("ends the roster spinner when load fails", async () => {
    loadChatComposeRosterActionMock.mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", message: "Roster down" },
    });
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);

    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await screen.findByRole("heading", { name: "Draft.title" });
    await waitFor(() => {
      expect(screen.queryByText("loading")).toBeNull();
    });
    expect(screen.getByText("Empty.rosterLoadFailedTitle")).toBeTruthy();
    expect(screen.queryByText("NoOrganization.description")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Empty.membersLoadFailedRetry" }),
    );
    await waitFor(() => {
      expect(loadChatComposeRosterActionMock).toHaveBeenCalledTimes(2);
    });
    expect(createDirectRoomActionMock).not.toHaveBeenCalled();
  });

  it("keeps the search composer visible while the roster loads", async () => {
    const roster = Promise.withResolvers();
    loadChatComposeRosterActionMock.mockReturnValue(roster.promise);
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);

    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await screen.findByRole("heading", { name: "Draft.title" });

    expect(screen.getByPlaceholderText("Draft.searchPlaceholder")).toBeTruthy();
    expect(screen.getByText("loading")).toBeTruthy();
    expect(
      screen
        .getByTestId("direct-recipient-composer")
        .contains(screen.getByPlaceholderText("Draft.searchPlaceholder")),
    ).toBe(true);
    // A load left pending holds every later transition in this worker.
    await act(async () =>
      roster.resolve({
        ok: false,
        error: { code: "INTERNAL_SERVER_ERROR", message: "Roster down" },
      }),
    );
  });

  it("scrolls a fixed-height roster pane and keeps chips in the composer", async () => {
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);

    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await screen.findByRole("button", { name: /Francis/ });

    const scrollport = screen.getByTestId("direct-roster-scrollport");
    expect(scrollport).toHaveClass("overflow-y-auto");
    expect(scrollport.parentElement).toHaveClass("flex-1");
    expect(scrollport.parentElement).toHaveClass("min-h-0");
    expect(scrollport.contains(screen.getByText("Francis"))).toBe(true);
    expect(screen.getByTestId("direct-roster-edge-fade")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Francis/ }));
    const composer = screen.getByTestId("direct-recipient-composer");
    expect(composer.contains(screen.getByText("Francis"))).toBe(true);
    expect(
      composer.contains(
        screen.getByPlaceholderText("Draft.searchPlaceholderMore"),
      ),
    ).toBe(true);
    expect(scrollport.parentElement).toHaveClass("flex-1");
  });

  it("closes without routing when dismissed", async () => {
    const user = userEvent.setup();
    renderSeated(<CreateDirectDialog />);

    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await screen.findByRole("heading", { name: "Draft.title" });
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Draft.title" })).toBeNull();
    });
    expect(assignMock).not.toHaveBeenCalled();
    expect(createDirectRoomActionMock).not.toHaveBeenCalled();
  });

  it("still lists AI coworkers when the viewer has no assigned seat", async () => {
    loadChatComposeRosterActionMock.mockResolvedValue({
      ok: true,
      value: {
        currentUserId: "user-self",
        currentUserName: "Ada",
        currentUserImage: "https://example.com/ada.png",
        organizationName: "Acme",
        hasOrganization: true,
        canCreateExternal: false,
        members: [member("user-self", "Ada"), member("user-2", "Francis")],
        people: [person("user-2", "Francis")],
        coworkers: [coworker("cow-1", "Hermes")],
        sokoBots: [],
        membersLoadFailed: false,
        peopleLoadFailed: false,
      },
    });
    const user = userEvent.setup();
    render(
      <OrganizationSeatContext value={false}>
        <CreateDirectDialog />
      </OrganizationSeatContext>,
    );

    await user.click(screen.getByRole("button", { name: "Draft.title" }));
    await screen.findByRole("heading", { name: "Draft.title" });

    expect(screen.getByRole("button", { name: /Hermes/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Francis/ })).toBeTruthy();
  });
});
