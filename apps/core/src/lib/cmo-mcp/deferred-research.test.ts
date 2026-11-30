import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cusoFind,
  resetCmoServiceMocks,
  sokoBotFindUnique,
  sokoBotUpdateMany,
  startTurn,
} from "@/test-fixtures/cmo-service";

const extraMocks = vi.hoisted(() => ({
  sokoBotTurnFindFirst: vi.fn(),
  memberFindMany: vi.fn(),
  learnCmoBrandVisual: vi.fn(),
  captureCmoHomepage: vi.fn(),
  documentCmoSitePages: vi.fn(),
}));

vi.mock("@/lib/db/prisma", async () => {
  const { cmoServiceMocks } = await import("@/test-fixtures/cmo-service");
  return {
    default: {
      ...cmoServiceMocks.prisma.default,
      sokoBotTurn: {
        ...cmoServiceMocks.prisma.default.sokoBotTurn,
        findFirst: extraMocks.sokoBotTurnFindFirst,
      },
      member: {
        ...cmoServiceMocks.prisma.default.member,
        findMany: extraMocks.memberFindMany,
      },
    },
  };
});
vi.mock(
  "@/services/soko-bot-control-plane.service",
  async () =>
    (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.controlPlane,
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
vi.mock("@/services/cmo-brand-visual.service", () => ({
  learnCmoBrandVisual: extraMocks.learnCmoBrandVisual,
}));
vi.mock("@/services/cmo-brand-media.service", () => ({
  captureCmoHomepage: extraMocks.captureCmoHomepage,
}));
vi.mock("@/services/cmo-site-pages.service", () => ({
  documentCmoSitePages: extraMocks.documentCmoSitePages,
}));
vi.mock("@/config/env", async (importOriginal) =>
  (await import("@/test-fixtures/cmo-service")).cmoServiceMocks.env(
    await importOriginal<typeof import("@/config/env")>(),
  ),
);

import { startDeferredCmoResearchForProject } from "@/services/cmo-hiring.service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BOT_ID = "bot-1";
const WORKSPACE_ID = "33333333-3333-4333-8333-333333333333";

function pendingCusoRow() {
  return {
    id: BOT_ID,
    createdAt: new Date("2026-11-29T10:00:00.000Z"),
    project: {
      id: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      websiteUrl: "https://acme.io/",
      cmoPendingAdBudget: null,
      workspace: { organizationId: "org-1" },
      brandBrain: null,
    },
  };
}

describe("startDeferredCmoResearchForProject", () => {
  beforeEach(() => {
    resetCmoServiceMocks();
    vi.clearAllMocks();
    extraMocks.sokoBotTurnFindFirst.mockResolvedValue(null);
    extraMocks.memberFindMany.mockResolvedValue([{ userId: "user-1" }]);
    extraMocks.learnCmoBrandVisual.mockResolvedValue(undefined);
    extraMocks.captureCmoHomepage.mockResolvedValue(undefined);
    extraMocks.documentCmoSitePages.mockResolvedValue(undefined);
    sokoBotFindUnique.mockResolvedValue({
      createdByUserId: "user-1",
      versionId: "cmo-v24",
    });
    sokoBotUpdateMany.mockResolvedValue({ count: 1 });
    startTurn.mockResolvedValue({ turnId: "turn-research-1" });
  });

  it("atomically unpauses a pending PAUSED Cuso and starts Brand Brain research once", async () => {
    cusoFind
      .mockResolvedValueOnce({ id: BOT_ID })
      .mockResolvedValueOnce(pendingCusoRow());

    const result = await startDeferredCmoResearchForProject(PROJECT_ID);

    expect(result).toEqual({ started: true, turnId: "turn-research-1" });
    expect(sokoBotUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: BOT_ID, status: "PAUSED" }),
      data: { status: "IDLE" },
    });
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        sokoBotId: BOT_ID,
        userId: "user-1",
        clientTurnId: `cmo:onboarding:${BOT_ID}`,
      }),
    );
  });

  it("is race-safe when another webhook already unpaused the Cuso", async () => {
    cusoFind
      .mockResolvedValueOnce({ id: BOT_ID })
      .mockResolvedValueOnce(pendingCusoRow());
    sokoBotUpdateMany.mockResolvedValueOnce({ count: 0 });

    const result = await startDeferredCmoResearchForProject(PROJECT_ID);

    expect(result).toEqual({ started: false });
    expect(startTurn).not.toHaveBeenCalled();
  });

  it("does not touch a Cuso that already ran an onboarding research turn", async () => {
    cusoFind
      .mockResolvedValueOnce({ id: BOT_ID })
      .mockResolvedValueOnce(pendingCusoRow());
    extraMocks.sokoBotTurnFindFirst.mockResolvedValueOnce({
      id: "prior-turn-1",
      status: "COMPLETED",
    });

    const result = await startDeferredCmoResearchForProject(PROJECT_ID);

    expect(result).toEqual({ started: false });
    expect(sokoBotUpdateMany).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
  });
});
