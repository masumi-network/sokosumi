import { beforeEach, describe, expect, it, vi } from "vitest";

interface MockRealtimeClient {
  close: ReturnType<typeof vi.fn>;
  connection: {
    state: string;
    listeners: Set<() => void>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    emitState: (state: string) => void;
  };
}

const { RealtimeMock, PushMock } = vi.hoisted(() => ({
  RealtimeMock: vi.fn(function Realtime(
    this: MockRealtimeClient,
    _options: unknown,
  ) {
    const listeners = new Set<() => void>();
    const connection = {
      state: "initialized",
      listeners,
      on: vi.fn((listener: () => void) => {
        listeners.add(listener);
      }),
      off: vi.fn((listener: () => void) => {
        listeners.delete(listener);
      }),
      emitState(state: string) {
        connection.state = state;
        for (const listener of [...listeners]) {
          listener();
        }
      },
    };
    this.close = vi.fn();
    this.connection = connection;
    return this;
  }),
  PushMock: { name: "ably-push-plugin" },
}));

vi.mock("ably", () => ({
  default: {
    Realtime: RealtimeMock,
  },
}));

vi.mock("ably/push", () => ({
  default: PushMock,
}));

vi.mock("./ably-client-instance-id", () => ({
  getOrCreateAblyClientInstanceId: () => "inst_test01",
}));

import { expectConsole } from "@sokosumi/utils/test-console";
import { getNotificationServiceWorkerUrl } from "@/lib/utils/notification-service-worker";
import {
  getAblyConnectionHealthy,
  recordAblyConnectionState,
  reportAblyConnectionConnected,
  setAblyConnectionHealthy,
} from "./ably-connection-health-store";
import {
  discardRetiredAblyRealtimeClient,
  getAblyRealtimeClient,
  subscribeToAblyRealtimeClient,
} from "./realtime-singleton.client";

interface RealtimeAuthCallback {
  (
    data: unknown,
    callback: (error: string | null, token: unknown) => void,
  ): void;
}

interface RealtimeClientOptions {
  authUrl?: string;
  authMethod?: string;
  authParams?: { clientInstanceId?: string };
  authCallback?: RealtimeAuthCallback;
  echoMessages?: boolean;
}

function getConstructedRealtimeClient(index = 0): MockRealtimeClient {
  const constructed = RealtimeMock.mock.instances[index];
  if (!constructed) {
    throw new Error("Ably.Realtime was not constructed");
  }
  return constructed;
}

function mockUnauthorized(): void {
  fetchMockValue({
    ok: false,
    status: 401,
    text: async () => '{"error":"Unauthorized"}',
  });
}

function mockTokenFor(clientId: string): void {
  fetchMockValue({
    ok: true,
    status: 200,
    json: async () => ({ clientId, keyName: "key", mac: "mac" }),
  });
}

function getRealtimeClientOptions(): RealtimeClientOptions {
  const options = RealtimeMock.mock.calls[0]?.[0] as
    | RealtimeClientOptions
    | undefined;
  if (!options) {
    throw new Error("Ably.Realtime was not constructed");
  }
  return options;
}

async function invokeAuthCallback(): Promise<{
  error: string | null;
  token: unknown;
}> {
  const { authCallback } = getRealtimeClientOptions();
  if (!authCallback) {
    throw new Error("expected authCallback on the shared Realtime client");
  }

  return new Promise((resolve) => {
    authCallback({}, (error, token) => {
      resolve({ error, token });
    });
  });
}

const fetchMock = vi.fn();

function fetchMockValue(response: unknown): void {
  fetchMock.mockResolvedValue(response);
}

