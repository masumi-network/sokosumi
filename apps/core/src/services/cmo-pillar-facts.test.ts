import { describe, expect, it, vi } from "vitest";

vi.mock("@/services/brand-brain.service", () => ({
  compactBrandBrain: () => ({ summary: "Entry" }),
}));

import {
  cmoPillarFactProblems,
  cmoPillarFacts,
  cmoTopicPillarFacts,
} from "./cmo-plan-review.service";

describe("cmoPillarFactProblems", () => {
  it("names a pillar on fewer than three facts, and one far past its share of them", () => {
    const problems = cmoPillarFactProblems([
      {
        name: "Owner control",
        share: 25,
        facts: ["You approve what goes live"],
      },
      { name: "Page setup", share: 65, facts: ["a", "b", "c"] },
      {
        name: "Current work",
        share: 10,
        facts: ["d", "e", "f", "g", "h", "i"],
      },
    ]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/"Owner control" rests on one fact/);
    expect(problems[0]).toMatch(/Merge it into another pillar or reframe it/);
    // 3 of 10 facts carry at most 60%; Page setup holds 65.
    expect(problems[1]).toMatch(/"Page setup" holds 65% .* at most 60%/);
  });

  it("flags both reassurance and missing evidence when no pillar has facts", () => {
    const problems = cmoPillarFactProblems([
      { name: "Trust", share: 40, facts: [], reassurance: true },
      { name: "Growth", share: 60, facts: [] },
    ]);
    expect(problems).toEqual([
      expect.stringContaining('"Trust" is a reassurance'),
      expect.stringContaining('"Growth" rests on no fact'),
    ]);
  });
  it("passes pillars that each rest on enough facts", () => {
    expect(
      cmoPillarFactProblems([
        { name: "A", share: 50, facts: ["a", "b", "c"] },
        { name: "B", share: 50, facts: ["d", "e", "f"] },
      ]),
    ).toEqual([]);
  });

  it("names a reassurance pillar whatever its facts", () => {
    const [problem] = cmoPillarFactProblems([
      {
        name: "You approve every update",
        share: 25,
        facts: ["a", "b", "c", "d"],
        reassurance: true,
      },
      { name: "B", share: 75, facts: ["e", "f", "g"] },
    ]);
    expect(problem).toMatch(/"You approve every update" is a reassurance line/);
  });
});

describe("cmoPillarFacts", () => {
  it("maps the model's fact ids to each pillar, a fact once", async () => {
    const ask = vi.fn().mockResolvedValue({
      output: {
        facts: [
          { id: "f1", fact: "Owners approve changes" },
          { id: "f2", fact: "Drafts from GitHub, site and X" },
        ],
        pillars: [
          {
            id: "p1",
            factIds: ["f1", "f1", "f9"],
            reassurance: true,
          },
          { id: "p2", factIds: ["f2"], reassurance: false },
        ],
      },
      costUsd: 0.001,
    });
    const result = await cmoPillarFacts(
      {
        pillars: [
          { name: "Owner control", share: 50, why: "w" },
          { name: "Page setup", share: 50, why: "w" },
        ],
        offer: undefined,
      } as never,
      { products: [], offers: [] } as never,
      ask as never,
    );
    expect(ask.mock.calls[0]![0].prompt).not.toContain("site's pages");
    expect(result.pillars).toEqual([
      {
        name: "Owner control",
        share: 50,
        reassurance: true,
        facts: ["Owners approve changes"],
      },
      {
        name: "Page setup",
        share: 50,
        facts: ["Drafts from GitHub, site and X"],
      },
    ]);
  });

  it("accepts real workshop evidence and flags a repeated job despite enough facts", async () => {
    const facts = [
      "Teams cut offcuts",
      "Buyers ask about waste",
      "The founder publishes patterns",
    ];
    const pillars = [
      "Cutting Room Diaries",
      "Offcut Diaries",
      "Pattern Debate",
    ].map((name) => ({ name, share: 33 }));
    const ask = vi.fn().mockResolvedValue({
      output: {
        facts: facts.map((fact, i) => ({ id: String(i), fact })),
        pillars: ["p1", "p1", "p99"].map((overlapWith, i) => ({
          id: `p${i + 1}`,
          overlapWith,
          factIds: ["0", "1", "2"],
          reassurance: false,
        })),
      },
      costUsd: 0,
    });
    const result = await cmoPillarFacts({ pillars }, {} as never, ask, facts);
    expect(ask.mock.calls[0]![0].system).toContain("team practices");
    expect(result.pillars[0]?.facts).toEqual(facts);
    expect(cmoPillarFactProblems(result.pillars)).toEqual([
      expect.stringContaining(
        '"Offcut Diaries" overlaps "Cutting Room Diaries"',
      ),
    ]);
  });

  it("reads the site's page facts beside the Brand Brain", async () => {
    const ask = vi.fn().mockResolvedValue({
      output: { facts: [], pillars: [] },
      costUsd: 0,
    });
    await cmoPillarFacts(
      { pillars: [{ name: "A", share: 100, why: "w" }] } as never,
      {} as never,
      ask as never,
      ["Pro is 9 USD a month with your own domain"],
    );
    expect(ask.mock.calls[0]![0].prompt).toContain(
      "- Pro is 9 USD a month with your own domain",
    );
  });
});

