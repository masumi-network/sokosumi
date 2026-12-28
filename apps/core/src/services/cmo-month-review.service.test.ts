import type { BrandBrain, CmoCalendarEntry } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  evaluateWithJev,
  updateMany,
  readPieceText,
  recordUsage,
  notifyCusoLowCredits,
  otherClaimArgued,
  referenceFindMany,
  socialPostFindMany,
} = vi.hoisted(() => ({
  otherClaimArgued: vi.fn(),
  referenceFindMany: vi.fn(),
  socialPostFindMany: vi.fn(),
  evaluateWithJev: vi.fn(),
  updateMany: vi.fn(),
  readPieceText: vi.fn(),
  recordUsage: vi.fn(),
  notifyCusoLowCredits: vi.fn(),
}));

vi.mock("@/lib/soko-bot/jev", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soko-bot/jev")>()),
  evaluateWithJev,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    marketingStrategy: { updateMany },
    referenceImage: { findMany: referenceFindMany },
    socialPost: { findMany: socialPostFindMany },
  },
}));
vi.mock("@/services/social-posts.service", () => ({ otherClaimArgued }));
vi.mock("@/services/marketing-strategy-files.service", () => ({
  readMarketingPieceText: readPieceText,
}));
vi.mock("@/services/soko-bot-billing.service", () => ({
  recordSokoBotCheckUsage: recordUsage,
}));
vi.mock("@/helpers/cuso-low-credit-notification", () => ({
  notifyCusoLowCreditsAfterCharge: notifyCusoLowCredits,
}));

import {
  advanceCmoMonthReview,
  CMO_FACTUAL_GROUNDING_RULE,
  CMO_FAULT_NAMES_RULE,
  CMO_FAULT_NO_LEAK_RULE,
  CMO_FAULT_VISUAL_MATCH_RULE,
  CMO_GUARDRAIL_CLEAN_COPY_RULE,
  CMO_GUARDRAIL_VOICE_POV_RULE,
  CMO_HUMAN_NON_SLOP_RULE,
  CMO_MONTH_REVIEW_MAX_CONCURRENCY,
  CMO_MONTH_REVIEW_PASS_PROBABILITY,
  CMO_REWRITE_CHUNK_SIZE,
  type CmoMonthReview,
  cmoBrandFacts,
  cmoCountedProblems,
  cmoPiecesToRewrite,
  cmoPillarShares,
  cmoPillarsOff,
  cmoPostFaultProblems,
  cmoRewriteChunks,
  cmoRewriteMessage,
  readCmoMonth,
} from "./cmo-month-review.service";

const PILLARS = [
  { name: "Lead routing", share: 50, why: "Shows the core job" },
  { name: "Setup in minutes", share: 50 },
];
const VOICE = {
  tone: "Clear, direct, practical.",
  do: ["Name the feature"],
  dont: ["No hype words"],
  examples: ["Leads reach the right rep in seconds."],
};
const NOW = new Date("2026-11-04T10:00:00Z");

const entry = (
  id: string,
  patch: Partial<CmoCalendarEntry> = {},
): CmoCalendarEntry => ({
  id,
  date: "2026-11-10",
  channel: "linkedin",
  format: "post",
  title: `Piece ${id}`,
  status: "scheduled",
  pillar: "Lead routing",
  draft: `Words of ${id}`,
  ...patch,
});

const made = (id: string, channel = "linkedin") => ({
  id,
  channel,
  format: "post",
  title: id.toUpperCase(),
  text: id,
  problems: [],
});

type JevPiece = {
  pillar?: string;
  skill?: number;
  voice?: number;
  facts?: number;
};

/**
 * Jev's reading of each piece, in order, three pieces per call as the review
 * batches them: its pillar, and how sure it is of every skill rule and the voice.
 */
function jevReads(...pieces: JevPiece[]) {
  let offset = 0;
  evaluateWithJev.mockImplementation(
    async ({
      state,
      questions,
    }: {
      state?: { pieces?: unknown[] };
      questions: Record<string, unknown>;
    }) => {
      const size = Math.max(1, state?.pieces?.length ?? 3);
      const batch = pieces.slice(offset, offset + size);
      offset += batch.length;
      return {
        answers: new Map(
          Object.keys(questions).flatMap((key): [string, unknown][] => {
            const [, kind, index] = key.match(/^([a-z]+)(\d+)(?:_\d+)?$/) ?? [];
            const piece = batch[Number(index)];
            if (!piece) return [];
            if (kind === "pillar")
              return piece.pillar
                ? [
                    [
                      key,
                      {
                        type: "choice",
                        choice: piece.pillar,
                        probabilities: {},
                      },
                    ],
                  ]
                : [];
            const probability =
              kind === "rule"
                ? piece.skill
                : kind === "facts"
                  ? piece.facts
                  : piece.voice;
            return [
              [key, { type: "boolean", probability: probability ?? 0.9 }],
            ];
          }),
        ),
        costUsd: 0.001,
      };
    },
  );
}

const review = (patch: Partial<CmoMonthReview> = {}): CmoMonthReview => ({
  round: 1,
  checkedAt: NOW.toISOString(),
  pieces: {},
  writing: {},
  ...patch,
});

beforeEach(() => {
  updateMany.mockResolvedValue({ count: 1 });
  recordUsage.mockResolvedValue({ chargedCents: 0n, cusoProjectId: null });
});

describe("cmoPillarShares", () => {
  it("sets each pillar's planned share beside the share Jev read", () => {
    const shares = cmoPillarShares(
      PILLARS,
      review({
        pieces: {
          a: "Lead routing",
          b: "Lead routing",
          c: "Lead routing",
          d: null,
        },
      }),
    );
    expect(shares).toEqual([
      { name: "Lead routing", planned: 50, made: 75, pieces: 3 },
      { name: "Setup in minutes", planned: 50, made: 0, pieces: 0 },
    ]);
    expect(cmoPillarsOff(shares)).toBe(true);
  });

  it("accepts a month within the mix's tolerance", () => {
    expect(
      cmoPillarsOff([
        { name: "Lead routing", planned: 50, made: 55, pieces: 11 },
        { name: "Setup in minutes", planned: 50, made: 45, pieces: 9 },
      ]),
    ).toBe(false);
  });
});

describe("cmoPiecesToRewrite", () => {
  it("rewrites pieces still to come that read as another pillar while the shares are off", () => {
    const calendar = [
      entry("a"),
      entry("b", { pillar: "Setup in minutes" }),
      entry("c", { pillar: "Setup in minutes" }),
      entry("d", { pillar: "Setup in minutes", status: "published" }),
      entry("e", { pillar: "Setup in minutes" }),
      entry("f", { pillar: "Pricing" }),
    ];
    const pieces = {
      a: "Lead routing",
      b: "Lead routing",
      c: null,
      f: null,
      d: "Lead routing",
    };
    expect(
      cmoPiecesToRewrite(
        { pillars: PILLARS, calendar },
        review({ pieces }),
        NOW,
      ).map((piece) => [piece.id, piece.reasons]),
    ).toEqual([
      ["b", ["pillar Setup in minutes, but reads as Lead routing"]],
      ["c", ["pillar Setup in minutes, but reads as none of the pillars"]],
    ]);
  });

  it("leaves a piece on another pillar alone while the shares hold", () => {
    const calendar = [entry("a"), entry("b", { pillar: "Setup in minutes" })];
    expect(
      cmoPiecesToRewrite(
        { pillars: PILLARS, calendar },
        review({ pieces: { a: "Setup in minutes", b: "Lead routing" } }),
        NOW,
      ),
    ).toEqual([]);
  });

  it("rewrites a piece that misses its skill or the voice, saying which", () => {
    const calendar = [
      entry("a"),
      entry("b"),
      entry("c"),
      entry("d", { date: "2026-11-01" }),
      entry("e"),
      entry("f"),
    ];
    const writing = {
      a: {
        followsSkill: false,
        soundsLikeBrand: true,
        missed: [],
        problems: [],
      },
      b: {
        followsSkill: true,
        soundsLikeBrand: false,
        missed: [],
        problems: [],
      },
      c: {
        followsSkill: true,
        soundsLikeBrand: true,
        missed: [],
        problems: [],
      },
      d: {
        followsSkill: false,
        soundsLikeBrand: false,
        missed: [],
        problems: [],
      },
      e: {
        followsSkill: true,
        soundsLikeBrand: true,
        missed: [],
        problems: ["its Title is 72 characters; make it at most 60"],
      },
      f: {
        followsSkill: false,
        soundsLikeBrand: true,
        missed: ["The first line stands on its own."],
        problems: [],
      },
    };
    expect(
      cmoPiecesToRewrite(
        { pillars: [], calendar },
        review({ writing }),
        NOW,
      ).map((piece) => [piece.id, piece.reasons]),
    ).toEqual([
      ["a", ["misses its network's writing skill"]],
      ["b", ["does not sound like the brand"]],
      ["e", ["its Title is 72 characters; make it at most 60"]],
      ["f", ['misses "The first line stands on its own."']],
    ]);
  });
});

