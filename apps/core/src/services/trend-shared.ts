import type {
  TrendPlatform as PrismaTrendPlatform,
  TrendSourceRole as PrismaTrendSourceRole,
} from "@sokosumi/database";
import {
  TREND_FORMAT_ARCHETYPES,
  TREND_HOOK_TYPES,
  type TrendFormatArchetype,
  type TrendHookType,
  type TrendPlatform,
} from "@sokosumi/soko-bot";
import { z } from "zod";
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

export type TrendSourceRoleValue = PrismaTrendSourceRole;
