import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposioOAuthPopupFlow } from "@/lib/composio/use-composio-oauth-popup";
import messages from "../../../../../messages/en.json";
import { SeoStepRow } from "./seo-agent-steps";
import { SeoConnectionButton } from "./seo-connection-button";
import { seoTestWorkspace } from "./seo-test-fixture";
import { useSeoConnectionStatus } from "./use-seo-connection";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

const m = vi.hoisted(() => ({
  initiate: vi.fn(),
  finalize: vi.fn(),
  disconnect: vi.fn(),
  complete: vi.fn(),
  popup: vi.fn(),
  navigate: vi.fn(),
  callback: vi.fn(),
  error: vi.fn(),
  status: "not_connected",
  resumable: false,
}));
vi.mock("@/lib/actions/seo-connections/action", () => ({
  connectSeoStatisticsAction: m.initiate,
  finalizeSeoStatisticsAction: m.finalize,
  disconnectSeoStatisticsAction: m.disconnect,
}));
vi.mock("@/lib/actions/composio/action", () => ({
  completeComposioAuthCallbackAction: m.complete,
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: { session: { activeOrganizationId: "org" }, user: { id: "owner" } },
  }),
}));
vi.mock("@/lib/composio/use-composio-oauth-popup", () => ({
  useComposioOAuthPopup: () => ({ runPopupOAuth: m.popup }),
}));
vi.mock("sonner", () => ({ toast: { error: m.error } }));

const clients: QueryClient[] = [];
function show(onConnected = vi.fn(), withAnalytics = false) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages}>
        {withAnalytics ? (
          <SeoConnectionButton provider="ga4" onConnected={onConnected} />
        ) : null}
        <SeoConnectionButton
          provider="search_console"
          onConnected={onConnected}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return onConnected;
}
beforeEach(() => {
  vi.clearAllMocks();
  m.status = "not_connected";
  m.resumable = false;
  m.popup.mockImplementation(
    async (run: (flow: ComposioOAuthPopupFlow) => unknown) => ({
      kind: "completed",
      value: await run({
        navigate: m.navigate,
        nonce: "nonce",
        waitForCallback: m.callback,
      }),
    }),
  );
  m.callback.mockResolvedValue({
    kind: "callback",
    payload: {
      status: "success",
      connectionId: "ca-search",
      sessionUri: "https://backend.composio.dev/session/one",
    },
  });
  m.initiate.mockResolvedValue({
    ok: true,
    value: {
      connectionId: "ca-search",
      redirectUrl: "https://connect.composio.dev/one",
    },
  });
  m.complete.mockResolvedValue({ ok: true, value: undefined });
  m.finalize.mockResolvedValue({
    ok: true,
    value: {
      provider: "search_console",
      name: "Search Console",
      status: "connected",
      source: "native",
    },
  });
  m.disconnect.mockImplementation(async () => {
    m.status = "not_connected";
    return { ok: true, value: { disconnected: true } };
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            provider: "search_console",
            name: "Search Console",
            status: m.status,
            source: m.status === "connected" ? "native" : "none",
            canResume: m.resumable,
            pendingConnectionId: m.resumable ? "ca-search" : null,
          }),
          { status: 200 },
        ),
    ),
  );
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  vi.unstubAllGlobals();
});

