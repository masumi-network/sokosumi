import { describe, expect, it } from "vitest";
import {
  cmoCapPoints,
  cmoEntryRequestsOffer,
  cmoOfferDestination,
  cmoOfferLinkProblem,
  cmoOfferPieceIds,
  cmoPointCap,
  cmoPointsPrompt,
  cmoSourcedPoints,
} from "./cmo-month-points";

function entry(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    date: "2026-11-23",
    channel: "x",
    format: "post",
    title: id,
    status: "idea",
    approach: "educational",
    pillar: "Owner control",
    ...extra,
  } as never;
}

const funnel = [
  {
    stage: "awareness",
    goal: "g",
    owner: "cuso",
    channels: ["tiktok"],
    plays: [],
  },
  { stage: "action", goal: "g", owner: "cuso", channels: ["x"], plays: [] },
] as never;

it("keeps unapproved customer claims out of the monthly points prompt", () => {
  const { prompt } = cmoPointsPrompt(
    { calendar: [entry("a")] } as never,
    {
      summary: "Calendar app",
      profile: {
        customers: { answer: "Unverified company endorsement", findings: [] },
      },
    } as never,
    ["Confirmed case study"],
    new Set(["a"]),
  );
  expect(prompt).toContain("Confirmed case study");
  expect(prompt).not.toContain("Unverified company endorsement");
});
describe("cmoOfferPieceIds", () => {
  it("marks one piece a week on each action network, promotional and product pieces first", () => {
    const calendar = [
      entry("a", { date: "2026-11-23", approach: "product-led" }),
      entry("b", { date: "2026-11-23", approach: "product-led" }),
      entry("c", { date: "2026-11-24" }),
      entry("d", { date: "2026-11-25", approach: "promotional" }),
      entry("e", { date: "2026-11-30" }),
      entry("f", { date: "2026-12-01" }),
      entry("g", { date: "2026-12-02" }),
      entry("t", { channel: "tiktok", approach: "promotional" }),
      entry("v", { videoOf: "a", approach: "promotional" }),
    ];
    expect([...cmoOfferPieceIds({ funnel, calendar })].sort()).toEqual([
      "d",
      "e",
    ]);
  });

  it("marks nothing without an action stage", () => {
    expect(cmoOfferPieceIds({ funnel: [], calendar: [entry("a")] }).size).toBe(
      0,
    );
  });

  it("restricts scoped mid-month patches to promotional entries or briefs explicitly requesting an offer CTA", () => {
    const calendar = [
      entry("story", {
        date: "2026-11-23",
        approach: "educational",
        brief: "Share how Maya cut weekly reporting from 6 hours to 45 minutes",
      }),
      entry("generic-verb", {
        date: "2026-11-24",
        approach: "product-led",
        brief: "Explain how teams offer faster support with shared queues",
      }),
      entry("promo", {
        date: "2026-11-25",
        approach: "promotional",
        brief: "Launch week spotlight",
      }),
      entry("explicit-trial", {
        date: "2026-11-26",
        approach: "educational",
        brief: "Walk through setup and invite readers to start a 14-day trial",
      }),
    ];

    expect(
      [...cmoOfferPieceIds({ funnel, calendar }, { scoped: true })].sort(),
    ).toEqual(["promo"]);
    expect(
      cmoEntryRequestsOffer({
        approach: "educational",
        brief: "Explain how teams offer faster support",
      }),
    ).toBe(false);
    for (const nonOfferBrief of [
      "Put the video link in first comment",
      "Share how small teams book a demo with prospects",
      "Lessons learned through trial and error during rollout",
      "Share Maya's story; do not mention a 14-day trial or CTA",
      "Keep it educational, no free trial or signup CTA",
      "Walk through setup without a free trial or discount",
      "Don't include a CTA or offer link in this walkthrough",
    ]) {
      expect(
        cmoEntryRequestsOffer({
          approach: "educational",
          brief: nonOfferBrief,
        }),
      ).toBe(false);
    }
    expect(
      cmoEntryRequestsOffer({
        approach: "educational",
        brief: "No monthly fee, start a 14-day trial today",
      }),
    ).toBe(true);
    expect(
      cmoEntryRequestsOffer({
        approach: "educational",
        claim: "Sign up for the new pricing offer",
      }),
    ).toBe(true);

    // onlyIds lets a scoped promotional patch get selected even when earlier
    // non-scoped promotional pieces already exist in the same week.
    const crowdedWeek = [
      entry("old-1", { date: "2026-11-23", approach: "promotional" }),
      entry("old-2", { date: "2026-11-24", approach: "promotional" }),
      entry("scoped-promo", { date: "2026-11-25", approach: "promotional" }),
    ];
    expect(
      [
        ...cmoOfferPieceIds(
          { funnel, calendar: crowdedWeek },
          { scoped: true, onlyIds: new Set(["scoped-promo"]) },
        ),
      ].sort(),
    ).toEqual(["scoped-promo"]);
  });
});

