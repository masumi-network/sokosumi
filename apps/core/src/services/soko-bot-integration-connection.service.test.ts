import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  memberSokoBot: vi.fn(),
  memberRole: vi.fn(),
  botUpdate: vi.fn(),
  lockIntegration: vi.fn(),
  find: vi.fn(),
  upsert: vi.fn(),
  updateMany: vi.fn(),
  deleteRow: vi.fn(),
  link: vi.fn(),
  get: vi.fn(),
  remove: vi.fn(),
  getAuthConfig: vi.fn(),
  proxy: vi.fn(),
  listAuthConfigs: vi.fn(),
  createAuthConfig: vi.fn(),
  getToolkit: vi.fn(),
  getComposio: vi.fn(),
  env: {} as Record<string, string | undefined>,
  followUpConnectedApp: vi.fn(),
  clearStoredCalendar: vi.fn(),
  pending: [] as Promise<unknown>[],
}));
vi.mock("@/config/env", () => ({ getEnv: () => mocks.env }));
// The follow-up runs after the response; each test awaits it so its import
// cannot finish in the next file, without this file's mocks.
vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((work: Promise<unknown>) => mocks.pending.push(work)),
}));
vi.mock("@/services/connected-calendar-store", () => ({
  clearStoredCalendar: mocks.clearStoredCalendar,
}));
vi.mock("@/services/soko-bot-watches.service", () => ({
  followUpConnectedApp: mocks.followUpConnectedApp,
}));
vi.mock("@/helpers/soko-bot-resolver", () => ({
  ME_SOKO_BOT: { kind: "me" },
  memberSokoBot: mocks.memberSokoBot,
}));
vi.mock("@/lib/db/prisma", () => {
  const client = {
    member: { findFirst: mocks.memberRole },
    sokoBot: { update: mocks.botUpdate },
    $queryRaw: mocks.lockIntegration,
    sokoBotIntegration: {
      findUnique: mocks.find,
      upsert: mocks.upsert,
      updateMany: mocks.updateMany,
      delete: mocks.deleteRow,
    },
    // An active connection schedules its contact capture.
    contactCaptureState: { deleteMany: vi.fn(), upsert: vi.fn() },
  };
  return {
    default: {
      ...client,
      $transaction: (operation: (tx: typeof client) => unknown) =>
        operation(client),
    },
  };
});
vi.mock("@/clients/composio.client", () => ({
  getComposio: () => mocks.getComposio(),
}));

import {
  connectSokoBotIntegration,
  disconnectSokoBotIntegration,
  finalizeSokoBotIntegration,
} from "./soko-bot-integration-connection.service";

// Meta ads are off (META_ADS_OFFERED); these cover the flow for when it is on.
vi.mock("@sokosumi/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/utils")>()),
  META_ADS_OFFERED: true,
}));

const WORKSPACE_ID = "workspace";
const SHARED_BOT = { id: "bot", userId: null, workspaceId: WORKSPACE_ID };
const PERSONAL_BOT = { id: "bot", userId: "owner", workspaceId: WORKSPACE_ID };
const BY_ID = { kind: "id", sokoBotId: "bot" } as const;
const ROLES: Record<string, string> = {
  connector: "member",
  other: "member",
  admin: "admin",
  orgOwner: "owner",
};

function connect(userId: string, provider = "gmail") {
  return connectSokoBotIntegration({
    userId,
    workspaceId: WORKSPACE_ID,
    provider,
    returnUrl: "https://app.example/return",
    selector: BY_ID,
  });
}

function finalize(userId: string) {
  return finalizeSokoBotIntegration({
    userId,
    workspaceId: WORKSPACE_ID,
    provider: "gmail",
    selector: BY_ID,
  });
}

