import type { SokosumiNetwork } from "@sokosumi/core-client";
import { expectConsole } from "@sokosumi/utils/test-console";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Component, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkSync } from "@/app/components/core-network-hydrator.client";
import { NetworkSwitchPrompt } from "@/app/components/network-switch-prompt.client";
import { Toaster } from "@/components/ui/sonner";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  formatNetworkChoice,
  MAINNET,
  NETWORK_COOKIE_NAME,
  PREPROD,
} from "@/lib/network/network-choice";
import { resolveNetworkSwitchTarget } from "@/lib/network/network-switch-target";

const setNetworkActionMock = vi.fn();
const pushMock = vi.fn();
const replaceMock = vi.fn();
const refreshMock = vi.fn();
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
  useRouter: () => ({
    push: pushMock,
    replace: replaceMock,
    refresh: refreshMock,
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations:
    (ns: string) => (key: string, values?: Record<string, string>) =>
      values ? `${ns}.${key}:${JSON.stringify(values)}` : `${ns}.${key}`,
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light" }),
}));

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (...args: unknown[]) => setNetworkActionMock(...args),
}));

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";

function parseRedirectTarget(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("digest" in error)) {
    return null;
  }
  const digest = String((error as { digest?: unknown }).digest);
  if (!digest.startsWith("NEXT_REDIRECT;")) return null;
  return digest.split(";")[2] ?? null;
}

class RedirectBoundary extends Component<
  { onRedirect: (target: string) => void; children: ReactNode },
  { redirected: boolean }
> {
  state = { redirected: false };

  static getDerivedStateFromError(error: unknown) {
    if (parseRedirectTarget(error) !== null) {
      return { redirected: true };
    }
    throw error;
  }

  componentDidCatch(error: unknown) {
    const target = parseRedirectTarget(error);
    if (target !== null) {
      this.props.onRedirect(target);
    }
  }

  render() {
    return this.state.redirected ? null : this.props.children;
  }
}

function setLocation(pathWithQuery: string) {
  const url = new URL(pathWithQuery, window.location.origin);
  currentPathname = url.pathname;
  currentSearch = url.search.replace(/^\?/, "");
  window.history.replaceState({}, "", pathWithQuery);
}

function renderPrompt(
  network: SokosumiNetwork,
  onRedirect?: (target: string) => void,
) {
  const content = (
    <CoreNetworkProvider network={network}>
      <NetworkSwitchPrompt />
    </CoreNetworkProvider>
  );
  return render(
    <>
      <Toaster />
      {onRedirect ? (
        <RedirectBoundary onRedirect={onRedirect}>{content}</RedirectBoundary>
      ) : (
        content
      )}
    </>,
  );
}

