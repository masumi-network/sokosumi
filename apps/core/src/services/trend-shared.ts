import type {
  TrendPlatform as PrismaTrendPlatform,
  TrendSourceRole as PrismaTrendSourceRole,
} from "@sokosumi/database";
import {
  type CmoGtmModel,
  type StoredBrandBrainBody,
  TREND_FORMAT_ARCHETYPES,
  TREND_HOOK_TYPES,
  type TrendFormatArchetype,
  type TrendHookType,
  type TrendPlatform,
} from "@sokosumi/soko-bot";
import { z } from "zod";
import { nicheSeedsForGtmModel } from "@/lib/trends/niche-seeds";
import { TREND_POST_FORMATS, type TrendMediaType } from "@/lib/trends/scoring";

const TO_PRISMA_PLATFORM: Readonly<Record<TrendPlatform, PrismaTrendPlatform>> =
  {
    tiktok: "TIKTOK",
    instagram: "INSTAGRAM",
    x: "X",
    linkedin: "LINKEDIN",
    youtube: "YOUTUBE",
    facebook: "FACEBOOK",
    meta_ads: "META_ADS",
  };

const FROM_PRISMA_PLATFORM: Readonly<
  Record<PrismaTrendPlatform, TrendPlatform>
> = {
  TIKTOK: "tiktok",
  INSTAGRAM: "instagram",
  X: "x",
  LINKEDIN: "linkedin",
  YOUTUBE: "youtube",
  FACEBOOK: "facebook",
  META_ADS: "meta_ads",
};

const VALID_HOOK_TYPES: ReadonlySet<string> = new Set(TREND_HOOK_TYPES);
const VALID_FORMAT_ARCHETYPES: ReadonlySet<string> = new Set(
  TREND_FORMAT_ARCHETYPES,
);
const VALID_MEDIA_TYPES: ReadonlyMap<string, TrendMediaType> = new Map([
  ...TREND_POST_FORMATS.map((fmt): [string, TrendMediaType] => [fmt, fmt]),
  ["video", "video"],
  ["reel", "reel"],
  ["short", "short"],
  ["article", "article"],
]);

const structureStepsSchema = z.array(z.string());

export function toPrismaTrendPlatform(
  platform: TrendPlatform,
): PrismaTrendPlatform {
  return TO_PRISMA_PLATFORM[platform];
}

export function fromPrismaTrendPlatform(
  platform: PrismaTrendPlatform,
): TrendPlatform {
  return FROM_PRISMA_PLATFORM[platform];
}

/**
 * Safely converts a Prisma `BigInt?` (or `number | null`) column into a
 * JSON-serializable `number | null`, clamped to `Number.MAX_SAFE_INTEGER`.
 */
export function bigIntToSafeNumber(
  value: bigint | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") {
    if (value < 0n) return 0;
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    return value > maxSafe ? Number.MAX_SAFE_INTEGER : Number(value);
  }
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/**
 * Converts a finite non-negative number to `bigint | null` for `BigInt?`
 * Prisma columns (`views`, `adEuReach`, `followerCount`).
 */
export function numberToOptionalBigInt(
  value: number | null | undefined,
): bigint | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded)) return null;
  return BigInt(rounded);
}

export function toTrendMediaType(
  format: string | null | undefined,
): TrendMediaType | null {
  if (!format) return null;
  return VALID_MEDIA_TYPES.get(format.trim().toLowerCase()) ?? null;
}

export function toTrendHookType(value: string): TrendHookType {
  if (VALID_HOOK_TYPES.has(value)) {
    for (const candidate of TREND_HOOK_TYPES) {
      if (candidate === value) return candidate;
    }
  }
  return "other";
}

export function toTrendFormatArchetype(value: string): TrendFormatArchetype {
  if (VALID_FORMAT_ARCHETYPES.has(value)) {
    for (const candidate of TREND_FORMAT_ARCHETYPES) {
      if (candidate === value) return candidate;
    }
  }
  return "other";
}

export function parseStructureSteps(value: unknown): string[] {
  const parsed = structureStepsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export function isTrendPlatformKey(value: string): value is TrendPlatform {
  return Object.hasOwn(TO_PRISMA_PLATFORM, value);
}

export function extractBrandBrainText(
  brain: StoredBrandBrainBody | null | undefined,
): string {
  if (!brain) return "";
  return [
    brain.summary,
    brain.profile?.company?.answer,
    brain.profile?.offer?.answer,
    brain.profile?.positioning?.answer,
    brain.profile?.customers?.answer,
    ...(brain.products ?? []),
    ...(brain.audience ?? []),
  ]
    .filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    )
    .join(" ");
}

function scoreNicheSeedsForBrandText(
  gtmModel: CmoGtmModel,
  brandText: string,
): Array<{ nicheKey: string; score: number; idx: number }> {
  const seeds = nicheSeedsForGtmModel(gtmModel);
  const haystack = brandText.toLowerCase();
  const scored = seeds.map((seed, idx) => {
    let score = 0;
    for (const tag of seed.nicheTags) {
      const tokens = tag.toLowerCase().split("-");
      for (const token of tokens) {
        if (token.length >= 3 && haystack.includes(token)) {
          score += 1;
        }
      }
    }
    return { nicheKey: seed.nicheKey, score, idx };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored;
}

/**
 * Ranks all curated niche keys for `gtmModel` from strongest Brand Brain text
 * overlap to weakest, preserving catalog order on ties.
 */
export function rankNicheKeysForBrandText(
  gtmModel: CmoGtmModel,
  brandText: string,
): string[] {
  return scoreNicheSeedsForBrandText(gtmModel, brandText).map(
    (entry) => entry.nicheKey,
  );
}

/**
 * Returns only the curated niche keys that matched `brandText` (falling back
 * to the single primary niche for `gtmModel` when `brandText` matches no tags)
 * so peer-pool lookups stay narrowly scoped to the project's actual niche.
 */
export function selectMatchingNicheKeysForBrandText(
  gtmModel: CmoGtmModel,
  brandText: string,
): string[] {
  const scored = scoreNicheSeedsForBrandText(gtmModel, brandText);
  const top = scored[0];
  if (!top) return [];
  if (top.score <= 0) return [top.nicheKey];
  return scored
    .filter((entry) => entry.score === top.score)
    .map((entry) => entry.nicheKey);
}

export type TrendSourceRoleValue = PrismaTrendSourceRole;
