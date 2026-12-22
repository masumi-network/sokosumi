import { describe, expect, it, vi } from "vitest";
import type { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { expectCoreLog } from "@/test/core-log";
import {
  CMO_POST_SELF_CHECK_SYSTEM,
  keepSelfCheckEdit,
  selfCheckCmoWrittenPieces,
  wordEdit,
} from "./cmo-post-self-check";

const request = {
  model: "openai/gpt-6.2-sol",
  maxRetries: 0,
  providerOptions: {
    gateway: { zeroDataRetention: true, disallowPromptTraining: true },
  },
} as unknown as ReturnType<typeof sokoBotModelRequest>;

const DRAFT =
  "Most sales teams lose a third of their leads to slow replies. Brail Market routes every lead to the right rep in seconds, so nobody waits.";
const FIXED =
  "Slow replies lose leads. Brail Market routes every lead to the right rep in seconds, so nobody waits.";

describe("keepSelfCheckEdit", () => {
  it("keeps a fix that only removes the faulty words", () => {
    expect(keepSelfCheckEdit("linkedin", DRAFT, FIXED, 1)).toBe(true);
  });

  it.each([
    ["no fault was named", FIXED, 0],
    ["it is longer than the draft", `${DRAFT} Every rep agrees it works.`, 1],
    ["it adds a link", `${FIXED} See brailmarket.com/pricing`, 1],
    ["it adds a number", FIXED.replace("in seconds", "in 4 seconds"), 1],
    [
      "it adds a call to action",
      FIXED.replace("so nobody waits", "sign up"),
      1,
    ],
    ["it adds an em dash", FIXED.replace(", so", " — so"), 1],
    [
      "it rewrites the post",
      "Speed wins deals. Our router hands each lead to a rep at once, and buyers notice.",
      1,
    ],
  ])("keeps the draft when %s", (_why, edited, faults) => {
    expect(keepSelfCheckEdit("linkedin", DRAFT, edited, faults)).toBe(false);
  });

  it("measures kept and added words in order", () => {
    expect(wordEdit("a b c d", "a b c d")).toEqual({ kept: 1, added: 0 });
    expect(wordEdit("a b c d", "a c d")).toEqual({ kept: 0.75, added: 0 });
    expect(wordEdit("a b c d", "a b x c d")).toEqual({ kept: 1, added: 0.25 });
  });

  it.each([
    ["a link", "https://cal.com/teams", ""],
    ["a hashtag", "#SalesOps", ""],
    ["an @mention", "@calcom", ""],
  ])("keeps the draft when the fix drops %s", (_what, reference) => {
    const draft = `${DRAFT} ${reference}`;
    expect(keepSelfCheckEdit("linkedin", draft, FIXED, 1)).toBe(false);
    expect(
      keepSelfCheckEdit("linkedin", draft, `${FIXED} ${reference}`, 1),
    ).toBe(true);
  });

  it("keeps the draft when the fix cuts most of the post", () => {
    expect(
      keepSelfCheckEdit("linkedin", DRAFT, "Brail Market routes leads.", 1),
    ).toBe(false);
  });
});

describe("selfCheckCmoWrittenPieces", () => {
  const contexts = [
    { id: "p1", channel: "linkedin", format: "post", brief: "Lead routing" },
    { id: "p2", channel: "x", format: "post" },
  ];
  const pieces = [
    { id: "p1", draft: DRAFT, visual: null },
    { id: "p2", draft: "Book a demo at brailmarket.com today.", visual: null },
  ];

  it("keeps each passing fix and puts the brand's sources first, the same for every chunk", async () => {
    const generate = vi.fn().mockResolvedValue({
      output: {
        posts: [
          {
            id: "p1",
            faults: [{ type: "unsourced_claim", quote: "Most sales teams" }],
            draft: FIXED,
          },
          {
            id: "p2",
            faults: [],
            draft: "Book a demo at brailmarket.com today.",
          },
        ],
      },
    });
    const onCall = vi.fn();
    const result = await selfCheckCmoWrittenPieces({
      pieces,
      contexts,
      sources: "Brand: Brail Market. Facts: routes leads to reps.",
      chunkSources: "Finding: replies within a minute.",
      model: "openai/gpt-6.2-sol",
      request,
      deadline: Date.now() + 120_000,
      generate,
      onCall,
    });
    expect(result.fixed).toBe(1);
    expect(result.pieces.map((piece) => piece.draft)).toEqual([
      FIXED,
      "Book a demo at brailmarket.com today.",
    ]);
    const [call] = generate.mock.calls[0]!;
    expect(call.system).toBe(
      `${CMO_POST_SELF_CHECK_SYSTEM}\n\nSOURCES (everything the writer was given about the business):\nBrand: Brail Market. Facts: routes leads to reps.`,
    );
    expect(call.prompt).toContain("Finding: replies within a minute.");
    expect(call.prompt).toContain("length: 45 of 280 as x counts it");
    expect(call.providerOptions.openai).toMatchObject({
      reasoningEffort: "low",
    });
    expect(onCall).toHaveBeenCalledOnce();
  });

  it("keeps every draft when the check fails", async () => {
    expectCoreLog("warn", "Skipped the post self-check");
    const result = await selfCheckCmoWrittenPieces({
      pieces,
      contexts,
      sources: "Brand: Brail Market.",
      model: "openai/gpt-6.2-sol",
      request,
      deadline: Date.now() + 120_000,
      generate: vi.fn().mockRejectedValue(new Error("timeout")),
    });
    expect(result).toEqual({ pieces, fixed: 0, skipped: true });
  });

  it("keeps every draft when building the check fails", async () => {
    expectCoreLog("warn", "Skipped the post self-check");
    const broken = {
      id: "p1",
      get draft(): string {
        throw new Error("unreadable draft");
      },
    };
    const generate = vi.fn();
    const result = await selfCheckCmoWrittenPieces({
      pieces: [broken],
      contexts,
      sources: "Brand: Brail Market.",
      model: "openai/gpt-6.2-sol",
      request,
      deadline: Date.now() + 120_000,
      generate,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(result).toEqual({ pieces: [broken], fixed: 0, skipped: true });
  });

  it("skips the call when the writer's time is nearly up", async () => {
    const generate = vi.fn();
    const result = await selfCheckCmoWrittenPieces({
      pieces,
      contexts,
      sources: "Brand: Brail Market.",
      model: "openai/gpt-6.2-sol",
      request,
      deadline: Date.now() + 5_000,
      generate,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(result.skipped).toBe(true);
  });
});
