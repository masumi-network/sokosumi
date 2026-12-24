import { expectConsole } from "@sokosumi/utils/test-console";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
const headersMock = vi.fn();
const captureMessageMock = vi.fn();
const setTagMock = vi.fn();
const setContextMock = vi.fn();
const callOrder: string[] = [];

const SESSION_COOKIE =
  "sokosumi-localhost-preprod.session_token=session-token-value";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("next/server", () => ({ connection: async () => undefined }));

vi.mock("@sentry/nextjs", () => ({
  captureMessage: (...args: unknown[]) => captureMessageMock(...args),
  withScope: (
    callback: (scope: {
      setTag: typeof setTagMock;
      setContext: typeof setContextMock;
    }) => void,
  ) => {
    callback({ setTag: setTagMock, setContext: setContextMock });
  },
}));

vi.mock("next/headers", () => ({
  headers: (...args: unknown[]) => headersMock(...args),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  unstable_rethrow: () => undefined,
}));

vi.mock("@/config/env.secrets", () => ({
  getEnvSecrets: () => ({
    NETWORK: "Preprod",
    VERCEL_ENV: "development",
    VERCEL_GIT_COMMIT_REF: "main",
  }),
}));

vi.mock("@/lib/clients/utils/core-api-base-url", () => ({
  getServerCoreAppBaseUrl: () => "http://localhost:8787",
}));

