import { describe, expect, it, vi } from "vitest";

const generateTextMock = vi.fn();

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => generateTextMock(...args),
  };
});

vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: vi.fn(() => ({ model: "mock-claude" })),
}));

import {
  reviewShortVideoCreativeWithClaude,
  reviewShortVideoScriptWithClaude,
  reviewStillOrCarouselWithClaude,
  reviewTextPieceWithClaude,
} from "./claude-creative-review";

describe("claude-creative-review", () => {
  it("reviews non-English text in the strategy language", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: {
        pass: true,
        craftScore: 9,
        summary: "Klar und prägnant.",
        findings: [],
      },
    });
    await reviewTextPieceWithClaude({
      caption: "Das erste Beispiel ist fertig.",
      brief: "Show the first example",
      brandName: "Acme",
      contentLanguage: "German",
      channel: "x",
    });
    const prompt = generateTextMock.mock.calls.at(-1)?.[0].messages[0].content;
    expect(prompt).toContain("Audience language: German");
    expect(prompt).not.toContain("plain-English");
  });

  it("blocks pass on a still when Claude reports a p0 repetition finding", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: {
        pass: true,
        craftScore: 6,
        summary: "Repeats the same 4-box flowchart as two recent posts.",
        findings: [
          {
            severity: "p0",
            category: "repetition",
            detail: "Identical URL -> Profile -> Strategy -> Queue flowchart.",
            fix: "Re-art-direct with a tactile editorial photo metaphor.",
          },
        ],
      },
      providerMetadata: { gateway: { cost: "0.0055" } },
    });

    const out = await reviewStillOrCarouselWithClaude({
      previewPngs: [{ label: "Render", png: Buffer.from("png") }],
      caption: "Test",
      headline: "Start with your site",
      brief: "Test brief",
      brandName: "Acme",
      recentPieces: ["Start with your site flowchart"],
    });

    expect(out.pass).toBe(false);
    expect(out.craftScore).toBe(6);
    expect(out.costUsd).toBe(0.0055);
  });

  it("judges a still as its owner would, against the brand's own material and verified facts", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: {
        pass: true,
        craftScore: 8,
        summary: "I would post it.",
        findings: [],
      },
    });
    await reviewStillOrCarouselWithClaude({
      previewPngs: [{ label: "Render", png: Buffer.from("render") }],
      caption: "Test",
      headline: "Up to 16 layers",
      brief: "Test brief",
      brandName: "Acme",
      verifiedFacts: ["Boards up to 16 layers"],
      brandMaterial: Buffer.from("sheet"),
    });
    const content = generateTextMock.mock.calls.at(-1)?.[0].messages[0].content;
    const rubric = content[0].text as string;
    expect(rubric).toContain("Decide whether you would post it today");
    expect(rubric).toContain("ai_tell (p0)");
    expect(rubric).toContain("false_picture (p0)");
    expect(rubric).toContain("- Boards up to 16 layers");
    expect(rubric).toContain("A rich generated scene is fine");
    expect(rubric).not.toMatch(/golden hour, twilight/);
    expect(content[1].text).toContain("Your own material");
    expect(content[2].data).toEqual(Buffer.from("sheet"));
    expect(content[4].data).toEqual(Buffer.from("render"));
  });

  it("passes a high-craft Reel when Claude approves with score >= 8", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: {
        pass: true,
        craftScore: 9,
        summary: "Authentic UGC hook, legible mobile capture, clean captions.",
        findings: [],
      },
      providerMetadata: { gateway: { cost: "0.0061" } },
    });

    const out = await reviewShortVideoCreativeWithClaude({
      contactSheetPng: Buffer.from("sheet"),
      mobileBeat1Png: Buffer.from("beat1"),
      hook: "Stop guessing posts",
      voiceover: "Stop guessing posts every Monday.",
      caption: "Real caption.",
      brief: "UGC hook + demo",
      brandName: "Acme",
      durationSeconds: 14,
      beatKinds: ["talking_character_clip", "site_capture", "html_card"],
    });

    expect(out.pass).toBe(true);
    expect(out.craftScore).toBe(9);
    const promptText = (
      generateTextMock.mock.calls.at(-1)?.[0].messages[0].content as Array<{
        text?: string;
      }>
    )[0]?.text;
    expect(promptText).toContain(
      "warn—never p0—for spoken voiceover or feed caption wording tweaks",
    );
  });

  it("checks short-video script clarity before TTS and rejects unexplained personas", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: {
        pass: false,
        craftScore: 5,
        summary: "Voiceover drops an unexplained name.",
        findings: [
          {
            severity: "p0",
            category: "copy_clarity",
            detail:
              "Opens with 'Valt found a wallet issue' without saying who Valt is.",
            fix: "Introduce Valt or open directly on the wallet issue.",
          },
        ],
      },
      providerMetadata: { gateway: { cost: "0.0021" } },
    });

    const out = await reviewShortVideoScriptWithClaude({
      hook: "Wallet check",
      voiceover: "Valt found a wallet issue before launch.",
      caption: "Check wallet approvals before you launch.",
      brief: "Wallet monitoring demo",
      brandName: "Acme",
    });

    expect(out.pass).toBe(false);
    expect(out.costUsd).toBe(0.0021);
    expect(out.findings[0]?.category).toBe("copy_clarity");
    const prompt = generateTextMock.mock.calls.at(-1)?.[0].messages[0].content;
    expect(prompt).toContain("BEFORE voiceover synthesis");
    expect(prompt).toContain("Valt found a wallet issue");
  });

  it("asks for a structured verdict and keeps an out-of-range score in 1 to 10", async () => {
    generateTextMock.mockResolvedValueOnce({
      output: { pass: true, craftScore: 12, summary: "Sharp.", findings: [] },
    });
    const out = await reviewTextPieceWithClaude({
      caption: "Ship it.",
      brief: "Launch",
      brandName: "Acme",
      channel: "x",
    });
    const request = generateTextMock.mock.calls.at(-1)?.[0];
    expect(request.output).toBeDefined();
    // Thinking shares the output cap: 1,200 tokens cut verdicts off.
    expect(request.maxOutputTokens).toBe(4_000);
    expect(request.providerOptions.anthropic).toEqual({ effort: "low" });
    expect(out.craftScore).toBe(10);
    expect(out.pass).toBe(true);
  });
});
