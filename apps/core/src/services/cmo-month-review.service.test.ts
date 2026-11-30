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
} = vi.hoisted(() => ({
  otherClaimArgued: vi.fn(),
  referenceFindMany: vi.fn(),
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
  CMO_REWRITE_CHUNK_SIZE,
  type CmoMonthReview,
  cmoBrandFacts,
  cmoCountedProblems,
  cmoPiecesToRewrite,
  cmoPillarShares,
  cmoPillarsOff,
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

type JevPiece = { pillar?: string; skill?: number; voice?: number };

/**
 * Jev's reading of each piece, in order, three pieces per call as the review
 * batches them: its pillar, and how sure it is of every skill rule and the voice.
 */
function jevReads(...pieces: JevPiece[]) {
  for (let start = 0; start < pieces.length; start += 3) {
    const batch = pieces.slice(start, start + 3);
    evaluateWithJev.mockImplementationOnce(
      async ({ questions }: { questions: Record<string, unknown> }) => ({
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
            const probability = kind === "rule" ? piece.skill : piece.voice;
            return [
              [key, { type: "boolean", probability: probability ?? 0.9 }],
            ];
          }),
        ),
        costUsd: 0.001,
      }),
    );
  }
}

const review = (patch: Partial<CmoMonthReview> = {}): CmoMonthReview => ({
  round: 1,
  checkedAt: NOW.toISOString(),
  pieces: {},
  writing: {},
  ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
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

  it("leaves a failed batch out, marked for nothing", async () => {
    evaluateWithJev.mockRejectedValueOnce(new Error("Jev down"));
    const read = await readCmoMonth({
      pillars: PILLARS,
      voice: VOICE,
      pieces: [made("a")],
    });
    expect(read).toEqual({ pieces: {}, writing: {}, costUsd: 0 });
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

  it("wants a newsletter's subject and preview, and leaves social posts to their save", () => {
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
    expect(cmoCountedProblems("linkedin", "post", "**Bold** wall")).toEqual([]);
  });
});

describe("cmoBrandFacts", () => {
  it("holds the prices, customers, reviews and the plan's offer a piece may state", () => {
    const section = (answer: string) => ({
      answer,
      findings: [],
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
          company: section("Founded 2021"),
        },
      } as unknown as BrandBrain,
      planOffer,
    );
    expect(facts).toMatchObject({
      customerQuotes: ["Set up in ten minutes"],
      proof: { answer: "Deel saves 6,000 hours" },
      pricing: { answer: "Teams has a 14-day trial" },
      customers: { answer: "Sales teams" },
      reputation: { answer: "4.5 on G2" },
      planOffer,
    });
    expect(facts).not.toHaveProperty("company");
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
      costUsd: 0.002,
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

    // Round-1 startRewrite failure rolls back monthReview to Prisma.DbNull so the next sync retries cleanly.
    let round1Stored: unknown = null;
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
    expect(round1Stored).toEqual(expect.anything());
    expect(
      updateMany.mock.calls.at(-1)?.[0]?.data?.monthReview,
    ).not.toMatchObject({ round: 1 });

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
});
