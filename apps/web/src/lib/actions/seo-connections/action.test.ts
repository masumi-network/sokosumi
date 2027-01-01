import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  session: vi.fn(),
  github: vi.fn(),
  listIntegrations: vi.fn(),
  connect: vi.fn(),
  finalize: vi.fn(),
  disconnect: vi.fn(),
  saveKey: vi.fn(),
}));
vi.mock("@/lib/auth/route-session", async () => ({
  ...(await vi.importActual<typeof import("@/lib/auth/route-session")>(
    "@/lib/auth/route-session",
  )),
  readRouteSession: boundary.session,
}));
vi.mock("@/lib/services/soko-bot.service", () => ({
  sokoBotService: { listIntegrations: boundary.listIntegrations },
}));
vi.mock("@/lib/services/seo-connection.service", () => ({
  seoConnectionService: {
    github: boundary.github,
    connect: boundary.connect,
    finalize: boundary.finalize,
    disconnect: boundary.disconnect,
    saveKey: boundary.saveKey,
  },
}));

import { CoreApiRequestError } from "@/lib/clients/core.client";
import {
  connectSeoStatisticsAction,
  disconnectSeoStatisticsAction,
  finalizeSeoStatisticsAction,
  personalGithubAction,
  saveSeoConnectionKeyAction,
  seoGithubAction,
} from "./action";

const actor = { provider: "ga4", viewerId: "owner", organizationId: "org" };
beforeEach(() => {
  vi.clearAllMocks();
  boundary.session.mockResolvedValue({
    status: "authenticated",
    session: {
      user: { id: "owner" },
      session: { activeOrganizationId: "org" },
    },
  });
});
describe("SEO connection action trust boundary", () => {
  it.each([
    { user: { id: "another-owner" }, session: { activeOrganizationId: "org" } },
    { user: { id: "owner" }, session: { activeOrganizationId: "another-org" } },
  ])(
    "refuses stale viewer or workspace context before any provider operation",
    async (session) => {
      boundary.session.mockResolvedValue({ status: "authenticated", session });
      const outcomes = await Promise.all([
        connectSeoStatisticsAction({
          ...actor,
          callbackUrl: "https://preprod.sokosumi.com/seo/connections/callback",
        }),
        finalizeSeoStatisticsAction({ ...actor, sessionUri: "one-use" }),
        disconnectSeoStatisticsAction(actor),
        saveSeoConnectionKeyAction({
          ...actor,
          provider: "plausible",
          key: "secret",
        }),
      ]);
      for (const outcome of outcomes)
        expect(outcome).toMatchObject({
          ok: false,
          error: { status: 409, kind: "seo_viewer_changed" },
        });
      expect(boundary.connect).not.toHaveBeenCalled();
      expect(boundary.finalize).not.toHaveBeenCalled();
      expect(boundary.disconnect).not.toHaveBeenCalled();
      expect(boundary.saveKey).not.toHaveBeenCalled();
    },
  );

  it("preserves the Core status needed to distinguish retryable verification from fresh consent", async () => {
    boundary.finalize.mockRejectedValue(
      new CoreApiRequestError("Unavailable", { status: 503 }),
    );
    expect(
      await finalizeSeoStatisticsAction({
        ...actor,
        connectionId: "ca-native",
      }),
    ).toMatchObject({ ok: false, error: { status: 503 } });
    expect(boundary.finalize).toHaveBeenCalledWith(
      "ga4",
      "ca-native",
      undefined,
    );
  });

  it("sends a trimmed key to Core and never returns it, not even when Core refuses it", async () => {
    boundary.saveKey.mockRejectedValue(
      new CoreApiRequestError("Refused", { status: 422 }),
    );
    const outcome = await saveSeoConnectionKeyAction({
      ...actor,
      provider: "umami",
      key: " secret-key\n",
      address: " https://stats.example.com ",
    });
    expect(boundary.saveKey).toHaveBeenCalledWith("umami", {
      key: "secret-key",
      address: "https://stats.example.com",
    });
    expect(outcome).toMatchObject({ ok: false, error: { status: 422 } });
    expect(JSON.stringify(outcome)).not.toContain("secret-key");
  });

  it.each([
    { provider: "ga4", key: "secret" },
    { provider: "plausible", key: "two words" },
    { provider: "plausible", key: "" },
  ])("does not send $provider with the key '$key'", async (input) => {
    expect(
      await saveSeoConnectionKeyAction({ ...actor, ...input }),
    ).toMatchObject({ ok: false, error: { status: 422 } });
    expect(boundary.saveKey).not.toHaveBeenCalled();
  });

  it("starts no Google approval for a source that a key connects", async () => {
    expect(
      await connectSeoStatisticsAction({
        ...actor,
        provider: "plausible",
        callbackUrl: "https://preprod.sokosumi.com/seo/connections/callback",
      }),
    ).toMatchObject({ ok: false });
    expect(boundary.connect).not.toHaveBeenCalled();
  });
});

