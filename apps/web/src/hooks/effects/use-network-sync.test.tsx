import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readNetworkChoice } from "@/lib/network/network-choice";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";
import { useNetworkSync } from "./use-network-sync";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";

function clearNetworkCookie() {
  document.cookie = "sokosumi_network=; path=/; max-age=0";
}

function visibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    value: state,
    configurable: true,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function returnEvents() {
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("pageshow"));
  window.dispatchEvent(new Event("popstate"));
  visibility("visible");
}

describe("useNetworkSync", () => {
  const reloadMock = vi.fn();

  beforeEach(() => {
    reloadMock.mockReset();
    clearNetworkCookie();
    visibility("visible");
    vi.stubGlobal("location", { ...window.location, reload: reloadMock });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps an unchanged Mainnet choice without requests, writes or storage access", () => {
    const fetch = vi.fn();
    const storage = vi.fn(() => {
      throw new Error("storage is outside Network synchronization");
    });
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(storage);
    vi.spyOn(window, "localStorage", "get").mockImplementation(storage);
    const cookieWrite = vi.spyOn(document, "cookie", "set");
    renderHook(() => useNetworkSync(null));
    returnEvents();
    expect(reloadMock).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(cookieWrite).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
  });

  it.each([
    "",
    "sokosumi_network=",
    "sokosumi_network=%",
    "sokosumi_network=unknown",
    `sokosumi_network=preprod:${WORKSPACE_A}`,
    serializedNetworkCookie(WORKSPACE_A),
    `sokosumi_network=${encodeURIComponent(encodeURIComponent(`preprod:${WORKSPACE_A}`))}`,
    serializedNetworkCookie(WORKSPACE_B),
  ])("agrees with the choice the server received from %j", (header) => {
    if (header) document.cookie = `${header}; path=/`;
    const received = readNetworkChoice(header)?.workspaceId ?? null;
    renderHook(() => useNetworkSync(received));
    returnEvents();
    expect(reloadMock).not.toHaveBeenCalled();
  });

  it("compares the received choice on mount and agrees on the next document", () => {
    const first = renderHook(() => useNetworkSync(WORKSPACE_A));
    expect(reloadMock).toHaveBeenCalled();
    reloadMock.mockClear();
    returnEvents();
    expect(reloadMock).not.toHaveBeenCalled();
    first.unmount();
    renderHook(() =>
      useNetworkSync(readNetworkChoice(document.cookie)?.workspaceId ?? null),
    );
    returnEvents();
    expect(reloadMock).not.toHaveBeenCalled();
  });

  it.each(["focus", "pageshow", "popstate", "visibilitychange"])(
    "compares the received choice on %s",
    (event) => {
      document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
      renderHook(() => useNetworkSync(WORKSPACE_A));
      expect(reloadMock).not.toHaveBeenCalled();
      clearNetworkCookie();
      if (event === "visibilitychange") {
        visibility("hidden");
        expect(reloadMock).not.toHaveBeenCalled();
        visibility("visible");
      } else window.dispatchEvent(new Event(event));
      expect(reloadMock).toHaveBeenCalled();
    },
  );

  it.each(["visibility", "blur"])(
    "retries after Stay on a later %s departure and return",
    (departure) => {
      document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
      renderHook(() => useNetworkSync(WORKSPACE_A));
      reloadMock.mockImplementation(() => {
        // Closing the native prompt may focus the surviving document.
        window.dispatchEvent(new Event("focus"));
      });
      clearNetworkCookie();
      window.dispatchEvent(new Event("focus"));
      expect(reloadMock).toHaveBeenCalled();
      reloadMock.mockClear();
      returnEvents();
      expect(reloadMock).not.toHaveBeenCalled();
      if (departure === "visibility") visibility("hidden");
      else window.dispatchEvent(new Event("blur"));
      returnEvents();
      expect(reloadMock).toHaveBeenCalled();
      reloadMock.mockClear();
      returnEvents();
      expect(reloadMock).not.toHaveBeenCalled();
    },
  );

  it("retries a new cookie choice after Stay in the same document", () => {
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
    renderHook(() => useNetworkSync(WORKSPACE_A));
    clearNetworkCookie();
    returnEvents();
    expect(reloadMock).toHaveBeenCalled();
    reloadMock.mockClear();
    document.cookie = `${serializedNetworkCookie(WORKSPACE_B)}; path=/`;
    returnEvents();
    expect(reloadMock).toHaveBeenCalled();
    reloadMock.mockClear();
    returnEvents();
    expect(reloadMock).not.toHaveBeenCalled();
  });
});
