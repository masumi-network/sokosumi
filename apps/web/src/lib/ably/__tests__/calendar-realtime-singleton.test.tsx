import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ConnectionListener = (change: {
  previous: string;
  current: string;
}) => void;

interface MockChannel {
  attach: ReturnType<typeof vi.fn>;
  detach: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  unsubscribe: ReturnType<typeof vi.fn>;
}

interface MockRealtimeClient {
  auth: { authorize: ReturnType<typeof vi.fn> };
  channels: { get: (name: string) => MockChannel };
  close: ReturnType<typeof vi.fn>;
  connection: {
    state: string;
    listeners: Set<ConnectionListener>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    emit: (previous: string, current: string) => void;
  };
}

const { RealtimeMock, PushMock, refreshMock, replaceMock, state } = vi.hoisted(
  () => {
    const state: {
      authorize: ReturnType<typeof vi.fn>;
      channels: Map<string, MockChannel>;
      clients: MockRealtimeClient[];
    } = {
      authorize: vi.fn(),
      channels: new Map(),
      clients: [],
    };

    const RealtimeMock = vi.fn(function Realtime(
      this: MockRealtimeClient,
      _options: unknown,
    ) {
      const listeners = new Set<ConnectionListener>();
      const connection = {
        state: "initialized",
        listeners,
        on: vi.fn((listener: ConnectionListener) => {
          listeners.add(listener);
        }),
        off: vi.fn((listener: ConnectionListener) => {
          listeners.delete(listener);
        }),
        emit(previous: string, current: string) {
          connection.state = current;
          const change = { previous, current };
          // Notify listeners in registration order, just as ably-js does:
          // realtime-singleton's listener runs before Calendar's hook listener.
          for (const listener of [...listeners]) {
            listener(change);
          }
        },
      };
      this.auth = { authorize: state.authorize };
      this.channels = {
        get: (name: string) => {
          const existing = state.channels.get(name);
          if (existing) {
            return existing;
          }
          const channel: MockChannel = {
            attach: vi.fn(() => Promise.resolve()),
            detach: vi.fn(() => Promise.resolve()),
            subscribe: vi.fn(() => Promise.resolve()),
            unsubscribe: vi.fn(),
          };
          state.channels.set(name, channel);
          return channel;
        },
      };
      this.close = vi.fn();
      this.connection = connection;
      state.clients.push(this);
      return this;
    });

    return {
      RealtimeMock,
      PushMock: { name: "ably-push-plugin" },
      refreshMock: vi.fn(),
      replaceMock: vi.fn(),
      state,
    };
  },
);

vi.mock("ably", () => ({
  default: {
    Realtime: RealtimeMock,
  },
}));

vi.mock("ably/push", () => ({
  default: PushMock,
}));

vi.mock("@/lib/ably/ably-client-instance-id", () => ({
  getOrCreateAblyClientInstanceId: () => "inst_calendar_singleton_test",
}));

vi.mock("@/lib/ably/realtime-channel-environment", () => ({
  getRealtimeChannelEnvironment: () => ({
    network: "Mainnet",
    vercelEnv: "production",
  }),
}));

const router = { refresh: refreshMock, replace: replaceMock };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

import { setAblyConnectionHealthy } from "@/lib/ably/ably-connection-health-store";
import { CalendarRealtimeBridge } from "@/lib/ably/calendar-realtime-bridge";
import {
  discardRetiredAblyRealtimeClient,
  getAblyRealtimeClient,
  retireAblyRealtimeClientForSessionChange,
} from "@/lib/ably/realtime-singleton.client";

const USER_ID = "user_1";
const WORKSPACE_ID = "11111111-1111-7111-8111-111111111111";
const CALENDAR_CHANNEL = `calendar:workspace_${WORKSPACE_ID}:user_${USER_ID}`;
const CONTROL_CHANNEL = `calendar_control:user_${USER_ID}`;

