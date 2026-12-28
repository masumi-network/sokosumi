import type { SokosumiNetwork } from "@sokosumi/core-client";
import { expectConsole } from "@sokosumi/utils/test-console";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { Component, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetworkNotFoundOffer } from "@/components/network/network-not-found-offer.client";
import { Toaster } from "@/components/ui/sonner";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import {
  formatNetworkChoice,
  MAINNET,
  NETWORK_COOKIE_NAME,
  PREPROD,
} from "@/lib/network/network-choice";
import { resolveNetworkSwitchTarget } from "@/lib/network/network-switch-target";
import enMessages from "../../../messages/en.json";

const setNetworkActionMock = vi.fn();
const pushMock = vi.fn();
const replaceMock = vi.fn();
const refreshMock = vi.fn();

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
  useRouter: () => ({
    push: pushMock,
    replace: replaceMock,
    refresh: refreshMock,
  }),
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

function renderOffer(
  props: {
    kind: "agent" | "job";
    network: SokosumiNetwork;
    heading?: "h1" | "h2";
  },
  onRedirect?: (target: string) => void,
) {
  const offer = <NetworkNotFoundOffer {...props} />;
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <Toaster />
      {onRedirect ? (
        <RedirectBoundary onRedirect={onRedirect}>{offer}</RedirectBoundary>
      ) : (
        offer
      )}
    </NextIntlClientProvider>,
  );
}

describe("NetworkNotFoundOffer", () => {
  beforeEach(() => {
    setNetworkActionMock.mockReset();
    pushMock.mockReset();
    replaceMock.mockReset();
    refreshMock.mockReset();
    document.cookie = `${NETWORK_COOKIE_NAME}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    window.history.replaceState({}, "", "/agents/agent-1");
  });

  afterEach(() => {
    act(() => {
      toast.dismiss();
    });
    vi.unstubAllGlobals();
  });

  it("offers Preprod for a missing Agent on Mainnet and switches with preserveDetail in one navigation", async () => {
    expectConsole("error", /^Error: NEXT_REDIRECT/);
    const user = userEvent.setup();
    const reloadMock = vi.fn();
    const navigations: string[] = [];
    vi.stubGlobal("location", {
      ...window.location,
      pathname: "/agents/agent-1",
      search: "",
      hash: "",
      origin: window.location.origin,
      reload: reloadMock,
    });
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

    const { container } = renderOffer(
      { kind: "agent", network: MAINNET, heading: "h1" },
      (target) => navigations.push(target),
    );

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Agent not available on Mainnet",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "This agent is not available on Mainnet. You can switch to Preprod to check there.",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open on Preprod" }));

    await waitFor(() => {
      expect(navigations).toEqual(["/agents/agent-1"]);
    });
    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: PREPROD,
      returnTo: "/agents/agent-1",
      preserveDetail: true,
    });
    expect(pushMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
    expect(reloadMock).not.toHaveBeenCalled();
    expect(container.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
  });

  it("offers Mainnet for a missing Job on Preprod and preserves the detail path", async () => {
    expectConsole("error", /^Error: NEXT_REDIRECT/);
    const user = userEvent.setup();
    const navigations: string[] = [];
    window.history.replaceState(
      {},
      "",
      "/agents/agent-1/jobs/job-1?tab=output",
    );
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

    const { container } = renderOffer(
      { kind: "job", network: PREPROD },
      (target) => navigations.push(target),
    );

    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "Job not available on Preprod",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "This job is not available on Preprod. You can switch to Mainnet to check there.",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open on Mainnet" }));

    await waitFor(() => {
      expect(navigations).toEqual(["/agents/agent-1/jobs/job-1?tab=output"]);
    });
    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: MAINNET,
      returnTo: "/agents/agent-1/jobs/job-1?tab=output",
      preserveDetail: true,
    });
    expect(refreshMock).not.toHaveBeenCalled();
    expect(container.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
  });

  it("shows one visible error toast via Toaster and strips ?network= when switch is refused", async () => {
    const user = userEvent.setup();
    window.history.replaceState(
      {},
      "",
      "/agents/agent-1?tab=overview&network=preprod",
    );
    setNetworkActionMock.mockResolvedValue({
      ok: false,
      error: { code: CommonErrorCode.UNAUTHORIZED },
    });

    const { container } = renderOffer({ kind: "agent", network: MAINNET });

    await user.click(screen.getByRole("button", { name: "Open on Preprod" }));

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith("/agents/agent-1?tab=overview");
    });
    await waitFor(() => {
      expect(screen.getAllByText("Preprod is unavailable")).toHaveLength(1);
    });
    expect(container.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
    expect(refreshMock).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });

  it("shows one visible error toast without calling router.replace on refusal when URL has no network param", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/agents/agent-1/jobs/job-1");
    setNetworkActionMock.mockResolvedValue({
      ok: false,
      error: { code: CommonErrorCode.UNAUTHORIZED },
    });

    const { container } = renderOffer({ kind: "job", network: MAINNET });

    await user.click(screen.getByRole("button", { name: "Open on Preprod" }));

    await waitFor(() => {
      expect(screen.getAllByText("Preprod is unavailable")).toHaveLength(1);
    });
    expect(container.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
    expect(replaceMock).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });
});