describe("readCmoMonth", () => {
  it("asks for each piece's pillar, skill and voice, and reads the answers", async () => {
    jevReads(
      { pillar: "p1", skill: 0.8, voice: 0.2 },
      { pillar: "none", skill: 0.1 },
      { pillar: "p0" },
    );
    const read = await readCmoMonth({
      pillars: PILLARS,
      voice: VOICE,
      pieces: [made("a"), made("b", "x"), made("c")],
    });
    expect(read.pieces).toEqual({
      a: "Setup in minutes",
      b: null,
      c: "Lead routing",
    });
    expect(read.writing).toMatchObject({
      a: { followsSkill: true, soundsLikeBrand: false, missed: [] },
      b: {
        followsSkill: false,
        soundsLikeBrand: true,
        missed: expect.arrayContaining([expect.stringMatching(/^One idea/)]),
      },
      c: { followsSkill: true, soundsLikeBrand: true, missed: [] },
    });
    const [call] = evaluateWithJev.mock.calls[0] ?? [];
    expect(call.questions.pillar0.criteria).toEqual({
      p0: "Lead routing: Shows the core job",
      p1: "Setup in minutes",
      none: "None of these topics",
    });
    expect(call.state.brandVoice).toEqual(VOICE);
    const instructions = (prefix: string) =>
      Object.entries(call.questions as Record<string, { instructions: string }>)
        .filter(([key]) => key.startsWith(prefix))
        .map(([, question]) => question.instructions)
        .join(" ");
    expect(instructions("rule1_")).toMatch(/One idea/);
    expect(instructions("rule0_")).not.toMatch(/One idea/);
    expect(instructions("rule0_")).not.toMatch(/1,500|voice examples/);
  });

  it("gives Jev the brand facts a piece's numbers and quotes are checked against", async () => {
    jevReads({ skill: 0.9 });
    const facts = {
      summary: "Acme routes leads.",
      products: ["Router"],
      offers: [{ name: "Pro", what: "Routing", price: "$49 a month" }],
      customerQuotes: ["Set up in ten minutes"],
      proof: undefined,
      pricing: undefined,
      customers: undefined,
      reputation: undefined,
      planOffer: undefined,
    };
    await readCmoMonth({
      pillars: [],
      voice: null,
      facts,
      pieces: [made("a")],
    });
    const [call] = evaluateWithJev.mock.calls[0] ?? [];
    expect(call.state.brandFacts).toEqual(facts);
    expect(call.questions.facts0?.instructions).toMatch(/brandFacts/i);
  });

  it("flags ungrounded factual claims against brandFacts while passing grounded pieces", async () => {
    jevReads({ skill: 0.9, facts: 0.1 }, { skill: 0.9, facts: 0.9 });
    const facts = {
      summary: "Acme routes leads.",
      products: ["Router"],
      offers: [{ name: "Pro", what: "Routing", price: "$49 a month" }],
      customerQuotes: ["Set up in ten minutes"],
      proof: undefined,
      pricing: undefined,
      customers: undefined,
      reputation: undefined,
      planOffer: undefined,
    };
    const read = await readCmoMonth({
      pillars: [],
      voice: null,
      facts,
      pieces: [made("fabricated"), made("grounded")],
    });
    expect(read.writing).toEqual({
      fabricated: {
        followsSkill: false,
        soundsLikeBrand: true,
        missed: [CMO_FACTUAL_GROUNDING_RULE],
        problems: [],
      },
      grounded: {
        followsSkill: true,
        soundsLikeBrand: true,
        missed: [],
        problems: [],
      },
    });
    expect(
      cmoPiecesToRewrite(
        { pillars: [], calendar: [entry("fabricated"), entry("grounded")] },
        review({ writing: read.writing }),
        NOW,
      ).map((piece) => [piece.id, piece.reasons]),
    ).toEqual([["fabricated", [`misses "${CMO_FACTUAL_GROUNDING_RULE}"`]]]);
  });

  it("marks a piece incomplete if the factual-grounding verdict is missing", async () => {
    evaluateWithJev.mockImplementation(
      async ({ questions }: { questions: Record<string, unknown> }) => ({
        answers: new Map(
          Object.keys(questions)
            .filter((key) => !key.startsWith("facts"))
            .map((key) => [key, { type: "boolean", probability: 0.9 }]),
        ),
        costUsd: 0.001,
      }),
    );
    const facts = {
      summary: "Acme routes leads.",
      products: ["Router"],
      offers: [],
      customerQuotes: [],
      proof: undefined,
      pricing: undefined,
      customers: undefined,
      reputation: undefined,
      planOffer: undefined,
    };
    const read = await readCmoMonth({
      pillars: [],
      voice: null,
      facts,
      pieces: [made("a")],
    });
    expect(read.incomplete).toEqual(["a"]);
    expect(read.writing).toEqual({});
  });

  it("asks no factual-grounding question when facts is null and includes approved brief/claim/story context for grounding", async () => {
    jevReads({ skill: 0.9 });
    await readCmoMonth({
      pillars: [],
      voice: null,
      facts: null,
      pieces: [made("a")],
    });
    const [noFactsCall] = evaluateWithJev.mock.calls[0] ?? [];
    expect(noFactsCall.questions.facts0).toBeUndefined();

    evaluateWithJev.mockClear();
    jevReads({ skill: 0.9, facts: 0.95 });
    const facts = {
      summary: "Acme routes leads.",
      products: ["Router"],
      offers: [],
      customerQuotes: [],
      proof: undefined,
      pricing: undefined,
      customers: undefined,
      reputation: undefined,
      planOffer: undefined,
    };
    await readCmoMonth({
      pillars: [],
      voice: null,
      facts,
      pieces: [
        {
          ...made("story-1"),
          brief: "Share customer Northwind onboarding in 4 hours.",
          claim: "Customer onboarding completed in 4 hours.",
          story: "Northwind migrated 2,000 seats in one afternoon.",
        },
      ],
    });
    const [withBriefCall] = evaluateWithJev.mock.calls[0] ?? [];
    expect(withBriefCall.state.pieces[0]).toMatchObject({
      approvedBrief: "Share customer Northwind onboarding in 4 hours.",
      approvedClaim: "Customer onboarding completed in 4 hours.",
      approvedStory: "Northwind migrated 2,000 seats in one afternoon.",
    });
    expect(withBriefCall.questions.facts0?.instructions).toMatch(
      /approvedBrief\/approvedClaim\/approvedStory/i,
    );
    expect(CMO_FACTUAL_GROUNDING_RULE).not.toContain("brandFacts");
  });

  it("forwards approved brief/claim/story from calendar entries and skips duplicate site/industry reads in advanceCmoMonthReview", async () => {
    const sitePagesMod = await import("@/services/cmo-site-pages.service");
    const industryMod = await import("@/services/cmo-industry.service");
    const siteSpy = vi
      .spyOn(sitePagesMod, "readCmoSitePages")
      .mockResolvedValue(null);
    const industrySpy = vi
      .spyOn(industryMod, "readCmoIndustry")
      .mockResolvedValue(null);
    try {
      const brain: BrandBrain = {
        summary: "Acme routes leads.",
        voice: VOICE,
        audience: [],
        competitors: [],
        alternatives: [],
        channels: [],
        questions: [],
        products: [],
        offers: [],
        voiceOfCustomer: [],
        profile: {},
      };
      const emptyCheckedFacts = cmoBrandFacts(brain, undefined, {
        sitePages: [],
        industry: [],
      });
      jevReads({ pillar: "p0" });
      await advanceCmoMonthReview({
        sokoBotId: "bot-1",
        projectId: "proj-1",
        businessName: "acme.io",
        voice: VOICE,
        facts: emptyCheckedFacts,
        strategy: {
          pillars: PILLARS,
          calendar: [
            entry("a", {
              brief: "Announce Beta release for Ops teams.",
              claim: "Ops teams ship routing rules in 10 minutes.",
              story: "Ops pilot cut queue time by 40%.",
            }),
          ],
        },
        version: { id: "v-brief", monthReview: null },
        runs: [],
        runIdPrefix: "cmo-production:bot-1:1:",
        ready: 1,
        now: NOW,
        startRewrite: vi.fn(),
      });
      const [jevCall] = evaluateWithJev.mock.calls[0] ?? [];
      expect(jevCall.state.pieces[0]).toMatchObject({
        approvedBrief: "Announce Beta release for Ops teams.",
        approvedClaim: "Ops teams ship routing rules in 10 minutes.",
        approvedStory: "Ops pilot cut queue time by 40%.",
      });
      expect(siteSpy).not.toHaveBeenCalled();
      expect(industrySpy).not.toHaveBeenCalled();
    } finally {
      siteSpy.mockRestore();
      industrySpy.mockRestore();
    }
  });

  it("asks no voice question without a Brand Brain voice, and no pillar without pillars", async () => {
    jevReads({ skill: 0.9 });
    const read = await readCmoMonth({
      pillars: [],
      voice: null,
      pieces: [made("a")],
    });
    const [call] = evaluateWithJev.mock.calls[0] ?? [];
    const keys = Object.keys(call.questions);
    expect(keys.length).toBeGreaterThan(3);
    expect(keys.every((key) => key.startsWith("rule0_"))).toBe(true);
    expect(read.writing).toEqual({
      a: {
        followsSkill: true,
        soundsLikeBrand: true,
        missed: [],
        problems: [],
      },
    });
  });

  it("leaves a failed batch out after retrying once, and reports failedBatches", async () => {
    evaluateWithJev.mockRejectedValue(new Error("Jev down"));
    const read = await readCmoMonth({
      pillars: PILLARS,
      voice: VOICE,
      pieces: [made("a")],
      retryDelayMs: 0,
    });
    expect(evaluateWithJev).toHaveBeenCalledTimes(2);
    expect(read).toEqual({
      pieces: {},
      writing: {},
      costUsd: 0,
      failedBatches: 1,
      incomplete: ["a"],
    });
  });

  it("retries a transient Jev failure once and recovers the batch", async () => {
    evaluateWithJev.mockRejectedValueOnce(new Error("transient 502"));
    jevReads({ pillar: "p0", skill: 0.85, voice: 0.9 });
    const read = await readCmoMonth({
      pillars: PILLARS,
      voice: VOICE,
      pieces: [made("a")],
      retryDelayMs: 0,
    });
    expect(evaluateWithJev).toHaveBeenCalledTimes(2);
    expect(read.failedBatches).toBeUndefined();
    expect(read.pieces).toEqual({ a: "Lead routing" });
    expect(read.writing.a).toMatchObject({
      followsSkill: true,
      soundsLikeBrand: true,
    });
  });

  it("enforces PASS_PROBABILITY = 0.55, human-non-slop rule, and CMO_SPECIFIC_LINKEDIN_SKILL", async () => {
    expect(CMO_MONTH_REVIEW_PASS_PROBABILITY).toBe(0.55);
    expect(CMO_MONTH_REVIEW_MAX_CONCURRENCY).toBe(12);
    // 0.45 passed under the old 0.35 threshold, but now fails under 0.55.
    jevReads(
      { pillar: "p0", skill: 0.45, voice: 0.9 },
      { pillar: "p1", skill: 0.6, voice: 0.9 },
    );
    const read = await readCmoMonth({
      pillars: PILLARS,
      voice: VOICE,
      pieces: [made("a", "linkedin"), made("b", "linkedin")],
    });
    expect(read.writing.a?.followsSkill).toBe(false);
    expect(read.writing.a?.missed).toContain(CMO_HUMAN_NON_SLOP_RULE);
    expect(
      read.writing.a?.missed.some((rule) =>
        rule.includes("never cites the business's own site"),
      ),
    ).toBe(true);
    expect(read.writing.b?.followsSkill).toBe(true);
  });

  it("bounds concurrent Jev calls to maxConcurrency", async () => {
    let active = 0;
    let peak = 0;
    evaluateWithJev.mockImplementation(async ({ questions }) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return {
        answers: new Map(
          Object.keys(questions as Record<string, unknown>).map((key) => [
            key,
            key.startsWith("pillar")
              ? { type: "choice", choice: "p0", probabilities: {} }
              : { type: "boolean", probability: 0.9 },
          ]),
        ),
        costUsd: 0.001,
      };
    });
    const many = Array.from({ length: 21 }, (_, index) => made(`p-${index}`));
    const read = await readCmoMonth({
      pillars: PILLARS,
      voice: VOICE,
      pieces: many,
      maxConcurrency: 3,
      retryDelayMs: 0,
    });
    expect(peak).toBeLessThanOrEqual(3);
    expect(Object.keys(read.writing)).toHaveLength(21);
  });

  it("caps production Jev workers at 12 and passes a 0.55 answer", async () => {
    let active = 0;
    let peak = 0;
    evaluateWithJev.mockImplementation(async ({ questions }) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 3));
      active--;
      return {
        answers: new Map(
          Object.keys(questions as Record<string, unknown>).map((key) => [
            key,
            { type: "boolean", probability: 0.55 },
          ]),
        ),
        costUsd: 0,
      };
    });
    const result = await readCmoMonth({
      pillars: [],
      voice: null,
      pieces: Array.from({ length: 45 }, (_, i) => made(String(i))),
    });
    expect(peak).toBe(12);
    expect(
      Object.values(result.writing).every((item) => item.followsSkill),
    ).toBe(true);
  });

  it("retries a missing human-writing verdict before awarding a pass", async () => {
    evaluateWithJev.mockImplementation(async ({ questions }) => ({
      answers: new Map(
        Object.entries(questions as Record<string, { instructions: string }>)
          .filter(([, q]) => !q.instructions.includes(CMO_HUMAN_NON_SLOP_RULE))
          .map(([key]) => [
            key,
            key.startsWith("pillar")
              ? { type: "choice", choice: "p0", probabilities: {} }
              : { type: "boolean", probability: 0.9 },
          ]),
      ),
      costUsd: 0.001,
    }));
    const checked = await readCmoMonth({
      pillars: PILLARS,
      voice: VOICE,
      pieces: [made("a")],
      retryDelayMs: 0,
    });
    expect(evaluateWithJev).toHaveBeenCalledTimes(2);
    expect(checked.writing.a?.followsSkill).not.toBe(true);
    expect(checked.incomplete).toEqual(["a"]);
  });
});

