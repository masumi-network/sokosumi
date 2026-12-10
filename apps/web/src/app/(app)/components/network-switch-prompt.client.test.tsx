import type { SokosumiNetwork } from "@sokosumi/core-client";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkSync } from "@/app/components/core-network-hydrator.client";
import { NetworkSwitchPrompt } from "@/app/components/network-switch-prompt.client";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  formatNetworkChoice,
  MAINNET,
  NETWORK_COOKIE_NAME,
  PREPROD,
} from "@/lib/network/network-choice";
import { stripNetworkQuery } from "@/lib/network/network-switch-target";

const setNetworkActionMock = vi.fn();
const replaceMock = vi.fn();
const toastErrorMock = vi.fn();
let currentPathname = "/agents/agent-1/jobs/job-1";
let currentSearch = "";

vi.mock("next/navigation", () => ({
  unstable_rethrow: (error: unknown) => {
    if (
      typeof error === "object" &&
      error !== null &&
      "digest" in error &&
      String((error as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT")
    ) {
      throw error;
    }
  },
  usePathname: () => currentPathname,
  useSearchParams: () => new URLSearchParams(currentSearch),
  useRouter: () => ({ replace: replaceMock }),
}));

vi.mock("next-intl", () => ({
  useTranslations:
    (ns: string) => (key: string, values?: Record<string, string>) =>
      values ? `${ns}.${key}:${JSON.stringify(values)}` : `${ns}.${key}`,
}));

vi.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => toastErrorMock(...args) },
}));

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (...args: unknown[]) => setNetworkActionMock(...args),
}));

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";

function setLocation(pathWithQuery: string) {
  const url = new URL(pathWithQuery, window.location.origin);
  currentPathname = url.pathname;
  currentSearch = url.search.replace(/^\?/, "");
  window.history.replaceState({}, "", pathWithQuery);
}

function renderPrompt(network: SokosumiNetwork) {
  return render(
    <CoreNetworkProvider network={network}>
      <NetworkSwitchPrompt />
    </CoreNetworkProvider>,
  );
}

describe("NetworkSwitchPrompt", () => {
  beforeEach(() => {
    setNetworkActionMock.mockReset();
    replaceMock.mockReset();
    toastErrorMock.mockReset();
    document.cookie = `${NETWORK_COOKIE_NAME}=; Path=/; Max-Age=0`;
    setLocation("/agents/agent-1/jobs/job-1");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders nothing and triggers no action on a clean link", () => {
    renderPrompt(MAINNET);

    expect(
      screen.queryByTestId("network-switch-prompt"),
    ).not.toBeInTheDocument();
    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });

  it.each<[string, SokosumiNetwork, string]>([
    ["same network on Mainnet", MAINNET, "/agents/a1?network=mainnet"],
    ["same network on Preprod", PREPROD, "/agents/a1?network=preprod"],
    ["unknown network value", MAINNET, "/agents/a1?network=staging"],
    ["Mainnet-only billing path", PREPROD, "/billing?network=mainnet"],
    ["Mainnet-only seo path", MAINNET, "/seo?network=preprod"],
    ["Mainnet-only studio path", MAINNET, "/studio?network=preprod"],
    ["Mainnet-only competitors path", MAINNET, "/competitors?network=preprod"],
    [
      "Workspace-scoped contacts link",
      MAINNET,
      "/contacts?contact=c1&workspace=ws-1&network=preprod",
    ],
  ])("renders no prompt for %s", (_label, network, path) => {
    setLocation(path);
    renderPrompt(network);

    expect(
      screen.queryByTestId("network-switch-prompt"),
    ).not.toBeInTheDocument();
    expect(setNetworkActionMock).not.toHaveBeenCalled();
  });

  it("prompts on ?network=preprod while on Mainnet without auto-switching, and cancel changes nothing", async () => {
    const user = userEvent.setup();
    setLocation("/agents/agent-1?network=preprod");
    renderPrompt(MAINNET);

    expect(screen.getByTestId("network-switch-prompt")).toBeInTheDocument();
    expect(setNetworkActionMock).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "App.Network.LinkPrompt.cancel" }),
    );

    expect(
      screen.queryByTestId("network-switch-prompt"),
    ).not.toBeInTheDocument();
    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });

  it("prompts on ?network=mainnet while on Preprod and confirms with preserveDetail", async () => {
    const user = userEvent.setup();
    setLocation("/agents/agent-1/jobs/job-1?tab=output&network=mainnet");
    setNetworkActionMock.mockResolvedValue(undefined);
    renderPrompt(PREPROD);

    await user.click(
      screen.getByRole("button", {
        name: 'App.Network.LinkPrompt.confirm:{"network":"Mainnet"}',
      }),
    );

    await waitFor(() => {
      expect(setNetworkActionMock).toHaveBeenCalledTimes(1);
    });
    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: MAINNET,
      returnTo: "/agents/agent-1/jobs/job-1?tab=output&network=mainnet",
      preserveDetail: true,
    });
  });

  it("produces one load after confirm, no second prompt, and no competing reload from NetworkSync", async () => {
    const user = userEvent.setup();
    const reloadMock = vi.fn();
    vi.stubGlobal("location", {
      ...window.location,
      pathname: "/agents/agent-1/jobs/job-1",
      search: "?network=preprod",
      hash: "",
      origin: window.location.origin,
      reload: reloadMock,
    });
    setLocation("/agents/agent-1/jobs/job-1?network=preprod");
    setNetworkActionMock.mockImplementation(async () => {
      document.cookie = `${NETWORK_COOKIE_NAME}=${encodeURIComponent(formatNetworkChoice(WORKSPACE_A))}; Path=/`;
      return undefined;
    });

    const { rerender } = render(
      <CoreNetworkProvider network={MAINNET}>
        <NetworkSync receivedWorkspaceId={null} />
        <NetworkSwitchPrompt />
      </CoreNetworkProvider>,
    );

    await user.click(
      screen.getByRole("button", {
        name: 'App.Network.LinkPrompt.confirm:{"network":"Preprod"}',
      }),
    );

    await waitFor(() => {
      expect(setNetworkActionMock).toHaveBeenCalledTimes(1);
    });

    // Server action redirect lands on the stripped URL with the updated server Network state.
    const landed = stripNetworkQuery(
      "/agents/agent-1/jobs/job-1?network=preprod",
      window.location.origin,
    );
    setLocation(landed);
    rerender(
      <CoreNetworkProvider network={PREPROD}>
        <NetworkSync receivedWorkspaceId={WORKSPACE_A} />
        <NetworkSwitchPrompt />
      </CoreNetworkProvider>,
    );

    expect(
      screen.queryByTestId("network-switch-prompt"),
    ).not.toBeInTheDocument();
    expect(reloadMock).not.toHaveBeenCalled();
    expect(setNetworkActionMock).toHaveBeenCalledTimes(1);
  });

  it("writes no cookie, removes network from the address, and shows one plain message when confirm is refused", async () => {
    const user = userEvent.setup();
    setLocation("/agents/agent-1?tab=overview&network=preprod");
    setNetworkActionMock.mockResolvedValue({
      ok: false,
      error: { code: CommonErrorCode.UNAUTHORIZED },
    });
    renderPrompt(MAINNET);

    await user.click(
      screen.getByRole("button", {
        name: 'App.Network.LinkPrompt.confirm:{"network":"Preprod"}',
      }),
    );

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith("/agents/agent-1?tab=overview");
    });
    expect(toastErrorMock).toHaveBeenCalledWith(
      "App.Network.Notice.outageTitle",
    );
    expect(document.cookie).toBe("");
  });
});
