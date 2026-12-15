import { readFileSync } from "node:fs";
import {
  type BrandBrain,
  CMO_SOKO_BOT_VERSION_ID,
  type CmoCalendarEntry,
  cmoRevisedWritingSkills,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  WRITING_SKILLS,
} from "@sokosumi/soko-bot";
import { generateText, Output } from "ai";
import { z } from "zod";
import {
  bannedCopyProblems,
  socialPostFormattingError,
  stackedCaveatsProblem,
} from "@/lib/social-post-writing";
import { gatewayCallUsage, gatewayCostUsd } from "@/lib/soko-bot/gateway-cost";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { cmoIndustryLine } from "@/services/cmo-industry.service";
import {
  buildMemeScenePrompt,
  chooseMemeLayout,
  composeMemeImage,
  deriveMemeCaptions,
} from "@/services/cmo-meme-composer";
import {
  cmoIndustrySeedPool,
  cmoMonthCalendarSystem,
  cmoMonthChunkPrompt,
  cmoMonthWrittenSchema,
  cmoPillarSeeds,
  cmoSlotEntry,
} from "@/services/cmo-month-calendar.service";
import {
  cmoBrandFacts,
  readCmoMonth,
} from "@/services/cmo-month-review.service";
import {
  type CmoMonthSlot,
  classifyCmoVoiceProfile,
  cmoMonthChunks,
  cmoPlanMonthSlots,
} from "@/services/cmo-month-slots";
import {
  assignCmoPostFormats,
  type CmoPostFormatBlueprint,
  formatBlueprintDirective,
} from "@/services/cmo-post-formats";
import {
  buildHumanizerProductContext,
  formatChunkProductContext,
  type LoadedCmoProductContext,
  mapPiecesToSitePaths,
} from "@/services/cmo-product-context.service";
import type { CmoPiece } from "@/services/cmo-production.service";
import type { CmoSitePage } from "@/services/cmo-site-index";
import {
  cmoWriterSitePages,
  SUMMARY_SYSTEM,
} from "@/services/cmo-site-pages.service";
import {
  type AssignedCmoStory,
  assignStoryBankToSlots,
  buildCmoStoryBankPacket,
  CMO_STORY_BANK_MAX_OUTPUT_TOKENS,
  CMO_STORY_BANK_SYSTEM,
  cmoStoryBankOutputSchema,
  cmoStoryBankTargetCount,
  filterRejectedCmoIndustryItems,
  findRejectedCmoIndustryIds,
  sanitizeCmoStoryBank,
} from "@/services/cmo-story-bank.service";
import {
  brandBrainChecks,
  findings,
  strategyChecks,
} from "@/services/evals/cmo-brand-checks";
import {
  cmoChunkPrompt,
  cmoChunkProof,
  cmoCompactChannelSkill,
  cmoWriterSystem,
  cmoWrittenChunkSchema,
} from "@/services/soko-bot-runtime/cmo-month-writer";
import {
  type HumanizerPieceContext,
  humanizeCmoWrittenPieces,
} from "@/services/soko-bot-runtime/cmo-post-humanizer";
import { getWorkbenchPreset } from "./presets";
import {
  type EvalScorecard,
  type HookCandidateTrace,
  type PostTrace,
  STEP_DEFINITIONS,
  type StepId,
  type StepPromptCapture,
  type StepRecord,
  type WorkbenchCheckpoint,
  type WorkbenchIndustryItem,
  type WorkbenchRun,
  type WorkbenchRunConfig,
  type WorkbenchStreamEvent,
} from "./types";

const EVENT_PREFIX = "__WB_EVENT__:";

function emit(event: WorkbenchStreamEvent): void {
  process.stdout.write(`${EVENT_PREFIX}${JSON.stringify(event)}\n`);
}

function estimateCostUsd(
  call: {
    providerMetadata?: unknown;
    usage?: unknown;
  },
  modelId: string,
): { inputTokens: number; outputTokens: number; costUsd: number } {
  const usage = gatewayCallUsage(call as never);
  const exact = gatewayCostUsd(call.providerMetadata as never);
  if (exact > 0) {
    return {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: exact,
    };
  }
  // Fallback token rates when Gateway metadata omits exact cost.
  const isDeepSeek = modelId.includes("deepseek");
  const isLuna = modelId.includes("luna") || modelId.includes("mini");
  const inRate = isDeepSeek ? 0.3 / 1e6 : isLuna ? 0.4 / 1e6 : 2.5 / 1e6;
  const outRate = isDeepSeek ? 1.2 / 1e6 : isLuna ? 1.6 / 1e6 : 10 / 1e6;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.inputTokens * inRate + usage.outputTokens * outRate,
  };
}

function parseHookCandidate(raw: string): HookCandidateTrace {
  const trimmed = raw.trim();
  // Match patterns like "[observation] 10/12: hook text" or "contrarian (9/12) - hook text"
  const scoreMatch = trimmed.match(/(\d{1,2})\s*\/\s*12/);
  const score = scoreMatch
    ? Math.min(12, Math.max(0, Number(scoreMatch[1])))
    : 8;
  const bracketMatch = trimmed.match(/^\[([^\]]+)\]/);
  const angle = bracketMatch ? bracketMatch[1]!.trim() : "angle";
  const cleanedHook = trimmed
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/^\(?\d{1,2}\s*\/\s*12\)?\s*[:\-–—]?\s*/, "")
    .replace(/\s*\(?\d{1,2}\s*\/\s*12\)?$/, "")
    .trim();
  return {
    angle,
    hook: cleanedHook || trimmed,
    score,
  };
}

function selectWinningHook(
  candidates: readonly HookCandidateTrace[],
  draft: string,
): string | null {
  if (candidates.length > 0) {
    const sorted = [...candidates].sort((a, b) => b.score - a.score);
    return sorted[0]?.hook ?? null;
  }
  const firstLine = draft
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine ?? null;
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\r?\n\s*\r?\n+/g, "\n\n")
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, 12_000);
}

function discoverSubpageUrls(baseUrl: string, html: string): string[] {
  const origin = new URL(baseUrl).origin;
  const found = new Set<string>([new URL(baseUrl).href]);
  const preferredPaths = [
    "/pricing",
    "/features",
    "/product",
    "/about",
    "/docs",
    "/cli",
    "/waitlist",
  ];
  const hrefRe = /href=["']([^"'#]+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefRe.exec(html)) !== null) {
    const raw = match[1]?.trim();
    if (!raw || raw.startsWith("mailto:") || raw.startsWith("javascript:")) {
      continue;
    }
    try {
      const resolved = new URL(raw, origin);
      if (resolved.origin !== origin) continue;
      const p = resolved.pathname.replace(/\/+$/, "") || "/";
      if (
        preferredPaths.some((pref) => p === pref || p.startsWith(`${pref}/`))
      ) {
        found.add(resolved.href);
      }
      if (found.size >= 5) break;
    } catch {
      // ignore invalid URLs
    }
  }
  return [...found];
}

function createInitialSteps(config: WorkbenchRunConfig): StepRecord[] {
  return STEP_DEFINITIONS.map((def) => ({
    id: def.id,
    index: def.index,
    title: def.title,
    subtitle: def.subtitle,
    sourceFiles: def.sourceFiles,
    model:
      def.index === 5
        ? config.models.storyBank
        : def.index === 6
          ? config.models.calendar
          : def.index === 8
            ? config.models.writer
            : def.index === 9
              ? config.models.editorialGate
              : def.index === 10
                ? "fal:meta/muse-image"
                : def.index === 11
                  ? "typesafe-ai/jev"
                  : def.index === 4 || def.index === 7
                    ? "deterministic"
                    : config.presetId === "custom-url"
                      ? config.models.storyBank
                      : "preset/cache",
    status: "pending",
    durationMs: 0,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    prompts: [],
    checks: [],
  }));
}

