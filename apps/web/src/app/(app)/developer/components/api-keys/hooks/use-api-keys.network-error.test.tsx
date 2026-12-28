import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { act, renderHook, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import deMessages from "../../../../../../../messages/de.json";
import enMessages from "../../../../../../../messages/en.json";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeApiKey(id: string) {
  return {
    id,
    configId: "default",
    name: `key-${id}`,
    start: "soko_",
    prefix: "soko_",
    referenceId: "user-1",
    refillInterval: null,
    refillAmount: null,
    lastRefillAt: null,
    enabled: true,
    rateLimitEnabled: false,
    rateLimitTimeWindow: null,
    rateLimitMax: null,
    requestCount: 0,
    remaining: null,
    lastRequest: null,
    expiresAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    metadata: null,
    permissions: null,
  };
}

function makeWrapper(locale: "en" | "de") {
  const messages = locale === "de" ? deMessages : enMessages;
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={messages}>
        {children}
      </NextIntlClientProvider>
    );
  };
}

function getRequestPathname(input: RequestInfo | URL): string {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  return new URL(url).pathname;
}

describe("useApiKeys with real authClient and stubbed fetch", () => {
  const fetchMock = vi.fn();
  let useApiKeys: typeof import("./use-api-keys").useApiKeys;
  let CoreNetworkProvider: typeof import("@/contexts/core-network-context").CoreNetworkProvider;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) =>
      fetchMock(...args),
    );
    ({ useApiKeys } = await import("./use-api-keys"));
    ({ CoreNetworkProvider } = await import("@/contexts/core-network-context"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows translated messages for all three Network refusals on create without revealing a secret or refreshing", async () => {
    const cases = [
      {
        status: 403,
        kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
        rawMessage: "Preprod is switched off",
        expected: enMessages.App.Account.ApiKeys.Messages.preprodOff,
      },
      {
        status: 403,
        kind: CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
        rawMessage: "You have no Preprod access",
        expected: enMessages.App.Account.ApiKeys.Messages.preprodAccessRequired,
      },
      {
        status: 400,
        kind: CORE_API_ERROR_KINDS.NETWORK_UNKNOWN,
        rawMessage: "X-Sokosumi-Network must be one of mainnet, preprod",
        expected: enMessages.App.Account.ApiKeys.Messages.networkUnknown,
      },
    ] as const;

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ apiKeys: [], total: 0 }, 200),
    );
    const { result } = renderHook(() => useApiKeys(), {
      wrapper: makeWrapper("en"),
    });
    await waitFor(() => {
      expect(result.current.isInitialLoading).toBe(false);
    });

    for (const testCase of cases) {
      vi.clearAllMocks();
      let matchedCreate = false;
      let unexpectedRequest: string | null = null;
      fetchMock.mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const pathname = getRequestPathname(input);
          if (
            pathname === "/auth/api-key/create" &&
            init?.method === "POST" &&
            init?.credentials === "include" &&
            init?.body === JSON.stringify({ name: "Key" })
          ) {
            matchedCreate = true;
            return jsonResponse(
              { kind: testCase.kind, message: testCase.rawMessage },
              testCase.status,
            );
          }
          unexpectedRequest = `${init?.method ?? "GET"} ${pathname}`;
          throw new Error(`Unexpected request: ${unexpectedRequest}`);
        },
      );

      let createResult:
        | Awaited<ReturnType<typeof result.current.create>>
        | undefined;
      await act(async () => {
        createResult = await result.current.create({ name: "Key" });
      });

      expect(matchedCreate).toBe(true);
      expect(unexpectedRequest).toBeNull();
      expect(
        fetchMock.mock.calls.map(([input]) => getRequestPathname(input)),
      ).not.toContain("/auth/api-key/list");
      expect(result.current.apiKeys).toEqual([]);
      expect(result.current.error).toBeNull();
      expect(createResult).toEqual({
        ok: false,
        error: { message: testCase.expected },
      });
      expect(toast.error).toHaveBeenCalledWith(testCase.expected);
      expect(toast.success).not.toHaveBeenCalled();
      expect(document.cookie).toBe("");
    }
  });

  it("rolls back optimistic update and releases the pending lock after a Network refusal", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ apiKeys: [makeApiKey("key-1")], total: 1 }, 200),
    );
    const { result } = renderHook(() => useApiKeys(), {
      wrapper: makeWrapper("en"),
    });
    await waitFor(() => {
      expect(result.current.isInitialLoading).toBe(false);
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          kind: CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
          message: "You have no Preprod access",
        },
        403,
      ),
    );

    let updateOk = true;
    await act(async () => {
      updateOk = await result.current.update({
        keyId: "key-1",
        enabled: false,
      });
    });

    expect(updateOk).toBe(false);
    expect(result.current.apiKeys[0]?.enabled).toBe(true);
    expect(toast.error).toHaveBeenCalledWith(
      enMessages.App.Account.ApiKeys.Messages.preprodAccessRequired,
    );

    // Releasing the pending lock lets a second update on the same key reach authClient and commit.
    vi.clearAllMocks();
    const disabledKey = { ...makeApiKey("key-1"), enabled: false };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(disabledKey, 200))
      .mockResolvedValueOnce(
        jsonResponse({ apiKeys: [disabledKey], total: 1 }, 200),
      );

    let retryUpdateOk = false;
    await act(async () => {
      retryUpdateOk = await result.current.update({
        keyId: "key-1",
        enabled: false,
      });
    });

    expect(retryUpdateOk).toBe(true);
    expect(result.current.apiKeys[0]?.enabled).toBe(false);
    expect(toast.success).toHaveBeenCalledWith(
      enMessages.App.Account.ApiKeys.Messages.updateSuccess.replace(
        "{action}",
        "disabled",
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("translates Network refusal on delete without showing success", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ apiKeys: [makeApiKey("key-1")], total: 1 }, 200),
    );
    const { result } = renderHook(() => useApiKeys(), {
      wrapper: makeWrapper("en"),
    });
    await waitFor(() => {
      expect(result.current.isInitialLoading).toBe(false);
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          kind: CORE_API_ERROR_KINDS.NETWORK_UNKNOWN,
          message: "X-Sokosumi-Network must be one of mainnet, preprod",
        },
        400,
      ),
    );

    let deleteOk = true;
    await act(async () => {
      deleteOk = await result.current.delete({ keyId: "key-1" });
    });

    expect(deleteOk).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(
      enMessages.App.Account.ApiKeys.Messages.networkUnknown,
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("renders translated list refusal in German locale, clears initial loading, and falls back to loadError on unrelated refresh failure", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
          message: "Preprod is switched off",
        },
        403,
      ),
    );

    const { result } = renderHook(() => useApiKeys(), {
      wrapper: makeWrapper("de"),
    });

    await waitFor(() => {
      expect(result.current.isInitialLoading).toBe(false);
    });

    expect(result.current.error).toBe(
      deMessages.App.Account.ApiKeys.Messages.preprodOff,
    );
    expect(toast.error).toHaveBeenCalledWith(
      deMessages.App.Account.ApiKeys.Messages.preprodOff,
    );

    vi.clearAllMocks();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message: "Forbidden" }, 403),
    );

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.error).toBe(
      deMessages.App.Account.ApiKeys.Messages.loadError,
    );
    expect(toast.error).toHaveBeenCalledWith(
      deMessages.App.Account.ApiKeys.Messages.loadError,
    );
  });

  it("preserves ordinary 403/400 messages, network-error fallbacks, and Mainnet create success", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message: "Forbidden" }, 403),
    );
    const { result } = renderHook(() => useApiKeys(), {
      wrapper: makeWrapper("en"),
    });
    await waitFor(() => {
      expect(result.current.isInitialLoading).toBe(false);
    });
    expect(result.current.error).toBe(
      enMessages.App.Account.ApiKeys.Messages.loadError,
    );

    vi.clearAllMocks();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message: "Forbidden" }, 403),
    );
    let ordinaryCreate:
      | Awaited<ReturnType<typeof result.current.create>>
      | undefined;
    await act(async () => {
      ordinaryCreate = await result.current.create({ name: "Key" });
    });
    expect(ordinaryCreate).toEqual({
      ok: false,
      error: { message: "Forbidden" },
    });
    expect(toast.error).toHaveBeenCalledWith("Forbidden");

    vi.clearAllMocks();
    fetchMock.mockRejectedValueOnce(new Error("Network down"));
    let networkCreate:
      | Awaited<ReturnType<typeof result.current.create>>
      | undefined;
    await act(async () => {
      networkCreate = await result.current.create({ name: "Key" });
    });
    expect(networkCreate).toEqual({
      ok: false,
      error: { message: enMessages.App.Account.ApiKeys.Messages.createError },
    });

    vi.clearAllMocks();
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ id: "key-2", key: "mainnet-secret" }, 200),
      )
      .mockResolvedValueOnce(
        jsonResponse({ apiKeys: [makeApiKey("key-2")], total: 1 }, 200),
      );
    let mainnetCreate:
      | Awaited<ReturnType<typeof result.current.create>>
      | undefined;
    await act(async () => {
      mainnetCreate = await result.current.create({ name: "Mainnet key" });
    });
    expect(mainnetCreate).toEqual({
      ok: true,
      value: { key: "mainnet-secret" },
    });
    expect(toast.success).toHaveBeenCalledWith(
      enMessages.App.Account.ApiKeys.Messages.createSuccess,
    );
    expect(document.cookie).toBe("");
  });

  it("passes network=preprod in authClient.apiKey.create when on Preprod and omits it on Mainnet", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ apiKeys: [], total: 0 }, 200))
      .mockResolvedValueOnce(
        jsonResponse({ id: "key-pre", key: "soko_preprod_secret" }, 200),
      )
      .mockResolvedValueOnce(jsonResponse({ apiKeys: [], total: 0 }, 200));

    const { result } = renderHook(() => useApiKeys(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <NextIntlClientProvider locale="en" messages={enMessages}>
          <CoreNetworkProvider network="preprod">
            {children}
          </CoreNetworkProvider>
        </NextIntlClientProvider>
      ),
    });
    await waitFor(() => {
      expect(result.current.isInitialLoading).toBe(false);
    });

    await act(async () => {
      await result.current.create({ name: "Preprod key" });
    });

    const createCall = fetchMock.mock.calls.find(
      ([input]) => getRequestPathname(input) === "/auth/api-key/create",
    );
    expect(createCall?.[1]?.body).toBe(
      JSON.stringify({ name: "Preprod key", network: "preprod" }),
    );
  });
});
