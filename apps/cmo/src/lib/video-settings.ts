import type { CmoOverview } from "@sokosumi/core-client";

export type CmoVideoSettings = NonNullable<CmoOverview["videoSettings"]>;

export const DEFAULT_VIDEO_SETTINGS: CmoVideoSettings = {
  music: true,
  broll: true,
  defaultPresenter: null,
  defaultVoice: null,
};

/**
 * Stock presenters Core supports for talking videos (`TALKING_VIDEO_PRESENTERS`).
 * Order and ids match Core's presenter catalog.
 */
export const STOCK_PRESENTERS = [
  { id: "maya", label: "Maya (woman, late twenties, at home)" },
  { id: "jonas", label: "Jonas (man, thirties, home office)" },
  { id: "aisha", label: "Aisha (woman, thirties, office)" },
  { id: "leo", label: "Leo (man, early twenties, studio)" },
  { id: "elena", label: "Elena (woman, forties, kitchen)" },
  { id: "david", label: "David (man, fifties, workshop)" },
  { id: "mei", label: "Mei (woman, twenties, cafe)" },
  { id: "omar", label: "Omar (man, forties, shop)" },
] as const;

/** Stock voiceover voices Core supports (`SOKO_BOT_VOICEOVER_VOICES`). */
export const VOICEOVER_VOICES = [
  "Aria",
  "Roger",
  "Sarah",
  "Laura",
  "Charlie",
  "George",
  "Callum",
  "River",
  "Liam",
  "Charlotte",
  "Alice",
  "Matilda",
  "Will",
  "Jessica",
  "Eric",
  "Chris",
  "Brian",
  "Daniel",
  "Lily",
  "Bill",
] as const;

export function resolvedVideoSettings(
  overview: Pick<CmoOverview, "videoSettings">,
): CmoVideoSettings {
  return {
    music: overview.videoSettings?.music ?? DEFAULT_VIDEO_SETTINGS.music,
    broll: overview.videoSettings?.broll ?? DEFAULT_VIDEO_SETTINGS.broll,
    defaultPresenter:
      overview.videoSettings?.defaultPresenter ??
      DEFAULT_VIDEO_SETTINGS.defaultPresenter,
    defaultVoice:
      overview.videoSettings?.defaultVoice ??
      DEFAULT_VIDEO_SETTINGS.defaultVoice,
  };
}
