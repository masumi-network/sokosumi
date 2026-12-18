import { createHash } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { emitCoreWarning } from "@/lib/evlog";
import { readStudioBlobToken, studioPut } from "@/lib/image-studio/blob-store";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  BRAND_CAST_POSE_KINDS,
  type BrandCastPoseKind,
  generateBrandCast,
} from "@/services/cmo-brand-cast.service";
import type { CreativeBudgetLedger } from "@/services/cmo-creative-harness.service";
import { readStoredAssetBytes } from "@/services/image-studio-assets.service";

const CAST_MANIFEST_VERSION = 1;
const DEFAULT_CAST_COUNT = 3;

const storedCastEntrySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    role: z.string().min(1),
    gender: z.enum(["female", "male"]),
    voice: z.string().min(1),
    vibe: z.string().min(1),
    setting: z.string().min(1),
    wardrobe: z.string().min(1),
    bestForAngles: z.array(z.string().min(1)),
    portraitPath: z.string().min(1),
    posePaths: z.record(z.string(), z.string()).optional(),
  })
  .strict();

const storedCastManifestSchema = z
  .object({
    version: z.literal(CAST_MANIFEST_VERSION),
    createdAt: z.string(),
    characters: z.array(storedCastEntrySchema).min(1),
  })
  .strict();

export interface StoredBrandCastCharacter {
  id: string;
  name: string;
  role: string;
  gender: "female" | "male";
  voice: string;
  vibe: string;
  setting: string;
  wardrobe: string;
  bestForAngles: string[];
  portraitPng: Buffer;
  poses: Partial<Record<BrandCastPoseKind, Buffer>>;
}

const inFlightByProject = new Map<
  string,
  Promise<StoredBrandCastCharacter[]>
>();

export function brandCastManifestPath(projectId: string): string {
  return `projects/${projectId}/image-studio/brand-cast/cast-v${CAST_MANIFEST_VERSION}.json`;
}

function brandCastPosePath(
  projectId: string,
  characterId: string,
  pose: BrandCastPoseKind,
): string {
  return `projects/${projectId}/image-studio/brand-cast/${characterId}-${pose}.png`;
}

/**
 * Reads a project's persisted Brand Cast (characters + multi-pose PNGs) from
 * the private studio Blob store. Returns `[]` when no cast exists yet or when
 * storage is unavailable — never throws so callers stay fail-open.
 */