async function connectButton() {
  const button = await screen.findByRole("button", {
    name: "Connect Search Console",
  });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

describe("native SEO connection consent", () => {
  it("offers each pending provider one recovery action: its retry", async () => {
    m.status = "pending";
    m.resumable = true;
    show(vi.fn(), true);
    for (const provider of ["Google Analytics", "Search Console"]) {
      expect(
        await screen.findByRole("button", {
          name: `Retry ${provider} verification`,
        }),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", {
          name: `Start a new ${provider} connection`,
        }),
      ).toBeNull();
    }
  });

  it("swaps the retry for a new connection once Google ends the approval", async () => {
    m.status = "pending";
    m.resumable = true;
    // Core closes the failed attempt, so the next status read has no approval left.
    m.finalize.mockImplementation(async () => {
      m.status = "not_connected";
      m.resumable = false;
      return { ok: false, error: { code: "UNPROCESSABLE", status: 422 } };
    });
    show();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Retry Search Console verification",
      }),
    );
    const restart = await screen.findByRole("button", {
      name: "Connect Search Console",
    });
    expect(
      screen.queryByRole("button", {
        name: "Retry Search Console verification",
      }),
    ).toBeNull();
    // The new button alone does not say why the retry left.
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This Google approval can no longer finish. Start a new connection.",
    );
    await waitFor(() => expect(restart).toHaveFocus());
  });

  it("offers a new connection after Google ends the approval, also when the status read fails", async () => {
    m.status = "pending";
    m.resumable = true;
    m.finalize.mockImplementation(async () => {
      vi.mocked(fetch).mockResolvedValueOnce(new Response("", { status: 500 }));
      return { ok: false, error: { code: "UNPROCESSABLE", status: 422 } };
    });
    show();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Retry Search Console verification",
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: "Start a new Search Console connection",
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: "Retry Search Console verification",
      }),
    ).toBeNull();
  });

  it("keeps the account when a status read from an earlier retry returns late", async () => {
    m.status = "pending";
    m.resumable = true;
    let release = (_: Response) => {};
    m.finalize.mockImplementationOnce(async () => {
      vi.mocked(fetch).mockImplementationOnce(
        () => new Promise<Response>((resolve) => (release = resolve)),
      );
      return { ok: false, error: { code: "CONFLICT", status: 409 } };
    });
    show();
    const retry = await screen.findByRole("button", {
      name: "Retry Search Console verification",
    });
    await userEvent.click(retry);
    await screen.findByRole("alert");
    await waitFor(() => expect(retry).toBeEnabled());
    await userEvent.click(retry);
    expect(await screen.findByText("Search Console connected")).toBeVisible();
    await act(async () => {
      release(
        new Response(
          JSON.stringify({
            provider: "search_console",
            name: "Search Console",
            status: "pending",
            source: "none",
            canResume: true,
            pendingConnectionId: "ca-search",
          }),
          { status: 200 },
        ),
      );
      // Let the late read settle: a read that was not cancelled lands here.
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByText("Search Console connected")).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: "Retry Search Console verification",
      }),
    ).toBeNull();
  });

  it("keeps the retry while Google still activates the approval", async () => {
    m.status = "pending";
    m.resumable = true;
    m.finalize.mockResolvedValue({
      ok: false,
      error: { code: "CONFLICT", status: 409 },
    });
    show();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Retry Search Console verification",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google is still finishing the approval. Retry in a moment.",
    );
    expect(
      screen.getByRole("button", { name: "Retry Search Console verification" }),
    ).toBeVisible();
  });

  it("drops the wait message once the attempt can no longer resume", async () => {
    m.status = "pending";
    m.resumable = true;
    // The attempt timed out while Google still activated it.
    m.finalize.mockImplementation(async () => {
      m.status = "not_connected";
      m.resumable = false;
      return { ok: false, error: { code: "CONFLICT", status: 409 } };
    });
    show();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Retry Search Console verification",
      }),
    );
    await screen.findByRole("button", { name: "Connect Search Console" });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("shows the account once another window finished the approval", async () => {
    m.status = "pending";
    m.resumable = true;
    m.finalize.mockImplementation(async () => {
      m.status = "connected";
      m.resumable = false;
      return { ok: false, error: { code: "CONFLICT", status: 409 } };
    });
    show();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Retry Search Console verification",
      }),
    );
    expect(await screen.findByText("Search Console connected")).toBeVisible();
    // The account is there: the retry's "not ready" error no longer applies.
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("keeps the retry and shows the error when the retry fails for another reason", async () => {
    m.status = "pending";
    m.resumable = true;
    m.finalize.mockResolvedValue({
      ok: false,
      error: { code: "UNAVAILABLE", status: 503 },
    });
    show();
    const retry = await screen.findByRole("button", {
      name: "Retry Search Console verification",
    });
    await userEvent.click(retry);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Retry Search Console verification" }),
    ).toBeVisible();
  });

  it("tells a screen reader that the connection is being checked, where it draws a bone", async () => {
    const status = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => status.promise),
    );
    show(vi.fn());
    const wait = screen.getByRole("status");
    expect(wait).not.toHaveAttribute("aria-busy", "true");
    expect(wait).toHaveTextContent("Checking the Google connection…");
    expect(wait.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    status.resolve(
      new Response(
        JSON.stringify({
          provider: "search_console",
          name: "Search Console",
          status: "not_connected",
          source: "none",
          canResume: false,
          pendingConnectionId: null,
        }),
        { status: 200 },
      ),
    );
    await connectButton();
  });

  it("checks status on mount without starting OAuth or assistant setup", async () => {
    show();
    expect(await connectButton()).toBeEnabled();
    expect(m.initiate).not.toHaveBeenCalled();
    expect(m.popup).not.toHaveBeenCalled();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("connects only the selected source and returns through the current preview callback", async () => {
    const refreshed = show();
    await userEvent.click(await connectButton());
    await waitFor(() =>
      expect(m.finalize).toHaveBeenCalledWith({
        provider: "search_console",
        connectionId: "ca-search",
        viewerId: "owner",
        organizationId: "org",
      }),
    );
    expect(m.initiate).toHaveBeenCalledWith({
      provider: "search_console",
      viewerId: "owner",
      organizationId: "org",
      callbackUrl: expect.any(String),
    });
    const callbackUrl = new URL(m.initiate.mock.calls[0][0].callbackUrl);
    expect(callbackUrl.origin).toBe(window.location.origin);
    expect(callbackUrl.pathname).toBe("/seo/connections/callback");
    expect(callbackUrl.searchParams.get("seo_state")).toBe("nonce");
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.navigate).toHaveBeenCalledWith("https://connect.composio.dev/one");
    expect(await screen.findByText("Search Console connected")).toBeVisible();
    expect(refreshed).toHaveBeenCalledTimes(1);
  });

  it("does not finalize cancelled consent and leaves the source connectable", async () => {
    m.callback.mockResolvedValue({ kind: "cancelled" });
    show();
    await userEvent.click(await connectButton());
    await waitFor(() => expect(m.callback).toHaveBeenCalled());
    expect(m.finalize).not.toHaveBeenCalled();
    expect(m.complete).not.toHaveBeenCalled();
    expect(m.error).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Connect Search Console" }),
    ).toBeEnabled();
  });

  it("gives its error to the view that shows it, and takes it back when it leaves", async () => {
    m.popup.mockResolvedValue({ kind: "popup_blocked" });
    const onError = vi.fn();
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    clients.push(client);
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <SeoConnectionButton provider="search_console" onError={onError} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await userEvent.click(await connectButton());
    await waitFor(() =>
      expect(onError).toHaveBeenLastCalledWith(
        "Allow popups to connect Search Console, then try again.",
      ),
    );
    // The view has the one copy of the message.
    expect(screen.queryByRole("alert")).toBeNull();
    // A control that is gone can clear nothing later: it clears on its way out.
    unmount();
    expect(onError).toHaveBeenLastCalledWith(null);
  });

  it("reports blocked popups without creating an authorization attempt", async () => {
    m.popup.mockResolvedValue({ kind: "popup_blocked" });
    show();
    await userEvent.click(await connectButton());
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Allow popups to connect Search Console, then try again.",
      ),
    );
    expect(m.initiate).not.toHaveBeenCalled();
  });

  it("shows a blocked popup in the place of the banner text, so nothing in the banner moves", async () => {
    m.popup.mockResolvedValue({ kind: "popup_blocked" });
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    clients.push(client);
    const model = { data: seoTestWorkspace(), openStatistics: vi.fn() };
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <SeoStepRow
            banner="Statistics are not set up"
            step={{ kind: "connect", provider: "search_console" }}
            model={model as unknown as SeoWorkspaceModel}
            first
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", {
      name: "Connect Google",
    });
    await userEvent.click(button);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Allow popups to connect Search Console, then try again.",
    );
    // The text and the message share one cell: the text keeps its space and is hidden.
    const text = screen.getByText(
      messages.App.Seo.agent.steps.connect.search_console,
    );
    expect(alert.parentElement).toBe(text.parentElement);
    expect(text).toHaveClass("invisible");
    // The button gets no line under it: a line there puts the button on a row of its own.
    // The empty status region under it stays, out of the layout, for later notes.
    expect(button.parentElement?.querySelector("p:not(:empty)")).toBeNull();
  });

  it("disconnects through an explicit action and refreshes native status", async () => {
    m.status = "connected";
    show();
    const account = await screen.findByRole("button", {
      name: "Search Console connected",
    });
    // The rare account actions stay out of the row until the reader opens the menu.
    expect(screen.getAllByRole("button")).toEqual([account]);
    await userEvent.click(account);
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Disconnect" }),
    );
    // The menu item only asks: the account stays until the reader confirms.
    const confirm = await screen.findByRole("alertdialog", {
      name: "Disconnect Search Console?",
    });
    expect(m.disconnect).not.toHaveBeenCalled();
    await userEvent.click(
      within(confirm).getByRole("button", {
        name: "Disconnect Search Console",
      }),
    );
    expect(m.disconnect).toHaveBeenCalledWith({
      provider: "search_console",
      viewerId: "owner",
      organizationId: "org",
    });
    expect(await connectButton()).toBeEnabled();
  });

  it("does not call a disconnected account connected when the next status read fails", async () => {
    m.status = "connected";
    m.disconnect.mockImplementation(async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status: 503 })),
      );
      return { ok: true, value: { disconnected: true } };
    });
    show();
    await userEvent.click(
      await screen.findByRole("button", { name: "Search Console connected" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Disconnect" }),
    );
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Disconnect Search Console",
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Try again" }),
    ).toBeVisible();
    expect(screen.queryByText("Search Console connected")).toBeNull();
  });

  it("runs the caller's next step when the new status removes the control", async () => {
    const onConnected = vi.fn();
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    clients.push(client);
    // A properties read in the view: the connect waits for its new answer.
    function View() {
      useQuery({
        queryKey: ["seo-properties", "search_console"],
        queryFn: () => new Promise((done) => setTimeout(() => done([]), 50)),
      });
      const connected =
        useSeoConnectionStatus("search_console").status.data?.status ===
        "connected";
      return connected ? (
        <p>synced view</p>
      ) : (
        <SeoConnectionButton
          provider="search_console"
          onConnected={onConnected}
        />
      );
    }
    render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <View />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await userEvent.click(await connectButton());
    expect(await screen.findByText("synced view")).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it("keeps the account when the reader cancels the disconnect", async () => {
    m.status = "connected";
    show();
    await userEvent.click(
      await screen.findByRole("button", { name: "Search Console connected" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Disconnect" }),
    );
    const confirm = await screen.findByRole("alertdialog");
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(m.disconnect).not.toHaveBeenCalled();
    // A keyboard reader continues on the account's line, where the question started.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Search Console connected" }),
      ).toHaveFocus(),
    );
  });

  it("resumes already redeemed approval without opening another Google consent window", async () => {
    m.status = "pending";
    m.resumable = true;
    show();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Retry Search Console verification",
      }),
    );
    expect(await screen.findByText("Search Console connected")).toBeVisible();
    expect(m.finalize).toHaveBeenCalledWith({
      provider: "search_console",
      connectionId: "ca-search",
      viewerId: "owner",
      organizationId: "org",
    });
    expect(m.initiate).not.toHaveBeenCalled();
    expect(m.popup).not.toHaveBeenCalled();
  });

  it("retains the selected account when replacement consent is cancelled", async () => {
    m.status = "connected";
    m.callback.mockResolvedValue({ kind: "cancelled" });
    show();
    await userEvent.click(
      await screen.findByRole("button", { name: "Search Console connected" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Switch account" }),
    );
    await waitFor(() => expect(m.callback).toHaveBeenCalled());
    // The menu closed on the switch and does not open again when it ends.
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Search Console connected" }),
    ).toBeVisible();
    expect(m.disconnect).not.toHaveBeenCalled();
    expect(m.finalize).not.toHaveBeenCalled();
  });

  it("replaces the account chip with a focused restart while a switch waits, and shows the chip again when it ends", async () => {
    m.status = "connected";
    let end: (result: { kind: "cancelled" }) => void = () => {};
    m.callback.mockImplementationOnce(
      () => new Promise((resolve) => (end = resolve)),
    );
    show();
    const chip = await screen.findByRole("button", {
      name: "Search Console connected",
    });
    // The note region exists before the switch, so its first note is a change.
    const region = screen.getByRole("status");
    expect(region).toBeEmptyDOMElement();
    await userEvent.click(chip);
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Switch account" }),
    );
    const restart = await screen.findByRole("button", {
      name: "Start a new Search Console connection",
    });
    await waitFor(() =>
      expect(region).toHaveTextContent(/If you closed that window/),
    );
    // Focus left with the chip: it lands on the restart, not on the page.
    await waitFor(() => expect(restart).toHaveFocus());
    expect(restart).not.toHaveAttribute("aria-disabled");
    expect(
      screen.getByText(/If you closed that window, start a new connection/),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Search Console connected" }),
    ).toBeNull();
    await act(async () => end({ kind: "cancelled" }));
    expect(
      await screen.findByRole("button", { name: "Search Console connected" }),
    ).toBeVisible();
    expect(m.initiate).toHaveBeenCalledTimes(1);
  });

  it("keeps the focused restart in view while a retry of a switch starts", async () => {
    m.status = "connected";
    m.callback.mockImplementation(() => new Promise(() => {}));
    show();
    await userEvent.click(
      await screen.findByRole("button", { name: "Search Console connected" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Switch account" }),
    );
    const restart = await screen.findByRole("button", {
      name: "Start a new Search Console connection",
    });
    await waitFor(() => expect(restart).toHaveFocus());
    let initiated: (value: unknown) => void = () => {};
    m.initiate.mockImplementationOnce(
      () => new Promise((resolve) => (initiated = resolve)),
    );
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(m.initiate).toHaveBeenCalledTimes(2));
    // The retry has no window yet: the restart stays, busy, with the focus.
    expect(restart).toBeInTheDocument();
    expect(restart).toHaveFocus();
    expect(restart).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.queryByRole("button", { name: "Search Console connected" }),
    ).toBeNull();
    await act(async () =>
      initiated({
        ok: true,
        value: {
          connectionId: "ca-search",
          redirectUrl: "https://connect.composio.dev/two",
        },
      }),
    );
    expect(restart).toHaveFocus();
  });

  it("keeps a connected account in view when a later status read fails", async () => {
    m.status = "connected";
    show();
    await screen.findByRole("button", { name: "Search Console connected" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    await clients.at(-1)?.invalidateQueries();
    await waitFor(() =>
      expect(clients.at(-1)?.getQueryCache().getAll()[0]?.state.status).toBe(
        "error",
      ),
    );
    expect(
      screen.getByRole("button", { name: "Search Console connected" }),
    ).toBeVisible();
  });

  it("shows a retryable verification error instead of claiming the source connected", async () => {
    m.finalize.mockResolvedValue({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR", status: 503 },
    });
    show();
    await userEvent.click(await connectButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "temporarily unavailable",
    );
    expect(screen.queryByText("Search Console connected")).toBeNull();
  });
});