describe("getAblyRealtimeClient", () => {
  beforeEach(() => {
    globalThis.__sokosumiAblyRealtimeClient = undefined;
    // The retired client is module state, so drop the previous test's pointer.
    // The global is already empty, so this only clears that pointer.
    discardRetiredAblyRealtimeClient();
    setAblyConnectionHealthy(false);
    RealtimeMock.mockClear();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("does not echo the publisher's own messages back on the shared client", () => {
    getAblyRealtimeClient();

    // Only the echo option is this test's concern. The shared client also
    // carries the push plugin and worker URL (SOK-875), so an exhaustive
    // object here breaks on every unrelated option the client gains.
    expect(RealtimeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        echoMessages: false,
      }),
    );
  });

  /**
   * Push rides this shared client because ably-js accepts plugins only in the
   * constructor. Miss either option and the settings switch activates nothing,
   * with no error until a reader turns push on.
   */
  it("carries the push plugin and the worker URL", () => {
    getAblyRealtimeClient();

    expect(RealtimeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        plugins: { Push: PushMock },
        pushServiceWorkerUrl: getNotificationServiceWorkerUrl(),
      }),
    );
  });

  it("owns token fetch via authCallback instead of Ably authUrl XHR", () => {
    getAblyRealtimeClient();

    const options = getRealtimeClientOptions();
    expect(options.authCallback).toEqual(expect.any(Function));
    expect(options.authUrl).toBeUndefined();
    expect(options.authMethod).toBeUndefined();
    expect(options.authParams).toBeUndefined();
  });

  it("keeps the shared client when /api/ably/auth returns 401", async () => {
    const errorCalls = expectConsole("error", "Ably auth request failed");
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        keyName: "app.key",
        capability: "{}",
        timestamp: 1,
        nonce: "n",
        mac: "m",
      }),
    });
    const client = getAblyRealtimeClient();
    await invokeAuthCallback();
    reportAblyConnectionConnected(true);
    expect(getAblyConnectionHealthy()).toBe(true);

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => '{"error":"Unauthorized"}',
    });
    const authResult = await invokeAuthCallback();

    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/ably/auth?clientInstanceId=inst_test01&roomIds=",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      }),
    );
    expect(authResult.token).toBeNull();
    expect(authResult.error).toEqual(expect.any(String));
    // The status is the only signal that tells a real logout from an outage.
    expect(errorCalls).toContainEqual([
      "Ably auth request failed",
      expect.objectContaining({ status: 401 }),
    ]);
    // close() is terminal for the instance AblyProvider already holds.
    // Production mixed 401 with 200 on this route in the same minute; treating
    // 401 as logout killed realtime until a page reload.
    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
    expect(getConstructedRealtimeClient().close).not.toHaveBeenCalled();
    expect(errorCalls).toContainEqual([
      "Ably auth request failed",
      expect.objectContaining({ status: 401 }),
    ]);
    expect(getAblyConnectionHealthy()).toBe(false);
  });

  it("does not clear the singleton when /api/ably/auth returns 502", async () => {
    const errorCalls = expectConsole("error", "Ably auth request failed");
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        keyName: "app.key",
        capability: "{}",
        timestamp: 1,
        nonce: "n",
        mac: "m",
      }),
    });
    const client = getAblyRealtimeClient();
    await invokeAuthCallback();
    reportAblyConnectionConnected(true);
    expect(getAblyConnectionHealthy()).toBe(true);

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      text: async () => '{"error":"Failed to create Ably token"}',
    });
    const authResult = await invokeAuthCallback();

    expect(authResult.token).toBeNull();
    expect(authResult.error).toEqual(expect.stringMatching(/502/));
    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
    expect(getConstructedRealtimeClient().close).not.toHaveBeenCalled();
    expect(errorCalls).not.toHaveLength(0);
    expect(getAblyConnectionHealthy()).toBe(false);
  });

  it("reuses the same client after a 401 instead of building a second one", async () => {
    expectConsole("error", "Ably auth request failed");
    mockUnauthorized();

    const client = getAblyRealtimeClient();
    await invokeAuthCallback();
    RealtimeMock.mockClear();

    expect(getAblyRealtimeClient()).toBe(client);
    expect(RealtimeMock).not.toHaveBeenCalled();
  });

  it("marks auth as delivering after a successful mint", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        keyName: "app.key",
        capability: "{}",
        timestamp: 1,
        nonce: "n",
        mac: "m",
      }),
    });

    getAblyRealtimeClient();
    const authResult = await invokeAuthCallback();

    expect(authResult.error).toBeNull();
    expect(authResult.token).toEqual(
      expect.objectContaining({ keyName: "app.key" }),
    );
    expect(getAblyConnectionHealthy()).toBe(false);
    reportAblyConnectionConnected(true);
    expect(getAblyConnectionHealthy()).toBe(true);
  });

  /**
   * ably-js re-runs the auth callback on its own backoff and never gives up on
   * our auth failure, so a tab left open after a logout would POST
   * /api/ably/auth every 30s for the life of the page.
   */
  it("retires the client once 401s prove the session is really gone", async () => {
    expectConsole("error", "Ably auth request failed", 3);
    mockUnauthorized();

    const client = getAblyRealtimeClient();
    await invokeAuthCallback();
    await invokeAuthCallback();

    // Two is still a blip — Core reported timed-out session reads as 401.
    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
    expect(getConstructedRealtimeClient().close).not.toHaveBeenCalled();

    await invokeAuthCallback();

    expect(getConstructedRealtimeClient().close).toHaveBeenCalled();
    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
  });

  it("does not count a 502 towards the session-loss limit", async () => {
    expectConsole("error", "Ably auth request failed", 4);
    fetchMockValue({
      ok: false,
      status: 502,
      text: async () => '{"error":"Failed to create Ably token"}',
    });

    const client = getAblyRealtimeClient();
    await invokeAuthCallback();
    await invokeAuthCallback();
    await invokeAuthCallback();
    await invokeAuthCallback();

    // An outage must stay retriable however long it lasts.
    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
    expect(getConstructedRealtimeClient().close).not.toHaveBeenCalled();
  });

  it("forgets earlier 401s once a token comes back", async () => {
    expectConsole("error", "Ably auth request failed", 4);
    const client = getAblyRealtimeClient();

    mockUnauthorized();
    await invokeAuthCallback();
    await invokeAuthCallback();

    mockTokenFor("user-a:inst_test01");
    await invokeAuthCallback();

    mockUnauthorized();
    await invokeAuthCallback();
    await invokeAuthCallback();

    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
    expect(getConstructedRealtimeClient().close).not.toHaveBeenCalled();
  });

  /**
   * Core mints `${userId}:${clientInstanceId}`. ably-js rejects a token whose
   * clientId contradicts the one the client latched (40102) and fails the
   * connection terminally, which no retry and no remount can undo while the
   * global still points at that client.
   */
  it("retires the client when a second user signs in to the tab", async () => {
    mockTokenFor("user-a:inst_test01");

    const client = getAblyRealtimeClient();
    const firstResult = await invokeAuthCallback();
    expect(firstResult.error).toBeNull();

    mockTokenFor("user-b:inst_test01");
    const secondResult = await invokeAuthCallback();

    expect(secondResult.token).toBeNull();
    expect(secondResult.error).toEqual(expect.any(String));
    expect(getConstructedRealtimeClient().close).toHaveBeenCalled();
    expect(globalThis.__sokosumiAblyRealtimeClient).toBeUndefined();

    const replacement = getAblyRealtimeClient();
    expect(replacement).not.toBe(client);
    expect(getConstructedRealtimeClient(1).close).not.toHaveBeenCalled();
  });

  /**
   * A callback that was already in flight when its own client was retired
   * must not close the replacement. Closing whatever happens to be global at
   * settle time kills a healthy client built for the user who just signed in,
   * and a counter left armed retires that replacement on its first failure.
   */
  it("does not let a late 401 from a retired client close its replacement", async () => {
    expectConsole("error", "Ably auth request failed");
    // The identity change is the retire that leaves a replacement to protect.
    // A lost session keeps its own client in the global, so nothing is built
    // behind it.
    mockTokenFor("user-a:inst_test01");

    const client = getAblyRealtimeClient();
    const retiredCallback = getRealtimeClientOptions().authCallback;
    if (!retiredCallback) {
      throw new Error("expected an authCallback");
    }
    await invokeAuthCallback();

    mockTokenFor("user-b:inst_test01");
    await invokeAuthCallback();

    expect(globalThis.__sokosumiAblyRealtimeClient).toBeUndefined();

    const replacement = getAblyRealtimeClient();
    expect(replacement).not.toBe(client);

    // A late answer settles on the retired client's own closure.
    mockUnauthorized();
    await new Promise<void>((resolve) => {
      retiredCallback({}, () => resolve());
    });

    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(replacement);
    expect(getConstructedRealtimeClient(1).close).not.toHaveBeenCalled();
  });

  /**
   * A retired client is closed, so its health says nothing about the page. A
   * late failure that still reported would flip the replacement's health to
   * unhealthy and start the fallback polling for a client that is fine.
   */
  it("does not report health for a failure that lands after the retire", async () => {
    expectConsole("error", "Ably auth request failed");
    mockTokenFor("user-a:inst_test01");

    getAblyRealtimeClient();
    const retiredCallback = getRealtimeClientOptions().authCallback;
    if (!retiredCallback) {
      throw new Error("expected an authCallback");
    }
    await invokeAuthCallback();

    mockTokenFor("user-b:inst_test01");
    await invokeAuthCallback();

    // The replacement is delivering.
    setAblyConnectionHealthy(true);

    mockUnauthorized();
    await new Promise<void>((resolve) => {
      retiredCallback({}, () => resolve());
    });

    expect(getAblyConnectionHealthy()).toBe(true);
  });

  it("rebuilds the client for mounted providers after an identity change", async () => {
    mockTokenFor("user-a:inst_test01");

    getAblyRealtimeClient();
    await invokeAuthCallback();

    const listener = vi.fn();
    const unsubscribe = subscribeToAblyRealtimeClient(listener);

    mockTokenFor("user-b:inst_test01");
    await invokeAuthCallback();

    // Without the notification a mounted provider keeps the closed client and
    // stays silent for the rest of the page's life.
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("does not rebuild for a signed-out browser", async () => {
    expectConsole("error", "Ably auth request failed", 3);
    mockUnauthorized();

    const client = getAblyRealtimeClient();
    const listener = vi.fn();
    const unsubscribe = subscribeToAblyRealtimeClient(listener);

    await invokeAuthCallback();
    await invokeAuthCallback();
    await invokeAuthCallback();

    // Rebuilding here would restart the polling the retire just stopped.
    expect(listener).not.toHaveBeenCalled();

    // A listener is not the only way back. `getAblyRealtimeClient` builds
    // whenever the global is empty, so keeping the retired client there is
    // what actually stops the rebuild: any later render would otherwise get a
    // fresh client that 401s its way to the same retire, for the life of the
    // tab.
    expect(getAblyRealtimeClient()).toBe(client);
    expect(RealtimeMock).toHaveBeenCalledOnce();
    unsubscribe();
  });

  /**
   * Every sign-in path finishes with `router.replace`, so the document survives
   * a re-sign-in and the retired client would survive with it. `/signin` is
   * reached the same way, from the error boundary's `router.push`, so the whole
   * logout-and-back-in loop can happen without a reload.
   */
  it("rebuilds after a sign-in in the same document", async () => {
    expectConsole("error", "Ably auth request failed", 3);
    mockUnauthorized();

    const client = getAblyRealtimeClient();
    const listener = vi.fn();
    const unsubscribe = subscribeToAblyRealtimeClient(listener);

    await invokeAuthCallback();
    await invokeAuthCallback();
    await invokeAuthCallback();

    discardRetiredAblyRealtimeClient();

    expect(globalThis.__sokosumiAblyRealtimeClient).toBeUndefined();
    expect(listener).toHaveBeenCalledOnce();
    expect(getAblyRealtimeClient()).not.toBe(client);
    expect(RealtimeMock).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("leaves a healthy client alone when a sign-in happens", async () => {
    mockTokenFor("user-a:inst_test01");

    const client = getAblyRealtimeClient();
    await invokeAuthCallback();
    const listener = vi.fn();
    const unsubscribe = subscribeToAblyRealtimeClient(listener);

    discardRetiredAblyRealtimeClient();

    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
    expect(listener).not.toHaveBeenCalled();
    expect(getConstructedRealtimeClient().close).not.toHaveBeenCalled();
    unsubscribe();
  });

  /**
   * The identity change already dropped its client from the global and built a
   * replacement. A sign-in landing after that must not throw the replacement
   * away, which is why only a session-loss retire is remembered.
   */
  it("does not discard the replacement an identity change built", async () => {
    mockTokenFor("user-a:inst_test01");

    getAblyRealtimeClient();
    await invokeAuthCallback();

    mockTokenFor("user-b:inst_test01");
    await invokeAuthCallback();

    const replacement = getAblyRealtimeClient();
    discardRetiredAblyRealtimeClient();

    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(replacement);
  });

  /**
   * A TokenRequest without a clientId does not contradict the latched one, so
   * ably-js accepts it. Treating a missing clientId as a changed identity
   * would retire a healthy client on a routine renewal.
   */
  it("keeps the client when a renewal carries no clientId", async () => {
    mockTokenFor("user-a:inst_test01");

    const client = getAblyRealtimeClient();
    await invokeAuthCallback();

    fetchMockValue({
      ok: true,
      status: 200,
      json: async () => ({ keyName: "key", mac: "mac" }),
    });
    const renewal = await invokeAuthCallback();

    expect(renewal.error).toBeNull();
    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
    expect(getConstructedRealtimeClient().close).not.toHaveBeenCalled();
  });

  it("keeps serving the same user across token renewals", async () => {
    mockTokenFor("user-a:inst_test01");

    const client = getAblyRealtimeClient();
    await invokeAuthCallback();
    const renewal = await invokeAuthCallback();

    expect(renewal.error).toBeNull();
    expect(globalThis.__sokosumiAblyRealtimeClient).toBe(client);
    expect(getConstructedRealtimeClient().close).not.toHaveBeenCalled();
  });

  it("mirrors TCP connection state into the health store only alongside successful auth", async () => {
    mockTokenFor("user-a:inst_test01");

    getAblyRealtimeClient();
    const constructed = getConstructedRealtimeClient();

    constructed.connection.emitState("connected");
    expect(getAblyConnectionHealthy()).toBe(false);

    await invokeAuthCallback();
    expect(getAblyConnectionHealthy()).toBe(true);

    constructed.connection.emitState("suspended");
    expect(getAblyConnectionHealthy()).toBe(false);

    constructed.connection.emitState("connected");
    expect(getAblyConnectionHealthy()).toBe(true);
  });

  it("detaches connection health and marks unhealthy when the client retires", async () => {
    mockTokenFor("user-a:inst_test01");

    getAblyRealtimeClient();
    const retired = getConstructedRealtimeClient();
    retired.connection.emitState("connected");
    await invokeAuthCallback();
    expect(getAblyConnectionHealthy()).toBe(true);

    mockTokenFor("user-b:inst_test01");
    await invokeAuthCallback();

    expect(retired.connection.off).toHaveBeenCalled();
    expect(getAblyConnectionHealthy()).toBe(false);

    getAblyRealtimeClient();
    const replacement = getConstructedRealtimeClient(1);
    replacement.connection.emitState("connected");
    expect(getAblyConnectionHealthy()).toBe(true);

    // Late state changes on the retired instance must not flip replacement health.
    retired.connection.emitState("suspended");
    expect(getAblyConnectionHealthy()).toBe(true);
  });

  it("tracks per-client recovery history from birth so first connect stays at epoch 0 and post-drop recovery increments", () => {
    const client = getAblyRealtimeClient();
    const constructed = getConstructedRealtimeClient();

    expect(recordAblyConnectionState(client, "initialized")).toBe(0);
    constructed.connection.emitState("connecting");
    constructed.connection.emitState("connected");
    expect(recordAblyConnectionState(client, "connected")).toBe(0);

    constructed.connection.emitState("disconnected");
    constructed.connection.emitState("connecting");
    expect(recordAblyConnectionState(client, "connecting")).toBe(0);

    constructed.connection.emitState("connected");
    expect(recordAblyConnectionState(client, "connected")).toBe(1);
  });
});
