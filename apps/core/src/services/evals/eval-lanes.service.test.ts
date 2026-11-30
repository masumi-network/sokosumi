import { beforeEach, describe, expect, it, vi } from "vitest";
import { isLinkedInPage, postsAsPerson } from "@/helpers/linkedin-person";

const {
  evalLaneFindUnique,
  sokoBotFindFirst,
  socialConnectionUpdateMany,
  sokoBotUpdate,
  sokoBotTurnUpdateMany,
  getCreditsMock,
} = vi.hoisted(() => ({
  evalLaneFindUnique: vi.fn(),
  sokoBotFindFirst: vi.fn(),
  socialConnectionUpdateMany: vi.fn(),
  sokoBotUpdate: vi.fn(),
  sokoBotTurnUpdateMany: vi.fn(),
  getCreditsMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    evalLane: { findUnique: evalLaneFindUnique },
    sokoBot: { findFirst: sokoBotFindFirst, update: sokoBotUpdate },
    sokoBotTurn: { updateMany: sokoBotTurnUpdateMany },
    projectSocialConnection: { updateMany: socialConnectionUpdateMany },
  },
}));
vi.mock("@/lib/credits/balance", () => ({ getCredits: getCreditsMock }));
vi.mock("@/lib/db/network-scope", () => ({
  createNetworkScope: vi.fn(() => ({ network: "mainnet" })),
}));

import {
  ensureEvalLanes,
  evalLaneExternalAccountId,
  prepareEvalLane,
  syncEvalLaneLinkedInPage,
} from "./eval-lanes.service";

describe("evalLaneExternalAccountId & syncEvalLaneLinkedInPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    socialConnectionUpdateMany.mockResolvedValue({ count: 1 });
    sokoBotUpdate.mockResolvedValue({});
    sokoBotTurnUpdateMany.mockResolvedValue({ count: 0 });
    getCreditsMock.mockResolvedValue(2_000);
  });

  it("uses an organization URN for the seeded LinkedIn Page so postsAsPerson is false", () => {
    const linkedInId = evalLaneExternalAccountId(1, "linkedin");
    expect(linkedInId).toBe("urn:li:organization:eval-1-linkedin");
    expect(isLinkedInPage(linkedInId)).toBe(true);
    expect(postsAsPerson("linkedin", linkedInId)).toBe(false);

    expect(evalLaneExternalAccountId(2, "x")).toBe("eval-2-x");
  });

  it("upgrades pre-seeded legacy LinkedIn rows idempotently via syncEvalLaneLinkedInPage", async () => {
    await syncEvalLaneLinkedInPage({
      lane: 3,
      world: {
        hannahUserId: "u-hannah",
        alexUserId: "u-alex",
        marketingProjectId: "p-marketing",
        outreachProjectId: "p-outreach",
        roomId: "room-1",
      },
    });

    expect(socialConnectionUpdateMany).toHaveBeenCalledWith({
      where: {
        projectId: "p-outreach",
        provider: "linkedin",
        externalAccountId: "eval-3-linkedin",
      },
      data: { externalAccountId: "urn:li:organization:eval-3-linkedin" },
    });
  });

  it("upgrades existing lanes during ensureEvalLanes without adding extra queries to prepareEvalLane", async () => {
    const laneRow = {
      lane: 1,
      userId: "u-owner",
      organizationId: "org-1",
      workspaceId: "ws-1",
      sokoBotId: "bot-1",
      cusoBotId: "cuso-1",
      cusoProjectId: "p-cuso",
      world: {
        hannahUserId: "u-hannah",
        alexUserId: "u-alex",
        marketingProjectId: "p-marketing",
        outreachProjectId: "p-outreach",
        roomId: "room-1",
      },
    };
    evalLaneFindUnique.mockResolvedValue(laneRow);
    sokoBotFindFirst.mockResolvedValue({ id: "bot-1" });

    const [lane] = await ensureEvalLanes(1);
    expect(lane?.world.outreachProjectId).toBe("p-outreach");
    expect(socialConnectionUpdateMany).toHaveBeenCalledTimes(1);
    expect(socialConnectionUpdateMany).toHaveBeenLastCalledWith({
      where: {
        projectId: "p-outreach",
        provider: "linkedin",
        externalAccountId: "eval-1-linkedin",
      },
      data: { externalAccountId: "urn:li:organization:eval-1-linkedin" },
    });

    await prepareEvalLane(lane!, { sokoBot: "v39", cuso: "cmo-v26" });
    expect(socialConnectionUpdateMany).toHaveBeenCalledTimes(1);
  });
});
