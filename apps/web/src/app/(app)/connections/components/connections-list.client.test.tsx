import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  it.each([
    ["unavailable", "Could not verify GitHub access"],
    ["read_only", "Read only · GitHub App"],
    ["read_write", "Read and write"],
  ])("shows the verified GitHub state for %s", (githubAccess, label) => {
    ui({
      configured: true,
      hiddenToolkits: [],
      connections: [
        row({
          provider: "github",
          name: "GitHub",
          status: "connected",
          githubAccess,
        }),
      ],
    });
    expect(screen.getByText(label)).toBeTruthy();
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

  it("links to assistant setup instead of claiming GitHub is unavailable for a member without a bot", () => {
    ui({
      ...(DATA as object),
      needsPersonalAssistant: true,
      githubApps: [],
      connections: [row({ provider: "github", name: "GitHub" })],
    });
    expect(
      screen
        .getByRole("link", { name: "Set up assistant" })
        .getAttribute("href"),
    ).toBe("/personal-assistant");
  });

  it("keeps the GitHub permission choice on Connections when arriving from SEO", async () => {
    m.params = new URLSearchParams("provider=github");
    ui({
      ...(DATA as object),
      githubApps: [
        {
          access: "read_only",
          installUrl: "https://github.com/apps/reader/installations/new",
        },
      ],
      connections: [row({ provider: "github", name: "GitHub" })],
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect GitHub" }));
    expect(
      await screen.findByText(/your personal GitHub connection/),
    ).toBeTruthy();
    expect(m.startConnect).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Continue to authorization" }),
    );
    await waitFor(() =>
      expect(m.startConnect).toHaveBeenCalledWith("github", {
        githubAccess: "read_only",
        returnTo: "/connections?connected=github",
      }),
    );
  });

  it("prefers GitHub restrictions and only requests managed authorization after the viewer chooses it", async () => {
    ui({
      ...(DATA as object),
      githubManagedAvailable: true,
      githubApps: [
        {
          access: "read_only",
          installUrl: "https://github.com/apps/reader/installations/new",
        },
      ],
      connections: [row({ provider: "github", name: "GitHub" })],
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect GitHub" }));
    expect(
      (await screen.findByRole("radio", { name: /Read only/ })).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: /Standard/ }));
    expect(
      screen.getByText(/GitHub may give Composio write access/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: /Choose repositories/ }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Continue to authorization" }),
    );
    await waitFor(() =>
      expect(m.startConnect).toHaveBeenCalledWith("github", {
        githubAccess: "managed_read_only",
        returnTo: "/connections?connected=github",
      }),
    );
  });

  it("explains setup before a user tries to connect an unavailable GitHub App", () => {
    ui({
      ...(DATA as object),
      githubApps: [],
      connections: [row({ provider: "github", name: "GitHub" })],
    });
    expect(screen.getByText(/GitHub access is not configured/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Connect GitHub" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("warns before removing a GitHub account when setup is unavailable", async () => {
    ui({
      ...(DATA as object),
      githubApps: [],
      connections: [
        row({ provider: "github", name: "GitHub", status: "connected" }),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Manage GitHub" }));
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect(screen.getByText(/won’t be able to reconnect/)).toBeTruthy();
    expect(m.disconnect).not.toHaveBeenCalled();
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

  it("arrives filtered to ?provider= without starting a connect", () => {
    for (const status of ["connected", "not_connected", "needs_reconnect"]) {
      m.params = new URLSearchParams("provider=github");
      const view = ui({
        configured: true,
        hiddenToolkits: [],
        connections: [
          row({ provider: "github", name: "GitHub", status }),
          row({ provider: "outlook", name: "Outlook" }),
        ],
      });
      expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe(
        "GitHub",
      );
      expect(screen.getByText("GitHub")).toBeTruthy();
      expect(screen.queryByText("Outlook")).toBeNull();
      view.unmount();
    }
    expect(m.startConnect).not.toHaveBeenCalled();
  });

  it("follows ?provider= across navigations until the search is edited", () => {
    const tree = () => (
      <NextIntlClientProvider locale="en" messages={messages}>
        <ConnectionsList initial={DATA} />
      </NextIntlClientProvider>
    );
    const search = () => screen.getByRole<HTMLInputElement>("searchbox");
    const view = render(tree());
    const go = (query: string) => {
      window.history.replaceState(null, "", `/connections?${query}`);
      m.params = new URLSearchParams(query);
      view.rerender(tree());
    };

    fireEvent.click(screen.getByRole("radio", { name: "Connected" }));
    go("provider=outlook");
    expect(search().value).toBe("Outlook");
    expect(screen.getByText("Outlook")).toBeTruthy();

    // Plain navigation drops an untouched prefill.
    go("");
    expect(search().value).toBe("");

    go("provider=outlook");
    fireEvent.change(search(), { target: { value: "goog" } });
    expect(window.location.search).toBe("");
    go("");
    expect(search().value).toBe("goog");

    // The same link applies again, and clearing stays cleared.
    go("provider=outlook");
    expect(search().value).toBe("Outlook");
    fireEvent.change(search(), { target: { value: "" } });
    go("");
    expect(search().value).toBe("");
    expect(screen.getByText("Google Calendar")).toBeTruthy();
  });

  it("shows a retry state when the list could not load", () => {
    ui(null);
    expect(screen.getByRole("alert").textContent).toContain("Could not load");
  });
});