describe("cmo-v45 fault checks", () => {
  const questionsOf = (call: number) =>
    Object.values(
      (evaluateWithJev.mock.calls[call]?.[0] as {
        questions: Record<string, { instructions: string }>;
      })!.questions,
    ).map((question) => question.instructions);

  it("asks the fault rules only when the version opts in, the visual one only where a visual has words", async () => {
    evaluateWithJev.mockClear();
    jevReads({ skill: 0.9 }, { skill: 0.9 });
    await readCmoMonth({
      pillars: [],
      voice: null,
      guardrailOnly: true,
      pieces: [made("a"), made("b")],
    });
    expect(questionsOf(0).join("\n")).not.toContain(CMO_FAULT_NO_LEAK_RULE);

    evaluateWithJev.mockClear();
    jevReads({ skill: 0.9 }, { skill: 0.9 });
    await readCmoMonth({
      pillars: [],
      voice: null,
      guardrailOnly: true,
      faultChecks: true,
      pieces: [made("a"), { ...made("b"), slideHeadlines: ["Step one"] }],
    });
    const asked = questionsOf(0);
    expect(
      asked.filter((q) => q.includes(CMO_FAULT_NO_LEAK_RULE)),
    ).toHaveLength(2);
    expect(asked.filter((q) => q.includes(CMO_FAULT_NAMES_RULE))).toHaveLength(
      2,
    );
    expect(
      asked.filter((q) => q.includes(CMO_FAULT_VISUAL_MATCH_RULE)),
    ).toHaveLength(1);
  });

  it("holds claims about people in general to a source when facts are attached", async () => {
    evaluateWithJev.mockClear();
    jevReads({ skill: 0.9, facts: 0.9 });
    await readCmoMonth({
      pillars: [],
      voice: null,
      facts: cmoBrandFacts(
        { summary: "Acme routes leads." } as BrandBrain,
        undefined,
      ),
      faultChecks: true,
      pieces: [made("a")],
    });
    expect(questionsOf(0).find((q) => q.startsWith("Is "))).toContain(
      "'most sales teams…'",
    );
  });

  it("sends a piece that leaks a plan back for a rewrite naming the rule", async () => {
    evaluateWithJev.mockClear();
    evaluateWithJev.mockImplementation(
      async ({
        questions,
      }: {
        questions: Record<string, { instructions: string }>;
      }) => ({
        answers: new Map(
          Object.entries(questions).map(([key, question]) => [
            key,
            {
              type: "boolean",
              probability: question.instructions.includes(
                CMO_FAULT_NO_LEAK_RULE,
              )
                ? 0.1
                : 0.9,
            },
          ]),
        ),
        costUsd: 0.001,
      }),
    );
    const read = await readCmoMonth({
      pillars: [],
      voice: null,
      guardrailOnly: true,
      faultChecks: true,
      pieces: [made("a")],
    });
    expect(read.writing.a).toMatchObject({
      followsSkill: false,
      missed: [CMO_FAULT_NO_LEAK_RULE],
    });
  });
});

describe("cmoPostFaultProblems", () => {
  it("finds a misspelled brand name, an X post over 280 as X counts it and a cut Instagram opening", () => {
    expect(
      cmoPostFaultProblems(
        { channel: "x", format: "post" },
        "Brail Markets allows one open call per direction on each token.",
        "Brail Market",
      ),
    ).toEqual([
      'it writes the brand\'s name as "Brail Markets"; write it "Brail Market", exactly as the brand does',
    ]);
    // A reviewer counted 269; X counts cmo.xyz as a 23-character link.
    const rewrite =
      "Your old price called. It’s in the AI draft.\n\nBefore you pay for an AI marketing tool, ask who checks the facts. If the answer is always you, you’ve hired a proofreader, not a marketer.\n\nJoin Cuso’s waitlist at cmo.xyz for a free strategy and sample posts once invited.";
    expect(rewrite.length).toBeLessThan(280);
    expect(
      cmoPostFaultProblems({ channel: "x", format: "post" }, rewrite, "CMO"),
    ).toEqual([
      "it is 285 characters as X counts them (each link counts 23); keep it within 280",
    ]);
    expect(
      cmoPostFaultProblems({ channel: "x", format: "thread" }, rewrite, "CMO"),
    ).toEqual([]);
    // A Premium account may post past 280.
    expect(
      cmoPostFaultProblems(
        { channel: "x", format: "post" },
        rewrite,
        "CMO",
        "Premium",
      ),
    ).toEqual([]);
    expect(
      cmoPostFaultProblems(
        { channel: "instagram", format: "image" },
        `${"A live sales coaching pilot can look like a win ".repeat(3)}just because it was busy.\n\nMore.`,
        "Odrivyn",
      )[0],
    ).toContain("Instagram cuts the caption at about 125");
  });

  it("leaves a clean post in the founder's own length alone", () => {
    expect(
      cmoPostFaultProblems(
        { channel: "x", format: "post" },
        "An exact tie on a Brail Market call means the price finished where it started.",
        "Brail Market",
      ),
    ).toEqual([]);
  });
});

describe("cmoCountedProblems", () => {
  const description = "D".repeat(140);

  it("counts a page fix's title and description", () => {
    expect(
      cmoCountedProblems(
        "seo",
        "page_fix",
        `Page: https://acme.io\nTitle: ${"T".repeat(72)}\nDescription: ${"D".repeat(230)}\nHeading (H1): Acme`,
      ),
    ).toEqual([
      "its Title is 72 characters; make it at most 60",
      "its Description is 230 characters; make it 120 to 155",
    ]);
    expect(
      cmoCountedProblems(
        "seo",
        "page_fix",
        `Title: Lead routing for small teams | Acme\nDescription: ${description}`,
      ),
    ).toEqual([]);
  });

  it("wants an article's description line and its # title", () => {
    expect(
      cmoCountedProblems("seo", "article", "How to route leads\n\nText"),
    ).toEqual([
      "it has no Description line",
      "it has no # title",
      "it has no Link from: line naming the pages that should link to it",
    ]);
    expect(
      cmoCountedProblems(
        "seo",
        "article",
        `Description: ${description}\n\n# How to route leads\n\nLink from: /pricing, on "routing"`,
      ),
    ).toEqual([]);
  });

  it("takes an article's Link from as a line, a block or a heading, but not empty", () => {
    const article = `Description: ${description}\n\n# How to route leads\n\n`;
    for (const links of [
      'Link from:\n- /pricing, on "routing"\n- /teams, on "team routing"',
      '## Link from:\n- /pricing, on "routing"',
      '**Link from:** /pricing, on "routing"',
    ])
      expect(cmoCountedProblems("seo", "article", article + links)).toEqual([]);
    for (const empty of [
      "Link from:",
      "**Link from:**",
      "## Link from:",
      "Link from:\n\n## Next steps\nBook a demo.",
    ])
      expect(cmoCountedProblems("seo", "article", article + empty)).toEqual([
        "it has no Link from: line naming the pages that should link to it",
      ]);
  });

  it("counts a Meta ad's visible point and headline, and a display ad's fields", () => {
    expect(
      cmoCountedProblems(
        "meta_ads",
        "image_ad",
        `Primary text: ${"Dinner in twenty minutes ".repeat(6)}. Pick 3 recipes.\nHeadline: Your first box, 3 dinners for 2, delivered free\nButton: Get offer`,
      ),
    ).toEqual([
      "its primary text's first sentence is 151 characters; make its point fit in 125",
      'its headline "Your first box, 3 dinners for …" is 47 characters; make it at most 40',
    ]);
    expect(
      cmoCountedProblems(
        "meta_ads",
        "image_ad",
        "Primary text: Dinner in 20 minutes. Pick 3 recipes.\nHeadline: Your first box, 3 dinners\nButton: Get offer",
      ),
    ).toEqual([]);
    expect(
      cmoCountedProblems(
        "google_ads",
        "display_ad",
        "Short headline: Receipts sorted in minutes\nLong headline: Bookkeeping for freelancers\nDescription: Snap receipts and send one clean file.",
      ),
    ).toEqual([]);
    expect(
      cmoCountedProblems("google_ads", "display_ad", "Headline: Sorted"),
    ).toEqual([
      "it has no Short headline line",
      "it has no Long headline line",
      "it has no Description line",
    ]);
  });

  it("wants a newsletter's subject and preview, checks YouTube titles, and leaves other social posts to their save", () => {
    expect(cmoCountedProblems("newsletter", "issue", "Hi,\n\nNews.")).toEqual([
      "it has no Subject line",
      "it has no Preview line",
    ]);
    expect(
      cmoCountedProblems(
        "newsletter",
        "issue",
        "Subject: The 3 breads we are dropping\nPreview: And why.",
      ),
    ).toEqual([]);
    expect(
      cmoCountedProblems("youtube", "short", "Too short\n\nBody text."),
    ).toEqual([
      "its YouTube title (the first line) is 9 characters; make it a searchable 40 to 70 character title",
    ]);
    expect(
      cmoCountedProblems(
        "youtube",
        "short",
        "How to find a slow bike puncture in 60 seconds\n\nBody text.",
      ),
    ).toEqual([]);
    expect(
      cmoCountedProblems("youtube", "video", "2026 annual report"),
    ).toEqual([]);
    expect(cmoCountedProblems("linkedin", "post", "**Bold** wall")).toEqual([]);
  });
});

