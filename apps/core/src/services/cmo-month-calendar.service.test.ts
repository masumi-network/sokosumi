import type {
  CmoCalendarEntry,
  MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import * as reasoning from "@/lib/soko-bot/reasoning-effort";

const generateText = vi.hoisted(() => vi.fn());
const findRepeats = vi.hoisted(() => vi.fn());
const findUniqueBot = vi.hoisted(() => vi.fn());
const customerStory =
  "Martin Lawrence sold 30 red carpet tickets on launch day";

vi.mock("@/lib/db/prisma", () => ({
  default: { sokoBot: { findUnique: findUniqueBot } },
}));
vi.mock("ai", async (actual) => ({
  ...(await actual<typeof import("ai")>()),
  generateText,
}));
vi.mock("@/lib/repeats", () => ({ findRepeats }));
vi.mock("@/services/brand-brain.service", () => ({
  compactBrandBrain: () => ({ summary: "NMKR mints tokens on Cardano" }),
  getBrandBrain: async () => null,
  parseBrandBrain: () => null,
}));
vi.mock("@/services/cmo-industry.service", () => ({
  cmoIndustryBalancedSlice: <T>(items: readonly T[], limit: number) =>
    items.slice(0, limit),
  cmoIndustryLine: (item: { id: string; point: string }) =>
    `${item.id} · ${item.point}`,
  readCmoIndustry: async () => ({
    items: [
      { id: "i1", bucket: "news_shifts", point: "Royalties moved on-chain" },
      { id: "i2", bucket: "buyer_debates", point: "Mint fees fell" },
      {
        id: "i3",
        bucket: "practical_craft",
        point: "Allowlists cut bot traffic on drop day",
      },
      {
        id: "i4",
        bucket: "stats_benchmarks",
        point: "72 percent of drops announce timing 14 days ahead",
      },
    ],
    topics: [],
  }),
}));
vi.mock("@/services/cmo-production.service", () => ({
  cmoPraiseOnly: async (points: string[]) => ({ points, costUsd: 0 }),
  cmoProofPoints: () => ["A drop sold out in an hour", customerStory],
}));
vi.mock("@/services/soko-bot-billing.service", () => ({
  recordSokoBotCheckUsage: vi.fn(async () => ({})),
}));

import { expectCoreLog } from "@/test/core-log";
import {
  CMO_MONTH_CALENDAR_ATTEMPTS,
  CMO_MONTH_CALENDAR_MAX_ATTEMPTS,
  CMO_MONTH_CALENDAR_MAX_WRITES,
  CMO_MONTH_CALENDAR_MODEL,
  CMO_MONTH_CALENDAR_RETRY_MS,
  CMO_MONTH_CALENDAR_STALE_MS,
  CMO_MONTH_CALENDAR_SUPPORTING_MODEL,
  cmoIndustrySeedPool,
  cmoMonthCalendarChunkModel,
  cmoMonthCalendarDue,
  cmoMonthCalendarOutOfTries,
  cmoMonthCalendarProblems,
  cmoMonthCalendarRetryAt,
  cmoMonthCalendarStopped,
  cmoMonthCalendarSystem,
  cmoMonthChunkPrompt,
  cmoMonthRepeats,
  cmoMonthSlate,
  cmoMonthStart,
  cmoMonthWrittenSchema,
  cmoPillarSeeds,
  cmoSlotEntry,
  writeCmoMonthCalendar,
} from "./cmo-month-calendar.service";
import type { CmoMonthSlot } from "./cmo-month-slots";
import * as storyBankService from "./cmo-story-bank.service";

const START = "2026-12-01";

const slot = (id: string, overrides: Partial<CmoMonthSlot> = {}) =>
  ({
    id,
    date: START,
    time: "09:00",
    channel: "linkedin",
    format: "image",
    pillar: "Launch planning",
    approach: "educational",
    stage: "awareness",
    ...overrides,
  }) as CmoMonthSlot;

const examples: CmoCalendarEntry[] = [
  {
    id: "ex-1",
    date: START,
    time: "10:00",
    channel: "linkedin",
    format: "image",
    status: "idea",
    title: "Plan the mint day backwards",
    brief: "A checklist from launch day back to week one (i1).",
    approach: "educational",
    pillar: "Launch planning",
    stage: "awareness",
  },
];

function plan(overrides: Partial<MarketingStrategyPlan> = {}) {
  return {
    month: "2026-12",
    summary: "Launch help first, then the free account.",
    goals: ["More NMKR Studio projects"],
    pillars: [
      { name: "Launch planning", share: 50, why: "Rests on i1 and i2" },
      { name: "Fees and costs", share: 50, why: "i2" },
    ],
    mix: [
      { approach: "educational", share: 70, why: "Help with launches" },
      { approach: "promotional", share: 30, why: "The free account" },
    ],
    channels: [{ channel: "linkedin", cadence: "1 a day" }],
    calendar: examples,
    previews: [],
    changes: [],
    patched: [],
    funnel: [],
    questions: [],
    campaigns: [],
    improvements: [],
    proposals: [],
    beforeAfter: [],
    weeks: [],
    contentLanguage: "English",
    monthWriter: { state: "writing", attempts: 1 },
    ...overrides,
  } as unknown as MarketingStrategyPlan;
}

/** The model's answer: a post for every id the call names. */
function answerEvery(title = (id: string) => `Post ${id}`) {
  generateText.mockImplementation(async ({ prompt }: { prompt: string }) => {
    const ids = [...prompt.matchAll(/^- (m-[\w-]+) ·/gm)].map(
      (match) => match[1]!,
    );
    return {
      output: {
        posts: ids.map((id) => ({
          id,
          title: title(id),
          brief: `What ${id} says about NMKR Studio`,
          why: "Serves the launch pillar",
          claim: `Claim of ${id}`,
          story: null,
          sourceIds: [],
          topic: "NFTs",
        })),
      },
      usage: { inputTokens: 1000, outputTokens: 500 },
      providerMetadata: {},
    };
  });
}

const context = (overrides: Partial<MarketingStrategyPlan> = {}) => ({
  cuso: {
    sokoBotId: "bot",
    projectId: "project",
    workspaceId: "workspace",
    businessName: "NMKR",
    websiteUrl: "https://nmkr.io",
  } as never,
  versionId: "version",
  plan: plan(overrides),
  level: "steady" as const,
  start: START,
  key: "test",
});

const firstSlotId = "m-linkedin-20261202-1";

function cachedStory(approach: "educational" | "promotional") {
  findUniqueBot.mockResolvedValue({ versionId: "cmo-v38" });
  const gather = vi.spyOn(
    storyBankService,
    "gatherCmoStoryBankExternalSources",
  );
  gather.mockResolvedValue({
    sitePages: [],
    dailyNewsLines: [],
    competitorLines: [],
    searchQueryLines: [],
    pastWinnerLines: [],
    cachedBank: {
      createdAt: "2026-12-01T00:00:00.000Z",
      rejectedSourceIds: ["i3", "i4"],
      bigIdeas: [
        {
          id: "theme-1",
          pillar: "Launch planning",
          approach,
          week1Only: true,
          headline: "Launch traffic",
          coreStance: "Simulate queues",
          groundedFacts: [customerStory],
          sitePaths: [],
          sourceIds: ["i2"],
          subAngles: ["Size the queue"],
        },
      ],
      slotAssignments: {
        [firstSlotId]: { ideaId: "theme-1", subAngleIndex: 0 },
        prior: { ideaId: "theme-2", subAngleIndex: 1 },
      },
    },
  });
  return vi.spyOn(storyBankService, "persistCmoStoryBank").mockResolvedValue();
}

beforeEach(() => {
  generateText.mockReset();
  findRepeats.mockReset();
  findUniqueBot.mockReset();
  findUniqueBot.mockResolvedValue(null);
  findRepeats.mockImplementation(async (texts: string[]) => ({
    repeats: texts.map(() => null),
    costUsd: 0,
  }));
});

describe("writeCmoMonthCalendar", () => {
  it("writes every post of the month on the strong model, in parallel calls", async () => {
    answerEvery();
    const result = await writeCmoMonthCalendar(context());
    // LinkedIn at Starter: three a week, the example is one of week one's.
    expect(result.entries).toHaveLength(3 * 4 - 1);
    expect(result.missing).toBe(0);
    expect(generateText).toHaveBeenCalledTimes(4);
    for (const [call] of generateText.mock.calls)
      expect(call.model).toBeDefined();
    expect(
      generateText.mock.calls.every(
        ([call]) =>
          JSON.stringify(call.model).includes(CMO_MONTH_CALENDAR_MODEL) ||
          call.model === CMO_MONTH_CALENDAR_MODEL,
      ),
    ).toBe(true);
    // Every call shares one brief, so the provider caches it.
    expect(
      new Set(generateText.mock.calls.map(([call]) => call.system)).size,
    ).toBe(1);
  });

  it("keeps Core's pillar, approach and step whatever the model says", async () => {
    answerEvery();
    const { entries } = await writeCmoMonthCalendar(context());
    const pillars = new Map<string, number>();
    for (const entry of entries)
      pillars.set(entry.pillar!, (pillars.get(entry.pillar!) ?? 0) + 1);
    // With the example (Launch planning), 12 posts split 6 and 6.
    expect(pillars.get("Launch planning")).toBe(5);
    expect(pillars.get("Fees and costs")).toBe(6);
    expect(cmoMonthCalendarProblems(plan(), [...examples, ...entries])).toEqual(
      [],
    );
  });

  it("leaves a chunk that fails twice for the next write, and saves the rest", async () => {
    const options = vi.spyOn(reasoning, "reasoningOptions");
    answerEvery();
    const answer = generateText.getMockImplementation()!;
    generateText.mockImplementation(async (input: { prompt: string }) => {
      if (input.prompt.includes("2026-12-08")) throw new Error("timeout");
      return answer(input);
    });
    const result = await writeCmoMonthCalendar(context());
    expect(result.missing).toBe(3);
    expect(result.entries).toHaveLength(8);
    expect(generateText).toHaveBeenCalledTimes(4 + 1);
    expect(options.mock.calls.map(([, tier]) => tier)).toEqual([
      "low",
      "low",
      "low",
      "low",
      "high",
    ]);
  });

  it("never retries a calendar chunk after a Gateway budget refusal", async () => {
    const error = new AiGatewayBudgetError();
    generateText.mockRejectedValue(error);
    await expect(writeCmoMonthCalendar(context())).rejects.toBe(error);
    expect(generateText).toHaveBeenCalledTimes(4);
    for (const [call] of generateText.mock.calls)
      expect(call.providerOptions).not.toHaveProperty("openai");
  });

  it("rewrites a post that repeats another, and keeps the example", async () => {
    const options = vi.spyOn(reasoning, "reasoningOptions");
    answerEvery((id) =>
      id.endsWith("20261202-1")
        ? "Plan the mint day backwards again"
        : `Post ${id}`,
    );
    findRepeats.mockImplementation(async (texts: string[], kind: string) => ({
      repeats: texts.map((text, index) =>
        kind === "title" && text.endsWith("again") && index > 0 ? 0 : null,
      ),
      costUsd: 0.001,
    }));
    const result = await writeCmoMonthCalendar(context());
    // Four weeks, then one repair call per round for the repeating post.
    expect(generateText).toHaveBeenCalledTimes(4 + 2);
    expect(options.mock.calls.map(([, tier]) => tier)).toEqual([
      "low",
      "low",
      "low",
      "low",
      "high",
      "high",
    ]);
    const repair = generateText.mock.calls.at(-1)?.[0] as { prompt: string };
    expect(repair.prompt.match(/^- m-/gm)).toHaveLength(1);
    expect(result.repeats).toBe(1);
    expect(
      result.entries.find((entry) => entry.id.endsWith("20261202-1"))?.title,
    ).toBe("Plan the mint day backwards again");
  });

  it("rewrites a Product post that names none of the business's products", async () => {
    const generic =
      "Your cart can clear $65 and still owe shipping. Show what counts next to each item, before buyers pay.";
    generateText.mockImplementation(async ({ prompt }: { prompt: string }) => {
      const ids = [...prompt.matchAll(/^- (m-[\w-]+) ·/gm)].map(
        (match) => match[1]!,
      );
      const repair = prompt.includes("Rewrite: A Product post");
      return {
        output: {
          posts: ids.map((id) => ({
            id,
            title: `Post ${id}`,
            brief:
              id.endsWith("20261202-1") && !repair
                ? generic
                : `Mint a collection in NMKR Studio for ${id}`,
            why: "Shows the product",
            claim: `Claim of ${id}`,
            story: null,
            sourceIds: [],
            topic: "product",
          })),
        },
        usage: { inputTokens: 1000, outputTokens: 500 },
        providerMetadata: {},
      };
    });
    const result = await writeCmoMonthCalendar(
      context({
        pillars: [{ name: "Product", share: 100, why: "The Studio" }],
        mix: [{ approach: "educational", share: 100, why: "Teach" }],
      }),
    );
    expect(generateText).toHaveBeenCalledTimes(4 + 1);
    const repair = String(generateText.mock.calls.at(-1)?.[0].prompt);
    expect(repair.match(/^- m-/gm)).toHaveLength(1);
    expect(repair).toContain(
      "Rewrite: A Product post is fully about NMKR's own products or offers",
    );
    const fixed = result.entries.find((entry) =>
      entry.id.endsWith("20261202-1"),
    );
    expect(fixed?.brief).toContain("NMKR Studio");
    expect(fixed?.topic).toBe("product");
    expect(result.offTopic).toEqual([]);
  });

  it.each(["title", "same-week customer story"])(
    "drops the old Story Bank theme and source when repairing a repeated %s",
    async (collision) => {
      const customer = collision === "same-week customer story";
      const persist = cachedStory("educational");
      answerEvery((id) =>
        customer && id.endsWith("20261202-1") ? customerStory : `Post ${id}`,
      );
      if (!customer) {
        findRepeats.mockResolvedValueOnce({ repeats: [null, 0], costUsd: 0 });
      }
      const result = await writeCmoMonthCalendar(
        context({
          calendar: [
            { ...examples[0]!, sourceIds: ["i2"], story: customerStory },
          ],
          pillars: [{ name: "Launch planning", share: 100, why: "Launch" }],
          mix: [{ approach: "educational", share: 100, why: "Teach" }],
        }),
      );
      const prompts = generateText.mock.calls.map(([call]) =>
        String(call.prompt),
      );
      expect(prompts[0]).toMatch(/20261202-1 · .*Theme theme-1/);
      const repair = prompts.find((prompt) =>
        prompt.includes(`Repeated the ${collision}`),
      );
      expect(repair).toBeDefined();
      expect(repair).not.toContain("theme-1");
      expect(result.storyBank?.assigned).toBe(0);
      expect(persist.mock.calls.at(-1)?.[0].slotAssignments).toEqual({
        prior: { ideaId: "theme-2", subAngleIndex: 1 },
      });
      const entry = result.entries.find((item) =>
        item.id.endsWith("20261202-1"),
      );
      expect(entry).toBeDefined();
      if (customer) {
        expect(repair).not.toContain("Build on");
        expect(entry?.sourceIds).toBeUndefined();
      } else {
        const sourceId = repair?.match(/Build on (i\d+):/)?.[1];
        expect(sourceId).toBe("i1");
        expect(entry?.sourceIds).toEqual([sourceId]);
      }
    },
  );

  it("keeps a displaced promotional story out of later title repairs", async () => {
    const persist = cachedStory("promotional");
    let writes = 0;
    answerEvery((id) =>
      id === firstSlotId && writes++ === 0 ? customerStory : `Post ${id}`,
    );
    findRepeats.mockImplementation(async (texts: string[], kind: string) => ({
      repeats: texts.map((_, i) => (kind === "title" && i === 1 ? 0 : null)),
      costUsd: 0,
    }));
    const result = await writeCmoMonthCalendar(
      context({
        calendar: [{ ...examples[0]!, story: customerStory }],
        pillars: [{ name: "Launch planning", share: 100, why: "Launch" }],
        mix: [{ approach: "promotional", share: 100, why: "Offer" }],
      }),
    );
    const repairs = generateText.mock.calls
      .map(([call]) => String(call.prompt))
      .filter((prompt) => prompt.includes("Repeated the title"));
    expect(repairs).toHaveLength(2);
    expect(repairs[0]).toContain("same-week customer story");
    expect(repairs[1]).not.toContain("same-week customer story");
    expect(repairs.join(" ")).not.toContain("theme-1");
    const briefs = generateText.mock.calls.map(([call]) => String(call.system));
    expect(briefs[0]).toContain("Size the queue");
    expect(briefs.slice(-2).join(" ")).not.toContain("Size the queue");
    expect(result.storyBank?.assigned).toBe(0);
    expect(persist.mock.calls.at(-1)?.[0].slotAssignments).not.toHaveProperty(
      firstSlotId,
    );
  });

  it("keeps the written story and cooldown when its repair returns no entry", async () => {
    const persist = cachedStory("educational");
    answerEvery();
    const answer = generateText.getMockImplementation()!;
    generateText.mockImplementation(async (input: { prompt: string }) =>
      input.prompt.includes("Repeated the title")
        ? { output: { posts: [] }, usage: {}, providerMetadata: {} }
        : answer(input),
    );
    findRepeats.mockResolvedValueOnce({ repeats: [null, 0], costUsd: 0 });
    const result = await writeCmoMonthCalendar(
      context({
        pillars: [{ name: "Launch planning", share: 100, why: "Launch" }],
        mix: [{ approach: "educational", share: 100, why: "Teach" }],
      }),
    );
    expect(result.storyBank?.assigned).toBe(1);
    const entry = result.entries.find((item) => item.id === firstSlotId);
    expect(entry?.sourceIds).toEqual(["i2"]);
    const assignments = persist.mock.calls.at(-1)?.[0].slotAssignments;
    expect(assignments?.[firstSlotId]).toEqual({
      ideaId: "theme-1",
      subAngleIndex: 0,
    });
  });
});

describe("cmoMonthRepeats", () => {
  it("names the later of two titles saying one thing and claims past three", async () => {
    const entries = ["a", "b", "c", "d", "e"].map((id) => ({
      ...examples[0]!,
      id,
      title: id,
      claim: "one claim",
    }));
    const found = await cmoMonthRepeats(entries, async (texts, kind) => ({
      repeats: texts.map((_, index) =>
        kind === "title" ? (index === 1 ? 0 : null) : index === 0 ? null : 0,
      ),
      costUsd: 0,
    }));
    expect([...found.ids].sort()).toEqual(["b", "d", "e"]);
    // The repair is told what each repeated, and which point is spent.
    expect(found.repeated.get("b")).toBe('the title "a"');
    expect(found.repeated.get("d")).toBe('the point "one claim"');
    expect(found.spent.map((point) => point.claim)).toEqual(["one claim"]);
  });
});

describe("cmoSlotEntry", () => {
  it("takes the words and keeps Core's fields, without dashes", () => {
    const entry = cmoSlotEntry(
      slot("m-1", { approach: "social-proof", stage: "desire" }),
      {
        id: "m-1",
        title: "Sold out — in an hour",
        brief: "The drop",
        why: "Proof",
        claim: "A clear mint day sells",
        story: "A drop sold out in an hour",
      },
    );
    expect(entry).toMatchObject({
      id: "m-1",
      title: "Sold out, in an hour",
      pillar: "Launch planning",
      approach: "social-proof",
      stage: "desire",
      status: "idea",
      story: "A drop sold out in an hour",
    });
  });

  it("drops a post with no title or brief, and a story off social proof", () => {
    expect(cmoSlotEntry(slot("m-1"), undefined)).toBeNull();
    expect(
      cmoSlotEntry(slot("m-1"), {
        id: "m-1",
        title: "",
        brief: "x",
        why: "",
        claim: "",
        story: null,
      }),
    ).toBeNull();
    expect(
      cmoSlotEntry(slot("m-1"), {
        id: "m-1",
        title: "A tip",
        brief: "x",
        why: "",
        claim: "",
        story: "Invented",
      })?.story,
    ).toBeUndefined();
  });
});

describe("cmoMonthCalendarDue", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

  it("writes a month not yet written, and never one written for this plan", () => {
    expect(
      cmoMonthCalendarDue({ state: "examples", attempts: 0 }, "steady", now),
    ).toBe(true);
    expect(
      cmoMonthCalendarDue(
        { state: "written", level: "steady", attempts: 1 },
        "steady",
        now,
      ),
    ).toBe(false);
    // An upgrade writes the bigger plan's posts.
    expect(
      cmoMonthCalendarDue(
        { state: "written", level: "steady", attempts: 3, endedAt: ago(1000) },
        "all_in",
        now,
      ),
    ).toBe(true);
  });

  it("waits for a running write, and takes over one gone stale", () => {
    const running = {
      state: "writing" as const,
      level: "steady" as const,
      attempts: 1,
    };
    expect(
      cmoMonthCalendarDue(
        { ...running, startedAt: ago(60_000) },
        "steady",
        now,
      ),
    ).toBe(false);
    expect(
      cmoMonthCalendarDue(
        { ...running, startedAt: ago(CMO_MONTH_CALENDAR_STALE_MS) },
        "steady",
        now,
      ),
    ).toBe(true);
  });

  it("goes on at once while each write adds posts, and waits only after writes that add none", () => {
    const ended = (attempts: number, stalled: number, ms = 1000) => ({
      state: "writing" as const,
      level: "steady" as const,
      attempts,
      stalled,
      startedAt: ago(ms + 60_000),
      endedAt: ago(ms),
    });
    // Seven short writes that each added posts: the eighth follows at once.
    expect(cmoMonthCalendarDue(ended(7, 0), "steady", now)).toBe(true);
    expect(cmoMonthCalendarRetryAt(ended(7, 0), "steady", now)).toBeNull();
    // Two in a row added nothing: still quick tries.
    expect(
      cmoMonthCalendarDue(
        ended(7, CMO_MONTH_CALENDAR_ATTEMPTS - 1),
        "steady",
        now,
      ),
    ).toBe(true);
    // Three in a row added nothing: Core waits, and says until when.
    const waiting = ended(7, CMO_MONTH_CALENDAR_ATTEMPTS);
    expect(cmoMonthCalendarDue(waiting, "steady", now)).toBe(false);
    expect(cmoMonthCalendarRetryAt(waiting, "steady", now)).toBe(
      new Date(
        now.getTime() - 1000 + CMO_MONTH_CALENDAR_RETRY_MS,
      ).toISOString(),
    );
    const waited = ended(
      7,
      CMO_MONTH_CALENDAR_ATTEMPTS,
      CMO_MONTH_CALENDAR_RETRY_MS,
    );
    expect(cmoMonthCalendarDue(waited, "steady", now)).toBe(true);
    expect(cmoMonthCalendarRetryAt(waited, "steady", now)).toBeNull();
    // Another plan level starts from nothing.
    expect(cmoMonthCalendarRetryAt(waiting, "all_in", now)).toBeNull();
  });

  it("picks up at once a month stored before Core counted writes without a post", () => {
    // nmkr.io on 2026-12-18: three short writes left 110, 50, then 21 posts
    // missing, and the month waited three hours with every write adding posts.
    const stored = {
      state: "writing" as const,
      level: "active" as const,
      start: "2026-12-19",
      attempts: 3,
      startedAt: "2026-12-18T19:30:31.000Z",
      endedAt: "2026-12-18T19:34:02.000Z",
      error: "21 posts not written",
      costUsd: 1.2,
    };
    const next = new Date("2026-12-18T19:40:00Z");
    expect(cmoMonthCalendarDue(stored, "active", next)).toBe(true);
    expect(cmoMonthCalendarRetryAt(stored, "active", next)).toBeNull();
    expect(cmoMonthCalendarOutOfTries(stored, "active", next)).toBe(false);
  });

  it("stops a month that adds posts every write but never ends", () => {
    const ended = (attempts: number) => ({
      state: "writing" as const,
      level: "steady" as const,
      attempts,
      stalled: 0,
      startedAt: ago(61_000),
      endedAt: ago(1000),
    });
    expect(
      cmoMonthCalendarDue(
        ended(CMO_MONTH_CALENDAR_MAX_WRITES - 1),
        "steady",
        now,
      ),
    ).toBe(true);
    const spent = ended(CMO_MONTH_CALENDAR_MAX_WRITES);
    expect(cmoMonthCalendarDue(spent, "steady", now)).toBe(false);
    expect(cmoMonthCalendarOutOfTries(spent, "steady", now)).toBe(true);
    expect(cmoMonthCalendarRetryAt(spent, "steady", now)).toBeNull();
  });

  it("tries again at once, then every three hours once its tries ran out", () => {
    const ended = (attempts: number, ms: number) => ({
      state: "writing" as const,
      level: "steady" as const,
      attempts,
      stalled: attempts,
      startedAt: ago(ms + 60_000),
      endedAt: ago(ms),
    });
    expect(cmoMonthCalendarDue(ended(1, 1000), "steady", now)).toBe(true);
    expect(
      cmoMonthCalendarDue(
        ended(CMO_MONTH_CALENDAR_ATTEMPTS, 1000),
        "steady",
        now,
      ),
    ).toBe(false);
    expect(
      cmoMonthCalendarDue(
        ended(CMO_MONTH_CALENDAR_ATTEMPTS, CMO_MONTH_CALENDAR_RETRY_MS),
        "steady",
        now,
      ),
    ).toBe(true);
    // A day of three-hourly tries later, Core stops for this level.
    expect(
      cmoMonthCalendarDue(
        ended(CMO_MONTH_CALENDAR_MAX_ATTEMPTS, CMO_MONTH_CALENDAR_RETRY_MS),
        "steady",
        now,
      ),
    ).toBe(false);
    expect(
      cmoMonthCalendarDue(
        ended(CMO_MONTH_CALENDAR_MAX_ATTEMPTS, CMO_MONTH_CALENDAR_RETRY_MS),
        "all_in",
        now,
      ),
    ).toBe(true);
  });

  it("holds the cap when the eleventh write was interrupted and never ended", () => {
    const interrupted = {
      state: "writing" as const,
      level: "steady" as const,
      attempts: CMO_MONTH_CALENDAR_MAX_ATTEMPTS,
      stalled: CMO_MONTH_CALENDAR_MAX_ATTEMPTS,
      startedAt: ago(CMO_MONTH_CALENDAR_STALE_MS + 60_000),
      endedAt: ago(CMO_MONTH_CALENDAR_STALE_MS + 4 * 60 * 60_000),
    };
    expect(cmoMonthCalendarDue(interrupted, "steady", now)).toBe(false);
    expect(cmoMonthCalendarOutOfTries(interrupted, "steady", now)).toBe(true);
    // A stale write with tries left is still taken over.
    expect(
      cmoMonthCalendarDue(
        {
          ...interrupted,
          attempts: CMO_MONTH_CALENDAR_ATTEMPTS,
          stalled: CMO_MONTH_CALENDAR_ATTEMPTS,
        },
        "steady",
        now,
      ),
    ).toBe(true);
    // The eleventh write still running is not out of tries yet.
    expect(
      cmoMonthCalendarOutOfTries(
        { ...interrupted, startedAt: ago(60_000) },
        "steady",
        now,
      ),
    ).toBe(false);
  });

  it("reads a stopped month as stopped only for its own plan level", () => {
    const stopped = {
      state: "stopped" as const,
      level: "steady" as const,
      attempts: CMO_MONTH_CALENDAR_MAX_ATTEMPTS,
    };
    expect(cmoMonthCalendarStopped(stopped, "steady")).toBe(true);
    expect(cmoMonthCalendarStopped(stopped, "all_in")).toBe(false);
    expect(cmoMonthCalendarDue(stopped, "steady", now)).toBe(false);
    expect(cmoMonthCalendarDue(stopped, "all_in", now)).toBe(true);
  });
});

