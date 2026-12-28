import { describe, expect, it, vi } from "vitest";
import { CreativeBudgetLedger } from "@/services/cmo-creative-harness.service";
import {
  type LaunchScript,
  type LaunchWord,
  noLaunchSpend,
} from "./launch-film";
import {
  LAUNCH_SCRIPT_TRIES,
  type LaunchScriptDraft,
  writeLaunchScript,
} from "./launch-film-script";

const script: LaunchScript = {
  hook: "Art travels.",
  buildUp: "From hand to hand.",
  pivot: "Then a sale meant something new.",
  problem: "You are still at your desk.",
  convergence: "What if the mint ran itself?",
  reveal: "You make it. They choose.",
};

function words(end: number): LaunchWord[] {
  return Array.from({ length: 24 }, (_, index) => ({
    word: `w${index}`,
    start: (index * end) / 24,
    end: ((index + 1) * end) / 24,
  }));
}

function run(options: {
  drafts: LaunchScript[];
  ends: number[];
  brandName?: string;
}) {
  const spend = noLaunchSpend();
  const prompts: string[] = [];
  const draft = vi.fn(async (prompt: string): Promise<LaunchScriptDraft> => {
    prompts.push(prompt);
    return {
      script: options.drafts[prompts.length - 1] ?? options.drafts.at(-1)!,
      providerMetadata: { gateway: { cost: 0.01 } },
      usage: { inputTokens: 100, outputTokens: 50 },
    };
  });
  const ends = [...options.ends];
  const speak = vi.fn(async () => ({
    bytes: new Uint8Array([1]),
    words: words(ends.shift() ?? 26),
  }));
  const result = writeLaunchScript({
    brief: "Film length: exactly 30 seconds.",
    brandName: options.brandName ?? "NMKR",
    seconds: 30,
    languageCode: "en",
    model: "openai/gpt-6.2-sol",
    ledger: new CreativeBudgetLedger(5),
    spend,
    speak,
    draft,
  });
  return { result, spend, prompts, speak, draft };
}

describe("writeLaunchScript", () => {
  it("keeps the first script whose voice fits the film, and counts what it cost", async () => {
    const { result, spend, speak, prompts } = run({
      drafts: [script],
      ends: [26],
    });
    expect(await result).toMatchObject({ script, words: { length: 24 } });
    expect(speak).toHaveBeenCalledTimes(1);
    expect(prompts[0]).toContain("must end between 25.0s and 27.5s");
    expect(spend).toMatchObject({
      usd: 0.01,
      inputTokens: 100,
      outputTokens: 50,
      steps: 1,
    });
  });

  it("writes again with the measured times when the voice runs long, then short", async () => {
    const { result, prompts, spend } = run({
      drafts: [script],
      ends: [29, 23, 26.5],
    });
    expect(await result).toMatchObject({ script });
    expect(prompts[1]).toContain("Cut about");
    expect(prompts[2]).toContain("Add about");
    expect(spend.steps).toBe(3);
  });

  it("does not pay for a voice when the brand is named before the reveal", async () => {
    const { result, speak, prompts } = run({
      drafts: [{ ...script, hook: "NMKR changed art." }, script],
      ends: [26],
    });
    expect(await result).toMatchObject({ script });
    expect(speak).toHaveBeenCalledTimes(1);
    expect(prompts[1]).toContain(
      "The brand is named before the reveal (hook).",
    );
  });

  it("gives up after three tries and says why, without throwing", async () => {
    const { result, draft } = run({ drafts: [script], ends: [29, 29, 29] });
    expect(await result).toEqual({
      failed: expect.stringContaining("it must end by 27.5s"),
    });
    expect(draft).toHaveBeenCalledTimes(LAUNCH_SCRIPT_TRIES);
  });
});
