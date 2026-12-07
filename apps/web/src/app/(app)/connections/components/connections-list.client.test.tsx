import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en.json";

const m = vi.hoisted(() => ({
  startConnect: vi.fn(),
  disconnect: vi.fn(),
  list: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  params: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/connections",
  useRouter: () => ({ replace: m.replace, push: m.push }),
  useSearchParams: () => m.params,
}));
vi.mock("@/app/components/MCP/mcp-url", () => ({
  getMcpUrl: () => "https://x/mcp",
}));
vi.mock("@/app/components/MCP/mcp-url-display", () => ({
  McpUrlDisplay: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/soko-bot/start-integration-connect", () => ({
  startSokoBotConnect: m.startConnect,
}));
vi.mock("@/lib/actions/soko-bot/action", () => ({
  disconnectSokoBotIntegrationAction: m.disconnect,
  listConnectionsAction: m.list,
}));

import { ConnectionsList } from "./connections-list.client";

const BOT = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Joseph",
  avatarImageUrl: null,
  avatarSeed: null,
};

const row = (o: object) => ({
  provider: "x",
  name: "X",
  description: "d",
  logoUrl: null,
  category: "social",
  source: "composio",
  status: "not_connected",
  categoryName: "Social",
  accountLabel: null,
  accounts: [],
  bots: [],
  connectionId: null,
  usedBy: [{ feature: "social", href: "/social" }],
  scopes: [],
  projects: [],
  connectedAt: null,
  needsReconnect: false,
  manageHref: null,
  via: null,
  owner: "you",
  ownerName: null,
  ...o,
});

const DATA = {
  configured: true,
  hiddenToolkits: [],
  connections: [
    row({
      provider: "googlecalendar",
      name: "Google Calendar",
      category: "calendar-mail",
      status: "connected",
      categoryName: "Calendar & mail",
      accountLabel: "me@acme.com",
      accounts: [
        {
          id: "a1",
          label: "me@acme.com",
          avatarUrl: null,
          projects: [],
          bots: [BOT],
        },
      ],
      bots: [BOT],
      connectionId: "c1",
      usedBy: [
        { feature: "soko-bot", href: "/personal-assistant" },
        { feature: "calendar", href: "/calendar" },
      ],
    }),
    row({ provider: "outlook", name: "Outlook", category: "calendar-mail" }),
    row({ provider: "x", name: "X", status: "needs_reconnect" }),
    row({
      provider: "ga4",
      name: "Google Analytics",
      category: "marketing-data",
      status: "connected",
      owner: "team",
      ownerName: "Ada",
      source: "seo",
      manageHref: "/seo",
    }),
  ],
} as never;

function ui(initial: unknown = DATA) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ConnectionsList initial={initial as never} />
    </NextIntlClientProvider>,
  );
}

