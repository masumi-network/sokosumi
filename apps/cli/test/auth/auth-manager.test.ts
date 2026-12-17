import assert from "node:assert/strict";
import { test } from "vitest";

import {
  AuthManager,
  type OAuthCredentials,
  type RefreshTokenRequest,
} from "../../src/auth/auth-manager.js";
import { resolveCliConfig } from "../../src/auth/config.js";
import type { CredentialStore } from "../../src/auth/secure-store.js";
import { classifyError } from "../../src/cli/errors.js";

const emptyApiKeyStore: CredentialStore<{ apiKey: string }> = {
  read: () => null,
  write: () => {},
  clear: () => {},
};

test("refreshes an expired OAuth session and persists the new token", async () => {
  const writes: OAuthCredentials[] = [];
  const credentialStore: CredentialStore<OAuthCredentials> = {
    read: () => ({
      authToken: "expired-access-token",
      refreshToken: "refresh-token",
      expiresAt: "2020-01-01T00:00:00.000Z",
    }),
    write: (credentials) => {
      writes.push(credentials);
    },
    clear: () => {},
  };
  let refreshRequest: RefreshTokenRequest | undefined;
  const refreshTokenFn = async (
    request: RefreshTokenRequest,
  ): Promise<OAuthCredentials> => {
    refreshRequest = request;
    return {
      authToken: "fresh-access-token",
      refreshToken: null,
      tokenType: "Bearer",
      expiresAt: "2030-01-01T00:00:00.000Z",
    };
  };
  const manager = new AuthManager({
    credentialStore,
    apiKeyStore: emptyApiKeyStore,
    refreshTokenFn,
    environment: {},
  });

  const token = await manager.getAuthTokenAsync({
    authBaseUrl: "https://api.example.test/auth",
    clientId: "cli-client",
  });

  assert.equal(token, "fresh-access-token");
  assert.ok(refreshRequest?.signal instanceof AbortSignal);
  assert.deepEqual(
    { ...refreshRequest, signal: undefined },
    {
      authBaseUrl: "https://api.example.test/auth",
      clientId: "cli-client",
      clientSecret: undefined,
      refreshToken: "refresh-token",
      signal: undefined,
    },
  );
  assert.deepEqual(writes, [
    {
      authToken: "fresh-access-token",
      refreshToken: "refresh-token",
      tokenType: "Bearer",
      expiresAt: "2030-01-01T00:00:00.000Z",
    },
  ]);
});
test("refresh uses the client id stored at login and keeps it", async () => {
  let refreshRequest: RefreshTokenRequest | undefined;
  const writes: OAuthCredentials[] = [];
  const manager = new AuthManager({
    credentialStore: {
      read: () => ({
        authToken: "expired-access-token",
        refreshToken: "refresh-token",
        expiresAt: "2020-01-01T00:00:00.000Z",
        clientId: "stored-client",
      }),
      write: (credentials) => {
        writes.push(credentials);
      },
      clear: () => {},
    },
    apiKeyStore: emptyApiKeyStore,
    refreshTokenFn: async (request) => {
      refreshRequest = request;
      return { authToken: "fresh-access-token" };
    },
    environment: { SOKOSUMI_OAUTH_CLIENT_ID: "env-client" },
  });

  const token = await manager.getAuthTokenAsync({
    authBaseUrl: "https://core.example.test/auth",
    clientId: "other-client",
  });

  assert.equal(token, "fresh-access-token");
  assert.equal(refreshRequest?.clientId, "stored-client");
  assert.equal(writes[0]?.clientId, "stored-client");
});