afterEach(async () => {
  await Promise.all(mocks.pending);
  mocks.pending.length = 0;
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env = {};
  mocks.getComposio.mockReturnValue({
    connectedAccounts: {
      link: mocks.link,
      get: mocks.get,
      delete: mocks.remove,
    },
    toolkits: { get: mocks.getToolkit },
    tools: { proxyExecute: mocks.proxy },
    authConfigs: {
      get: mocks.getAuthConfig,
      list: mocks.listAuthConfigs,
      create: mocks.createAuthConfig,
    },
  });
  mocks.listAuthConfigs.mockResolvedValue({
    items: [
      {
        id: "auth-gmail",
        toolkit: { slug: "gmail" },
        isComposioManaged: true,
      },
    ],
  });
  mocks.createAuthConfig.mockResolvedValue({ id: "created" });
  mocks.getToolkit.mockResolvedValue({ name: "Gmail", meta: {} });
  mocks.memberSokoBot.mockResolvedValue(SHARED_BOT);
  mocks.memberRole.mockImplementation(
    async (args: { where: { userId: string } }) => {
      const role = ROLES[args.where.userId];
      return role ? { role } : null;
    },
  );
  mocks.botUpdate.mockResolvedValue({ id: "bot" });
  mocks.find.mockResolvedValue({
    id: "integration",
    composioAccountId: "selected",
    pendingComposioAccountId: null,
    connectorUserId: "connector",
  });
  mocks.link.mockResolvedValue({
    id: "replacement",
    redirectUrl: "https://connect.example/oauth",
  });
  mocks.get.mockResolvedValue({
    id: "replacement",
    status: "ACTIVE",
    toolkit: { slug: "gmail" },
    isDisabled: false,
  });
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.remove.mockResolvedValue({});
  mocks.deleteRow.mockResolvedValue({
    composioAccountId: "selected",
    pendingComposioAccountId: null,
  });
});

describe("connecting a shared Soko Bot's integration", () => {
  it("resolves the bot by id and records the connecting member", async () => {
    mocks.find.mockResolvedValue(null);
    await expect(connect("other")).resolves.toEqual({
      redirectUrl: "https://connect.example/oauth",
    });
    expect(mocks.memberSokoBot).toHaveBeenCalledWith(
      "other",
      WORKSPACE_ID,
      BY_ID,
    );
    expect(mocks.upsert.mock.calls[0][0].create).toMatchObject({
      connectorUserId: "other",
      status: "PENDING",
    });
    expect(mocks.memberRole).not.toHaveBeenCalled();
  });

  it("rechecks the shared bot under its lock without an owner filter", async () => {
    mocks.find.mockResolvedValue(null);
    await connect("other");
    const where = mocks.botUpdate.mock.calls[0][0].where;
    expect(where).toEqual({
      id: "bot",
      workspaceId: WORKSPACE_ID,
      archivedAt: null,
      deletedAt: null,
    });
  });

  it.each(["connector", "admin", "orgOwner"])(
    "lets %s replace the connected account",
    async (caller) => {
      await expect(connect(caller)).resolves.toEqual({
        redirectUrl: "https://connect.example/oauth",
      });
      expect(mocks.upsert.mock.calls[0][0].update).toMatchObject({
        pendingComposioAccountId: "replacement",
      });
    },
  );

  it.each(["other", "stranger"])(
    "refuses %s replacing someone else's account and drops the new authorization",
    async (caller) => {
      await expect(connect(caller)).rejects.toMatchObject({ status: 403 });
      expect(mocks.upsert).not.toHaveBeenCalled();
      expect(mocks.remove).toHaveBeenCalledWith("replacement");
    },
  );
});

describe("finalizing a shared Soko Bot's integration", () => {
  it("promotes a replacement only for the connector or an admin, and hands it over", async () => {
    mocks.find.mockResolvedValue({
      id: "integration",
      composioAccountId: "selected",
      pendingComposioAccountId: "replacement",
      connectorUserId: "connector",
    });
    await expect(finalize("other")).rejects.toMatchObject({ status: 403 });
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();

    await expect(finalize("admin")).resolves.toBe("ACTIVE");
    expect(mocks.updateMany.mock.calls[0][0].data).toMatchObject({
      composioAccountId: "replacement",
      connectorUserId: "admin",
    });
    // Another account's calendar starts a new stored copy.
    expect(mocks.clearStoredCalendar).toHaveBeenCalledWith(
      ["integration"],
      expect.anything(),
    );
  });

  it("lets any member finish a first connection and keeps its connector", async () => {
    mocks.find.mockResolvedValue({
      id: "integration",
      composioAccountId: "replacement",
      pendingComposioAccountId: null,
      connectorUserId: "connector",
    });
    await expect(finalize("other")).resolves.toBe("ACTIVE");
    expect(mocks.updateMany.mock.calls[0][0].data).not.toHaveProperty(
      "connectorUserId",
    );
    expect(mocks.memberRole).not.toHaveBeenCalled();
  });
});

