import { generateText, Output, type UserContent } from "ai";
import { z } from "zod";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";

export const CLAUDE_CREATIVE_REVIEW_MODEL = "anthropic/claude-sonnet-5";

const JSON_CONTRACT =
  'Answer with: pass, craftScore (1 to 10), summary (1 concise sentence) and findings, each with severity ("p0" or "warn"), category ("hierarchy", "repetition", "readability", "brand_fit", "visual_slop", "copy_visual_gap", "copy_clarity", "ugc_authenticity", "hook_strength" or "pacing"), detail (a specific 1-sentence observation) and fix (a concrete 1-sentence repair). Include at most 3 findings, prioritizing real p0 craft blockers.';

// Structured output: free-text JSON broke on unescaped quotes in findings.
const reviewOutputSchema = z.object({
  pass: z.boolean(),
  craftScore: z.number(),
  summary: z.string(),
  findings: z.array(
    z.object({
      severity: z.enum(["p0", "warn"]),
      category: z.string(),
      detail: z.string(),
      fix: z.string(),
    }),
  ),
});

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

/**
 * Sonnet 5 thinks by default and its thinking counts against the output cap:
 * on 2026-12-20 a 1,200-token cap went 856 tokens on thinking and cut the
 * verdict off, so the review failed to parse on most short videos.
 */
const REVIEW_MAX_OUTPUT_TOKENS = 4_000;

