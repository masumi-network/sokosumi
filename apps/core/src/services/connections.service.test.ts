import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  seo: vi.fn(),
  social: vi.fn(),
  ads: vi.fn(),
  bots: vi.fn(),
  bot: vi.fn(),
  own: vi.fn(),
  available: vi.fn(),
  enabled: { value: true },
  manage: vi.fn(),
  identity: vi.fn(),
  user: vi.fn(),
  catalog: vi.fn(),
  composioGet: vi.fn(),
}));

vi.mock("@/clients/composio.client", () => ({
  getComposio: () => ({ connectedAccounts: { get: m.composioGet } }),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    seoConnection: { findMany: m.seo },
    projectSocialConnection: { findMany: m.social },
    projectAdConnection: { findMany: m.ads },
    sokoBot: { findMany: m.bots },
    user: { findMany: m.user },
  },
}));
vi.mock("@/services/soko-bot-integration-list.service", () => ({
  listSokoBotIntegrationsForBot: m.bot,
}));
vi.mock("@/config/env", () => ({
  getEnv: () => ({ SOKO_BOT_ENABLED: m.enabled.value }),
}));
vi.mock("@/services/soko-bot-availability.service", () => ({
  getSokoBotAvailability: m.available,
}));
vi.mock("@/helpers/soko-bot-resolver", () => ({
  ME_SOKO_BOT: { kind: "me" },
  memberSokoBot: m.own,
}));
vi.mock("@/services/soko-bot-integrations.service", () => ({
  listSokoBotIntegrationCatalog: m.catalog,
}));
vi.mock("@/services/company.service", () => ({ managesCompany: m.manage }));
vi.mock("@/lib/seo/google-account-identity", () => ({
  readGoogleAccountIdentity: m.identity,
}));

import { type ConnectionView, listConnections } from "./connections.service";

const find = (list: ConnectionView[], p: string, owner = "you") =>
  list.find((c) => c.provider === p && c.owner === owner);

const MINE = "sokosumi:user:u1";
const THEIRS = "sokosumi:user:u2";
const social = (o: object) => ({
  id: "s",
  provider: "x",
  status: "active",
  connectedAt: null,
  connectorUserId: MINE,
  externalAccountId: "a",
  externalHandle: "pat",
  displayName: "Pat",
  avatarUrl: "https://img/pat.png",
  project: { id: "p1", name: "Launch" },
  ...o,
});

