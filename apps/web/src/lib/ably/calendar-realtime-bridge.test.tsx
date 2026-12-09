import { act, render } from "@testing-library/react";
import { type ReactNode, StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ably/realtime-channel-environment", () => ({
  getRealtimeChannelEnvironment: () => ({
    network: "Mainnet",
    vercelEnv: "production",
  }),
}));

const { ablyState, refreshMock, replaceMock } = vi.hoisted(() => {
  interface TestChannel {
    attach: ReturnType<typeof vi.fn>;
    detach: ReturnType<typeof vi.fn>;
    subscribe: ReturnType<typeof vi.fn>;
    unsubscribe: ReturnType<typeof vi.fn>;
  }

  const channels = new Map<string, TestChannel>();
  const attachResults = new Map<string, Promise<unknown>>();
  const subscribeResults = new Map<string, Promise<unknown>>();
  const authorize = vi.fn();
  return {
    ablyState: {
      attachResults,
      authorize,
      channels,
      subscribeResults,
      client: {
        auth: { authorize },
        channels: {
          get: (name: string) => {
            const existing = channels.get(name);
            if (existing) {
              return existing;
            }
            const channel = {
              attach: vi.fn(() => attachResults.get(name) ?? Promise.resolve()),
              detach: vi.fn(() => Promise.resolve()),
              subscribe: vi.fn(
                () => subscribeResults.get(name) ?? Promise.resolve(),
              ),
              unsubscribe: vi.fn(),
            };
            channels.set(name, channel);
            return channel;
          },
        },
        connection: {
          state: "connected",
          on: vi.fn(),
          off: vi.fn(),
        },
      },
    },
    refreshMock: vi.fn(),
    replaceMock: vi.fn(),
  };
});

vi.mock("ably/react", () => ({
  useAbly: () => ablyState.client,
}));

