import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import deMessages from "../../../messages/de.json";
import enMessages from "../../../messages/en.json";
import esMessages from "../../../messages/es.json";
import {
  getNetworkAuthErrorMessageKey,
  NETWORK_AUTH_ERROR_SPECS,
} from "./network-auth-error";

describe("getNetworkAuthErrorMessageKey", () => {
  it("maps the three code-less Network refusals when status and kind match", () => {
    expect(
      getNetworkAuthErrorMessageKey({
        kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
        message: "Preprod is switched off",
        status: 403,
      }),
    ).toBe("Messages.preprodOff");

    expect(
      getNetworkAuthErrorMessageKey({
        kind: CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
        status: 403,
      }),
    ).toBe("Messages.preprodAccessRequired");

    expect(
      getNetworkAuthErrorMessageKey({
        kind: CORE_API_ERROR_KINDS.NETWORK_UNKNOWN,
        message: "X-Sokosumi-Network must be one of mainnet, preprod",
        status: 400,
      }),
    ).toBe("Messages.networkUnknown");
  });

  it("returns null when status does not match the refusal kind", () => {
    expect(
      getNetworkAuthErrorMessageKey({
        kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
        status: 400,
      }),
    ).toBeNull();
    expect(
      getNetworkAuthErrorMessageKey({
        kind: CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
        status: 401,
      }),
    ).toBeNull();
    expect(
      getNetworkAuthErrorMessageKey({
        kind: CORE_API_ERROR_KINDS.NETWORK_UNKNOWN,
        status: 403,
      }),
    ).toBeNull();
  });

  it("preserves Better Auth coded errors even when kind is also present", () => {
    expect(
      getNetworkAuthErrorMessageKey({
        code: "UNAUTHORIZED_SESSION",
        kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
        status: 403,
      }),
    ).toBeNull();
  });

  it("returns null for unknown kinds, null, arrays, and primitives", () => {
    expect(
      getNetworkAuthErrorMessageKey({
        kind: CORE_API_ERROR_KINDS.MAINNET_ONLY_FEATURE,
        status: 422,
      }),
    ).toBeNull();
    expect(
      getNetworkAuthErrorMessageKey({
        kind: "unknown_kind",
        status: 403,
      }),
    ).toBeNull();
    expect(getNetworkAuthErrorMessageKey(null)).toBeNull();
    expect(getNetworkAuthErrorMessageKey(undefined)).toBeNull();
    expect(getNetworkAuthErrorMessageKey("preprod_off")).toBeNull();
    expect(getNetworkAuthErrorMessageKey(403)).toBeNull();
    expect(getNetworkAuthErrorMessageKey([])).toBeNull();
    expect(getNetworkAuthErrorMessageKey({})).toBeNull();
  });

  it("has all mapped keys present and translated in en, de, and es catalogs", () => {
    expect(NETWORK_AUTH_ERROR_SPECS.map((spec) => spec.kind)).toEqual([
      CORE_API_ERROR_KINDS.PREPROD_OFF,
      CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
      CORE_API_ERROR_KINDS.NETWORK_UNKNOWN,
    ]);

    const catalogs = [
      enMessages.App.Account.ApiKeys.Messages,
      deMessages.App.Account.ApiKeys.Messages,
      esMessages.App.Account.ApiKeys.Messages,
    ] as const;

    for (const spec of NETWORK_AUTH_ERROR_SPECS) {
      const leafKey = spec.messageKey.replace(
        "Messages.",
        "",
      ) as keyof typeof enMessages.App.Account.ApiKeys.Messages;
      for (const catalog of catalogs) {
        expect(typeof catalog[leafKey]).toBe("string");
        expect(catalog[leafKey].length).toBeGreaterThan(0);
      }
      expect(deMessages.App.Account.ApiKeys.Messages[leafKey]).not.toBe(
        enMessages.App.Account.ApiKeys.Messages[leafKey],
      );
      expect(esMessages.App.Account.ApiKeys.Messages[leafKey]).not.toBe(
        enMessages.App.Account.ApiKeys.Messages[leafKey],
      );
    }
  });
});

