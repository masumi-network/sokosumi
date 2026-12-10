import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveNetworkSwitchTarget } from "@/lib/network/network-switch-target";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";

const setNetworkActionMock = vi.fn();
const toastInfoMock = vi.fn();
const toastErrorMock = vi.fn();

vi.mock("@/lib/actions/network/set-network-action", () => ({
  setNetworkAction: (...args: unknown[]) => setNetworkActionMock(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    info: (...args: unknown[]) => toastInfoMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";

function clearNetworkCookie() {
  document.cookie = "sokosumi_network=; path=/; max-age=0";
}

describe("PreprodStatusGate", () => {
  const reloadMock = vi.fn();

  beforeEach(() => {
    setNetworkActionMock.mockReset();
    toastInfoMock.mockReset();
    toastErrorMock.mockReset();
    reloadMock.mockReset();
    document.documentElement.removeAttribute("data-preprod-reset-attempted");
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;
    vi.stubGlobal("location", {
      ...window.location,
      reload: reloadMock,
      pathname: "/agents/a/jobs/b",
      search: "?tab=output",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("announces the outage card with a heading and buttons without clearing the cookie", async () => {
    setNetworkActionMock.mockResolvedValue(undefined);
    const user = userEvent.setup();
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodStatusGate status="unavailable" />);

    const alert = screen.getByRole("alert");
    expect(alert).toBe(screen.getByTestId("preprod-outage-banner"));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "App.Network.Notice.outageTitle",
    );
    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(document.cookie).toContain("sokosumi_network=");

    await user.click(
      screen.getByRole("button", { name: "App.Network.Notice.retry" }),
    );
    expect(reloadMock).toHaveBeenCalled();
    expect(setNetworkActionMock).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "App.Network.Strip.switchToMainnet" }),
    );
    await waitFor(() => {
      expect(setNetworkActionMock).toHaveBeenCalledWith({
        network: "mainnet",
        returnTo: expect.any(String),
      });
    });
  });

  it("renders a visible stale fallback and announces the switch notice only after the reset clears the cookie", async () => {
    const deferred = Promise.withResolvers<undefined>();
    setNetworkActionMock.mockImplementation(() => deferred.promise);
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodStatusGate status="stale" />);

    expect(screen.getByRole("status")).toBe(
      screen.getByTestId("preprod-stale-fallback"),
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "App.Network.Notice.outageTitle",
    );
    expect(
      screen.getByRole("button", { name: "App.Network.Strip.switchToMainnet" }),
    ).toBeVisible();
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: "mainnet",
      returnTo: "/agents/a/jobs/b?tab=output",
      preserveDetail: true,
    });

    await act(async () => {
      clearNetworkCookie();
      deferred.reject(
        Object.assign(new Error("NEXT_REDIRECT"), {
          digest: "NEXT_REDIRECT;replace;/;307;",
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(toastInfoMock).toHaveBeenCalledWith(
        "App.Network.Notice.unavailable",
      );
    });
  });

  it("keeps the fallback with a retry button and omits the notice when stale reset fails", async () => {
    setNetworkActionMock.mockRejectedValueOnce(new Error("network down"));
    const user = userEvent.setup();
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodStatusGate status="stale" />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBe(
        screen.getByTestId("preprod-stale-fallback"),
      );
    });
    expect(toastInfoMock).not.toHaveBeenCalled();

    setNetworkActionMock.mockClear();
    const deferred = Promise.withResolvers<undefined>();
    setNetworkActionMock.mockImplementationOnce(() => deferred.promise);
    await user.tab();
    expect(
      screen.getByRole("button", { name: "App.Network.Strip.switchToMainnet" }),
    ).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(setNetworkActionMock).toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("preprod-stale-fallback")).toBeVisible();
    await act(async () => {
      clearNetworkCookie();
      deferred.resolve(undefined);
    });
    expect(toastInfoMock).toHaveBeenCalledWith(
      "App.Network.Notice.unavailable",
    );
  });

  it("keeps the fallback and omits the notice if the reset resolves without clearing the cookie", async () => {
    setNetworkActionMock.mockResolvedValue(undefined);
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodStatusGate status="stale" />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBe(
        screen.getByTestId("preprod-stale-fallback"),
      );
    });
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(document.cookie).toContain("sokosumi_network=");
  });

  it("resets billing to Mainnet preserving its query through resolveNetworkSwitchTarget and announces once after cookie clears", async () => {
    vi.stubGlobal("location", {
      ...window.location,
      reload: reloadMock,
      pathname: "/billing",
      search: "?tab=credits&organizationId=org-1",
    });
    const deferred = Promise.withResolvers<undefined>();
    setNetworkActionMock.mockImplementation(() => deferred.promise);
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodStatusGate status="billing" />);

    expect(screen.getByRole("status")).toBe(
      screen.getByTestId("preprod-billing-fallback"),
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "App.Network.MainnetOnly.title",
    );
    expect(
      screen.getByRole("button", {
        name: "App.Network.MainnetOnly.openMainnetBilling",
      }),
    ).toBeVisible();
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: "mainnet",
      returnTo: "/billing?tab=credits&organizationId=org-1",
      preserveDetail: true,
    });

    const call = setNetworkActionMock.mock.calls[0]?.[0] as {
      network: "mainnet" | "preprod";
      returnTo: string;
      preserveDetail?: boolean;
    };
    expect(
      resolveNetworkSwitchTarget(
        call.returnTo,
        call.network,
        "https://app.sokosumi.com",
        call.preserveDetail,
      ),
    ).toBe("/billing?tab=credits&organizationId=org-1");

    await act(async () => {
      clearNetworkCookie();
      deferred.resolve(undefined);
    });

    expect(toastInfoMock).toHaveBeenCalledWith(
      "App.Network.MainnetOnly.billingNotice",
    );
  });

  it("attempts automatic reset at most once per document when the server keeps answering Preprod", async () => {
    setNetworkActionMock.mockResolvedValue(undefined);
    const user = userEvent.setup();
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    const first = render(<PreprodStatusGate status="billing" />);
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBe(
        screen.getByTestId("preprod-billing-fallback"),
      );
    });
    expect(setNetworkActionMock).toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
    first.unmount();

    setNetworkActionMock.mockClear();
    render(<PreprodStatusGate status="billing" />);
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBe(
        screen.getByTestId("preprod-billing-fallback"),
      );
    });
    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", {
        name: "App.Network.MainnetOnly.openMainnetBilling",
      }),
    ).toBeVisible();

    await user.click(
      screen.getByRole("button", {
        name: "App.Network.MainnetOnly.openMainnetBilling",
      }),
    );
    expect(setNetworkActionMock).toHaveBeenCalled();
  });

  it("makes no action call and shows no notice when the cookie is already Mainnet", async () => {
    clearNetworkCookie();
    setNetworkActionMock.mockResolvedValue(undefined);
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    render(<PreprodStatusGate status="billing" />);

    expect(setNetworkActionMock).not.toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
  });

  it("does not run the reset action while rendered inside a hidden Activity", async () => {
    setNetworkActionMock.mockResolvedValue(undefined);
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    const view = render(
      <Activity mode="hidden">
        <PreprodStatusGate status="billing" />
      </Activity>,
    );

    expect(setNetworkActionMock).not.toHaveBeenCalled();

    view.rerender(
      <Activity mode="visible">
        <PreprodStatusGate status="billing" />
      </Activity>,
    );

    await waitFor(() => {
      expect(setNetworkActionMock).toHaveBeenCalled();
    });
  });

  it("resets automatically again on a later stale state in the same document after a confirmed stale reset", async () => {
    setNetworkActionMock.mockImplementation(async () => {
      clearNetworkCookie();
    });
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    const first = render(<PreprodStatusGate status="stale" />);
    await waitFor(() => {
      expect(toastInfoMock).toHaveBeenCalledWith(
        "App.Network.Notice.unavailable",
      );
    });
    first.unmount();

    setNetworkActionMock.mockClear();
    toastInfoMock.mockClear();
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;

    const deferred = Promise.withResolvers<undefined>();
    setNetworkActionMock.mockImplementation(() => deferred.promise);
    render(<PreprodStatusGate status="stale" />);

    expect(screen.getByRole("status")).toBe(
      screen.getByTestId("preprod-stale-fallback"),
    );
    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: "mainnet",
      returnTo: "/agents/a/jobs/b?tab=output",
      preserveDetail: true,
    });

    await act(async () => {
      clearNetworkCookie();
      deferred.resolve(undefined);
    });
    expect(toastInfoMock).toHaveBeenCalledWith(
      "App.Network.Notice.unavailable",
    );
  });

  it("resets automatically on a later stale state in the same document after a confirmed billing reset", async () => {
    setNetworkActionMock.mockImplementation(async () => {
      clearNetworkCookie();
    });
    const { PreprodStatusGate } = await import(
      "./preprod-outage-banner.client"
    );

    const first = render(<PreprodStatusGate status="billing" />);
    await waitFor(() => {
      expect(toastInfoMock).toHaveBeenCalledWith(
        "App.Network.MainnetOnly.billingNotice",
      );
    });
    first.unmount();

    setNetworkActionMock.mockClear();
    toastInfoMock.mockClear();
    document.cookie = `${serializedNetworkCookie(WORKSPACE_A)}; path=/`;

    const deferred = Promise.withResolvers<undefined>();
    setNetworkActionMock.mockImplementation(() => deferred.promise);
    render(<PreprodStatusGate status="stale" />);

    expect(screen.getByRole("status")).toBe(
      screen.getByTestId("preprod-stale-fallback"),
    );
    expect(setNetworkActionMock).toHaveBeenCalledWith({
      network: "mainnet",
      returnTo: "/agents/a/jobs/b?tab=output",
      preserveDetail: true,
    });

    await act(async () => {
      clearNetworkCookie();
      deferred.resolve(undefined);
    });
    expect(toastInfoMock).toHaveBeenCalledWith(
      "App.Network.Notice.unavailable",
    );
  });
});
