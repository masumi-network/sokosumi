import type {
  CmoCalendarEntry,
  MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import {
  CMO_CHANNELS,
  CMO_VOLUME_LEVELS,
  type CmoVolumeLevel,
  cmoMonthAtLevel,
  cmoMonthFloor,
  cmoMonthPieceBudget,
  cmoPieceCredits,
  isCmoShortVideoFormat,
  isCmoTalkingFormat,
} from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  CMO_FACEBOOK_TALKING_SHARE,
  CMO_TALKING_EVERY_LEAD_POST,
  CMO_TALKING_EVERY_SHORT,
  type CmoMonthSlot,
  classifyCmoVoiceProfile,
  cmoMonthChunks,
  cmoMonthPositions,
  cmoPlanMonthSlots,
  cmoQuietDates,
  cmoQuietDayShortfall,
  cmoQuota,
  cmoSlotNetworks,
  cmoSpread,
  cmoTalkingVideoCount,
  createCmoIndustrySeedDistributor,
  jitterPublishTime,
  spreadByFormat,
} from "./cmo-month-slots";
import { mixProblems, pillarProblems } from "./cmo-plan-review.service";

const START = "2026-12-01";

const EVERY_NETWORK = [
  "x",
  "linkedin",
  "instagram",
  "facebook",
  "tiktok",
  "youtube",
].map((channel) => ({ channel, cadence: "top rate" }));

type Plan = Pick<
  MarketingStrategyPlan,
  "channels" | "pillars" | "mix" | "calendar"
>;

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    channels: EVERY_NETWORK,
    pillars: [
      { name: "Launch planning", share: 40, why: "i1 i2 i3" },
      { name: "Token metadata", share: 30, why: "i4 i5 i6" },
      { name: "Fees and costs", share: 20, why: "i7 i8 i9" },
      { name: "Market news", share: 10, why: "i1 i4 i7" },
    ],
    mix: [
      { approach: "educational", share: 60, why: "Help with launches" },
      { approach: "product-led", share: 20, why: "Studio doing a job" },
      { approach: "social-proof", share: 10, why: "Projects that launched" },
      { approach: "promotional", share: 10, why: "The free account" },
    ],
    calendar: [],
    ...overrides,
  };
}

function example(id: string, overrides: Partial<CmoCalendarEntry>) {
  return {
    id,
    date: START,
    time: "10:00",
    channel: "linkedin",
    format: "image",
    status: "idea",
    title: `Example ${id}`,
    brief: "An example",
    approach: "educational",
    pillar: "Launch planning",
    stage: "awareness",
    ...overrides,
  } as CmoCalendarEntry;
}

const slotsAt = (level: CmoVolumeLevel, base: Plan = plan()) =>
  cmoPlanMonthSlots({ plan: base, level, start: START });

const asEntries = (slots: CmoMonthSlot[]): CmoCalendarEntry[] =>
  slots.map((slot) => ({ ...slot, status: "idea", title: slot.id }));