describe("real authClient Network refusal parsing", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("preserves kind on code-less 403/400 JSON bodies across apiKey methods", async () => {
    let activeHandler:
      | ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>)
      | null = null;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (!activeHandler) {
        throw new Error("Unexpected fetch before test case setup");
      }
      return activeHandler(input, init);
    });

    const { authClient } = await import("@/lib/auth/auth.client");

    const cases = [
      {
        status: 403,
        body: {
          kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
          message: "Preprod is switched off",
        },
        expectedKey: "Messages.preprodOff",
        invoke: () => authClient.apiKey.create({ name: "Key 1" }),
        expectedMethod: "POST",
        expectedPath: "/auth/api-key/create",
        expectedBody: JSON.stringify({ name: "Key 1" }),
      },
      {
        status: 403,
        body: {
          kind: CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
          message: "You have no Preprod access",
        },
        expectedKey: "Messages.preprodAccessRequired",
        invoke: () =>
          authClient.apiKey.update({ keyId: "key-1", enabled: false }),
        expectedMethod: "POST",
        expectedPath: "/auth/api-key/update",
        expectedBody: JSON.stringify({ keyId: "key-1", enabled: false }),
      },
      {
        status: 400,
        body: {
          kind: CORE_API_ERROR_KINDS.NETWORK_UNKNOWN,
          message: "X-Sokosumi-Network must be one of mainnet, preprod",
        },
        expectedKey: "Messages.networkUnknown",
        invoke: () => authClient.apiKey.delete({ keyId: "key-1" }),
        expectedMethod: "POST",
        expectedPath: "/auth/api-key/delete",
        expectedBody: JSON.stringify({ keyId: "key-1" }),
      },
      {
        status: 403,
        body: {
          kind: CORE_API_ERROR_KINDS.PREPROD_OFF,
          message: "Preprod is switched off",
        },
        expectedKey: "Messages.preprodOff",
        invoke: () => authClient.apiKey.list(),
        expectedMethod: "GET",
        expectedPath: "/auth/api-key/list",
        expectedBody: null,
      },
    ] as const;

    for (const testCase of cases) {
      let matchedRequest = false;
      activeHandler = async (input, init) => {
        const requestUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const pathname = new URL(requestUrl).pathname;
        if (
          pathname === testCase.expectedPath &&
          init?.method === testCase.expectedMethod &&
          init?.credentials === "include" &&
          init?.body === testCase.expectedBody
        ) {
          matchedRequest = true;
          return new Response(JSON.stringify(testCase.body), {
            status: testCase.status,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(
          `Unexpected request: ${init?.method ?? "GET"} ${pathname}`,
        );
      };

      const result = await testCase.invoke();

      expect(matchedRequest).toBe(true);
      expect(result.data).toBeNull();
      expect(result.error).toMatchObject({
        kind: testCase.body.kind,
        status: testCase.status,
      });
      expect(getNetworkAuthErrorMessageKey(result.error)).toBe(
        testCase.expectedKey,
      );
    }
  });

  it("leaves coded errors, ordinary 403/400, non-JSON, and Mainnet success unchanged", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { authClient } = await import("@/lib/auth/auth.client");

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "INVALID_API_KEY",
          message: "Invalid API key",
        }),
        {
          status: 400,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const coded = await authClient.apiKey.create({ name: "Key" });
    expect(coded.error?.message).toBe("Invalid API key");
    expect(coded.error?.code).toBe("INVALID_API_KEY");
    expect(getNetworkAuthErrorMessageKey(coded.error)).toBeNull();

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Forbidden" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    const ordinary403 = await authClient.apiKey.create({ name: "Key" });
    expect(ordinary403.error?.message).toBe("Forbidden");
    expect(getNetworkAuthErrorMessageKey(ordinary403.error)).toBeNull();

    fetchMock.mockResolvedValueOnce(
      new Response("Bad Gateway", {
        status: 502,
        headers: { "content-type": "text/plain" },
      }),
    );
    const nonJson = await authClient.apiKey.list();
    expect(nonJson.data).toBeNull();
    expect(getNetworkAuthErrorMessageKey(nonJson.error)).toBeNull();

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "key-1", key: "secret-123" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const success = await authClient.apiKey.create({ name: "Mainnet key" });
    expect(success.error).toBeNull();
    expect(success.data).toMatchObject({ id: "key-1", key: "secret-123" });
  });
});
