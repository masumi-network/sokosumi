import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  envState,
  studioPutMock,
  readStudioBlobTokenMock,
  readStoredAssetBytesMock,
  generateBrandCastMock,
} = vi.hoisted(() => ({
  envState: { FAL_KEY: "test-fal-key" as string | undefined },
  studioPutMock: vi.fn(),
  readStudioBlobTokenMock: vi.fn(),
  readStoredAssetBytesMock: vi.fn(),
  generateBrandCastMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({ getEnv: () => envState }));
vi.mock("@/lib/evlog", () => ({ emitCoreWarning: vi.fn() }));
vi.mock("@/lib/image-studio/blob-store", () => ({
  readStudioBlobToken: readStudioBlobTokenMock,
  studioPut: studioPutMock,
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  readStoredAssetBytes: readStoredAssetBytesMock,
}));
vi.mock("@/services/cmo-brand-cast.service", () => ({
  BRAND_CAST_POSE_KINDS: ["talking", "candid", "full_body"] as const,
  generateBrandCast: generateBrandCastMock,
}));

import {
  attachBrandCastPoseAssets,
  brandCastManifestPath,
  ensureBrandCastForProject,
  loadBrandCastForProject,
  pickBrandCastCharacter,
  type StoredBrandCastCharacter,
} from "./cmo-brand-cast-store.service";

const SAMPLE_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

describe("cmo-brand-cast-store.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.FAL_KEY = "test-fal-key";
    readStudioBlobTokenMock.mockReturnValue("studio-blob-token");
    studioPutMock.mockResolvedValue({ pathname: "stored" });
  });

  it("loads a persisted multi-pose Brand Cast from studio Blob storage", async () => {
    const manifest = {
      version: 1,
      createdAt: "2026-12-16T00:00:00.000Z",
      characters: [
        {
          id: "maya-founder",
          name: "Maya",
          role: "Founder peer",
          gender: "female",
          voice: "Sarah",
          vibe: "Direct and calm",
          setting: "Sunlit desk",
          wardrobe: "Black tee",
          bestForAngles: ["contrarian", "walkthrough"],
          portraitPath:
            "projects/p1/image-studio/brand-cast/maya-founder-talking.png",
          posePaths: {
            talking:
              "projects/p1/image-studio/brand-cast/maya-founder-talking.png",
            candid:
              "projects/p1/image-studio/brand-cast/maya-founder-candid.png",
            full_body:
              "projects/p1/image-studio/brand-cast/maya-founder-full_body.png",
          },
        },
      ],
    };

    readStoredAssetBytesMock.mockImplementation(async (pathname: string) => {
      if (pathname === brandCastManifestPath("p1")) {
        return Buffer.from(JSON.stringify(manifest), "utf8");
      }
      return SAMPLE_PNG;
    });

    const cast = await loadBrandCastForProject("p1");
    expect(cast).toHaveLength(1);
    expect(cast[0]?.id).toBe("maya-founder");
    expect(cast[0]?.poses.talking?.equals(SAMPLE_PNG)).toBe(true);
    expect(cast[0]?.poses.candid?.equals(SAMPLE_PNG)).toBe(true);
    expect(cast[0]?.poses.full_body?.equals(SAMPLE_PNG)).toBe(true);
  });

  it("generates and persists a Brand Cast once and deduplicates concurrent callers", async () => {
    readStoredAssetBytesMock.mockResolvedValue(null);
    generateBrandCastMock.mockResolvedValue({
      totalCostUsd: 0.42,
      characters: [
        {
          id: "nico-builder",
          name: "Nico",
          role: "Builder",
          gender: "male",
          voice: "Chris",
          vibe: "Pragmatic",
          setting: "Home office",
          wardrobe: "Grey sweater",
          bestForAngles: ["walkthrough"],
          portraitPrompt: "prompt",
          portraitPng: SAMPLE_PNG,
          portraitModel: "nano-banana-2-1",
          portraitCostUsd: 0.08,
          poses: [
            {
              pose: "talking",
              png: SAMPLE_PNG,
              model: "nano-banana-2-1",
              costUsd: 0.08,
            },
            {
              pose: "candid",
              png: SAMPLE_PNG,
              model: "google/nano-banana-2.1/edit",
              costUsd: 0.08,
            },
          ],
        },
      ],
    });

    const [first, second] = await Promise.all([
      ensureBrandCastForProject({
        projectId: "p-dedup",
        businessName: "CMO.XYZ",
      }),
      ensureBrandCastForProject({
        projectId: "p-dedup",
        businessName: "CMO.XYZ",
      }),
    ]);

    expect(generateBrandCastMock).toHaveBeenCalledTimes(1);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(studioPutMock).toHaveBeenCalledWith(
      brandCastManifestPath("p-dedup"),
      expect.any(Buffer),
      expect.objectContaining({ contentType: "application/json" }),
    );
  });

  it("fails open to [] when FAL_KEY or Blob token is absent", async () => {
    readStoredAssetBytesMock.mockResolvedValue(null);
    envState.FAL_KEY = undefined;
    expect(
      await ensureBrandCastForProject({
        projectId: "p-no-fal",
        businessName: "CMO.XYZ",
      }),
    ).toEqual([]);
    expect(generateBrandCastMock).not.toHaveBeenCalled();
  });

  it("picks an angle-matched character deterministically and registers safe pose filenames", () => {
    const characters: StoredBrandCastCharacter[] = [
      {
        id: "mara",
        name: "Mara",
        role: "Explainer",
        gender: "female",
        voice: "Sarah",
        vibe: "Sharp",
        setting: "Desk",
        wardrobe: "Jacket",
        bestForAngles: ["walkthrough"],
        portraitPng: SAMPLE_PNG,
        poses: {
          talking: SAMPLE_PNG,
          candid: SAMPLE_PNG,
          full_body: SAMPLE_PNG,
        },
      },
      {
        id: "nico",
        name: "Nico",
        role: "Contrarian",
        gender: "male",
        voice: "Chris",
        vibe: "Dry",
        setting: "Studio",
        wardrobe: "Tee",
        bestForAngles: ["contrarian"],
        portraitPng: SAMPLE_PNG,
        poses: { talking: SAMPLE_PNG },
      },
    ];

    const picked = pickBrandCastCharacter(characters, "slot-1", "contrarian");
    expect(picked?.id).toBe("nico");
    // The presenter of the last video sits the next one out, even when the
    // angle would pick them again; the one seen longest ago goes next.
    expect(
      pickBrandCastCharacter(characters, "slot-1", "contrarian", ["nico"])?.id,
    ).toBe("mara");
    expect(
      pickBrandCastCharacter(characters, "slot-1", "walkthrough", [
        "mara",
        "nico",
        "mara",
      ])?.id,
    ).toBe("nico");
    expect(
      pickBrandCastCharacter(characters.slice(1), "slot-1", null, ["nico"])?.id,
    ).toBe("nico");

    const assets: Record<string, Buffer> = {};
    const descriptions: Record<string, string> = {};
    attachBrandCastPoseAssets(characters[0]!, assets, descriptions);
    expect(Object.keys(assets).sort()).toEqual([
      "char-mara-candid.png",
      "char-mara-full-body.png",
    ]);
    expect(descriptions["char-mara-candid.png"]).toContain("Mara");
  });
});