describe("NetworkSwitchPrompt", () => {
  beforeEach(() => {
    setNetworkActionMock.mockReset();
    pushMock.mockReset();
    replaceMock.mockReset();
    refreshMock.mockReset();
    document.cookie = `${NETWORK_COOKIE_NAME}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    setLocation("/agents/agent-1/jobs/job-1");
  });

  afterEach(() => {
    act(() => {
      toast.dismiss();
    });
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
    expectConsole("error", /^Error: NEXT_REDIRECT/);
    const user = userEvent.setup();
    const navigations: string[] = [];
    setLocation("/agents/agent-1/jobs/job-1?tab=output&network=mainnet");
    setNetworkActionMock.mockImplementation(
      async (input: {
        network: SokosumiNetwork;
        returnTo?: string;
        preserveDetail?: boolean;
      }) => {
        const target = resolveNetworkSwitchTarget(
          input.returnTo,
          input.network,
          window.location.origin,
          input.preserveDetail === true,
        );
        throw Object.assign(new Error("NEXT_REDIRECT"), {
          digest: `NEXT_REDIRECT;replace;${target};307;`,
        });
      },
    );
    const { container } = renderPrompt(PREPROD, (target) => {
      navigations.push(target);
    });

    await user.click(
      screen.getByRole("button", {
        name: 'App.Network.LinkPrompt.confirm:{"network":"Mainnet"}',
      }),
    );

    await waitFor(() => {
      expect(navigations).toEqual(["/agents/agent-1/jobs/job-1?tab=output"]);
    });
    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: MAINNET,
      returnTo: "/agents/agent-1/jobs/job-1?tab=output&network=mainnet",
      preserveDetail: true,
    });
    expect(container.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
  });

  it("produces one load after confirm, no second prompt, and no competing reload from NetworkSync", async () => {
    expectConsole("error", /^Error: NEXT_REDIRECT/);
    const user = userEvent.setup();
    const reloadMock = vi.fn();
    const navigations: string[] = [];
    vi.stubGlobal("location", {
      ...window.location,
      pathname: "/agents/agent-1/jobs/job-1",
      search: "?network=preprod",
      hash: "",
      origin: window.location.origin,
      reload: reloadMock,
    });
    setLocation("/agents/agent-1/jobs/job-1?network=preprod");
    setNetworkActionMock.mockImplementation(
      async (input: {
        network: SokosumiNetwork;
        returnTo?: string;
        preserveDetail?: boolean;
      }) => {
        document.cookie = `${NETWORK_COOKIE_NAME}=${encodeURIComponent(formatNetworkChoice(WORKSPACE_A))}; Path=/`;
        const target = resolveNetworkSwitchTarget(
          input.returnTo,
          input.network,
          window.location.origin,
          input.preserveDetail === true,
        );
        throw Object.assign(new Error("NEXT_REDIRECT"), {
          digest: `NEXT_REDIRECT;replace;${target};307;`,
        });
      },
    );

    const { container, rerender } = render(
      <>
        <Toaster />
        <RedirectBoundary
          onRedirect={(target) => {
            navigations.push(target);
          }}
        >
          <CoreNetworkProvider network={MAINNET}>
            <NetworkSync receivedWorkspaceId={null} />
            <NetworkSwitchPrompt />
          </CoreNetworkProvider>
        </RedirectBoundary>
      </>,
    );

    await user.click(
      screen.getByRole("button", {
        name: 'App.Network.LinkPrompt.confirm:{"network":"Preprod"}',
      }),
    );

    await waitFor(() => {
      expect(navigations).toEqual(["/agents/agent-1/jobs/job-1"]);
    });

    // Server action redirect lands on the stripped URL with the updated server Network state.
    setLocation(navigations[0]);
    rerender(
      <>
        <Toaster />
        <CoreNetworkProvider network={PREPROD}>
          <NetworkSync receivedWorkspaceId={WORKSPACE_A} />
          <NetworkSwitchPrompt />
        </CoreNetworkProvider>
      </>,
    );

    expect(
      screen.queryByTestId("network-switch-prompt"),
    ).not.toBeInTheDocument();
    expect(navigations).toEqual(["/agents/agent-1/jobs/job-1"]);
    expect(pushMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
    expect(reloadMock).not.toHaveBeenCalled();
    expect(container.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
  });

  it("writes no cookie, removes network from the address, and shows one plain message when confirm is refused", async () => {
    const user = userEvent.setup();
    setLocation("/agents/agent-1?tab=overview&network=preprod");
    setNetworkActionMock.mockResolvedValue({
      ok: false,
      error: { code: CommonErrorCode.UNAUTHORIZED },
    });
    const { container } = renderPrompt(MAINNET);

    await user.click(
      screen.getByRole("button", {
        name: 'App.Network.LinkPrompt.confirm:{"network":"Preprod"}',
      }),
    );

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith("/agents/agent-1?tab=overview");
    });
    await waitFor(() => {
      expect(
        screen.getAllByText("App.Network.Notice.outageTitle"),
      ).toHaveLength(1);
    });
    expect(container.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
    expect(document.cookie).toBe("");
  });
});