describe("disconnecting a shared Soko Bot's integration", () => {
  it("lets any member disconnect, whoever connected it", async () => {
    await disconnectSokoBotIntegration({
      userId: "other",
      workspaceId: WORKSPACE_ID,
      provider: "gmail",
      selector: BY_ID,
    });
    expect(mocks.deleteRow).toHaveBeenCalledOnce();
    expect(mocks.remove).toHaveBeenCalledWith("selected");
    expect(mocks.memberRole).not.toHaveBeenCalled();
  });
});

describe("a personal Soko Bot", () => {
  it("keeps the owner filter and never reads a role", async () => {
    mocks.memberSokoBot.mockResolvedValue(PERSONAL_BOT);
    mocks.find.mockResolvedValue({
      id: "integration",
      composioAccountId: "selected",
      pendingComposioAccountId: null,
      connectorUserId: null,
    });
    await connectSokoBotIntegration({
      userId: "owner",
      workspaceId: WORKSPACE_ID,
      provider: "gmail",
      returnUrl: "https://app.example/return",
    });
    expect(mocks.memberSokoBot).toHaveBeenCalledWith("owner", WORKSPACE_ID, {
      kind: "me",
    });
    expect(mocks.botUpdate.mock.calls[0][0].where).toMatchObject({
      userId: "owner",
    });
    expect(mocks.memberRole).not.toHaveBeenCalled();
  });
});

