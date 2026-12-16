import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectSokoBotIntegration,
  cusoFind,
  finalizeSokoBotIntegration,
  integrationFindMany,
  projectFindUnique,
  projectUpdate,
  resetCmoServiceMocks,
  sokoBotFindUnique,
} from "@/test-fixtures/cmo-service";

vi.mock(
  "@/lib/db/prisma",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.prisma,
);
vi.mock(
  "@/services/social-posts.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.socialPosts,
);
vi.mock(
  "@/services/soko-bot-shared-create.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.sharedCreate,
);
vi.mock(
  "@/services/soko-bot-control-plane.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.controlPlane,
);
vi.mock(
  "@/helpers/organization-workspace",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .organizationWorkspace,
);
vi.mock(
  "@/helpers/user-workspaces",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .userWorkspaces,
);
vi.mock(
  "@/lib/credits/funding",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.subscription,
);
vi.mock(
  "@/services/soko-bot-billing.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.billing,
);
vi.mock(
  "@vercel/functions",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .vercelFunctions,
);
vi.mock(
  "@/services/soko-bot-integration-connection.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks
      .integrationConnection,
);
vi.mock("@/config/env", async (importOriginal) =>
  (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.env(
    await importOriginal<typeof import("@/config/env")>(),
  ),
);

vi.mock("@/lib/site-platform", () => ({
  detectSitePlatform: vi.fn(async () => "shopify"),
}));

import {
  connectCmoMeasurement,
  finalizeCmoMeasurement,
  learnCmoSitePlatform,
  listCmoMeasurement,
} from "./cmo-measurement.service";

beforeEach(resetCmoServiceMocks);

describe("measurement", () => {
  const cuso = {
    workspaceId: "ws-1",
    sokoBotId: "bot-1",
    projectId: "project-1",
  };

  it("learns the site platform onto the Project, not the hire", async () => {
    await learnCmoSitePlatform({
      projectId: "project-1",
      websiteUrl: "https://acme.io",
    });
    expect(projectUpdate).toHaveBeenCalledWith({
      where: { id: "project-1" },
      data: { sitePlatform: "shopify" },
    });
  });

  it("lists the sources with their connection state", async () => {
    integrationFindMany.mockResolvedValue([
      { provider: "google_analytics", status: "ACTIVE" },
      { provider: "shopify", status: "PENDING" },
    ]);
    const sources = await listCmoMeasurement("bot-1", "shopify");
    expect(sources.map((s) => [s.provider, s.status])).toEqual([
      ["google_analytics", "connected"],
      ["google_search_console", "none"],
      ["shopify", "pending"],
    ]);
  });

  it("keeps unavailable connections read-only even when a test copy has lost its source", async () => {
    integrationFindMany.mockResolvedValue([]);
    sokoBotFindUnique.mockResolvedValue(null);
    const sources = await listCmoMeasurement(
      "bot-1",
      "other",
      "original-project",
    );
    expect(sources.map((source) => [source.provider, source.readOnly])).toEqual(
      [
        ["google_analytics", true],
        ["google_search_console", true],
      ],
    );
  });

  it("offers Shopify only to a Shopify shop", async () => {
    integrationFindMany.mockResolvedValue([]);
    for (const platform of ["other", null]) {
      const sources = await listCmoMeasurement("bot-1", platform);
      expect(sources.map((s) => s.provider)).toEqual([
        "google_analytics",
        "google_search_console",
      ]);
    }
    cusoFind.mockResolvedValue(cuso);
    projectFindUnique.mockResolvedValue({
      ...(await projectFindUnique()),
      sitePlatform: "other",
    });
    await expect(
      connectCmoMeasurement({
        projectId: "project-1",
        userId: "user-1",
        provider: "shopify",
        returnUrl: "https://app.cmo.xyz/measure/callback",
      }),
    ).rejects.toThrow(/Shopify shops only/);
  });

  it("connects to Cuso's own bot and returns only to CMO", async () => {
    cusoFind.mockResolvedValue(cuso);
    projectFindUnique.mockResolvedValue({
      ...(await projectFindUnique()),
      sitePlatform: "shopify",
    });
    connectSokoBotIntegration.mockResolvedValue({ redirectUrl: "https://x" });
    await connectCmoMeasurement({
      projectId: "project-1",
      userId: "user-1",
      provider: "shopify",
      returnUrl: "https://app.cmo.xyz/measure/callback",
    });
    expect(connectSokoBotIntegration).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        provider: "shopify",
        selector: { kind: "id", sokoBotId: "bot-1" },
      }),
    );
    await expect(
      connectCmoMeasurement({
        projectId: "project-1",
        userId: "user-1",
        provider: "shopify",
        returnUrl: "https://evil.example/",
      }),
    ).rejects.toThrow(/return address/);
    await expect(
      connectCmoMeasurement({
        projectId: "project-1",
        userId: "user-1",
        provider: "gmail",
        returnUrl: "https://app.cmo.xyz/measure/callback",
      }),
    ).rejects.toThrow(/does not measure/);
  });

  it("skips the test-copy lookup when testCopyOfProjectId is already known to be null", async () => {
    integrationFindMany.mockResolvedValue([
      { provider: "google_analytics", status: "ACTIVE" },
    ]);
    const sources = await listCmoMeasurement("bot-1", "other", null);
    expect(sokoBotFindUnique).not.toHaveBeenCalled();
    expect(sources[0]).toMatchObject({
      provider: "google_analytics",
      status: "connected",
    });
  });

  it("finalizes on Cuso's bot", async () => {
    cusoFind.mockResolvedValue(cuso);
    await finalizeCmoMeasurement({
      projectId: "project-1",
      userId: "user-1",
      provider: "google_analytics",
    });
    expect(finalizeSokoBotIntegration).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "google_analytics",
        selector: { kind: "id", sokoBotId: "bot-1" },
      }),
    );
  });
});