describe("cmoTopicPillarFacts and supportChecklist rejection", () => {
  it("rejects hyper-narrow support/billing QA checklist pillars with actionable altitude guidance", () => {
    const problems = cmoPillarFactProblems(
      [
        {
          name: "Mint Confirmation Checks",
          share: 35,
          facts: ["a", "b", "c"],
          supportChecklist: true,
        },
        {
          name: "Fee Floor Math",
          share: 30,
          facts: ["d", "e", "f"],
          supportChecklist: true,
        },
        {
          name: "Creator Launch Playbooks",
          share: 35,
          facts: ["g", "h", "i"],
        },
      ],
      "industry",
    );

    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(
      /"Mint Confirmation Checks" is a narrow support, billing, or QA checklist/,
    );
    expect(problems[1]).toMatch(
      /"Fee Floor Math" is a narrow support, billing, or QA checklist/,
    );
  });

  it("checks secondary feature overlap across different jobs in industry plans", async () => {
    const pillars = [
      "Coupon Lessons",
      "Coupon Demos",
      "Shop Floor Stories",
    ].map((name) => ({ name, share: 33 }));
    const ask = vi.fn().mockResolvedValue({
      output: {
        pillars: [null, "p1", null].map((overlapWith, i) => ({
          id: `p${i + 1}`,
          overlapWith,
          itemIds: ["a", "b", "c"],
          productStep: false,
          supportChecklist: false,
        })),
      },
      costUsd: 0,
    });
    const result = await cmoTopicPillarFacts(
      { pillars },
      ["a", "b", "c"].map((id) => ({ id, point: id })),
      ask,
    );
    expect(ask.mock.calls[0]![0].system).toContain("sole core product");
    expect(cmoPillarFactProblems(result.pillars, "industry")).toEqual([
      expect.stringContaining('"Coupon Demos" overlaps "Coupon Lessons"'),
    ]);
  });

  it("passes pillar.sourceIds and combines industry research with Brand Brain proof evidence", async () => {
    const ask = vi.fn().mockResolvedValue({
      output: {
        pillars: [
          {
            id: "p1",
            itemIds: ["i1", "b1", "b2"],
            productStep: false,
            supportChecklist: false,
          },
          {
            id: "p2",
            itemIds: ["i2", "i3"],
            productStep: false,
            supportChecklist: true,
          },
        ],
      },
      costUsd: 0.002,
    });

    const result = await cmoTopicPillarFacts(
      {
        pillars: [
          {
            name: "Builder Proof Stories",
            share: 60,
            why: "Real creator drops shipped on NMKR.",
            sourceIds: ["i1"],
          },
          {
            name: "Buyer Wallet Readiness",
            share: 40,
            why: "Wallet setup and recovery steps.",
            sourceIds: ["i2", "i3"],
          },
        ],
        offer: undefined,
      } as never,
      [
        { id: "i1", point: "Creator launches with fiat checkout convert 2x." },
        { id: "i2", point: "Wallet setup guide." },
        { id: "i3", point: "Seed phrase recovery." },
      ],
      ask as never,
      [
        { id: "b1", point: "Over 2M NFTs minted through NMKR Studio." },
        { id: "b2", point: "Used by Book.io and enterprise brands." },
      ],
    );

    const prompt = ask.mock.calls[0]![0].prompt as string;
    expect(prompt).toContain("[sourceIds: i1]");
    expect(prompt).toContain("[sourceIds: i2, i3]");
    expect(prompt).toContain("Brand Brain & site proof:");
    expect(prompt).toContain("- b1: Over 2M NFTs minted through NMKR Studio.");

    expect(result.pillars[0]).toEqual({
      name: "Builder Proof Stories",
      share: 60,
      facts: [
        "Creator launches with fiat checkout convert 2x.",
        "Over 2M NFTs minted through NMKR Studio.",
        "Used by Book.io and enterprise brands.",
      ],
    });
    expect(result.pillars[1]?.supportChecklist).toBe(true);

    const problems = cmoPillarFactProblems(result.pillars, "industry");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/"Buyer Wallet Readiness"/);
  });

  it("flags delegation-boundary reassurance and waitlist FAQ pillars on both topic and brand review paths", async () => {
    const topicAsk = vi.fn().mockResolvedValue({
      output: {
        pillars: [
          {
            id: "p1",
            overlapWith: null,
            itemIds: ["i1", "i2", "i3"],
            productStep: false,
            supportChecklist: false,
            reassurance: true,
          },
          {
            id: "p2",
            overlapWith: null,
            itemIds: ["b1", "b2", "b3"],
            productStep: false,
            supportChecklist: true,
            reassurance: false,
          },
        ],
      },
      costUsd: 0.001,
    });

    const topicResult = await cmoTopicPillarFacts(
      {
        pillars: [
          {
            name: "The Founder's Call",
            share: 50,
            why: "Makes clear which marketing decisions stay the founder's.",
          },
          {
            name: "Inside the Waitlist",
            share: 50,
            why: "Explains what happens after a founder leaves a work email.",
          },
        ],
        offer: undefined,
      } as never,
      [
        { id: "i1", point: "Founders worry about losing brand voice." },
        { id: "i2", point: "Approval steps build trust." },
        { id: "i3", point: "Teams review before publishing." },
      ],
      topicAsk as never,
      [
        { id: "b1", point: "Waitlist email confirmation." },
        { id: "b2", point: "Invite wave timing." },
        { id: "b3", point: "Preview link arrives by email." },
      ],
    );

    expect(topicResult.pillars[0]?.reassurance).toBe(true);
    expect(topicResult.pillars[1]?.supportChecklist).toBe(true);
    const topicProblems = cmoPillarFactProblems(
      topicResult.pillars,
      "industry",
    );
    expect(topicProblems).toEqual([
      expect.stringContaining('"Inside the Waitlist" is a narrow support'),
      expect.stringContaining('"The Founder\'s Call" is a reassurance line'),
    ]);

    const brandAsk = vi.fn().mockResolvedValue({
      output: {
        facts: [
          { id: "f1", fact: "Waitlist signup sends a preview link" },
          { id: "f2", fact: "Invite waves open weekly" },
          { id: "f3", fact: "Starter billed yearly" },
        ],
        pillars: [
          {
            id: "p1",
            overlapWith: null,
            factIds: ["f1", "f2", "f3"],
            reassurance: false,
            supportChecklist: true,
          },
        ],
      },
      costUsd: 0.001,
    });
    const brandResult = await cmoPillarFacts(
      {
        pillars: [
          {
            name: "Inside the Waitlist",
            share: 100,
            why: "Explains what happens after signing up.",
          },
        ],
        offer: undefined,
      } as never,
      { products: [], offers: [] } as never,
      brandAsk as never,
    );
    expect(brandResult.pillars[0]?.supportChecklist).toBe(true);
    expect(cmoPillarFactProblems(brandResult.pillars, "brand")).toEqual([
      expect.stringContaining('"Inside the Waitlist" is a narrow support'),
    ]);

    // When a pillar is flagged as both supportChecklist and reassurance, emit one finding rather than duplicates.
    expect(
      cmoPillarFactProblems(
        [
          {
            name: "Waitlist Approval Steps",
            share: 50,
            facts: ["a", "b", "c"],
            supportChecklist: true,
            reassurance: true,
          },
          { name: "Product Craft", share: 50, facts: ["d", "e", "f"] },
        ],
        "industry",
      ),
    ).toEqual([
      expect.stringContaining(
        '"Waitlist Approval Steps" is a narrow support, billing, or QA checklist',
      ),
    ]);
  });
});
