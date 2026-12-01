import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  isBrowserPreprod,
  setHydratedPreprodWorkspaceId,
} from "@/lib/clients/browser-network";
import { useCoreNetworkHydration } from "./use-core-network-hydration";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";

describe("useCoreNetworkHydration", () => {
  afterEach(() => {
    setHydratedPreprodWorkspaceId(null);
    document.cookie = "sokosumi_network=; path=/; max-age=0";
  });

  it("hands the server's Workspace to the browser client before paint", () => {
    document.cookie = `sokosumi_network=preprod:${WORKSPACE_A}; path=/`;
    expect(isBrowserPreprod()).toBe(false);

    renderHook(() => useCoreNetworkHydration(WORKSPACE_A));

    expect(isBrowserPreprod()).toBe(true);
  });

  it("follows a changed Workspace and goes back to Mainnet on unmount", () => {
    document.cookie = `sokosumi_network=preprod:${WORKSPACE_B}; path=/`;
    const { rerender, unmount } = renderHook(
      ({ id }) => useCoreNetworkHydration(id),
      { initialProps: { id: WORKSPACE_A } },
    );
    expect(isBrowserPreprod()).toBe(false);

    rerender({ id: WORKSPACE_B });
    expect(isBrowserPreprod()).toBe(true);

    unmount();
    expect(isBrowserPreprod()).toBe(false);
  });
});
