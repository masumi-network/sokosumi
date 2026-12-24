import "./rooms-client-harness";
import type { ChatRoomMessage } from "@sokosumi/core-client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ForesightManager } from "js.foresight";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { flushSync } from "react-dom";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROOM_APPROACH_REUSE_MS } from "@/app/chat/utils/room-transcript-cache";
import { makeRoom } from "@/components/chat/__tests__/chat-room-fixtures";
import {
  clearMembershipVisibleRoomsSnapshot,
  publishMembershipVisibleRooms,
} from "@/components/chat/membership-visible-rooms-store";
import { approachElement } from "@/test/approach-element";
import { TestQueryProvider } from "@/test/query-provider";
import {
  PersistentRoomView,
  RoomRouteBootstrap,
} from "../persistent-room-view";
import {
  RoomCacheProvider,
  useChromePathname,
  useRoomIntentPrefetch,
  useRoomSelection,
} from "../room-cache-provider";
import {
  mockPathname,
  roomsClientBaseProps,
  sampleMessage,
  useChatRoomRealtimeMock,
} from "./rooms-client-harness";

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
  RoomSessionComposer: () => <div data-testid="room-session-composer" />,
}));
const rowMounts = vi.hoisted(() => ({ count: 0 }));
vi.mock("../room-message-row", async () => {
  const { useEffect } = await import("react");
  return {
    ChatMessageRow: ({ message }: { message: ChatRoomMessage }) => {
      useEffect(() => {
        rowMounts.count++;
      }, []);
      return <div data-testid="chat-message-row">{message.content}</div>;
    },
  };
});
vi.mock("../thread-panel", () => ({ ThreadPanel: () => null }));
vi.mock("../add-room-members-dialog", () => ({
  AddRoomMembersDialog: () => null,
}));

function CacheWrapper({ children }: { children: ReactNode }) {
  return (
    <TestQueryProvider>
      <RoomCacheProvider currentUserId="user-1" workspaceId="org-1">
        {children}
      </RoomCacheProvider>
    </TestQueryProvider>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Every distinct state the message list shows, in order. */
function recordListStates(labels: Record<string, string>) {
  const states: string[] = [];
  const read = () =>
    Object.entries(labels).find(([, text]) => screen.queryByText(text))?.[0] ??
    (screen.queryByTestId("room-message-list-skeleton") ? "skeleton" : "other");
  const push = () => {
    const state = read();
    if (states.at(-1) !== state) states.push(state);
  };
  push();
  const observer = new MutationObserver(push);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  return { states, stop: () => observer.disconnect() };
}

describe("room open read started on click", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    useChatRoomRealtimeMock.mockClear();
    rowMounts.count = 0;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    clearMembershipVisibleRoomsSnapshot();
  });

  it("reads history once, from the click, and fills the list without flashing", async () => {
    const a = sampleMessage("room A row");
    const b = { ...sampleMessage("room B row"), id: "b1", roomId: "room-b" };
    const historyB = deferred<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("room-b")
          ? historyB.promise
          : new Response(
              JSON.stringify({
                data: [a],
                meta: { pagination: { nextCursor: null } },
              }),
            ),
      ),
    );
    const propsA = roomsClientBaseProps({ loadHistoryOnClient: true });
    // What the room page passes since history left it: no messages, no promise.
    const propsB = roomsClientBaseProps({
      loadHistoryOnClient: true,
      selectedRoomId: "room-b",
      rooms: [{ ...propsA.rooms[0], id: "room-b", name: "Channel B" }],
    });
    function Page({ bootstrap }: { bootstrap: typeof propsA }) {
      return (
        <>
          <a
            href="/chat/rooms/room-channel"
            onClick={(e) => e.preventDefault()}
          >
            Open A
          </a>
          <a href="/chat/rooms/room-b" onClick={(e) => e.preventDefault()}>
            Open B
          </a>
          <PersistentRoomView>
            <RoomRouteBootstrap {...bootstrap} />
          </PersistentRoomView>
        </>
      );
    }
    const view = render(<Page bootstrap={propsA} />, { wrapper: CacheWrapper });
    fireEvent.click(screen.getByText("Open A"));
    expect(await screen.findByText("room A row")).toBeTruthy();
    for (let tick = 0; tick < 5; tick++) await act(async () => {});
    const roomBReads = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).includes("room-b")).length;
    const recorder = recordListStates({ A: "room A row", B: "room B row" });

    fireEvent.click(screen.getByText("Open B"));
    // The read starts before the route has rendered room B at all.
    expect(roomBReads()).toBe(1);
    view.rerender(<Page bootstrap={propsB} />);
    await act(async () =>
      historyB.resolve(
        new Response(
          JSON.stringify({
            data: [b],
            meta: { pagination: { nextCursor: null } },
          }),
        ),
      ),
    );
    expect(await screen.findByText("room B row")).toBeTruthy();
    for (let tick = 0; tick < 10; tick++) await act(async () => {});
    recorder.stop();

    expect(roomBReads()).toBe(1);
    expect(recorder.states.slice(recorder.states.indexOf("B"))).toEqual(["B"]);
  });

  it("starts the read when the reader heads for the room, and the click takes it", async () => {
    const b = { ...sampleMessage("room B row"), id: "b1", roomId: "room-b" };
    const historyB = deferred<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => historyB.promise),
    );
    const propsB = roomsClientBaseProps({
      loadHistoryOnClient: true,
      selectedRoomId: "room-b",
      rooms: [
        { ...roomsClientBaseProps().rooms[0], id: "room-b", name: "Channel B" },
      ],
    });
    function OpenB() {
      return (
        <a
          href="/chat/rooms/room-b"
          onClick={(e) => e.preventDefault()}
          ref={useRoomIntentPrefetch("/chat/rooms/room-b", true)}
        >
          Open B
        </a>
      );
    }
    function Page({ open }: { open: boolean }) {
      return (
        <>
          <OpenB />
          {open ? (
            <PersistentRoomView>
              <RoomRouteBootstrap {...propsB} />
            </PersistentRoomView>
          ) : null}
        </>
      );
    }
    const view = render(<Page open={false} />, { wrapper: CacheWrapper });
    expect(fetch).not.toHaveBeenCalled();

    const link = screen.getByText("Open B");
    await act(async () => approachElement(link));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain("room-b");

    // An approach the cap turned down must be able to try again this soon.
    expect(
      ForesightManager.instance.registeredElements.get(link)?.reactivateAfter,
    ).toBe(ROOM_APPROACH_REUSE_MS);

    fireEvent.click(link);
    view.rerender(<Page open />);
    await act(async () =>
      historyB.resolve(
        new Response(
          JSON.stringify({
            data: [b],
            meta: { pagination: { nextCursor: null } },
          }),
        ),
      ),
    );
    expect(await screen.findByText("room B row")).toBeTruthy();
    for (let tick = 0; tick < 10; tick++) await act(async () => {});

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("starts both reads for an approach to a room that opens at its Unread divider", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Promise<Response>(() => {})),
    );
    publishMembershipVisibleRooms(
      [makeRoom({ id: "room-b", unreadCount: 3, channelUnreadCount: 3 })],
      "org-1",
      "user-1",
    );
    function OpenB() {
      return (
        <a
          href="/chat/rooms/room-b"
          ref={useRoomIntentPrefetch("/chat/rooms/room-b", true)}
        >
          Open B
        </a>
      );
    }
    render(<OpenB />, { wrapper: CacheWrapper });

    await act(async () => approachElement(screen.getByText("Open B")));

    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls).toHaveLength(2);
    expect(
      urls.filter((url) => url.includes("openAtUnread=true")),
    ).toHaveLength(1);
  });
});