// Next's router is one object for the app's life, so a re-render keeps it.
const router = { refresh: refreshMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

vi.mock("@/contexts/lazy-ably-provider", () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

import { CalendarRealtimeBridge } from "./calendar-realtime-bridge";

const WORKSPACE_ID = "11111111-1111-7111-8111-111111111111";
const USER_ID = "user_1";
const CALENDAR_CHANNEL = `calendar:workspace_${WORKSPACE_ID}:user_${USER_ID}`;
const CONTROL_CHANNEL = `calendar_control:user_${USER_ID}`;

function eventHandler(channelName: string, eventName: string) {
  const channel = ablyState.channels.get(channelName);
  const call = channel?.subscribe.mock.calls.find(
    ([subscribedEvent]) => subscribedEvent === eventName,
  );
  return call?.[1] as ((message: { data: unknown }) => void) | undefined;
}

/** Moves the fake Ably connection to `current`, as the client reports it. */
function emitConnection(previous: string, current: string) {
  const listener = ablyState.client.connection.on.mock.calls.at(
    -1,
  )?.[0] as (change: { previous: string; current: string }) => void;
  ablyState.client.connection.state = current;
  listener({ previous, current });
}

function renderBridge() {
  return render(
    <CalendarRealtimeBridge
      currentUserId={USER_ID}
      workspaceId={WORKSPACE_ID}
      onInvalidated={vi.fn()}
    />,
  );
}

function invalidation(id: string) {
  return {
    data: {
      id,
      workspaceId: WORKSPACE_ID,
      projectId: null,
      calendarRevision: 1,
      payload: {},
    },
  };
}

async function flushAuthorization() {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) {
      await Promise.resolve();
    }
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("CalendarRealtimeBridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    ablyState.client.connection.state = "connected";
    ablyState.channels.clear();
    ablyState.attachResults.clear();
    ablyState.subscribeResults.clear();
    ablyState.authorize.mockResolvedValue({
      capability: JSON.stringify({
        [CALENDAR_CHANNEL]: ["subscribe"],
        [CONTROL_CHANNEL]: ["subscribe"],
      }),
    });
  });

  it("authorizes before subscribing to the active workspace channel", async () => {
    render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
        onAccessRevoked={vi.fn()}
      />,
    );

    expect([...ablyState.channels.keys()]).toEqual([
      CALENDAR_CHANNEL,
      CONTROL_CHANNEL,
    ]);
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL)?.subscribe,
    ).not.toHaveBeenCalled();

    await flushAuthorization();

    expect(ablyState.authorize).toHaveBeenCalledOnce();
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL)?.subscribe,
    ).toHaveBeenCalledWith("calendar_invalidated", expect.any(Function));
    expect(
      ablyState.channels.get(CONTROL_CHANNEL)?.subscribe,
    ).toHaveBeenCalledWith("calendar_access_revoked", expect.any(Function));
    // The page the server just rendered is fresh: no second read on load.
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("closes subscription gaps before authorization and refresh", async () => {
    const controlAttached = deferred();
    const calendarAttached = deferred();
    ablyState.subscribeResults.set(CONTROL_CHANNEL, controlAttached.promise);
    ablyState.subscribeResults.set(CALENDAR_CHANNEL, calendarAttached.promise);

    render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
        onAccessRevoked={vi.fn()}
      />,
    );

    expect(ablyState.authorize).not.toHaveBeenCalled();

    controlAttached.resolve();
    await flushAuthorization();

    expect(ablyState.authorize).toHaveBeenCalledOnce();
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL)?.subscribe,
    ).toHaveBeenCalledOnce();
    expect(refreshMock).not.toHaveBeenCalled();

    calendarAttached.resolve();
    await flushAuthorization();

    expect(refreshMock).not.toHaveBeenCalled();

    const controlReattached = deferred();
    const calendarReattached = deferred();
    ablyState.attachResults.set(CONTROL_CHANNEL, controlReattached.promise);
    ablyState.attachResults.set(CALENDAR_CHANNEL, calendarReattached.promise);

    window.dispatchEvent(new Event("focus"));

    expect(
      ablyState.channels.get(CONTROL_CHANNEL)?.attach,
    ).toHaveBeenCalledOnce();
    expect(ablyState.authorize).toHaveBeenCalledOnce();

    controlReattached.resolve();
    await flushAuthorization();

    expect(ablyState.authorize).toHaveBeenCalledTimes(2);
    expect(
      ablyState.channels.get(CALENDAR_CHANNEL)?.attach,
    ).toHaveBeenCalledOnce();
    expect(refreshMock).not.toHaveBeenCalled();

    calendarReattached.resolve();
    await flushAuthorization();

    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("does not refresh a fresh page when the Ably client first connects", async () => {
    ablyState.client.connection.state = "connecting";
    render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
        onAccessRevoked={vi.fn()}
      />,
    );
    await flushAuthorization();
    emitConnection("connecting", "connected");
    await flushAuthorization();

    // Each refresh re-renders the page and reads the calendar from Core again.
    expect(refreshMock).not.toHaveBeenCalled();

    // A later connect follows a drop, which may have missed an invalidation.
    emitConnection("connected", "disconnected");
    emitConnection("disconnected", "connecting");
    emitConnection("connecting", "connected");
    await flushAuthorization();

    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("does not refresh a fresh page under StrictMode's double mount", async () => {
    render(
      <StrictMode>
        <CalendarRealtimeBridge
          currentUserId={USER_ID}
          workspaceId={WORKSPACE_ID}
          onInvalidated={vi.fn()}
        />
      </StrictMode>,
    );
    await flushAuthorization();

    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("does not refresh on an unrelated re-render", async () => {
    const { rerender } = renderBridge();
    await flushAuthorization();
    rerender(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
      />,
    );
    await flushAuthorization();

    expect(refreshMock).not.toHaveBeenCalled();
  });

  it.each(["disconnected", "suspended"])(
    "refreshes once when a first connect follows %s",
    async (dropped) => {
      ablyState.client.connection.state = "connecting";
      renderBridge();
      await flushAuthorization();

      // No connect was seen before the drop; the drop alone can miss events.
      emitConnection("connecting", dropped);
      emitConnection(dropped, "connecting");
      emitConnection("connecting", "connected");
      await flushAuthorization();

      expect(refreshMock).toHaveBeenCalledOnce();
    },
  );

  it("refreshes once when the tab becomes visible", async () => {
    renderBridge();
    await flushAuthorization();

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await flushAuthorization();

    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("refreshes once when the browser comes back online", async () => {
    renderBridge();
    await flushAuthorization();

    window.dispatchEvent(new Event("online"));
    await flushAuthorization();

    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("still refreshes for an invalidation after a burst", async () => {
    renderBridge();
    await flushAuthorization();
    const handleInvalidated = eventHandler(
      CALENDAR_CHANNEL,
      "calendar_invalidated",
    );

    act(() => {
      handleInvalidated?.(invalidation("invalidation_1"));
      handleInvalidated?.(invalidation("invalidation_2"));
      vi.runAllTimers();
    });
    expect(refreshMock).toHaveBeenCalledOnce();

    act(() => {
      handleInvalidated?.(invalidation("invalidation_3"));
      vi.runAllTimers();
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);
  });

  it("coalesces a burst of committed invalidations into one refresh", async () => {
    const onInvalidated = vi.fn();
    render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={onInvalidated}
        onAccessRevoked={vi.fn()}
      />,
    );
    await flushAuthorization();
    const handleInvalidated = eventHandler(
      CALENDAR_CHANNEL,
      "calendar_invalidated",
    );

    act(() => {
      handleInvalidated?.({
        data: {
          id: "invalidation_1",
          workspaceId: WORKSPACE_ID,
          projectId: null,
          calendarRevision: 4,
          payload: {},
        },
      });
      handleInvalidated?.({
        data: {
          id: "invalidation_2",
          workspaceId: WORKSPACE_ID,
          projectId: "project_1",
          calendarRevision: 5,
          payload: {},
        },
      });
      // Both invalidations cancel stale requests without resetting editors.
      expect(onInvalidated).toHaveBeenCalledTimes(2);
      expect(refreshMock).not.toHaveBeenCalled();
      vi.runAllTimers();
    });

    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("detaches and clears workspace state before redirecting on access loss", async () => {
    const onAccessRevoked = vi.fn();
    render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
        onAccessRevoked={onAccessRevoked}
      />,
    );
    await flushAuthorization();
    const handleRevoked = eventHandler(
      CONTROL_CHANNEL,
      "calendar_access_revoked",
    );
    ablyState.authorize.mockResolvedValueOnce({
      capability: JSON.stringify({ [CONTROL_CHANNEL]: ["subscribe"] }),
    });

    act(() => {
      handleRevoked?.({
        data: {
          workspaceId: WORKSPACE_ID,
          organizationId: "org_1",
          at: "2026-09-14T12:00:00.000Z",
        },
      });
    });
    await flushAuthorization();

    const calendarChannel = ablyState.channels.get(CALENDAR_CHANNEL);
    expect(calendarChannel?.unsubscribe).toHaveBeenCalledWith(
      "calendar_invalidated",
      expect.any(Function),
    );
    expect(calendarChannel?.detach).toHaveBeenCalledOnce();
    expect(onAccessRevoked).toHaveBeenCalledOnce();
    expect(replaceMock).toHaveBeenCalledWith("/");
    expect(refreshMock).toHaveBeenCalledOnce();
    expect(ablyState.authorize).toHaveBeenCalledTimes(2);
  });

  it("keeps a rejoined workspace when a delayed revoke arrives", async () => {
    const onAccessRevoked = vi.fn();
    render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
        onAccessRevoked={onAccessRevoked}
      />,
    );
    await flushAuthorization();

    act(() => {
      eventHandler(
        CONTROL_CHANNEL,
        "calendar_access_revoked",
      )?.({
        data: {
          workspaceId: WORKSPACE_ID,
          organizationId: "org_1",
          at: "2026-09-14T12:00:00.000Z",
        },
      });
    });
    await flushAuthorization();

    expect(ablyState.authorize).toHaveBeenCalledTimes(2);
    expect(onAccessRevoked).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(refreshMock).toHaveBeenCalledOnce();
  });

  it("refreshes capabilities when access to an inactive workspace changes", async () => {
    const onAccessRevoked = vi.fn();
    const otherWorkspaceId = "22222222-2222-7222-8222-222222222222";
    render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
        onAccessRevoked={onAccessRevoked}
      />,
    );
    await flushAuthorization();

    act(() => {
      eventHandler(
        CONTROL_CHANNEL,
        "calendar_access_revoked",
      )?.({
        data: {
          workspaceId: otherWorkspaceId,
          organizationId: "org_2",
          at: "2026-09-14T12:00:00.000Z",
        },
      });
    });

    expect(onAccessRevoked).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    await flushAuthorization();
    expect(ablyState.authorize).toHaveBeenCalledTimes(2);
  });

  it("resyncs on focus and treats a removed channel grant as missed revocation", async () => {
    const onAccessRevoked = vi.fn();
    render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
        onAccessRevoked={onAccessRevoked}
      />,
    );
    await flushAuthorization();

    ablyState.authorize.mockResolvedValueOnce({
      capability: JSON.stringify({ [CONTROL_CHANNEL]: ["subscribe"] }),
    });
    window.dispatchEvent(new Event("focus"));
    await flushAuthorization();

    expect(onAccessRevoked).toHaveBeenCalledOnce();
    expect(replaceMock).toHaveBeenCalledWith("/");
  });
});
