import { describe, expect, it, vi } from "vitest";
import type { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import {
  CMO_HOOK_OPENERS,
  CMO_POST_FORMATS,
} from "@/services/cmo-post-formats";
import { expectCoreLog } from "@/test/core-log";
import {
  CMO_POST_HUMANIZER_MIN_REMAINING_MS,
  cmoHumanizedBatchSchema,
  cmoHumanizerVoiceForChannel,
  type HumanizablePiece,
  type HumanizerPieceContext,
  humanizeCmoWrittenPieces,
} from "./cmo-post-humanizer";

interface TestPiece extends HumanizablePiece {
  onlyUs: string | null;
  visual: string | null;
}

const dummyRequest = {
  model: "openai/gpt-6-luna",
  maxRetries: 0,
  providerOptions: {
    gateway: { zeroDataRetention: true, disallowPromptTraining: true },
  },
} as unknown as ReturnType<typeof sokoBotModelRequest>;

function piece(overrides: Partial<TestPiece> = {}): TestPiece {
  return {
    id: "p1",
    onlyUs: "Cuso prepares weekly drafts for founder approval.",
    draft:
      "Ten rough AI drafts on Tuesday afternoon are ten editing jobs. We'd rather hand you one finished post.",
    firstComment: null,
    script: null,
    visual: "Clean statement card",
    ...overrides,
  };
}

function ctx(
  overrides: Partial<HumanizerPieceContext> = {},
): HumanizerPieceContext {
  return {
    id: "p1",
    channel: "x",
    format: "post",
    title: "Rough AI Drafts Add Homework",
    brief: "Challenge prompt-box drafts vs one finished approval decision.",
    angle: "contrarian",
    isOffer: false,
    isTalkingVideo: false,
    ...overrides,
  };
}

describe("cmo-post-humanizer", () => {
  it("gives the editor the private check, actual slides and resolved destination while keeping notes out of the caption", async () => {
    const url = "https://studio.example/rates";
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "p1",
            selfAudit: "Removed private verification notes",
            draft: "Batch exports are built in. Compare plans in the reply.",
            script: null,
          },
        ],
      },
    });
    const result = await humanizeCmoWrittenPieces({
      pieces: [
        piece({
          draft:
            "Screenshots below. The customer did not verify the slides. Sign up.",
          firstComment: url,
        }),
      ],
      contexts: [
        ctx({ isOffer: true, visualPlan: "Graphic card: Batch exports" }),
      ],
      editorial: {
        destinations: [{ kind: "pricing", url }],
        capabilities: [{ fact: "Batch exports are built in." }],
        customerStories: [],
      },
      businessName: "Studio",
      generate,
      deadline: Date.now() + 120000,
      request: dummyRequest,
    });
    const [{ prompt, system }] = generate.mock.calls[0]!;
    expect(system).toContain("Omit unsupported details silently");
    expect(system).toContain("Only describe screenshots in a real site tour");
    expect(system).toContain('"kind":"pricing"');
    expect(prompt).toContain("Graphic card: Batch exports");
    expect(prompt).toContain(url);
    expect(result.pieces[0]?.draft).toBe(
      "Batch exports are built in. Compare plans in the reply.",
    );
  });
  it("polishes at low effort on the model it is given", async () => {
    const original = piece();
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: original.id,
            draft: "Batch exports are built in.",
            script: null,
            selfAudit: "edited",
          },
        ],
      },
    });
    await humanizeCmoWrittenPieces({
      pieces: [original],
      contexts: [ctx()],
      businessName: "Studio",
      generate,
      deadline: Date.now() + 120000,
      model: "openai/gpt-6.2-sol",
      request: dummyRequest,
    });
    expect(generate.mock.calls[0]?.[0].providerOptions.openai).toMatchObject({
      reasoningEffort: "low",
    });
  });

  it("keeps every schema item property required for OpenAI strict structured output", () => {
    const shape = cmoHumanizedBatchSchema.shape.posts.element.shape;
    for (const [key, field] of Object.entries(shape)) {
      expect(
        field.isOptional(),
        `cmoHumanizedBatchSchema.posts[].${key} must not be optional`,
      ).toBe(false);
    }
  });

  it("selects blunt voice for X and casual voice for other channels", () => {
    expect(cmoHumanizerVoiceForChannel("x")).toBe("blunt");
    expect(cmoHumanizerVoiceForChannel("X")).toBe("blunt");
    expect(cmoHumanizerVoiceForChannel("linkedin")).toBe("casual");
    expect(cmoHumanizerVoiceForChannel("instagram")).toBe("casual");
    expect(cmoHumanizerVoiceForChannel("youtube")).toBe("casual");
  });

  it("preserves a concise X original if the edit consumes the link reserve", async () => {
    const original = piece();
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: original.id,
            draft: "界".repeat(128),
            script: null,
            selfAudit: "edited",
          },
        ],
      },
    });
    const result = await humanizeCmoWrittenPieces({
      pieces: [original],
      contexts: [ctx({ channel: "X" })],
      businessName: "Studio",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });
    expect(result.pieces[0]?.draft).toBe(original.draft);
    expect(result.humanizedCount).toBe(0);
  });

  it("rewrites drafts and scripts cleanly while preserving metadata and invoking onCall", async () => {
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "p1",
            selfAudit: "Removed polite hedging and tightened rhythm.",
            draft:
              "A prompt box hands you ten rough posts on Tuesday. Guess who edits them. One finished post to approve or hold beats that every time.",
            script: null,
          },
          {
            id: "p2",
            selfAudit: "Loosened robotic phrasing in spoken script.",
            draft:
              "Why NFT checkout deserves a rehearsal before launch\n\nRehearse the hosted checkout flow before buyers arrive.",
            script:
              "Launch day. Buyers start messaging that their transaction failed while your dev scrambles. Rehearse hosted checkout before the drop.",
          },
        ],
      },
    });
    const onCall = vi.fn();

    const p1 = piece({ id: "p1", firstComment: "https://cmo.xyz/waitlist" });
    const p2 = piece({
      id: "p2",
      draft:
        "Why NFT checkout fails on launch day\n\nTest the buyer checkout path ahead of launch.",
      script: "Test checkout before launch day so buyers do not fail.",
      visual: "Vertical clip",
    });

    const result = await humanizeCmoWrittenPieces({
      pieces: [p1, p2],
      contexts: [
        ctx({ id: "p1", channel: "x", isOffer: true }),
        ctx({ id: "p2", channel: "youtube", format: "short" }),
      ],
      businessName: "CMO.XYZ",
      voice: "Direct founder tone",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
      onCall,
    });

    expect(result.skipped).toBe(false);
    expect(result.humanizedCount).toBe(2);
    expect(onCall).toHaveBeenCalledTimes(1);
    expect(result.pieces[0]?.draft).toContain("Guess who edits them.");
    // Non-text metadata stays strictly untouched.
    expect(result.pieces[0]?.firstComment).toBe("https://cmo.xyz/waitlist");
    expect(result.pieces[0]?.visual).toBe("Clean statement card");
    expect(result.pieces[0]?.onlyUs).toBe(p1.onlyUs);
    expect(result.pieces[1]?.script).toContain("Launch day.");
  });

  it("skips when remaining wall-clock budget is below CMO_POST_HUMANIZER_MIN_REMAINING_MS", async () => {
    const generate = vi.fn();
    const orig = [piece()];
    const result = await humanizeCmoWrittenPieces({
      pieces: orig,
      contexts: [ctx()],
      businessName: "CMO.XYZ",
      request: dummyRequest,
      deadline: Date.now() + CMO_POST_HUMANIZER_MIN_REMAINING_MS - 5_000,
      generate: generate as never,
    });

    expect(result.skipped).toBe(true);
    expect(result.humanizedCount).toBe(0);
    expect(result.pieces).toEqual(orig);
    expect(generate).not.toHaveBeenCalled();
  });

  it("falls back per piece when a humanized draft breaks channel limits, injects em dashes, or injects body URLs", async () => {
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "good",
            selfAudit: "Tightened opener.",
            draft: "Ten rough drafts on Tuesday are ten editing jobs.",
            script: null,
          },
          {
            id: "emdash",
            selfAudit: "Added rhythm.",
            draft: "Ten rough drafts \u2014 ten editing jobs.",
            script: null,
          },
          {
            id: "overlimit",
            selfAudit: "Expanded explanation.",
            draft: "word ".repeat(80).trim(),
            script: null,
          },
          {
            id: "urlinject",
            selfAudit: "Added URL.",
            draft: "Check this out at https://cmo.xyz/waitlist right now.",
            script: null,
          },
        ],
      },
    });

    const pieces = [
      piece({ id: "good", draft: "Original good." }),
      piece({ id: "emdash", draft: "Original emdash." }),
      piece({ id: "overlimit", draft: "Original overlimit." }),
      piece({ id: "urlinject", draft: "Original urlinject." }),
    ];

    const result = await humanizeCmoWrittenPieces({
      pieces,
      contexts: pieces.map((p) => ctx({ id: p.id, channel: "x" })),
      businessName: "CMO.XYZ",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });

    expect(result.humanizedCount).toBe(1);
    expect(result.pieces[0]?.draft).toBe(
      "Ten rough drafts on Tuesday are ten editing jobs.",
    );
    expect(result.pieces[1]?.draft).toBe("Original emdash.");
    expect(result.pieces[2]?.draft).toBe("Original overlimit.");
    expect(result.pieces[3]?.draft).toBe("Original urlinject.");
  });

  it.each([
    "https://example.com/different",
    "example.com/different",
    "[other](https://example.org/page)",
  ])(
    "rejects substituted or injected links in drafts and scripts: %s",
    async (link) => {
      const original = piece({
        draft: "More at https://example.com/story",
        script: "Read the full story in the notes.",
      });
      const result = await humanizeCmoWrittenPieces({
        pieces: [original],
        contexts: [ctx()],
        businessName: "Example",
        request: dummyRequest,
        deadline: Date.now() + 60_000,
        generate: vi.fn().mockResolvedValue({
          output: {
            posts: [
              {
                id: original.id,
                selfAudit: "Edited",
                draft: `More at ${link}`,
                script: `Read ${link}`,
              },
            ],
          },
        }) as never,
      });
      expect(result.skipped).toBe(false);
      expect(result.pieces).toEqual([original]);
    },
  );

  it("validates talking video script bounds and fails open when the LLM call throws", async () => {
    const boundsGenerate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          { id: "talk", selfAudit: "Cut.", draft: null, script: "Too short." },
          {
            id: "reel",
            selfAudit: "Cut.",
            draft: "Short caption.",
            script: "Way too short.",
          },
        ],
      },
    });
    const boundsOrig = [
      piece({ id: "talk", draft: null, script: "A ".repeat(200).trim() }),
      piece({
        id: "reel",
        draft: "Short caption.",
        script: "A ".repeat(100).trim(),
      }),
    ];
    const bounds = await humanizeCmoWrittenPieces({
      pieces: boundsOrig,
      contexts: [
        ctx({
          id: "talk",
          channel: "tiktok",
          format: "talking_video",
          isTalkingVideo: true,
        }),
        // Short video scripts (isTalkingVideo: false) must also stay within spoken length bounds.
        ctx({
          id: "reel",
          channel: "instagram",
          format: "reel",
          isTalkingVideo: false,
        }),
      ],
      businessName: "CMO.XYZ",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: boundsGenerate as never,
    });
    expect(bounds.pieces).toEqual(boundsOrig);
    expect(bounds.humanizedCount).toBe(0);

    expectCoreLog(
      "warn",
      "Skipped post humanizer pass and kept original writer drafts",
    );
    const orig = [piece({ id: "p1", draft: "Original surviving draft." })];
    const result = await humanizeCmoWrittenPieces({
      pieces: orig,
      contexts: [ctx()],
      businessName: "CMO.XYZ",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: vi.fn().mockRejectedValue(new Error("timeout")) as never,
    });

    expect(result.pieces).toEqual(orig);
    expect(result.humanizedCount).toBe(0);
  });

  it("includes compact productContext in the humanizer prompt when supplied", async () => {
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "p1",
            selfAudit: "Tightened opening.",
            draft:
              "Jev grades every piece against our Brand Brain before approval.",
            script: null,
          },
        ],
      },
    });
    await humanizeCmoWrittenPieces({
      pieces: [piece({ id: "p1", draft: "Original draft." })],
      contexts: [
        ctx({
          productContext:
            "/features: Jev checks every draft against writing rules and Brand Brain facts.",
        }),
      ],
      businessName: "CMO.XYZ",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });

    const prompt = String(generate.mock.calls[0]?.[0]?.prompt ?? "");
    expect(prompt).toContain("product page reference");
    expect(prompt).toContain("/features: Jev checks every draft");
  });

  it("validates draft and script independently, normalizes en-dashes, and returns skipped: true on error", async () => {
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "p1",
            selfAudit: "Tightened caption; shortened script too aggressively.",
            draft: "Ship in 15\u201330 seconds without waiting on support.",
            script: "Too short.",
          },
        ],
      },
    });
    const orig = piece({
      id: "p1",
      draft: "Original caption.",
      script: "A ".repeat(110).trim(),
    });
    const result = await humanizeCmoWrittenPieces({
      pieces: [orig],
      contexts: [ctx({ id: "p1", channel: "instagram", format: "reel" })],
      businessName: "Acme",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });
    expect(result.humanizedCount).toBe(1);
    expect(result.pieces[0]?.draft).toBe(
      "Ship in 15-30 seconds without waiting on support.",
    );
    // Original valid spoken script stays intact even while the clean draft applies.
    expect(result.pieces[0]?.script).toBe(orig.script);

    expectCoreLog(
      "warn",
      "Skipped post humanizer pass and kept original writer drafts",
    );
    const failed = await humanizeCmoWrittenPieces({
      pieces: [orig],
      contexts: [ctx({ id: "p1" })],
      businessName: "Acme",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: vi.fn().mockRejectedValue(new Error("boom")) as never,
    });
    expect(failed.skipped).toBe(true);
  });

  it("deduplicates identical productContext excerpts shared across multiple pieces in a batch", async () => {
    const sharedExcerpt =
      "/: Approve the monthly strategy once and Cuso runs the month automatically.";
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "p1",
            selfAudit: "Kept sharp.",
            draft: "Post one.",
            script: null,
          },
          {
            id: "p2",
            selfAudit: "Kept sharp.",
            draft: "Post two.",
            script: null,
          },
        ],
      },
    });
    await humanizeCmoWrittenPieces({
      pieces: [
        piece({ id: "p1", draft: "Draft one." }),
        piece({ id: "p2", draft: "Draft two." }),
      ],
      contexts: [
        ctx({ id: "p1", productContext: sharedExcerpt }),
        ctx({ id: "p2", productContext: sharedExcerpt }),
      ],
      businessName: "CMO.XYZ",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });
    const prompt = String(generate.mock.calls[0]?.[0]?.prompt ?? "");
    expect(prompt).toContain("Shared product page references");
    expect(prompt).toContain("see [ref-1] above");
    // Shared excerpt appears only once in the entire prompt instead of twice.
    expect(prompt.split(sharedExcerpt)).toHaveLength(2);
  });

  it("includes assigned hookOpener guidance in the humanizer prompt so the Editorial Gate preserves it", async () => {
    const bp = CMO_POST_FORMATS.find((f) => f.category === "scene")!;
    const opener = CMO_HOOK_OPENERS[0]!;
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "p1",
            selfAudit: "Preserved assigned opening hook and tightened prose.",
            draft: `${opener.opener} teams skip staging checkout until launch morning.`,
            script: null,
          },
        ],
      },
    });
    await humanizeCmoWrittenPieces({
      pieces: [
        piece({
          id: "p1",
          draft: `${opener.opener} teams skip staging checkout until launch morning.`,
        }),
      ],
      contexts: [
        ctx({
          id: "p1",
          channel: "linkedin",
          approach: "educational",
          formatBlueprint: bp,
          hookOpener: opener,
        }),
      ],
      businessName: "CMO.XYZ",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });

    const system = String(generate.mock.calls[0]?.[0]?.system ?? "");
    const prompt = String(generate.mock.calls[0]?.[0]?.prompt ?? "");
    expect(system).toContain("Opening hook:");
    expect(prompt).toContain(
      `Opening hook: Start the post directly with "${opener.opener}"`,
    );
  });

  it("instructs the humanizer to preserve NEWS:/BREAKING: leads and self-contained news context", async () => {
    const newsBp = CMO_POST_FORMATS.find(
      (f) => f.id === "news-breaking-alert",
    )!;
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "news-1",
            selfAudit:
              "Preserved BREAKING lead and concrete announcement summary.",
            draft:
              "BREAKING: Major exchange launches 24/7 tokenized equity venue for institutional issuers.\n\nSettlement still depends on how you handle issuance and confirmations on day 30.",
            script: null,
          },
        ],
      },
    });
    const result = await humanizeCmoWrittenPieces({
      pieces: [
        piece({
          id: "news-1",
          draft:
            "BREAKING: Major exchange launches 24/7 tokenized equity venue for institutional issuers.\n\nTrading venues decide liquidity, not issuance or day-30 operations.",
          firstComment: "https://reuters.com/markets/tokenized-venue",
        }),
      ],
      contexts: [
        ctx({
          id: "news-1",
          channel: "x",
          approach: "educational",
          angle: "breaking_news",
          brief:
            "Major exchange launched a 24/7 tokenized equity venue. Source: https://reuters.com/markets/tokenized-venue",
          formatBlueprint: newsBp,
        }),
      ],
      businessName: "NMKR",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });

    expect(result.humanizedCount).toBe(1);
    expect(result.pieces[0]?.draft).toMatch(/^BREAKING:/);
    const system = String(generate.mock.calls[0]?.[0]?.system ?? "");
    const prompt = String(generate.mock.calls[0]?.[0]?.prompt ?? "");
    expect(system).toContain("Self-contained news posts:");
    expect(system).toContain("PRESERVE any `NEWS:` or `BREAKING:` lead");
    expect(prompt).toContain("self-contained news rule (MUST PRESERVE):");
    expect(prompt).toContain("Self-contained news rule:");
  });

  it("rejects unexpected script switches (CJK/Cyrillic/Arabic) introduced into a Latin draft or script", async () => {
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "cjk-leak",
            selfAudit: "Tightened sentence.",
            draft: "Ship weekly updates without 延迟 or broken approvals.",
            script: null,
          },
          {
            id: "cyrillic-script",
            selfAudit: "Tightened spoken script.",
            draft: "Your weekly update shipped cleanly.",
            script: "Check the release notes перед запуском every Friday.",
          },
        ],
      },
    });
    const p1 = piece({
      id: "cjk-leak",
      draft: "Ship weekly updates without delays or broken approvals.",
    });
    const p2 = piece({
      id: "cyrillic-script",
      draft: "Your weekly update shipped cleanly.",
      script: "Check the release notes before launch every Friday.",
    });

    const result = await humanizeCmoWrittenPieces({
      pieces: [p1, p2],
      contexts: [
        ctx({ id: "cjk-leak", channel: "x" }),
        ctx({ id: "cyrillic-script", channel: "youtube", format: "short" }),
      ],
      businessName: "Northwind",
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });

    expect(result.pieces[0]?.draft).toBe(p1.draft);
    expect(result.pieces[1]?.script).toBe(p2.script);
  });

  it("does not lock generic opener phrases under editorialSocialV38 or when hookOpener is absent", async () => {
    const opener = CMO_HOOK_OPENERS[0]!;
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "v38-post",
            selfAudit: "Kept direct opening.",
            draft: "Every broken close starts with one missing receipt.",
            script: null,
          },
        ],
      },
    });

    await humanizeCmoWrittenPieces({
      pieces: [
        piece({
          id: "v38-post",
          draft: "Every broken close starts with a missing receipt.",
        }),
      ],
      contexts: [
        ctx({
          id: "v38-post",
          channel: "linkedin",
          approach: "educational",
          hookOpener: opener,
        }),
      ],
      businessName: "Northwind",
      editorialSocialV38: true,
      request: dummyRequest,
      deadline: Date.now() + 120_000,
      generate: generate as never,
    });

    const prompt = String(generate.mock.calls[0]?.[0]?.prompt ?? "");
    expect(prompt).not.toContain("Opening hook:");
    expect(prompt).not.toContain(opener.opener);
  });
});
