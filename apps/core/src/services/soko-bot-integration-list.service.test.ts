import { beforeEach, describe, expect, it, vi } from "vitest";

const { findManyMock, getComposioMock, memberSokoBotMock, requireBotMock } =
  vi.hoisted(() => ({
    findManyMock: vi.fn(),
    getComposioMock: vi.fn(),
    memberSokoBotMock: vi.fn(),
    requireBotMock: vi.fn(),
  }));

vi.mock("@/lib/db/prisma", () => ({
  default: { sokoBotIntegration: { findMany: findManyMock } },
}));
const getAccount = vi.hoisted(() => vi.fn());
vi.mock("@/config/env", () => ({
  getEnv: () => ({
    GITHUB_READ_ONLY_APP_SLUG: "reader",
    COMPOSIO_GITHUB_READ_ONLY_AUTH_CONFIG_ID: "ac_read",
  }),
}));
vi.mock("@/clients/composio.client", () => ({
  getComposio: getComposioMock,
}));
vi.mock("@/helpers/soko-bot-resolver", () => ({
  ME_SOKO_BOT: { kind: "me" },
  memberSokoBot: memberSokoBotMock,
}));
vi.mock("@/services/soko-bot-integration-connection.service", () => ({
  requireBot: requireBotMock,
}));

import {
  listOptionalSokoBotIntegrations,
  listSokoBotIntegrations,
  listSokoBotIntegrationsForBot,
} from "./soko-bot-integration-list.service";

const ROW = {
  id: "row-1",
  provider: "gmail",
  name: "Work mail",
  logoUrl: null,
  status: "ACTIVE",
  connectedAt: null,
  lastIngestAt: null,
  lastError: null,
};

describe("Soko Bot integration listing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findManyMock.mockResolvedValue([ROW]);
    getComposioMock.mockResolvedValue(null);
  });

  it("shows the selected account access to the bot and omits config ids from install links", async () => {
    findManyMock.mockResolvedValue([
      {
        ...ROW,
        provider: "github",
        composioAccountId: "selected",
        pendingComposioAccountId: "pending",
      },
    ]);
    getComposioMock.mockResolvedValue({
      connectedAccounts: { get: getAccount },
    });
    getAccount.mockResolvedValue({
      id: "selected",
      status: "ACTIVE",
      isDisabled: false,
      toolkit: { slug: "github" },
      authConfig: {
        id: "ac_read",
        isDisabled: false,
        isComposioManaged: false,
      },
    });
    const result = await listSokoBotIntegrationsForBot("shared-bot");
    expect(result.integrations[0]).toMatchObject({ githubAccess: "read_only" });
    expect(result.githubApps).toEqual([
      {
        access: "read_only",
        installUrl: "https://github.com/apps/reader/installations/new",
      },
    ]);
    getAccount.mockRejectedValue(new Error("upstream failure"));
    expect(
      (await listSokoBotIntegrationsForBot("shared-bot")).integrations[0]
        .githubAccess,
    ).toBe("unavailable");
  });

  it("lists exactly the named bot's rows", async () => {
    const result = await listSokoBotIntegrationsForBot("shared-bot");
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sokoBotId: "shared-bot" } }),
    );
    expect(requireBotMock).not.toHaveBeenCalled();
    expect(result.integrations[0]).toMatchObject({
      provider: "gmail",
      name: "Work mail",
      status: "ACTIVE",
    });
  });

  it("keeps the me route on the member's own bot", async () => {
    requireBotMock.mockResolvedValue({ id: "personal-bot" });
    await listSokoBotIntegrations("member-1", "ws-1");
    expect(requireBotMock).toHaveBeenCalledWith("member-1", "ws-1");
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sokoBotId: "personal-bot" } }),
    );
  });

  it("lists the member's own bot's rows when present in the optional read", async () => {
    memberSokoBotMock.mockResolvedValue({ id: "personal-bot" });
    getComposioMock.mockResolvedValue({});

    const result = await listOptionalSokoBotIntegrations("member-1", "ws-1");

    expect(memberSokoBotMock).toHaveBeenCalledWith("member-1", "ws-1", {
      kind: "me",
    });
    expect(requireBotMock).not.toHaveBeenCalled();
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sokoBotId: "personal-bot" } }),
    );
    expect(result.configured).toBe(true);
    expect(result.integrations[0]).toMatchObject({
      provider: "gmail",
      status: "ACTIVE",
    });
  });

  it("returns disconnected featured providers when the member has no personal bot", async () => {
    memberSokoBotMock.mockResolvedValue(null);
    getComposioMock.mockResolvedValue({});

    const result = await listOptionalSokoBotIntegrations("member-1", "ws-1");

    expect(memberSokoBotMock).toHaveBeenCalledWith("member-1", "ws-1", {
      kind: "me",
    });
    expect(requireBotMock).not.toHaveBeenCalled();
    expect(findManyMock).not.toHaveBeenCalled();
    expect(result.configured).toBe(true);
    expect(result.integrations.map((i) => [i.provider, i.status])).toEqual([
      ["gmail", "DISCONNECTED"],
      ["googlecalendar", "DISCONNECTED"],
      ["outlook", "DISCONNECTED"],
    ]);
  });
});