test("hosted OAuth refresh uses the resolved first-party client", async () => {
  const config = resolveCliConfig({
    env: { SOKOSUMI_API_URL: "https://api.sokosumi.com" },
  });
  let refreshRequest: RefreshTokenRequest | undefined;
  const manager = new AuthManager({
    credentialStore: {
      read: () => ({
        authToken: "expired-access-token",
        refreshToken: "refresh-token",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
      write: () => {},
      clear: () => {},
    },
    apiKeyStore: emptyApiKeyStore,
    refreshTokenFn: async (request) => {
      refreshRequest = request;
      return { authToken: "fresh-access-token" };
    },
    environment: {},
  });

  assert.equal(
    await manager.getAuthTokenAsync({
      authBaseUrl: config.authBaseUrl,
      clientId: config.clientId,
    }),
    "fresh-access-token",
  );
  assert.equal(refreshRequest?.authBaseUrl, "https://api.sokosumi.com/auth");
  assert.equal(refreshRequest?.clientId, "GxmewjdHVAaqUEglxWdyCqVFvnTASycj");
});

test("OAuth refresh derives auth base from resolveCliConfig when omitted", async () => {
  let refreshRequest: RefreshTokenRequest | undefined;
  const manager = new AuthManager({
    credentialStore: {
      read: () => ({
        authToken: "expired-access-token",
        refreshToken: "refresh-token",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
      write: () => {},
      clear: () => {},
    },
    apiKeyStore: emptyApiKeyStore,
    refreshTokenFn: async (request) => {
      refreshRequest = request;
      return { authToken: "fresh-access-token" };
    },
    environment: {
      SOKOSUMI_API_URL: "https://api.preprod.sokosumi.com",
      SOKOSUMI_AUTH_URL: "https://app.sokosumi.com/api/auth",
    },
  });

  assert.equal(
    await manager.getAuthTokenAsync({ clientId: "cli-client" }),
    "fresh-access-token",
  );
  assert.equal(
    refreshRequest?.authBaseUrl,
    "https://api.preprod.sokosumi.com/auth",
  );
});

test("hosted refresh does not use an unconfigured fallback client", async () => {
  let refreshed = false;
  const manager = new AuthManager({
    credentialStore: {
      read: () => ({
        authToken: "expired-access-token",
        refreshToken: "refresh-token",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
      write: () => {},
      clear: () => {},
    },
    apiKeyStore: emptyApiKeyStore,
    refreshTokenFn: async () => {
      refreshed = true;
      return { authToken: "fresh-access-token" };
    },
    environment: {},
  });

  assert.equal(
    await manager.getAuthTokenAsync({
      authBaseUrl: "https://api.sokosumi.com/auth",
    }),
    null,
  );
  assert.equal(refreshed, false);
});

test("constructor loads stored OAuth tokens and ignores leftover identity keys", () => {
  const manager = new AuthManager({
    credentialStore: {
      read: () => {
        const stored = {
          authToken: "stored-token",
          refreshToken: "refresh-token",
          tokenType: "Bearer",
          expiresAt: "2030-01-01T00:00:00.000Z",
          userId: "legacy-user",
          email: "legacy@example.test",
        };
        return stored;
      },
      write: () => {},
      clear: () => {},
    },
    apiKeyStore: emptyApiKeyStore,
    environment: {},
  });

  assert.equal(manager.getAuthToken(), "stored-token");
  assert.equal(manager.getAuthMethod(), "oauth");
  assert.equal(manager.getCredentials()?.authToken, "stored-token");
  assert.equal(manager.getCredentials()?.refreshToken, "refresh-token");
});

test("keeps an API key in memory when no vault is available", () => {
  const manager = new AuthManager({
    credentialStore: {
      read: () => null,
      write: () => {},
      clear: () => {},
    },
    apiKeyStore: {
      isSupported: false,
      read: () => null,
      write: () => {
        throw new Error("should not write");
      },
      clear: () => {},
    },
  });

  manager.saveApiKey({ apiKey: "soko_mainnet_key", target: "mainnet" });

  assert.equal(manager.getAuthToken(), "soko_mainnet_key");
  assert.equal(manager.isApiKeyPersistent(), false);
});

test("a concurrent caller's abort does not cancel the shared refresh for other callers", async () => {
  const writes: OAuthCredentials[] = [];
  let refreshSignal: AbortSignal | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const manager = new AuthManager({
    credentialStore: {
      read: () => ({
        authToken: "expired-access-token",
        refreshToken: "refresh-token",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
      write: (credentials) => {
        writes.push(credentials);
      },
      clear: () => {},
    },
    apiKeyStore: emptyApiKeyStore,
    refreshTokenFn: async (request) => {
      refreshSignal = request.signal;
      await gate;
      if (refreshSignal?.aborted) throw refreshSignal.reason;
      return { authToken: "fresh", refreshToken: "rotated-refresh-token" };
    },
    environment: {},
  });
  const first = new AbortController();
  const firstCall = manager.getAuthTokenAsync({
    clientId: "cli-client",
    authBaseUrl: "https://api.sokosumi.com/auth",
    signal: first.signal,
  });
  const secondCall = manager.getAuthTokenAsync({
    clientId: "cli-client",
    authBaseUrl: "https://api.sokosumi.com/auth",
    signal: new AbortController().signal,
  });
  first.abort(new Error("first timed out"));
  release();

  await assert.rejects(firstCall, /first timed out/);
  assert.equal(await secondCall, "fresh");
  assert.equal(writes.at(-1)?.refreshToken, "rotated-refresh-token");
});

function expiredManager(
  refreshTokenFn: (request: RefreshTokenRequest) => Promise<OAuthCredentials>,
): AuthManager {
  return new AuthManager({
    credentialStore: {
      read: () => ({
        authToken: "expired-access-token",
        refreshToken: "refresh-token",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
      write: () => {},
      clear: () => {},
    },
    apiKeyStore: emptyApiKeyStore,
    refreshTokenFn,
    environment: {},
  });
}

const refreshArgs = {
  clientId: "cli-client",
  authBaseUrl: "https://api.sokosumi.com/auth",
};

test("a caller arriving after the refresh was aborted waits for it, then refreshes fresh", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const manager = expiredManager(async (request) => {
    calls += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (calls === 1) {
        await new Promise((_, reject) =>
          request.signal?.addEventListener("abort", () =>
            setTimeout(() => reject(request.signal?.reason), 20),
          ),
        );
      }
      return { authToken: "fresh" };
    } finally {
      inFlight -= 1;
    }
  });
  const first = new AbortController();
  const firstCall = manager.getAuthTokenAsync({
    ...refreshArgs,
    signal: first.signal,
  });
  first.abort(new Error("first gone"));
  await assert.rejects(firstCall, /first gone/);
  const late = await manager.getAuthTokenAsync(refreshArgs);
  assert.equal(late, "fresh");
  assert.equal(calls, 2);
  assert.equal(maxInFlight, 1);
});

test("a refresh timeout classifies as TIMEOUT", async () => {
  const manager = expiredManager(async () => {
    throw new DOMException("timed out", "TimeoutError");
  });
  const error = await manager.getAuthTokenAsync(refreshArgs).catch((e) => e);
  assert.equal(classifyError(error).code, "TIMEOUT");
  assert.equal(classifyError(error).exitCode, 8);
});

function rotatingManager(
  refreshTokenFn: (request: RefreshTokenRequest) => Promise<OAuthCredentials>,
  write?: CredentialStore<OAuthCredentials>["write"],
): AuthManager {
  let stored: OAuthCredentials = {
    authToken: "expired-access-token",
    refreshToken: "refresh-1",
    expiresAt: "2020-01-01T00:00:00.000Z",
  };
  return new AuthManager({
    credentialStore: {
      read: () => stored,
      write:
        write ??
        ((credentials) => {
          stored = credentials;
        }),
      clear: () => {},
    },
    apiKeyStore: emptyApiKeyStore,
    refreshTokenFn,
    environment: {},
  });
}

// The refresh is aborted by its only caller but still finishes (the server
// already rotated), so the settled refresh stores fresh tokens.
function abortedButRotatingRefresh(
  onSettle?: () => void,
): (request: RefreshTokenRequest) => Promise<OAuthCredentials> {
  return async (request) => {
    assert.equal(request.refreshToken, "refresh-1", "old token replayed");
    await new Promise((resolve) => setTimeout(resolve, 20));
    onSettle?.();
    return {
      authToken: "rotated-access-token",
      refreshToken: "refresh-2",
      expiresAt: "2099-01-01T00:00:00.000Z",
    };
  };
}

test("a late waiter uses the credentials the aborted refresh rotated instead of refreshing again", async () => {
  let calls = 0;
  const inner = abortedButRotatingRefresh();
  const manager = rotatingManager((request) => {
    calls += 1;
    return inner(request);
  });
  const first = new AbortController();
  const firstCall = manager.getAuthTokenAsync({
    ...refreshArgs,
    signal: first.signal,
  });
  first.abort(new Error("first gone"));
  await assert.rejects(firstCall, /first gone/);
  assert.equal(
    await manager.getAuthTokenAsync(refreshArgs),
    "rotated-access-token",
  );
  assert.equal(calls, 1);
});

test("a caller aborted in the microtask after the wait neither refreshes nor succeeds", async () => {
  let calls = 0;
  const late = new AbortController();
  // Four microtask hops land the abort after the wait resolves, before the
  // caller continues (found by sweeping the depth).
  const abortLate = () =>
    queueMicrotask(() =>
      queueMicrotask(() =>
        queueMicrotask(() =>
          queueMicrotask(() => late.abort(new Error("late gone"))),
        ),
      ),
    );
  const inner = abortedButRotatingRefresh(abortLate);
  const manager = rotatingManager((request) => {
    calls += 1;
    return inner(request);
  });
  const first = new AbortController();
  const firstCall = manager.getAuthTokenAsync({
    ...refreshArgs,
    signal: first.signal,
  });
  first.abort(new Error("first gone"));
  await assert.rejects(firstCall, /first gone/);
  await assert.rejects(
    manager.getAuthTokenAsync({ ...refreshArgs, signal: late.signal }),
    /late gone/,
  );
  assert.equal(calls, 1);
});

function pendingRefresh() {
  let resolve!: (credentials: OAuthCredentials) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<OAuthCredentials>(
    (resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    },
  );
  return { promise, resolve, reject };
}

test("an abort after a failed refresh settles leaves the next refresh's waiters intact", async () => {
  const firstRefresh = pendingRefresh();
  const nextRefresh = pendingRefresh();
  let calls = 0;
  let nextSignal: AbortSignal | undefined;
  const manager = expiredManager((request) => {
    if (++calls === 1) return firstRefresh.promise;
    nextSignal = request.signal;
    return nextRefresh.promise;
  });
  const first = new AbortController();
  const firstResult = assert.rejects(
    manager.getAuthTokenAsync({ ...refreshArgs, signal: first.signal }),
    /refresh failed/,
  );
  firstRefresh.reject(new Error("refresh failed"));
  // Let the refresh reject and the manager clear it before the old listener's cleanup.
  await Promise.resolve();
  await Promise.resolve();

  const remaining = manager.getAuthTokenAsync(refreshArgs);
  const leaving = new AbortController();
  const leavingResult = assert.rejects(
    manager.getAuthTokenAsync({ ...refreshArgs, signal: leaving.signal }),
    /leaving/,
  );
  assert.equal(calls, 2);
  first.abort(new Error("stale abort"));
  leaving.abort(new Error("leaving"));
  nextRefresh.resolve({ authToken: "fresh" });

  const [, , token] = await Promise.all([
    firstResult,
    leavingResult,
    remaining,
  ]);
  assert.equal(nextSignal?.aborted, false);
  assert.equal(token, "fresh");
});

test.each([true, false])(
  "retains rotated credentials after a vault write fails (caller aborted: %s)",
  async (callerAborted) => {
    const vaultError = new Error("vault is locked");
    const rotation = pendingRefresh();
    const seenTokens: string[] = [];
    const manager = rotatingManager(
      ({ refreshToken }) => {
        seenTokens.push(refreshToken);
        assert.equal(refreshToken, "refresh-1", "old token replayed");
        return rotation.promise;
      },
      () => {
        throw vaultError;
      },
    );
    const first = new AbortController();
    const abortError = new Error("first gone");
    const firstResult = assert.rejects(
      manager.getAuthTokenAsync({ ...refreshArgs, signal: first.signal }),
      callerAborted ? abortError : vaultError,
    );
    if (callerAborted) first.abort(abortError);
    const late = callerAborted ? manager.getAuthTokenAsync(refreshArgs) : null;
    rotation.resolve({
      authToken: "fresh",
      refreshToken: "refresh-2",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });

    await firstResult;
    assert.equal(
      await (late ?? manager.getAuthTokenAsync(refreshArgs)),
      "fresh",
    );
    assert.deepEqual(seenTokens, ["refresh-1"]);
    assert.equal(manager.getCredentials()?.refreshToken, "refresh-2");
  },
);

test("a caller aborted as its shared refresh settles rejects with its abort reason", async () => {
  const refresh = pendingRefresh();
  const manager = expiredManager(() => refresh.promise);
  const caller = new AbortController();
  const error = new Error("caller gone at settlement");
  const result = assert.rejects(
    manager.getAuthTokenAsync({ ...refreshArgs, signal: caller.signal }),
    error,
  );

  refresh.resolve({ authToken: "fresh" });
  await Promise.resolve();
  await Promise.resolve();
  caller.abort(error);

  await result;
});

test("a synchronous caller abort during refresh startup also aborts the unattended request", async () => {
  const caller = new AbortController();
  const error = new Error("caller gone during startup");
  let refreshSignal: AbortSignal | undefined;
  const manager = expiredManager((request) => {
    refreshSignal = request.signal;
    caller.abort(error);
    return Promise.resolve({ authToken: "fresh" });
  });

  await assert.rejects(
    manager.getAuthTokenAsync({ ...refreshArgs, signal: caller.signal }),
    error,
  );
  assert.equal(refreshSignal?.reason, error);
});