describe("ConnectionsList", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.params = new URLSearchParams();
    m.startConnect.mockResolvedValue(null);
  });

  it("groups rows, shows used-in chips and the right action", () => {
    ui();
    expect(screen.getByText("Calendar & mail")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Manage Google Calendar" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect Outlook" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reconnect X" })).toBeTruthy();
    expect(screen.getByText("me@acme.com")).toBeTruthy();
    expect(screen.getByText("Joseph")).toBeTruthy();
    // A teammate's connection stays out of the main list.
    expect(screen.queryByText("Google Analytics")).toBeNull();
  });

  it("lists each Composio category as a group and every account of a connection", () => {
    const data = {
      configured: true,
      hiddenToolkits: [],
      connections: [
        row({
          provider: "hubspot",
          name: "HubSpot",
          category: "crm",
          categoryName: "CRM",
        }),
        row({
          provider: "x",
          name: "X",
          status: "connected",
          category: "social",
          accounts: [
            {
              id: "1",
              label: "@one",
              avatarUrl: null,
              projects: ["Launch"],
              bots: [BOT],
            },
            {
              id: "2",
              label: "@two",
              avatarUrl: null,
              projects: ["Other"],
              bots: [],
            },
          ],
          bots: [BOT],
        }),
      ],
    };
    ui(data);
    expect(screen.getByText("CRM")).toBeTruthy();
    expect(screen.getByText(/@one/)).toBeTruthy();
    expect(screen.getByText(/\+1 more/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Manage X" }));
    expect(screen.getByText("@two")).toBeTruthy();
    expect(screen.getByText("Other")).toBeTruthy();
    expect(screen.getByText("2 accounts")).toBeTruthy();
  });

  it("offers the MCP server in its own group, in the other direction", () => {
    ui();
    expect(screen.getByText("Connect your agent to Sokosumi")).toBeTruthy();
    expect(screen.getByText("Sokosumi MCP")).toBeTruthy();
  });

  it("shows teammates' connections under their own filter", () => {
    ui();
    fireEvent.click(screen.getByRole("radio", { name: "Shared by your team" }));
    expect(screen.getByText("Google Analytics")).toBeTruthy();
    expect(screen.getByText("Connected by Ada")).toBeTruthy();
    expect(screen.queryByText("Outlook")).toBeNull();
  });

  it("filters and searches", () => {
    ui();
    fireEvent.click(screen.getByRole("radio", { name: "Connected" }));
    expect(screen.queryByText("Outlook")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Available" }));
    expect(screen.getByText("Outlook")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "zzz" },
    });
    expect(screen.getByText("No connections match.")).toBeTruthy();
  });

  it("starts connect and returns to /connections", async () => {
    ui();
    fireEvent.click(screen.getByRole("button", { name: "Connect Outlook" }));
    await waitFor(() =>
      expect(m.startConnect).toHaveBeenCalledWith("outlook", {
        returnTo: "/connections?connected=outlook",
      }),
    );
  });

  it("confirms with what stops working, then disconnects and reloads", async () => {
    m.disconnect.mockResolvedValue({ ok: true, value: { disconnected: true } });
    m.list.mockResolvedValue({ ok: true, value: DATA });
    ui();
    fireEvent.click(
      screen.getByRole("button", { name: "Manage Google Calendar" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(
      screen.getByText(/Soko Bot, Calendar will stop reading it/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Disconnect" }).at(-1)!,
    );
    await waitFor(() =>
      expect(m.disconnect).toHaveBeenCalledWith({ provider: "googlecalendar" }),
    );
    await waitFor(() => expect(m.list).toHaveBeenCalled());
  });

  it("does not toast success when the provider return left the row unconnected", async () => {
    m.params = new URLSearchParams("connected=outlook");
    m.list.mockResolvedValue({ ok: true, value: DATA });
    ui();
    await waitFor(() =>
      expect(m.replace).toHaveBeenCalledWith("/connections", { scroll: false }),
    );
    const { toast } = await import("sonner");
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("hides the calendar and shows it again from the detail switch", () => {
    ui();
    fireEvent.click(
      screen.getByRole("button", { name: "Manage Google Calendar" }),
    );
    const toggle = screen.getByRole("switch", { name: "Show in calendar" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(document.cookie).toContain("c1");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("shows a retry state when the list could not load", () => {
    ui(null);
    expect(screen.getByRole("alert").textContent).toContain("Could not load");
  });

  it("sends Connect to Soko Bot setup when the service needs a Soko Bot first", () => {
    ui({
      configured: true,
      hiddenToolkits: [],
      connections: [
        row({
          provider: "gmail",
          name: "Gmail",
          manageHref: "/personal-assistant",
        }),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
    expect(m.push).toHaveBeenCalledWith("/personal-assistant");
    expect(m.startConnect).not.toHaveBeenCalled();
  });

  it("frees Connect again when Back returns from the provider", async () => {
    let settle = (_: null) => {};
    m.startConnect.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );
    ui();
    const connect = screen.getByRole("button", { name: "Connect Outlook" });
    fireEvent.click(connect);
    await waitFor(() => expect(connect.getAttribute("aria-busy")).toBe("true"));
    const back = new Event("pageshow") as PageTransitionEvent;
    Object.defineProperty(back, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(back);
    });
    expect(connect.getAttribute("aria-busy")).toBeNull();
    await act(async () => settle(null));
  });

  it("moves focus into the detail sheet", async () => {
    ui();
    const card = screen.getByRole("button", { name: "Outlook" });
    card.focus();
    fireEvent.click(card);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );
  });

  it("returns focus to the card when the detail sheet closes at once", async () => {
    ui();
    const card = screen.getByRole("button", { name: "Outlook" });
    card.focus();
    fireEvent.click(card);
    await screen.findByRole("dialog");
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(card));
  });
});