describe("cmoMonthStart", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  it("starts with the examples, never before tomorrow", () => {
    const at = (date: string) =>
      plan({ calendar: [{ ...examples[0]!, date }] });
    expect(cmoMonthStart(at("2026-12-04"), now)).toBe("2026-12-04");
    expect(cmoMonthStart(at("2026-11-28"), now)).toBe("2026-12-02");
    expect(cmoMonthStart(plan({ calendar: [] }), now)).toBe("2026-12-02");
  });
});

describe("cmoPillarSeeds", () => {
  it("hands a pillar the research items its why names, or its topic's", () => {
    const seeds = cmoPillarSeeds(
      plan({
        pillars: [
          { name: "Launch planning", share: 50, why: "Rests on i1 and i2" },
          { name: "Fees and costs", share: 50, why: "What a launch costs" },
        ],
      }),
      {
        items: [
          { id: "i1", point: "one" },
          { id: "i2", point: "two" },
          { id: "i3", point: "three" },
        ] as never,
        topics: [{ name: "Fees and costs", why: "", itemIds: ["i3"] }],
      },
    );
    expect(Object.fromEntries(seeds)).toEqual({
      "Launch planning": ["i1: one", "i2: two"],
      "Fees and costs": ["i3: three"],
    });
  });

  it("exposes the full deep research pool in cmoIndustrySeedPool rather than only pillar.why IDs", () => {
    const items = Array.from({ length: 40 }, (_, index) => ({
      id: `i${index + 1}`,
      kind: "trend" as const,
      bucket: (
        [
          "news_shifts",
          "buyer_debates",
          "practical_craft",
          "stats_benchmarks",
        ] as const
      )[index % 4],
      point: `Unique insight ${index + 1} about fees and launches`,
      date: null,
      sourceTitle: "Src",
      sourceUrl: `https://example.test/${index + 1}`,
    }));
    const pool = cmoIndustrySeedPool(
      plan({
        pillars: [
          { name: "Launch planning", share: 50, why: "Rests on i1 and i2" },
          { name: "Fees and costs", share: 50, why: "i2" },
        ],
      }),
      { items, topics: [] },
    );
    expect(pool).toHaveLength(40);
    expect(pool.find((item) => item.id === "i1")?.pillars).toContain(
      "Launch planning",
    );
  });

  it("reads pillar.sourceIds before falling back to legacy pillar.why IDs in cmoPillarSeeds and cmoIndustrySeedPool", () => {
    const items = [
      {
        id: "i1",
        kind: "trend" as const,
        bucket: "news_shifts" as const,
        point: "Creator launches move to hybrid drops.",
        date: null,
        sourceTitle: "Src",
        sourceUrl: "https://example.test/1",
      },
      {
        id: "i2",
        kind: "problem" as const,
        bucket: "buyer_debates" as const,
        point: "Hidden marketplace royalties frustrate artists.",
        date: null,
        sourceTitle: "Src",
        sourceUrl: "https://example.test/2",
      },
      {
        id: "i3",
        kind: "news" as const,
        bucket: "stats_benchmarks" as const,
        point: "Enterprise RWA tokenization grew 40% this year.",
        date: null,
        sourceTitle: "Src",
        sourceUrl: "https://example.test/3",
      },
    ];
    const strategyPlan = plan({
      pillars: [
        {
          name: "Creator Launch Playbooks",
          share: 50,
          why: "How creators ship drops that sell out.",
          sourceIds: ["i1", "i2"],
        },
        {
          name: "Enterprise Tokenization",
          share: 50,
          why: "Legacy stored pillar referencing i3.",
        },
      ],
    });

    const seeds = cmoPillarSeeds(strategyPlan, { items, topics: [] });
    expect(Object.fromEntries(seeds)).toEqual({
      "Creator Launch Playbooks": [
        "i1: Creator launches move to hybrid drops.",
        "i2: Hidden marketplace royalties frustrate artists.",
      ],
      "Enterprise Tokenization": [
        "i3: Enterprise RWA tokenization grew 40% this year.",
      ],
    });

    const pool = cmoIndustrySeedPool(strategyPlan, { items, topics: [] });
    expect(pool.find((item) => item.id === "i1")?.pillars).toContain(
      "Creator Launch Playbooks",
    );
    expect(pool.find((item) => item.id === "i2")?.pillars).toContain(
      "Creator Launch Playbooks",
    );
    expect(pool.find((item) => item.id === "i3")?.pillars).toContain(
      "Enterprise Tokenization",
    );
  });

  it("filters stop words and uses whole-token matching in cmoIndustrySeedPool keyword fallback", () => {
    const pool = cmoIndustrySeedPool(
      plan({
        pillars: [
          {
            name: "Espresso Roasting",
            share: 50,
            why: "Help buyers with dark roasts from small farms",
          },
          {
            name: "Machine Care",
            share: 50,
            why: "Teach buyers how to descale that boiler with care",
          },
        ],
      }),
      {
        items: [
          {
            id: "i1",
            kind: "trend",
            bucket: "news_shifts",
            point:
              "Cold brew concentrates are growing fast with younger shoppers from urban cafes.",
            date: null,
            sourceTitle: "Src",
            sourceUrl: "https://example.test/1",
          },
          {
            id: "i2",
            kind: "problem",
            bucket: "practical_craft",
            point:
              "How to descale an espresso boiler every quarter to prevent scale buildup.",
            date: null,
            sourceTitle: "Src",
            sourceUrl: "https://example.test/2",
          },
        ],
        topics: [],
      },
    );
    // Stop words ("with", "from") must not match unrelated cold brew to either pillar.
    expect(pool.find((item) => item.id === "i1")?.pillars).toBeUndefined();
    // Whole domain tokens ("espresso", "descale", "boiler") match cleanly.
    expect(pool.find((item) => item.id === "i2")?.pillars).toEqual([
      "Espresso Roasting",
      "Machine Care",
    ]);
  });
});

