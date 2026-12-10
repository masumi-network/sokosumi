import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";
import { useNetworkSync } from "./use-network-sync";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";

function clearNetworkCookie() {
  document.cookie = "sokosumi_network=; path=/; max-age=0";
}

describe("useNetworkSync", () => {
  const reloadMock = vi.fn();

  beforeEach(() => {
    reloadMock.mockReset();
    clearNetworkCookie();
    sessionStorage.clear();
    vi.stubGlobal("location", {
      ...window.location,
      reload: reloadMock,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does nothing on Mainnet with no cookie on mount or across sync events", () => {
    renderHook(() => useNetworkSync(null));

    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("popstate"));
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));

    expect(reloadMock).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain("sokosumi_network=");
  });

  it("does nothing on Preprod while the cookie still names the hydrated Workspace", () => {
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
    renderHook(() => useNetworkSync(WORKSPACE_A));

    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("popstate"));

    expect(reloadMock).not.toHaveBeenCalled();
  });

  it("reloads once on mount when the cookie already disagrees before hydration", () => {
    renderHook(() => useNetworkSync(WORKSPACE_A));

    expect(reloadMock).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("prevents a reload loop across remounts when a mismatch persists, and clears once agreed", () => {
    const first = renderHook(() => useNetworkSync(WORKSPACE_A));
    expect(reloadMock).toHaveBeenCalledTimes(1);
    first.unmount();

    // Simulated reload where server still renders WORKSPACE_A while cookie is cleared.
    const second = renderHook(() => useNetworkSync(WORKSPACE_A));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    expect(reloadMock).toHaveBeenCalledTimes(1);
    second.unmount();

    // Once hydrated state agrees with the cookie, the guard clears for future switches.
    const agreed = renderHook(() => useNetworkSync(null));
    expect(reloadMock).toHaveBeenCalledTimes(1);
    agreed.unmount();

    renderHook(() => useNetworkSync(WORKSPACE_A));
    expect(reloadMock).toHaveBeenCalledTimes(2);
  });

  it("reloads on pageshow (Back) when the cookie clears after mount", () => {
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
    renderHook(() => useNetworkSync(WORKSPACE_A));
    expect(reloadMock).not.toHaveBeenCalled();

    clearNetworkCookie();
    window.dispatchEvent(new Event("pageshow"));

    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("reloads on focus when the cookie changes to another Workspace after mount", () => {
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
    renderHook(() => useNetworkSync(WORKSPACE_A));
    expect(reloadMock).not.toHaveBeenCalled();

    document.cookie = `${serializedNetworkCookie(WORKSPACE_B)}; path=/`;
    window.dispatchEvent(new Event("focus"));

    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("reloads on visibilitychange only when visible", () => {
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
    renderHook(() => useNetworkSync(WORKSPACE_A));

    clearNetworkCookie();
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reloadMock).not.toHaveBeenCalled();

    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });
});
