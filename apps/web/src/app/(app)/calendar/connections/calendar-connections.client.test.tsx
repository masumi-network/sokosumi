import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarConnections } from "./calendar-connections.client";

const { connectMock, disconnectMock, patchMock, refreshMock, toastMock } =
  vi.hoisted(() => ({
    connectMock: vi.fn(),
    disconnectMock: vi.fn(),
    patchMock: vi.fn(),
    refreshMock: vi.fn(),
    toastMock: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
  }));

vi.mock("next-intl", async () => {
  const { createTestFormatter } = await import("@/test/intl-formatter");
  const formatter = createTestFormatter({ locale: "en-US" });
  return {
    useFormatter: () => formatter,
    useTranslations: () => (key: string) => key,
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/lib/soko-bot/start-integration-connect", () => ({
  startSokoBotConnect: (...args: unknown[]) => connectMock(...args),
}));
vi.mock("@/lib/actions/soko-bot/action", () => ({
  disconnectSokoBotIntegrationAction: (...args: unknown[]) =>
    disconnectMock(...args),
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({}),
}));
vi.mock("@sokosumi/core-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/core-client")>()),
  patchWorkspacesCalendarConnectionsById: (args: unknown) => patchMock(args),
  postWorkspacesCalendarConnectionsByIdRefresh: (args: unknown) =>
    refreshMock(args),
}));
vi.mock("sonner", () => ({ toast: toastMock }));

const GOOGLE = {
  id: "44444444-4444-7444-8444-444444444444",
  provider: "googlecalendar" as const,
  name: "Google Calendar",
  calendarVisibility: "BUSY" as const,
  hiddenEventCount: 0,
  status: "CONNECTED" as const,
  connectedAt: new Date("2026-09-27T10:00:00Z"),
  sync: null,
};
const SYNCED = {
  ...GOOGLE,
  sync: {
    state: "read" as const,
    syncedAt: new Date(Date.now() - 5 * 60_000),
    refreshAvailableAt: null,
  },
};
const PREFS = { layers: [], people: [], hidden: [], hideMe: false };

describe("CalendarConnections", () => {
  beforeEach(() => {
    connectMock.mockReset().mockResolvedValue(null);
    disconnectMock.mockReset();
    patchMock.mockReset().mockResolvedValue({ data: {} });
    refreshMock.mockReset();
    for (const fn of Object.values(toastMock)) fn.mockReset();
  });

  it("lists the connected Google calendar and offers only the provider still to connect", () => {
    render(<CalendarConnections connections={[GOOGLE]} prefs={PREFS} />);
    expect(screen.getAllByTestId("calendar-connection")).toHaveLength(1);
    expect(screen.getByText("Google Calendar")).toBeInTheDocument();
    const rows = screen.getAllByTestId("calendar-connect");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("connections.provider.outlook");
  });

  it("leads back to the Calendar from its header", () => {
    render(<CalendarConnections connections={[GOOGLE]} prefs={PREFS} />);
    const back = screen.getByRole("link", { name: "connections.back" });
    expect(back).toHaveAttribute("href", "/calendar");
    // The phone's top bar has Back already.
    expect(back).toHaveClass("hidden", "md:inline-flex");
  });

  it("starts the connect flow and comes back to this page", async () => {
    render(<CalendarConnections connections={[GOOGLE]} prefs={PREFS} />);
    fireEvent.click(screen.getByTestId("calendar-connect"));
    await waitFor(() =>
      expect(connectMock).toHaveBeenCalledWith("outlook", {
        returnTo: "/calendar/connections",
      }),
    );
  });

  it("writes the visibility choice and shows a calendar that needs a new sign-in", async () => {
    render(
      <CalendarConnections
        connections={[{ ...GOOGLE, status: "NEEDS_RECONNECT" }]}
        prefs={PREFS}
      />,
    );
    expect(screen.getByText(/connections.needsReconnect/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "connections.reconnect" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "visibility.SHARED" }));
    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    expect(patchMock.mock.calls[0]![0]).toMatchObject({
      path: { id: GOOGLE.id },
      body: { calendarVisibility: "SHARED" },
    });
  });

  it("shows no sync line or Refresh while calendar sync is off", () => {
    render(<CalendarConnections connections={[GOOGLE]} prefs={PREFS} />);
    expect(screen.queryByTestId("calendar-last-synced")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "connections.refresh" }),
    ).toBeNull();
  });

  it("shows when the calendar was last synced and refreshes it once a minute", async () => {
    refreshMock.mockResolvedValue({
      data: { data: SYNCED.sync },
      response: { status: 200 },
    });
    render(<CalendarConnections connections={[SYNCED]} prefs={PREFS} />);
    expect(screen.getByTestId("calendar-last-synced")).toHaveTextContent(
      "connections.lastSynced",
    );
    const button = screen.getByRole("button", { name: "connections.refresh" });
    fireEvent.click(button);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(refreshMock.mock.calls[0]![0]).toMatchObject({
      path: { id: GOOGLE.id },
    });
    expect(button).toBeDisabled();
  });

  it("holds Refresh from the first paint when the page loads inside the limit, until Core's time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const pressed = {
        ...SYNCED,
        sync: {
          ...SYNCED.sync,
          refreshAvailableAt: new Date(Date.now() + 30_000),
        },
      };
      render(<CalendarConnections connections={[pressed]} prefs={PREFS} />);
      const button = screen.getByRole("button", {
        name: "connections.refresh",
      });
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(refreshMock).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(button).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("enables Refresh when the deadline passed while the page was hidden", () => {
    vi.useFakeTimers();
    try {
      const pressed = {
        ...SYNCED,
        sync: {
          ...SYNCED.sync,
          refreshAvailableAt: new Date(Date.now() + 10_000),
        },
      };
      const page = (mode: "visible" | "hidden") => (
        <Activity mode={mode}>
          <CalendarConnections connections={[pressed]} prefs={PREFS} />
        </Activity>
      );
      const { rerender } = render(page("visible"));
      const button = screen.getByRole("button", {
        name: "connections.refresh",
      });
      expect(button).toBeDisabled();
      rerender(page("hidden"));
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      rerender(page("visible"));
      expect(button).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes presses again at the time Core names", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      refreshMock.mockResolvedValue({
        data: {
          data: {
            ...SYNCED.sync,
            refreshAvailableAt: new Date(Date.now() + 10_000),
          },
        },
        response: { status: 200 },
      });
      render(<CalendarConnections connections={[SYNCED]} prefs={PREFS} />);
      const button = screen.getByRole("button", {
        name: "connections.refresh",
      });
      fireEvent.click(button);
      await waitFor(() => expect(button).toBeDisabled());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(button).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits out the press limit Core names", async () => {
    refreshMock.mockResolvedValue({
      error: { retryAfterSeconds: 42 },
      response: { status: 429 },
    });
    render(<CalendarConnections connections={[SYNCED]} prefs={PREFS} />);
    const button = screen.getByRole("button", { name: "connections.refresh" });
    fireEvent.click(button);
    await waitFor(() => expect(toastMock.info).toHaveBeenCalled());
    expect(button).toBeDisabled();
  });
});