describe("choosing the Composio auth config", () => {
  const linkedAuthConfigId = () => mocks.link.mock.calls[0][1];

  it("keeps TikTok OAuth in workspace-gated Project Social", async () => {
    await expect(connect("connector", "TikTok")).rejects.toThrow(
      "Connect TikTok in Project Social",
    );
    expect(mocks.link).not.toHaveBeenCalled();
  });

  it("reuses the managed config for other toolkits", async () => {
    await connect("connector");
    expect(linkedAuthConfigId()).toBe("auth-gmail");
    expect(mocks.createAuthConfig).not.toHaveBeenCalled();
  });

  it("creates a managed config for other toolkits when none exists", async () => {
    mocks.listAuthConfigs.mockResolvedValue({ items: [] });
    await connect("connector");
    expect(linkedAuthConfigId()).toBe("created");
    expect(mocks.createAuthConfig).toHaveBeenCalledWith("gmail", {
      type: "use_composio_managed_auth",
      name: "sokosumi-gmail",
    });
  });

  it("links X through the Project socials auth config when Composio manages none", async () => {
    mocks.env = { COMPOSIO_X_AUTH_CONFIG_ID: "ac_x" };
    mocks.listAuthConfigs.mockResolvedValue({ items: [] });
    await connect("connector", "twitter");
    expect(linkedAuthConfigId()).toBe("ac_x");
    expect(mocks.createAuthConfig).not.toHaveBeenCalled();
  });

  it.each([
    ["googleads", "Google Ads"],
    ["metaads", "Meta Ads"],
  ])("refuses %s before anything else happens", async (provider, name) => {
    await expect(connect("connector", provider)).rejects.toMatchObject({
      message: `${name} is connected on the Project's Ads page; your Soko Bot uses that account`,
    });
    expect(mocks.memberSokoBot).not.toHaveBeenCalled();
    expect(mocks.getComposio).not.toHaveBeenCalled();
    expect(mocks.getToolkit).not.toHaveBeenCalled();
    expect(mocks.listAuthConfigs).not.toHaveBeenCalled();
    expect(mocks.createAuthConfig).not.toHaveBeenCalled();
    expect(mocks.link).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe("GitHub App consent", () => {
  const github = {
    userId: "connector",
    workspaceId: WORKSPACE_ID,
    provider: "github",
    returnUrl: "https://app.example/return",
    selector: BY_ID,
  };
  beforeEach(() => {
    mocks.env = {
      GITHUB_READ_ONLY_APP_SLUG: "reader",
      GITHUB_READ_WRITE_APP_SLUG: "writer",
      COMPOSIO_GITHUB_READ_ONLY_AUTH_CONFIG_ID: "ac_read",
      COMPOSIO_GITHUB_READ_WRITE_AUTH_CONFIG_ID: "ac_write",
    };
    mocks.getAuthConfig.mockImplementation(async (id: string) => ({
      id,
      toolkit: { slug: "github" },
      isComposioManaged: false,
      status: "ENABLED",
    }));
  });

  it.each([
    [undefined, "ac_read"],
    ["read_only", "ac_read"],
    ["read_write", "ac_write"],
  ] as const)(
    "links only the configured GitHub App for %s",
    async (githubAccess, id) => {
      await connectSokoBotIntegration({ ...github, githubAccess });
      expect(mocks.link).toHaveBeenCalledWith(
        "sokobot:bot",
        id,
        expect.objectContaining({ allowMultiple: true }),
      );
      expect(mocks.listAuthConfigs).not.toHaveBeenCalled();
    },
  );

  it("requires a personal bot and explicit choice for managed GitHub", async () => {
    const input = { ...github, githubAccess: "managed_read_only" as const };
    await expect(connectSokoBotIntegration(input)).rejects.toThrow(
      /personal assistant/,
    );
    expect(mocks.link).not.toHaveBeenCalled();
    mocks.memberSokoBot.mockResolvedValue({
      ...PERSONAL_BOT,
      userId: "connector",
    });
    mocks.env = {};
    mocks.listAuthConfigs.mockResolvedValue({
      items: [
        {
          id: "managed",
          toolkit: { slug: "github" },
          isComposioManaged: true,
          status: "ENABLED",
        },
      ],
    });
    await connectSokoBotIntegration(input);
    expect(mocks.link).toHaveBeenCalledWith(
      "sokobot:bot",
      "managed",
      expect.anything(),
    );
    mocks.get.mockResolvedValue({
      id: "selected",
      toolkit: { slug: "github" },
      status: "ACTIVE",
      isDisabled: false,
      authConfig: { id: "managed", isDisabled: false, isComposioManaged: true },
    });
    await expect(finalizeSokoBotIntegration(github)).resolves.toBe("ACTIVE");
    expect(mocks.proxy).not.toHaveBeenCalled();
  });

  it.each(["missing", "duplicate", "managed"])(
    "refuses a %s configuration without falling back to broad OAuth",
    async (problem) => {
      if (problem === "missing")
        mocks.env.GITHUB_READ_ONLY_APP_SLUG = undefined;
      if (problem === "duplicate")
        mocks.env.COMPOSIO_GITHUB_READ_ONLY_AUTH_CONFIG_ID = "ac_write";
      if (problem === "managed")
        mocks.getAuthConfig.mockResolvedValue({
          id: "ac_read",
          toolkit: { slug: "github" },
          status: "ENABLED",
          isComposioManaged: true,
        });
      await expect(connectSokoBotIntegration(github)).rejects.toThrow(/GitHub/);
      expect(mocks.link).not.toHaveBeenCalled();
      expect(mocks.createAuthConfig).not.toHaveBeenCalled();
    },
  );

  it.each([
    "legacy",
    "wrong app",
    "write",
    "missing permission",
    "extra permission",
    "no installation",
    "valid",
    "writer",
  ])("checks GitHub before promoting a replacement (%s)", async (scenario) => {
    mocks.find.mockResolvedValue({
      id: "i",
      composioAccountId: "selected",
      pendingComposioAccountId: "replacement",
      connectorUserId: "connector",
    });
    mocks.get.mockResolvedValue({
      id: "replacement",
      toolkit: { slug: "github" },
      status: "ACTIVE",
      isDisabled: false,
      authConfig: {
        id:
          scenario === "legacy"
            ? "old"
            : scenario === "writer"
              ? "ac_write"
              : "ac_read",
        isComposioManaged: false,
        isDisabled: false,
      },
    });
    const level = scenario === "writer" ? "write" : "read";
    const installations =
      scenario === "no installation"
        ? []
        : [
            {
              app_slug:
                scenario === "wrong app" || scenario === "writer"
                  ? "writer"
                  : "reader",
              permissions: {
                metadata: "read",
                contents: scenario === "write" ? "write" : level,
                ...(scenario === "missing permission" ? {} : { issues: level }),
                ...(scenario === "extra permission"
                  ? { administration: "read" }
                  : {}),
                pull_requests: level,
              },
            },
          ];
    mocks.proxy.mockResolvedValue({
      status: 200,
      data: { total_count: installations.length, installations },
    });
    const result = finalizeSokoBotIntegration(github);
    if (scenario === "valid" || scenario === "writer") {
      await expect(result).resolves.toBe("ACTIVE");
      expect(mocks.updateMany.mock.calls[0][0].data.composioAccountId).toBe(
        "replacement",
      );
    } else {
      await expect(result).rejects.toThrow(/GitHub/);
      expect(mocks.updateMany).not.toHaveBeenCalled();
      expect(mocks.remove).not.toHaveBeenCalled();
    }
  });
});
