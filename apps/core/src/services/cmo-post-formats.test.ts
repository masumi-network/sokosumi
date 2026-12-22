import { describe, expect, it } from "vitest";
import { bannedCopyProblems } from "@/lib/social-post-writing";
import {
  ANGLE_TO_BLUEPRINT_CATEGORIES,
  assignCmoHookOpeners,
  assignCmoPostFormats,
  CMO_HOOK_OPENERS,
  CMO_POST_FORMATS,
  cmoPlainLabelBlueprint,
  formatBlueprintDirective,
  isCmoNewsSlot,
  memeLines,
  shortOpeningProblem,
  weeklyCopyProblem,
} from "./cmo-post-formats";

describe("cmo-post-formats", () => {
  it("defines 115 unique, brand-agnostic format blueprints (100 core + 10 humor + 5 news_share)", () => {
    expect(CMO_POST_FORMATS).toHaveLength(115);
    const ids = new Set(CMO_POST_FORMATS.map((f) => f.id));
    expect(ids.size).toBe(115);
    expect(CMO_POST_FORMATS.filter((f) => f.category === "humor")).toHaveLength(
      10,
    );
    expect(
      CMO_POST_FORMATS.filter((f) => f.category === "news_share"),
    ).toHaveLength(5);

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

  it("routes news_share, breaking_news, and news-signaled slots exclusively to news_share blueprints and respects voiceProfile", () => {
    const slots = [
      {
        id: "news-share-x",
        channel: "x",
        approach: "educational",
        angle: "news_share",
        date: "2026-12-11",
        format: "post",
      },
      {
        id: "breaking-li",
        channel: "linkedin",
        approach: "educational",
        angle: "breaking_news",
        date: "2026-12-12",
        format: "post",
      },
      {
        id: "news-why-fb",
        channel: "facebook",
        approach: "educational",
        angle: "contrarian",
        why: "Reacting to today's industry news shift on settlement rules",
        date: "2026-12-13",
        format: "post",
      },
      {
        id: "news-brief-ig",
        channel: "instagram",
        approach: "educational",
        brief:
          "[dn-a1b2c3d4] Major exchange announces tokenized equities venue. Source: https://reuters.com/example",
        date: "2026-12-14",
        format: "post",
      },
      {
        id: "evergreen-x",
        channel: "x",
        approach: "educational",
        angle: "teardown",
        brief: "Explain why manual QA breaks down at scale.",
        date: "2026-12-15",
        format: "post",
      },
    ];

    expect(isCmoNewsSlot(slots[0]!)).toBe(true);
    expect(isCmoNewsSlot(slots[1]!)).toBe(true);
    expect(isCmoNewsSlot(slots[2]!)).toBe(true);
    expect(isCmoNewsSlot(slots[3]!)).toBe(true);
    expect(isCmoNewsSlot(slots[4]!)).toBe(false);

    const balanced = assignCmoPostFormats(slots, {
      voiceProfile: "balanced",
      seedKey: "news-test",
    });
    expect(balanced.get("news-share-x")?.category).toBe("news_share");
    expect(balanced.get("breaking-li")?.category).toBe("news_share");
    expect(balanced.get("breaking-li")?.id).toBe("news-breaking-alert");
    expect(balanced.get("news-why-fb")?.category).toBe("news_share");
    expect(balanced.get("news-brief-ig")?.category).toBe("news_share");
    expect(balanced.get("evergreen-x")?.category).not.toBe("news_share");

    const formal = assignCmoPostFormats(slots, {
      voiceProfile: "formal",
      seedKey: "news-test-formal",
    });
    expect(formal.get("news-share-x")?.category).toBe("news_share");
    expect(formal.get("breaking-li")?.category).toBe("news_share");
    // Formal brands never draw hyped BREAKING: alerts.
    expect(formal.get("breaking-li")?.id).not.toBe("news-breaking-alert");
    for (const id of [
      "news-share-x",
      "breaking-li",
      "news-why-fb",
      "news-brief-ig",
    ]) {
      const bp = formal.get(id)!;
      expect(bp.voices === "all" || bp.voices.includes("formal")).toBe(true);
    }

    const directive = formatBlueprintDirective(balanced.get("breaking-li")!, {
      channel: "linkedin",
      approach: "educational",
      hasOfferLink: false,
    });
    expect(directive).toContain("Self-contained news rule:");
    expect(directive).toContain("Assume the reader has NOT seen the story yet");
    expect(directive).not.toMatch(/[\u2014\u2013]/);
  });

  it("skips generic evergreen hook openers on news_share and breaking_news slots", () => {
    const newsBp = CMO_POST_FORMATS.find((f) => f.category === "news_share")!;
    const sceneBp = CMO_POST_FORMATS.find(
      (f) => f.category === "scene" && f.shape === "prose",
    )!;
    const slots = [
      {
        id: "news-angle-x",
        channel: "x",
        approach: "educational",
        angle: "news_share",
        date: "2026-12-01",
        format: "post",
        bp: sceneBp,
      },
      {
        id: "breaking-angle-li",
        channel: "linkedin",
        approach: "educational",
        angle: "breaking_news",
        date: "2026-12-02",
        format: "post",
        bp: sceneBp,
      },
      {
        id: "news-bp-x",
        channel: "x",
        approach: "educational",
        date: "2026-12-03",
        format: "post",
        bp: newsBp,
      },
      {
        id: "news-why-li",
        channel: "linkedin",
        approach: "educational",
        why: "Daily news reaction on new industry pricing rule",
        date: "2026-12-04",
        format: "post",
        bp: sceneBp,
      },
    ];

    const formatsById = new Map(slots.map((s) => [s.id, s.bp]));
    const assigned = assignCmoHookOpeners(slots, {
      voiceProfile: "bold",
      seedKey: "news-hook-exclusion",
      formatsById,
    });
    expect(assigned.size).toBe(0);
  });

  it("curates brand-safe, non-repetitive opening hooks free of banned traps and em dashes", () => {
    expect(CMO_HOOK_OPENERS).toHaveLength(27);

    const categories = new Set(CMO_HOOK_OPENERS.map((h) => h.category));
    expect(categories).toEqual(
      new Set([
        "patterns",
        "truths",
        "lessons",
        "opinions",
        "skills",
        "reminders",
      ]),
    );

    const ids = new Set(CMO_HOOK_OPENERS.map((h) => h.id));
    const texts = new Set(
      CMO_HOOK_OPENERS.map((h) => h.opener.trim().toLowerCase()),
    );
    expect(ids.size).toBe(CMO_HOOK_OPENERS.length);
    expect(texts.size).toBe(CMO_HOOK_OPENERS.length);

    const forbiddenRe =
      /(\bi'm\s+\d+|younger self|mentor once told|said something that hit me|life hack|life cheat code|beat 99%|friendly reminder|don't know who needs to hear this|never forget this|note to self|question of the day|everyone in this space needs to hear this|took (?:way )?too long to|[\u2014\u2013])/i;
    const brandLeakRe =
      /\b(cmo\.xyz|cuso|nmkr|sokosumi|brand brain|jev|cardano)\b/i;

    for (const hook of CMO_HOOK_OPENERS) {
      expect(hook.opener.trim().length).toBeGreaterThan(5);
      expect(hook.channels.length).toBeGreaterThan(0);
      expect(forbiddenRe.test(hook.opener)).toBe(false);
      expect(brandLeakRe.test(hook.opener)).toBe(false);
      expect(
        bannedCopyProblems(`${hook.opener} Buyers notice broken checkouts.`),
      ).toEqual([]);
      if (hook.category === "opinions") {
        expect(hook.voices).not.toBe("all");
        expect(hook.voices.includes("formal")).toBe(false);
      }
    }
  });

  it("assigns opening hooks to ~25% of eligible X/LinkedIn posts with zero repeats and no back-to-back slots", () => {
    const slots = [
      ...Array.from({ length: 24 }, (_, i) => ({
        id: `x-${i + 1}`,
        channel: "x",
        approach: i % 3 === 0 ? "product-led" : "educational",
        date: `2026-12-${String(i + 1).padStart(2, "0")}`,
        time: "09:00",
        format: "post",
      })),
      ...Array.from({ length: 16 }, (_, i) => ({
        id: `li-${i + 1}`,
        channel: "linkedin",
        approach: i % 2 === 0 ? "educational" : "product-led",
        date: `2026-12-${String(i + 1).padStart(2, "0")}`,
        time: "11:00",
        format: "post",
      })),
    ];

    for (const seedKey of ["seed-a", "seed-b", "seed-c"]) {
      const assigned = assignCmoHookOpeners(slots, {
        voiceProfile: "balanced",
        seedKey,
      });

      // ~25% of 40 eligible slots = 10 openers (6 on X + 4 on LinkedIn).
      expect(assigned.size).toBeGreaterThanOrEqual(8);
      expect(assigned.size).toBeLessThanOrEqual(12);

      // Zero duplicate openers across the entire month.
      const usedIds = [...assigned.values()].map((h) => h.id);
      expect(new Set(usedIds).size).toBe(usedIds.length);

      // Never back-to-back on the same channel.
      for (const channel of ["x", "linkedin"]) {
        const ordered = slots.filter((s) => s.channel === channel);
        for (let i = 1; i < ordered.length; i += 1) {
          const prevHas = assigned.has(ordered[i - 1]!.id);
          const currHas = assigned.has(ordered[i]!.id);
          expect(prevHas && currHas).toBe(false);
        }
      }
    }

    // Deterministic for the same seedKey.
    const first = assignCmoHookOpeners(slots, {
      voiceProfile: "balanced",
      seedKey: "deterministic-run",
    });
    const second = assignCmoHookOpeners(slots, {
      voiceProfile: "balanced",
      seedKey: "deterministic-run",
    });
    expect([...first.entries()].map(([k, v]) => [k, v.id])).toEqual(
      [...second.entries()].map(([k, v]) => [k, v.id]),
    );
  });

  it("never repeats openers even when a large formal month exceeds the formal pool size", () => {
    const slots = Array.from({ length: 120 }, (_, i) => ({
      id: `slot-${i + 1}`,
      channel: i % 2 === 0 ? "x" : "linkedin",
      approach: "educational",
      date: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`,
      time: `${String(8 + Math.floor(i / 28)).padStart(2, "0")}:00`,
      format: "post",
    }));

    const assigned = assignCmoHookOpeners(slots, {
      voiceProfile: "formal",
      seedKey: "large-formal-month",
    });

    const formalPool = CMO_HOOK_OPENERS.filter(
      (h) => h.voices === "all" || h.voices.includes("formal"),
    );
    expect(assigned.size).toBeLessThanOrEqual(formalPool.length);

    const usedIds = [...assigned.values()].map((h) => h.id);
    expect(new Set(usedIds).size).toBe(usedIds.length);

    for (const opener of assigned.values()) {
      expect(opener.voices === "all" || opener.voices.includes("formal")).toBe(
        true,
      );
      expect(opener.category).not.toBe("opinions");
      expect(opener.opener).not.toBe("Hot take:");
      expect(opener.opener).not.toBe("A hill we'll die on:");
    }
  });

  it("skips excluded blueprint categories, shapes, channels, promotional slots, and non-feed formats", () => {
    const fmt003 = CMO_POST_FORMATS.find((f) => f.id === "fmt-003")!;
    const fmtHumor = CMO_POST_FORMATS.find((f) => f.category === "humor")!;
    const fmtQa = CMO_POST_FORMATS.find((f) => f.category === "qa")!;
    const fmtLabeled = CMO_POST_FORMATS.find(
      (f) => f.shape === "labeled-pair",
    )!;
    const fmtEligible = CMO_POST_FORMATS.find(
      (f) => f.category === "scene" && f.shape === "prose",
    )!;

    const ineligibleSlots = [
      {
        id: "micro-fmt-003",
        channel: "x",
        approach: "educational",
        date: "2026-12-01",
        format: "post",
        bp: fmt003,
      },
      {
        id: "humor-bp",
        channel: "x",
        approach: "educational",
        date: "2026-12-02",
        format: "post",
        bp: fmtHumor,
      },
      {
        id: "qa-bp",
        channel: "linkedin",
        approach: "product-led",
        date: "2026-12-03",
        format: "post",
        bp: fmtQa,
      },
      {
        id: "labeled-bp",
        channel: "linkedin",
        approach: "educational",
        date: "2026-12-04",
        format: "post",
        bp: fmtLabeled,
      },
      {
        id: "promo-slot",
        channel: "x",
        approach: "promotional",
        date: "2026-12-05",
        format: "post",
        bp: fmtEligible,
      },
      {
        id: "humor-angle",
        channel: "x",
        approach: "educational",
        angle: "industry_humor",
        date: "2026-12-06",
        format: "post",
        bp: fmtEligible,
      },
      {
        id: "video-slot",
        channel: "linkedin",
        approach: "educational",
        date: "2026-12-07",
        format: "video",
        bp: fmtEligible,
      },
      {
        id: "thread-slot",
        channel: "x",
        approach: "educational",
        date: "2026-12-08",
        format: "thread",
        bp: fmtEligible,
      },
      {
        id: "story-slot",
        channel: "x",
        approach: "educational",
        date: "2026-12-09",
        format: "story",
        bp: fmtEligible,
      },
      {
        id: "ig-slot",
        channel: "instagram",
        approach: "educational",
        date: "2026-12-10",
        format: "post",
        bp: fmtEligible,
      },
      {
        id: "fb-slot",
        channel: "facebook",
        approach: "educational",
        date: "2026-12-11",
        format: "post",
        bp: fmtEligible,
      },
      {
        id: "video-of-slot",
        channel: "linkedin",
        approach: "educational",
        date: "2026-12-12",
        format: "post",
        videoOf: "parent-video-1",
        bp: fmtEligible,
      },
    ];

    const formatsById = new Map(ineligibleSlots.map((s) => [s.id, s.bp]));
    const assigned = assignCmoHookOpeners(ineligibleSlots, {
      voiceProfile: "bold",
      seedKey: "exclusion-check",
      formatsById,
    });
    expect(assigned.size).toBe(0);
  });

  it("includes opening hook guidance in formatBlueprintDirective without em dashes when provided", () => {
    const bp = CMO_POST_FORMATS.find((f) => f.category === "scene")!;
    const hook = CMO_HOOK_OPENERS[0]!;

    const withoutHook = formatBlueprintDirective(bp, {
      channel: "linkedin",
      approach: "educational",
      hasOfferLink: false,
    });
    expect(withoutHook).not.toContain("Opening hook:");

    const withHook = formatBlueprintDirective(bp, {
      channel: "linkedin",
      approach: "educational",
      hasOfferLink: false,
      hookOpener: hook,
    });
    expect(withHook).toContain(
      `Opening hook: Start the post directly with "${hook.opener}"`,
    );
    expect(withHook).toContain("Never repeat or stack another label after it.");
    expect(withHook).not.toMatch(/[\u2014\u2013]/);
  });

  it("filters format blueprints by ANGLE_TO_BLUEPRINT_CATEGORIES and falls back only when empty", () => {
    const slots = [
      {
        id: "li-contrarian",
        channel: "linkedin",
        approach: "educational",
        angle: "contrarian",
        date: "2026-12-14",
        format: "post",
      },
      {
        id: "li-receipt",
        channel: "linkedin",
        approach: "social-proof",
        angle: "receipt",
        date: "2026-12-15",
        format: "post",
      },
      {
        id: "x-myth",
        channel: "x",
        approach: "educational",
        angle: "myth_buster",
        date: "2026-12-16",
        format: "post",
      },
      {
        id: "li-teardown",
        channel: "linkedin",
        approach: "product-led",
        angle: "teardown",
        date: "2026-12-17",
        format: "post",
      },
      {
        id: "x-unknown-angle",
        channel: "x",
        approach: "educational",
        angle: "unmapped_custom_angle",
        date: "2026-12-18",
        format: "post",
      },
    ];

    const assigned = assignCmoPostFormats(slots, {
      voiceProfile: "balanced",
      seedKey: "angle-alignment-test",
    });

    expect(
      ANGLE_TO_BLUEPRINT_CATEGORIES.contrarian?.includes(
        assigned.get("li-contrarian")!.category,
      ),
    ).toBe(true);
    expect(
      ANGLE_TO_BLUEPRINT_CATEGORIES.receipt?.includes(
        assigned.get("li-receipt")!.category,
      ),
    ).toBe(true);
    expect(
      ANGLE_TO_BLUEPRINT_CATEGORIES.myth_buster?.includes(
        assigned.get("x-myth")!.category,
      ),
    ).toBe(true);
    expect(
      ANGLE_TO_BLUEPRINT_CATEGORIES.teardown?.includes(
        assigned.get("li-teardown")!.category,
      ),
    ).toBe(true);
    // Unmapped angle cleanly falls back to full eligible pool.
    expect(assigned.get("x-unknown-angle")).toBeDefined();
  });
});

describe("weekly proof and openings", () => {
  const original = {
    id: "a",
    date: "2026-12-10",
    channel: "linkedin",
    status: "draft" as const,
    claim: "A late approval costs the shop a print slot",
    draft:
      "Your approved PDF is missing. Two clients missed the Friday pickup deadline.",
  };
  const next = {
    id: "b",
    date: "2026-12-15",
    channel: "instagram",
    status: "draft" as const,
    draft: "A courier just moved pickup forward. Move the signed job up.",
  };
  it("refuses the same point, first line or supporting fact even with another caption and channel", () => {
    expect(
      weeklyCopyProblem({ ...next, claim: original.claim }, [original]),
    ).toContain("claim from linkedin");
    expect(
      weeklyCopyProblem(
        { ...next, draft: "Your approved PDF is missing. Who has it?" },
        [original],
      ),
    ).toContain("opening from linkedin");
    expect(
      weeklyCopyProblem(
        {
          ...next,
          draft: "Pickup moved. Two clients missed Friday's pickup deadline.",
        },
        [original],
      ),
    ).toContain("proof from linkedin");
  });
  it("catches the archived ad hook and short numeric proof under changed openings", () => {
    expect(
      weeklyCopyProblem(
        {
          ...next,
          draft:
            "An approved Google Search ad can start bringing traffic within hours.",
        },
        [
          {
            ...original,
            draft:
              "An approved Google Search ad can bring in traffic within hours.",
          },
        ],
      ),
    ).toContain("opening");
    expect(
      weeklyCopyProblem({ ...next, draft: "How fast? 42% fewer revisions." }, [
        { ...original, draft: "The shop tested it. 42% fewer revisions." },
      ]),
    ).toContain("proof");
  });
  it("catches the same generated X joke in a LinkedIn lead", () => {
    expect(
      weeklyCopyProblem(
        {
          ...next,
          channel: "linkedin",
          draft:
            "A printer got a request for one more edit just after the customer approved the print file.",
        },
        [
          {
            ...original,
            channel: "x",
            draft: "The print file is approved.\nOne more edit, please.",
          },
        ],
      ),
    ).toContain("opening from x");
  });
  it("allows distinct proof, deliberate video cuts, skipped drafts and a new week", () => {
    expect(weeklyCopyProblem(next, [original])).toBeNull();
    const copy = { ...next, draft: original.draft };
    expect(weeklyCopyProblem({ ...copy, videoOf: "a" }, [original])).toBeNull();
    expect(
      weeklyCopyProblem(copy, [{ ...original, status: "skipped" }]),
    ).toBeNull();
    expect(
      weeklyCopyProblem({ ...copy, date: "2026-12-17" }, [original]),
    ).toBeNull();
  });
  it.each([
    "A repeated payment notice needs an order check before another token goes out.",
    "Hey everyone!",
    "In this video we'll look at proofs.",
    "The future of print is here.",
    "Stop scrolling!",
    "Are you ready for faster approvals?",
  ])("returns a repair for %s on the soundtrack or the overlay", (intro) => {
    const concrete = "Two PDFs say approved. Which one goes to press?";
    expect(shortOpeningProblem(intro, concrete)).toContain("specific");
    expect(shortOpeningProblem(concrete, intro)).toContain("specific");
    expect(
      shortOpeningProblem(concrete, "The old PDF just went to press."),
    ).toBeNull();
  });
  it("requires an actual meme setup and payoff", () => {
    for (const draft of [
      null,
      "",
      "Final final V7",
      "Final final V7\nPlease approve",
      "A new proof\nhttps://example.org",
    ])
      expect(memeLines(draft)).toEqual([]);
    expect(
      memeLines("The print file is approved.\nOne more edit, please."),
    ).toHaveLength(2);
  });
});

describe("cmoPlainLabelBlueprint", () => {
  it("asks cmo-v45 for the idea of 'Your part vs our part', not its labels", () => {
    const blueprint = CMO_POST_FORMATS.find(
      (format) => format.id === "fmt-086",
    )!;
    expect(blueprint.recipe).toContain("Preserve both labels");
    const plain = cmoPlainLabelBlueprint(blueprint);
    expect(plain.recipe).not.toContain("Preserve both labels");
    expect(plain.recipe).toContain("never as labels like 'You decide:'");
    const other = CMO_POST_FORMATS.find((format) => format.id !== "fmt-086")!;
    expect(cmoPlainLabelBlueprint(other)).toBe(other);
  });
});