async function runClaudeReview(
  request: Parameters<typeof generateText>[0],
): Promise<ClaudeCreativeReviewResult> {
  const res = await generateText({
    ...request,
    telemetry: request.telemetry,
    maxOutputTokens: REVIEW_MAX_OUTPUT_TOKENS,
    providerOptions: {
      ...request.providerOptions,
      anthropic: { effort: "low" },
    },
    output: Output.object({ schema: reviewOutputSchema }),
  });
  const output = res.output as z.infer<typeof reviewOutputSchema>;
  const verdict = claudeCreativeVerdictSchema.parse({
    ...output,
    craftScore: Math.min(10, Math.max(1, output.craftScore)),
  });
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

const STILL_CRITIQUE_RUBRIC = [
  "You are a ruthless, world-class Advertising Creative Director (Wieden+Kennedy / Mother / modern editorial poster craft) reviewing a finished social visual before it ships to a real brand's audience.",
  "Do NOT rubber-stamp 'clean but boring' work. Ask: would a real founder actually STOP scrolling on Instagram, X, or LinkedIn for this?",
  "Evaluate the actual pixels (including the 375px phone preview) alongside the caption, brief, and recent pieces on this brand's feed:",
  "1. repetition (p0): Does this repeat the same boxed flowchart, step list, OR sterile white-desk stationery flat-lay (words printed on paper strips, sticky notes, receipts, binder clips, pencils or mugs on a white table) already used in recentPieces? A feed full of text printed on white/pink paper props is BORING wallpaper and MUST fail as p0! Demand real-world environments, dramatic camera angles (low-angle, aerial/drone, golden hour, twilight, street/architectural), genuine human/Brand Cast lifestyle scenes, bold curated poster craft, or surprising real-world metaphors.",
  "2. hierarchy (p0 if broken): Does the sharpest payoff / hook hit in under 1 second at phone width? Never bury the real benefit in tiny footnote text.",
  "3. readability (p0 if unreadable): Is every word crisp at 375px mobile width? Fail p0 for ANY top-edge or side-edge cropped headline/letters (e.g. ascenders or tops of letters cut at the top/left/right border like 'Lead...' or 'The whole book...'), low-contrast text, overlapping elements, or garbled AI letters.",
  "4. brand_fit (p0 if off-brand): Are the real logo and brand palette accent honored cleanly while still feeling vivid and alive? Fail p0 if any stray/duplicate small corner domain URL or brand wordmark (e.g. 'cmo.xyz' text beside the real logo) is drawn onto the image instead of/in addition to the official brand logo PNG, or if a meme/still omits the brand logo when one should be present.",
  "5. visual_slop (p0 if generic/boring/clipart): Does it feel genuinely scroll-stopping and art-directed (cinematic location, dramatic lens/light, bold editorial poster design, authentic creator moment, or crisp real UI proof), or like sterile stationery wallpaper / generic AI clipart?",
  "6. copy_visual_gap (warn/p0): Do image and caption complement each other rather than parrot the exact same sentence?",
  "7. copy_clarity (p0 if confusing/cryptic/awkward): Read the feed caption and visual headline as a cold stranger scrolling their feed who has NEVER seen this product's dashboard, onboarding flow, or landing-page mockups. Does it make 100% immediate, concrete, natural sense on its own? Flag p0 if it references unexplained internal personas or names (like 'Alexa' without introducing who that is), unexplained internal UI mechanics ('a link I sign', 'a draft card'), weird landing-page disclaimers ('fictional homepage results'), robotic jargon, or awkward phrasing where a normal reader would ask 'wait, what does that mean?'",
  "Flag p0 ONLY for real flaws worth fixing on the next render; if the piece is genuinely scroll-stopping, visually fresh, clear, and crisp (craftScore >= 8), set pass: true with empty or minor warn findings.",
].join("\n");

const TEXT_PIECE_CRITIQUE_RUBRIC = [
  "You are a ruthless, world-class Social Copywriter and Creative Director reviewing ONE standalone text-only post (typically on X) before it ships to a real brand's audience.",
  "Do NOT rubber-stamp generic, vague, or awkward copy. Read the post as a cold founder or buyer scrolling X at high speed who has NEVER seen this product's internal dashboard, onboarding flow, or landing-page mockups.",
  "Evaluate the caption (and optional first reply) against the brief, verified facts, and recent posts on this channel:",
  "1. copy_clarity (p0 if confusing/cryptic/awkward): Does the post make 100% immediate, self-contained sense in the requested language in 2 seconds with zero insider context? Flag p0 if it references unexplained internal personas or first names (e.g. 'Alexa' without saying who/what that is), unexplained internal UI mechanics ('a link I sign', 'a draft card'), weird landing-page disclaimers ('fictional homepage results'), awkward broken syntax, or vague phrasing where a cold reader would wonder 'what are they even talking about?'",
  "2. hook_strength (p0 if flat/generic/glossary): Does the opening line earn a stop-scroll and sound like a sharp human operator? Flag p0 if it reads like a dry newsletter blurb, corporate press release, bare glossary bullet list, or timid throat-clearing.",
  "3. brand_fit (p0 if ungrounded/off-brand): Does every product claim, number, and customer name stay strictly grounded in the brief and verified facts? Never attribute third-party research or publisher metrics to 'we' or 'our'. Never print internal strategy pillar labels as copy.",
  "4. repetition (p0 if repetitive): Does it avoid repeating the same opening line, claim, or rhetorical template already used in recentPieces?",
  "Flag p0 ONLY for real flaws worth fixing on the next draft; if the post is crisp, unmistakably clear to a cold stranger, human, and scroll-stopping (craftScore >= 8), set pass: true with empty or minor warn findings.",
].join("\n");

const REEL_CRITIQUE_RUBRIC = [
  "You are a ruthless, world-class Short-Form Creative Director reviewing a vertical 9:16 UGC Reel before it ships.",
  "You are given: (a) the post-subtitle beat-by-beat contact sheet from the actual final MP4, (b) Beat 1 at 375px phone width, (c) the Gemini Video+Audio playback report (which actually watched & listened to the MP4), (d) the spoken script & caption, and (e) recent Reels.",
  "Judge with real TikTok / Instagram Reels taste, NOT corporate slideshow standards:",
  "1. ugc_authenticity (p0 if cluttered/corporate): Does Beat 1 look like an authentic creator talking to camera, or is it ruined by triple-stacked text (corporate logo + giant static banner + dark subtitle box all fighting over the creator)? Subtitles must NEVER touch or clip the creator's chin, mouth, or eyes.",
  "2. readability (p0 if primary text/UI is unreadable): Are author overlays, subtitles, headlines, and any focal product UI readable on a 375px phone? Flag p0 if on-screen text/subtitles are cropped or garbled, or if a shrunken desktop webpage fills a beat with tiny illegible text (demand a portrait mobile-site-*.png scroll or swap to studio_scene/ai_video_clip/html_card). Do NOT p0 solely because minor secondary UI chrome inside an authentic screenshot is small.",
  "3. hook_strength (p0 if weak/boring): Does the opening 2-3 seconds visually and verbally stop a real founder mid-scroll (treat minor voiceover phrasing tweaks as warn since spoken audio is vetted pre-render; reserve p0 for visual/structural weak openings or frozen frames)? Does any beat waste time on static filler or show the human presenter as a frozen still photograph (`character_pose`) instead of live speaking motion or real B-roll/product footage? Flag any still/frozen presenter beat as p0.",
  "4. brand_fit (p0 if stale/wrong): Is the closing CTA card crisp, modern, and accurate to the brief and brand palette? (Do not penalize real live buttons captured inside an authentic website screenshot; judge the author's own CTA, framing, and copy.)",
  "5. repetition (p0 if repetitive): Does this feel distinct from recentPieces?",
  "6. pacing / lip_sync (defer to Gemini report, elevate any real viewer-visible awkwardness to p0).",
  "7. copy_clarity (p0 ONLY for confusing/cryptic on-screen beat text or html_card copy that a beat re-render can change; warn—never p0—for spoken voiceover or feed caption wording tweaks since voiceover and caption are locked once rendered): Read the on-screen beat copy, spoken script, and caption as a cold stranger scrolling Reels/TikTok.",
  "8. product_proof (p0 if the product is broken or missing on screen): Flag p0 when a product or site beat shows empty placeholder boxes, unloaded pictures or a mostly blank page, or stays on a part of the page that shows nothing the voiceover names. When the voiceover names a product screen or action that no beat shows, say so as warn (the edit can only show the captures it was given); p0 only when a registered product capture exists and the Reel never uses it.",
  "9. empty_frame (p0): Flag p0 for any beat where more than half of the frame is one flat empty colour, such as a closing card whose content sits in the top third, and for a web address shown with its scheme ('https://www.example.com' instead of 'example.com').",
  "10. hook_strength also covers Beat 1's on-screen line: p0 when it is a label or feature name ('No-code NFT minting') rather than a line that names the viewer's problem, makes a surprising claim or opens a question.",
  "Score honestly. 9-10: you would repost it. 8: sharp and native, a stranger stops for it. 6-7: competent but forgettable, which is most first cuts: clean and readable is NOT 8. 5 or less: something a viewer would see as broken.",
  "If the Reel genuinely feels sharp, native, clean, readable, clear, and scroll-stopping (craftScore >= 8), return pass: true. Otherwise flag concrete p0 fixes so the director can repair the exact beats.",
].join("\n");

const SHORT_SCRIPT_CLARITY_RUBRIC = [
  "You are a ruthless, world-class Short-Form Creative Director vetting ONE short-video script BEFORE voiceover synthesis and video rendering.",
  "Read the hook, spoken voiceover, beat on-screen copy, and feed caption as a cold stranger scrolling Instagram Reels or TikTok who has NEVER seen this brand's dashboard or internal docs:",
  "1. copy_clarity (p0 if confusing/cryptic/awkward): Does the opening sentence and full spoken script make 100% immediate, natural sense on its own? Flag p0 if it drops an unexplained first name or persona (e.g. 'Valt found a wallet issue' without explaining who/what Valt is), unexplained internal UI mechanics ('a link I sign', 'a draft card'), weird disclaimers, or awkward jargon where a viewer would ask 'wait, what does that mean?'",
  "2. hook_strength (p0 if generic/flat): Does the hook contrast cleanly with the caption (never repeating the caption's opening sentence verbatim) and earn attention in 2 seconds? Flag p0 when the spoken first sentence or Beat 1's on-screen line is a label, a feature name or a product description ('No-code NFT minting', 'Meet your AI coworkers') instead of the viewer's own problem, a surprising claim or an open question, and when the product is not named or shown within the first half of the script.",
  "3. brand_fit (p0 if ungrounded/wrong language): Are every claim, customer name, and metric strictly grounded in the brief/verified facts and written in the requested audience language?",
  "4. repetition (p0 if repetitive): Does it avoid repeating the same opening line or example from recentPieces?",
  "Flag p0 ONLY for real clarity/grounding blockers worth fixing BEFORE voice synthesis; if the script is self-contained, sharp, natural when spoken aloud, and grounded (craftScore >= 7), return pass: true.",
].join("\n");

export async function reviewStillOrCarouselWithClaude(input: {
  previewPngs: readonly { label: string; png: Buffer }[];
  caption: string;
  headline: string;
  brief: string;
  brandName: string;
  contentLanguage?: string | null;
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
        input.contentLanguage
          ? `Audience language: ${input.contentLanguage}`
          : "",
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

  return runClaudeReview({
    ...req,
    telemetry: { functionId: "cmo-claude-creative-review-still" },
    abortSignal: input.abortSignal,
    messages: [{ role: "user", content }],
  });
}

/**
 * Text-only pre-TTS review of a short-video script so clarity, grounding, or
 * hook defects are repaired before audio synthesis and FFmpeg rendering.
 */
export async function reviewShortVideoScriptWithClaude(input: {
  hook: string;
  voiceover: string;
  caption: string;
  beatCopy?: readonly string[];
  brief: string;
  brandName: string;
  contentLanguage?: string | null;
  verifiedFacts?: readonly string[];
  recentPieces?: readonly string[];
  abortSignal?: AbortSignal;
}): Promise<ClaudeCreativeReviewResult> {
  const req = sokoBotModelRequest({
    role: "judge",
    model: CLAUDE_CREATIVE_REVIEW_MODEL,
    purpose: "cmo",
  });
  const text = [
    SHORT_SCRIPT_CLARITY_RUBRIC,
    "",
    `Brand: ${input.brandName}`,
    input.contentLanguage ? `Audience language: ${input.contentLanguage}` : "",
    `Brief: ${input.brief}`,
    `On-screen hook: ${input.hook}`,
    `Spoken voiceover: ${input.voiceover}`,
    `Feed caption: ${input.caption}`,
    input.beatCopy && input.beatCopy.length > 0
      ? `Beat on-screen lines:\n${input.beatCopy.map((line) => `- ${line}`).join("\n")}`
      : "",
    input.verifiedFacts && input.verifiedFacts.length > 0
      ? `Verified brand & brief facts:\n${input.verifiedFacts
          .slice(0, 14)
          .map((fact) => `- ${fact.slice(0, 500)}`)
          .join("\n")}`
      : "",
    input.recentPieces && input.recentPieces.length > 0
      ? `Recent pieces in this feed (DO NOT repeat opening or claim):\n${input.recentPieces
          .slice(0, 10)
          .map((p) => `- ${p.slice(0, 240)}`)
          .join("\n")}`
      : "",
    "",
    JSON_CONTRACT,
  ]
    .filter(Boolean)
    .join("\n");

  return runClaudeReview({
    ...req,
    telemetry: { functionId: "cmo-claude-creative-review-short-script" },
    abortSignal: input.abortSignal,
    messages: [{ role: "user", content: text }],
  });
}

export async function reviewShortVideoCreativeWithClaude(input: {
  contactSheetPng: Buffer;
  mobileBeat1Png: Buffer;
  hook: string;
  voiceover: string;
  caption: string;
  brief: string;
  brandName: string;
  contentLanguage?: string | null;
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
        input.contentLanguage
          ? `Audience language: ${input.contentLanguage}`
          : "",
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

  return runClaudeReview({
    ...req,
    telemetry: { functionId: "cmo-claude-creative-review-reel" },
    abortSignal: input.abortSignal,
    messages: [{ role: "user", content }],
  });
}

export async function reviewTextPieceWithClaude(input: {
  caption: string;
  firstComment?: string | null;
  brief: string;
  brandName: string;
  contentLanguage?: string | null;
  channel: string;
  format?: string | null;
  verifiedFacts?: readonly string[];
  recentPieces?: readonly string[];
  abortSignal?: AbortSignal;
}): Promise<ClaudeCreativeReviewResult> {
  const req = sokoBotModelRequest({
    role: "judge",
    model: CLAUDE_CREATIVE_REVIEW_MODEL,
    purpose: "cmo",
  });
  const text = [
    TEXT_PIECE_CRITIQUE_RUBRIC,
    "",
    `Brand: ${input.brandName}`,
    input.contentLanguage ? `Audience language: ${input.contentLanguage}` : "",
    `Channel: ${input.channel}${input.format ? ` (${input.format})` : ""}`,
    `Brief: ${input.brief}`,
    `Post caption:\n${input.caption}`,
    input.firstComment?.trim()
      ? `First reply:\n${input.firstComment.trim()}`
      : "",
    input.verifiedFacts && input.verifiedFacts.length > 0
      ? `Verified brand & brief facts:\n${input.verifiedFacts
          .slice(0, 14)
          .map((fact) => `- ${fact.slice(0, 500)}`)
          .join("\n")}`
      : "",
    input.recentPieces && input.recentPieces.length > 0
      ? `Recent posts already written for this channel (DO NOT repeat their opening, angle, or phrasing):\n${input.recentPieces
          .slice(0, 12)
          .map((p) => `- ${p.slice(0, 260)}`)
          .join("\n")}`
      : "",
    "",
    JSON_CONTRACT,
  ]
    .filter(Boolean)
    .join("\n");

  return runClaudeReview({
    ...req,
    telemetry: { functionId: "cmo-claude-creative-review-text" },
    abortSignal: input.abortSignal,
    messages: [{ role: "user", content: text }],
  });
}