describe("cmoSpreadPoints wiring on persistent calendar repeats", () => {
  it("reassigns fresh industry seeds on repair and runs cmoSpreadPoints with industry facts when claim repeats persist", async () => {
    answerEvery();
    findRepeats.mockImplementation(async (texts: string[], kind: string) => {
      if (kind === "claim" && texts.length >= 5) {
        // Five pieces share point 0 (exceeding MAX_CLAIM_POSTS = 3) across both repair rounds.
        return {
          repeats: texts.map((_, index) =>
            index >= 1 && index <= 4 ? 0 : null,
          ),
          costUsd: 0.001,
        };
      }
      return { repeats: texts.map(() => null), costUsd: 0 };
    });
    const spreadPoints = vi.fn(
      async (
        calendar: MarketingStrategyPlan["calendar"],
        facts: readonly string[],
      ) => {
        const target = calendar.find((entry) => entry.id.startsWith("m-"));
        expect(
          facts.some((fact) => fact.includes("Allowlists cut bot traffic")),
        ).toBe(true);
        return {
          pieces: target
            ? new Map([
                [
                  target.id,
                  {
                    title: "Fresh spread title",
                    brief: "Fresh spread brief (i3)",
                    claim: "Allowlists cut bot traffic on drop day.",
                    why: "Shows teams how to keep bots out.",
                  },
                ],
              ])
            : new Map(),
          costUsd: 0.002,
        };
      },
    );

    const result = await writeCmoMonthCalendar({
      ...context(),
      spreadPoints,
    });

    expect(spreadPoints).toHaveBeenCalledTimes(1);
    expect(
      result.entries.find((entry) => entry.title === "Fresh spread title")?.why,
    ).toBe("Shows teams how to keep bots out.");
  });
});

