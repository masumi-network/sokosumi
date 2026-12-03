import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PageListSearchContext } from "@/components/page-list-search";
import { revokeOAuthClientAccess } from "@/lib/actions/oauth/action";
import { TestQueryProvider } from "@/test/query-provider";

import { OAuthAuthorizedClients } from "./authorized-clients";

function render(ui: ReactElement) {
  return rtlRender(ui, { wrapper: TestQueryProvider });
}

const mockGetConsents = vi.fn();
const mockPublicClient = vi.fn();

// Stable like next-intl's own `t`: the component refetches when `t` changes.
// A `name` value is appended so tests can see which app a string names.
const t = (key: string, values?: { name?: string }) =>
  values?.name ? `${key}:${values.name}` : key;

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: () => "Feb 10, 2026" }),
  useTranslations: () => t,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/actions/oauth/action", () => ({
  revokeOAuthClientAccess: vi.fn(),
}));

vi.mock("@/lib/auth/auth.client", () => ({
  authClient: {
    oauth2: {
      getConsents: (...args: unknown[]) => mockGetConsents(...args),
      publicClient: (...args: unknown[]) => mockPublicClient(...args),
    },
  },
}));

describe("OAuthAuthorizedClients", () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
    mockGetConsents.mockReset();
    mockGetConsents.mockResolvedValue({
      data: [
        {
          id: "consent-1",
          clientId: "client-1",
          createdAt: "2026-02-10T00:00:00.000Z",
        },
      ],
      error: null,
    });
    mockPublicClient.mockReset();
    mockPublicClient.mockResolvedValue({
      data: { client_name: "Claude" },
      error: null,
    });
  });

  it("names an app the viewer authorized but does not own", async () => {
    render(
      <OAuthAuthorizedClients onSetUpMcp={vi.fn()} onFocusFallback={vi.fn()} />,
    );

    expect(await screen.findByText("Claude")).toBeInTheDocument();
    expect(screen.queryByText("client-1")).not.toBeInTheDocument();
    expect(mockPublicClient).toHaveBeenCalledWith({
      query: { client_id: "client-1" },
    });
  });

  it("shows skeleton rows, not a loading line, while the list first loads", () => {
    mockGetConsents.mockReturnValue(new Promise(() => {}));
    render(
      <OAuthAuthorizedClients onSetUpMcp={vi.fn()} onFocusFallback={vi.fn()} />,
    );

    const rows = screen.getByTestId("authorized-clients-loading");
    expect(rows).toBeVisible();
    expect(rows).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("loadingStatus");
    expect(screen.getByText("description")).toBeVisible();
  });

  it("announces the outcome of the first load, even when it is empty", async () => {
    let finishLoad: (value: unknown) => void = () => {};
    mockGetConsents.mockImplementationOnce(
      () => new Promise((resolve) => (finishLoad = resolve)),
    );
    render(
      <OAuthAuthorizedClients onSetUpMcp={vi.fn()} onFocusFallback={vi.fn()} />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("loadingStatus");

    await act(async () => {
      finishLoad({ data: [], error: null });
    });

    expect(await screen.findByText("noApplications")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("loadedStatus");
    expect(
      screen.queryByTestId("authorized-clients-loading"),
    ).not.toBeInTheDocument();
  });

  it("lets the loading rows shrink to a phone-width card", () => {
    mockGetConsents.mockReturnValue(new Promise(() => {}));
    render(
      <OAuthAuthorizedClients onSetUpMcp={vi.fn()} onFocusFallback={vi.fn()} />,
    );

    for (const placeholder of screen
      .getByTestId("authorized-clients-loading")
      .querySelectorAll('[data-slot="skeleton"]:not(.shrink-0)')) {
      expect(placeholder).toHaveClass("max-w-full");
      expect(placeholder.parentElement).toHaveClass("min-w-0");
    }
  });

  it("keeps the last list when the tab is shown again", async () => {
    // The app's client keeps reads fresh for a minute (get-query-client.ts).
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60 * 1000 } },
    });
    const ui = (
      <QueryClientProvider client={client}>
        <OAuthAuthorizedClients
          onSetUpMcp={vi.fn()}
          onFocusFallback={vi.fn()}
        />
      </QueryClientProvider>
    );
    const first = rtlRender(ui);
    expect(await screen.findByText("Claude")).toBeInTheDocument();
    first.unmount();
    // Switching tabs takes longer than a garbage-collection tick.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    rtlRender(ui);

    expect(screen.getByText("Claude")).toBeInTheDocument();
    expect(
      screen.queryByTestId("authorized-clients-loading"),
    ).not.toBeInTheDocument();
    // The cached list still refreshes in the background.
    await waitFor(() => expect(mockGetConsents).toHaveBeenCalledTimes(2));
  });

  it("offers Retry instead of the raw error when the list fails to load", async () => {
    let finishRetry: (value: unknown) => void = () => {};
    mockGetConsents
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementationOnce(
        () => new Promise((resolve) => (finishRetry = resolve)),
      );
    render(
      <OAuthAuthorizedClients onSetUpMcp={vi.fn()} onFocusFallback={vi.fn()} />,
    );

    expect(await screen.findByText("loadError")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("loadErrorTitle");
    expect(screen.queryByText(/Failed to fetch/)).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();

    const retry = screen.getByRole("button", { name: "retry" });
    retry.focus();
    fireEvent.click(retry);

    // While the retry runs, the same button stays focused and shows it is busy.
    await waitFor(() => expect(retry).toHaveAttribute("aria-busy", "true"));
    expect(retry).toBeInTheDocument();
    expect(retry).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("loadingStatus");

    await act(async () => {
      finishRetry({
        data: [
          {
            id: "consent-1",
            clientId: "client-1",
            createdAt: "2026-02-10T00:00:00.000Z",
          },
        ],
        error: null,
      });
    });

    expect(await screen.findByText("Claude")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("loadedStatus");
  });

  it("drops the empty list when the page filter matches no app", async () => {
    render(
      <PageListSearchContext.Provider
        value={{ query: "nothing-matches", register: () => () => {} }}
      >
        <OAuthAuthorizedClients
          onSetUpMcp={vi.fn()}
          onFocusFallback={vi.fn()}
        />
      </PageListSearchContext.Provider>,
    );

    expect(await screen.findByText("description")).toBeVisible();
    await waitFor(() => expect(mockPublicClient).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="card-content"]'),
      ).not.toBeInTheDocument(),
    );
  });

  it("falls back to the client id when the name cannot be loaded", async () => {
    mockPublicClient.mockRejectedValue(new Error("not found"));
    render(
      <OAuthAuthorizedClients onSetUpMcp={vi.fn()} onFocusFallback={vi.fn()} />,
    );

    expect(await screen.findByText("client-1")).toBeInTheDocument();
  });

  it("cancels a pre-revoke read so it cannot bring a revoked app back and refetches after revoke", async () => {
    vi.mocked(revokeOAuthClientAccess).mockResolvedValueOnce({
      ok: true,
      value: undefined,
    } as never);

    let finishPreRevokeRead: (value: unknown) => void = () => {};
    mockGetConsents
      .mockResolvedValueOnce({
        data: [
          {
            id: "consent-1",
            clientId: "client-1",
            createdAt: "2026-02-10T00:00:00.000Z",
          },
        ],
        error: null,
      })
      .mockImplementationOnce(
        () => new Promise((resolve) => (finishPreRevokeRead = resolve)),
      )
      .mockResolvedValueOnce({ data: [], error: null });

    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    rtlRender(
      <QueryClientProvider client={client}>
        <OAuthAuthorizedClients
          onSetUpMcp={vi.fn()}
          onFocusFallback={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Claude")).toBeInTheDocument();

    // Start a pre-revoke read that stays in flight while the user revokes.
    const staleRead = client.refetchQueries({
      queryKey: ["connections", "oauth-consents"],
    });
    await waitFor(() => expect(mockGetConsents).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole("button", { name: "revokeAccess" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "revokeConfirm",
      }),
    );

    await waitFor(() => expect(mockGetConsents).toHaveBeenCalledTimes(3));
    expect(screen.queryByText("Claude")).not.toBeInTheDocument();

    await act(async () => {
      finishPreRevokeRead({
        data: [
          {
            id: "consent-1",
            clientId: "client-1",
            createdAt: "2026-02-10T00:00:00.000Z",
          },
        ],
        error: null,
      });
      await staleRead;
    });

    expect(screen.queryByText("Claude")).not.toBeInTheDocument();
  });

  it("explains an empty list and offers MCP setup", async () => {
    mockGetConsents.mockResolvedValue({ data: [], error: null });
    const onSetUpMcp = vi.fn();
    render(
      <OAuthAuthorizedClients
        onSetUpMcp={onSetUpMcp}
        onFocusFallback={vi.fn()}
      />,
    );

    expect(await screen.findByText("noApplications")).toBeVisible();
    expect(screen.getByText("noApplicationsDescription")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "setUpMcp" }));
    expect(onSetUpMcp).toHaveBeenCalledOnce();
  });

  describe("revoke confirmation", () => {
    const twoApps = {
      data: [
        { id: "consent-1", clientId: "client-1", createdAt: "2026-02-10" },
        { id: "consent-2", clientId: "client-2", createdAt: "2026-02-11" },
      ],
      error: null,
    };

    beforeEach(() => {
      vi.mocked(revokeOAuthClientAccess).mockReset();
      vi.mocked(toast.success).mockClear();
      mockPublicClient.mockImplementation(({ query }) =>
        Promise.resolve({
          data: {
            client_name: query.client_id === "client-1" ? "Claude" : "Notes",
          },
          error: null,
        }),
      );
    });

    async function openFor(name: string) {
      const row = (await screen.findByText(name)).closest("[data-consent-row]");
      const trigger = within(row as HTMLElement).getByRole("button", {
        name: "revokeAccess",
      });
      trigger.focus();
      fireEvent.click(trigger);
      return { trigger, dialog: await screen.findByRole("alertdialog") };
    }

    it("names the app, and Cancel revokes nothing and returns focus", async () => {
      mockGetConsents.mockResolvedValue(twoApps);
      render(
        <OAuthAuthorizedClients
          onSetUpMcp={vi.fn()}
          onFocusFallback={vi.fn()}
        />,
      );

      const { trigger, dialog } = await openFor("Notes");
      expect(within(dialog).getByText("revokeTitle:Notes")).toBeVisible();
      expect(within(dialog).getByText("revokeDescription:Notes")).toBeVisible();

      fireEvent.click(within(dialog).getByRole("button", { name: "cancel" }));

      await waitFor(() =>
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
      );
      expect(revokeOAuthClientAccess).not.toHaveBeenCalled();
      await waitFor(() => expect(trigger).toHaveFocus());
    });

    it("sends one request while pending, then focuses the next app", async () => {
      mockGetConsents.mockResolvedValueOnce(twoApps).mockResolvedValue({
        data: [twoApps.data[1]],
        error: null,
      });
      let finish: (value: unknown) => void = () => {};
      vi.mocked(revokeOAuthClientAccess).mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve)) as never,
      );
      render(
        <OAuthAuthorizedClients
          onSetUpMcp={vi.fn()}
          onFocusFallback={vi.fn()}
        />,
      );

      const { dialog } = await openFor("Claude");
      const confirm = within(dialog).getByRole("button", {
        name: "revokeConfirm",
      });
      fireEvent.click(confirm);
      fireEvent.click(confirm);

      await waitFor(() => expect(confirm).toHaveAttribute("aria-busy", "true"));
      expect(
        within(dialog).getByRole("button", { name: "cancel" }),
      ).toBeDisabled();
      expect(revokeOAuthClientAccess).toHaveBeenCalledOnce();
      expect(revokeOAuthClientAccess).toHaveBeenCalledWith(
        "consent-1",
        "client-1",
      );

      await act(async () => finish({ ok: true, value: undefined }));

      await waitFor(() =>
        expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
      );
      expect(screen.queryByText("Claude")).not.toBeInTheDocument();
      expect(toast.success).toHaveBeenCalledWith("revokeSuccess");
      const next = within(
        screen.getByText("Notes").closest("[data-consent-row]") as HTMLElement,
      ).getByRole("button", { name: "revokeAccess" });
      await waitFor(() => expect(next).toHaveFocus());
    });

    it("focuses MCP setup after revoking the last app", async () => {
      mockGetConsents
        .mockResolvedValueOnce({
          data: [twoApps.data[0]],
          error: null,
        })
        .mockResolvedValue({ data: [], error: null });
      vi.mocked(revokeOAuthClientAccess).mockResolvedValueOnce({
        ok: true,
        value: undefined,
      } as never);
      render(
        <OAuthAuthorizedClients
          onSetUpMcp={vi.fn()}
          onFocusFallback={vi.fn()}
        />,
      );

      const { dialog } = await openFor("Claude");
      fireEvent.click(
        within(dialog).getByRole("button", { name: "revokeConfirm" }),
      );

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "setUpMcp" })).toHaveFocus(),
      );
    });

    it("focuses the fallback after revoking the only app the filter shows", async () => {
      mockGetConsents.mockResolvedValueOnce(twoApps).mockResolvedValue({
        data: [twoApps.data[1]],
        error: null,
      });
      vi.mocked(revokeOAuthClientAccess).mockResolvedValueOnce({
        ok: true,
        value: undefined,
      } as never);
      const onFocusFallback = vi.fn();
      render(
        <PageListSearchContext.Provider
          value={{ query: "Claude", register: () => () => {} }}
        >
          <OAuthAuthorizedClients
            onSetUpMcp={vi.fn()}
            onFocusFallback={onFocusFallback}
          />
        </PageListSearchContext.Provider>,
      );

      const { dialog } = await openFor("Claude");
      fireEvent.click(
        within(dialog).getByRole("button", { name: "revokeConfirm" }),
      );

      await waitFor(() => expect(onFocusFallback).toHaveBeenCalledOnce());
      expect(screen.queryByText("Notes")).not.toBeInTheDocument();
    });

    it("focuses the fallback on Cancel when the app's row left meanwhile", async () => {
      mockGetConsents.mockResolvedValueOnce(twoApps).mockResolvedValue({
        data: [twoApps.data[1]],
        error: null,
      });
      const onFocusFallback = vi.fn();
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      rtlRender(
        <QueryClientProvider client={client}>
          <OAuthAuthorizedClients
            onSetUpMcp={vi.fn()}
            onFocusFallback={onFocusFallback}
          />
        </QueryClientProvider>,
      );

      const { dialog } = await openFor("Claude");
      // A background read drops the row while the dialog is open.
      await act(() =>
        client.refetchQueries({ queryKey: ["connections", "oauth-consents"] }),
      );
      await waitFor(() =>
        expect(screen.queryByText("Claude")).not.toBeInTheDocument(),
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "cancel" }));

      await waitFor(() => expect(onFocusFallback).toHaveBeenCalledOnce());
      expect(revokeOAuthClientAccess).not.toHaveBeenCalled();
    });

    it("keeps the dialog open with the app listed when revoke fails", async () => {
      mockGetConsents.mockResolvedValue(twoApps);
      vi.mocked(revokeOAuthClientAccess).mockResolvedValueOnce({
        ok: false,
        error: { message: "" },
      } as never);
      render(
        <OAuthAuthorizedClients
          onSetUpMcp={vi.fn()}
          onFocusFallback={vi.fn()}
        />,
      );

      const { dialog } = await openFor("Claude");
      const confirm = within(dialog).getByRole("button", {
        name: "revokeConfirm",
      });
      fireEvent.click(confirm);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("revokeError"),
      );
      expect(screen.getByRole("alertdialog")).toBeVisible();
      expect(confirm).not.toHaveAttribute("aria-busy");
      expect(screen.getByText("Claude")).toBeInTheDocument();
      expect(revokeOAuthClientAccess).toHaveBeenCalledOnce();
    });
  });
});
