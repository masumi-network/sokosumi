import { generateText, type UserContent } from "ai";
import { z } from "zod";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";

export const CLAUDE_CREATIVE_REVIEW_MODEL = "anthropic/claude-sonnet-5";

const JSON_CONTRACT =
  'Return ONLY a raw JSON object (no prose outside JSON) matching: {"pass": boolean, "craftScore": 1..10, "summary": "1 concise sentence", "findings": [{"severity": "p0"|"warn", "category": "hierarchy"|"repetition"|"readability"|"brand_fit"|"visual_slop"|"copy_visual_gap"|"ugc_authenticity"|"hook_strength"|"pacing", "detail": "specific 1-sentence observation", "fix": "concrete 1-sentence repair"}]}. Include at most 3 findings, prioritizing real p0 craft blockers.';

function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const raw = (fenced ?? text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("Claude creative review did not return a JSON object.");
  }
  return JSON.parse(raw.slice(start, end + 1));
}

export const claudeCreativeFindingSchema = z.object({
  severity: z
    .string()
    .transform((s): "p0" | "warn" =>
      s.trim().toLowerCase() === "p0" ? "p0" : "warn",
    ),
  category: z.string().trim().min(1),
  detail: z.string().trim().min(1),
  fix: z.string().trim().min(1),
});

export const claudeCreativeVerdictSchema = z.object({
  pass: z.boolean(),
  craftScore: z.coerce.number().min(1).max(10),
  summary: z.string().trim().min(1),
  findings: z.array(claudeCreativeFindingSchema).default([]),
});

export type ClaudeCreativeFinding = z.infer<typeof claudeCreativeFindingSchema>;

export interface ClaudeCreativeReviewResult {
  pass: boolean;
  craftScore: number;
  summary: string;
  findings: ClaudeCreativeFinding[];
  costUsd: number;
  modelId: string;
}