describe("GitHub setup for an audit", () => {
  const request = {
    viewerId: "owner",
    organizationId: "org",
    auditId: "9d97a4e6-189b-4151-93cc-51a0c4c6deea",
  };
  const empty = { githubAppConfigured: true, accounts: [], grant: null };
  const reader = {
    access: "read_only",
    installUrl: "https://github.com/apps/reader/installations/new",
  };
  const writer = {
    access: "read_write",
    installUrl: "https://github.com/apps/writer/installations/new",
  };

  it("returns only personal GitHub readiness and read consent options to Cuso", async () => {
    boundary.listIntegrations.mockResolvedValue({
      configured: true,
      githubApps: [writer, reader],
      githubManagedAvailable: true,
      integrations: [
        {
          provider: "github",
          status: "ACTIVE",
          githubAccess: "managed_read_only",
          name: "private",
        },
        { provider: "gmail", status: "ACTIVE" },
      ],
    });
    expect(await personalGithubAction({})).toEqual({
      ok: true,
      value: { connected: true, installUrl: reader.installUrl, managed: true },
    });
    expect(boundary.listIntegrations).toHaveBeenCalledWith();
  });

  it("only exposes the reader installation and keeps unrelated accounts private", async () => {
    boundary.github.mockResolvedValue(empty);
    boundary.listIntegrations.mockResolvedValue({
      configured: true,
      githubApps: [writer, reader],
      integrations: [{ provider: "gmail" }],
    });
    expect(await seoGithubAction(request)).toEqual({
      ok: true,
      value: { ...empty, installUrl: reader.installUrl },
    });
  });

  it("does not offer a writer when the reader is missing", async () => {
    boundary.github.mockResolvedValue(empty);
    boundary.listIntegrations.mockResolvedValue({
      configured: true,
      githubApps: [writer],
    });
    expect(await seoGithubAction(request)).toEqual({
      ok: true,
      value: { ...empty, githubAppConfigured: false },
    });
  });

  it("distinguishes a missing personal assistant from an unconfigured platform", async () => {
    boundary.github.mockResolvedValue(empty);
    boundary.listIntegrations.mockRejectedValue(
      new CoreApiRequestError("Soko Bot not found", { status: 404 }),
    );
    expect(await seoGithubAction(request)).toEqual({
      ok: true,
      value: { ...empty, needsAssistant: true },
    });
  });

  it.each([{ ...empty, accounts: [{ id: "mine", personal: true }] }])(
    "skips personal setup for %o",
    async (settings) => {
      boundary.github.mockResolvedValue(settings);
      expect(await seoGithubAction(request)).toEqual({
        ok: true,
        value: settings,
      });
      expect(boundary.listIntegrations).not.toHaveBeenCalled();
    },
  );
});

it("offers the viewer personal GitHub authorization even with another member's grant and no GitHub App", async () => {
  const settings = {
    githubAppConfigured: false,
    accounts: [],
    grant: {
      repository: "team/project",
      shared: true,
      canRevoke: false,
      available: true,
    },
  };
  boundary.github.mockResolvedValue(settings);
  boundary.listIntegrations.mockResolvedValue({
    configured: true,
    githubManagedAvailable: true,
    githubApps: [],
  });
  expect(
    await seoGithubAction({
      viewerId: "owner",
      organizationId: "org",
      auditId: "9d97a4e6-189b-4151-93cc-51a0c4c6deea",
    }),
  ).toEqual({ ok: true, value: { ...settings, managed: true } });
});