describe("cmoPlanMonthSlots", () => {
  it.each(CMO_VOLUME_LEVELS)(
    "plans at least the %s plan's floor on every network, LinkedIn one talking video a week on top, Facebook at its pace",
    (level) => {
      const slots = slotsAt(level);
      const floor = cmoMonthFloor(EVERY_NETWORK, level);
      for (const { network, posts } of floor.byNetwork) {
        const reach = slots.filter((slot) =>
          cmoSlotNetworks(slot).includes(network),
        ).length;
        expect(reach, network).toBeGreaterThanOrEqual(posts);
        if (network === "linkedin") expect(reach, network).toBe(posts + 4);
        if (network === "facebook") expect(reach, network).toBe(posts);
      }
    },
  );

  it.each(CMO_VOLUME_LEVELS)(
    "makes one short video in four a talking video at the %s plan, within its credits",
    (level) => {
      const slots = slotsAt(level);
      const talking = slots.filter((slot) =>
        isCmoTalkingFormat(slot.channel, slot.format),
      );
      const shortsPerMonth = { steady: 40, active: 64, all_in: 112 }[level];
      expect(talking).toHaveLength(
        Math.floor(shortsPerMonth / CMO_TALKING_EVERY_SHORT),
      );
      const credits = slots.reduce(
        (sum, slot) => sum + cmoPieceCredits(slot.channel, slot.format),
        0,
      );
      expect(credits).toBeLessThanOrEqual(cmoMonthPieceBudget(level));
    },
  );

  it.each(CMO_VOLUME_LEVELS)(
    "plans only posts production makes at the %s plan",
    (level) => {
      const entries = asEntries(slotsAt(level));
      const made = cmoMonthAtLevel(entries, level, START);
      expect(made.made.size).toBe(entries.length);
    },
  );

  it("holds every pillar's and approach's share on every network and in the month", () => {
    const entries = asEntries(slotsAt("all_in"));
    const base = plan();
    expect(pillarProblems(base.pillars, entries)).toEqual([]);
    expect(mixProblems(base.mix, entries)).toEqual([]);
    for (const network of new Set(entries.map((entry) => entry.channel))) {
      const own = entries.filter((entry) => entry.channel === network);
      if (own.length < 10) continue;
      expect(pillarProblems(base.pillars, own), network).toEqual([]);
      expect(mixProblems(base.mix, own), network).toEqual([]);
    }
  });

  it("spreads each pillar over the weeks, never in a block", () => {
    const x = slotsAt("steady").filter((slot) => slot.channel === "x");
    for (const week of [0, 1, 2, 3]) {
      const days = x.filter(
        (slot) =>
          Math.floor(
            (Date.parse(slot.date) - Date.parse(START)) / 86_400_000 / 7,
          ) === week,
      );
      expect(new Set(days.map((slot) => slot.pillar)).size).toBe(4);
    }
  });

  it("serves every funnel step, offers at action and proof at desire", () => {
    const slots = slotsAt("active");
    expect(new Set(slots.map((slot) => slot.stage))).toEqual(
      new Set(["awareness", "interest", "desire", "action"]),
    );
    expect(
      slots
        .filter((slot) => slot.approach === "promotional")
        .every((slot) => slot.stage === "action"),
    ).toBe(true);
    expect(
      slots
        .filter((slot) => slot.approach === "social-proof")
        .every((slot) => slot.stage === "desire"),
    ).toBe(true);
    for (const network of new Set(slots.map((slot) => slot.channel))) {
      const own = slots.filter((slot) => slot.channel === network);
      if (own.length >= 8)
        expect(new Set(own.map((slot) => slot.stage)).size).toBeGreaterThan(1);
    }
  });

  it("still asks for the offer when the mix has no promotional posts", () => {
    const slots = slotsAt(
      "steady",
      plan({ mix: [{ approach: "educational", share: 100, why: "Tips" }] }),
    );
    for (const stage of ["desire", "action"])
      expect(slots.some((slot) => slot.stage === stage)).toBe(true);
  });

  it("uses only formats the network has, with pictures on most posts", () => {
    const slots = slotsAt("all_in");
    const channels = CMO_CHANNELS as Record<
      string,
      { formats: Record<string, { image?: boolean; video?: boolean }> }
    >;
    for (const slot of slots)
      expect(
        channels[slot.channel]?.formats[slot.format],
        `${slot.channel}/${slot.format}`,
      ).toBeDefined();
    const carries = (slot: CmoMonthSlot) => {
      const format = channels[slot.channel]?.formats[slot.format];
      return Boolean(format?.image || format?.video);
    };
    const x = slots.filter((slot) => slot.channel === "x");
    expect(x.filter(carries).length / x.length).toBeGreaterThanOrEqual(0.4);
    for (const network of ["linkedin", "facebook", "instagram"]) {
      const own = slots.filter((slot) => slot.channel === network);
      const words = own.filter((slot) => !carries(slot)).length;
      expect(words / own.length, network).toBeLessThanOrEqual(0.25);
    }
  });

  it("shares each short video with the other short-video networks", () => {
    const shorts = slotsAt("steady").filter((slot) =>
      isCmoShortVideoFormat(slot.channel, slot.format),
    );
    const talking = slotsAt("steady").filter((slot) =>
      isCmoTalkingFormat(slot.channel, slot.format),
    );
    expect(shorts.length + talking.length).toBe(10 * 4);
    for (const short of shorts) {
      expect(short.alsoOn).toHaveLength(2);
      expect(short.alsoOn).not.toContain(short.channel);
    }
  });

  it("sends one talking video a week out on LinkedIn, and every one on the short-video networks", () => {
    const talking = slotsAt("all_in").filter((slot) =>
      isCmoTalkingFormat(slot.channel, slot.format),
    );
    const week = (slot: CmoMonthSlot) =>
      Math.floor((Date.parse(slot.date) - Date.parse(START)) / 86_400_000 / 7);
    const onLinkedIn = talking.filter((slot) =>
      slot.alsoOn?.includes("linkedin"),
    );
    expect(onLinkedIn.map(week).toSorted()).toEqual([0, 1, 2, 3]);
    for (const slot of talking) {
      const networks = new Set(cmoSlotNetworks(slot));
      networks.delete("linkedin");
      networks.delete("facebook");
      expect(networks).toEqual(new Set(["instagram", "tiktok", "youtube"]));
    }
  });

  it.each(CMO_VOLUME_LEVELS)(
    "makes at most half of Facebook's %s month talking Reels, spread over the weeks",
    (level) => {
      const slots = slotsAt(level);
      const facebook = slots.filter((slot) =>
        cmoSlotNetworks(slot).includes("facebook"),
      );
      const reels = facebook.filter((slot) => slot.format === "talking_video");
      const half = Math.floor(facebook.length * CMO_FACEBOOK_TALKING_SHARE);
      const talking = slots.filter((slot) => slot.format === "talking_video");
      expect(reels).toHaveLength(Math.min(half, talking.length));
      const weeks = new Set(
        reels.map((slot) =>
          Math.floor(
            (Date.parse(slot.date) - Date.parse(START)) / 86_400_000 / 7,
          ),
        ),
      );
      expect(weeks.size).toBe(4);
    },
  );

  it("gives up Facebook's link posts and Reels before its pictures for talking videos", () => {
    for (const level of CMO_VOLUME_LEVELS) {
      const before = cmoPlanMonthSlots({
        plan: plan({
          channels: EVERY_NETWORK.filter(
            (channel) =>
              !["tiktok", "youtube", "instagram", "linkedin"].includes(
                channel.channel,
              ),
          ),
        }),
        level,
        start: START,
      }).filter((slot) => slot.channel === "facebook");
      const after = slotsAt(level).filter(
        (slot) => slot.channel === "facebook",
      );
      const gone = (format: string) =>
        before.filter((slot) => slot.format === format).length -
        after.filter((slot) => slot.format === format).length;
      if (gone("image") > 0) {
        expect(
          after.filter((slot) => slot.format === "link"),
          level,
        ).toEqual([]);
        expect(
          after.filter((slot) => slot.format === "reel"),
          level,
        ).toEqual([]);
      }
    }
  });

  it("turns one LinkedIn post in three into a talking video when the month has no short videos", () => {
    const channels = ["x", "linkedin"].map((channel) => ({
      channel,
      cadence: "top rate",
    }));
    for (const level of CMO_VOLUME_LEVELS) {
      const slots = slotsAt(level, plan({ channels }));
      const linkedin = slots.filter((slot) => slot.channel === "linkedin");
      const talking = linkedin.filter((slot) =>
        isCmoTalkingFormat(slot.channel, slot.format),
      );
      expect(talking.length, level).toBe(
        Math.floor(linkedin.length / CMO_TALKING_EVERY_LEAD_POST),
      );
      for (const slot of talking) expect(slot.alsoOn).toBeUndefined();
    }
  });

  it("makes no more talking videos than the plan's credits pay for", () => {
    const budget = cmoMonthPieceBudget("steady");
    expect(
      cmoTalkingVideoCount({
        level: "steady",
        slots: 400,
        fromShorts: true,
        held: 1,
        credits: budget - 300,
      }),
    ).toBe(2);
    expect(
      cmoTalkingVideoCount({
        level: "steady",
        slots: 400,
        fromShorts: true,
        held: 3,
        credits: budget + 1,
      }),
    ).toBe(3);
  });

  it("keeps the examples and counts them toward their network's rate and the shares", () => {
    const examples = [
      example("ex-1", { channel: "linkedin", pillar: "Token metadata" }),
      example("ex-2", {
        channel: "x",
        format: "image",
        pillar: "Fees and costs",
      }),
      example("ex-3", {
        channel: "tiktok",
        format: "video",
        alsoOn: ["instagram", "youtube"],
        pillar: "Market news",
        approach: "promotional",
        stage: "action",
      }),
    ];
    const base = plan({ calendar: examples });
    const without = slotsAt("steady");
    const slots = cmoPlanMonthSlots({
      plan: base,
      level: "steady",
      start: START,
    });
    expect(without.length - slots.length).toBe(examples.length);
    const month = [...examples, ...asEntries(slots)];
    expect(pillarProblems(base.pillars, month)).toEqual([]);
    expect(mixProblems(base.mix, month)).toEqual([]);
    expect(new Set(slots.map((slot) => slot.id)).size).toBe(slots.length);
    expect(
      slots.some((slot) => examples.some((entry) => entry.id === slot.id)),
    ).toBe(false);
  });

  it("plans nothing more once the month is written, and only the rest after a short write", () => {
    const first = slotsAt("active");
    const written = asEntries(first);
    expect(
      cmoPlanMonthSlots({
        plan: plan({ calendar: written }),
        level: "active",
        start: START,
      }),
    ).toEqual([]);
    const short = written.filter((_, index) => index % 5 !== 0);
    const rest = cmoPlanMonthSlots({
      plan: plan({ calendar: short }),
      level: "active",
      start: START,
    });
    // A talking video's Facebook Reel that went missing comes back as a
    // Facebook post of its own: every network reaches what it did.
    const reach = (
      entries: Pick<CmoMonthSlot, "channel" | "format" | "alsoOn">[],
    ) => {
      const counts = new Map<string, number>();
      for (const entry of entries)
        for (const network of cmoSlotNetworks(entry))
          counts.set(network, (counts.get(network) ?? 0) + 1);
      return counts;
    };
    expect(reach([...short, ...rest])).toEqual(reach(first));
    const ids = [...short, ...rest].map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("adds the bigger plan's posts on an upgrade, keeping the month", () => {
    const steady = asEntries(slotsAt("steady"));
    const more = cmoPlanMonthSlots({
      plan: plan({ calendar: steady }),
      level: "all_in",
      start: START,
    });
    expect(steady.length + more.length).toBe(slotsAt("all_in").length);
  });

  it("adds nothing on a downgrade: the bigger month holds the smaller one", () => {
    const scale = asEntries(slotsAt("all_in"));
    for (const level of ["steady", "active"] as const)
      expect(
        cmoPlanMonthSlots({
          plan: plan({ calendar: scale }),
          level,
          start: START,
        }),
      ).toEqual([]);
  });

  it("follows a cadence the owner lowered", () => {
    const slots = slotsAt(
      "all_in",
      plan({
        channels: [
          { channel: "x", cadence: "2 a day", setByOwner: true },
          { channel: "linkedin", cadence: "1 a day" },
        ],
      }),
    );
    expect(slots.filter((slot) => slot.channel === "x")).toHaveLength(56);
  });

  it("spreads scarce customer proof across weeks and fills the remaining slots with demos", () => {
    const sparse = plan({
      mix: [{ approach: "social-proof", share: 100, why: "Customer outcomes" }],
    });
    const slots = cmoPlanMonthSlots({
      plan: sparse,
      level: "steady",
      start: START,
      proof: ["One bakery doubled capacity."],
    });
    const stories = slots.filter((slot) => slot.approach === "social-proof");
    expect(stories).toHaveLength(2);
    expect(new Set(stories.map((slot) => slot.date)).size).toBe(2);
    expect(
      slots.filter((slot) => slot.approach === "product-led"),
    ).toHaveLength(slots.length - 2);
    expect(slots).toHaveLength(slotsAt("steady", sparse).length);
  });

  it("deduplicates overlapping customer proof bullets and enforces 7-day cross-channel cooldown", () => {
    const proofHeavy = plan({
      channels: [
        { channel: "x", cadence: "2 a day" },
        { channel: "instagram", cadence: "1 a day" },
      ],
      mix: [{ approach: "social-proof", share: 100, why: "Customer outcomes" }],
    });
    const slots = cmoPlanMonthSlots({
      plan: proofHeavy,
      level: "steady",
      start: START,
      proof: [
        "Martin Lawrence sold 30 VIP NFTs for his Hollywood red carpet event, bringing in 30,000 ADA.",
        "Martin Lawrence sold 30 VIP NFTs for his Hollywood red carpet event, minted with NMKR.",
      ],
    });
    const stories = slots.filter((slot) => slot.approach === "social-proof");
    // Two overlapping Martin Lawrence bullets collapse to one proof family (max 2 posts total).
    expect(stories).toHaveLength(2);
    const dayDiff = Math.abs(
      Math.round(
        (Date.parse(`${stories[1]!.date}T00:00:00Z`) -
          Date.parse(`${stories[0]!.date}T00:00:00Z`)) /
          86_400_000,
      ),
    );
    expect(dayDiff).toBeGreaterThanOrEqual(7);
    // Overflow slots convert to varied product-led angles, not 100% walkthrough.
    const convertedAngles = new Set(
      slots
        .filter((slot) => slot.approach === "product-led")
        .map((slot) => slot.angle),
    );
    expect(convertedAngles.size).toBeGreaterThanOrEqual(3);
  });

  it("keeps distinct customer case studies separate even when sharing platform wording", () => {
    const proofHeavy = plan({
      channels: [{ channel: "x", cadence: "1 a day" }],
      mix: [{ approach: "social-proof", share: 100, why: "Customer outcomes" }],
    });
    const slots = cmoPlanMonthSlots({
      plan: proofHeavy,
      level: "steady",
      start: START,
      proof: [
        "Clay Nation launched a Cardano NFT collection with NMKR.",
        "SpaceBudz launched a Cardano NFT collection with NMKR.",
        "Book.io launched a Cardano NFT collection with NMKR.",
      ],
    });
    const seeds = new Set(
      slots
        .filter((slot) => slot.approach === "social-proof")
        .map((slot) => slot.seed),
    );
    expect(seeds.size).toBe(3);
  });

  it("hands each pillar's research items out in turn", () => {
    const slots = cmoPlanMonthSlots({
      plan: plan(),
      level: "steady",
      start: START,
      seeds: new Map([["Launch planning", ["i1: one", "i2: two"]]]),
      proof: ["A drop sold out in an hour"],
    });
    const launch = slots.filter(
      (slot) =>
        slot.pillar === "Launch planning" && slot.approach !== "social-proof",
    );
    expect(new Set(launch.map((slot) => slot.seed))).toEqual(
      new Set(["i1: one", "i2: two"]),
    );
    expect(
      slots
        .filter((slot) => slot.approach === "social-proof")
        .every((slot) => slot.seed === "A drop sold out in an hour"),
    ).toBe(true);
  });

  it("spreads unique industry angles across the full month without modulo-recycling or cutting volume", () => {
    const buckets = [
      "news_shifts",
      "buyer_debates",
      "practical_craft",
      "stats_benchmarks",
    ] as const;
    const pillars = [
      "Launch planning",
      "Token metadata",
      "Fees and costs",
      "Market news",
    ];
    const pool = Array.from({ length: 100 }, (_, index) => {
      const bucket = buckets[index % buckets.length]!;
      const pillar = pillars[index % pillars.length]!;
      return {
        id: `i${index + 1}`,
        seed: `i${index + 1}: Distinct angle ${index + 1} for ${pillar} under ${bucket} topic${index + 1}`,
        bucket,
        pillars: [pillar],
      };
    });

    const steadySlots = cmoPlanMonthSlots({
      plan: plan(),
      level: "steady",
      start: START,
      industryPool: pool,
      proof: ["A drop sold out in an hour"],
    });
    const steadyBaseline = slotsAt("steady");
    // Monthly volume is completely preserved.
    expect(steadySlots).toHaveLength(steadyBaseline.length);

    const industrySlots = steadySlots.filter(
      (slot) =>
        slot.approach === "educational" ||
        slot.approach === "thought-leadership",
    );
    const usedIds = industrySlots.map((slot) => slot.seed?.split(":")[0]);
    expect(usedIds.every(Boolean)).toBe(true);
    // With 100 distinct pool items and < 100 industry slots on steady, every single
    // industry slot receives a 100% unique industry angle (zero modulo repeats).
    expect(new Set(usedIds).size).toBe(
      Math.min(pool.length, industrySlots.length),
    );
    // Product-led & promotional slots do not consume unique industry angles.
    expect(
      steadySlots
        .filter(
          (slot) =>
            slot.approach === "product-led" || slot.approach === "promotional",
        )
        .every((slot) => slot.seed === undefined),
    ).toBe(true);

    // On full-volume all_in (Scale), all 100 items are used evenly with zero same-week
    // per-channel repeats and low max reuse instead of 9-33x modulo recycling.
    const scaleSlots = cmoPlanMonthSlots({
      plan: plan(),
      level: "all_in",
      start: START,
      industryPool: pool,
      proof: ["A drop sold out in an hour"],
    });
    const scaleBaseline = slotsAt("all_in");
    expect(scaleSlots).toHaveLength(scaleBaseline.length);
    const scaleIndustry = scaleSlots.filter((slot) =>
      Boolean(slot.seed && /^i\d+:/.test(slot.seed)),
    );
    const counts = new Map<string, number>();
    const channelWeekSeen = new Set<string>();
    for (const slot of scaleIndustry) {
      const id = slot.seed!.split(":")[0]!;
      counts.set(id, (counts.get(id) ?? 0) + 1);
      const week = Math.floor(
        (Date.parse(slot.date) - Date.parse(START)) / 86_400_000 / 7,
      );
      const key = `${slot.channel}:${week}:${id}`;
      expect(
        channelWeekSeen.has(key),
        `duplicate in same channel+week: ${key}`,
      ).toBe(false);
      channelWeekSeen.add(key);
    }
    expect(counts.size).toBe(pool.length);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(
      Math.ceil(scaleIndustry.length / pool.length) + 1,
    );
  });

  it("rotates evenly across all four buckets even when pool items arrive grouped by bucket", () => {
    const buckets = [
      "news_shifts",
      "buyer_debates",
      "practical_craft",
      "stats_benchmarks",
    ] as const;
    let index = 0;
    const groupedPool = buckets.flatMap((bucket) =>
      Array.from({ length: 25 }, () => {
        index += 1;
        return {
          id: `i${index}`,
          seed: `i${index}: unique${index} topic${index} angle${index}`,
          bucket,
          pillars: ["Growth"],
        };
      }),
    );
    const dist = createCmoIndustrySeedDistributor(groupedPool, START, []);
    const bucketCounts: Record<string, number> = {};
    for (let i = 0; i < 48; i++) {
      const date = `2026-11-${String((i % 28) + 1).padStart(2, "0")}`;
      const picked = dist.pick({ channel: "x", date, pillar: "Growth" });
      const b = picked?.bucket ?? "none";
      bucketCounts[b] = (bucketCounts[b] ?? 0) + 1;
    }
    expect(bucketCounts).toEqual({
      news_shifts: 12,
      buyer_debates: 12,
      practical_craft: 12,
      stats_benchmarks: 12,
    });
  });
});

describe("cmoMonthChunks", () => {
  it("gives each call one network's week of at most 24 posts", () => {
    const slots = slotsAt("all_in");
    const chunks = cmoMonthChunks(slots, START, 24);
    expect(chunks.flat()).toHaveLength(slots.length);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(24);
      expect(new Set(chunk.map((slot) => slot.channel)).size).toBe(1);
    }
    // X at the top plan: 28 a week in two calls of 14 and 14.
    const x = chunks.filter((chunk) => chunk[0]?.channel === "x");
    expect(x.map((chunk) => chunk.length)).toEqual([
      14, 14, 14, 14, 14, 14, 14, 14,
    ]);
  });
});

describe("cmoQuota and cmoSpread", () => {
  it("counts whole shares that add up, after what is already there", () => {
    const weights = new Map([
      ["a", 60],
      ["b", 30],
      ["c", 10],
    ]);
    expect(Object.fromEntries(cmoQuota(weights, 10))).toEqual({
      a: 6,
      b: 3,
      c: 1,
    });
    expect(
      Object.fromEntries(cmoQuota(weights, 7, new Map([["a", 3]]))),
    ).toEqual({ a: 3, b: 3, c: 1 });
  });

  it("interleaves the keys", () => {
    expect(
      cmoSpread(
        new Map([
          ["a", 2],
          ["b", 1],
          ["c", 1],
        ]),
      ),
    ).toEqual(["a", "b", "c", "a"]);
  });
});

describe("quiet holidays, campaigns and newsletter slots", () => {
  it("extracts quiet holiday dates from start notes and weekly tasks including year rollover", () => {
    const quiet = cmoQuietDates(
      {
        start: {
          working: [
            {
              text: "Normal day on Dec 24. Dec. 25: Christmas Day, stay quiet. Dec 26: Boxing Day.",
              basis: "fact",
            },
            {
              text: "1. Januar: New Year's Day; do not post.",
              basis: "fact",
            },
          ],
          gaps: [],
          resources: [],
        },
        weeks: [
          {
            focus: "Holiday week",
            tasks: [
              {
                task: "Keep Dec 31 quiet for family evening.",
                owner: "cuso",
                due: "2026-12-31",
                approval: false,
              },
            ],
          },
        ],
      },
      "2026-12-15",
    );
    expect([...quiet].sort()).toEqual([
      "2026-12-25",
      "2026-12-31",
      "2027-01-01",
    ]);
  });

  it("skips quiet holidays without breaking weekly network quotas or cmoMonthAtLevel", () => {
    const base = {
      ...plan(),
      start: {
        working: [
          {
            text: "Dec 8: Immaculate Conception, a public holiday in Zug; stay quiet. Dec 9: Normal work day.",
            basis: "fact" as const,
          },
        ],
        gaps: [],
        resources: [],
      },
    };
    const slots = cmoPlanMonthSlots({
      plan: base,
      level: "steady",
      start: START,
    });
    expect(slots.filter((slot) => slot.date === "2026-12-08")).toEqual([]);
    // Weekly networks still keep their full monthly quota.
    expect(
      slots.filter((slot) => cmoSlotNetworks(slot).includes("linkedin")).length,
    ).toBe(12 + 4);
    expect(
      slots.filter((slot) => cmoSlotNetworks(slot).includes("facebook")).length,
    ).toBe(12);
    // Every planned slot remains within cmoMonthAtLevel.
    const entries = asEntries(slots);
    expect(cmoMonthAtLevel(entries, "steady", START).made.size).toBe(
      entries.length,
    );
  });

  it("assigns campaignId to slots inside each campaign window and channel list", () => {
    const base = {
      ...plan({
        channels: [
          { channel: "instagram", cadence: "top rate" },
          { channel: "linkedin", cadence: "top rate" },
        ],
      }),
      campaigns: [
        {
          id: "winter-menu",
          name: "Winter Tasting Menu",
          message: "Seasonal fondue and warm stews",
          channels: ["instagram"],
          assets: [],
          start: "2026-12-08",
          end: "2026-12-14",
          metric: "Table bookings",
        },
      ],
    };
    const slots = cmoPlanMonthSlots({
      plan: base,
      level: "steady",
      start: START,
    });
    const inWindowIg = slots.filter(
      (slot) =>
        slot.channel === "instagram" &&
        slot.date >= "2026-12-08" &&
        slot.date <= "2026-12-14",
    );
    expect(inWindowIg.length).toBeGreaterThan(0);
    expect(inWindowIg.every((slot) => slot.campaignId === "winter-menu")).toBe(
      true,
    );
    const inWindowLi = slots.filter(
      (slot) =>
        slot.channel === "linkedin" &&
        slot.date >= "2026-12-08" &&
        slot.date <= "2026-12-14",
    );
    expect(inWindowLi.every((slot) => slot.campaignId === undefined)).toBe(
      true,
    );
    const outsideWindowIg = slots.filter(
      (slot) =>
        slot.channel === "instagram" &&
        (slot.date < "2026-12-08" || slot.date > "2026-12-14"),
    );
    expect(outsideWindowIg.every((slot) => slot.campaignId === undefined)).toBe(
      true,
    );
  });

  it("generates newsletter issue slots when newsletter is planned in channels", () => {
    const weekly = cmoPlanMonthSlots({
      plan: plan({
        channels: [
          { channel: "linkedin", cadence: "top rate" },
          { channel: "newsletter", cadence: "1 a week" },
        ],
      }),
      level: "steady",
      start: START,
    }).filter((slot) => slot.channel === "newsletter");
    expect(weekly).toHaveLength(4);
    expect(weekly.every((slot) => slot.format === "issue")).toBe(true);

    const biweekly = cmoPlanMonthSlots({
      plan: plan({
        channels: [{ channel: "newsletter", cadence: "biweekly" }],
      }),
      level: "steady",
      start: START,
    });
    expect(biweekly).toHaveLength(2);
  });

  it("allocates a nested campaign with required assets a launch slot inside a month-long campaign", () => {
    const winter = {
      id: "winter",
      name: "Winter menu",
      message: "Winter menu",
      channels: ["linkedin"],
      assets: ["Menu announcement"],
      start: START,
      end: "2026-12-28",
      metric: "Visits",
    };
    const launch = {
      ...winter,
      id: "launch",
      name: "Private dining launch",
      start: "2026-12-08",
      end: "2026-12-14",
      assets: ["Announce launch"],
    };
    const base = {
      ...plan({ channels: [{ channel: "linkedin", cadence: "weekly" }] }),
      campaigns: [winter, launch],
    };
    const ids = cmoPlanMonthSlots({
      plan: base,
      start: START,
      level: "steady",
    }).map((slot) => slot.campaignId);
    expect(ids).toContain("launch");
    expect(ids).toContain("winter");
  });

  it("reserves existing channel times when refilling a partial day", () => {
    const refill = cmoMonthPositions({
      start: START,
      level: "all_in",
      channels: [{ channel: "x", cadence: "top rate" }],
      existing: [
        {
          date: START,
          time: "08:30",
          channel: "x",
          format: "image",
          status: "idea",
        },
      ],
    });
    const day = refill.filter((slot) => slot.date === START);
    expect(day).toHaveLength(3);
    expect(day.map((slot) => slot.time)).not.toContain("08:30");
  });

  it("reserves the destination of a shaped video and ignores skipped entries", () => {
    const existing = {
      date: START,
      time: "08:30",
      channel: "instagram",
      format: "reel",
      alsoOn: ["x"],
    };
    const refill = cmoMonthPositions({
      start: START,
      level: "all_in",
      channels: [{ channel: "x", cadence: "top rate" }],
      existing: [
        { ...existing, status: "scheduled" },
        { ...existing, status: "skipped", time: "10:30" },
      ],
    });
    expect(refill[0]).toMatchObject({
      date: START,
      channel: "x",
    });
    expect(refill[0]!.time).toMatch(/^12:(?!00|30)\d{2}$/);
  });

  it("reserves a shaped video time on its destination regardless of case", () => {
    const refill = cmoMonthPositions({
      start: START,
      level: "all_in",
      channels: [{ channel: "linkedin", cadence: "top rate" }],
      existing: [
        {
          date: START,
          time: "09:00",
          channel: "instagram",
          format: "talking_video",
          alsoOn: ["LINKEDIN_WIDE"],
          status: "scheduled",
        },
      ],
    });
    expect(refill[0]).toMatchObject({
      date: START,
      channel: "linkedin",
    });
    expect(refill[0]!.time).toMatch(/^12:(?!00|30)\d{2}$/);
  });

  it("avoids duplicate TikTok publish times in a compressed quiet week", () => {
    const base = {
      ...plan({ channels: [{ channel: "tiktok", cadence: "top rate" }] }),
      start: {
        working: [
          { text: "No posts on Dec 25 or Dec 26.", basis: "fact" as const },
        ],
        gaps: [],
        resources: [],
      },
    };
    const slots = cmoPlanMonthSlots({
      plan: base,
      start: START,
      level: "all_in",
    });
    const times = slots.map((slot) => `${slot.date} ${slot.time}`);
    expect(new Set(times).size).toBe(times.length);
  });

  it("preserves U.S. Thanksgiving quiet day without blacking out the next day's launch or prep deadlines", () => {
    const thanksgiving = cmoQuietDates(
      {
        start: {
          working: [
            {
              basis: "fact",
              text: "Nov 26: U.S. Thanksgiving. Leave the day quiet. Nov 27: Black Friday.",
            },
          ],
          gaps: [],
          resources: [],
        },
        weeks: [
          {
            focus: "Holiday",
            tasks: [
              {
                task: "Leave Thanksgiving quiet; start open-source examples November 27.",
                due: "2026-11-27",
                owner: "cuso",
                approval: false,
              },
            ],
          },
        ],
      },
      "2026-11-26",
    );
    expect([...thanksgiving]).toEqual(["2026-11-26"]);

    const prepDeadline = cmoQuietDates(
      {
        weeks: [
          {
            focus: "Holiday",
            tasks: [
              {
                task: "Prepare the Dec 25 no posts notice",
                due: "2026-12-20",
                owner: "cuso",
                approval: false,
              },
            ],
          },
        ],
      },
      "2026-12-01",
    );
    expect([...prepDeadline]).toEqual(["2026-12-25"]);

    const unrelatedLaunchAndPrep = cmoQuietDates(
      {
        start: {
          working: [
            {
              basis: "fact",
              text: "Launch winter menu Dec 1. No posts on weekends.",
            },
            {
              basis: "fact",
              text: "Prep holiday promo by Nov 24. Keep U.S. Thanksgiving quiet.",
            },
          ],
          gaps: [],
          resources: [],
        },
        weeks: [
          {
            focus: "Holiday",
            tasks: [
              {
                task: "Launch winter menu Dec 1. No posts on weekends.",
                due: "2026-12-02",
                owner: "cuso",
                approval: false,
              },
              {
                task: "Prep holiday assets by Nov 24. Keep U.S. Thanksgiving quiet.",
                due: "2026-11-26",
                owner: "cuso",
                approval: false,
              },
            ],
          },
        ],
      },
      "2026-11-20",
    );
    expect([...unrelatedLaunchAndPrep]).toEqual(["2026-11-26"]);
  });

  it("keeps an owner's weekly X quota within daily production caps and computes quiet-day floor shortfall", () => {
    const base = {
      ...plan({
        channels: [{ channel: "x", cadence: "13 a week", setByOwner: true }],
      }),
      start: {
        working: [{ text: "No posts on Dec 8.", basis: "fact" as const }],
        resources: [],
        gaps: [],
      },
    };
    const items = asEntries(
      cmoPlanMonthSlots({ plan: base, start: START, level: "steady" }),
    );
    const eligible = cmoMonthAtLevel(items, "steady", START);
    expect(eligible.made.size).toBe(items.length);
    // 13/wk capped at 2/day over 6 open days in week 2 leaves a 1-post quiet shortfall.
    expect(cmoQuietDayShortfall(base, "steady", START)).toBe(1);
    // Default daily X (2/day on steady) with 1 quiet day has a 2-post quiet shortfall.
    expect(
      cmoQuietDayShortfall(
        {
          channels: [{ channel: "x", cadence: "top rate" }],
          start: base.start,
        },
        "steady",
        START,
      ),
    ).toBe(2);
  });

  it.each([
    ["once per month", 1],
    ["once a month", 1],
    ["every other week", 2],
    ["twice a month", 2],
    ["2x/month", 2],
  ])("respects newsletter cadence %s", (cadence, expected) => {
    const base = plan({
      channels: [{ channel: "newsletter", cadence, setByOwner: true }],
    });
    expect(
      cmoPlanMonthSlots({ plan: base, start: START, level: "steady" }),
    ).toHaveLength(expected);
  });

  it("moves a monthly newsletter to an open week when week one is completely quiet", () => {
    const base = {
      ...plan({ channels: [{ channel: "newsletter", cadence: "monthly" }] }),
      start: {
        working: [
          {
            basis: "fact" as const,
            text: "No posts on Dec 1, Dec 2, Dec 3, Dec 4, Dec 5, Dec 6 or Dec 7.",
          },
        ],
        resources: [],
        gaps: [],
      },
    };
    const slots = cmoPlanMonthSlots({
      plan: base,
      start: START,
      level: "steady",
    });
    expect(slots).toHaveLength(1);
    expect(slots[0]!.date >= "2026-12-08").toBe(true);
  });

  it("assigns diverse editorial angles per slot and respects formal vs bold voice profiles", () => {
    expect(
      classifyCmoVoiceProfile({ tone: "Formal, regulatory, institutional" }),
    ).toBe("formal");
    expect(
      classifyCmoVoiceProfile({
        tone: "Plain",
        dont: ["Never use memes or sarcasm"],
      }),
    ).toBe("formal");
    expect(classifyCmoVoiceProfile({ tone: "Bold, founder-led, candid" })).toBe(
      "bold",
    );
    expect(classifyCmoVoiceProfile({ tone: "Clear and helpful" })).toBe(
      "balanced",
    );

    const base = plan({
      channels: [
        { channel: "x", cadence: "top rate" },
        { channel: "linkedin", cadence: "top rate" },
        { channel: "instagram", cadence: "top rate" },
      ],
      mix: [
        { approach: "educational", share: 45, why: "Help buyers decide." },
        { approach: "product-led", share: 30, why: "Show the product." },
        { approach: "social-proof", share: 15, why: "Real customer results." },
        { approach: "promotional", share: 10, why: "Direct offer action." },
      ],
    });

    const boldSlots = cmoPlanMonthSlots({
      plan: base,
      start: START,
      level: "steady",
      voice: { tone: "Bold, sharp, founder-led" },
    });
    expect(boldSlots.every((s) => Boolean(s.angle))).toBe(true);
    const boldAngles = new Set(boldSlots.map((s) => s.angle));
    expect(boldAngles.has("contrarian")).toBe(true);
    expect(boldAngles.has("teardown")).toBe(true);
    expect(boldAngles.has("myth_buster")).toBe(true);
    expect(boldAngles.has("receipt")).toBe(true);
    expect(boldAngles.has("founder_pov")).toBe(true);
    expect(boldAngles.has("relatable_hook")).toBe(true);
    expect(boldAngles.has("walkthrough")).toBe(true);

    // Promotional slots stay conversion-focused; social-proof slots stay proof-focused
    for (const s of boldSlots.filter(
      (item) => item.approach === "promotional",
    )) {
      expect(["walkthrough", "receipt", "founder_pov"]).toContain(s.angle);
    }
    for (const s of boldSlots.filter(
      (item) => item.approach === "social-proof",
    )) {
      expect(["receipt", "founder_pov", "teardown"]).toContain(s.angle);
    }

    // Formal voice profile suppresses relatable_hook completely
    const formalSlots = cmoPlanMonthSlots({
      plan: base,
      start: START,
      level: "steady",
      voice: { tone: "Formal, legal, clinical" },
    });
    expect(formalSlots.some((s) => s.angle === "relatable_hook")).toBe(false);
    expect(formalSlots.some((s) => s.angle === "teardown")).toBe(true);
    expect(formalSlots.some((s) => s.angle === "receipt")).toBe(true);
  });

  it("dynamically binds ~18% of eligible slots to trend_adapted when live Trend Radar formats exist", () => {
    const base = plan({
      channels: [
        { channel: "x", cadence: "top rate" },
        { channel: "linkedin", cadence: "top rate" },
        { channel: "tiktok", cadence: "top rate" },
      ],
    });

    const withoutTrends = cmoPlanMonthSlots({
      plan: base,
      start: START,
      level: "steady",
    });
    expect(withoutTrends.some((s) => s.angle === "trend_adapted")).toBe(false);

    const withTrends = cmoPlanMonthSlots({
      plan: base,
      start: START,
      level: "steady",
      trendFormats: [
        {
          platform: "x",
          label: "Side-by-side latency receipt (hook: Before vs after)",
        },
        {
          platform: "x",
          label: "Contrarian pricing teardown (hook: Why 3% is actually 10%)",
        },
        {
          platform: "tiktok",
          label: "Screen-scroll fee audit (hook: Open pricing docs on camera)",
        },
      ],
    });

    const xTrendSlots = withTrends.filter(
      (s) => s.channel === "x" && s.angle === "trend_adapted",
    );
    expect(xTrendSlots.length).toBeGreaterThanOrEqual(4);
    expect(new Set(xTrendSlots.map((s) => s.trendFormat)).size).toBe(2);
    // LinkedIn had no live trend formats supplied, so it receives zero trend_adapted slots
    const liTrendSlots = withTrends.filter(
      (s) => s.channel === "linkedin" && s.angle === "trend_adapted",
    );
    expect(liTrendSlots).toHaveLength(0);
    // Promotional and social-proof slots are never overwritten by trend_adapted
    expect(
      withTrends.some(
        (s) =>
          s.angle === "trend_adapted" &&
          (s.approach === "promotional" || s.approach === "social-proof"),
      ),
    ).toBe(false);
  });

  it("deduplicates industry seeds using structured sourceIds even when briefs contain no raw ids", () => {
    const distributor = createCmoIndustrySeedDistributor(
      [
        {
          id: "i1",
          seed: "i1 · stat · 16M NFTs had fragile storage",
          pillars: ["Chain Choice"],
        },
        {
          id: "i2",
          seed: "i2 · stat · Median CPC rose 15.8%",
          pillars: ["Chain Choice"],
        },
      ],
      START,
      [
        {
          channel: "x",
          date: START,
          brief: "Clean founder-facing brief with zero raw ids.",
          sourceIds: ["i1"],
          status: "idea",
        },
      ],
    );
    const picked = distributor.pick({
      channel: "x",
      date: "2026-12-02",
      pillar: "Chain Choice",
    });
    expect(picked?.id).toBe("i2");
    expect(
      distributor.pick({
        channel: "x",
        date: "2026-12-02",
        pillar: "Chain Choice",
        excludeIds: new Set(["i1", "i2"]),
      }),
    ).toBeNull();
  });

  it("classifies nuanced meme/joke guidance as balanced while keeping hard humor bans formal", () => {
    expect(
      classifyCmoVoiceProfile({
        tone: "Warm, practical, grounded",
        dont: ["avoid cringe memes", "no forced jokes"],
      }),
    ).toBe("balanced");
    expect(
      classifyCmoVoiceProfile({
        tone: "Direct and witty",
        dont: ["avoid cringe memes", "no forced jokes"],
      }),
    ).toBe("bold");
    expect(
      classifyCmoVoiceProfile({
        tone: "Calm and authoritative",
        dont: ["Never use memes or sarcasm"],
      }),
    ).toBe("formal");
    expect(
      classifyCmoVoiceProfile({
        tone: "Direct",
        dont: ["Strictly no humor"],
      }),
    ).toBe("formal");
    expect(
      classifyCmoVoiceProfile({
        tone: "Clinical and regulatory",
        dont: [],
      }),
    ).toBe("formal");
  });

  it("spreadByFormat distributes pillars proportionally inside each format without consecutive repeats", () => {
    const slots = [
      ...Array.from({ length: 6 }, (_, i) => ({
        channel: "instagram",
        format: "carousel",
        date: `2026-12-${String(i + 1).padStart(2, "0")}`,
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        channel: "instagram",
        format: "image",
        date: `2026-12-${String(i + 1).padStart(2, "0")}`,
      })),
    ];
    const inventory = [
      "Alpha",
      "Alpha",
      "Alpha",
      "Alpha",
      "Beta",
      "Beta",
      "Beta",
      "Beta",
      "Gamma",
      "Gamma",
      "Gamma",
      "Gamma",
    ];
    const assigned = spreadByFormat(slots, inventory);
    expect(assigned).toHaveLength(12);

    const carouselPillars = assigned.slice(0, 6);
    const imagePillars = assigned.slice(6, 12);
    for (const pillar of ["Alpha", "Beta", "Gamma"]) {
      expect(carouselPillars.filter((p) => p === pillar)).toHaveLength(2);
      expect(imagePillars.filter((p) => p === pillar)).toHaveLength(2);
    }
    for (let i = 1; i < carouselPillars.length; i += 1) {
      expect(carouselPillars[i]).not.toBe(carouselPillars[i - 1]);
    }
    for (let i = 1; i < imagePillars.length; i += 1) {
      expect(imagePillars[i]).not.toBe(imagePillars[i - 1]);
    }
  });

  it("schedules LinkedIn on real Mon-Fri weekdays (Tue/Wed/Thu first), spaces around held Friday posts, and jitters new times organically", () => {
    // 2026-12-07 is a Monday; 2026-12-11 is a Friday.
    const monday = "2026-12-07";
    const fresh = cmoMonthPositions({
      start: monday,
      level: "steady",
      channels: [
        { channel: "linkedin", cadence: "3 a week", setByOwner: true },
      ],
      existing: [],
    });
    const week1Fresh = fresh.filter((s) => s.date < "2026-12-14");
    expect(week1Fresh).toHaveLength(3);
    // 3/week LinkedIn stays strictly on Mon-Fri weekdays (never Sat=6 or Sun=0) and prefers Tue/Wed/Thu.
    const weekdays = week1Fresh.map((s) =>
      new Date(`${s.date}T00:00:00Z`).getUTCDay(),
    );
    expect(weekdays.every((d) => d >= 1 && d <= 5)).toBe(true);
    expect(weekdays).toContain(2);
    expect(weekdays).toContain(3);
    // New slots avoid robotic :00 and :30 minute marks.
    for (const slot of week1Fresh) {
      expect(slot.time).not.toMatch(/:(?:00|30)$/);
    }

    // Held Friday post at exact 09:00 is respected without doubling Friday or mutating its clock.
    const withHeldFri = cmoMonthPositions({
      start: monday,
      level: "steady",
      channels: [
        { channel: "linkedin", cadence: "3 a week", setByOwner: true },
      ],
      existing: [
        {
          date: "2026-12-11",
          time: "09:00",
          channel: "linkedin",
          format: "post",
          status: "scheduled",
        },
      ],
    });
    const week1Added = withHeldFri.filter((s) => s.date < "2026-12-14");
    expect(week1Added).toHaveLength(2);
    expect(week1Added.some((s) => s.date === "2026-12-11")).toBe(false);
    expect(
      week1Added.every((s) => {
        const d = new Date(`${s.date}T00:00:00Z`).getUTCDay();
        return d >= 1 && d <= 5;
      }),
    ).toBe(true);

    // jitterPublishTime is deterministic and avoids :00 / :30.
    const t1 = jitterPublishTime("linkedin", "2026-12-08", "09:00");
    const t2 = jitterPublishTime("linkedin", "2026-12-08", "09:00");
    expect(t1).toBe(t2);
    expect(t1).not.toMatch(/:(?:00|30)$/);
  });
});

describe("posting times across the day", () => {
  const minutes = (time: string) =>
    Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const crowding = (slots: CmoMonthSlot[]) => {
    const count = { sameUnder3h: 0, sameUnder2h: 0, anyUnder1h: 0 };
    for (const [index, a] of slots.entries()) {
      for (const b of slots.slice(index + 1)) {
        if (a.date !== b.date) continue;
        const gap = Math.abs(minutes(a.time) - minutes(b.time));
        const shared = cmoSlotNetworks(a).some((network) =>
          cmoSlotNetworks(b).includes(network),
        );
        if (shared && gap < 180) count.sameUnder3h += 1;
        if (shared && gap < 120) count.sameUnder2h += 1;
        if (gap < 60) count.anyUnder1h += 1;
      }
    }
    return count;
  };

  it("keeps a Starter month's posts 3 hours apart per network and an hour apart overall", () => {
    expect(crowding(slotsAt("steady"))).toEqual({
      sameUnder3h: 0,
      sameUnder2h: 0,
      anyUnder1h: 0,
    });
  });

  it.each(CMO_VOLUME_LEVELS)(
    "never puts two posts of one network within 2 hours at the %s plan, inside posting hours",
    (level) => {
      const slots = slotsAt(level);
      expect(crowding(slots).sameUnder2h).toBe(0);
      for (const slot of slots) {
        expect(minutes(slot.time)).toBeGreaterThanOrEqual(7 * 60);
        expect(minutes(slot.time)).toBeLessThan(22 * 60 + 15);
      }
    },
  );

  it("comes close on the busiest plans, where Instagram carries five pieces a day", () => {
    // Before the spacing rule: 120 (Growth) and 246 (Scale) same-network pairs under 3 hours.
    expect(crowding(slotsAt("active")).sameUnder3h).toBeLessThanOrEqual(3);
    expect(crowding(slotsAt("all_in")).sameUnder3h).toBeLessThanOrEqual(40);
  });
});
