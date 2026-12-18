import { createHash } from "node:crypto";

/**
 * Which reference library images a person reviews first. Priority 1 is in
 * the agent loop with something that looks wrong, 2 and 3 are in the loop
 * and look fine (usable 4 before 5), 4 is already out of the loop: the
 * search (`findStyleReferences`) never offers it.
 */

export const REVIEW_FLAGS = [
  "in_use",
  "low_res",
  "extreme_aspect",
  "doubt_words",
  "unknown_era",
  "no_suits",
  "duplicate_source",
] as const;

export type ReviewFlag = (typeof REVIEW_FLAGS)[number];

export type ReviewPriority = 1 | 2 | 3 | 4;

/** What the scan reads of one `reference_image` row. */
export interface ReviewScanRow {
  width: number;
  height: number;
  usable: number;
  textAmount: string;
  hasEmbedding: boolean;
  description: string;
  technique: string;
  layout: string;
  era: string;
  suits: readonly string[];
  /** A live social post's planning names it as its style reference. */
  inUse: boolean;
  /** Another row has the same title, maker and source. */
  duplicateSource: boolean;
}

/**
 * References below this are blank, damaged, a book spread or a photo of a
 * print; the search leaves them out. On NMKR's 40 styled pictures
 * (2026-11-20) only 2 references were rated 5, and the library still holds
 * over 22,000 at 4 or 5.
 */
export const MIN_USABLE = 4;
const MIN_SIDE = 600;
const MAX_ASPECT = 2.5;

/** A vision model's words for a scan of a page, a photo of a print, or a damaged sheet. */
const DOUBT_WORDS =
  /\b(photograph of|book spread|damaged|torn|faded|stained|blank|blurry|watermark(s|ed)?|stamp(s|ed)?)\b/i;

function inLoop(row: ReviewScanRow): boolean {
  return (
    row.hasEmbedding && row.usable >= MIN_USABLE && row.textAmount !== "lots"
  );
}

function hasFlag(row: ReviewScanRow, flag: ReviewFlag): boolean {
  switch (flag) {
    case "in_use":
      return row.inUse;
    case "low_res":
      return Math.max(row.width, row.height) < MIN_SIDE;
    case "extreme_aspect": {
      const short = Math.min(row.width, row.height);
      return short > 0 && Math.max(row.width, row.height) / short > MAX_ASPECT;
    }
    case "doubt_words":
      return [row.description, row.technique, row.layout].some((text) =>
        DOUBT_WORDS.test(text),
      );
    case "unknown_era": {
      const era = row.era.trim().toLowerCase();
      return era === "" || era === "unknown";
    }
    case "no_suits":
      return row.suits.length === 0;
    case "duplicate_source":
      return row.duplicateSource;
  }
}

export function reviewPriority(row: ReviewScanRow): {
  priority: ReviewPriority;
  flags: ReviewFlag[];
} {
  const flags = REVIEW_FLAGS.filter((flag) => hasFlag(row, flag));
  if (!inLoop(row)) return { priority: 4, flags };
  if (flags.length > 0) return { priority: 1, flags };
  return { priority: row.usable >= 5 ? 3 : 2, flags };
}

/**
 * A stable shuffle key inside a priority. Ids are uuid7 in load order, so
 * id order would show one archive's collection for hours; a hash of the id
 * mixes them and stays the same on every scan.
 */
export function reviewOrder(id: string): number {
  return createHash("sha256").update(id).digest().readUInt32BE(0) >>> 1;
}
