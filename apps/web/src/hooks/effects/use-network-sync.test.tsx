import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";
import { NETWORK_SYNC_STORAGE_KEY, useNetworkSync } from "./use-network-sync";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";

describe("useNetworkSync", () => {
  const reloadMock = vi.fn();

  beforeEach(() => {
    reloadMock.mockReset();
    document.cookie = "sokosumi_network=; path=/; max-age=0";
    vi.stubGlobal("location", {
      ...window.location,
      reload: reloadMock,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does nothing on Mainnet with no cookie across all sync events", () => {
    renderHook(() => useNetworkSync(null));

    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("popstate"));
    window.dispatchEvent(
      new StorageEvent("storage", { key: NETWORK_SYNC_STORAGE_KEY }),
    );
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
    window.dispatchEvent(
      new StorageEvent("storage", { key: NETWORK_SYNC_STORAGE_KEY }),
    );

    expect(reloadMock).not.toHaveBeenCalled();
  });

  it("reloads on pageshow (Back) when the cookie was cleared", () => {
    renderHook(() => useNetworkSync(WORKSPACE_A));

    window.dispatchEvent(new Event("pageshow"));

    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("reloads on focus when the cookie names a different Workspace", () => {
    document.cookie = `${serializedNetworkCookie(WORKSPACE_B)}; path=/`;
    renderHook(() => useNetworkSync(WORKSPACE_A));

    window.dispatchEvent(new Event("focus"));

    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("reloads on visibilitychange only when visible", () => {
    renderHook(() => useNetworkSync(WORKSPACE_A));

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

  it("reloads on storage event for the sync key and ignores unrelated keys", () => {
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
    renderHook(() => useNetworkSync(null));

    window.dispatchEvent(new StorageEvent("storage", { key: "other:key" }));
    expect(reloadMock).not.toHaveBeenCalled();

    window.dispatchEvent(
      new StorageEvent("storage", { key: NETWORK_SYNC_STORAGE_KEY }),
    );
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });
});
