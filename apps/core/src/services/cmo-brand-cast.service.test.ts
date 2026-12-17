import { beforeEach, describe, expect, it, vi } from "vitest";

const { generateTextMock } = vi.hoisted(() => ({
  generateTextMock: vi.fn(),
}));

vi.mock("ai", async (orig) => ({
  ...(await orig<typeof import("ai")>()),
  generateText: generateTextMock,
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({ FAL_KEY: "test-fal-key" }),
}));

vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: ({ model }: { model: string }) => ({
    model,
    providerOptions: {},
  }),
}));

import {
  BRAND_CAST_POSE_EDIT_ENDPOINT,
  generateAdditionalCharacterPoses,
  generateBrandCast,
} from "./cmo-brand-cast.service";
import { CreativeBudgetLedger } from "./cmo-creative-harness.service";

describe("cmo-brand-cast.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("plans characters with gender-matched voices and generates hero + identity-locked poses via studio bridge", async () => {
    const makeChar = (
      id: string,
      name: string,
      gender: "female" | "male",
      voice: string,
    ) => ({
      id,
      name,
      role: "SaaS founder",
      gender,
      ageRange: "early 30s",
      vibe: "warm, sharp, pragmatic",
      setting: "sunlit indie coffee shop",
      wardrobe: "olive knit cardigan over white tee",
      voice,
      portraitPrompt: `Natural daylight 9:16 portrait of ${name}`,
      candidPosePrompt: `Candid waist-up shot of ${name} gesturing`,
      fullBodyPosePrompt: `Full-body shot of ${name} walking outdoors`,
      bestForAngles: ["founder_confession", "product_demo"],
    });
    generateTextMock.mockResolvedValue({
      providerMetadata: { gateway: { cost: 0.01 } },
      text: JSON.stringify({
        characters: [
          makeChar("nina-patel", "Nina Patel", "female", "Roger"),
          makeChar("marcus-reed", "Marcus Reed", "male", "Liam"),
          makeChar("tess-moreno", "Tess Moreno", "female", "Aria"),
        ],
      }),
    });

    const generatePortrait = vi.fn(
      async ({
        referenceImages,
      }: {
        referenceImages?: readonly unknown[];
      }) => ({
        png: Buffer.from(referenceImages?.length ? "pose-png" : "hero-png"),
        width: 768,
        height: 1344,
        costUsd: referenceImages?.length ? 0.08 : 0.14,
        model: referenceImages?.length
          ? ("nano-banana-2-1" as const)
          : ("flux-3-1-image" as const),
      }),
    );

    const ledger = new CreativeBudgetLedger(1.2);
    const res = await generateBrandCast({
      ledger,
      businessName: "CMO.XYZ",
      website: "https://cmo.xyz",
      brandSummary: "Autonomous AI CMO for founders",
      count: 3,
      includeExtraPoses: true,
      generatePortrait,
    });

    expect(generateTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRetries: 0,
        abortSignal: expect.any(AbortSignal),
      }),
    );
    expect(res.characters).toHaveLength(3);
    const nina = res.characters[0]!;
    // Male voice "Roger" must be normalized to a female voice for gender="female".
    expect(nina.voice).not.toBe("Roger");
    expect(nina.poses.map((p) => p.pose)).toEqual([
      "talking",
      "candid",
      "full_body",
    ]);
    expect(nina.poses[1]!.model).toBe(BRAND_CAST_POSE_EDIT_ENDPOINT);
    expect(generatePortrait).toHaveBeenCalledTimes(9);
    expect(res.totalCostUsd).toBeCloseTo(0.9, 4);
    expect(ledger.settledUsd()).toBeCloseTo(0.91);
    expect(ledger.charges()).toHaveLength(10);
  });

  it("settles a failed planner call before falling back to video without a cast", async () => {
    const ledger = new CreativeBudgetLedger(1);
    generateTextMock.mockRejectedValueOnce(new Error("planner timed out"));
    await expect(
      generateBrandCast({
        businessName: "CMO.XYZ",
        website: "https://cmo.xyz",
        brandSummary: "Autonomous AI CMO for founders",
        ledger,
      }),
    ).rejects.toThrow("planner timed out");
    expect(ledger.charges()).toHaveLength(1);
    expect(ledger.spentOrHeldUsd()).toBe(ledger.settledUsd());
  });

  it("forwards hero portrait bytes as referenceImages when generating additional poses", async () => {
    const heroPng = Buffer.from("hero-bytes");
    const generatePose = vi.fn(async () => ({
      png: Buffer.from("edited-pose"),
      width: 768,
      height: 1344,
      costUsd: 0.08,
      model: "nano-banana-2-1" as const,
    }));

    const poses = await generateAdditionalCharacterPoses({
      character: {
        name: "Marcus Reed",
        wardrobe: "dark green overshirt",
        setting: "modern courtyard",
        candidPosePrompt: "Candid waist-up reaction",
        fullBodyPosePrompt: "Walking across courtyard",
      },
      heroPortraitPng: heroPng,
      poses: ["candid"],
      generatePose,
    });

    expect(poses).toHaveLength(1);
    expect(generatePose).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "nano-banana-2-1",
        aspectRatio: "9:16",
        referenceImages: [{ bytes: heroPng, fileName: "character-hero.png" }],
      }),
    );
  });
});
