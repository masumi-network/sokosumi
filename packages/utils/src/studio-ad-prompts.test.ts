import { describe, expect, it } from "vitest";

import {
  enrichStudioAdBrief,
  studioAdBrief,
  studioAdCopyPrompts,
  studioAdVariationIndex,
  withStudioAdCta,
} from "./studio-ad-prompts.js";

describe("Studio ad briefs", () => {
  it("recovers the same brief from every generated variation", () => {
    const brief = "Show a red shoe. Creative direction: spotlight";
    const copies = studioAdCopyPrompts(brief, 12, 4_000);

    expect(copies).toHaveLength(12);
    for (const [index, prompt] of copies.entries()) {
      expect(studioAdBrief(prompt)).toBe(brief);
      expect(studioAdVariationIndex(prompt)).toBe(index);
    }
  });

  it("keeps custom variation instructions and other user wording", () => {
    const prompt = "A shoe\n\nAd variation: make it blue";
    expect(studioAdBrief(prompt)).toBe(prompt);
    const [generated] = studioAdCopyPrompts("A shoe", 2, 4_000);
    const edited = `${generated}\nMake the logo larger`;
    expect(studioAdBrief(edited)).toBe(edited);
  });

  it("preserves the original brief when variations exceed the length limit", () => {
    const brief = "A shoe";
    expect(studioAdCopyPrompts(brief, 2, brief.length)).toEqual([brief, brief]);
    expect(studioAdBrief(brief)).toBe(brief);
  });
});

it("enriches a single vague brief by subject and varies full-length briefs without losing user copy", () => {
  expect(studioAdCopyPrompts("coffee", 1, 4000)[0]).toContain("material");
  expect(studioAdCopyPrompts("SaaS feature", 1, 4000)[0]).toContain("workflow");
  expect(studioAdCopyPrompts("yoga retreat", 1, 4000)[0]).toContain("gesture");
  const long = "feature launch ".repeat(267);
  expect(enrichStudioAdBrief(long, 0)).toContain(long);
  expect(enrichStudioAdBrief(long, 1)).not.toEqual(
    enrichStudioAdBrief(long, 0),
  );
});

it("adds a legible CTA to campaign variations and preserves copy exclusions", () => {
  const ad = "Promote our new coffee collection";
  const [first] = studioAdCopyPrompts(ad, 1, 4000);
  expect(withStudioAdCta(first!)).toContain("one clear call to action");
  expect(studioAdBrief(first!)).toBe(ad);
  expect(studioAdCopyPrompts(first!, 2, 4000).map(studioAdBrief)).toEqual([
    ad,
    ad,
  ]);
  for (const brief of [
    "Coffee launch. No text.",
    "A pure product scene",
    "Exact-copy-only: Quiet Ritual",
    "Headline only. No other words.",
    "A visual-only scene",
    "An ad without a CTA",
  ]) {
    expect(withStudioAdCta(enrichStudioAdBrief(brief, 0))).not.toContain(
      "one clear call to action",
    );
  }
});
