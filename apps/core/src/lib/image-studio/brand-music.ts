/**
 * The music under a Project's Reels: a few instrumental beds in the brand's
 * own mood, used in turn so two Reels in a row never share one. The mood is
 * read from the brand's voice, so a calm consultancy and a playful app do
 * not get the same track.
 */

export const BRAND_MUSIC_MOODS = [
  "playful",
  "bold",
  "calm",
  "premium",
  "modern",
] as const;
export type BrandMusicMood = (typeof BRAND_MUSIC_MOODS)[number];

/** How many beds a Project rotates through. */
export const BRAND_MUSIC_BED_COUNT = 4;

const MOOD_WORDS: Record<Exclude<BrandMusicMood, "modern">, RegExp> = {
  playful:
    /\b(playful|fun|funny|witty|humou?r|cheeky|quirky|friendly|casual|light-?hearted|joyful|cheerful|upbeat|whimsical)\b/gi,
  bold: /\b(bold|energetic|loud|punchy|fearless|rebellious|edgy|daring|provocative|hype|aggressive|disruptive|high-energy)\b/gi,
  calm: /\b(calm|gentle|soothing|caring|warm|reassuring|mindful|soft|empathetic|nurturing|peaceful|quiet|thoughtful|patient)\b/gi,
  premium:
    /\b(premium|luxur\w*|elegant|refined|sophisticated|exclusive|timeless|understated|minimal\w*|craft\w*|heritage|polished)\b/gi,
};

const PALETTE: Record<BrandMusicMood, string> = {
  playful:
    "Bright, playful pop with plucky synths, hand claps and a bouncy bass",
  bold: "Punchy, confident electronic beat with driving drums, gritty bass and big stabs",
  calm: "Warm, gentle acoustic and soft electronic music with felt piano, light guitar and soft pads",
  premium:
    "Elegant, understated music with deep bass, restrained piano, soft strings and crisp minimal percussion",
  modern:
    "Clean, modern electronic music with warm synths, tight drums and a round bass",
};

/** Four ways one mood is played, so the beds differ without leaving the brand. */
const TAKES = [
  "a steady mid-tempo groove at 100 bpm",
  "an upbeat, forward push at 120 bpm",
  "a sparse, airy feel at 90 bpm with room around every note",
  "a tight, minimal pulse at 110 bpm",
] as const;

/** The mood the brand's voice asks for; "modern" when nothing says otherwise. */
export function brandMusicMood(
  voice: string | null | undefined,
): BrandMusicMood {
  const text = voice ?? "";
  let best: BrandMusicMood = "modern";
  let most = 0;
  for (const [mood, words] of Object.entries(MOOD_WORDS)) {
    const count = text.match(words)?.length ?? 0;
    if (count > most) {
      most = count;
      best = mood as BrandMusicMood;
    }
  }
  return best;
}

/** What the music model is asked for one of a mood's beds. */
export function brandMusicPrompt(mood: BrandMusicMood, slot: number): string {
  return `${PALETTE[mood]}, ${TAKES[slot % TAKES.length]}. Instrumental bed for a short social video: the beat starts in the first second, no intro, even energy throughout, space for a speaking voice, no vocals.`;
}

/** The bed after `last`: the next slot, starting at 0. */
export function nextBrandMusicSlot(last: number | null): number {
  return last === null || !Number.isInteger(last) || last < 0
    ? 0
    : (last + 1) % BRAND_MUSIC_BED_COUNT;
}

/** Where a Project keeps one bed of one mood. */
export function brandMusicBedV2Path(
  projectId: string,
  mood: BrandMusicMood,
  slot: number,
): string {
  return `projects/${projectId}/image-studio/brand-cast/music-v2-${mood}-${slot}.wav`;
}

/** Where a Project notes the bed it used last. */
export function brandMusicLastPath(projectId: string): string {
  return `projects/${projectId}/image-studio/brand-cast/music-v2-last.json`;
}