describe("auth.server", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    callOrder.length = 0;
    headersMock.mockImplementation(async () => {
      callOrder.push("headers");
      return new Headers({ cookie: SESSION_COOKIE });
    });
    fetchMock.mockImplementation(async () => {
      callOrder.push("fetch");
      return {
        ok: true,
        json: async () => ({
          session: { activeOrganizationId: null },
          user: { id: "user_123" },
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  describe("OAuth request Core HTTP reads", () => {
    const NOW = Date.parse("2026-09-30T10:00:00Z");
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      {
        expired: true,
        signedIn: false,
        clientStatus: 200,
        sessionStatus: 200,
        named: false,
      },
      {
        expired: true,
        signedIn: true,
        clientStatus: 200,
        sessionStatus: 200,
        named: true,
      },
      {
        expired: true,
        signedIn: true,
        clientStatus: 404,
        sessionStatus: 200,
        named: false,
      },
      {
        expired: true,
        signedIn: true,
        clientStatus: 503,
        sessionStatus: 200,
        named: false,
      },
      {
        expired: true,
        signedIn: true,
        clientStatus: 200,
        sessionStatus: 401,
        named: false,
      },
      {
        expired: true,
        signedIn: true,
        clientStatus: 200,
        sessionStatus: 503,
        named: false,
      },
      {
        expired: false,
        signedIn: false,
        clientStatus: 200,
        sessionStatus: 200,
        named: true,
      },
      {
        expired: false,
        signedIn: true,
        clientStatus: 200,
        sessionStatus: 200,
        named: true,
      },
      {
        expired: false,
        signedIn: false,
        clientStatus: 401,
        sessionStatus: 200,
        named: false,
      },
    ])(
      "uses the correct authenticated GET or verified prelogin POST (%o)",
      async ({ expired, signedIn, clientStatus, sessionStatus, named }) => {
        // A refused read is logged: a warning for the status each read
        // expects (404 for the client, 401 for the session), an error for an
        // outage. The session is only read for a signed-in browser.
        const clientLevel =
          clientStatus === 404 ? "warn" : clientStatus >= 500 ? "error" : null;
        if (clientLevel) {
          expectConsole(clientLevel, "Failed to fetch OAuth client from Core");
        }
        const sessionLevel = !signedIn
          ? null
          : sessionStatus === 401
            ? "warn"
            : sessionStatus >= 500
              ? "error"
              : null;
        if (sessionLevel) {
          expectConsole(sessionLevel, "Failed to fetch session from Core");
        }
        headersMock.mockResolvedValue(
          new Headers({
            host: "localhost:3000",
            ...(signedIn ? { cookie: SESSION_COOKIE } : {}),
          }),
        );
        fetchMock.mockImplementation(async (input: string | URL) => {
          const url = new URL(input);
          const sessionRead = url.pathname === "/auth/get-session";
          return Response.json(
            sessionRead
              ? {
                  session: {
                    id: "session-1",
                    createdAt: new Date(NOW - 3600_000).toISOString(),
                  },
                  user: { id: "user-1" },
                }
              : { client_name: "CMO", client_uri: "https://cmo.xyz" },
            {
              status: sessionRead ? sessionStatus : clientStatus,
            },
          );
        });
        const { readOAuthRequest } = await import("./oauth-request.server");
        const result = await readOAuthRequest(
          Promise.resolve({
            client_id: "cmo",
            exp: String(NOW / 1000 + (expired ? -60 : 600)),
            sig: "fixture-signature",
          }),
        );

        expect(result?.hasExpired).toBe(expired);
        expect(result?.client?.name).toBe(named ? "CMO" : undefined);
        expect(result?.canHandBack).toBe(!expired && signedIn);
        const requests = fetchMock.mock.calls.map(([input, init]) => ({
          url: new URL(input),
          init,
        }));
        expect(
          requests.filter(({ url }) => url.pathname === "/auth/get-session"),
        ).toHaveLength(signedIn ? 1 : 0);
        expect(
          requests.filter(
            ({ url }) => url.pathname === "/auth/oauth2/public-client",
          ),
        ).toHaveLength(expired && signedIn && sessionStatus === 200 ? 1 : 0);
        expect(
          requests.filter(
            ({ url }) => url.pathname === "/auth/oauth2/public-client-prelogin",
          ),
        ).toHaveLength(expired ? 0 : 1);
        for (const { url, init } of requests) {
          expect(url.origin).toBe("http://localhost:8787");
          expect(init.cache).toBe("no-store");
          expect(new Headers(init.headers).get("cookie")).toBe(
            signedIn ? SESSION_COOKIE : null,
          );
          expect(init.method ?? "GET").toBe(
            url.pathname.endsWith("-prelogin") ? "POST" : "GET",
          );
        }
      },
    );
  });

  it("uses headers then fetch for getSession", async () => {
    const { getSession } = await import("./auth.server");

    await getSession();

    expect(callOrder.slice(0, 2)).toEqual(["headers", "fetch"]);
  });

  it("uses headers then fetch for refreshed getSession", async () => {
    const { getSession } = await import("./auth.server");

    await getSession({ refresh: true });

    expect(callOrder.slice(0, 2)).toEqual(["headers", "fetch"]);
  });

  it("rethrows hanging-promise aborts from headers for refreshed getSession", async () => {
    const hanging = Object.assign(new Error("Hanging promise rejection"), {
      digest: "HANGING_PROMISE_REJECTION",
    });
    headersMock.mockRejectedValue(hanging);

    const { getSession } = await import("./auth.server");

    await expect(getSession({ refresh: true })).rejects.toBe(hanging);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses headers for listUserAccounts", async () => {
    fetchMock.mockImplementation(async () => {
      callOrder.push("fetch");
      return {
        ok: true,
        json: async () => [],
      };
    });

    const { listUserAccounts } = await import("./auth.server");

    await listUserAccounts();

    expect(callOrder.slice(0, 2)).toEqual(["headers", "fetch"]);
  });

  it("skips Core when no session cookie is present", async () => {
    headersMock.mockResolvedValue(new Headers({}));

    const { getSession, getSessionResult } = await import("./auth.server");

    const result = await getSessionResult();
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBeNull();
    }
    await expect(getSession()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips Core for refresh when no session cookie is present", async () => {
    headersMock.mockResolvedValue(new Headers({}));

    const { getSession, getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBeNull();
    }
    await expect(getSession({ refresh: true })).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gets a refreshed session by disabling Better Auth cookie cache", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        session: {
          activeOrganizationId: null,
        },
        user: {
          id: "user_123",
        },
      }),
    });

    const { getSession } = await import("./auth.server");

    await expect(getSession({ refresh: true })).resolves.toEqual({
      session: {
        activeOrganizationId: null,
      },
      user: {
        id: "user_123",
      },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      new URL("http://localhost:8787/auth/get-session?disableCookieCache=true"),
      {
        headers: { cookie: SESSION_COOKIE },
        cache: "no-store",
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("returns null when Core reports no session", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => null,
    });

    const { getSession, getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBeNull();
    }
    await expect(getSession({ refresh: true })).resolves.toBeNull();
  });

  it("returns err, not ok(null), when Core responds with a non-ok status", async () => {
    expectConsole("error", "Failed to fetch session from Core", 2);
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => null,
    });

    const { getSession, getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error).toMatchObject({
        path: "/auth/get-session",
        reason: "http",
        status: 500,
      });
    }
    await expect(getSession({ refresh: true })).resolves.toBeNull();
  });

  it("reads the render session from Core", async () => {
    const { getRenderSessionResult } = await import("./auth.server");

    const result = await getRenderSessionResult();

    expect(result.isOk() && result.value?.user.id).toBe("user_123");
  });

  it("returns a render-session outage as err with its reason", async () => {
    expectConsole("error", "Failed to fetch session from Core", 2);
    fetchMock.mockRejectedValue(new Error("Core unreachable"));

    const { getRenderSessionResult } = await import("./auth.server");

    const result = await getRenderSessionResult();
    expect(result.isErr() && result.error).toMatchObject({
      path: "/auth/get-session",
      reason: "network",
    });
  });

  it("returns err, not ok(null), when the fetch rejects", async () => {
    expectConsole("error", "Failed to fetch session from Core");
    expectConsole("error", "Failed to fetch session from Core");
    fetchMock.mockRejectedValue(new Error("Core unreachable"));

    const { getSession, getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error).toMatchObject({
        path: "/auth/get-session",
        reason: "network",
      });
    }
    await expect(getSession({ refresh: true })).resolves.toBeNull();
  });

  it("returns err with reason timeout when the session read times out", async () => {
    expectConsole("error", "Failed to fetch session from Core");
    expectConsole("error", "Failed to fetch session from Core");
    fetchMock.mockRejectedValue(
      new DOMException("The operation timed out.", "TimeoutError"),
    );

    const { getSession, getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error).toMatchObject({
        path: "/auth/get-session",
        reason: "timeout",
      });
    }
    await expect(getSession({ refresh: true })).resolves.toBeNull();
  });

  it("gives the Core session read 12 seconds", async () => {
    const timeoutMock = vi.spyOn(AbortSignal, "timeout");

    const { getSession } = await import("./auth.server");
    await getSession({ refresh: true });

    expect(timeoutMock).toHaveBeenCalledWith(12_000);
    timeoutMock.mockRestore();
  });

  it("rethrows Cache Components hanging-promise aborts instead of null", async () => {
    const hanging = Object.assign(new Error("Hanging promise rejection"), {
      digest: "HANGING_PROMISE_REJECTION",
    });
    fetchMock.mockRejectedValue(hanging);

    const { getSession } = await import("./auth.server");

    await expect(getSession({ refresh: true })).rejects.toBe(hanging);
  });

  it("returns err, not ok(null), when the response body is not valid JSON", async () => {
    expectConsole("error", "Failed to fetch session from Core", 2);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON");
      },
    });

    const { getSession, getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error).toMatchObject({
        path: "/auth/get-session",
        reason: "invalid_json",
      });
    }
    await expect(getSession({ refresh: true })).resolves.toBeNull();
  });

  /**
   * `getSession` collapses every failure to null for its ~70 callers.
   * `getSessionResult` is the contract that keeps "Core could not be asked"
   * apart from "this browser has no session", so the route handlers can answer
   * 503 instead of signing a working session out. Assert it directly: a test
   * that only reads `getSession` passes just as well when the Result collapses
   * back to `ok(null)`, which is the bug.
   */
  it("reports a Core timeout as an outage, not a signed-out browser", async () => {
    expectConsole("error", "Failed to fetch session from Core");
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    fetchMock.mockRejectedValue(timeout);

    const { getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr()).toEqual({
      path: "/auth/get-session",
      reason: "timeout",
    });
  });

  /**
   * `AbortSignal.timeout` covers the body stream too, so a Core that sends
   * headers and then stalls surfaces the abort out of `response.json()`.
   * Filing that as a parse fault would make the 503 reason lie about the
   * outage.
   */
  it("reports a stall during the body read as a timeout", async () => {
    expectConsole("error", "Failed to fetch session from Core");
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw timeout;
      },
    });

    const { getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });

    expect(result._unsafeUnwrapErr()).toEqual({
      path: "/auth/get-session",
      reason: "timeout",
    });
  });

  it("reports a malformed body as invalid_json", async () => {
    expectConsole("error", "Failed to fetch session from Core");
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON");
      },
    });

    const { getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });

    expect(result._unsafeUnwrapErr()).toEqual({
      path: "/auth/get-session",
      reason: "invalid_json",
    });
  });

  it("rethrows a hanging-promise abort raised by the body read", async () => {
    const hanging = Object.assign(new Error("Hanging promise rejection"), {
      digest: "HANGING_PROMISE_REJECTION",
    });
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw hanging;
      },
    });

    const { getSession } = await import("./auth.server");

    await expect(getSession({ refresh: true })).rejects.toBe(hanging);
  });

  /**
   * An auth status is about this request's credentials, not about Core being
   * reachable. Answering 503 with `Retry-After` would tell the browser to
   * retry a condition that never clears.
   */
  it("reads a Core 401 as signed out rather than an outage", async () => {
    expectConsole("warn", "Failed to fetch session from Core");
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => null,
    });

    const { getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });

    expect(result.isOk()).toBe(true);
    expect(result._unsafeUnwrap()).toBeNull();
  });

  /**
   * Neither status is about this browser's credentials. A 403 is Better
   * Auth's trusted-origin check or a WAF rule on the web-to-Core hop; a 404
   * means the route is gone. Reading either as "signed out" logs every user
   * out silently and hides the misconfiguration behind a sign-in page.
   */
  it.each([403, 404])("keeps a Core %i in the outage path", async (status) => {
    expectConsole("error", "Failed to fetch session from Core");
    fetchMock.mockResolvedValue({
      ok: false,
      status,
      json: async () => null,
    });

    const { getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });

    expect(result._unsafeUnwrapErr()).toEqual({
      path: "/auth/get-session",
      reason: "http",
      status,
    });
  });

  it("reports an unexpected Core status as an outage", async () => {
    expectConsole("error", "Failed to fetch session from Core");
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => null,
    });

    const { getSessionResult } = await import("./auth.server");

    const result = await getSessionResult({ refresh: true });

    expect(result._unsafeUnwrapErr()).toEqual({
      path: "/auth/get-session",
      reason: "http",
      status: 500,
    });
  });

  /**
   * The literal, not the constant: reading `CORE_AUTH_REQUEST_TIMEOUT_MS`
   * here would assert the budget against itself and let any drift through.
   * 12s covers a Core cold start (8.5-10.5s measured on idle preprod
   * deployments, 2026-11-27); 8s turned the first request of a deploy into a
   * failed read. It stays under the 20s the background chat reads give the
   * browser, with room for one retry.
   */
  it("spends the 12s Core auth budget on the session read", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

    const { getSession } = await import("./auth.server");

    await getSession({ refresh: true });

    expect(timeoutSpy).toHaveBeenCalledWith(12_000);
    timeoutSpy.mockRestore();
  });

  /**
   * The redirect is for an answered read that carried no session. Sending a
   * signed-in user to /signin because Core was slow reads as a logout and
   * loses the page they were on.
   */
  it("throws instead of redirecting to sign-in when Core cannot be read", async () => {
    expectConsole("error", "Failed to fetch session from Core");
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    fetchMock.mockRejectedValue(timeout);

    const { getSessionOrRedirect } = await import("./auth.server");
    const { redirect } = await import("next/navigation");

    await expect(getSessionOrRedirect()).rejects.toMatchObject({
      name: "CoreAuthUnavailableError",
      reason: "timeout",
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it("redirects to sign-in when Core answers with no session", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => null });

    const { getSessionOrRedirect } = await import("./auth.server");
    const { redirect } = await import("next/navigation");

    await getSessionOrRedirect();

    expect(redirect).toHaveBeenCalledWith(expect.stringContaining("/signin"));
  });

  it("lists user accounts from Core", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => [
        {
          id: "account_1",
          providerId: "google",
        },
      ],
    });

    const { listUserAccounts } = await import("./auth.server");

    const result = await listUserAccounts();

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual([
        {
          id: "account_1",
          providerId: "google",
        },
      ]);
    }

    expect(fetchMock).toHaveBeenCalledWith(
      new URL("http://localhost:8787/auth/list-accounts"),
      {
        headers: { cookie: SESSION_COOKIE },
        cache: "no-store",
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("returns ok with an empty array when the user has no linked accounts", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => [],
    });

    const { listUserAccounts } = await import("./auth.server");

    const result = await listUserAccounts();

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual([]);
    }
  });

  it("returns err with reason invalid_json when list-accounts body is not an array", async () => {
    expectConsole(
      "error",
      "Failed to fetch user accounts from Core: response was not an array",
    );
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => null,
    });

    const { listUserAccounts } = await import("./auth.server");

    const result = await listUserAccounts();

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.reason).toBe("invalid_json");
      expect(result.error.path).toBe("/auth/list-accounts");
    }
    expect(captureMessageMock).toHaveBeenCalledWith(
      "Failed to fetch user accounts from Core: response was not an array",
      "error",
    );
  });

  it("returns err when user accounts cannot be loaded", async () => {
    expectConsole("error", "Failed to fetch user accounts from Core");
    fetchMock.mockRejectedValue(new Error("Core unreachable"));

    const { listUserAccounts } = await import("./auth.server");

    const result = await listUserAccounts();

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.reason).toBe("network");
      expect(result.error.path).toBe("/auth/list-accounts");
    }
    expect(captureMessageMock).toHaveBeenCalledWith(
      "Failed to fetch user accounts from Core",
      "error",
    );
  });

  it("returns err with reason invalid_json when the body fails to parse", async () => {
    expectConsole("error", "Failed to fetch user accounts from Core");
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON");
      },
    });

    const { listUserAccounts } = await import("./auth.server");

    const result = await listUserAccounts();

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.reason).toBe("invalid_json");
      expect(result.error.path).toBe("/auth/list-accounts");
    }
  });

  it("returns err with reason timeout when the request times out", async () => {
    expectConsole("error", "Failed to fetch user accounts from Core");
    fetchMock.mockRejectedValue(
      new DOMException("The operation timed out.", "TimeoutError"),
    );

    const { listUserAccounts } = await import("./auth.server");

    const result = await listUserAccounts();

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.reason).toBe("timeout");
      expect(result.error.path).toBe("/auth/list-accounts");
    }
  });

  it("fetches public OAuth client metadata", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        client_id: "client_123",
        client_name: "My App",
      }),
    });

    const { getOAuthClientPublic } = await import("./auth.server");

    const result = await getOAuthClientPublic("client_123");

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual({
        client_id: "client_123",
        client_name: "My App",
      });
    }

    expect(fetchMock).toHaveBeenCalledWith(
      new URL(
        "http://localhost:8787/auth/oauth2/public-client?client_id=client_123",
      ),
      {
        headers: { cookie: SESSION_COOKIE },
        cache: "no-store",
        signal: expect.any(AbortSignal),
      },
    );
  });

  // The consent page shows the unverified-app note unless this is `false`, so
  // anything that is not a boolean must not reach it as one.
  it.each([
    [false, false],
    [true, true],
    ["false", undefined],
    [0, undefined],
  ])("reads selfRegistered %j from Core as %j", async (sent, expected) => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ client_id: "client_123", selfRegistered: sent }),
    });

    const { getOAuthClientPublic } = await import("./auth.server");

    const result = await getOAuthClientPublic("client_123");

    expect(result._unsafeUnwrap()?.selfRegistered).toBe(expected);
  });

  it("returns ok with null when the OAuth client is absent", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => null,
    });

    const { getOAuthClientPublic } = await import("./auth.server");

    const result = await getOAuthClientPublic("client_123");

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBeNull();
    }
  });

  it("returns ok with null when the OAuth client responds with 404", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => null,
    });
    const consoleWarnSpy = expectConsole(
      "warn",
      "Failed to fetch OAuth client from Core",
    );

    const { getOAuthClientPublic } = await import("./auth.server");

    const result = await getOAuthClientPublic("client_123");

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toBeNull();
    }
    expect(captureMessageMock).not.toHaveBeenCalled();
    expect(consoleWarnSpy).toContainEqual([
      "Failed to fetch OAuth client from Core",
      {
        path: "/auth/oauth2/public-client",
        status: 404,
      },
    ]);
  });

  it("returns err when public OAuth client metadata cannot be loaded", async () => {
    expectConsole("error", "Failed to fetch OAuth client from Core");
    fetchMock.mockRejectedValue(new Error("Core unreachable"));

    const { getOAuthClientPublic } = await import("./auth.server");

    const result = await getOAuthClientPublic("client_123");

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.reason).toBe("network");
      expect(result.error.path).toBe("/auth/oauth2/public-client");
    }
  });

  it("returns err with reason invalid_json when OAuth client body fails to parse", async () => {
    expectConsole("error", "Failed to fetch OAuth client from Core");
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON");
      },
    });

    const { getOAuthClientPublic } = await import("./auth.server");

    const result = await getOAuthClientPublic("client_123");

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.reason).toBe("invalid_json");
      expect(result.error.path).toBe("/auth/oauth2/public-client");
    }
  });

  it("returns err with reason timeout when OAuth client request times out", async () => {
    expectConsole("error", "Failed to fetch OAuth client from Core");
    fetchMock.mockRejectedValue(
      new DOMException("The operation timed out.", "TimeoutError"),
    );

    const { getOAuthClientPublic } = await import("./auth.server");

    const result = await getOAuthClientPublic("client_123");

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.reason).toBe("timeout");
      expect(result.error.path).toBe("/auth/oauth2/public-client");
    }
  });

  describe("getSignInProviders", () => {
    it("returns true when Core reports twitter enabled", async () => {
      fetchMock.mockResolvedValue(Response.json({ twitter: true }));

      const { getSignInProviders } = await import("./auth.server");

      await expect(getSignInProviders()).resolves.toEqual({
        twitter: true,
        claude: false,
      });
    });

    it("reads Claude from the same answer", async () => {
      fetchMock.mockResolvedValue(Response.json({ claude: true }));

      const { getSignInProviders } = await import("./auth.server");

      await expect(getSignInProviders()).resolves.toEqual({
        twitter: false,
        claude: true,
      });
    });

    it("offers none and skips Sentry when Core answers 404", async () => {
      const consoleWarnSpy = expectConsole(
        "warn",
        "Failed to fetch from Core auth",
      );
      fetchMock.mockResolvedValue(new Response(null, { status: 404 }));

      const { getSignInProviders } = await import("./auth.server");

      await expect(getSignInProviders()).resolves.toEqual({
        twitter: false,
        claude: false,
      });
      expect(captureMessageMock).not.toHaveBeenCalled();
      expect(consoleWarnSpy).toContainEqual([
        "Failed to fetch from Core auth",
        {
          path: "/auth/social-providers",
          status: 404,
        },
      ]);
    });

    it("offers none and reports an outage to Sentry on 503", async () => {
      expectConsole("error", "Failed to fetch from Core auth");
      fetchMock.mockResolvedValue(new Response(null, { status: 503 }));

      const { getSignInProviders } = await import("./auth.server");

      await expect(getSignInProviders()).resolves.toEqual({
        twitter: false,
        claude: false,
      });
      expect(captureMessageMock).toHaveBeenCalled();
    });

    it("asks Core only once while several renders wait together", async () => {
      let release = () => {};
      fetchMock.mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            release = () => resolve(Response.json({ twitter: true }));
          }),
      );

      const { getSignInProviders } = await import("./auth.server");
      const waiting = Promise.all([getSignInProviders(), getSignInProviders()]);
      release();

      await expect(waiting).resolves.toEqual([
        { twitter: true, claude: false },
        { twitter: true, claude: false },
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("offers none once Core fails after a good answer", async () => {
      expectConsole("error", "Failed to fetch from Core auth");
      fetchMock.mockResolvedValueOnce(Response.json({ twitter: true }));
      fetchMock.mockRejectedValueOnce(new Error("Core unreachable"));
      const { getSignInProviders } = await import("./auth.server");
      await expect(getSignInProviders()).resolves.toEqual({
        twitter: true,
        claude: false,
      });

      await expect(getSignInProviders()).resolves.toEqual({
        twitter: false,
        claude: false,
      });
    });

    it("asks Core again only a few seconds after a failure", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        expectConsole("error", "Failed to fetch from Core auth");
        fetchMock.mockRejectedValueOnce(new Error("Core unreachable"));
        fetchMock.mockResolvedValue(Response.json({ twitter: true }));
        const { getSignInProviders } = await import("./auth.server");
        const none = { twitter: false, claude: false };
        await expect(getSignInProviders()).resolves.toEqual(none);

        vi.advanceTimersByTime(4_999);
        await expect(getSignInProviders()).resolves.toEqual(none);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(1);
        await expect(getSignInProviders()).resolves.toEqual({
          twitter: true,
          claude: false,
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not pass one render's prerender signal on to another", async () => {
      const hanging = Object.assign(new Error("Prerender ended"), {
        digest: "HANGING_PROMISE_REJECTION",
      });
      fetchMock.mockRejectedValueOnce(hanging);
      fetchMock.mockImplementation(async () =>
        Response.json({ twitter: true }),
      );
      const { getSignInProviders } = await import("./auth.server");

      const results = await Promise.allSettled([
        getSignInProviders(),
        getSignInProviders(),
        getSignInProviders(),
      ]);

      const answer = {
        status: "fulfilled",
        value: { twitter: true, claude: false },
      };
      expect(results).toEqual([
        { status: "rejected", reason: hanging },
        answer,
        answer,
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