describe("cmoBrandFacts", () => {
  it("holds full profile facts, sitePages, industryResearch, and the plan's offer", () => {
    const section = (
      answer: string,
      findings: {
        point: string;
        evidence: "fact" | "claim" | "inference";
        confidence: "high" | "medium" | "low";
      }[] = [],
    ) => ({
      answer,
      findings,
      openQuestions: [],
    });
    const planOffer = {
      what: "14-day Teams trial",
      why: "Try routing first",
      proof: ["Teams from $12 per user on yearly billing"],
      action: "Start a 14-day Teams trial",
    };
    const facts = cmoBrandFacts(
      {
        summary: "Acme routes leads.",
        products: ["Router"],
        offers: [],
        voiceOfCustomer: [{ kind: "outcome", quote: "Set up in ten minutes" }],
        profile: {
          proof: section("Deel saves 6,000 hours"),
          pricing: section("Teams has a 14-day trial"),
          customers: section("Sales teams"),
          reputation: section("4.5 on G2"),
          company: section("Founded 2021", [
            {
              point: "Headquartered in Zurich.",
              evidence: "fact",
              confidence: "high",
            },
            {
              point: "Probably raises soon.",
              evidence: "inference",
              confidence: "low",
            },
          ]),
        },
      } as unknown as BrandBrain,
      planOffer,
      {
        sitePages: [
          {
            url: "https://acme.io/pricing",
            title: "Pricing",
            purpose: "pricing",
            facts: ["Starter is $29/mo"],
          },
        ],
        industry: [
          {
            id: "i1",
            point: "Response speed doubles conversion.",
            sourceTitle: "SaaS Benchmark",
          },
        ],
      },
    );
    expect(facts).toMatchObject({
      customerQuotes: ["Set up in ten minutes"],
      proof: { answer: "Deel saves 6,000 hours" },
      pricing: { answer: "Teams has a 14-day trial" },
      customers: { answer: "Sales teams" },
      reputation: { answer: "4.5 on G2" },
      profileFacts: {
        company: {
          answer: "Founded 2021",
          facts: ["Headquartered in Zurich."],
        },
      },
      sitePages: [
        {
          url: "https://acme.io/pricing",
          title: "Pricing",
          purpose: "pricing",
          facts: ["Starter is $29/mo"],
        },
      ],
      industryResearch: [
        {
          id: "i1",
          point: "Response speed doubles conversion.",
          sourceTitle: "SaaS Benchmark",
        },
      ],
      planOffer,
    });
    // Top-level sections are not duplicated inside profileFacts.
    expect(facts.profileFacts?.proof).toBeUndefined();
    expect(facts.profileFacts?.pricing).toBeUndefined();
    expect(facts.profileFacts?.customers).toBeUndefined();
    expect(facts.profileFacts?.reputation).toBeUndefined();
  });

  it("carries pending owner corrections and keeps competitor buyer quotes distinct from customerQuotes", () => {
    const brain: BrandBrain = {
      summary: "We deliver coffee.",
      voice: VOICE,
      audience: [],
      competitors: [{ name: "RivalBean", url: "https://rivalbean.example" }],
      alternatives: [],
      channels: [{ name: "Website", url: "https://dublinroast.example" }],
      questions: [
        {
          id: "q1",
          question: "Do you ship outside Ireland?",
          statement: "Ships internationally",
          section: "sales",
          answer: "no",
          note: "Ireland only for now.",
        },
      ],
      products: [],
      offers: [],
      voiceOfCustomer: [
        {
          kind: "outcome",
          quote: "Arrived warm and freshly ground.",
          sourceUrl: "https://trustpilot.com/review/dublinroast.example",
        },
        {
          kind: "pain",
          quote: "Their subscription portal kept double-billing.",
          sourceUrl: "https://g2.com/products/rivalbean/reviews",
        },
      ],
      profile: {
        sales: {
          answer: "We deliver nationwide.",
          openQuestions: [],
          findings: [
            {
              point: "Every county is served.",
              confidence: "high",
              evidence: "fact",
            },
          ],
          fix: {
            note: "We now deliver in Dublin only.",
            at: "2026-11-29",
            fixed: false,
          },
        },
      },
    };
    const facts = cmoBrandFacts(brain, undefined);
    expect(JSON.stringify(facts)).toContain("Dublin only");
    expect(facts.pendingCorrections).toEqual(
      expect.arrayContaining([
        { section: "sales", note: "We now deliver in Dublin only." },
        {
          section: "sales",
          note: "Ireland only for now.",
          overrides: "Ships internationally",
        },
      ]),
    );
    expect(facts.profileFacts?.sales?.ownerCorrection).toBe(
      "We now deliver in Dublin only.",
    );
    expect(facts.customerQuotes).toEqual(["Arrived warm and freshly ground."]);
    expect(facts.competitorBuyerQuotes).toEqual([
      "Their subscription portal kept double-billing.",
    ]);
  });

  it("does not let shared review-directory hosts in brain.channels reclassify competitor quotes as own-brand quotes, and filters pending no-answers cleanly", () => {
    const brain: BrandBrain = {
      summary: "Specialty coffee subscription in Dublin.",
      voice: { tone: "Warm", do: [], dont: [], examples: [] },
      audience: ["Home brewers"],
      competitors: [
        { name: "RivalBean", url: "https://rivalbean.example" },
        {
          name: "BigRoast",
          url: "https://www.trustpilot.com/review/bigroast.com",
        },
      ],
      alternatives: [],
      channels: [
        {
          name: "Trustpilot",
          url: "https://trustpilot.com/review/dublinroast.com",
        },
        { name: "Reddit", url: "https://www.reddit.com/r/dublinroast" },
      ],
      questions: [
        {
          id: "q-noteless",
          question: "Do you sell decaf pods?",
          statement: "Sells compostable decaf pods",
          section: "offer",
          answer: "no",
        },
        {
          id: "q-corrected",
          question: "Do you offer 24/7 phone support?",
          statement: "24/7 phone support",
          section: "sales",
          answer: "no",
          note: "Email only.",
          corrected: true,
        },
      ],
      products: [],
      offers: [
        {
          name: "Roaster Box",
          what: "Fresh beans weekly",
          price: "€18",
          url: "https://dublinroast.com/box",
        },
      ],
      voiceOfCustomer: [
        {
          kind: "outcome",
          quote: "Best espresso crema in Dublin.",
          sourceUrl: "https://www.trustpilot.com/review/dublinroast.com",
        },
        {
          kind: "pain",
          quote: "RivalBean bags arrived two weeks stale.",
          sourceUrl: "https://www.trustpilot.com/review/rivalbean.com",
        },
        {
          kind: "pain",
          quote: "BigRoast support never answered our ticket.",
          sourceUrl: "https://www.reddit.com/r/coffee/comments/1/bigroast_help",
        },
      ],
      profile: {},
    };
    const facts = cmoBrandFacts(brain, undefined);
    expect(facts.customerQuotes).toEqual(["Best espresso crema in Dublin."]);
    expect(facts.competitorBuyerQuotes).toEqual([
      "RivalBean bags arrived two weeks stale.",
      "BigRoast support never answered our ticket.",
    ]);
    expect(facts.pendingCorrections).toEqual([
      {
        section: "offer",
        note: "Owner rejected: Sells compostable decaf pods",
        overrides: "Sells compostable decaf pods",
      },
    ]);
  });
});

describe("cmoRewriteMessage", () => {
  it("lists each piece with its reasons and hands over its channel's skills", () => {
    const message = cmoRewriteMessage({
      businessName: "acme.io",
      shares: [{ name: "Lead routing", planned: 50, made: 75, pieces: 3 }],
      pieces: [
        {
          ...entry("c", { channel: "x" }),
          reasons: ["misses its network's writing skill"],
          offPillar: true,
        },
      ],
    });
    expect(message).toContain(
      "- Lead routing: planned 50%, made 75% (3 pieces)",
    );
    expect(message).toContain(
      '- c · x/post · "Piece c" · misses its network\'s writing skill',
    );
    expect(message).toContain('<skill id="x">');
    expect(message).not.toContain('<skill id="linkedin">');
    expect(message).toContain("Change only what a piece's line names");
    expect(message).toContain("DONE:");

    const linkedinMessage = cmoRewriteMessage({
      businessName: "acme.io",
      shares: [],
      pieces: [
        {
          ...entry("li-1", { channel: "linkedin" }),
          reasons: ["misses its network's writing skill"],
          offPillar: false,
        },
      ],
    });
    expect(linkedinMessage).toContain("Never cite the business's own site");
  });

  it("leaves the pillar shares out when no piece here is off its pillar", () => {
    const message = cmoRewriteMessage({
      businessName: "acme.io",
      shares: [{ name: "Lead routing", planned: 50, made: 75, pieces: 3 }],
      pieces: [
        {
          ...entry("c"),
          reasons: ["misses its network's writing skill"],
          offPillar: false,
        },
      ],
    });
    expect(message).not.toContain("These pillars are off the strategy");
  });

  it("routes script, hookLine and slideHeadline failures to save_strategy part pieces", () => {
    const message = cmoRewriteMessage({
      businessName: "acme.io",
      shares: [],
      pieces: [
        {
          ...entry("reel-1", { channel: "instagram", format: "reel" }),
          reasons: ["its script leaks a prompt label"],
          offPillar: false,
        },
      ],
    });
    expect(message).toContain(
      "cannot be edited with update_social_posts: save_strategy part pieces",
    );
    expect(message).toContain(
      "[update script/hookLine/slideHeadlines via save_strategy part pieces]",
    );
  });
});