describe("cmoOfferLinkProblem", () => {
  it("matches a normalized fallback URL but preserves the observed address", () => {
    const menu = [{ kind: "homepage", url: "https://studio.example" }];
    expect(
      cmoOfferDestination("linkedin", null, menu, " https://studio.example/ "),
    ).toBe(menu[0]!.url);
    expect(
      cmoOfferDestination(
        "linkedin",
        null,
        menu,
        "https://studio.example/pricing",
      ),
    ).toBeNull();
    expect(cmoOfferDestination("linkedin", null, menu, "not a URL")).toBeNull();
  });

  it("keeps offer links on observed pages, out of news slots and off bio-only networks", () => {
    const menu = [
      { kind: "pricing", url: "https://studio.example/rates" },
      { kind: "signup", url: "https://studio.example/join" },
    ];
    expect(cmoOfferDestination("linkedin", 2, menu, menu[0]!.url)).toBe(
      menu[1]!.url,
    );
    expect(
      cmoOfferDestination("x", 3, menu, "https://invented.example"),
    ).toBeNull();
    expect(
      cmoOfferDestination("x", null, menu, "https://invented.example"),
    ).toBeNull();
    expect(cmoOfferDestination("instagram", 2, menu, null)).toBeNull();
    expect(
      cmoOfferDestination(
        "x",
        null,
        [{ kind: "homepage", url: "https://studio.example" }],
        "https://studio.example/guessed",
      ),
    ).toBeNull();
    expect(
      cmoOfferPieceIds({
        funnel,
        calendar: [entry("breaking", { angle: "news_share" })],
      }).size,
    ).toBe(0);
  });

  it("needs the link in the first comment on X, and the bio on TikTok", () => {
    expect(
      cmoOfferLinkProblem("x", {
        draft: "Open one. Link below.",
        firstComment: null,
      }),
    ).toMatch(/firstComment/);
    expect(
      cmoOfferLinkProblem("x", {
        draft: "Open one. Link below.",
        firstComment: "https://entry.fyi",
      }),
    ).toBeNull();
    expect(
      cmoOfferLinkProblem("tiktok", {
        draft: "Try it, link in bio.",
        firstComment: null,
      }),
    ).toBeNull();
    expect(
      cmoOfferLinkProblem("tiktok", { draft: "Try it.", firstComment: null }),
    ).toMatch(/bio/);
  });
});

