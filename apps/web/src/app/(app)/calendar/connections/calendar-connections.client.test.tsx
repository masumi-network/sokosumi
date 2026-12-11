import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarConnections } from "./calendar-connections.client";

const { connectMock, disconnectMock, patchMock } = vi.hoisted(() => ({
  connectMock: vi.fn(),
  disconnectMock: vi.fn(),
  patchMock: vi.fn(),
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
}));

const GOOGLE = {
  id: "44444444-4444-7444-8444-444444444444",
  provider: "googlecalendar" as const,
  name: "Google Calendar",
  calendarVisibility: "BUSY" as const,
  hiddenEventCount: 0,
  status: "CONNECTED" as const,
  connectedAt: new Date("2026-09-27T10:00:00Z"),
};
const PREFS = { layers: [], people: [], hidden: [], hideMe: false };

describe("CalendarConnections", () => {
  beforeEach(() => {
    connectMock.mockReset().mockResolvedValue(null);
    disconnectMock.mockReset();
    patchMock.mockReset().mockResolvedValue({ data: {} });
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
    expect(
      screen.getByRole("link", { name: "connections.back" }),
    ).toHaveAttribute("href", "/calendar");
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
});