export async function loadBrandCastForProject(
  projectId: string,
): Promise<StoredBrandCastCharacter[]> {
  if (!readStudioBlobToken()) return [];
  try {
    const manifestBytes = await readStoredAssetBytes(
      brandCastManifestPath(projectId),
    );
    if (!manifestBytes) return [];
    const parsed = storedCastManifestSchema.safeParse(
      JSON.parse(Buffer.from(manifestBytes).toString("utf8")),
    );
    if (!parsed.success) return [];

    const loaded = await Promise.all(
      parsed.data.characters.map(async (entry) => {
        const portraitRaw = await readStoredAssetBytes(entry.portraitPath);
        if (!portraitRaw) return null;
        const portraitPng = Buffer.from(portraitRaw);
        const poses: Partial<Record<BrandCastPoseKind, Buffer>> = {
          talking: portraitPng,
        };
        for (const pose of BRAND_CAST_POSE_KINDS) {
          if (pose === "talking") continue;
          const posePath = entry.posePaths?.[pose];
          if (!posePath) continue;
          const poseRaw = await readStoredAssetBytes(posePath);
          if (poseRaw) poses[pose] = Buffer.from(poseRaw);
        }
        return {
          id: entry.id,
          name: entry.name,
          role: entry.role,
          gender: entry.gender,
          voice: entry.voice,
          vibe: entry.vibe,
          setting: entry.setting,
          wardrobe: entry.wardrobe,
          bestForAngles: entry.bestForAngles,
          portraitPng,
          poses,
        } satisfies StoredBrandCastCharacter;
      }),
    );

    return loaded.filter(
      (item): item is NonNullable<typeof item> => item !== null,
    );
  } catch (error) {
    emitCoreWarning(
      { operation: "cmo_brand_cast_store.load", projectId },
      {
        message: "Failed to load persisted Brand Cast from studio store",
        why: "Studio Blob read or manifest parse threw",
        fix: "Caller continues without cached Brand Cast assets.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return [];
  }
}

/**
 * Ensures a project has a persistent multi-pose Brand Cast (3 reusable UGC
 * characters) stored once in the private studio Blob store. Deduplicates
 * concurrent generation per project and fails open to `[]` if FAL_KEY or Blob
 * storage is missing or generation errors.
 */
export async function ensureBrandCastForProject(input: {
  projectId: string;
  businessName: string;
  website?: string | null;
  brandSummary?: string | null;
  audience?: string | null;
  voiceTone?: string | null;
  designDirection?: string | null;
  colours?: readonly string[];
  count?: 3 | 4;
  ledger?: CreativeBudgetLedger;
  signal?: AbortSignal;
}): Promise<StoredBrandCastCharacter[]> {
  const existing = await loadBrandCastForProject(input.projectId);
  if (existing.length > 0) return existing;

  const token = readStudioBlobToken();
  if (!token || !getEnv().FAL_KEY) return [];

  const pending = inFlightByProject.get(input.projectId);
  if (pending) return pending;

  const task = (async (): Promise<StoredBrandCastCharacter[]> => {
    try {
      const generated = await generateBrandCast({
        businessName: input.businessName,
        website: input.website?.trim() || "",
        brandSummary: input.brandSummary?.trim() || input.businessName,
        audience: input.audience,
        colours: input.colours,
        designDirection: input.designDirection,
        count: input.count ?? DEFAULT_CAST_COUNT,
        includeExtraPoses: true,
        ledger: input.ledger,
        signal: input.signal,
      });
      if (generated.characters.length === 0) return [];

      const manifestEntries: z.infer<typeof storedCastEntrySchema>[] = [];
      const storedCharacters: StoredBrandCastCharacter[] = [];

      for (const character of generated.characters) {
        const portraitPath = brandCastPosePath(
          input.projectId,
          character.id,
          "talking",
        );
        await studioPut(portraitPath, character.portraitPng, {
          access: "private",
          token,
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: "image/png",
          abortSignal: AbortSignal.timeout(45_000),
        });
        const posePaths: Record<string, string> = { talking: portraitPath };
        const poses: Partial<Record<BrandCastPoseKind, Buffer>> = {
          talking: character.portraitPng,
        };
        for (const poseAsset of character.poses) {
          if (poseAsset.pose === "talking") continue;
          const posePath = brandCastPosePath(
            input.projectId,
            character.id,
            poseAsset.pose,
          );
          await studioPut(posePath, poseAsset.png, {
            access: "private",
            token,
            addRandomSuffix: false,
            allowOverwrite: true,
            contentType: "image/png",
            abortSignal: AbortSignal.timeout(45_000),
          });
          posePaths[poseAsset.pose] = posePath;
          poses[poseAsset.pose] = poseAsset.png;
        }
        manifestEntries.push({
          id: character.id,
          name: character.name,
          role: character.role,
          gender: character.gender,
          voice: character.voice,
          vibe: character.vibe,
          setting: character.setting,
          wardrobe: character.wardrobe,
          bestForAngles: character.bestForAngles,
          portraitPath,
          posePaths,
        });
        storedCharacters.push({
          id: character.id,
          name: character.name,
          role: character.role,
          gender: character.gender,
          voice: character.voice,
          vibe: character.vibe,
          setting: character.setting,
          wardrobe: character.wardrobe,
          bestForAngles: character.bestForAngles,
          portraitPng: character.portraitPng,
          poses,
        });
      }

      const manifest = {
        version: CAST_MANIFEST_VERSION,
        createdAt: new Date().toISOString(),
        characters: manifestEntries,
      };
      await studioPut(
        brandCastManifestPath(input.projectId),
        Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
        {
          access: "private",
          token,
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: "application/json",
          abortSignal: AbortSignal.timeout(30_000),
        },
      );
      return storedCharacters;
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cmo_brand_cast_store.ensure",
          projectId: input.projectId,
        },
        {
          message: "Brand Cast generation failed; Reel continues without cast",
          why: "generateBrandCast or studio Blob write threw",
          fix: "Short video harness falls back to ai_video_clip and site captures.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      return [];
    } finally {
      inFlightByProject.delete(input.projectId);
    }
  })();

  inFlightByProject.set(input.projectId, task);
  return task;
}

/**
 * Deterministically picks one Brand Cast character for a piece, preferring
 * angle-matched characters while rotating across the cast via `seedKey`.
 */
export function pickBrandCastCharacter(
  characters: readonly StoredBrandCastCharacter[],
  seedKey: string,
  angle?: string | null,
  /** Presenters of the Project's last short videos, newest first. */
  recentIds: readonly string[] = [],
): StoredBrandCastCharacter | null {
  if (characters.length === 0) return null;
  // The presenter seen longest ago goes next, so one face never runs twice in
  // a row while the cast has another. The angle and the hash only break ties.
  if (recentIds.length > 0 && characters.length > 1) {
    const lastSeen = (character: StoredBrandCastCharacter) => {
      const index = recentIds.indexOf(character.id);
      return index === -1 ? Number.POSITIVE_INFINITY : index;
    };
    const longest = Math.max(...characters.map(lastSeen));
    characters = characters.filter(
      (character) => lastSeen(character) === longest,
    );
  }
  const normalizedAngle = angle?.trim().toLowerCase() ?? "";
  const matched = normalizedAngle
    ? characters.filter((character) =>
        character.bestForAngles.some((candidate) => {
          const lower = candidate.trim().toLowerCase();
          return (
            lower.length > 0 &&
            (lower.includes(normalizedAngle) || normalizedAngle.includes(lower))
          );
        }),
      )
    : [];
  const pool = matched.length > 0 ? matched : characters;
  const digest = createHash("sha256").update(seedKey).digest();
  const index = digest.readUInt32BE(0) % pool.length;
  return pool[index] ?? pool[0] ?? null;
}

/**
 * Registers a Brand Cast character's candid and full-body pose PNGs into a
 * harness asset map under safe `char-<id>-<pose>.png` filenames.
 */
export function attachBrandCastPoseAssets(
  character: StoredBrandCastCharacter | null,
  assets: Record<string, Buffer>,
  assetDescriptions: Record<string, string>,
): void {
  if (!character) return;
  const safeId = character.id
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!safeId) return;
  if (character.poses.candid) {
    const key = `char-${safeId}-candid.png`;
    if (!Object.hasOwn(assets, key)) {
      assets[key] = character.poses.candid;
      assetDescriptions[key] =
        `Candid 3/4 pose of Brand Cast creator ${character.name} (${character.role})`;
    }
  }
  if (character.poses.full_body) {
    const key = `char-${safeId}-full-body.png`;
    if (!Object.hasOwn(assets, key)) {
      assets[key] = character.poses.full_body;
      assetDescriptions[key] =
        `Full-body lifestyle pose of Brand Cast creator ${character.name} (${character.role})`;
    }
  }
}