function extractGatewayCostUsd(providerMetadata: unknown): number {
  const raw = (
    providerMetadata as {
      gateway?: { cost?: number | string; marketCost?: number | string };
    } | null
  )?.gateway;
  const parsed = Number(raw?.cost ?? raw?.marketCost ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

const STILL_CRITIQUE_RUBRIC = [
  "You are a ruthless, world-class Advertising Creative Director (Wieden+Kennedy / Mother / modern editorial poster craft) reviewing a finished social visual before it ships to a real brand's audience.",
  "Do NOT rubber-stamp 'clean but boring' work. Ask: would a real founder actually STOP scrolling on Instagram, X, or LinkedIn for this?",
  "Evaluate the actual pixels (including the 375px phone preview) alongside the caption, brief, and recent pieces on this brand's feed:",
  "1. repetition (p0): Does this repeat the same boxed flowchart, step list, OR sterile white-desk stationery flat-lay (words printed on paper strips, sticky notes, receipts, binder clips, pencils or mugs on a white table) already used in recentPieces? A feed full of text printed on white/pink paper props is BORING wallpaper and MUST fail as p0! Demand real-world environments, dramatic camera angles (low-angle, aerial/drone, golden hour, twilight, street/architectural), genuine human/Brand Cast lifestyle scenes, bold curated poster craft, or surprising real-world metaphors.",
  "2. hierarchy (p0 if broken): Does the sharpest payoff / hook hit in under 1 second at phone width? Never bury the real benefit in tiny footnote text.",
  "3. readability (p0 if unreadable): Is every word crisp at 375px mobile width? Zero clipped edges, zero low-contrast text, zero overlapping elements, zero garbled AI letters.",
  "4. brand_fit (p0 if off-brand): Are the real logo and brand palette accent honored cleanly while still feeling vivid and alive? (A light brand should still use rich environmental photography, bold color worlds, sky, architecture, human moments, and graphic poster craft rather than turning every post into a white desk flat-lay.)",
  "5. visual_slop (p0 if generic/boring/clipart): Does it feel genuinely scroll-stopping and art-directed (cinematic location, dramatic lens/light, bold editorial poster design, authentic creator moment, or crisp real UI proof), or like sterile stationery wallpaper / generic AI clipart?",
  "6. copy_visual_gap (warn/p0): Do image and caption complement each other rather than parrot the exact same sentence?",
  "Flag p0 ONLY for real flaws worth fixing on the next render; if the piece is genuinely scroll-stopping, visually fresh, and crisp (craftScore >= 8), set pass: true with empty or minor warn findings.",
].join("\n");

const REEL_CRITIQUE_RUBRIC = [
  "You are a ruthless, world-class Short-Form Creative Director reviewing a vertical 9:16 UGC Reel before it ships.",
  "You are given: (a) the post-subtitle beat-by-beat contact sheet from the actual final MP4, (b) Beat 1 at 375px phone width, (c) the Gemini Video+Audio playback report (which actually watched & listened to the MP4), (d) the spoken script & caption, and (e) recent Reels.",
  "Judge with real TikTok / Instagram Reels taste, NOT corporate slideshow standards:",
  "1. ugc_authenticity (p0 if cluttered/corporate): Does Beat 1 look like an authentic creator talking to camera, or is it ruined by triple-stacked text (corporate logo + giant static banner + dark subtitle box all fighting over the creator)? Subtitles must NEVER touch or clip the creator's chin, mouth, or eyes.",
  "2. readability (p0 if unreadable): Are any product/site captures actually readable on a 375px phone? A shrunken desktop webpage with 4px text inside a vertical Reel is a p0: demand a mobile-viewport capture, zoomed crop, or real visual beat instead.",
  "3. hook_strength (p0 if weak/boring): Does the opening 2-3 seconds visually and verbally stop a real founder mid-scroll? Does any beat waste 3-4 seconds on boring filler (like a static mascot waving on a black void)?",
  "4. brand_fit (p0 if stale/wrong): Is the closing CTA card crisp, modern, and accurate to the brief and brand palette? (Do not penalize real live buttons captured inside an authentic website screenshot; judge the author's own CTA, framing, and copy.)",
  "5. repetition (p0 if repetitive): Does this feel distinct from recentPieces?",
  "6. pacing / lip_sync (defer to Gemini report, elevate any real viewer-visible awkwardness to p0).",
  "If the Reel genuinely feels sharp, native, clean, readable, and scroll-stopping (craftScore >= 8), return pass: true. Otherwise flag concrete p0 fixes so the director can repair the exact beats.",
].join("\n");

export async function reviewStillOrCarouselWithClaude(input: {
  previewPngs: readonly { label: string; png: Buffer }[];
  caption: string;
  headline: string;
  brief: string;
  brandName: string;
  recentPieces?: readonly string[];
  abortSignal?: AbortSignal;
}): Promise<ClaudeCreativeReviewResult> {
  const req = sokoBotModelRequest({
    role: "judge",
    model: CLAUDE_CREATIVE_REVIEW_MODEL,
    purpose: "cmo",
  });
  const content: UserContent = [
    {
      type: "text",
      text: [
        STILL_CRITIQUE_RUBRIC,
        "",
        `Brand: ${input.brandName}`,
        `Brief: ${input.brief}`,
        `Visual headline: ${input.headline}`,
        `Feed caption: ${input.caption}`,
        input.recentPieces && input.recentPieces.length > 0
          ? `Recent pieces already created in this feed (DO NOT repeat their layout/diagram/headline):\n${input.recentPieces.map((p) => `- ${p}`).join("\n")}`
          : "",
        "",
        JSON_CONTRACT,
      ]
        .filter(Boolean)
        .join("\n"),
    },
  ];
  for (const item of input.previewPngs) {
    content.push(
      { type: "text", text: item.label },
      { type: "file", data: item.png, mediaType: "image/png" },
    );
  }

  const res = await generateText({
    ...req,
    telemetry: { functionId: "cmo-claude-creative-review-still" },
    maxOutputTokens: 1_800,
    abortSignal: input.abortSignal,
    messages: [{ role: "user", content }],
  });
  const verdict = claudeCreativeVerdictSchema.parse(
    extractJsonObject(res.text),
  );
  const hasP0 = verdict.findings.some((f) => f.severity === "p0");
  return {
    pass: verdict.pass && !hasP0 && verdict.craftScore >= 7,
    craftScore: verdict.craftScore,
    summary: verdict.summary,
    findings: verdict.findings,
    costUsd: extractGatewayCostUsd(res.providerMetadata),
    modelId: CLAUDE_CREATIVE_REVIEW_MODEL,
  };
}

export async function reviewShortVideoCreativeWithClaude(input: {
  contactSheetPng: Buffer;
  mobileBeat1Png: Buffer;
  hook: string;
  voiceover: string;
  caption: string;
  brief: string;
  brandName: string;
  durationSeconds: number;
  beatKinds: readonly string[];
  geminiSummary?: string | null;
  recentPieces?: readonly string[];
  abortSignal?: AbortSignal;
}): Promise<ClaudeCreativeReviewResult> {
  const req = sokoBotModelRequest({
    role: "judge",
    model: CLAUDE_CREATIVE_REVIEW_MODEL,
    purpose: "cmo",
  });
  const content: UserContent = [
    {
      type: "text",
      text: [
        REEL_CRITIQUE_RUBRIC,
        "",
        `Brand: ${input.brandName}`,
        `Brief: ${input.brief}`,
        `Duration: ${input.durationSeconds}s | Beats: ${input.beatKinds.join(" -> ")}`,
        `Hook: ${input.hook}`,
        `Voiceover: ${input.voiceover}`,
        `Caption: ${input.caption}`,
        input.geminiSummary
          ? `Gemini Video+Audio Playback QA summary: ${input.geminiSummary}`
          : "",
        input.recentPieces && input.recentPieces.length > 0
          ? `Recent pieces already created in this feed:\n${input.recentPieces.map((p) => `- ${p}`).join("\n")}`
          : "",
        "",
        JSON_CONTRACT,
      ]
        .filter(Boolean)
        .join("\n"),
    },
    { type: "text", text: "Post-subtitle beat-by-beat contact sheet:" },
    { type: "file", data: input.contactSheetPng, mediaType: "image/png" },
    { type: "text", text: "Beat 1 at 375px phone width:" },
    { type: "file", data: input.mobileBeat1Png, mediaType: "image/png" },
  ];

  const res = await generateText({
    ...req,
    telemetry: { functionId: "cmo-claude-creative-review-reel" },
    maxOutputTokens: 1_800,
    abortSignal: input.abortSignal,
    messages: [{ role: "user", content }],
  });
  const verdict = claudeCreativeVerdictSchema.parse(
    extractJsonObject(res.text),
  );
  const hasP0 = verdict.findings.some((f) => f.severity === "p0");
  return {
    pass: verdict.pass && !hasP0 && verdict.craftScore >= 7,
    craftScore: verdict.craftScore,
    summary: verdict.summary,
    findings: verdict.findings,
    costUsd: extractGatewayCostUsd(res.providerMetadata),
    modelId: CLAUDE_CREATIVE_REVIEW_MODEL,
  };
}