describe("cmoCapPoints", () => {
  it("holds one point to its cap per network and moves the rest to the pillar's least used point", () => {
    const calendar = Array.from({ length: 6 }, (_, n) =>
      entry(`p${n}`, { date: n < 3 ? "2026-11-02" : "2026-11-09" }),
    );
    const claims = cmoCapPoints({
      calendar: [
        ...calendar,
        entry("done", { claim: "You approve what goes live" }),
      ],
      points: [
        {
          id: "a",
          pillar: "Owner control",
          factId: "Owners approve changes",
          point: "You approve what goes live",
        },
        // The same fact in other words: it shares the cap.
        {
          id: "a2",
          pillar: "Owner control",
          factId: "Owners approve changes",
          point: "Nothing changes until you say yes",
        },
        {
          id: "b",
          pillar: "Owner control",
          factId: "Sources: GitHub, site, X",
          point: "Suggestions come from GitHub and X",
        },
        {
          id: "c",
          pillar: "Page setup",
          factId: "Previews expire after 24 hours",
          point: "An unclaimed preview is deleted after 24 hours",
        },
      ],
      picks: new Map(
        calendar.map((one: { id: string }, n) => [one.id, n % 2 ? "a2" : "a"]),
      ),
    });
    const counts = new Map<string, number>();
    for (const point of claims.values())
      counts.set(point, (counts.get(point) ?? 0) + 1);
    // 7 X pieces: a cap of 2, one already taken by "done".
    expect(cmoPointCap(7)).toBe(2);
    // One fact, worded two ways, still one slot left after "done".
    expect(
      (counts.get("You approve what goes live") ?? 0) +
        (counts.get("Nothing changes until you say yes") ?? 0),
    ).toBe(1);
    // Its own pillar's other fact first, then the month's.
    expect(counts.get("Suggestions come from GitHub and X")).toBe(2);
    expect(counts.get("An unclaimed preview is deleted after 24 hours")).toBe(
      2,
    );
    expect(claims.size).toBe(5);
  });

  it("prefers globally unused industry facts and avoids same-network same-week repeats", () => {
    const calendar = [
      entry("x1", { channel: "x", date: "2026-11-02" }),
      entry("x2", { channel: "x", date: "2026-11-04" }),
      entry("li1", { channel: "linkedin", date: "2026-11-03" }),
      entry("li2", { channel: "linkedin", date: "2026-11-05" }),
    ];
    const points = [
      { id: "p1", pillar: "Owner control", factId: "i1", point: "Angle one" },
      { id: "p2", pillar: "Owner control", factId: "i2", point: "Angle two" },
      { id: "p3", pillar: "Owner control", factId: "i3", point: "Angle three" },
      { id: "p4", pillar: "Owner control", factId: "i4", point: "Angle four" },
    ];
    const claims = cmoCapPoints({
      calendar,
      points,
      // Model tries to pick the same fact for all four posts in week 1.
      picks: new Map([
        ["x1", "p1"],
        ["x2", "p1"],
        ["li1", "p1"],
        ["li2", "p1"],
      ]),
    });
    // Same-week on X moves x2 off p1; LinkedIn avoids repeating same-week too.
    expect(claims.get("x1")).toBe("Angle one");
    expect(claims.get("x2")).not.toBe("Angle one");
    expect(claims.get("li1")).not.toBe(claims.get("li2"));
    expect(new Set(claims.values()).size).toBe(4);
  });

  it("leaves a slot open when a different angle still rests on the same fact", () => {
    const claims = cmoCapPoints({
      calendar: [
        entry("x", { date: "2026-11-01", claim: "Owners approve changes" }),
        entry("ig", { channel: "instagram", date: "2026-11-07" }),
        entry("li", { channel: "linkedin", date: "2026-11-08" }),
      ],
      points: [
        {
          id: "a",
          pillar: "Control",
          factId: "1",
          point: "Owners approve changes",
        },
        {
          id: "b",
          pillar: "Control",
          factId: "1",
          point: "Your sign-off comes first",
        },
      ],
      picks: new Map([
        ["ig", "b"],
        ["li", "b"],
      ]),
    });
    expect(claims.has("ig")).toBe(false);
    expect(claims.get("li")).toBe("Your sign-off comes first");
  });
});

describe("cmoSourcedPoints", () => {
  it("gives a point on an industry item its source", () => {
    const industry = [
      { id: "i1", point: "Fees fell", sourceUrl: "https://news.example/a" },
    ];
    const [onItem, onBrand, long] = cmoSourcedPoints(
      [
        { id: "a", pillar: "P", factId: "i1", point: "Fees fell this month" },
        { id: "b", pillar: "P", factId: "f1", point: "Studio is free" },
        { id: "c", pillar: "P", factId: "i1", point: "x".repeat(390) },
      ],
      industry,
    );
    expect(onItem?.point).toBe(
      "Fees fell this month (source: https://news.example/a)",
    );
    expect(onBrand?.point).toBe("Studio is free");
    expect(long?.point).toBe(`${"x".repeat(390)} (source: i1)`);
  });
});
