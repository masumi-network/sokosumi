import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
});