describe("app chrome while a room paints ahead of its route", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: [],
              meta: { pagination: { nextCursor: null } },
            }),
          ),
      ),
    );
    publishMembershipVisibleRooms(
      [makeRoom({ id: "room-b", name: "Channel B" })],
      "org-1",
      "user-1",
    );
    window.history.replaceState(null, "", "/chat");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    clearMembershipVisibleRoomsSnapshot();
    window.history.replaceState(null, "", "/");
  });

  function ChromePath() {
    return <output data-testid="chrome-path">{useChromePathname()}</output>;
  }
  const chromePath = () => screen.getByTestId("chrome-path").textContent;

  function Page() {
    return (
      <>
        <ChromePath />
        <a href="/chat/rooms/room-b" onClick={(e) => e.preventDefault()}>
          Open B
        </a>
        <a href="/chat" onClick={(e) => e.preventDefault()}>
          Back to chats
        </a>
        <PersistentRoomView>
          <div>Chats list</div>
        </PersistentRoomView>
      </>
    );
  }

  // The tab bar and top bar read this path: a tab bar over an open room.
  it("describes the room on screen before the route commits it", async () => {
    mockPathname.mockImplementation(() => "/chat");
    render(<Page />, { wrapper: CacheWrapper });
    expect(chromePath()).toBe("/chat");

    await act(async () => fireEvent.click(screen.getByText("Open B")));

    await waitFor(() => expect(chromePath()).toBe("/chat/rooms/room-b"));
    expect(mockPathname()).toBe("/chat");
  });

  /**
   * A click as a browser runs it: `window.event` names it, which makes React's
   * update urgent, and that update runs between listeners. happy-dom does
   * neither. Inside an outer `act`, deferred work stays pending after it.
   */
  function tap(element: HTMLElement) {
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    vi.stubGlobal("event", click);
    const flush = () => flushSync(() => {});
    window.addEventListener("click", flush, true);
    fireEvent(element, click);
    window.removeEventListener("click", flush, true);
    flush();
    vi.stubGlobal("event", undefined);
  }

  describe("with cached rooms", () => {
    const onRowClick = vi.fn((e: ReactMouseEvent) => e.preventDefault());
    const onBack = (e: ReactMouseEvent) => e.preventDefault();

    function Selection() {
      return <output data-testid="selection">{useRoomSelection()}</output>;
    }

    /** `Row` links live in the room view, as on the phone; `Sidebar` ones outside. */
    async function renderWithCachedRooms() {
      mockPathname.mockImplementation(() => "/chat");
      publishMembershipVisibleRooms(
        [
          makeRoom({ id: "room-a", name: "Channel A" }),
          makeRoom({ id: "room-b", name: "Channel B" }),
        ],
        "org-1",
        "user-1",
      );
      render(
        <>
          <ChromePath />
          <Selection />
          <a href="/chat" onClick={onBack}>
            Back to chats
          </a>
          <a href="/chat/rooms/room-a" onClick={onBack}>
            Sidebar A
          </a>
          <a href="/chat/rooms/room-b" onClick={onBack}>
            Sidebar B
          </a>
          <PersistentRoomView>
            <a href="/chat/rooms/room-a" onClick={onRowClick}>
              Row A
            </a>
            <a href="/chat/rooms/room-b" onClick={onRowClick}>
              Row B
            </a>
          </PersistentRoomView>
        </>,
        { wrapper: CacheWrapper },
      );
      for (const id of ["a", "b"]) {
        fireEvent.click(screen.getByText(`Sidebar ${id.toUpperCase()}`));
        await waitFor(() =>
          expect(chromePath()).toBe(`/chat/rooms/room-${id}`),
        );
      }
      fireEvent.click(screen.getByText("Back to chats"));
      await waitFor(() => expect(chromePath()).toBe("/chat"));
      onRowClick.mockClear();
    }

    // The phone's list lives inside the room view. Painting a cached room
    // inside the tap removed the tapped link before its own handler ran, so
    // the browser loaded the whole document.
    it("lets a tapped row handle its click before the room replaces the list", async () => {
      await renderWithCachedRooms();

      tap(screen.getByText("Row B"));

      expect(onRowClick).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(chromePath()).toBe("/chat/rooms/room-b"));
    });

    it.each(["A", "B"])(
      "lets a tap on %s handle its click right after Back from B",
      async (next) => {
        await renderWithCachedRooms();

        tap(screen.getByText("Row B"));
        await waitFor(() => expect(chromePath()).toBe("/chat/rooms/room-b"));

        await act(async () => {
          tap(screen.getByText("Back to chats"));
          expect(chromePath()).toBe("/chat");
          tap(screen.getByText(`Row ${next}`));
          expect(onRowClick).toHaveBeenCalledTimes(2);
          // No room the reader left may paint meanwhile.
          expect(chromePath()).toBe("/chat");
        });

        expect(chromePath()).toBe(`/chat/rooms/room-${next.toLowerCase()}`);
      },
    );

    // Lagging here would leave the composer of A under a sidebar that says B.
    it("switches between rooms together with the selection", async () => {
      await renderWithCachedRooms();
      fireEvent.click(screen.getByText("Sidebar A"));
      await waitFor(() => expect(chromePath()).toBe("/chat/rooms/room-a"));

      await act(async () => {
        tap(screen.getByText("Sidebar B"));
        expect(screen.getByTestId("selection")).toHaveTextContent(
          "/chat/rooms/room-b",
        );
        expect(chromePath()).toBe("/chat/rooms/room-b");
      });
    });
  });

  // Back while the room's route still loads: the URL is already the list, so
  // the replace Back makes changes no pathname.
  it("drops a room still ahead of its route when Back leads to the list", async () => {
    mockPathname.mockImplementation(() => "/chat");
    render(<Page />, { wrapper: CacheWrapper });
    fireEvent.click(screen.getByText("Open B"));
    await waitFor(() => expect(chromePath()).toBe("/chat/rooms/room-b"));

    fireEvent.click(screen.getByText("Back to chats"));

    await waitFor(() => expect(chromePath()).toBe("/chat"));
    expect(screen.getByText("Chats list")).toBeVisible();
  });

  // A swipe back drops the room at once; the route catches up after.
  it("describes the list on screen once a swipe back leaves the room", async () => {
    mockPathname.mockImplementation(() => "/chat/rooms/room-b");
    window.history.replaceState(null, "", "/chat/rooms/room-b");
    render(<Page />, { wrapper: CacheWrapper });
    await waitFor(() => expect(chromePath()).toBe("/chat/rooms/room-b"));

    act(() => {
      window.history.pushState(null, "", "/chat");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await waitFor(() => expect(chromePath()).toBe("/chat"));
    expect(mockPathname()).toBe("/chat/rooms/room-b");
  });

  // A room URL opened directly renders on the server first; a throw there
  // drops the page to client rendering (React error 419).
  it("renders on the server", () => {
    mockPathname.mockImplementation(() => "/chat/rooms/room-b");

    const html = renderToString(
      <CacheWrapper>
        <ChromePath />
      </CacheWrapper>,
    );

    expect(html).toContain("/chat/rooms/room-b");
  });

  it("follows the route outside a painted room", () => {
    mockPathname.mockImplementation(() => "/tasks");
    render(<ChromePath />, { wrapper: CacheWrapper });

    expect(chromePath()).toBe("/tasks");
  });
});