describe("the brief", () => {
  it("shares weekly buyer decisions and reserved proof across parallel calls even without the story bank", () => {
    const slate = cmoMonthSlate(
      [
        slot("a", {
          date: START,
          approach: "social-proof",
          seed: "Bakery reduced waste",
        }),
        slot("b", {
          date: "2026-12-22",
          approach: "social-proof",
          seed: "School opened a second kitchen",
        }),
      ],
      START,
      undefined,
      [
        { focus: "Measure waste" },
        { focus: "Compare suppliers" },
        { focus: "Train a team" },
        { focus: "Expand operations" },
      ],
    );
    const system = cmoMonthCalendarSystem({
      businessName: "Kitchen",
      websiteUrl: "https://kitchen.example",
      plan: plan(),
      brain: null,
      proof: ["Bakery reduced waste", "School opened a second kitchen"],
      industry: [],
      slate,
    });
    expect(system).toContain("Week 1: Measure waste | Bakery reduced waste");
    expect(system).toContain("Week 2: Compare suppliers");
    expect(system).toContain(
      "Week 4: Expand operations | School opened a second kitchen",
    );
  });

  it("asks Product posts to be about the product and every other post to serve a main topic", () => {
    const system = cmoMonthCalendarSystem({
      businessName: "Kitchen",
      websiteUrl: "https://kitchen.example",
      plan: plan(),
      brain: null,
      proof: [],
      industry: [],
      mainTopics: [
        { name: "Specialty coffee", variants: ["espresso"] },
        { name: "Seefeld", variants: [] },
      ],
    });
    expect(system).toContain(
      "that post is fully about Kitchen's own products or offers",
    );
    expect(system).toContain(
      "it serves one of Kitchen's main topics, written exactly as given: Specialty coffee (espresso); Seefeld.",
    );
  });

  it("shares the strategy, the examples and the research, and names what to avoid per call", () => {
    const system = cmoMonthCalendarSystem({
      businessName: "NMKR",
      websiteUrl: "https://nmkr.io",
      plan: plan(),
      brain: null,
      proof: [],
      industry: ["i1 · Royalties moved on-chain"],
    });
    expect(system).toContain("Plan the mint day backwards");
    expect(system).toContain("i1 · Royalties moved on-chain");
    expect(system).toContain("no post tells a customer story");
    const prompt = cmoMonthChunkPrompt(
      [slot("m-1", { seed: "i1: one" })],
      ["Plan the mint day backwards"],
    );
    expect(prompt).toContain(
      "m-1 · 2026-12-01 09:00 · linkedin image · pillar Launch planning · educational · awareness · Build on i1: one",
    );
    expect(prompt).toContain("Titles already in the month");
    expect(prompt).not.toContain("Repeated");
    const repair = cmoMonthChunkPrompt([slot("m-1")], [], {
      repeated: new Map([["m-1", 'the point "A clear mint day sells"']]),
      spent: ["A clear mint day sells"],
    });
    expect(repair).toContain(
      'Repeated the point "A clear mint day sells": make another point with another title',
    );
    expect(repair).toContain(
      "Points the month already makes as often as it may, which these must not argue again:\n- A clear mint day sells",
    );
  });

  it("passes campaigns, weeks and start holiday notes into the brief and preserves campaignId", () => {
    const system = cmoMonthCalendarSystem({
      businessName: "Hiltl",
      websiteUrl: "https://hiltl.ch",
      plan: plan({
        campaigns: [
          {
            id: "winter-buffet",
            name: "Winter Buffet",
            message: "Warm seasonal dishes in Zurich",
            channels: ["instagram"],
            assets: [],
            start: "2026-12-08",
            end: "2026-12-14",
            metric: "Bookings",
          },
        ],
        weeks: [
          {
            focus: "Week 1: Winter warmers",
            tasks: [
              {
                task: "Keep Dec 8 quiet.",
                owner: "cuso",
                due: "2026-12-08",
                approval: false,
              },
            ],
          },
        ],
        start: {
          working: [
            { text: "Dec 8: Public holiday, stay quiet.", basis: "fact" },
          ],
          gaps: [],
          resources: [],
        },
      }),
      brain: null,
      proof: [],
      industry: [],
    });
    expect(system).toContain("winter-buffet");
    expect(system).toContain("Week 1: Winter warmers");
    expect(system).toContain("Dec 8: Public holiday, stay quiet.");

    const prompt = cmoMonthChunkPrompt(
      [slot("m-1", { campaignId: "winter-buffet" })],
      [],
    );
    expect(prompt).toContain("campaign winter-buffet");

    const entry = cmoSlotEntry(slot("m-1", { campaignId: "winter-buffet" }), {
      id: "m-1",
      title: "Warm winter buffet dishes",
      brief: "Show the seasonal buffet counter.",
      why: "Drives dinner visits",
      claim: "Fresh winter dishes rotate daily.",
      story: null,
    });
    expect(entry?.campaignId).toBe("winter-buffet");
  });

  it("passes editorial angle and live trend format into prompts, strips leaked ids from briefs, and preserves structured sourceIds", () => {
    const system = cmoMonthCalendarSystem({
      businessName: "NMKR",
      websiteUrl: "https://nmkr.io",
      plan: plan(),
      brain: null,
      proof: [],
      industry: [],
    });
    expect(system).toContain("NEVER put internal research ids");
    expect(system).toContain("contrarian (");
    expect(system).toContain("trend_adapted (");

    const angledSlot = slot("m-x-20261209-1", {
      angle: "trend_adapted",
      trendFormat: "Side-by-side latency receipt (hook: Before vs after)",
      seedId: "i112",
      seed: "i112 · study · 16M NFTs had fragile off-chain storage",
    });
    const prompt = cmoMonthChunkPrompt([angledSlot], []);
    expect(prompt).toContain("angle: trend_adapted");
    expect(prompt).toContain(
      "live trend format: Side-by-side latency receipt (hook: Before vs after)",
    );

    const entry = cmoSlotEntry(angledSlot, {
      id: "m-x-20261209-1",
      title: "Why off-chain artwork disappears after launch",
      brief:
        "Use i112 to show how fragile off-chain hosts break NFT artwork after minting (i42).",
      why: "Shows chain storage tradeoff",
      claim: "On-chain tokens fail buyers when artwork sits on fragile hosts.",
      story: null,
      sourceIds: ["i112"],
    });
    expect(entry).not.toBeNull();
    expect(entry?.angle).toBe("trend_adapted");
    expect(entry?.trendFormat).toBe(
      "Side-by-side latency receipt (hook: Before vs after)",
    );
    expect(entry?.brief).not.toMatch(/\bi\d+\b/);
    expect(entry?.brief).toBe(
      "Show how fragile off-chain hosts break NFT artwork after minting.",
    );
    expect(entry?.sourceIds).toEqual(["i112", "i42"]);
  });

  it("keeps every writtenSchema item property required for OpenAI strict structured output", () => {
    const itemShape = cmoMonthWrittenSchema.shape.posts.element.shape;
    for (const [key, field] of Object.entries(itemShape)) {
      expect(
        field.isOptional(),
        `writtenSchema.posts[].${key} must not be optional (OpenAI strict JSON Schema requires every key in required[])`,
      ).toBe(false);
    }
  });

  it("routes primary channel chunks to gpt-6.2-sol and supporting/syndicated chunks to gpt-6-luna", async () => {
    const multiPlan = plan({
      channels: [
        {
          channel: "linkedin",
          cadence: "Daily",
          why: "Primary",
          role: "primary",
        },
        {
          channel: "youtube",
          cadence: "Daily",
          why: "Supporting",
          role: "supporting",
        },
        {
          channel: "facebook",
          cadence: "Daily",
          why: "Syndicated",
          role: "syndicated",
        },
      ],
    });
    expect(
      cmoMonthCalendarChunkModel(multiPlan, [{ channel: "linkedin" }]),
    ).toBe(CMO_MONTH_CALENDAR_MODEL);
    expect(
      cmoMonthCalendarChunkModel(multiPlan, [{ channel: "YouTube" }]),
    ).toBe(CMO_MONTH_CALENDAR_SUPPORTING_MODEL);
    expect(
      cmoMonthCalendarChunkModel(multiPlan, [{ channel: "facebook" }]),
    ).toBe(CMO_MONTH_CALENDAR_SUPPORTING_MODEL);

    answerEvery();
    await writeCmoMonthCalendar({
      ...context(),
      plan: multiPlan,
    });
    const modelsUsed = new Set(
      generateText.mock.calls.map(([call]) =>
        typeof call.model === "string"
          ? call.model
          : JSON.stringify(call.model),
      ),
    );
    expect(
      [...modelsUsed].some((m) => m.includes(CMO_MONTH_CALENDAR_MODEL)),
    ).toBe(true);
    expect(
      [...modelsUsed].some((m) =>
        m.includes(CMO_MONTH_CALENDAR_SUPPORTING_MODEL),
      ),
    ).toBe(true);
  });

  it("skips optional repair and spread rounds when wall-clock deadline is reached so written entries persist", async () => {
    answerEvery();
    findRepeats.mockResolvedValue({
      repeats: [null, 0],
      costUsd: 0,
    });
    const spreadPoints = vi.fn();
    const result = await writeCmoMonthCalendar({
      ...context(),
      deadlineMs: -1,
      spreadPoints,
    });
    expect(result.entries).toHaveLength(3 * 4 - 1);
    expect(result.missing).toBe(0);
    expect(findRepeats).not.toHaveBeenCalled();
    expect(spreadPoints).not.toHaveBeenCalled();
  });

  it("wires Story Bank themes deduplicated into Pass B chunk prompts, strips leaked theme-N ids without eating S3, keeps legacy system prompt unchanged, and gates by version", async () => {
    // Legacy system prompt stays byte-for-byte unchanged when no themes are assigned.
    const legacySystem = cmoMonthCalendarSystem({
      businessName: "NMKR",
      websiteUrl: "https://nmkr.io",
      plan: plan(),
      brain: null,
      proof: [],
      industry: [],
    });
    expect(legacySystem).toContain("product facts come only from Brand Brain.");
    expect(legacySystem).not.toContain("assigned story theme");

    answerEvery();
    const storyBank = vi.fn(async () => ({
      bank: {
        createdAt: "2026-12-01T00:00:00.000Z",
        rejectedTrivia: ["UTM casing"],
        bigIdeas: [
          {
            id: "theme-1",
            pillar: "Launch planning",
            approach: "educational" as const,
            week1Only: false,
            headline: "Mint-day congestion kills unprepared launches",
            coreStance: "Simulate queue traffic before opening public mint",
            groundedFacts: ["Allowlists cut bot traffic on drop day"],
            sitePaths: ["/features"],
            sourceIds: ["i3"],
            subAngles: [
              "Why public queues break first",
              "Allowlist sizing math",
              "Drop-day checklist teardown",
            ],
          },
          {
            id: "theme-2",
            pillar: "Fees and costs",
            approach: "promotional" as const,
            week1Only: false,
            headline: "Start free on NMKR Studio before paying mint fees",
            coreStance: "Test your full mint pipeline free before launch day",
            groundedFacts: [
              "NMKR Studio offers a free account to test launches",
            ],
            sitePaths: ["/pricing"],
            sourceIds: [],
            subAngles: [
              "Walk through free sandbox launch",
              "Compare upfront SaaS vs pay-per-mint",
            ],
          },
        ],
        slotAssignments: {},
        costUsd: 0.015,
        cached: false,
      },
      costUsd: 0.015,
    }));

    const result = await writeCmoMonthCalendar({
      ...context(),
      storyBank,
    });

    expect(storyBank).toHaveBeenCalledTimes(1);
    expect(result.storyBank).toMatchObject({
      ideas: 2,
      week1Only: 0,
      cached: false,
    });
    expect(result.storyBank?.assigned).toBeGreaterThan(0);
    expect(result.costUsd).toBeGreaterThan(0.015);
    const prompts = generateText.mock.calls.map(([call]) =>
      String(call.prompt),
    );
    expect(
      prompts.some((prompt) =>
        prompt.includes("Assigned story themes for this chunk"),
      ),
    ).toBe(true);
    expect(
      prompts.some((prompt) => prompt.includes("· Theme theme-1 (sub-angle:")),
    ).toBe(true);
    // System prompt stays identical across every chunk (no Pass B system bloat).
    expect(
      new Set(generateText.mock.calls.map(([call]) => call.system)).size,
    ).toBe(1);
    expect(String(generateText.mock.calls[0]?.[0]?.system)).toContain(
      "assigned story themes, or site pages",
    );
    expect(
      result.entries.some((entry) => entry.sourceIds?.includes("i3")),
    ).toBe(true);

    // Leaked theme-N IDs are stripped cleanly while real product names like AWS S3 stay intact!
    const cleaned = cmoSlotEntry(
      slot("m-1"),
      {
        id: "m-1",
        title: "Theme theme-1: Move NFT metadata off AWS S3 (theme-1)",
        brief: "Based on theme-1, pin artwork off AWS S3 before mint.",
        why: "Serves Launch planning (theme-1)",
        claim: "theme-1 proves AWS S3 buckets break permanent drops.",
        story: null,
        sourceIds: [],
      },
      {
        idea: {
          id: "theme-1",
          pillar: "Launch planning",
          approach: "educational",
          week1Only: false,
          headline: "Mint-day congestion",
          coreStance: "Simulate queue traffic",
          groundedFacts: [],
          sitePaths: [],
          sourceIds: ["i3"],
          subAngles: ["Why public queues break first"],
        },
        subAngleIndex: 0,
        subAngle: "Why public queues break first",
      },
    );
    expect(cleaned?.title).not.toMatch(/theme-1/i);
    expect(cleaned?.brief).not.toMatch(/theme-1/i);
    expect(cleaned?.why).not.toMatch(/theme-1/i);
    expect(cleaned?.claim).not.toMatch(/theme-1/i);
    expect(cleaned?.title).toContain("AWS S3");
    expect(cleaned?.brief).toContain("AWS S3");
    expect(cleaned?.sourceIds).toEqual(["i3"]);

    // Version gating: cmo-v31 skips Pass A (only 4 chunk calls), cmo-v32 attempts Pass A (+2 track calls).
    generateText.mockReset();
    answerEvery();
    findUniqueBot.mockResolvedValue({ versionId: "cmo-v31" });
    await writeCmoMonthCalendar(context());
    expect(generateText).toHaveBeenCalledTimes(4);

    generateText.mockReset();
    answerEvery();
    findUniqueBot.mockResolvedValue({ versionId: "cmo-v32" });
    expectCoreLog(
      "warn",
      "Story bank synthesis failed; falling back to direct calendar planning",
    );
    await writeCmoMonthCalendar(context());
    // 2 Pass A tracks (fail-open because answerEvery returns { posts: [] }) + 4 Pass B chunks.
    expect(generateText).toHaveBeenCalledTimes(6);
  });

  it("flags same-week cross-channel customer story collisions in cmoMonthRepeats while allowing >=7d spacing", async () => {
    const noEmbedRepeats = async (texts: readonly string[]) => ({
      repeats: texts.map(() => null),
      costUsd: 0,
    });
    const res = await cmoMonthRepeats(
      [
        {
          id: "ml-x",
          date: "2026-12-19",
          channel: "x",
          format: "image",
          title: "Red carpet tickets sold out",
          brief: "VIP NFT tickets for the Hollywood premiere.",
          story:
            "Martin Lawrence sold 30 VIP NFTs for his Hollywood red carpet event.",
          status: "idea",
        },
        {
          id: "ml-ig-same-week",
          date: "2026-12-23",
          channel: "instagram",
          format: "image",
          title: "Event ticketing as a copy job",
          brief: "Reuse the ticket rule across dates.",
          story:
            "Martin Lawrence sold 30 VIP NFTs for his Hollywood red carpet reunion event.",
          status: "idea",
        },
        {
          id: "ml-ig-next-week",
          date: "2026-12-28",
          channel: "instagram",
          format: "image",
          title: "Second week event recap",
          brief: "What happened after the drop closed.",
          story:
            "Martin Lawrence sold 30 VIP NFTs for his Hollywood red carpet event.",
          status: "idea",
        },
      ],
      noEmbedRepeats,
    );

    expect(res.ids.has("ml-x")).toBe(false);
    expect(res.ids.has("ml-ig-same-week")).toBe(true);
    expect(res.repeated.get("ml-ig-same-week")).toContain(
      'same-week customer story "Red carpet tickets sold out"',
    );
    expect(res.ids.has("ml-ig-next-week")).toBe(false);
  });

  it("flags same-week customer proof collisions even on non-story slots while ignoring videoOf cross-posts", async () => {
    const noEmbedRepeats = async (texts: readonly string[]) => ({
      repeats: texts.map(() => null),
      costUsd: 0,
    });
    const proofFacts = [
      "Book.io sold over 130,000 NFTs across more than 70 titles using NMKR's Studio API.",
      "Martin Lawrence sold 30 VIP red-carpet tickets as NFTs for 30,000 ADA.",
    ];
    const res = await cmoMonthRepeats(
      [
        {
          id: "bookio-reel-1",
          date: "2026-12-17",
          channel: "instagram",
          format: "reel",
          title: "Rights Travel With Every Title",
          brief:
            "Book.io shipped 130,000+ NFTs across 70+ titles on the Studio API.",
          status: "idea",
        },
        {
          id: "bookio-reel-1@x",
          date: "2026-12-17",
          channel: "x",
          format: "video",
          videoOf: "bookio-reel-1",
          title: "Rights Travel With Every Title",
          brief:
            "Book.io shipped 130,000+ NFTs across 70+ titles on the Studio API.",
          status: "idea",
        },
        {
          id: "bookio-reel-2",
          date: "2026-12-18",
          channel: "instagram",
          format: "reel",
          title: "One API, 130,000 Book NFTs",
          brief: "Open on Book.io selling over 130,000 NFTs across 70+ titles.",
          status: "idea",
        },
      ],
      noEmbedRepeats,
      proofFacts,
    );

    expect(res.ids.has("bookio-reel-1")).toBe(false);
    expect(res.ids.has("bookio-reel-1@x")).toBe(false);
    expect(res.ids.has("bookio-reel-2")).toBe(true);
    expect(res.repeated.get("bookio-reel-2")).toContain(
      'same-week customer story "Rights Travel With Every Title"',
    );
  });
});
