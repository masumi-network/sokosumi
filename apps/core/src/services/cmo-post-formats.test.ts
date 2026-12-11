import { describe, expect, it } from "vitest";
import {
  assignCmoPostFormats,
  CMO_POST_FORMATS,
  formatBlueprintDirective,
} from "./cmo-post-formats";

describe("cmo-post-formats", () => {
  it("defines 110 unique, brand-agnostic format blueprints (including 10 industry humor/meme formats)", () => {
    expect(CMO_POST_FORMATS).toHaveLength(110);
    const ids = new Set(CMO_POST_FORMATS.map((f) => f.id));
    expect(ids.size).toBe(110);
    expect(CMO_POST_FORMATS.filter((f) => f.category === "humor")).toHaveLength(
      10,
    );

    const brandLeakRe =
      /\b(cmo\.xyz|cuso|nmkr|sokosumi|brand brain|jev|cardano|\$7,800|\$167|\$500)\b/i;
    for (const fmt of CMO_POST_FORMATS) {
      expect(fmt.name.trim().length).toBeGreaterThan(3);
      expect(fmt.recipe.trim().length).toBeGreaterThan(15);
      expect(fmt.ending.trim().length).toBeGreaterThan(10);
      expect(fmt.channels.length).toBeGreaterThan(0);
      expect(fmt.approaches.length).toBeGreaterThan(0);
      expect(brandLeakRe.test(`${fmt.name} ${fmt.recipe} ${fmt.ending}`)).toBe(
        false,
      );
    }
  });

  it("assigns unique varied formats across 50 slots and balances X micro/short rhythm", () => {
    const slots = [
      ...Array.from({ length: 30 }, (_, i) => ({
        id: `x-${i + 1}`,
        channel: "x",
        approach:
          i % 4 === 0
            ? "promotional"
            : i % 2 === 0
              ? "educational"
              : "product-led",
        date: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`,
        time: "09:00",
        format: "post",
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `li-${i + 1}`,
        channel: "linkedin",
        approach:
          i % 4 === 0
            ? "promotional"
            : i % 2 === 0
              ? "educational"
              : "product-led",
        date: `2026-12-${String((i % 20) + 1).padStart(2, "0")}`,
        time: "11:00",
        format: "post",
      })),
    ];

    const assigned = assignCmoPostFormats(slots, {
      voiceProfile: "balanced",
      seedKey: "strategy-v1",
    });
    expect(assigned.size).toBe(50);

    const uniqueIds = new Set([...assigned.values()].map((f) => f.id));
    expect(uniqueIds.size).toBeGreaterThanOrEqual(45);

    const xAssigned = slots
      .filter((s) => s.channel === "x")
      .map((s) => assigned.get(s.id)!);
    const xMicro = xAssigned.filter((f) => f.length === "micro").length;
    expect(xMicro).toBeGreaterThanOrEqual(5);

    // Deterministic for the same seedKey
    const assignedAgain = assignCmoPostFormats(slots, {
      voiceProfile: "balanced",
      seedKey: "strategy-v1",
    });
    expect([...assignedAgain.entries()].map(([k, v]) => [k, v.id])).toEqual(
      [...assigned.entries()].map(([k, v]) => [k, v.id]),
    );
  });

  it("respects formal voice profile and skips blog/newsletter formats", () => {
    const slots = [
      {
        id: "blog-1",
        channel: "linkedin",
        approach: "educational",
        date: "2026-12-11",
        time: "08:00",
        format: "article",
      },
      {
        id: "news-1",
        channel: "x",
        approach: "educational",
        date: "2026-12-11",
        time: "08:30",
        format: "newsletter",
      },
      {
        id: "yt-1",
        channel: "youtube",
        approach: "educational",
        date: "2026-12-11",
        time: "08:45",
        format: "short",
      },
      {
        id: "tt-1",
        channel: "tiktok",
        approach: "product-led",
        date: "2026-12-11",
        time: "08:50",
        format: "video",
      },
      {
        id: "ig-reel",
        channel: "instagram",
        approach: "educational",
        date: "2026-12-11",
        time: "08:55",
        format: "reel",
      },
      ...Array.from({ length: 15 }, (_, i) => ({
        id: `x-${i + 1}`,
        channel: "x",
        approach: "educational",
        date: `2026-12-${String(i + 11).padStart(2, "0")}`,
        time: "09:00",
        format: "post",
      })),
    ];

    const assigned = assignCmoPostFormats(slots, {
      voiceProfile: "formal",
      seedKey: "formal-brand",
    });
    expect(assigned.has("blog-1")).toBe(false);
    expect(assigned.has("news-1")).toBe(false);
    expect(assigned.has("yt-1")).toBe(false);
    expect(assigned.has("tt-1")).toBe(false);
    expect(assigned.has("ig-reel")).toBe(false);
    for (const fmt of assigned.values()) {
      expect(fmt.voices === "all" || fmt.voices.includes("formal")).toBe(true);
    }
  });

  it("builds channel- and approach-aware directives", () => {
    const bp = CMO_POST_FORMATS[0]!;
    const eduLine = formatBlueprintDirective(bp, {
      channel: "x",
      approach: "educational",
      hasOfferLink: false,
    });
    expect(eduLine).toContain(
      "ZERO brand, product, pricing, or waitlist pitch",
    );
    expect(eduLine).toContain('do not write "link in the reply"');

    const xEduOfferLine = formatBlueprintDirective(bp, {
      channel: "x",
      approach: "educational",
      hasOfferLink: true,
    });
    expect(xEduOfferLine).not.toContain("ZERO brand");
    expect(xEduOfferLine).toContain('NEVER "first comment"');

    const xPromoLine = formatBlueprintDirective(bp, {
      channel: "x",
      approach: "promotional",
      hasOfferLink: true,
    });
    expect(xPromoLine).toContain('NEVER "first comment"');
    expect(xPromoLine).not.toContain("ZERO brand");
  });

  it("assigns humor/meme blueprints to industry_humor and entertainment slots for bold/balanced voices only", () => {
    const slots = [
      {
        id: "humor-x",
        channel: "x",
        approach: "educational",
        angle: "industry_humor",
        date: "2026-12-11",
        format: "post",
      },
      {
        id: "ent-li",
        channel: "linkedin",
        approach: "entertainment",
        date: "2026-12-12",
        format: "post",
      },
      {
        id: "serious-x",
        channel: "x",
        approach: "educational",
        angle: "teardown",
        date: "2026-12-13",
        format: "post",
      },
    ];

    const boldAssigned = assignCmoPostFormats(slots, { voiceProfile: "bold" });
    expect(boldAssigned.get("humor-x")?.category).toBe("humor");
    expect(boldAssigned.get("ent-li")?.category).toBe("humor");
    expect(boldAssigned.get("serious-x")?.category).not.toBe("humor");

    const formalAssigned = assignCmoPostFormats(slots, {
      voiceProfile: "formal",
    });
    expect(formalAssigned.get("humor-x")?.category).not.toBe("humor");
    expect(formalAssigned.get("ent-li")?.category).not.toBe("humor");
  });
});