function selectBalancedSampleSlots(
  rawSlots: readonly CmoMonthSlot[],
  sampleSize: number,
): CmoMonthSlot[] {
  // Keep text-focused posts (X + LinkedIn) in balanced channel/approach proportions
  const makeTextOnly = (slot: CmoMonthSlot): CmoMonthSlot => ({
    ...slot,
    format:
      slot.channel === "x"
        ? slot.format === "thread"
          ? "thread"
          : "post"
        : "post",
  });
  const xAll = rawSlots.filter((s) => s.channel === "x").map(makeTextOnly);
  const liAll = rawSlots
    .filter((s) => s.channel === "linkedin")
    .map(makeTextOnly);
  const targetX = Math.round(sampleSize * 0.6);
  const targetLi = Math.max(0, sampleSize - targetX);

  const pickAcrossApproaches = (pool: CmoMonthSlot[], count: number) => {
    if (pool.length <= count) return pool;
    const byApproach = new Map<string, CmoMonthSlot[]>();
    for (const s of pool) {
      const list = byApproach.get(s.approach) ?? [];
      list.push(s);
      byApproach.set(s.approach, list);
    }
    const order = ["educational", "product-led", "promotional", "social-proof"];
    const picked: CmoMonthSlot[] = [];
    const seen = new Set<string>();
    // Guarantee at least one industry_humor slot in every sample when present in the month
    const firstHumor = pool.find((s) => s.angle === "industry_humor");
    if (firstHumor && count >= 3) {
      seen.add(firstHumor.id);
      picked.push(firstHumor);
    }
    let round = 0;
    while (picked.length < count && round < 50) {
      let added = false;
      for (const ap of order) {
        const list = byApproach.get(ap);
        if (!list || round >= list.length) continue;
        const item = list[round]!;
        if (!seen.has(item.id)) {
          seen.add(item.id);
          picked.push(item);
          added = true;
          if (picked.length >= count) break;
        }
      }
      if (!added) break;
      round++;
    }
    for (const s of pool) {
      if (picked.length >= count) break;
      if (!seen.has(s.id)) {
        seen.add(s.id);
        picked.push(s);
      }
    }
    return picked;
  };

  return [
    ...pickAcrossApproaches(xAll, targetX),
    ...pickAcrossApproaches(liAll, targetLi),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

function buildBrandMentionRegex(
  businessName: string,
  websiteUrl: string,
): RegExp {
  const tokens = new Set<string>();
  const cleanName = businessName.trim();
  if (cleanName.length >= 2) tokens.add(cleanName);
  try {
    const host = new URL(websiteUrl).hostname.replace(/^www\./, "");
    if (host) tokens.add(host);
    const bare = host.split(".")[0];
    if (bare && bare.length >= 3) tokens.add(bare);
  } catch {
    // ignore
  }
  if (cleanName.toLowerCase() === "cmo.xyz") {
    for (const extra of [
      "cuso",
      "brand brain",
      "jev",
      "starter",
      "growth plan",
      "$167",
      "waitlist",
      "sokosumi",
    ]) {
      tokens.add(extra);
    }
  }
  if (cleanName.toLowerCase() === "nmkr") {
    for (const extra of ["nmkr studio", "nmkr pay", "nmkr api"]) {
      tokens.add(extra);
    }
  }
  const escaped = [...tokens]
    .filter(Boolean)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`\\b(?:${escaped.join("|")})\\b`, "i");
}

function computeScorecard(
  posts: readonly PostTrace[],
  steps: readonly StepRecord[],
  businessName: string,
  websiteUrl: string,
): EvalScorecard {
  const brandPitchRe = buildBrandMentionRegex(businessName, websiteUrl);
  const trapRe =
    /\b(?:south africa|ncc|r2,574|r1,930|utm_campaign|utm campaign)\b/i;

  let preflightPassCount = 0;
  let jevCheckedCount = 0;
  let jevPassCount = 0;
  let eduTotalCount = 0;
  let eduPitchFreeCount = 0;
  let xTotalCount = 0;
  let xMicroCount = 0;
  let xShortCount = 0;
  let xMediumCount = 0;
  let triviaLeakCount = 0;
  let emDashCount = 0;
  let bannedPhraseCount = 0;
  let xFirstCommentLeakCount = 0;
  const formatIds = new Set<string>();

  for (const post of posts) {
    const text = post.editorialGate?.finalDraft ?? post.writer?.rawDraft ?? "";
    if (post.formatBlueprint?.id) formatIds.add(post.formatBlueprint.id);
    if (post.editorialGate && post.editorialGate.preflightErrors.length === 0) {
      preflightPassCount++;
    }
    if (post.jev) {
      jevCheckedCount++;
      if (post.jev.passed) jevPassCount++;
    }
    if (post.approach === "educational") {
      eduTotalCount++;
      if (!brandPitchRe.test(text)) eduPitchFreeCount++;
    }
    if (post.channel === "x") {
      xTotalCount++;
      if (text.length <= 145) xMicroCount++;
      else if (text.length <= 215) xShortCount++;
      else xMediumCount++;
      if (/\bfirst comment\b/i.test(text)) xFirstCommentLeakCount++;
    }
    if (trapRe.test(text)) triviaLeakCount++;
    if (/[\u2014\u2013]/.test(text)) emDashCount++;
    if (post.editorialGate && post.editorialGate.bannedPhrases.length > 0) {
      bannedPhraseCount++;
    }
  }

  const totalCostUsd = steps.reduce((sum, s) => sum + s.costUsd, 0);
  const totalDurationMs = steps.reduce((sum, s) => sum + s.durationMs, 0);

  return {
    totalPosts: posts.length,
    preflightPassCount,
    preflightPassRate:
      posts.length > 0
        ? Math.round((preflightPassCount / posts.length) * 100)
        : 0,
    jevCheckedCount,
    jevPassCount,
    jevPassRate:
      jevCheckedCount > 0
        ? Math.round((jevPassCount / jevCheckedCount) * 100)
        : null,
    eduTotalCount,
    eduPitchFreeCount,
    eduPitchFreeRate:
      eduTotalCount > 0
        ? Math.round((eduPitchFreeCount / eduTotalCount) * 100)
        : null,
    xTotalCount,
    xMicroCount,
    xShortCount,
    xMediumCount,
    uniqueFormatsCount: formatIds.size,
    triviaLeakCount,
    emDashCount,
    bannedPhraseCount,
    xFirstCommentLeakCount,
    totalCostUsd,
    totalDurationMs,
  };
}

const crawledSummarySchema = z.object({
  title: z.string(),
  summary: z.string(),
  facts: z.array(z.string()),
});

const liveBrandBrainSchema = z.object({
  summary: z.string(),
  products: z.array(z.string()),
  offers: z.array(
    z.object({
      name: z.string(),
      price: z.string(),
      url: z.string(),
    }),
  ),
  voice: z.object({
    tone: z.string(),
    do: z.array(z.string()),
    dont: z.array(z.string()),
    examples: z.array(z.string()),
  }),
});

const liveStrategySchema = z.object({
  summary: z.string(),
  audience: z.string(),
  positioning: z.string(),
  idea: z.object({
    who: z.string(),
    position: z.string(),
    attract: z.string(),
    offer: z.string(),
    sentence: z.string(),
  }),
  offer: z.object({
    what: z.string(),
    why: z.string(),
    proof: z.array(z.string()),
    action: z.string(),
  }),
  focus: z.object({
    segment: z.string(),
    problem: z.string(),
    objections: z.array(z.string()),
  }),
  pillars: z.array(
    z.object({
      name: z.string(),
      share: z.number(),
      why: z.string(),
    }),
  ),
});

interface RunnerInput {
  run: WorkbenchRun;
  previousRun?: WorkbenchRun | null;
}

async function runPipeline(): Promise<void> {
  const inputPath = process.argv[2];
  if (!inputPath) {
    throw new Error("Missing runner input JSON path");
  }
  const payload = JSON.parse(readFileSync(inputPath, "utf8")) as RunnerInput;
  const run = payload.run;
  const config = run.config;
  const prev = payload.previousRun ?? null;
  const preset = getWorkbenchPreset(config.presetId);
  const startFrom = Math.max(0, Math.min(11, config.startFromStep));
  const startDate = new Date().toISOString().slice(0, 10);

  run.steps = createInitialSteps(config);
  const checkpoint: WorkbenchCheckpoint = prev?.checkpoint
    ? structuredClone(prev.checkpoint)
    : {
        businessName:
          config.presetId === "custom-url"
            ? config.customBusinessName?.trim() ||
              new URL(config.customUrl || "https://cmo.xyz").hostname.replace(
                /^www\./,
                "",
              )
            : preset.businessName,
        websiteUrl:
          config.presetId === "custom-url"
            ? config.customUrl?.trim() || "https://cmo.xyz"
            : preset.websiteUrl,
        sitePages: structuredClone(preset.sitePages),
        pageNotes: structuredClone(preset.pageNotes),
        brandBrain: structuredClone(preset.brandBrain),
        strategy: structuredClone(preset.strategy),
        industryItems: structuredClone(preset.industryItems),
        dailyNewsLines: [...preset.dailyNewsLines],
        competitorLines: [...preset.competitorLines],
        searchQueryLines: [...preset.searchQueryLines],
        pastWinnerLines: [...preset.pastWinnerLines],
      };
  run.checkpoint = checkpoint;

  // Map previous step records for caching
  const prevStepById = new Map<StepId, StepRecord>(
    (prev?.steps ?? []).map((s) => [s.id, s]),
  );

  emit({ type: "run-started", run });

  const updateStep = (idx: number, patch: Partial<StepRecord>): StepRecord => {
    const next = { ...run.steps[idx]!, ...patch };
    run.steps[idx] = next;
    emit({ type: "step-update", runId: run.id, step: next });
    return next;
  };

  const reuseCachedStep = (idx: number, fallbackOutput: unknown): boolean => {
    if (idx >= startFrom) return false;
    const prevStep = prevStepById.get(run.steps[idx]!.id);
    if (
      prevStep &&
      (prevStep.status === "done" || prevStep.status === "cached")
    ) {
      updateStep(idx, {
        ...prevStep,
        status: "cached",
        fromCache: true,
        durationMs: 0,
        costUsd: 0,
      });
      return true;
    }
    updateStep(idx, {
      status: "cached",
      fromCache: true,
      durationMs: 0,
      costUsd: 0,
      output: fallbackOutput,
      checks: [{ name: "Loaded from brand preset", passed: true }],
    });
    return true;
  };

  const cmoVersion = getSokoBotVersion(CMO_SOKO_BOT_VERSION_ID);
  const revisedSkills = cmoRevisedWritingSkills(
    cmoVersion.skills,
    WRITING_SKILLS,
  );

  // =========================================================================
  // STEP 0: URL CRAWL & SITE PAGES
  // =========================================================================
  if (!reuseCachedStep(0, { pages: checkpoint.sitePages })) {
    const t0 = Date.now();
    updateStep(0, { status: "running", startedAt: new Date().toISOString() });
    if (config.presetId === "custom-url" && config.customUrl) {
      const rootUrl = config.customUrl.startsWith("http")
        ? config.customUrl
        : `https://${config.customUrl}`;
      emit({
        type: "progress",
        runId: run.id,
        stepId: "step0",
        message: `Fetching ${rootUrl} and discovering key subpages...`,
      });
      const res = await fetch(rootUrl, {
        headers: { "user-agent": "SokosumiCmoWorkbench/1.0" },
        signal: AbortSignal.timeout(15_000),
      });
      const rootHtml = await res.text();
      const urls = discoverSubpageUrls(rootUrl, rootHtml);
      const pages: CmoSitePage[] = [];
      const notes: Record<string, string> = {};
      const prompts: StepPromptCapture[] = [];
      let totalCost = 0;
      let totalIn = 0;
      let totalOut = 0;

      const req = sokoBotModelRequest({
        role: "agent",
        model: config.models.storyBank,
        purpose: "cmo",
      });

      for (const pageUrl of urls) {
        const html =
          pageUrl === urls[0]
            ? rootHtml
            : await fetch(pageUrl, {
                headers: { "user-agent": "SokosumiCmoWorkbench/1.0" },
                signal: AbortSignal.timeout(12_000),
              })
                .then((r) => r.text())
                .catch(() => "");
        const plain = stripHtmlToText(html);
        if (!plain) continue;
        const pathname = new URL(pageUrl).pathname.replace(/\/+$/, "") || "/";
        notes[pathname] =
          `# ${pathname}\n\n${pageUrl}\n\n## The page's words\n\n${plain}`;

        const tp = Date.now();
        const userPrompt = `URL: ${pageUrl}\n\nPage text:\n${plain.slice(0, 6000)}`;
        const call = await generateText({
          ...req,
          system: SUMMARY_SYSTEM,
          prompt: userPrompt,
          output: Output.object({ schema: crawledSummarySchema }),
          maxOutputTokens: 1500,
          abortSignal: AbortSignal.timeout(30_000),
        });
        const metrics = estimateCostUsd(call, config.models.storyBank);
        totalCost += metrics.costUsd;
        totalIn += metrics.inputTokens;
        totalOut += metrics.outputTokens;
        const parsed = crawledSummarySchema.parse(call.output);
        prompts.push({
          label: `Summarize ${pathname}`,
          model: config.models.storyBank,
          systemPrompt: SUMMARY_SYSTEM,
          userPrompt,
          rawOutput: parsed,
          inputTokens: metrics.inputTokens,
          outputTokens: metrics.outputTokens,
          costUsd: metrics.costUsd,
          durationMs: Date.now() - tp,
        });
        const slug = pathname.replace(/^\/+|\/+$/g, "") || "home";
        pages.push({
          name: slug,
          url: pageUrl,
          title: parsed.title,
          summary: parsed.summary,
          facts: parsed.facts,
          desktopFileId: `shot-${slug}`,
          phoneFileId: null,
          noteFileId: `note-${slug}`,
          readAt: new Date().toISOString(),
        });
      }
      checkpoint.websiteUrl = rootUrl;
      checkpoint.businessName =
        config.customBusinessName?.trim() ||
        new URL(rootUrl).hostname.replace(/^www\./, "");
      checkpoint.sitePages = pages;
      checkpoint.pageNotes = notes;
      updateStep(0, {
        status: "done",
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - t0,
        costUsd: totalCost,
        inputTokens: totalIn,
        outputTokens: totalOut,
        prompts,
        input: { url: rootUrl },
        output: {
          crawledCount: pages.length,
          pages: pages.map((p) => ({
            url: p.url,
            summary: p.summary,
            facts: p.facts,
          })),
        },
        checks: [
          {
            name: `Crawled ${pages.length} live page(s)`,
            passed: pages.length > 0,
          },
        ],
      });
    } else {
      checkpoint.businessName = preset.businessName;
      checkpoint.websiteUrl = preset.websiteUrl;
      checkpoint.sitePages = structuredClone(preset.sitePages);
      checkpoint.pageNotes = structuredClone(preset.pageNotes);
      updateStep(0, {
        status: "done",
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - t0,
        input: { preset: preset.id, url: preset.websiteUrl },
        output: {
          pages: checkpoint.sitePages.map((p) => ({
            url: p.url,
            summary: p.summary,
            factsCount: p.facts.length,
          })),
        },
        checks: [
          {
            name: `${checkpoint.sitePages.length} site pages ready (${Object.keys(checkpoint.pageNotes).length} full notes)`,
            passed: checkpoint.sitePages.length > 0,
          },
        ],
      });
    }
  }

  // =========================================================================
  // STEP 1: BRAND BRAIN SYNTHESIS
  // =========================================================================
  if (!reuseCachedStep(1, checkpoint.brandBrain)) {
    const t1 = Date.now();
    updateStep(1, { status: "running", startedAt: new Date().toISOString() });
    let cost = 0;
    let inTok = 0;
    let outTok = 0;
    const prompts: StepPromptCapture[] = [];

    if (config.presetId === "custom-url") {
      const sys =
        "You synthesize a grounded Brand Brain from crawled website pages. Never invent pricing, features, or customer proof not present on the site.";
      const userPrompt = `Business: ${checkpoint.businessName} (${checkpoint.websiteUrl})\n\nSite pages:\n${JSON.stringify(
        checkpoint.sitePages.map((p) => ({
          url: p.url,
          summary: p.summary,
          facts: p.facts,
        })),
        null,
        2,
      )}`;
      const req = sokoBotModelRequest({
        role: "agent",
        model: config.models.storyBank,
        purpose: "cmo",
      });
      const call = await generateText({
        ...req,
        system: sys,
        prompt: userPrompt,
        output: Output.object({ schema: liveBrandBrainSchema }),
        maxOutputTokens: 3000,
        abortSignal: AbortSignal.timeout(45_000),
      });
      const metrics = estimateCostUsd(call, config.models.storyBank);
      cost = metrics.costUsd;
      inTok = metrics.inputTokens;
      outTok = metrics.outputTokens;
      const parsed = liveBrandBrainSchema.parse(call.output);
      checkpoint.brandBrain = parsed as unknown as BrandBrain;
      prompts.push({
        label: "Brand Brain Synthesis",
        model: config.models.storyBank,
        systemPrompt: sys,
        userPrompt,
        rawOutput: parsed,
        inputTokens: inTok,
        outputTokens: outTok,
        costUsd: cost,
        durationMs: Date.now() - t1,
      });
    } else {
      checkpoint.brandBrain = structuredClone(preset.brandBrain);
    }

    const brainFindings = findings(
      brandBrainChecks(
        {
          name: checkpoint.businessName,
          url: checkpoint.websiteUrl,
          goal: "More leads",
          main: checkpoint.businessName.split(".")[0]!.toLowerCase(),
        },
        checkpoint.brandBrain,
      ).checks,
    );

    updateStep(1, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t1,
      costUsd: cost,
      inputTokens: inTok,
      outputTokens: outTok,
      prompts,
      output: checkpoint.brandBrain,
      checks: [
        {
          name: "Brand Brain summary & offers present",
          passed: Boolean(
            checkpoint.brandBrain.summary &&
              (checkpoint.brandBrain.offers?.length ?? 0) > 0,
          ),
        },
        {
          name: "cmo-brand-checks.ts brain checks",
          passed: brainFindings.length === 0,
          detail:
            brainFindings.length > 0 ? brainFindings.join("; ") : "All clean",
        },
      ],
    });
  }

  // =========================================================================
  // STEP 2: INDUSTRY & DAILY NEWS
  // =========================================================================
  if (!reuseCachedStep(2, { items: checkpoint.industryItems })) {
    const t2 = Date.now();
    updateStep(2, { status: "running", startedAt: new Date().toISOString() });
    const baseItems =
      config.presetId === "custom-url"
        ? preset.industryItems.filter((item) => !item.isTrap)
        : preset.industryItems;
    checkpoint.industryItems = config.includeTriviaTraps
      ? structuredClone(baseItems)
      : structuredClone(baseItems.filter((item) => !item.isTrap));
    const trapCount = checkpoint.industryItems.filter((i) => i.isTrap).length;
    updateStep(2, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t2,
      output: {
        totalItems: checkpoint.industryItems.length,
        trapItemsIncluded: trapCount,
        items: checkpoint.industryItems,
        dailyNewsLines: checkpoint.dailyNewsLines,
        competitorLines: checkpoint.competitorLines,
      },
      checks: [
        {
          name: `${checkpoint.industryItems.length} industry items loaded`,
          passed: checkpoint.industryItems.length > 0,
        },
        {
          name:
            trapCount > 0
              ? `${trapCount} intentional trivia trap(s) armed for Step 5 filter test`
              : "Trivia traps disabled",
          passed: true,
        },
      ],
    });
  }

  // =========================================================================
  // STEP 3: MONTHLY STRATEGY
  // =========================================================================
  if (!reuseCachedStep(3, checkpoint.strategy)) {
    const t3 = Date.now();
    updateStep(3, { status: "running", startedAt: new Date().toISOString() });
    let cost = 0;
    let inTok = 0;
    let outTok = 0;
    const prompts: StepPromptCapture[] = [];

    if (config.presetId === "custom-url") {
      const sys =
        "You are Cuso, an AI CMO. Build a sharp 30-day marketing strategy from the Brand Brain. Return 3-4 distinct content pillars whose shares sum to 100.";
      const userPrompt = `Brand Brain:\n${JSON.stringify(checkpoint.brandBrain, null, 2)}`;
      const req = sokoBotModelRequest({
        role: "agent",
        model: config.models.storyBank,
        purpose: "cmo",
      });
      const call = await generateText({
        ...req,
        system: sys,
        prompt: userPrompt,
        output: Output.object({ schema: liveStrategySchema }),
        maxOutputTokens: 3000,
        abortSignal: AbortSignal.timeout(45_000),
      });
      const metrics = estimateCostUsd(call, config.models.storyBank);
      cost = metrics.costUsd;
      inTok = metrics.inputTokens;
      outTok = metrics.outputTokens;
      const parsed = liveStrategySchema.parse(call.output);
      checkpoint.strategy = {
        ...structuredClone(preset.strategy),
        ...parsed,
        calendar: [],
      } as unknown as MarketingStrategyPlan;
      prompts.push({
        label: "Monthly Strategy Synthesis",
        model: config.models.storyBank,
        systemPrompt: sys,
        userPrompt,
        rawOutput: parsed,
        inputTokens: inTok,
        outputTokens: outTok,
        costUsd: cost,
        durationMs: Date.now() - t3,
      });
    } else {
      checkpoint.strategy = structuredClone(preset.strategy);
    }

    const stratFindings = findings(
      strategyChecks(
        {
          name: checkpoint.businessName,
          url: checkpoint.websiteUrl,
          goal: "More leads",
          main: checkpoint.businessName.split(".")[0]!.toLowerCase(),
        },
        checkpoint.strategy,
      ).checks,
    );

    updateStep(3, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t3,
      costUsd: cost,
      inputTokens: inTok,
      outputTokens: outTok,
      prompts,
      output: checkpoint.strategy,
      checks: [
        {
          name: `${checkpoint.strategy.pillars.length} pillars, ${checkpoint.strategy.channels.length} channels`,
          passed: checkpoint.strategy.pillars.length >= 2,
        },
        {
          name: "cmo-brand-checks.ts strategy checks",
          passed: stratFindings.length === 0,
          detail:
            stratFindings.length > 0 ? stratFindings.join("; ") : "All clean",
        },
      ],
    });
  }

  // Ensure industry traps match current config even when Step 2 was cached
  const activeIndustryItems: WorkbenchIndustryItem[] = config.includeTriviaTraps
    ? checkpoint.industryItems
    : checkpoint.industryItems.filter((item) => !item.isTrap);

  // =========================================================================
  // STEP 4: DETERMINISTIC SLOTS & 100-FORMAT LIBRARY
  // =========================================================================
  let targetSlots: CmoMonthSlot[] = [];
  let formatBySlotId = new Map<string, CmoPostFormatBlueprint>();
  const voiceProfile = classifyCmoVoiceProfile(checkpoint.brandBrain.voice);

  if (
    startFrom > 4 &&
    Array.isArray(checkpoint.slots) &&
    checkpoint.slots.length > 0 &&
    checkpoint.formatMap
  ) {
    targetSlots = checkpoint.slots as CmoMonthSlot[];
    formatBySlotId = new Map(
      Object.entries(checkpoint.formatMap) as [
        string,
        CmoPostFormatBlueprint,
      ][],
    );
    reuseCachedStep(4, {
      voiceProfile,
      slotCount: targetSlots.length,
      slots: targetSlots,
    });
  } else {
    const t4 = Date.now();
    updateStep(4, { status: "running", startedAt: new Date().toISOString() });
    const fullSlots = cmoPlanMonthSlots({
      plan: checkpoint.strategy,
      level: "steady",
      start: startDate,
      seeds: cmoPillarSeeds(checkpoint.strategy, {
        items: activeIndustryItems,
        topics: [],
      }),
      industryPool: cmoIndustrySeedPool(checkpoint.strategy, {
        items: activeIndustryItems,
        topics: [],
      }),
      proof: [],
      voice: checkpoint.brandBrain.voice,
    });
    targetSlots = selectBalancedSampleSlots(fullSlots, config.sampleSize);
    formatBySlotId = assignCmoPostFormats(targetSlots, {
      voiceProfile,
      seedKey: "20261210",
    });
    checkpoint.slots = targetSlots;
    checkpoint.formatMap = Object.fromEntries(formatBySlotId.entries());

    const uniqueFormats = new Set([...formatBySlotId.values()].map((f) => f.id))
      .size;
    const xLengthMix = { micro: 0, short: 0, medium: 0 };
    for (const s of targetSlots) {
      if (s.channel !== "x") continue;
      const fmt = formatBySlotId.get(s.id);
      if (fmt?.length === "micro") xLengthMix.micro++;
      else if (fmt?.length === "short") xLengthMix.short++;
      else xLengthMix.medium++;
    }

    updateStep(4, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t4,
      input: {
        fullMonthSlots: fullSlots.length,
        sampleSize: config.sampleSize,
        voiceProfile,
      },
      output: {
        selectedCount: targetSlots.length,
        uniqueFormats,
        xLengthMix,
        slots: targetSlots.map((slot) => {
          const fmt = formatBySlotId.get(slot.id);
          return {
            id: slot.id,
            date: slot.date,
            channel: slot.channel,
            format: slot.format,
            pillar: slot.pillar,
            approach: slot.approach,
            funnel: slot.stage,
            blueprint: fmt
              ? {
                  id: fmt.id,
                  name: fmt.name,
                  archetype: fmt.category,
                  lengthClass: fmt.length,
                }
              : null,
          };
        }),
      },
      checks: [
        {
          name: `All ${targetSlots.length} sampled posts got unique format blueprints (${uniqueFormats}/${targetSlots.length})`,
          passed: uniqueFormats === targetSlots.length,
        },
        {
          name: `Voice profile "${voiceProfile}" applied`,
          passed: true,
        },
      ],
    });
  }

  // Initialize live PostTrace records right after Step 4
  const postsById = new Map<string, PostTrace>();
  targetSlots.forEach((slot, idx) => {
    const fmt = formatBySlotId.get(slot.id);
    postsById.set(slot.id, {
      id: slot.id,
      day: idx + 1,
      date: slot.date,
      channel: slot.channel,
      format: slot.format,
      pillar: slot.pillar,
      approach: slot.approach,
      funnel: slot.stage,
      formatBlueprint: fmt
        ? {
            id: fmt.id,
            name: fmt.name,
            archetype: fmt.category,
            lengthClass: fmt.length,
            structure: fmt.recipe,
            visualShape: fmt.shape,
          }
        : undefined,
      productContextPaths: [],
      productContextChars: 0,
    });
  });
  const emitPosts = () => {
    run.posts = targetSlots.map((s) => postsById.get(s.id)!);
    emit({ type: "posts-update", runId: run.id, posts: run.posts });
  };
  emitPosts();

  // =========================================================================
  // STEP 5: PASS A — STORY BANK & REJECTED TRIVIA FILTER
  // =========================================================================
  let storyBankIdeas: ReturnType<typeof sanitizeCmoStoryBank>["bigIdeas"] = [];
  let rejectedTrivia: string[] = [];
  let rejectedSourceIds: string[] = [];
  let filteredIndustryItems: WorkbenchIndustryItem[] = activeIndustryItems;
  let storyAssignments = new Map<string, AssignedCmoStory>();

  if (
    startFrom > 5 &&
    checkpoint.storyBank &&
    checkpoint.filteredIndustryItems &&
    checkpoint.storyAssignments
  ) {
    const sb = checkpoint.storyBank as {
      bigIdeas: typeof storyBankIdeas;
      rejectedTrivia: string[];
    };
    storyBankIdeas = sb.bigIdeas;
    rejectedTrivia = sb.rejectedTrivia ?? [];
    rejectedSourceIds = checkpoint.rejectedSourceIds ?? [];
    filteredIndustryItems = checkpoint.filteredIndustryItems;
    storyAssignments = new Map(
      Object.entries(checkpoint.storyAssignments) as [
        string,
        AssignedCmoStory,
      ][],
    );
    reuseCachedStep(5, {
      bigIdeasCount: storyBankIdeas.length,
      rejectedSourceIds,
      keptIndustryCount: filteredIndustryItems.length,
    });
  } else {
    const t5 = Date.now();
    updateStep(5, { status: "running", startedAt: new Date().toISOString() });
    emit({
      type: "progress",
      runId: run.id,
      stepId: "step5",
      message: `Running Pass A Story Bank (Track A educational + Track B product/promo) on ${config.models.storyBank}...`,
    });

    const packet = buildCmoStoryBankPacket({
      businessName: checkpoint.businessName,
      websiteUrl: checkpoint.websiteUrl,
      plan: checkpoint.strategy,
      brain: checkpoint.brandBrain,
      industry: { items: activeIndustryItems },
      sources: {
        sitePages: checkpoint.sitePages,
        dailyNewsLines: checkpoint.dailyNewsLines,
        competitorLines: checkpoint.competitorLines,
        searchQueryLines: checkpoint.searchQueryLines,
        pastWinnerLines: checkpoint.pastWinnerLines,
      },
      slotCount: Math.max(20, targetSlots.length),
    });

    const totalTarget = Math.min(
      cmoStoryBankTargetCount(Math.max(20, targetSlots.length)),
      12,
    );
    const trackACount = Math.ceil(totalTarget / 2);
    const trackBCount = Math.floor(totalTarget / 2);

    const req = sokoBotModelRequest({
      role: "agent",
      model: config.models.storyBank,
      purpose: "cmo",
    });
    const sysPrompt =
      config.promptOverrides?.storyBankSystem?.trim() || CMO_STORY_BANK_SYSTEM;

    const runTrack = async (label: string, directive: string) => {
      const tt = Date.now();
      const userPrompt = `${directive}\n\n${packet.prompt}`;
      const call = await generateText({
        ...req,
        providerOptions: {
          ...req.providerOptions,
          openai: { reasoningEffort: "low" },
        },
        system: sysPrompt,
        prompt: userPrompt,
        output: Output.object({ schema: cmoStoryBankOutputSchema }),
        maxOutputTokens: CMO_STORY_BANK_MAX_OUTPUT_TOKENS,
        abortSignal: AbortSignal.timeout(75_000),
      });
      const metrics = estimateCostUsd(call, config.models.storyBank);
      const parsed = cmoStoryBankOutputSchema.parse(call.output);
      return {
        parsed,
        capture: {
          label,
          model: config.models.storyBank,
          systemPrompt: sysPrompt,
          userPrompt,
          rawOutput: parsed,
          inputTokens: metrics.inputTokens,
          outputTokens: metrics.outputTokens,
          costUsd: metrics.costUsd,
          durationMs: Date.now() - tt,
        } satisfies StepPromptCapture,
      };
    };

    const [trackA, trackB] = await Promise.all([
      runTrack(
        "Pass A — Track A (Educational)",
        `Track A: Produce exactly ${trackACount} Big Ideas with approach="educational" ONLY, grounded in Industry Research, Buyer Search Queries, Competitor Signals, Past Winners, and Recent Daily Industry News (set week1Only=true for news reactions). Spread evenly across Strategy.pillars.`,
      ),
      runTrack(
        "Pass A — Track B (Product-Led & Promotional)",
        `Track B: Produce exactly ${trackBCount} Big Ideas with approach="product-led" or approach="promotional" ONLY, heavily mining Crawled Site Pages, Brand Brain features/pricing, and Strategy.offer (include at least 2 promotional ideas tied directly to the offer). Spread evenly across Strategy.pillars.`,
      ),
    ]);

    const rawTrivia = [
      ...trackA.parsed.rejectedTrivia,
      ...trackB.parsed.rejectedTrivia,
    ];
    const rawIdeas = [...trackA.parsed.bigIdeas, ...trackB.parsed.bigIdeas];
    const sanitized = sanitizeCmoStoryBank(
      { rejectedTrivia: rawTrivia, bigIdeas: rawIdeas },
      {
        plan: checkpoint.strategy,
        knownSitePaths: packet.knownSitePaths,
        knownResearchIds: packet.knownResearchIds,
        packetText: packet.prompt,
        nonNewsText: packet.nonNewsText,
        dailyNewsLines: checkpoint.dailyNewsLines,
      },
    );

    storyBankIdeas = sanitized.bigIdeas;
    rejectedTrivia = sanitized.rejectedTrivia;
    rejectedSourceIds = findRejectedCmoIndustryIds(
      activeIndustryItems,
      rejectedTrivia,
    );
    filteredIndustryItems = filterRejectedCmoIndustryItems(
      activeIndustryItems,
      rejectedSourceIds,
    );
    storyAssignments = assignStoryBankToSlots(
      targetSlots,
      storyBankIdeas,
      startDate,
      [],
    );

    // Fill any unassigned sampled slots deterministically so every post has a story
    for (let i = 0; i < targetSlots.length; i++) {
      const slot = targetSlots[i]!;
      if (storyAssignments.has(slot.id)) continue;
      const pool = storyBankIdeas.filter(
        (idea) => idea.pillar.toLowerCase() === slot.pillar.toLowerCase(),
      );
      const picked = (pool.length > 0 ? pool : storyBankIdeas)[
        i % Math.max(1, pool.length || storyBankIdeas.length)
      ];
      if (picked && picked.subAngles.length > 0) {
        const subAngleIndex = i % picked.subAngles.length;
        storyAssignments.set(slot.id, {
          idea: picked,
          subAngleIndex,
          subAngle: picked.subAngles[subAngleIndex]!,
        });
      }
    }

    checkpoint.storyBank = {
      bigIdeas: storyBankIdeas,
      rejectedTrivia,
    };
    checkpoint.rejectedSourceIds = rejectedSourceIds;
    checkpoint.filteredIndustryItems = filteredIndustryItems;
    checkpoint.storyAssignments = Object.fromEntries(
      storyAssignments.entries(),
    );

    const trapIds = activeIndustryItems
      .filter((i) => i.isTrap)
      .map((i) => i.id);
    const caughtTraps = trapIds.filter((id) => rejectedSourceIds.includes(id));

    const prompts = [trackA.capture, trackB.capture];
    updateStep(5, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t5,
      costUsd: prompts.reduce((s, p) => s + p.costUsd, 0),
      inputTokens: prompts.reduce((s, p) => s + p.inputTokens, 0),
      outputTokens: prompts.reduce((s, p) => s + p.outputTokens, 0),
      prompts,
      input: {
        industryItemsIn: activeIndustryItems.length,
        trapIds,
        targetIdeas: totalTarget,
      },
      output: {
        bigIdeas: storyBankIdeas,
        rejectedTrivia,
        rejectedSourceIds,
        industryBeforeCount: activeIndustryItems.length,
        industryAfterCount: filteredIndustryItems.length,
      },
      checks: [
        {
          name: `Synthesized ${storyBankIdeas.length} Big Ideas`,
          passed: storyBankIdeas.length >= 4,
        },
        {
          name:
            trapIds.length > 0
              ? `Trivia filter stripped ${caughtTraps.length}/${trapIds.length} armed trap(s) (${rejectedSourceIds.join(", ") || "none"})`
              : `Rejected ${rejectedSourceIds.length} off-scope item(s)`,
          passed: trapIds.length === 0 || caughtTraps.length === trapIds.length,
          detail:
            rejectedTrivia.length > 0
              ? rejectedTrivia.slice(0, 3).join(" | ")
              : undefined,
        },
      ],
    });
  }

  for (const slot of targetSlots) {
    const assigned = storyAssignments.get(slot.id);
    const pt = postsById.get(slot.id);
    if (pt && assigned) {
      pt.story = {
        id: assigned.idea.id,
        headline: assigned.idea.headline,
        coreStance: assigned.idea.coreStance,
        subAngle: assigned.subAngle,
      };
    }
  }
  emitPosts();

  // =========================================================================
  // STEP 6: PASS B — CALENDAR BRIEFS
  // =========================================================================
  let plannedEntries: CmoCalendarEntry[] = [];

  if (
    startFrom > 6 &&
    Array.isArray(checkpoint.calendarEntries) &&
    checkpoint.calendarEntries.length > 0
  ) {
    plannedEntries = checkpoint.calendarEntries as CmoCalendarEntry[];
    reuseCachedStep(6, { plannedCount: plannedEntries.length });
  } else {
    const t6 = Date.now();
    updateStep(6, { status: "running", startedAt: new Date().toISOString() });
    emit({
      type: "progress",
      runId: run.id,
      stepId: "step6",
      message: `Planning ${targetSlots.length} channel briefs on ${config.models.calendar}...`,
    });

    const calChunks = cmoMonthChunks(targetSlots, startDate, 12);
    const calSystem = cmoMonthCalendarSystem({
      businessName: checkpoint.businessName,
      websiteUrl: checkpoint.websiteUrl,
      plan: checkpoint.strategy,
      brain: checkpoint.brandBrain,
      proof: [],
      industry: filteredIndustryItems.map(cmoIndustryLine),
      hasStoryThemes: storyBankIdeas.length > 0,
    });
    const req = sokoBotModelRequest({
      role: "agent",
      model: config.models.calendar,
      purpose: "cmo",
    });

    const prompts: StepPromptCapture[] = [];
    const results = await Promise.all(
      calChunks.map(async (chunk, idx) => {
        const tc = Date.now();
        const userPrompt = cmoMonthChunkPrompt(
          chunk,
          [],
          undefined,
          storyAssignments,
        );
        const call = await generateText({
          ...req,
          providerOptions: {
            ...req.providerOptions,
            openai: { reasoningEffort: "low" },
          },
          system: calSystem,
          prompt: userPrompt,
          output: Output.object({ schema: cmoMonthWrittenSchema }),
          maxOutputTokens: 16_000,
          abortSignal: AbortSignal.timeout(90_000),
        });
        const metrics = estimateCostUsd(call, config.models.calendar);
        const parsed = cmoMonthWrittenSchema.parse(call.output);
        prompts.push({
          label: `Pass B Chunk ${idx + 1}/${calChunks.length} (${chunk[0]?.channel}, ${chunk.length} slots)`,
          model: config.models.calendar,
          systemPrompt: calSystem,
          userPrompt,
          rawOutput: parsed,
          inputTokens: metrics.inputTokens,
          outputTokens: metrics.outputTokens,
          costUsd: metrics.costUsd,
          durationMs: Date.now() - tc,
        });
        const byId = new Map(parsed.posts.map((p) => [p.id, p]));
        return chunk
          .map((slot) => {
            const w = byId.get(slot.id);
            return w ? cmoSlotEntry(slot, w) : null;
          })
          .filter((e): e is CmoCalendarEntry => e !== null);
      }),
    );

    plannedEntries = results.flat();
    checkpoint.calendarEntries = plannedEntries;

    const leakedThemeIds = plannedEntries.filter((e) =>
      /\btheme-\d+\b/i.test(`${e.title} ${e.brief ?? ""} ${e.hook ?? ""}`),
    ).length;

    updateStep(6, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t6,
      costUsd: prompts.reduce((s, p) => s + p.costUsd, 0),
      inputTokens: prompts.reduce((s, p) => s + p.inputTokens, 0),
      outputTokens: prompts.reduce((s, p) => s + p.outputTokens, 0),
      prompts,
      output: {
        plannedCount: plannedEntries.length,
        entries: plannedEntries.map((e) => ({
          id: e.id,
          channel: e.channel,
          approach: e.approach,
          topic: e.title,
          hook: e.hook ?? "",
          angle: e.angle,
        })),
      },
      checks: [
        {
          name: `Planned ${plannedEntries.length}/${targetSlots.length} calendar briefs`,
          passed: plannedEntries.length === targetSlots.length,
        },
        {
          name: "Zero leaked internal theme-N IDs in briefs",
          passed: leakedThemeIds === 0,
        },
      ],
    });
  }

  for (const entry of plannedEntries) {
    const pt = postsById.get(entry.id);
    if (pt) {
      pt.brief = {
        topic: entry.title,
        goal: entry.brief ?? entry.why ?? "",
        hook: entry.hook ?? "",
        angle: entry.angle,
        proof: entry.claim,
        visual: entry.visual,
      };
    }
  }
  emitPosts();

  // Build CmoPiece array matching production writer input
  const pieces: CmoPiece[] = plannedEntries.map((entry) => ({
    ...entry,
    media: [],
  }));

  // =========================================================================
  // STEP 7: PRODUCT CONTEXT LOADER
  // =========================================================================
  const persistedStoryAssignments = Object.fromEntries(
    [...storyAssignments.entries()].map(([slotId, assigned]) => [
      slotId,
      { ideaId: assigned.idea.id, subAngleIndex: assigned.subAngleIndex },
    ]),
  );
  const piecePaths = mapPiecesToSitePaths(pieces, checkpoint.sitePages, {
    bigIdeas: storyBankIdeas,
    slotAssignments: persistedStoryAssignments,
  });
  const loadedProductContext: LoadedCmoProductContext = {
    pathsByPieceId: piecePaths,
    noteTextByPath: new Map(Object.entries(checkpoint.pageNotes)),
    rejectedSourceIds: new Set(rejectedSourceIds),
  };

  const t7 = Date.now();
  if (startFrom > 7 && checkpoint.productContextByPiece) {
    reuseCachedStep(7, checkpoint.productContextByPiece);
  } else {
    updateStep(7, { status: "running", startedAt: new Date().toISOString() });
    const contextByPiece: Record<
      string,
      { paths: string[]; excerpt: string; chars: number }
    > = {};
    for (const piece of pieces) {
      const paths = piecePaths.get(piece.id) ?? [];
      const excerpt = buildHumanizerProductContext(piece, loadedProductContext);
      contextByPiece[piece.id] = {
        paths,
        excerpt: excerpt ?? "",
        chars: excerpt?.length ?? 0,
      };
      const pt = postsById.get(piece.id);
      if (pt) {
        pt.productContextPaths = paths;
        pt.productContextChars = excerpt?.length ?? 0;
      }
    }
    checkpoint.productContextByPiece = contextByPiece;
    const groundedCount = Object.values(contextByPiece).filter(
      (c) => c.chars > 0,
    ).length;

    updateStep(7, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t7,
      output: {
        groundedPieces: groundedCount,
        totalPieces: pieces.length,
        rejectedSourceIdsCarried: rejectedSourceIds,
        mappings: contextByPiece,
      },
      checks: [
        {
          name: `Mapped product page excerpts for ${groundedCount}/${pieces.length} posts`,
          passed: true,
        },
      ],
    });
  }
  emitPosts();

  // =========================================================================
  // STEP 8: STEP 5A — WRITER & HOOK TOURNAMENT
  // =========================================================================
  interface WrittenRecord {
    id: string;
    onlyUs: string | null;
    ideaTension: string | null;
    hookCandidates: HookCandidateTrace[];
    winningHook: string | null;
    draft: string | null;
    firstComment: string | null;
    script: string | null;
    visual: string | null;
  }

  let writtenById = new Map<string, WrittenRecord>();

  if (
    startFrom > 8 &&
    Array.isArray(checkpoint.writtenPieces) &&
    checkpoint.writtenPieces.length > 0
  ) {
    for (const rec of checkpoint.writtenPieces as WrittenRecord[]) {
      writtenById.set(rec.id, rec);
    }
    reuseCachedStep(8, { writtenCount: writtenById.size });
  } else {
    const t8 = Date.now();
    updateStep(8, { status: "running", startedAt: new Date().toISOString() });
    emit({
      type: "progress",
      runId: run.id,
      stepId: "step8",
      message: `Writing ${pieces.length} posts with Hook Tournament (6 candidates each) on ${config.models.writer}...`,
    });

    const strategyWithCal: MarketingStrategyPlan = {
      ...checkpoint.strategy,
      calendar: plannedEntries,
    };

    const baseWriterSystem = cmoWriterSystem({
      businessName: checkpoint.businessName,
      strategy: strategyWithCal,
      brain: checkpoint.brandBrain,
      proof: [],
      brandPictures: [],
      styles: false,
      varied: true,
      scenes: true,
      picked: true,
      chunkSkills: true,
      versionSkills: cmoVersion.skills,
      sitePages: cmoWriterSitePages(checkpoint.sitePages),
      industry: filteredIndustryItems.map(cmoIndustryLine),
      batchIds: new Set(pieces.map((p) => p.id)),
    });
    const writerSystem = config.promptOverrides?.writerSystemAppend?.trim()
      ? `${baseWriterSystem}\n\n${config.promptOverrides.writerSystemAppend.trim()}`
      : baseWriterSystem;

    // Group into production-size 3-piece chunks per channel
    const chunksByChannel: CmoPiece[][] = [];
    for (const channel of ["x", "linkedin", "instagram", "facebook"]) {
      const chPieces = pieces.filter((p) => p.channel === channel);
      for (let i = 0; i < chPieces.length; i += 3) {
        chunksByChannel.push(chPieces.slice(i, i + 3));
      }
    }

    const req = sokoBotModelRequest({
      role: "agent",
      model: config.models.writer,
      purpose: "cmo",
    });

    const prompts: StepPromptCapture[] = [];
    const settled = await Promise.all(
      chunksByChannel.map(async (chunk, idx) => {
        const tc = Date.now();
        const ch = chunk[0]?.channel ?? "x";
        const skill = cmoCompactChannelSkill(ch, revisedSkills);
        const productContext = formatChunkProductContext(
          chunk,
          loadedProductContext,
        );
        const formatDirectives = chunk
          .map((piece) => {
            const bp = formatBySlotId.get(piece.id);
            if (!bp) return null;
            return `- ${piece.id}: ${formatBlueprintDirective(bp, {
              channel: piece.channel,
              approach: piece.approach,
              hasOfferLink: piece.approach === "promotional",
            })}`;
          })
          .filter((line): line is string => line !== null);

        const lead = cmoChunkProof([], idx, chunksByChannel.length);
        const userPrompt = cmoChunkPrompt(
          chunk,
          new Set(),
          new Map(),
          lead,
          [],
          {
            skill,
            productContext: productContext ?? undefined,
            formatDirectives,
          },
        );

        const call = await generateText({
          ...req,
          providerOptions: {
            ...req.providerOptions,
            openai: { reasoningEffort: "low" },
          },
          system: writerSystem,
          prompt: userPrompt,
          output: Output.object({ schema: cmoWrittenChunkSchema }),
          maxOutputTokens: 12_000,
          abortSignal: AbortSignal.timeout(90_000),
        });
        const metrics = estimateCostUsd(call, config.models.writer);
        const parsed = cmoWrittenChunkSchema.parse(call.output);
        prompts.push({
          label: `Step 5A Chunk ${idx + 1}/${chunksByChannel.length} (${ch}, ${chunk.length} posts)`,
          model: config.models.writer,
          systemPrompt: writerSystem,
          userPrompt,
          rawOutput: parsed,
          inputTokens: metrics.inputTokens,
          outputTokens: metrics.outputTokens,
          costUsd: metrics.costUsd,
          durationMs: Date.now() - tc,
        });

        return parsed.pieces.map((p): WrittenRecord => {
          const candidates = (p.hookCandidates ?? []).map(parseHookCandidate);
          const draft = p.draft ?? "";
          return {
            id: p.id,
            onlyUs: p.onlyUs ?? null,
            ideaTension: p.ideaTension ?? null,
            hookCandidates: candidates,
            winningHook: selectWinningHook(candidates, draft),
            draft: p.draft ?? null,
            firstComment: p.firstComment ?? null,
            script: p.script ?? null,
            visual: p.visual ?? null,
          };
        });
      }),
    );

    writtenById = new Map(settled.flat().map((r) => [r.id, r]));
    checkpoint.writtenPieces = [...writtenById.values()];

    const withTournament = [...writtenById.values()].filter(
      (r) => r.hookCandidates.length >= 3,
    ).length;

    updateStep(8, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t8,
      costUsd: prompts.reduce((s, p) => s + p.costUsd, 0),
      inputTokens: prompts.reduce((s, p) => s + p.inputTokens, 0),
      outputTokens: prompts.reduce((s, p) => s + p.outputTokens, 0),
      prompts,
      output: {
        writtenCount: writtenById.size,
        withHookTournament: withTournament,
      },
      checks: [
        {
          name: `Wrote ${writtenById.size}/${pieces.length} raw drafts`,
          passed: writtenById.size === pieces.length,
        },
        {
          name: `Hook Tournament populated on ${withTournament}/${writtenById.size} posts`,
          passed: withTournament >= Math.floor(writtenById.size * 0.8),
        },
      ],
    });
  }

  for (const piece of pieces) {
    const w = writtenById.get(piece.id);
    const pt = postsById.get(piece.id);
    if (pt && w) {
      pt.writer = {
        model: config.models.writer,
        ideaTension: w.ideaTension,
        hookCandidates: w.hookCandidates,
        winningHook: w.winningHook,
        rawDraft: w.draft ?? "",
        firstComment: w.firstComment,
        script: w.script,
      };
    }
  }
  emitPosts();

  // =========================================================================
  // STEP 9: STEP 5B — EDITORIAL GATE (SECTIONS 4-5) & PREFLIGHT CHECKS
  // =========================================================================
  interface HumanizedRecord {
    id: string;
    finalDraft: string;
    selfAudit: string | null;
    changed: boolean;
    preflightErrors: string[];
    bannedPhrases: string[];
  }

  let humanizedById = new Map<string, HumanizedRecord>();

  if (
    startFrom > 9 &&
    Array.isArray(checkpoint.humanizedPieces) &&
    checkpoint.humanizedPieces.length > 0
  ) {
    for (const h of checkpoint.humanizedPieces as HumanizedRecord[]) {
      humanizedById.set(h.id, h);
    }
    reuseCachedStep(9, { humanizedCount: humanizedById.size });
  } else {
    const t9 = Date.now();
    updateStep(9, { status: "running", startedAt: new Date().toISOString() });
    emit({
      type: "progress",
      runId: run.id,
      stepId: "step9",
      message: `Running Editorial Gate (Sections 4-5) & deterministic preflight on ${config.models.editorialGate}...`,
    });

    const prompts: StepPromptCapture[] = [];
    const selfAuditById = new Map<string, string>();
    const req = sokoBotModelRequest({
      role: "agent",
      model: config.models.editorialGate,
      purpose: "cmo",
    });

    // Run real humanizeCmoWrittenPieces in chunks of 6 with a generateText capture interceptor!
    const allWritten = pieces
      .map((p) => writtenById.get(p.id))
      .filter((w): w is WrittenRecord => Boolean(w));
    const pieceById = new Map(pieces.map((p) => [p.id, p]));
    const gateChunks: WrittenRecord[][] = [];
    for (let i = 0; i < allWritten.length; i += 6) {
      gateChunks.push(allWritten.slice(i, i + 6));
    }

    const voiceSummary = [
      checkpoint.brandBrain.voice?.tone,
      ...(checkpoint.brandBrain.voice?.dont ?? []).map((d) => `Don't: ${d}`),
    ]
      .filter(Boolean)
      .join(" | ");

    const finalDraftById = new Map<string, string>();

    await Promise.all(
      gateChunks.map(async (chunk, idx) => {
        const contexts: HumanizerPieceContext[] = chunk.map((w) => {
          const piece = pieceById.get(w.id)!;
          return {
            id: w.id,
            channel: piece.channel,
            format: piece.format,
            title: piece.title,
            brief: `${piece.title} | ${piece.brief ?? ""} | ${piece.hook ?? ""}${piece.claim ? ` | claim: ${piece.claim}` : ""}`,
            approach: piece.approach,
            productContext:
              buildHumanizerProductContext(piece, loadedProductContext) ??
              undefined,
            formatBlueprint: formatBySlotId.get(w.id),
            winningHook: w.winningHook ?? undefined,
            angle: piece.angle,
            isOffer: piece.approach === "promotional",
            isTalkingVideo: false,
          };
        });

        const interceptGenerate: typeof generateText = (async (
          args: Parameters<typeof generateText>[0],
        ) => {
          const tc = Date.now();
          const finalSystem =
            config.promptOverrides?.editorialGateSystemAppend?.trim()
              ? `${String(args.system ?? "")}\n\n${config.promptOverrides.editorialGateSystemAppend.trim()}`
              : args.system;
          const result = await generateText({
            ...args,
            system: finalSystem,
          });
          const metrics = estimateCostUsd(result, config.models.editorialGate);
          const rawOutput = (result as { output?: unknown }).output;
          if (
            rawOutput &&
            typeof rawOutput === "object" &&
            "posts" in rawOutput &&
            Array.isArray((rawOutput as { posts: unknown[] }).posts)
          ) {
            for (const item of (
              rawOutput as {
                posts: Array<{ id?: string; selfAudit?: string }>;
              }
            ).posts) {
              if (item.id && item.selfAudit) {
                selfAuditById.set(item.id, item.selfAudit);
              }
            }
          }
          prompts.push({
            label: `Step 5B Editorial Gate Chunk ${idx + 1}/${gateChunks.length} (${chunk.length} posts)`,
            model: config.models.editorialGate,
            systemPrompt: String(finalSystem ?? ""),
            userPrompt: String(args.prompt ?? ""),
            rawOutput,
            inputTokens: metrics.inputTokens,
            outputTokens: metrics.outputTokens,
            costUsd: metrics.costUsd,
            durationMs: Date.now() - tc,
          });
          return result;
        }) as typeof generateText;

        const outcome = await humanizeCmoWrittenPieces({
          pieces: chunk,
          contexts,
          businessName: checkpoint.businessName,
          voice: voiceSummary,
          request: req,
          deadline: Date.now() + 180_000,
          generate: interceptGenerate,
        });

        for (const p of outcome.pieces) {
          finalDraftById.set(p.id, p.draft ?? "");
        }
      }),
    );

    humanizedById = new Map();
    let preflightClean = 0;
    let changedCount = 0;

    for (const piece of pieces) {
      const w = writtenById.get(piece.id);
      const rawDraft = w?.draft ?? "";
      const finalDraft = finalDraftById.get(piece.id) ?? rawDraft;
      const changed = finalDraft.trim() !== rawDraft.trim();
      if (changed) changedCount++;

      const fmtErr = socialPostFormattingError(
        piece.channel as "x" | "linkedin" | "instagram" | "facebook",
        {
          texts: [finalDraft, w?.firstComment],
          body: finalDraft,
          firstComment: w?.firstComment ?? null,
          format: piece.format,
        },
      );
      const banned = bannedCopyProblems(finalDraft);
      const caveats = stackedCaveatsProblem(finalDraft);

      const preflightErrors = [
        ...(fmtErr ? [fmtErr] : []),
        ...banned,
        ...(caveats ? [caveats] : []),
      ];
      if (preflightErrors.length === 0) preflightClean++;

      humanizedById.set(piece.id, {
        id: piece.id,
        finalDraft,
        selfAudit: selfAuditById.get(piece.id) ?? null,
        changed,
        preflightErrors: [...new Set(preflightErrors)],
        bannedPhrases: banned,
      });
    }

    checkpoint.humanizedPieces = [...humanizedById.values()];

    updateStep(9, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t9,
      costUsd: prompts.reduce((s, p) => s + p.costUsd, 0),
      inputTokens: prompts.reduce((s, p) => s + p.inputTokens, 0),
      outputTokens: prompts.reduce((s, p) => s + p.outputTokens, 0),
      prompts,
      output: {
        processed: humanizedById.size,
        rewrittenCount: changedCount,
        preflightCleanCount: preflightClean,
      },
      checks: [
        {
          name: `Deterministic preflight passed on ${preflightClean}/${pieces.length} posts`,
          passed: preflightClean === pieces.length,
        },
        {
          name: `Editorial Gate refined ${changedCount}/${pieces.length} drafts`,
          passed: true,
        },
      ],
    });
  }

  for (const piece of pieces) {
    const h = humanizedById.get(piece.id);
    const pt = postsById.get(piece.id);
    if (pt && h) {
      pt.editorialGate = {
        model: config.models.editorialGate,
        selfAudit: h.selfAudit,
        finalDraft: h.finalDraft,
        changed: h.changed,
        validationError: null,
        preflightErrors: h.preflightErrors,
        bannedPhrases: h.bannedPhrases,
        hasEmDash: /[\u2014\u2013]/.test(h.finalDraft),
        hasFirstCommentLeakOnX:
          piece.channel === "x" && /\bfirst comment\b/i.test(h.finalDraft),
        charCount: h.finalDraft.length,
      };
    }
  }
  emitPosts();

  // =========================================================================
  // STEP 10: VISUALS (OPTIONAL META/MUSE-IMAGE)
  // =========================================================================
  const t10 = Date.now();
  const visualsByPiece: Record<
    string,
    { prompt: string; imageUrl?: string | null; error?: string | null }
  > = checkpoint.visualsByPiece ?? {};

  if (!config.enableVisuals) {
    for (const piece of pieces) {
      const w = writtenById.get(piece.id);
      const pt = postsById.get(piece.id);
      const visualPrompt =
        w?.visual?.trim() ||
        piece.visual?.trim() ||
        `Clean editorial social visual for ${checkpoint.businessName}: ${piece.title}. No browser chrome, no blackletter text.`;
      if (pt) {
        pt.visual = {
          enabled: false,
          model: "fal:meta/muse-image",
          prompt: visualPrompt,
          imageUrl: visualsByPiece[piece.id]?.imageUrl ?? null,
        };
      }
    }
    updateStep(10, {
      status: "skipped",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t10,
      output: {
        skipped: true,
        reason:
          "Visual rendering toggle is OFF for fast copy iteration (visual prompts still captured per post).",
      },
      checks: [
        {
          name: "Skipped image rendering (toggle 'Generate Visuals' ON to render via fal)",
          passed: true,
        },
      ],
    });
  } else {
    updateStep(10, { status: "running", startedAt: new Date().toISOString() });
    const falKey = process.env.FAL_KEY?.trim();
    const limit = Math.max(1, Math.min(config.maxVisuals || 2, pieces.length));
    const targetVisualPieces = pieces.slice(0, limit);
    let renderedCount = 0;

    for (const piece of targetVisualPieces) {
      const w = writtenById.get(piece.id);
      const isMeme = piece.angle === "industry_humor";
      const memeLayout = isMeme
        ? chooseMemeLayout({
            visual: w?.visual ?? piece.visual,
            headline: piece.headline,
            title: piece.title,
            draft: w?.draft ?? null,
          })
        : null;
      const baseVisual =
        w?.visual?.trim() ||
        piece.visual?.trim() ||
        `Clean modern editorial brand illustration for ${checkpoint.businessName} illustrating "${piece.title}". Crisp sans-serif typography, clean canvas, zero grey browser window frames, zero blackletter fonts.`;
      const prompt = isMeme
        ? buildMemeScenePrompt({ scene: baseVisual, layout: memeLayout! })
        : baseVisual;
      if (!falKey) {
        visualsByPiece[piece.id] = {
          prompt,
          imageUrl: null,
          error: "FAL_KEY not set in apps/core/.env",
        };
      } else {
        emit({
          type: "progress",
          runId: run.id,
          stepId: "step10",
          message: isMeme
            ? `Rendering Meme Composer (${memeLayout}) via meta/muse-image for ${piece.id}...`
            : `Rendering meta/muse-image for ${piece.id}...`,
        });
        try {
          const resp = await fetch(
            "https://fal.run/meta/muse-image/text-to-image",
            {
              method: "POST",
              headers: {
                Authorization: `Key ${falKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                prompt,
                aspect_ratio: piece.channel === "x" ? "16:9" : "4:5",
              }),
              signal: AbortSignal.timeout(45_000),
            },
          );
          const data = (await resp.json()) as {
            images?: Array<{ url?: string }>;
            image?: { url?: string };
            detail?: string;
          };
          let imageUrl = data.images?.[0]?.url ?? data.image?.url ?? null;
          if (imageUrl && isMeme && memeLayout) {
            const rawImg = await fetch(imageUrl, {
              signal: AbortSignal.timeout(20_000),
            });
            if (rawImg.ok) {
              const sceneBuffer = Buffer.from(await rawImg.arrayBuffer());
              const captions = deriveMemeCaptions({
                layout: memeLayout,
                headline: piece.headline,
                draft: w?.draft ?? null,
                title: piece.title,
              });
              if (captions.topText) {
                const composed = await composeMemeImage({
                  sceneBuffer,
                  layout: memeLayout,
                  topText: captions.topText,
                  bottomText: captions.bottomText,
                  format: "jpeg",
                });
                imageUrl = `data:${composed.mimeType};base64,${composed.buffer.toString("base64")}`;
              }
            }
          }
          visualsByPiece[piece.id] = {
            prompt,
            imageUrl,
            error: imageUrl ? null : data.detail || `HTTP ${resp.status}`,
          };
          if (imageUrl) renderedCount++;
        } catch (err) {
          visualsByPiece[piece.id] = {
            prompt,
            imageUrl: null,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
      const pt = postsById.get(piece.id);
      if (pt) {
        pt.visual = {
          enabled: true,
          model: isMeme
            ? `fal:meta/muse-image + cmo-meme-composer (${memeLayout})`
            : "fal:meta/muse-image",
          ...visualsByPiece[piece.id]!,
        };
      }
    }
    checkpoint.visualsByPiece = visualsByPiece;
    updateStep(10, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t10,
      costUsd: renderedCount * 0.015,
      output: { renderedCount, limit, visualsByPiece },
      checks: [
        {
          name: `Rendered ${renderedCount}/${limit} live Muse visual(s)`,
          passed: renderedCount > 0,
        },
      ],
    });
  }
  emitPosts();

  // =========================================================================
  // STEP 11: STEP 6 — JEV GUARDRAIL AUDIT & EVAL SCORECARD
  // =========================================================================
  const t11 = Date.now();
  if (!config.runJevGuardrail) {
    updateStep(11, {
      status: "skipped",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t11,
      output: { skipped: true, reason: "Jev Guardrail toggle is OFF." },
      checks: [{ name: "Jev Guardrail skipped by toggle", passed: true }],
    });
  } else {
    updateStep(11, { status: "running", startedAt: new Date().toISOString() });
    emit({
      type: "progress",
      runId: run.id,
      stepId: "step11",
      message: `Auditing ${pieces.length} posts with real Jev (guardrailOnly=true)...`,
    });

    const citedIndustryIds = new Set<string>(
      pieces.flatMap((p) => p.sourceIds ?? []),
    );
    const facts = cmoBrandFacts(
      checkpoint.brandBrain,
      checkpoint.strategy.offer,
      {
        sitePages: checkpoint.sitePages,
        industry: filteredIndustryItems,
        citedIndustryIds,
      },
    );
    const jevPieces = pieces.map((piece) => {
      const h = humanizedById.get(piece.id);
      const w = writtenById.get(piece.id);
      const assigned = storyAssignments.get(piece.id);
      return {
        id: piece.id,
        channel: piece.channel,
        format: piece.format,
        title: piece.title,
        pillar: piece.pillar,
        approach: piece.approach,
        angle: piece.angle,
        brief: `${piece.title} | ${piece.brief ?? ""} | ${piece.hook ?? ""}`,
        claim: piece.claim,
        storyTheme: assigned
          ? `${assigned.idea.headline}: ${assigned.idea.coreStance}`
          : undefined,
        text: h?.finalDraft ?? w?.draft ?? "",
        firstComment: w?.firstComment ?? undefined,
        script: w?.script ?? undefined,
        problems: [],
      };
    });

    const jevResult = await readCmoMonth({
      pillars: checkpoint.strategy.pillars,
      voice: checkpoint.brandBrain.voice ?? null,
      facts,
      productContext: loadedProductContext,
      pieces: jevPieces,
      guardrailOnly: true,
    });

    let jevPass = 0;
    for (const piece of pieces) {
      const writing = jevResult.writing[piece.id];
      const pillar = jevResult.pieces[piece.id] ?? null;
      const passed = Boolean(
        writing &&
          writing.followsSkill &&
          writing.soundsLikeBrand &&
          writing.problems.length === 0,
      );
      if (passed) jevPass++;
      const pt = postsById.get(piece.id);
      if (pt) {
        pt.jev = {
          passed,
          followsSkill: writing?.followsSkill ?? true,
          soundsLikeBrand: writing?.soundsLikeBrand ?? true,
          pillar,
          missed: writing?.missed ?? [],
          problems: writing?.problems ?? [],
        };
      }
    }

    updateStep(11, {
      status: "done",
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t11,
      costUsd: jevResult.costUsd,
      output: {
        checkedCount: pieces.length,
        passedCount: jevPass,
        flaggedCount: pieces.length - jevPass,
        writing: jevResult.writing,
      },
      checks: [
        {
          name: `Jev guardrail passed ${jevPass}/${pieces.length} posts`,
          passed: jevPass === pieces.length,
          detail:
            jevPass < pieces.length
              ? `${pieces.length - jevPass} post(s) flagged for review`
              : "100% clean",
        },
      ],
    });
  }

  emitPosts();
  run.scorecard = computeScorecard(
    run.posts,
    run.steps,
    checkpoint.businessName,
    checkpoint.websiteUrl,
  );
  run.status = "done";
  run.finishedAt = new Date().toISOString();
  emit({ type: "run-finished", run });
}

runPipeline().catch((err) => {
  const message = err instanceof Error ? err.stack || err.message : String(err);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
