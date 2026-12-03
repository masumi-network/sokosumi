import { err, ok } from "neverthrow";
import { describe, expect, it, vi } from "vitest";

const getRenderSessionResultMock = vi.fn();
vi.mock("./auth.server", () => ({
  getRenderSessionResult: () => getRenderSessionResultMock(),
  getSessionResult: vi.fn(),
}));

import {
  coreSessionUnavailableJson,
  coreSessionUnavailableText,
  type RouteSessionUnavailable,
  readRenderRouteSession,
} from "./route-session";

describe("readRenderRouteSession", () => {
  it("reads a session as authenticated", async () => {
    const session = { user: { id: "user-1" }, session: {} };
    getRenderSessionResultMock.mockResolvedValueOnce(ok(session));

    await expect(readRenderRouteSession()).resolves.toEqual({
      status: "authenticated",
      session,
    });
  });

  it("reads no session as signed out", async () => {
    getRenderSessionResultMock.mockResolvedValueOnce(ok(null));

    await expect(readRenderRouteSession()).resolves.toEqual({
      status: "signedOut",
    });
  });

  it("reads a Core outage as unavailable, not signed out", async () => {
    getRenderSessionResultMock.mockResolvedValueOnce(
      err({ path: "/auth/get-session", reason: "timeout" }),
    );

    await expect(readRenderRouteSession()).resolves.toMatchObject({
      status: "unavailable",
      reason: "timeout",
    });
  });
});

function unavailable(
  overrides?: Partial<RouteSessionUnavailable>,
): RouteSessionUnavailable {
  return { status: "unavailable", reason: "timeout", ...overrides };
}

describe("coreSessionUnavailableJson", () => {
  it("asks for a retry when Core never answered", async () => {
    const response = coreSessionUnavailableJson(
      "Rooms unavailable",
      unavailable(),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(await response.json()).toEqual({
      error: "Rooms unavailable",
      reason: "timeout",
    });
  });

  it.each([403, 404])(
    "answers 502 for a Core %i, which no retry clears",
    async (httpStatus) => {
      // A trusted-origin check, a WAF rule on the web-to-Core hop, or a route
      // that is gone. Telling the browser to come back in a second would have
      // it hammer a misconfiguration until someone notices.
      const response = coreSessionUnavailableJson(
        "Rooms unavailable",
        unavailable({ reason: "http", httpStatus }),
      );

      expect(response.status).toBe(502);
      expect(response.headers.get("Retry-After")).toBeNull();
    },
  );

  it("still asks for a retry on a Core 500", async () => {
    const response = coreSessionUnavailableJson(
      "Rooms unavailable",
      unavailable({ reason: "http", httpStatus: 500 }),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
  });
});

describe("coreSessionUnavailableText", () => {
  it("asks for a retry when Core never answered", async () => {
    const response = coreSessionUnavailableText(unavailable());

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(await response.text()).toBe("Service Unavailable: timeout");
  });

  it("answers 502 for a Core 403, which no retry clears", async () => {
    const response = coreSessionUnavailableText(
      unavailable({ reason: "http", httpStatus: 403 }),
    );

    expect(response.status).toBe(502);
    expect(response.headers.get("Retry-After")).toBeNull();
    expect(await response.text()).toBe("Bad Gateway: http");
  });
});