describe("listConnections", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.composioGet.mockResolvedValue({
      toolkit: { name: "LinkedIn", slug: "linkedin" },
      state: { val: { access_token: "secret", username: "pat-li" } },
    });
    m.manage.mockResolvedValue(false);
    m.own.mockResolvedValue({ id: "bot-1" });
    m.enabled.value = true;
    m.available.mockResolvedValue({ disabled: false });
    m.identity.mockResolvedValue({ email: "me@acme.com" });
    m.user.mockResolvedValue([{ id: "u2", name: "Ada" }]);
    m.catalog.mockResolvedValue({
      entries: [
        {
          provider: "notion",
          name: "Notion",
          description: "Pages",
          logoUrl: "https://logo/notion.png",
          kinds: [],
          categories: ["Productivity & Project Management"],
        },
        {
          provider: "hubspot",
          name: "HubSpot",
          description: null,
          logoUrl: null,
          kinds: [],
          categories: ["CRM"],
        },
      ],
      hidden: [
        { provider: "obscure", name: "Obscure", reason: "not-one-click" },
      ],
    });
    m.bot.mockResolvedValue({
      configured: true,
      integrations: [
        {
          id: "row-1",
          composioAccountId: "ca-1",
          sokoBotId: "bot-1",
          provider: "googlecalendar",
          name: "Google Calendar",
          logoUrl: null,
          status: "ACTIVE",
          connectedAt: null,
        },
        {
          id: "row-2",
          composioAccountId: "ca-2",
          sokoBotId: "bot-1",
          provider: "gmail",
          name: "Gmail",
          logoUrl: null,
          status: "FAILED",
          connectedAt: null,
        },
        {
          id: "row-3",
          composioAccountId: "ca-3",
          sokoBotId: "bot-1",
          provider: "linkedin",
          name: "LinkedIn",
          logoUrl: null,
          status: "ACTIVE",
          connectedAt: null,
        },
        {
          provider: "outlook",
          name: "Outlook",
          logoUrl: null,
          status: "DISCONNECTED",
          connectedAt: null,
        },
      ],
    });
    m.bots.mockResolvedValue([
      {
        id: "bot-1",
        name: "Joseph",
        avatarImageUrl: null,
        avatarSeed: null,
        userId: "u1",
        projectId: null,
      },
      {
        id: "bot-2",
        name: "Launcher",
        avatarImageUrl: null,
        avatarSeed: null,
        userId: null,
        projectId: "p1",
      },
      {
        id: "bot-3",
        name: "Other",
        avatarImageUrl: null,
        avatarSeed: null,
        userId: null,
        projectId: "p9",
      },
    ]);
    m.seo.mockResolvedValue([
      {
        id: "seo-1",
        provider: "search_console",
        userId: "u1",
        status: "ACTIVE",
        composioAccountId: "c1",
        accountEmail: "a@b.co",
        accountPictureUrl: null,
        connectedAt: null,
      },
    ]);
    m.social.mockResolvedValue([
      social({ id: "s1" }),
      social({
        id: "s2",
        externalAccountId: "b",
        externalHandle: "second",
        project: { id: "p1", name: "Launch" },
      }),
      social({
        id: "s3",
        externalAccountId: "b",
        externalHandle: "second",
        project: { id: "p9", name: "Other" },
      }),
      social({
        id: "s4",
        provider: "linkedin",
        status: "reauthorization_required",
      }),
    ]);
    m.ads.mockResolvedValue([]);
  });

  it("merges every source with status, usage and the whole catalog", async () => {
    const { connections, hiddenToolkits } = await listConnections("u1", "w1");
    expect(find(connections, "googlecalendar")).toMatchObject({
      status: "connected",
      category: "calendar-mail",
      connectionId: "row-1",
    });
    expect(
      find(connections, "googlecalendar")?.usedBy.map((u) => u.feature),
    ).toEqual(["soko-bot", "calendar", "contacts"]);
    expect(find(connections, "gmail")).toMatchObject({
      status: "needs_reconnect",
      needsReconnect: true,
    });
    expect(find(connections, "outlook")?.status).toBe("not_connected");
    expect(find(connections, "notion")).toMatchObject({
      category: "productivity",
      categoryName: "Projects & productivity",
      logoUrl: "https://logo/notion.png",
      status: "not_connected",
    });
    expect(find(connections, "hubspot")?.categoryName).toBe("CRM & sales");
    expect(find(connections, "notion")?.usedBy).toHaveLength(1);
    expect(hiddenToolkits).toEqual([
      { provider: "obscure", name: "Obscure", reason: "not-one-click" },
    ]);
  });

  it("shows each account with its projects and the Soko Bots that can use it", async () => {
    const { connections } = await listConnections("u1", "w1");
    const x = find(connections, "x");
    expect(x?.accounts.map((a) => [a.label, a.projects])).toEqual([
      ["@pat", ["Launch"]],
      ["@second", ["Launch", "Other"]],
    ]);
    expect(x?.accounts[0]?.avatarUrl).toBe("https://img/pat.png");
    // own personal bot + the project's bot; never another project's bot
    expect(x?.accounts[0]?.bots.map((b) => b.name)).toEqual([
      "Joseph",
      "Launcher",
    ]);
    expect(x?.accounts[1]?.bots.map((b) => b.name)).toEqual([
      "Joseph",
      "Launcher",
      "Other",
    ]);
    expect(find(connections, "x")?.bots.map((b) => b.name)).toEqual([
      "Joseph",
      "Launcher",
      "Other",
    ]);
    expect(
      connections.find(
        (c) => c.provider === "linkedin" && c.source === "social",
      )?.status,
    ).toBe("needs_reconnect");
    expect(find(connections, "search_console")).toMatchObject({
      status: "connected",
      accountLabel: "a@b.co",
    });
  });

  it("labels a Google account and names the bot behind a Composio row", async () => {
    const { connections } = await listConnections("u1", "w1");
    const calendar = find(connections, "googlecalendar");
    expect(calendar?.accounts[0]?.label).toBe("me@acme.com");
    expect(calendar?.accounts[0]?.bots.map((b) => b.name)).toEqual(["Joseph"]);
  });

  it("fills the account from the Composio account's identity, never a secret or the toolkit name", async () => {
    m.identity.mockResolvedValue(null);
    const integration = (provider: string, id: string) => ({
      id,
      composioAccountId: `fresh-${id}`,
      sokoBotId: "bot-1",
      provider,
      name: provider,
      logoUrl: null,
      status: "ACTIVE",
      connectedAt: null,
    });
    m.bot.mockResolvedValue({
      configured: true,
      integrations: [
        integration("googlecalendar", "r1"),
        integration("linkedin", "r2"),
      ],
    });
    const { connections } = await listConnections("u1", "w1");
    // Google shares nothing, so the connected account's own identity is used
    expect(find(connections, "googlecalendar")?.accountLabel).toBe("pat-li");
    expect(find(connections, "linkedin")?.accounts[0]?.label).toBe("pat-li");
  });

  it("reads only the caller's own rows for a member", async () => {
    await listConnections("u1", "w1");
    expect(m.social.mock.calls[0]?.[0].where).toMatchObject({
      connectorUserId: MINE,
      project: { workspaceId: "w1" },
    });
    expect(m.seo).toHaveBeenCalledWith({
      where: { workspaceId: "w1", userId: "u1" },
    });
  });

  it("adds teammates' connections, named, for an owner or admin", async () => {
    m.manage.mockResolvedValue(true);
    m.social.mockResolvedValue([
      social({ id: "t1", provider: "linkedin", connectorUserId: THEIRS }),
    ]);
    m.seo.mockResolvedValue([
      {
        id: "t2",
        provider: "ga4",
        userId: "u2",
        status: "ACTIVE",
        composioAccountId: "c2",
        accountEmail: "ada@acme.com",
        accountPictureUrl: null,
        connectedAt: null,
      },
    ]);
    const { connections } = await listConnections("u1", "w1");
    const team = connections.filter((c) => c.owner === "team");
    expect(team.map((c) => [c.provider, c.ownerName])).toEqual([
      ["linkedin", "Ada"],
      ["ga4", "Ada"],
    ]);
  });

  it("lists everything without a Soko Bot, and its services open Soko Bot setup", async () => {
    m.own.mockResolvedValue(null);
    m.bot.mockResolvedValue({
      configured: true,
      integrations: [
        {
          provider: "gmail",
          name: "Gmail",
          logoUrl: null,
          status: "DISCONNECTED",
          connectedAt: null,
        },
      ],
    });
    const { connections } = await listConnections("u1", "w1");
    expect(m.bot).toHaveBeenCalledWith(null);
    expect(find(connections, "gmail")).toMatchObject({
      status: "not_connected",
      manageHref: "/personal-assistant",
    });
    expect(find(connections, "notion")?.manageHref).toBe("/personal-assistant");
    expect(find(connections, "x")?.manageHref).toBe("/social");
  });

  it("connects a Soko Bot service in place when the caller has a Soko Bot", async () => {
    const { connections } = await listConnections("u1", "w1");
    expect(m.bot).toHaveBeenCalledWith("bot-1");
    expect(find(connections, "outlook")?.manageHref).toBeNull();
    expect(find(connections, "notion")?.manageHref).toBeNull();
  });

  it.each([
    ["switched off", () => (m.enabled.value = false)],
    [
      "paused by an administrator",
      () => m.available.mockResolvedValue({ disabled: true }),
    ],
  ])(
    "leaves Soko Bot services out without a Soko Bot while it is %s",
    async (_, arrange) => {
      m.own.mockResolvedValue(null);
      arrange();
      const { connections } = await listConnections("u1", "w1");
      expect(connections.some((c) => c.source === "composio")).toBe(false);
      expect(find(connections, "x")?.manageHref).toBe("/social");
    },
  );
});
