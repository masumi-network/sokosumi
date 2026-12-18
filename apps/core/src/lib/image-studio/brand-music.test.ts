import { describe, expect, it } from "vitest";

import {
  BRAND_MUSIC_BED_COUNT,
  brandMusicBedV2Path,
  brandMusicMood,
  brandMusicPrompt,
  nextBrandMusicSlot,
} from "./brand-music";

describe("brand music", () => {
  it("reads the mood from the brand's voice", () => {
    expect(brandMusicMood("Playful, witty and friendly")).toBe("playful");
    expect(brandMusicMood("Bold and fearless, a little edgy")).toBe("bold");
    expect(brandMusicMood("Calm, caring, reassuring")).toBe("calm");
    expect(brandMusicMood("Refined, understated luxury")).toBe("premium");
    expect(brandMusicMood("Clear and direct")).toBe("modern");
    expect(brandMusicMood(null)).toBe("modern");
  });

  it("asks for four different beds in one mood", () => {
    const prompts = Array.from({ length: BRAND_MUSIC_BED_COUNT }, (_, slot) =>
      brandMusicPrompt("calm", slot),
    );
    expect(new Set(prompts).size).toBe(BRAND_MUSIC_BED_COUNT);
    for (const prompt of prompts) {
      expect(prompt).toContain("felt piano");
      expect(prompt).toContain("no vocals");
    }
    expect(brandMusicPrompt("bold", 0)).not.toBe(prompts[0]);
  });

  it("rotates through the beds", () => {
    expect(nextBrandMusicSlot(null)).toBe(0);
    expect(nextBrandMusicSlot(0)).toBe(1);
    expect(nextBrandMusicSlot(BRAND_MUSIC_BED_COUNT - 1)).toBe(0);
    expect(nextBrandMusicSlot(-3)).toBe(0);
    expect(nextBrandMusicSlot(1.5)).toBe(0);
  });

  it("keeps each bed at its own versioned path", () => {
    expect(brandMusicBedV2Path("p1", "calm", 2)).toBe(
      "projects/p1/image-studio/brand-cast/music-v2-calm-2.wav",
    );
  });
});
