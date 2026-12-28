import { beforeEach, describe, expect, it, vi } from "vitest";

const { findFirstMock, env } = vi.hoisted(() => ({
  findFirstMock: vi.fn(),
  env: {
    BETTER_AUTH_SECRET: "test-secret-with-plenty-of-entropy-0123456789",
    CMO_APP_BASE_URL: "https://app.cmo.xyz",
  },
}));

vi.mock("@/config/env", () => ({
  getEnv: () => env,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    marketingStrategy: {
      findFirst: findFirstMock,
    },
  },
}));

import { CmoNotFoundError } from "@/services/cmo-cuso.service";
import {
  createCmoStrategyShare,
  readSharedCmoStrategy,
} from "./cmo-strategy-share.service.js";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const STRATEGY_ID = "22222222-2222-4222-8222-222222222222";

const VALID_PLAN = {
  month: "2026-12",
  summary: "Reach Cardano developers with weekly product demos.",
  goals: ["Grow qualified sign-ups from 120 to 300 a month"],
  channels: [
    {
      channel: "x",
      role: "primary",
      why: "Developers talk about tooling here every day.",
      cadence: "Daily",
    },
  ],
  pillars: [
    {
      name: "Live demos",
      why: "Shows real API speed.",
      share: 100,
    },
  ],
  calendar: [],
  questions: [],
};

describe("cmo-strategy-share.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("mints a signed share URL for the latest strategy and refuses when none exists", async () => {
    findFirstMock.mockResolvedValueOnce(null);
    await expect(createCmoStrategyShare(PROJECT_ID)).rejects.toBeInstanceOf(
      CmoNotFoundError,
    );

    findFirstMock.mockResolvedValueOnce({ id: STRATEGY_ID });
    const share = await createCmoStrategyShare(PROJECT_ID);
    expect(share.shareUrl).toBe(
      `https://app.cmo.xyz/share/strategy/${encodeURIComponent(share.token)}`,
    );
  });

  it("resolves a valid token into sanitized public strategy data and rejects invalid tokens", async () => {
    findFirstMock.mockResolvedValueOnce({ id: STRATEGY_ID });
    const { token } = await createCmoStrategyShare(PROJECT_ID);

    findFirstMock.mockResolvedValueOnce({
      id: STRATEGY_ID,
      createdAt: new Date("2026-12-07T12:00:00.000Z"),
      approvedAt: null,
      plan: VALID_PLAN,
      project: {
        name: "CMO.xyz · nmkr.io",
        websiteUrl: "https://www.nmkr.io",
        brandBrain: {
          body: {
            summary: "NFT minting APIs on Cardano.",
            voice: { tone: "Direct", do: [], dont: [], examples: [] },
            audience: ["Developers"],
            products: ["NMKR Studio"],
            competitors: [],
            channels: [],
            gtmModel: "devtool",
            alternatives: [
              { name: "Blockfrost", url: "https://blockfrost.io" },
            ],
          },
        },
      },
    });

    const shared = await readSharedCmoStrategy(token);
    expect(shared).toMatchObject({
      businessName: "nmkr.io",
      websiteUrl: "https://www.nmkr.io",
      brandSummary: "NFT minting APIs on Cardano.",
      gtmModel: "devtool",
      alternatives: [{ name: "Blockfrost", url: "https://blockfrost.io" }],
      approved: false,
      strategy: {
        summary: "Reach Cardano developers with weekly product demos.",
      },
    });

    await expect(readSharedCmoStrategy("bad.token")).resolves.toBeNull();
  });

  it("strips leaked research citation IDs from shared pillar.why and calendar.brief", async () => {
    findFirstMock.mockResolvedValueOnce({ id: STRATEGY_ID });
    const { token } = await createCmoStrategyShare(PROJECT_ID);

    findFirstMock.mockResolvedValueOnce({
      id: STRATEGY_ID,
      createdAt: new Date("2026-12-07T12:00:00.000Z"),
      approvedAt: null,
      plan: {
        ...VALID_PLAN,
        pillars: [
          {
            name: "Creator Launches",
            why: "Separate project setup from confirmed delivery (i3, i7, i11).",
            share: 100,
          },
        ],
        calendar: [
          {
            id: "c1",
            date: "2026-12-10",
            channel: "x",
            format: "post",
            status: "idea",
            title: "Launch breakdown",
            brief: "Budget what a launch costs and keeps (i5, i8 and i9).",
          },
        ],
      },
      project: {
        name: "CMO.xyz · nmkr.io",
        websiteUrl: "https://www.nmkr.io",
        brandBrain: null,
      },
    });

    const shared = await readSharedCmoStrategy(token);
    expect(shared?.strategy.pillars[0]?.why).toBe(
      "Separate project setup from confirmed delivery.",
    );
    expect(shared?.strategy.calendar[0]?.brief).toBe(
      "Budget what a launch costs and keeps.",
    );
  });

  it("strips the internal CMO.xyz prefix when project.name is used as fallback without websiteUrl", async () => {
    findFirstMock.mockResolvedValueOnce({ id: STRATEGY_ID });
    const { token } = await createCmoStrategyShare(PROJECT_ID);

    findFirstMock.mockResolvedValueOnce({
      id: STRATEGY_ID,
      createdAt: new Date("2026-12-07T12:00:00.000Z"),
      approvedAt: null,
      plan: VALID_PLAN,
      project: {
        name: "CMO.xyz · nmkr.io",
        websiteUrl: null,
        brandBrain: null,
      },
    });

    const shared = await readSharedCmoStrategy(token);
    expect(shared?.businessName).toBe("nmkr.io");
  });
});