async function flushAsync() {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  });
}

function resetSingleton() {
  retireAblyRealtimeClientForSessionChange();
  discardRetiredAblyRealtimeClient();
  globalThis.__sokosumiAblyRealtimeClient = undefined;
  setAblyConnectionHealthy(false);
}

describe("CalendarRealtimeBridge with real Ably singleton and provider", () => {
  beforeEach(() => {
    resetSingleton();
    vi.clearAllMocks();
    state.channels.clear();
    state.clients.length = 0;
    state.authorize.mockResolvedValue({
      capability: JSON.stringify({
        [CALENDAR_CHANNEL]: ["subscribe"],
        [CONTROL_CHANNEL]: ["subscribe"],
      }),
    });
  });

  afterEach(() => {
    cleanup();
    resetSingleton();
  });

  it("causes zero refreshes on first connect and one refresh on reconnect after a drop", async () => {
    const { unmount } = render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
      />,
    );
    await waitFor(() => {
      // Both realtime-singleton and useCalendarRealtime are subscribed.
      expect(state.clients[0]?.connection.listeners.size).toBe(2);
    });
    await flushAsync();

    const client = state.clients[0];
    expect(client).toBeDefined();

    // Fresh Mainnet load: initialized -> connecting -> connected.
    // The singleton listener runs first and must not make Calendar treat the
    // very first `connected` as a recovery.
    client?.connection.emit("initialized", "connecting");
    client?.connection.emit("connecting", "connected");
    await flushAsync();

    expect(refreshMock).not.toHaveBeenCalled();

    // Token reauthorization while already connected (`connected -> connected`).
    client?.connection.emit("connected", "connected");
    await flushAsync();

    expect(refreshMock).not.toHaveBeenCalled();

    // Real drop followed by reconnect must refresh exactly once.
    client?.connection.emit("connected", "disconnected");
    client?.connection.emit("disconnected", "connecting");
    client?.connection.emit("connecting", "connected");
    await flushAsync();

    expect(refreshMock).toHaveBeenCalledOnce();

    // Reauth update after recovery stays quiet.
    client?.connection.emit("connected", "connected");
    await flushAsync();

    expect(refreshMock).toHaveBeenCalledOnce();

    unmount();
    // Only the singleton's own listener remains after unmount.
    expect(client?.connection.listeners.size).toBe(1);
  });

  it("refreshes once when the shared singleton was already retrying before Calendar subscribed", async () => {
    // Another page created the shared singleton earlier, which connected,
    // dropped, and entered `connecting` before Calendar ever mounted.
    getAblyRealtimeClient();
    const client = state.clients[0];
    expect(client).toBeDefined();
    client?.connection.emit("initialized", "connecting");
    client?.connection.emit("connecting", "connected");
    client?.connection.emit("connected", "disconnected");
    client?.connection.emit("disconnected", "connecting");

    const { unmount } = render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(client?.connection.listeners.size).toBe(2);
    });
    await flushAsync();
    expect(refreshMock).not.toHaveBeenCalled();

    client?.connection.emit("connecting", "connected");
    await flushAsync();

    expect(refreshMock).toHaveBeenCalledOnce();
    unmount();
  });

  it("refreshes once when the shared singleton drops before its first connect", async () => {
    const { unmount } = render(
      <CalendarRealtimeBridge
        currentUserId={USER_ID}
        workspaceId={WORKSPACE_ID}
        onInvalidated={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(state.clients[0]?.connection.listeners.size).toBe(2);
    });
    await flushAsync();

    const client = state.clients[0];
    expect(client).toBeDefined();
    client?.connection.emit("initialized", "connecting");
    client?.connection.emit("connecting", "suspended");
    client?.connection.emit("suspended", "connecting");
    client?.connection.emit("connecting", "connected");
    await flushAsync();

    expect(refreshMock).toHaveBeenCalledOnce();
    unmount();
  });
});
