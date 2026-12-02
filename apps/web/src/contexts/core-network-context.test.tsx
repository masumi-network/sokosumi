import { renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isBrowserPreprod } from "@/lib/clients/browser-network";
import { CoreNetworkProvider, useCoreNetwork } from "./core-network-context";

function ReadNetwork() {
  return <span>{useCoreNetwork()}</span>;
}

describe("CoreNetworkProvider", () => {
  it("carries the resolved Network before any hydration effect", () => {
    expect(isBrowserPreprod()).toBe(false);
    expect(
      renderToString(
        <CoreNetworkProvider network="preprod">
          <ReadNetwork />
        </CoreNetworkProvider>,
      ),
    ).toBe("<span>preprod</span>");
  });

  it("defaults to Mainnet outside the authenticated frame", () => {
    const { result } = renderHook(useCoreNetwork);
    expect(result.current).toBe("mainnet");
  });
});