describe("advanceCmoMonthReview", () => {
  const startRewrite = vi.fn();
  const base = {
    sokoBotId: "bot-1",
    businessName: "acme.io",
    voice: VOICE,
    strategy: {
      pillars: PILLARS,
      calendar: [
        entry("a"),
        entry("b"),
        entry("c", { pillar: "Setup in minutes" }),
        entry("d", { pillar: "Setup in minutes" }),
      ],
    },
    runIdPrefix: "cmo-production:bot-1:1:",
    ready: 4,
    now: NOW,
    startRewrite,
  };

  it("starts one rewrite run when the month is off its pillars, and bills the read", async () => {
    jevReads(
      { pillar: "p0" },
      { pillar: "p0" },
      { pillar: "p0" },
      { pillar: "p1" },
    );
    await advanceCmoMonthReview({
      ...base,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          monthReview: expect.objectContaining({
            round: 1,
            rewriteRunId: "cmo-production:bot-1:1:review:4",
          }),
        },
      }),
    );
    const [message, runId] = startRewrite.mock.calls[0] ?? [];
    expect(runId).toBe("cmo-production:bot-1:1:review:4");
    expect(message).toContain(
      "- Lead routing: planned 50%, made 75% (3 pieces)",
    );
    expect(message).toContain(
      '- c · linkedin/post · "Piece c" · pillar Setup in minutes, but reads as Lead routing',
    );
    expect(message).not.toContain("- d ·");
    expect(recordUsage).toHaveBeenCalledWith({
      sokoBotId: "bot-1",
      key: "cmo-review:v1:1",
      costUsd: 0.001,
    });
  });

  // cmo-v8: posts with other words and one point passed the word compare.
  it("rewrites a piece whose words argue another piece's claim", async () => {
    otherClaimArgued.mockImplementation(async (text: string) => ({
      problem:
        text === "Words of b"
          ? 'Rewrite the post: it argues another piece\'s claim ("Routing books the right rep"), not its own ("Setup takes minutes"). Make the post argue its own claim.'
          : null,
      costUsd: 0.000_1,
    }));
    jevReads({ pillar: "p0" }, { pillar: "p0" });
    await advanceCmoMonthReview({
      ...base,
      strategy: {
        pillars: PILLARS,
        calendar: [
          entry("a", { claim: "Routing books the right rep" }),
          entry("b", { claim: "Setup takes minutes" }),
        ],
      },
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    const [message] = startRewrite.mock.calls[0] ?? [];
    expect(message).toContain(
      '- b · linkedin/post · "Piece b" · argues another piece\'s claim ("Routing books the right rep")',
    );
    expect(message).not.toContain("- a ·");
    expect(otherClaimArgued).toHaveBeenCalledWith(
      "Words of a",
      "Routing books the right rep",
      ["Routing books the right rep", "Setup takes minutes"],
    );
  });

  it("records how many pictures took each kind of print", async () => {
    referenceFindMany.mockResolvedValue([
      { id: "ref-1", kind: "poster" },
      { id: "ref-2", kind: "infographic" },
      { id: "ref-3", kind: "poster" },
    ]);
    jevReads({ pillar: "p0" }, { pillar: "p0" }, { pillar: "p1" });
    await advanceCmoMonthReview({
      ...base,
      strategy: {
        pillars: PILLARS,
        calendar: [
          entry("a", { styleReferenceId: "ref-1" }),
          entry("b", { styleReferenceId: "ref-2" }),
          entry("c", { styleReferenceId: "ref-3", pillar: "Setup in minutes" }),
        ],
      },
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    expect(updateMany.mock.calls[0]?.[0].data.monthReview.pictureKinds).toEqual(
      {
        poster: 2,
        infographic: 1,
      },
    );
  });

  it("checks Cuso's Project credits for a low balance after the read was charged", async () => {
    recordUsage.mockResolvedValue({
      chargedCents: 20n,
      cusoProjectId: "project-1",
    });
    jevReads({ pillar: "p0" });
    await advanceCmoMonthReview({
      ...base,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    expect(notifyCusoLowCredits).toHaveBeenCalledWith(
      "project-1",
      expect.objectContaining({ network: "mainnet" }),
    );
  });

  it("checks nothing when the read charged nothing", async () => {
    jevReads({ pillar: "p0" });
    await advanceCmoMonthReview({
      ...base,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    expect(notifyCusoLowCredits).not.toHaveBeenCalled();
  });

  it("rewrites a piece that misses its skill even when the pillars hold", async () => {
    jevReads(
      { pillar: "p0" },
      { pillar: "p0", skill: 0.1 },
      { pillar: "p1" },
      { pillar: "p1" },
    );
    await advanceCmoMonthReview({
      ...base,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    const [message] = startRewrite.mock.calls[0] ?? [];
    expect(message).toContain('- b · linkedin/post · "Piece b" · misses "');
    expect(message).not.toContain("These pillars are off the strategy");
  });

  it("stores the review and rewrites nothing when every piece holds", async () => {
    jevReads(
      { pillar: "p0" },
      { pillar: "p0" },
      { pillar: "p1" },
      { pillar: "p1" },
    );
    await advanceCmoMonthReview({
      ...base,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(startRewrite).not.toHaveBeenCalled();
  });

  it("starts nothing when another sync stored the review first", async () => {
    jevReads(
      { pillar: "p0" },
      { pillar: "p0" },
      { pillar: "p0" },
      { pillar: "p1" },
    );
    updateMany.mockResolvedValueOnce({ count: 0 });
    await advanceCmoMonthReview({
      ...base,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    expect(startRewrite).not.toHaveBeenCalled();
  });

  it("reads the month again once the rewrite ends, and never rewrites twice", async () => {
    const first = review({
      pieces: { a: "Lead routing" },
      rewriteRunId: "cmo-production:bot-1:1:review:4",
    });
    await advanceCmoMonthReview({
      ...base,
      version: { id: "v1", monthReview: first },
      runs: [{ clientTurnId: first.rewriteRunId!, status: "RUNNING" }],
    });
    expect(evaluateWithJev).not.toHaveBeenCalled();

    jevReads(
      { pillar: "p0", skill: 0.1 },
      { pillar: "p0" },
      { pillar: "p0" },
      { pillar: "p1" },
    );
    await advanceCmoMonthReview({
      ...base,
      version: { id: "v1", monthReview: first },
      runs: [{ clientTurnId: first.rewriteRunId!, status: "COMPLETED" }],
    });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { monthReview: expect.objectContaining({ round: 2 }) },
      }),
    );
    expect(startRewrite).not.toHaveBeenCalled();
    expect(recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({ key: "cmo-review:v1:2" }),
    );
  });

  it("reads a review stored before writing was checked", async () => {
    await advanceCmoMonthReview({
      ...base,
      version: {
        id: "v1",
        monthReview: { round: 1, checkedAt: NOW.toISOString(), pieces: {} },
      },
      runs: [],
    });
    expect(evaluateWithJev).not.toHaveBeenCalled();
  });

  it("reads a Project file's words for a piece that is not a Social post", async () => {
    readPieceText.mockResolvedValue("The whole article");
    jevReads({ pillar: "p1" });
    await advanceCmoMonthReview({
      ...base,
      versionId: "cmo-v31",
      strategy: {
        pillars: PILLARS,
        calendar: [
          entry("f", {
            channel: "seo",
            format: "article",
            draft: undefined,
            fileId: "file-1",
          }),
        ],
      },
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    const [call] = evaluateWithJev.mock.calls[0] ?? [];
    expect(call.state.pieces[0].text).toBe("The whole article");
    const asked = Object.values(
      call.questions as Record<string, { instructions: string }>,
    )
      .map((question) => question.instructions)
      .join(" ");
    expect(asked).toMatch(/Article:/);
    expect(asked).not.toMatch(/Page fix/);
  });

  it("chunks large rewrite sets into bounded batches and dispatches them sequentially before round 2", async () => {
    const pieces = Array.from({ length: 28 }, (_, index) =>
      entry(`p${index + 1}`, {
        channel: index % 2 === 0 ? "x" : "linkedin",
        date: `2026-12-${String((index % 20) + 1).padStart(2, "0")}`,
      }),
    );
    const chunks = cmoRewriteChunks(
      pieces.map((piece) => ({
        ...piece,
        reasons: ["does not sound like the brand"],
        offPillar: false,
      })),
    );
    expect(chunks.length).toBe(Math.ceil(28 / CMO_REWRITE_CHUNK_SIZE));
    expect(
      chunks.every((chunk) => chunk.length <= CMO_REWRITE_CHUNK_SIZE),
    ).toBe(true);
    expect(
      chunks
        .flat()
        .map((piece) => piece.id)
        .sort(),
    ).toEqual(pieces.map((piece) => piece.id).sort());

    // End-to-end sequential chunk advancement with chunkSize = 2 across 5 failing pieces (3 chunks: 2, 2, 1).
    const five = pieces.slice(0, 5);
    const reviewState: { current: CmoMonthReview | null } = { current: null };
    updateMany.mockImplementation(async ({ data }) => {
      reviewState.current = data.monthReview;
      return { count: 1 };
    });
    const started: { runId: string; message: string }[] = [];
    const onRewrite = vi.fn(async (message: string, runId: string) => {
      started.push({ runId, message });
    });

    // Round 1 Jev reads all 5 pieces and flags all 5.
    evaluateWithJev.mockReset();
    evaluateWithJev.mockImplementation(async ({ state, questions }) => {
      const answers = new Map<string, unknown>();
      for (const [key, q] of Object.entries(
        questions as Record<string, { type: string }>,
      )) {
        if (q.type === "choice")
          answers.set(key, { type: "choice", choice: "p0" });
        else if (key.startsWith("voice"))
          answers.set(key, { type: "boolean", probability: 0.1 });
        else answers.set(key, { type: "boolean", probability: 0.9 });
      }
      return { answers, costUsd: 0.001 * (state.pieces as unknown[]).length };
    });

    await advanceCmoMonthReview({
      ...base,
      strategy: { pillars: PILLARS, calendar: five },
      version: { id: "v-chunk", monthReview: null },
      runs: [],
      ready: 5,
      rewriteChunkSize: 2,
      startRewrite: onRewrite,
    });

    expect(started).toHaveLength(1);
    expect(started[0]!.runId).toBe("cmo-production:bot-1:1:review:5:1");
    expect(started[0]!.message).toContain("(batch 1 of 3)");
    expect(reviewState.current?.rewriteRunId).toBe(
      "cmo-production:bot-1:1:review:5:1",
    );
    expect(reviewState.current?.rewriteQueue).toHaveLength(2);
    const round1JevCalls = evaluateWithJev.mock.calls.length;

    // While batch 1 is running, nothing advances.
    await advanceCmoMonthReview({
      ...base,
      strategy: { pillars: PILLARS, calendar: five },
      version: { id: "v-chunk", monthReview: reviewState.current },
      runs: [
        {
          clientTurnId: "cmo-production:bot-1:1:review:5:1",
          status: "RUNNING",
        },
      ],
      ready: 5,
      rewriteChunkSize: 2,
      startRewrite: onRewrite,
    });
    expect(started).toHaveLength(1);

    // Batch 1 completes -> dispatches batch 2 WITHOUT extra Jev calls.
    await advanceCmoMonthReview({
      ...base,
      strategy: { pillars: PILLARS, calendar: five },
      version: { id: "v-chunk", monthReview: reviewState.current },
      runs: [
        {
          clientTurnId: "cmo-production:bot-1:1:review:5:1",
          status: "COMPLETED",
        },
      ],
      ready: 5,
      rewriteChunkSize: 2,
      startRewrite: onRewrite,
    });
    expect(started).toHaveLength(2);
    expect(started[1]!.runId).toBe("cmo-production:bot-1:1:review:5:2");
    expect(started[1]!.message).toContain("(batch 2 of 3)");
    expect(evaluateWithJev.mock.calls.length).toBe(round1JevCalls);
    expect(reviewState.current?.rewriteQueue).toHaveLength(1);

    // Batch 2 completes -> dispatches batch 3 and clears rewriteQueue.
    await advanceCmoMonthReview({
      ...base,
      strategy: { pillars: PILLARS, calendar: five },
      version: { id: "v-chunk", monthReview: reviewState.current },
      runs: [
        {
          clientTurnId: "cmo-production:bot-1:1:review:5:2",
          status: "COMPLETED",
        },
      ],
      ready: 5,
      rewriteChunkSize: 2,
      startRewrite: onRewrite,
    });
    expect(started).toHaveLength(3);
    expect(started[2]!.runId).toBe("cmo-production:bot-1:1:review:5:3");
    expect(started[2]!.message).toContain("(batch 3 of 3)");
    expect(reviewState.current?.rewriteQueue).toBeUndefined();
    expect(reviewState.current?.rewriteRunIds).toEqual([
      "cmo-production:bot-1:1:review:5:1",
      "cmo-production:bot-1:1:review:5:2",
      "cmo-production:bot-1:1:review:5:3",
    ]);

    // Batch 3 completes -> runs Round 2 Jev re-read and finishes with round: 2.
    await advanceCmoMonthReview({
      ...base,
      strategy: { pillars: PILLARS, calendar: five },
      version: { id: "v-chunk", monthReview: reviewState.current },
      runs: [
        {
          clientTurnId: "cmo-production:bot-1:1:review:5:3",
          status: "COMPLETED",
        },
      ],
      ready: 5,
      rewriteChunkSize: 2,
      startRewrite: onRewrite,
    });
    expect(started).toHaveLength(3);
    expect(reviewState.current?.round).toBe(2);
    expect(evaluateWithJev.mock.calls.length).toBeGreaterThan(round1JevCalls);
  });

  it("rolls back monthReview CAS state if startRewrite fails so the next sync retries cleanly", async () => {
    const pieces = ["p1", "p2", "p3"].map((id, index) =>
      entry(id, {
        channel: "x",
        date: `2026-12-1${index}`,
      }),
    );
    const initial: CmoMonthReview = {
      round: 1,
      checkedAt: "2026-12-01T00:00:00.000Z",
      pieces: {},
      writing: {
        p1: {
          followsSkill: false,
          soundsLikeBrand: true,
          missed: [],
          problems: ["fix 1"],
        },
        p2: {
          followsSkill: false,
          soundsLikeBrand: true,
          missed: [],
          problems: ["fix 2"],
        },
        p3: {
          followsSkill: false,
          soundsLikeBrand: true,
          missed: [],
          problems: ["fix 3"],
        },
      },
      rewriteRunId: "cmo-production:bot-1:1:review:3:1",
      rewriteRunIds: ["cmo-production:bot-1:1:review:3:1"],
      rewriteQueue: [["p2"], ["p3"]],
    };
    let stored: CmoMonthReview | null = initial;
    updateMany.mockImplementation(async ({ data }) => {
      stored = data.monthReview === null ? null : data.monthReview;
      return { count: 1 };
    });

    // Chunk 2 launch throws transiently -> monthReview rolls back to initial state.
    await expect(
      advanceCmoMonthReview({
        ...base,
        strategy: { pillars: PILLARS, calendar: pieces },
        version: { id: "v-rollback", monthReview: stored },
        runs: [
          {
            clientTurnId: "cmo-production:bot-1:1:review:3:1",
            status: "COMPLETED",
          },
        ],
        ready: 3,
        startRewrite: async () => {
          throw new Error("transient launch failure");
        },
      }),
    ).rejects.toThrow("transient launch failure");

    expect(stored).toEqual(initial);

    // Next sync cleanly dispatches chunk 2 and advances rewriteQueue.
    const retried: string[] = [];
    await advanceCmoMonthReview({
      ...base,
      strategy: { pillars: PILLARS, calendar: pieces },
      version: { id: "v-rollback", monthReview: stored },
      runs: [
        {
          clientTurnId: "cmo-production:bot-1:1:review:3:1",
          status: "COMPLETED",
        },
      ],
      ready: 3,
      startRewrite: async (_message, runId) => {
        retried.push(runId);
      },
    });
    expect(retried).toEqual(["cmo-production:bot-1:1:review:3:2"]);
    expect(stored?.rewriteRunId).toBe("cmo-production:bot-1:1:review:3:2");
    expect(stored?.rewriteQueue).toEqual([["p3"]]);

    // Round-1 startRewrite failure keeps Jev's paid verdicts and queues the rewrite
    // chunks so the next sync retries startRewrite without re-running Jev.
    let round1Stored = null as CmoMonthReview | null;
    updateMany.mockImplementation(async ({ data }) => {
      round1Stored = data.monthReview;
      return { count: 1 };
    });
    jevReads({ pillar: "p0", skill: 0.1 }, { pillar: "p1" });
    await expect(
      advanceCmoMonthReview({
        ...base,
        strategy: { pillars: PILLARS, calendar: pieces.slice(0, 2) },
        version: { id: "v-r1-rollback", monthReview: null },
        runs: [],
        ready: 2,
        startRewrite: async () => {
          throw new Error("round-1 launch failure");
        },
      }),
    ).rejects.toThrow("round-1 launch failure");
    expect(round1Stored).toMatchObject({
      round: 1,
      rewriteQueue: [["p1"]],
    });
    expect(round1Stored?.rewriteRunId).toBeUndefined();

    // Next sync dispatches the queued rewrite directly without calling Jev again.
    evaluateWithJev.mockClear();
    startRewrite.mockClear();
    await advanceCmoMonthReview({
      ...base,
      strategy: { pillars: PILLARS, calendar: pieces.slice(0, 2) },
      version: { id: "v-r1-rollback", monthReview: round1Stored },
      runs: [],
      ready: 2,
      startRewrite,
    });
    expect(evaluateWithJev).not.toHaveBeenCalled();
    expect(startRewrite).toHaveBeenCalledTimes(1);

    // Drained rewriteQueue with zero remaining made pieces clears stale rewriteQueue on early return.
    let drainedStored: CmoMonthReview | null = {
      ...initial,
      rewriteQueue: [["p2"]],
    };
    updateMany.mockImplementation(async ({ data }) => {
      drainedStored = data.monthReview;
      return { count: 1 };
    });
    await advanceCmoMonthReview({
      ...base,
      strategy: {
        pillars: PILLARS,
        calendar: [entry("p2", { status: "skipped" })],
      },
      version: { id: "v-drained", monthReview: drainedStored },
      runs: [
        {
          clientTurnId: "cmo-production:bot-1:1:review:3:1",
          status: "COMPLETED",
        },
      ],
      ready: 1,
    });
    expect(drainedStored?.rewriteQueue).toBeUndefined();
  });

  it("caps incomplete Jev resume retries at 3 with deterministic billing keys and closes the round", async () => {
    const strategy = {
      pillars: PILLARS,
      calendar: [entry("a"), entry("b")],
    };
    let stored: CmoMonthReview | null = {
      round: 1,
      checkedAt: NOW.toISOString(),
      pieces: { a: PILLARS[0]!.name },
      writing: {
        a: {
          followsSkill: true,
          soundsLikeBrand: true,
          missed: [],
          problems: [],
        },
      },
      incomplete: ["b"],
    };
    updateMany.mockImplementation(async ({ data }) => {
      stored = data.monthReview;
      return { count: 1 };
    });
    evaluateWithJev.mockRejectedValue(new Error("persistent outage"));
    recordUsage.mockClear();

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await advanceCmoMonthReview({
        ...base,
        strategy,
        version: { id: "v-cap", monthReview: stored },
        runs: [],
        ready: 2,
        now: new Date(NOW.getTime() + attempt * 60_000),
      });
      expect(recordUsage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          key: `cmo-review:v-cap:1:resume:${attempt}`,
        }),
      );
      if (attempt < 3) {
        expect(stored?.incomplete).toEqual(["b"]);
        expect(stored?.resumeAttempts).toBe(attempt);
      } else {
        // Attempt 3 drops remaining incomplete so the round closes cleanly.
        expect(stored?.incomplete).toBeUndefined();
        expect(stored?.resumeAttempts).toBeUndefined();
      }
    }
  });

  it("re-dispatches a crashed rewrite run with no SokoBotTurn row after 10 minutes instead of wedging forever", async () => {
    const strategy = {
      pillars: PILLARS,
      calendar: [entry("p1"), entry("p2")],
    };
    let stored: CmoMonthReview = {
      round: 1,
      checkedAt: NOW.toISOString(),
      pieces: { p1: PILLARS[0]!.name, p2: PILLARS[1]!.name },
      writing: {
        p1: {
          followsSkill: false,
          soundsLikeBrand: true,
          missed: ["rule 1"],
          problems: [],
        },
        p2: {
          followsSkill: true,
          soundsLikeBrand: true,
          missed: [],
          problems: [],
        },
      },
      rewriteRunId: "cmo-production:bot-1:1:review:2",
      rewriteDispatchedAt: NOW.toISOString(),
      rewritePendingIds: ["p1"],
    };
    updateMany.mockImplementation(async ({ data }) => {
      stored = data.monthReview;
      return { count: 1 };
    });
    startRewrite.mockClear();

    // 2 minutes later: still within 10-minute grace window -> waits.
    await advanceCmoMonthReview({
      ...base,
      strategy,
      version: { id: "v-crash", monthReview: stored },
      runs: [],
      ready: 2,
      now: new Date(NOW.getTime() + 2 * 60_000),
      startRewrite,
    });
    expect(startRewrite).not.toHaveBeenCalled();

    // 11 minutes later with still no turn row -> re-dispatches idempotently.
    await advanceCmoMonthReview({
      ...base,
      strategy,
      version: { id: "v-crash", monthReview: stored },
      runs: [],
      ready: 2,
      now: new Date(NOW.getTime() + 11 * 60_000),
      startRewrite,
    });
    expect(startRewrite).toHaveBeenCalledTimes(1);
    expect(startRewrite).toHaveBeenCalledWith(
      expect.any(String),
      "cmo-production:bot-1:1:review:2",
    );
  });

  it("does not complete the month on a Jev outage and one counted error, and resumes unread pieces on recovery", async () => {
    evaluateWithJev.mockRejectedValue(new Error("fixture outage"));
    const strategy = {
      pillars: PILLARS,
      calendar: [
        entry("bad", {
          channel: "youtube",
          format: "short",
          status: "published",
          draft: "Brief",
        }),
        entry("unread"),
      ],
    };
    await advanceCmoMonthReview({
      ...base,
      strategy,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    const stored = updateMany.mock.calls.at(-1)?.[0].data.monthReview;
    expect(stored).toMatchObject({
      round: 1,
      incomplete: ["bad", "unread"],
    });
    expect(stored.rewriteRunId).toBeUndefined();
    expect(startRewrite).not.toHaveBeenCalled();

    const callsBeforeRecovery = evaluateWithJev.mock.calls.length;
    jevReads({ pillar: "p0" }, { pillar: "p1" });
    await advanceCmoMonthReview({
      ...base,
      strategy,
      version: { id: "v1", monthReview: stored },
      runs: [],
    });
    expect(evaluateWithJev.mock.calls.length).toBeGreaterThan(
      callsBeforeRecovery,
    );
    const recovered = updateMany.mock.calls.at(-1)?.[0].data.monthReview;
    expect(recovered.incomplete).toBeUndefined();
    expect(recovered.pieces).toEqual({
      bad: "Lead routing",
      unread: "Setup in minutes",
    });
  });

  it("reads only materialized first comments belonging to the approved strategy", async () => {
    jevReads({ pillar: "p0" }, { pillar: "p1" });
    const postId = "f277abf2-aeb6-4a82-928c-b47c8eb357b4";
    const strategy = {
      pillars: PILLARS,
      calendar: [entry(postId, { socialPostId: postId }), entry("menu-idea")],
    };
    await advanceCmoMonthReview({
      ...base,
      strategy,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    const where = socialPostFindMany.mock.calls[0]?.[0].where;
    expect(where).toMatchObject({ marketingStrategyId: "v1" });
    expect(where.id.in).toEqual([postId]);
  });

  it("grades the printed slide words separately from the artist's visual directions", async () => {
    jevReads({ pillar: "p0" });
    const strategy = {
      pillars: PILLARS,
      calendar: [
        entry("cards", {
          channel: "instagram",
          format: "carousel",
          slides: ["Slide 1: close-up of the oven"],
          slideHeadlines: ["Our stone oven"],
        }),
      ],
    };
    await advanceCmoMonthReview({
      ...base,
      strategy,
      version: { id: "v1", monthReview: null },
      runs: [],
    });
    const stored = updateMany.mock.calls[0]?.[0].data.monthReview;
    expect(stored.writing.cards.problems).toEqual([]);
    const [call] = evaluateWithJev.mock.calls[0] ?? [];
    expect(call.state.pieces[0].slideHeadlines).toEqual(["Our stone oven"]);
    expect(call.state.pieces[0].slides).toEqual([
      {
        slide: 1,
        headline: "Our stone oven",
        visualDirection: "Slide 1: close-up of the oven",
      },
    ]);
  });

  it("grades videoOf captions, scripts, hookLine, slideHeadlines, and firstComment without double-counting videoOf pillars", async () => {
    const videoPostId = "11111111-1111-4111-8111-111111111111";
    socialPostFindMany.mockResolvedValueOnce([
      { id: videoPostId, firstComment: "Unlock — https://acme.io" },
    ]);
    jevReads({ pillar: "p0" }, { skill: 0.9 }, { pillar: "p1" });
    await advanceCmoMonthReview({
      ...base,
      strategy: {
        pillars: PILLARS,
        calendar: [
          entry("v1", {
            socialPostId: videoPostId,
            channel: "instagram",
            format: "reel",
            draft: "Watch our team route leads in real time.",
            script: "Hook: Every lead hits the right rep in seconds.",
            hookLine: "Unlock a game-changer for routing",
          }),
          entry("v1@youtube", {
            channel: "youtube",
            format: "short",
            videoOf: "v1",
            draft: "Short\n\nWatch how routing works.",
          }),
          entry("c1", {
            channel: "instagram",
            format: "carousel",
            pillar: "Setup in minutes",
            draft: "Three steps to connect your CRM today.",
            slides: ["Slide 1: studio photo of dashboard", "Team routing map"],
            slideHeadlines: [
              "Slide 1: Check your routing rules",
              "Map every owner",
            ],
          }),
        ],
      },
      version: { id: "v1", monthReview: null },
      runs: [],
    });

    const [call] = evaluateWithJev.mock.calls[0] ?? [];
    // videoOf child is sent to Jev for skill/voice grading, but has NO pillar question.
    expect(call.state.pieces).toHaveLength(3);
    expect(call.state.pieces[0]).toMatchObject({
      script: "Hook: Every lead hits the right rep in seconds.",
      hookLine: "Unlock a game-changer for routing",
      firstComment: "Unlock — https://acme.io",
    });
    expect(call.state.pieces[2]).toMatchObject({
      slideHeadlines: ["Slide 1: Check your routing rules", "Map every owner"],
      slides: [
        {
          slide: 1,
          headline: "Slide 1: Check your routing rules",
          visualDirection: "Slide 1: studio photo of dashboard",
        },
        {
          slide: 2,
          headline: "Map every owner",
          visualDirection: "Team routing map",
        },
      ],
    });
    expect(call.questions.pillar0).toBeDefined();
    expect(call.questions.pillar1).toBeUndefined();
    expect(call.questions.pillar2).toBeDefined();

    const storedReview = updateMany.mock.calls[0]?.[0].data.monthReview;
    // Pillar counts include ONLY v1 and c1 (50/50), NOT v1@youtube.
    expect(storedReview.pieces).toEqual({
      v1: "Lead routing",
      c1: "Setup in minutes",
    });
    expect(storedReview.writing.v1.problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/its script leaks a prompt label/),
        expect.stringMatching(/its hookLine uses a stock phrase/),
        expect.stringMatching(/its firstComment has an em dash/),
      ]),
    );
    expect(storedReview.writing["v1@youtube"].problems).toEqual([
      "its YouTube title (the first line) is 5 characters; make it a searchable 40 to 70 character title",
    ]);
    expect(storedReview.writing.c1.problems).toEqual([
      'slide 1 headline leaks a prompt label ("Hook:", "CTA:", "Caption:", "Slide 1:") into the post text',
    ]);
  });

  it("attaches productReference and pagePaths to Jev state and extends facts instruction only when excerpts are present", async () => {
    evaluateWithJev.mockResolvedValue({
      answers: new Map([
        ["pillar0", { type: "choice", choice: "p0", probability: 0.95 }],
        ["facts0", { type: "boolean", value: true, probability: 0.95 }],
        ["voice0", { type: "boolean", value: true, probability: 0.95 }],
      ]),
      costUsd: 0.001,
    });

    await readCmoMonth({
      pillars: [{ name: "Lead routing", share: 100 }],
      voice: null,
      facts: {
        summary: "Routes leads",
        products: [],
        offers: [],
        customerQuotes: [],
        planOffer: undefined,
      },
      productContext: {
        pathsByPieceId: new Map([["p1", ["/features"]]]),
        noteTextByPath: new Map([
          [
            "/features",
            "## The page's words\n\nRouting assigns inbound leads by territory in under 15 seconds.",
          ],
        ]),
      },
      pieces: [
        {
          id: "p1",
          channel: "x",
          format: "post",
          title: "Territory routing",
          text: "Inbound leads assign by territory in under 15 seconds.",
          brief: "Show territory routing speed.",
          problems: [],
        },
      ],
    });

    const withContextCall = evaluateWithJev.mock.calls[0]?.[0] as {
      state: {
        productReference?: Record<string, string>;
        pieces: { pagePaths?: string[] }[];
      };
      questions: { facts0: { instructions: string } };
    };
    expect(withContextCall.state.productReference?.["/features"]).toContain(
      "under 15 seconds",
    );
    expect(withContextCall.state.pieces[0]?.pagePaths).toEqual(["/features"]);
    expect(withContextCall.questions.facts0.instructions).toContain(
      "productReference",
    );

    evaluateWithJev.mockClear();
    await readCmoMonth({
      pillars: [{ name: "Lead routing", share: 100 }],
      voice: null,
      facts: {
        summary: "Routes leads",
        products: [],
        offers: [],
        customerQuotes: [],
        planOffer: undefined,
      },
      pieces: [
        {
          id: "p1",
          channel: "x",
          format: "post",
          title: "Territory routing",
          text: "Route leads fast.",
          problems: [],
        },
      ],
    });
    const withoutContextCall = evaluateWithJev.mock.calls[0]?.[0] as {
      state: { productReference?: Record<string, string> };
      questions: { facts0: { instructions: string } };
    };
    expect(withoutContextCall.state.productReference).toBeUndefined();
    expect(withoutContextCall.questions.facts0.instructions).not.toContain(
      "productReference",
    );
  });

  it("gates product-page context on versionId in advanceCmoMonthReview and loads > 6 pages for cmo-v32 months", async () => {
    const brandMediaMod = await import("@/services/cmo-brand-media.service");
    const jsonSpy = vi
      .spyOn(brandMediaMod, "readCmoResearchJson")
      .mockResolvedValue(null);
    const textsSpy = vi
      .spyOn(brandMediaMod, "readCmoResearchTextsByFileIds")
      .mockImplementation(async (_projectId, _within, fileIds) => {
        const out = new Map<string, string>();
        for (const id of fileIds) {
          out.set(
            id,
            `## The page's words\n\nDetailed verified product mechanics for ${id} so Jev can verify concrete claims.`,
          );
        }
        return out;
      });

    try {
      const sitePages = Array.from({ length: 8 }, (_, i) => ({
        name: `page-${i}`,
        url: `https://acme.io/page-${i}`,
        title: `Page ${i}`,
        summary: `Overview of page ${i}`,
        facts: [`Page ${i} handles step ${i}`],
        desktopFileId: null,
        phoneFileId: null,
        noteFileId: `note-file-${i}`,
        readAt: "2026-11-01T00:00:00Z",
      }));
      const facts = cmoBrandFacts(
        {
          summary: "Acme software",
          products: [],
          offers: [],
        } as unknown as BrandBrain,
        undefined,
        { sitePages },
      );
      const calendar = sitePages.map((_, i) =>
        entry(`e${i}`, {
          channel: "x",
          format: "post",
          pillar: "Lead routing",
          title: `Feature ${i}`,
          brief: `Explain how /page-${i} works in practice.`,
          draft: `Detailed verified product mechanics for note-file-${i} work cleanly.`,
        }),
      );

      evaluateWithJev.mockImplementation(
        async (input: { questions: Record<string, { type: string }> }) => {
          const answers = new Map();
          for (const [key, q] of Object.entries(input.questions)) {
            answers.set(
              key,
              q.type === "choice"
                ? { type: "choice", choice: "p0", probability: 0.95 }
                : { type: "boolean", value: true, probability: 0.95 },
            );
          }
          return { answers, costUsd: 0.001 };
        },
      );

      // cmo-v31 stays strictly unchanged: no Drive reads, no productReference, original facts0 prompt.
      await advanceCmoMonthReview({
        sokoBotId: "bot-1",
        projectId: "proj-1",
        versionId: "cmo-v31",
        businessName: "Acme",
        version: { id: "v-31", monthReview: null },
        strategy: { pillars: PILLARS, calendar: calendar.slice(0, 2) },
        voice: null,
        facts,
        runs: [],
        runIdPrefix: "run:",
        ready: 2,
        now: NOW,
        startRewrite: vi.fn(),
      });
      expect(textsSpy).not.toHaveBeenCalled();
      const v31Call = evaluateWithJev.mock.calls[0]?.[0] as {
        state: { productReference?: Record<string, string> };
        questions: { facts0: { instructions: string } };
      };
      expect(v31Call.state.productReference).toBeUndefined();
      expect(v31Call.questions.facts0.instructions).not.toContain(
        "productReference",
      );

      // cmo-v32 loads all 8 distinct pages across the month (> 6) and grounds Jev batches on them.
      evaluateWithJev.mockClear();
      await advanceCmoMonthReview({
        sokoBotId: "bot-1",
        projectId: "proj-1",
        versionId: "cmo-v32",
        businessName: "Acme",
        version: { id: "v-32", monthReview: null },
        strategy: { pillars: PILLARS, calendar },
        voice: null,
        facts,
        runs: [],
        runIdPrefix: "run:",
        ready: 8,
        now: NOW,
        startRewrite: vi.fn(),
      });
      expect(textsSpy).toHaveBeenCalledTimes(1);
      const requestedIds = textsSpy.mock.calls[0]?.[2] as string[];
      expect(requestedIds).toHaveLength(8);
      const seenPaths = new Set<string>();
      for (const [call] of evaluateWithJev.mock.calls) {
        const typed = call as {
          state: { productReference?: Record<string, string> };
          questions: { facts0: { instructions: string } };
        };
        expect(typed.questions.facts0.instructions).toContain(
          "productReference",
        );
        for (const path of Object.keys(typed.state.productReference ?? {})) {
          seenPaths.add(path);
        }
      }
      expect(seenPaths.size).toBe(8);
      // cmo-v32 uses guardrail-only mode (6 pieces per Jev call -> 2 calls for 8 pieces, only 2 rule questions per piece).
      expect(evaluateWithJev).toHaveBeenCalledTimes(2);
      const firstV32Questions = Object.keys(
        (
          evaluateWithJev.mock.calls[0]?.[0] as {
            questions: Record<string, unknown>;
          }
        ).questions,
      );
      expect(
        firstV32Questions.filter((key) => key.startsWith("rule0_")),
      ).toHaveLength(2);
    } finally {
      jsonSpy.mockRestore();
      textsSpy.mockRestore();
    }
  });

  it("runs guardrail-only mode with 5 atomic checks per piece, 6-piece batching, and clean Round 1 -> Round 2 transition", async () => {
    evaluateWithJev.mockImplementation(
      async (input: { questions: Record<string, { type: string }> }) => {
        const answers = new Map();
        for (const [key, q] of Object.entries(input.questions)) {
          answers.set(
            key,
            q.type === "choice"
              ? { type: "choice", choice: "p0", probability: 0.95 }
              : { type: "boolean", value: true, probability: 0.95 },
          );
        }
        return { answers, costUsd: 0.001 };
      },
    );

    const sixPieces = Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`,
      channel: "linkedin",
      format: "post",
      title: `Post ${i}`,
      text: `We ship feature ${i} cleanly.`,
      brief: `Cover /page-${i}`,
      problems: [],
    }));
    const productContext = {
      pathsByPieceId: new Map(sixPieces.map((p, i) => [p.id, [`/page-${i}`]])),
      noteTextByPath: new Map(
        sixPieces.map((_, i) => [
          `/page-${i}`,
          `## The page's words\n\nVerified product detail for feature ${i}.`,
        ]),
      ),
    };

    const res = await readCmoMonth({
      pillars: PILLARS,
      voice: VOICE,
      facts: {
        summary: "Acme",
        products: [],
        offers: [],
        customerQuotes: [],
        planOffer: undefined,
      },
      productContext,
      guardrailOnly: true,
      pieces: sixPieces,
    });

    // 6 pieces fit in a single Jev batch with all 6 productReference pages preserved.
    expect(evaluateWithJev).toHaveBeenCalledTimes(1);
    const call = evaluateWithJev.mock.calls[0]?.[0] as {
      state: { productReference?: Record<string, string> };
      questions: Record<string, { instructions: string }>;
    };
    expect(Object.keys(call.state.productReference ?? {})).toHaveLength(6);
    expect(call.questions.rule0_0?.instructions).toContain(
      CMO_GUARDRAIL_VOICE_POV_RULE,
    );
    expect(call.questions.rule0_1?.instructions).toContain(
      CMO_GUARDRAIL_CLEAN_COPY_RULE,
    );
    expect(call.questions.rule0_1?.instructions).toContain(
      "private fact-check notes",
    );
    expect(call.questions.rule0_1?.instructions).toContain("visualMode");
    expect(call.questions.facts0?.instructions).toContain(
      "linked page purpose",
    );
    expect(call.questions.rule0_2).toBeUndefined();
    expect(call.questions.voice0?.instructions).toContain("don't rules");
    expect(call.questions.facts0?.instructions).toContain("productReference");
    expect(Object.values(res.writing).every((w) => w.followsSkill)).toBe(true);

    // Mid-review transition: Round 1 stored a legacy rule miss; Round 2 under guardrail-only closes cleanly.
    evaluateWithJev.mockClear();
    updateMany.mockResolvedValue({ count: 1 });
    await advanceCmoMonthReview({
      sokoBotId: "bot-1",
      projectId: "proj-1",
      versionId: "cmo-v32",
      businessName: "Acme",
      version: {
        id: "v-transition",
        monthReview: {
          round: 1,
          checkedAt: "2026-11-03T10:00:00Z",
          pieces: { e1: "Lead routing" },
          writing: {
            e1: {
              followsSkill: false,
              soundsLikeBrand: true,
              missed: ["Legacy subjective hook rule"],
              problems: [],
            },
          },
          rewriteRunId: "run:review:1",
        },
      },
      strategy: {
        pillars: PILLARS,
        calendar: [
          entry("e1", {
            channel: "linkedin",
            format: "post",
            pillar: "Lead routing",
            draft: "We route every inbound lead to the right rep in seconds.",
          }),
        ],
      },
      voice: VOICE,
      runs: [{ clientTurnId: "run:review:1", status: "COMPLETED" }],
      runIdPrefix: "run:",
      ready: 1,
      now: NOW,
      startRewrite: vi.fn(),
    });
    const stored = updateMany.mock.calls.at(-1)?.[0].data.monthReview;
    expect(stored.round).toBe(2);
    expect(stored.writing.e1.followsSkill).toBe(true);
    expect(stored.writing.e1.missed).toEqual([]);
  });
});
