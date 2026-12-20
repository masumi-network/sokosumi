/**
 * Compares models on Cuso's jobs by cost per accepted result: every Gateway
 * call a job makes (retries, rejected renders, repairs, reviewer calls) is
 * counted against the results that pass the job's own acceptance rule.
 * No database and no Blob store: Core's code runs in process with its
 * writes stubbed, and everything lands in the output folder.
 *
 *   env -u FAL_KEY BAKEOFF_JOB=piece BAKEOFF_MODELS=openai/gpt-6.2-sol,google/gemini-helium \
 *     BAKEOFF_BRANDS=nmkr.io,cmo.xyz BAKEOFF_RUNS=3 BAKEOFF_OUT=/tmp/bakeoff pnpm cmo:bakeoff
 *
 * BAKEOFF_JOB     research | strategy | piece | review | report
 *                 research needs a corpus first: BAKEOFF_SEED=1 with the job
 *                 (one Sol plan per brand, its searches run once through the
 *                 Gateway's Perplexity search). Every contender then searches
 *                 that frozen corpus, so all read the same results.
 *                 strategy reads the industry research of the research job's
 *                 first Sol run per brand (BAKEOFF_RESEARCH_OUT, default
 *                 BAKEOFF_OUT). review reads labels.json
 *                 ([{ file, label: "good" | "bad", why, brand, brief, headline, caption }]).
 * BAKEOFF_MODELS  contenders, comma separated; each replaces the job's own model
 * BAKEOFF_BRANDS  names from evals/fixtures/cmo-brands.json, or cmo.xyz (pictures only)
 * BAKEOFF_RUNS    runs per contender and brand; default 1
 * BAKEOFF_CAP_USD stops before a run once the folder's Gateway spend reaches it; default 40
 * BAKEOFF_OUT     results.jsonl, spend.json, pictures and caches. A run already
 *                 in results.jsonl is skipped, so a rerun resumes.
 * BAKEOFF_REJUDGE research only: judge saved research again, no new runs
 * BAKEOFF_EXTRA_MS strategy only: more time than Cuso's 250-second step
 * BAKEOFF_DEBUG   writes each failed Gateway request to the output folder
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  CMO_SOKO_BOT_VERSION_ID,
  cmoUsesGtmChannelWeighting,
  cmoUsesMarketingCouncil,
  getSokoBotVersion,
  type MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import { cmoNonStandardPillarProblems } from "@sokosumi/utils";
import { generateText, type ModelMessage } from "ai";
import sharp from "sharp";
import { it, vi } from "vitest";
import { z } from "zod";
import { aiGateway } from "@/lib/ai-gateway-purpose";
import { readBrandVisual } from "@/lib/brand-visual";
import { cmoRequestedLanguage } from "@/lib/cmo-strategy-language";
import { reviewStillOrCarouselWithClaude } from "@/lib/image-studio/claude-creative-review";
import { mobilePreviewPng } from "@/lib/image-studio/creative-harness-renderer";
import { capturePage, DESKTOP, withBrowser } from "@/lib/site-capture";
import type { ExaSearchResult } from "@/lib/soko-bot/exa";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { parseBrandBrain } from "@/services/brand-brain.service";
import {
  type CmoContextSources,
  fitCmoMarketingContext,
  fullCmoMarketingContext,
} from "@/services/cmo-context.service";
import { makeVisionPreview } from "@/services/cmo-creative-harness.service";
import type { Cuso } from "@/services/cmo-cuso.service";
import {
  type CmoIndustryResearch,
  researchCmoIndustry,
} from "@/services/cmo-industry.service";
import { runPieceHarness } from "@/services/cmo-piece-harness.service";
import {
  cmoPlanProblemsSince,
  cmoPlanRulesBrokenSince,
  cmoStrategyRules,
} from "@/services/cmo-plan-review.service";
import {
  requestCmoStrategy,
  withPlanFormats,
} from "@/services/cmo-strategy.service";
import { findings, strategyChecks } from "@/services/evals/cmo-brand-checks";
import {
  CMO_EVAL_BRANDS,
  type CmoEvalBrand,
} from "@/services/evals/eval-cmo-cases";
import brandBrains from "@/services/evals/fixtures/cmo-brand-brains.json";
import {
  cmoStrategyBrief,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import {
  extractCmoOwnerDirectives,
  generateCmoStrategyMemo,
} from "@/services/soko-bot-runtime/cmo-strategy-memo";
import {
  answer,
  cmoRepairLoop,
  cmoStrategyRepairPrompt,
  cmoStrategyStepPrompt,
  cmoStrategyStepSystem,
  refusalProblems,
} from "@/services/soko-bot-runtime/cmo-strategy-step";

interface Usage {
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costUsd: number;
  unpriced: number;
}
interface Bucket {
  brand: string;
  byModel: Record<string, Usage>;
  seed?: boolean;
  llmCalls: number;
}

const lab = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const als = new AsyncLocalStorage<Bucket>();
  const state = {
    als,
    /** The job's own model → the contender it runs on. */
    swap: new Map<string, string>(),
    spendUsd: 0,
    cuso: null as unknown,
    turnMessage: "",
    search: (async () => ({ results: [], costUsd: 0 })) as (
      query: string,
    ) => Promise<unknown>,
    record(model: string, usage: unknown, metadata: unknown) {
      const bucket = als.getStore();
      const u = (usage ?? {}) as {
        inputTokens?: { total?: number; cacheRead?: number } | number;
        outputTokens?: { total?: number; reasoning?: number } | number;
      };
      const input =
        typeof u.inputTokens === "number"
          ? { total: u.inputTokens }
          : (u.inputTokens ?? {});
      const output =
        typeof u.outputTokens === "number"
          ? { total: u.outputTokens }
          : (u.outputTokens ?? {});
      const raw = (metadata as { gateway?: { cost?: unknown } } | undefined)
        ?.gateway?.cost;
      const cost = Number(raw);
      const priced = raw !== undefined && Number.isFinite(cost);
      state.spendUsd += priced ? cost : 0;
      if (!bucket) return;
      const line = (bucket.byModel[model] ??= {
        calls: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        costUsd: 0,
        unpriced: 0,
      });
      line.calls += 1;
      line.inputTokens += input.total ?? 0;
      line.cachedInputTokens +=
        "cacheRead" in input ? (input.cacheRead ?? 0) : 0;
      line.outputTokens += output.total ?? 0;
      line.reasoningTokens +=
        "reasoning" in output ? (output.reasoning ?? 0) : 0;
      line.costUsd += priced ? cost : 0;
      line.unpriced += priced ? 0 : 1;
    },
    /**
     * The two changes Gemini needs to run Cuso's calls at all. Reasoning
     * asked of an OpenAI or Anthropic model is given to Gemini, and a call
     * that sets none runs at low, as the harnesses run Sol: Gemini's default
     * thinking spends a step's whole output allowance before the forced tool
     * call. Length and item-count limits leave the wire schema: with them
     * Gemini refuses the strategy tool ("too many states for serving"). The
     * AI SDK still checks every tool input against the full Zod schema.
     */
    options(model: string, options: Record<string, unknown>) {
      if (!model.startsWith("google/")) return options;
      const provider = (options.providerOptions ?? {}) as Record<
        string,
        Record<string, unknown> | undefined
      >;
      const effort =
        provider.google?.thinkingConfig === undefined
          ? (provider.openai?.reasoningEffort ??
            provider.anthropic?.effort ??
            "low")
          : undefined;
      const tools = options.tools as
        | Array<Record<string, unknown> & { inputSchema?: unknown }>
        | undefined;
      return {
        ...options,
        ...(tools
          ? {
              tools: tools.map((entry) =>
                entry.inputSchema
                  ? { ...entry, inputSchema: withoutCounts(entry.inputSchema) }
                  : entry,
              ),
            }
          : {}),
        providerOptions: {
          ...provider,
          google: {
            ...provider.google,
            ...(effort ? { thinkingConfig: { thinkingLevel: effort } } : {}),
          },
        },
      };
    },
    wrap<T extends object>(model: T, id: string): T {
      return new Proxy(model, {
        get(target, prop) {
          if (prop === "doGenerate")
            return async (options: Record<string, unknown>) => {
              const bucket = als.getStore();
              if (bucket?.seed && bucket.llmCalls >= 1 && !id.includes("flash"))
                throw new Error("bakeoff seed done");
              if (bucket) bucket.llmCalls += 1;
              const result = await (
                target as { doGenerate: (o: unknown) => Promise<never> }
              )
                .doGenerate(state.options(id, options))
                .catch((error: { message?: string; responseBody?: string }) => {
                  console.error(
                    `GATEWAY ERROR ${id}: ${error.message} ${(error.responseBody ?? "").slice(0, 500)}`,
                  );
                  if (process.env.BAKEOFF_DEBUG)
                    writeFileSync(
                      join(
                        process.env.BAKEOFF_OUT ?? ".",
                        `failed-request-${Date.now()}.json`,
                      ),
                      JSON.stringify(
                        {
                          ...options,
                          prompt: undefined,
                          abortSignal: undefined,
                        },
                        null,
                        2,
                      ),
                    );
                  throw error;
                });
              const { usage, providerMetadata } = result as {
                usage?: unknown;
                providerMetadata?: unknown;
              };
              state.record(id, usage, providerMetadata);
              return result;
            };
          if (prop === "doStream")
            return async (options: Record<string, unknown>) => {
              const result = await (
                target as {
                  doStream: (
                    o: unknown,
                  ) => Promise<{ stream: ReadableStream<unknown> }>;
                }
              ).doStream(state.options(id, options));
              return {
                ...result,
                stream: result.stream.pipeThrough(
                  new TransformStream({
                    transform(part, controller) {
                      const finish = part as {
                        type?: string;
                        usage?: unknown;
                        providerMetadata?: unknown;
                      };
                      if (finish.type === "finish")
                        state.record(id, finish.usage, finish.providerMetadata);
                      controller.enqueue(part);
                    },
                  }),
                ),
              };
            };
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    gateway<T extends object>(provider: T): T {
      return new Proxy(provider, {
        apply(target, self, args: unknown[]) {
          return state.wrap(
            Reflect.apply(target as () => object, self, args),
            String(args[0]),
          );
        },
        get(target, prop) {
          const value = Reflect.get(target, prop);
          if (
            typeof value === "function" &&
            (prop === "languageModel" || prop === "image")
          )
            return (id: string, ...rest: unknown[]) =>
              state.wrap(value.call(target, id, ...rest), id);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
  const table = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method) => async () => {
          if (String(method).startsWith("find"))
            return name === "sokoBot" && String(method) !== "findMany"
              ? { versionId: state.cuso ? CMO_VERSION : null }
              : String(method) === "findMany"
                ? []
                : null;
          if (method === "count") return 0;
          return { count: 0 };
        },
      },
    );
  const CMO_VERSION = (await import("@sokosumi/soko-bot"))
    .CMO_SOKO_BOT_VERSION_ID;
  const prisma: unknown = new Proxy(
    {},
    {
      get: (_target, key) => {
        if (key === "then") return undefined;
        if (key === "$transaction")
          return async (arg: unknown) =>
            typeof arg === "function"
              ? (arg as (tx: unknown) => unknown)(prisma)
              : Promise.all(arg as unknown[]);
        if (String(key).startsWith("$")) return async () => 0;
        return table(String(key));
      },
    },
  );
  return Object.assign(state, { prisma });
});

vi.mock("@/lib/db/prisma", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/prisma")>()),
  default: lab.prisma,
}));
vi.mock("@/lib/ai-gateway-purpose", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/ai-gateway-purpose")>();
  return {
    ...actual,
    aiGateway: (purpose?: Parameters<typeof actual.aiGateway>[0]) =>
      lab.gateway(actual.aiGateway(purpose)),
  };
});
vi.mock("@/lib/soko-bot/model-policy", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/soko-bot/model-policy")>();
  return {
    ...actual,
    sokoBotModelRequest: (
      options: Parameters<typeof actual.sokoBotModelRequest>[0],
    ) => {
      const to = lab.swap.get(options.model);
      return actual.sokoBotModelRequest(
        to ? { ...options, model: to, role: "agent" } : options,
      );
    },
  };
});
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-cuso.service")>()),
  requireCuso: async () => lab.cuso,
  findCusoForBot: async () => lab.cuso,
  startCmoTurn: async (
    _cuso: unknown,
    _user: unknown,
    turn: { message: string },
  ) => {
    lab.turnMessage = turn.message;
    return { turnId: "lab" };
  },
}));
vi.mock("@/services/cmo-industry.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-industry.service")>()),
  cmoIndustryBeforePlan: async () => null,
}));
vi.mock("@/services/cuso-project-files.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cuso-project-files.service")
  >()),
  cusoDrive: async () => ({ lab: true }),
}));
vi.mock("@/services/cmo-brand-media.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/cmo-brand-media.service")
  >()),
  saveCmoResearchFile: async () => undefined,
}));
vi.mock("@/services/soko-bot-billing.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/soko-bot-billing.service")
  >()),
  recordSokoBotCheckUsage: async () => undefined,
}));
vi.mock("@/lib/files/in-process-indexer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/in-process-indexer")>()),
  nudgeFileIndexing: () => undefined,
}));
vi.mock("@/lib/soko-bot/exa", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soko-bot/exa")>()),
  searchExa: (input: { query: string }) => lab.search(input.query),
}));

const SOL = "openai/gpt-6.2-sol";
const SONNET = "anthropic/claude-sonnet-5";
/** The one fixed judge of research items, never a contender there. */
const RESEARCH_JUDGE = SONNET;
const SEARCH_MODEL = "google/gemini-3.8-flash";
const JOB_MODEL: Record<string, string> = {
  research: SOL,
  strategy: SOL,
  piece: SOL,
  review: SONNET,
};

const job = process.env.BAKEOFF_JOB ?? "";
const out = process.env.BAKEOFF_OUT ?? "";
const models = (process.env.BAKEOFF_MODELS ?? "").split(",").filter(Boolean);
const brandNames = (process.env.BAKEOFF_BRANDS ?? "")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const runs = Number(process.env.BAKEOFF_RUNS ?? 1);
const capUsd = Number(process.env.BAKEOFF_CAP_USD ?? 40);
const seed = process.env.BAKEOFF_SEED === "1";
/** Research: judge saved runs again instead of researching. */
const rejudge = process.env.BAKEOFF_REJUDGE === "1";
const spendFile = join(out, "spend.json");
const resultsFile = join(out, "results.jsonl");

const CMO_XYZ: CmoEvalBrand = {
  name: "cmo.xyz",
  url: "https://cmo.xyz/",
  goal: "More founders hire Cuso",
  main: "AI CMO|marketer|Cuso",
};
/** One still per brand, the same brief for every contender. */
const PIECE_BRIEFS: Record<string, string> = {
  "nmkr.io":
    "Instagram still for NFT and token creators: launch a collection on Cardano with NMKR Studio without writing smart-contract code.",
  "cmo.xyz":
    "Instagram still for solo founders: CMO.xyz's AI marketer plans a month of posts for every network and makes them once you approve.",
  "Blue Bottle Coffee":
    "Instagram still inviting coffee drinkers to Blue Bottle's coffee subscription: freshly roasted beans delivered at their peak.",
  "plausible.io":
    "Instagram still for website owners: simple, privacy-friendly analytics without cookie banners.",
};

function brand(name: string): CmoEvalBrand {
  if (name === CMO_XYZ.name) return CMO_XYZ;
  const found = CMO_EVAL_BRANDS.find((one) => one.name === name);
  if (!found) throw new Error(`Unknown brand ${name}`);
  return found;
}
function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}
function say(line: string) {
  process.stdout.write(`${line}\n`);
}
function spentSoFar(): number {
  return existsSync(spendFile)
    ? (JSON.parse(readFileSync(spendFile, "utf8")) as { usd: number }).usd
    : 0;
}
let spendAtStart = 0;
function saveSpend() {
  writeFileSync(
    spendFile,
    JSON.stringify({ usd: spendAtStart + lab.spendUsd }, null, 2),
  );
}
const BRAINS: Readonly<Record<string, Cuso["brandBrain"]>> = brandBrains;
function cuso(name: string): Cuso {
  const one = brand(name);
  return {
    sokoBotId: `lab-${slug(name)}`,
    projectId: `lab-${slug(name)}`,
    createdAt: new Date(),
    workspaceId: "lab",
    websiteUrl: one.url,
    businessName: one.name,
    brandBrain: BRAINS[name] ?? null,
    brandBrainUpdatedAt: null,
    brandBrainConfirmedAt: null,
  };
}

interface RunRecord {
  job: string;
  model: string;
  brand: string;
  run: number;
  at: string;
  ok: boolean;
  accepted: boolean;
  ms: number;
  retries: number;
  costUsd: number;
  usage: Record<string, Usage>;
  detail: Record<string, unknown>;
}

/** One run in its own spend bucket; the job's model swapped for the contender. */
async function measure(
  name: string,
  model: string,
  run: number,
  work: () => Promise<{
    accepted: boolean;
    retries?: number;
    /** The job's own time, when the run spent time on more than the job. */
    ms?: number;
    detail: Record<string, unknown>;
  }>,
): Promise<RunRecord | null> {
  if (
    existsSync(resultsFile) &&
    readFileSync(resultsFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .some((line) => {
        const done = JSON.parse(line) as RunRecord;
        return (
          done.job === job &&
          done.model === model &&
          done.brand === name &&
          done.run === run
        );
      })
  )
    return null;
  if (spendAtStart + lab.spendUsd >= capUsd) {
    say(`SKIP ${job} ${model} ${name} #${run}: spend cap $${capUsd} reached`);
    return null;
  }
  lab.swap = new Map(
    JOB_MODEL[job] && model !== JOB_MODEL[job]
      ? [[JOB_MODEL[job]!, model]]
      : [],
  );
  const bucket: Bucket = { brand: name, byModel: {}, llmCalls: 0 };
  const started = performance.now();
  let record: RunRecord;
  try {
    const result = await lab.als.run(bucket, work);
    record = {
      job,
      model,
      brand: name,
      run,
      at: new Date().toISOString(),
      ok: true,
      accepted: result.accepted,
      ms: result.ms ?? Math.round(performance.now() - started),
      retries: result.retries ?? 0,
      costUsd: 0,
      usage: bucket.byModel,
      detail: result.detail,
    };
  } catch (error) {
    // A hung render keeps the process's one browser: every later run would
    // fail on it. Stop unrecorded; a rerun resumes here in a fresh process.
    if (error instanceof Error && /stayed busy/.test(error.message))
      throw error;
    const diagnostics = (error as { diagnostics?: unknown }).diagnostics;
    record = {
      job,
      model,
      brand: name,
      run,
      at: new Date().toISOString(),
      ok: false,
      accepted: false,
      ms: Math.round(performance.now() - started),
      retries: 0,
      costUsd: 0,
      usage: bucket.byModel,
      detail: {
        error:
          error instanceof Error ? error.message.slice(0, 600) : String(error),
        ...(diagnostics ? { diagnostics } : {}),
      },
    };
  }
  record.costUsd = Object.values(record.usage).reduce(
    (sum, line) => sum + line.costUsd,
    0,
  );
  appendFileSync(resultsFile, `${JSON.stringify(record)}\n`);
  saveSpend();
  say(
    `${record.accepted ? "ACCEPT" : record.ok ? "REJECT" : "ERROR "} ${job} ${model} ${name} #${run} $${record.costUsd.toFixed(3)} ${(record.ms / 1000).toFixed(0)}s total $${(spendAtStart + lab.spendUsd).toFixed(2)}`,
  );
  return record;
}

// --- research ---------------------------------------------------------------

interface CorpusEntry {
  query: string;
  results: ExaSearchResult["results"];
}
function corpusFile(name: string) {
  return join(out, "corpus", `${slug(name)}.json`);
}
function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2),
  );
}
/** The frozen corpus's results for the closest query it ran. */
function retrieve(corpus: readonly CorpusEntry[], query: string) {
  const asked = words(query);
  let best: CorpusEntry | undefined;
  let bestScore = -1;
  for (const entry of corpus) {
    const have = words(entry.query);
    const score =
      [...asked].filter((word) => have.has(word)).length /
      Math.max(1, asked.size);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  // Exa's highlights are at most 700 characters (exa.ts); search snippets are pages.
  const results = (best?.results ?? []).map((result) => ({
    ...result,
    passages: result.passages.map((passage) => passage.slice(0, 700)),
  }));
  return { results, costUsd: 0 };
}
const searchResultSchema = z.object({
  results: z.array(
    z.object({
      title: z.string().default(""),
      url: z.string(),
      snippet: z.string().default(""),
      date: z.string().nullish(),
    }),
  ),
});
async function webSearch(query: string): Promise<ExaSearchResult> {
  const gateway = aiGateway("cmo");
  const result = await generateText({
    model: gateway(SEARCH_MODEL),
    tools: {
      perplexity_search: gateway.tools.perplexitySearch({ maxResults: 8 }),
    },
    toolChoice: { type: "tool", toolName: "perplexity_search" },
    prompt: `Run exactly this web search, unchanged: ${query}`,
    maxRetries: 1,
  });
  const output = result.steps
    .flatMap((step) => step.content)
    .find((part) => part.type === "tool-result")?.output;
  const parsed = searchResultSchema.safeParse(output);
  return {
    results: parsed.success
      ? parsed.data.results.map((item) => ({
          title: item.title,
          url: item.url,
          ...(item.date ? { publishedDate: item.date } : {}),
          passages: [item.snippet],
        }))
      : [],
    costUsd: 0,
  };
}

const judgeSchema = z.object({
  offTopic: z.array(z.coerce.string()),
  duplicates: z.array(z.array(z.coerce.string())),
});
/** One fixed judge, asked twice: the mean of which items are off topic and which repeat. */
async function judgeResearch(name: string, research: CmoIndustryResearch) {
  const reads = await Promise.all([
    judgeOnce(name, research),
    judgeOnce(name, research),
  ]);
  const mean = (key: "onTopicShare" | "duplicateShare" | "distinctOnTopic") =>
    (reads[0][key] + reads[1][key]) / 2;
  return {
    total: reads[0].total,
    onTopicShare: mean("onTopicShare"),
    duplicateShare: mean("duplicateShare"),
    distinctOnTopic: mean("distinctOnTopic"),
    judgeSpread: {
      onTopic: Math.abs(reads[0].onTopicShare - reads[1].onTopicShare),
      duplicates: Math.abs(reads[0].duplicateShare - reads[1].duplicateShare),
    },
    offTopicExamples: reads[0].offTopicExamples,
  };
}

async function judgeOnce(name: string, research: CmoIndustryResearch) {
  const brain = parseBrandBrain(cuso(name).brandBrain);
  const request = sokoBotModelRequest({
    role: "judge",
    model: RESEARCH_JUDGE,
    purpose: "cmo",
  });
  const result = await generateText({
    ...request,
    providerOptions: {
      ...request.providerOptions,
      anthropic: { thinking: { type: "disabled" } },
    },
    temperature: 0,
    maxOutputTokens: 12_000,
    system:
      'You check industry research a marketer gathered for one business. An item is on topic when the business\'s marketer could build a useful post for its buyers from it: news, debates, practices or numbers of the business\'s own industry and its buyers\' problems. It is off topic when it is about another industry or audience, generic business trivia, or an advert for the business itself. Two items are duplicates when they make the same point, even in other words. Answer with ONLY a JSON object: {"offTopic": [ids of off-topic items], "duplicates": [[ids of one group of duplicates], ...]} (groups of two or more only).',
    prompt: JSON.stringify({
      business: name,
      summary: brain?.summary,
      positioning: brain?.reveal?.positioning,
      mainOffer: brand(name).main,
      industry: research.industry,
      buyer: research.buyer,
      items: research.items.map((item) => `${item.id}: ${item.point}`),
    }),
  });
  const text = result.text;
  const json = firstJsonObject(text);
  if (!json)
    throw new Error(
      `research judge gave no JSON (${result.finishReason}): ${text.slice(0, 200)}`,
    );
  // Item ids are sometimes written bare ([i21, i25]).
  const verdict = judgeSchema.parse(
    JSON.parse(
      json.replace(/(?<=[[,]\s*)([a-z]+:?[a-z]*\d+)(?=\s*[\],])/gi, '"$1"'),
    ),
  );
  const duplicates = verdict.duplicates.reduce(
    (sum, group) => sum + Math.max(0, group.length - 1),
    0,
  );
  const total = research.items.length;
  const onTopic = total - verdict.offTopic.length;
  return {
    total,
    onTopicShare: total ? onTopic / total : 0,
    duplicateShare: total ? duplicates / total : 0,
    distinctOnTopic: Math.max(0, onTopic - duplicates),
    offTopicExamples: research.items
      .filter((item) => verdict.offTopic.includes(item.id))
      .slice(0, 4)
      .map((item) => item.point.slice(0, 160)),
  };
}

async function researchRun(name: string, model: string, run: number) {
  const file = corpusFile(name);
  const corpus: CorpusEntry[] = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : [];
  lab.search = async (query) => retrieve(corpus, query);
  const base = join(out, "research", `${slug(name)}-${slug(model)}-${run}`);
  await measure(name, model, run, async () => {
    const bucket = lab.als.getStore()!;
    let research: CmoIndustryResearch | null;
    let ms: number;
    // A run already researched is judged again from what it saved.
    if (rejudge && existsSync(`${base}.usage.json`)) {
      research = JSON.parse(readFileSync(`${base}.json`, "utf8"));
      const saved = JSON.parse(readFileSync(`${base}.usage.json`, "utf8"));
      Object.assign(bucket.byModel, saved.usage);
      ms = saved.ms;
    } else {
      const started = performance.now();
      research = await researchCmoIndustry(cuso(name), new Date(), {
        contentLanguage: brand(name).contentLanguage ?? null,
      });
      ms = Math.round(performance.now() - started);
      if (!research) throw new Error("no research");
      writeFileSync(`${base}.json`, JSON.stringify(research, null, 2));
      writeFileSync(
        `${base}.usage.json`,
        JSON.stringify({ usage: bucket.byModel, ms }),
      );
    }
    if (!research) throw new Error("no research");
    const judgeBucket: Bucket = { brand: name, byModel: {}, llmCalls: 0 };
    const judged = await lab.als.run(judgeBucket, () =>
      judgeResearch(name, research),
    );
    return {
      ms,
      accepted:
        judged.onTopicShare >= 0.75 &&
        judged.duplicateShare <= 0.15 &&
        judged.distinctOnTopic >= 50,
      detail: {
        ...judged,
        buckets: Object.fromEntries(
          [
            "news_shifts",
            "buyer_debates",
            "practical_craft",
            "stats_benchmarks",
          ].map((bucket) => [
            bucket,
            research.items.filter((item) => item.bucket === bucket).length,
          ]),
        ),
        gaps: research.gaps,
        judgeUsd: Object.values(judgeBucket.byModel).reduce(
          (sum, line) => sum + line.costUsd,
          0,
        ),
      },
    };
  });
}

async function seedCorpus(name: string) {
  const file = corpusFile(name);
  if (existsSync(file)) return;
  const corpus: CorpusEntry[] = [];
  lab.search = async (query) => {
    const found = await webSearch(query);
    corpus.push({ query, results: found.results });
    return found;
  };
  lab.swap = new Map();
  const bucket: Bucket = { brand: name, byModel: {}, llmCalls: 0, seed: true };
  await lab.als
    .run(bucket, () => researchCmoIndustry(cuso(name), new Date()))
    .catch(() => null);
  writeFileSync(file, JSON.stringify(corpus, null, 2));
  saveSpend();
  say(
    `SEED ${name}: ${corpus.length} searches, ${corpus.reduce((sum, entry) => sum + entry.results.length, 0)} results`,
  );
}

// --- strategy ---------------------------------------------------------------

/** The industry research the strategy reads: Sol's first finished run. */
function frozenResearch(name: string): CmoIndustryResearch | null {
  const path = join(
    process.env.BAKEOFF_RESEARCH_OUT ?? out,
    "research",
    `${slug(name)}-${slug(SOL)}-1.json`,
  );
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as CmoIndustryResearch)
    : null;
}

const STEP_BUDGET_MS = 250_000;
const REPAIR_MIN_MS = 70_000;

async function strategyRun(name: string, model: string, run: number) {
  const target = cuso(name);
  lab.cuso = target;
  const one = brand(name);
  await requestCmoStrategy({
    userId: "lab",
    projectId: target.projectId,
    ...(one.siteLanguage ? { siteLanguage: one.siteLanguage } : {}),
  } as Parameters<typeof requestCmoStrategy>[0]);
  const brief = cmoStrategyBrief(lab.turnMessage);
  if (!brief) throw new Error(`No strategy brief for ${name}`);
  const version = getSokoBotVersion(CMO_SOKO_BOT_VERSION_ID);
  const rules = cmoStrategyRules(version.skills);
  const now = new Date();
  const sources: CmoContextSources = {
    cuso: target,
    versionId: CMO_SOKO_BOT_VERSION_ID,
    strategyVersion: null,
    strategy: null,
    brandBrain: parseBrandBrain(target.brandBrain),
    project: null,
    designMd: null,
    brandPictures: [],
    reports: [],
    competitorMoves: [],
    channels: [],
    existingAccounts: [],
    subscriptionActive: false,
    sitePages: null,
    industry: frozenResearch(name),
  };
  const context = fitCmoMarketingContext(
    fullCmoMarketingContext(sources, now),
    now,
  ) as Record<string, unknown>;
  await measure(name, model, run, async () => {
    // BAKEOFF_EXTRA_MS gives a slow model more than Cuso's 250-second step,
    // to see whether it fails on time or on quality. Not for the grid.
    const startedAt = Date.now() + Number(process.env.BAKEOFF_EXTRA_MS ?? 0);
    const requestedLanguage = cmoRequestedLanguage(brief);
    const gtm = cmoUsesGtmChannelWeighting(version);
    const memo = await generateCmoStrategyMemo({
      brief,
      context,
      ownerDirectives: extractCmoOwnerDirectives(null),
      startedAt,
      stepBudgetMs: STEP_BUDGET_MS,
      turnId: "lab",
      sessionId: "lab",
      projectId: target.projectId,
    });
    const system = cmoStrategyStepSystem(version, {
      gtmChannelWeighting: gtm,
      patch: false,
    });
    const messages: ModelMessage[] = [
      {
        role: "user",
        content: cmoStrategyStepPrompt(brief, context, {
          requestedLanguage: requestedLanguage ?? null,
          ...(gtm ? { gtmChannelWeighting: true } : {}),
          ...(cmoUsesMarketingCouncil(version)
            ? { marketingCouncil: true }
            : {}),
          ...(memo?.memo ? { strategyMemo: memo.memo } : {}),
        }),
      },
    ];
    const step = { startedAt, input: { turnId: "lab", sessionId: "lab" } };
    const first = await answer(step, system, messages);
    let last = first.message;
    let repairs = 0;
    let refused = 0;
    let saved: MarketingStrategyPlan | null = null;
    const result = await cmoRepairLoop({
      part: "all",
      first,
      save: async (round, strategy, issues) => {
        const refuse = (problems: string[]) => {
          refused += 1;
          return { versionId: null, problems };
        };
        if (issues.length > 0) return refuse([...issues]);
        const pillars = cmoNonStandardPillarProblems(
          strategy.pillars ?? [],
          requestedLanguage ?? strategy.contentLanguage,
        );
        if (pillars.length > 0) return refuse(pillars);
        const parsed = parseMarketingPlan(
          withPlanFormats(strategy as Parameters<typeof withPlanFormats>[0]),
        );
        if (!parsed) return refuse(["the strategy does not parse as a plan"]);
        // saveCmoStrategy's withMonthShape: a new month of examples only.
        const plan: MarketingStrategyPlan = rules.examplesOnly
          ? { ...parsed, monthWriter: { state: "examples", attempts: 0 } }
          : parsed;
        const broken = cmoPlanRulesBrokenSince(plan, null);
        if (broken.length > 0)
          return refuse(
            refusalProblems(
              [
                "save_strategy saved nothing: the strategy breaks a hard rule. Fix each one and save again.",
                ...broken.map((problem) => `- ${problem}`),
              ].join("\n"),
            ),
          );
        saved = plan;
        return {
          versionId: `lab-${round}`,
          problems: cmoPlanProblemsSince(plan, null, {
            ...rules,
            fresh: true,
            ownerRequestedSkip: false,
            connectedNetworks: [],
          }),
        };
      },
      mayRepair: () =>
        STEP_BUDGET_MS - (Date.now() - startedAt) >= REPAIR_MIN_MS,
      repair: async (round, problems) => {
        repairs += 1;
        const call = last.find((message) => message.role === "assistant");
        const toolCall = (
          Array.isArray(call?.content) ? call.content : []
        ).find((item) => item.type === "tool-call");
        const prompt = cmoStrategyRepairPrompt(
          problems,
          round,
          requestedLanguage,
          context.brandBrain as never,
        );
        messages.push(
          ...last,
          toolCall?.type === "tool-call"
            ? {
                role: "tool",
                content: [
                  {
                    type: "tool-result",
                    toolCallId: toolCall.toolCallId,
                    toolName: toolCall.toolName,
                    output: { type: "text", value: prompt },
                  },
                ],
              }
            : { role: "user", content: prompt },
        );
        const repaired = await answer(step, system, messages);
        last = repaired.message;
        return repaired;
      },
    });
    const plan = saved as MarketingStrategyPlan | null;
    const brandFindings = plan
      ? findings(strategyChecks(one, plan, rules).checks)
      : ["no plan saved"];
    const left = result.state === "saved" ? result.left : [result.reason];
    if (plan)
      writeFileSync(
        join(out, "strategy", `${slug(name)}-${slug(model)}-${run}.json`),
        JSON.stringify(plan, null, 2),
      );
    return {
      accepted:
        result.state === "saved" &&
        left.length === 0 &&
        brandFindings.length === 0,
      retries: repairs,
      detail: {
        state: result.state,
        repairs,
        refusedSaves: refused,
        memo: Boolean(memo?.memo),
        reviewProblemsLeft: left.slice(0, 6),
        brandFindings,
        examples: plan?.calendar.length ?? 0,
        pillars: plan?.pillars.map((pillar) => pillar.name),
        industryRead: Boolean(sources.industry),
      },
    };
  });
}

// --- pictures ---------------------------------------------------------------

interface BrandKit {
  facts: string[];
  summary: string;
  colours: string[];
  fonts: string[];
  darkSurface: boolean;
  assets: Record<string, Buffer>;
  descriptions: Record<string, string>;
}

/** The brand's look, logo and a home-page capture, read once and kept. */
async function brandKit(name: string): Promise<BrandKit> {
  const dir = join(out, "brands", slug(name));
  const saved = join(dir, "kit.json");
  if (existsSync(saved)) {
    const kit = JSON.parse(readFileSync(saved, "utf8")) as Omit<
      BrandKit,
      "assets"
    > & { assetNames: string[] };
    return {
      ...kit,
      assets: Object.fromEntries(
        kit.assetNames.map((asset) => [asset, readFileSync(join(dir, asset))]),
      ),
    };
  }
  mkdirSync(dir, { recursive: true });
  const url = brand(name).url;
  const visual = await readBrandVisual(url);
  const assets: Record<string, Buffer> = {};
  const descriptions: Record<string, string> = {};
  let text = "";
  let description = "";
  await withBrowser(async (browser) => {
    const shot = await capturePage(browser, url, { ...DESKTOP, read: true });
    // A site that refuses the browser: the Brand Brain's words stand in.
    if (!shot) {
      const brain = parseBrandBrain(BRAINS[name]);
      description = brain?.summary ?? "";
      text = [
        brain?.reveal?.positioning,
        ...(brain?.offers ?? []).map((offer) => `${offer.name}: ${offer.what}`),
      ]
        .filter(Boolean)
        .join("\n");
      return;
    }
    assets["site-1.png"] = await sharp(shot.screenshot).png().toBuffer();
    descriptions["site-1.png"] =
      `Desktop capture of the home page: ${shot.title}`;
    text = shot.text ?? "";
    description = shot.description ?? "";
  });
  if (visual.logoUrl) {
    const bytes = Buffer.from(
      await (await fetch(visual.logoUrl)).arrayBuffer(),
    );
    assets["logo.png"] = await sharp(bytes, { density: 300 })
      .resize({ width: 900, withoutEnlargement: true })
      .png()
      .toBuffer();
    descriptions["logo.png"] = "Official brand logo";
  }
  const background = visual.backgroundColor?.replace("#", "") ?? "ffffff";
  const kit = {
    facts: [
      ...new Set(
        `${description}\n${text}`
          .split(/\n+|(?<=[.!?])\s+/)
          .map((line) => line.trim())
          .filter((line) => line.length >= 30 && line.length <= 220),
      ),
    ].slice(0, 14),
    summary: (description || text).slice(0, 600),
    colours: visual.colors.slice(0, 5),
    fonts: visual.fonts.slice(0, 3),
    darkSurface:
      /^[0-9a-f]{6}$/i.test(background) &&
      (Number.parseInt(background.slice(0, 2), 16) +
        Number.parseInt(background.slice(2, 4), 16) +
        Number.parseInt(background.slice(4, 6), 16)) /
        3 <
        96,
    descriptions,
  };
  for (const [asset, png] of Object.entries(assets))
    writeFileSync(join(dir, asset), png);
  writeFileSync(
    saved,
    JSON.stringify({ ...kit, assetNames: Object.keys(assets) }, null, 2),
  );
  return { ...kit, assets };
}

async function pieceRun(name: string, model: string, run: number) {
  const kit = await brandKit(name);
  const brief = PIECE_BRIEFS[name];
  if (!brief) throw new Error(`No picture brief for ${name}`);
  await measure(name, model, run, async () => {
    const piece = await runPieceHarness({
      jobId: `bakeoff-${slug(name)}-${run}`,
      mode: "still",
      brief,
      channel: "instagram",
      format: "image",
      width: 1080,
      height: 1350,
      verifiedFacts: [brief, ...kit.facts],
      brand: {
        businessName: name,
        website: brand(name).url,
        brandSummary: kit.summary,
        contentLanguage: "English",
        colours: kit.colours,
        fonts: kit.fonts,
        darkSurface: kit.darkSurface,
      },
      assets: kit.assets,
      assetDescriptions: kit.descriptions,
      model,
    });
    const file = `${slug(name)}-${slug(model)}-${run}.png`;
    const png = piece.frames[0]!.png;
    writeFileSync(join(out, "pieces", file), png);
    // A copy change clears the harness's reviews; the final frame then gets
    // one Sonnet review here, outside the job's cost.
    const checkBucket: Bucket = { brand: name, byModel: {}, llmCalls: 0 };
    const review =
      piece.manifest.claudeReview ??
      (await lab.als.run(checkBucket, async () =>
        reviewStillOrCarouselWithClaude({
          previewPngs: [
            { label: "Finished still", png: await makeVisionPreview(png) },
            { label: "375px phone preview", png: await mobilePreviewPng(png) },
          ],
          caption: piece.copy.caption,
          headline: piece.copy.headline ?? "",
          brief,
          brandName: name,
          contentLanguage: "English",
        }),
      ));
    const p0 = review.findings.filter((finding) => finding.severity === "p0");
    return {
      accepted: p0.length === 0 && review.craftScore >= 6,
      retries: Math.max(0, piece.renders - 1),
      detail: {
        file,
        renders: piece.renders,
        copyDrafts: piece.manifest.copyDrafts,
        usedPhoto: piece.usedPhoto,
        craftScore: review.craftScore,
        reviewPass: review.pass,
        reviewedAfter: !piece.manifest.claudeReview,
        checkUsd: Object.values(checkBucket.byModel).reduce(
          (sum, line) => sum + line.costUsd,
          0,
        ),
        p0: p0.map((finding) => finding.detail.slice(0, 160)),
        headline: piece.copy.headline ?? null,
        // In full: the review job hands it to the reviewer.
        caption: piece.copy.caption,
        harnessUsd: piece.settledUsd,
      },
    };
  });
}

// --- reviewer ---------------------------------------------------------------

interface Label {
  file: string;
  label: "good" | "bad";
  why: string;
  brand: string;
  brief: string;
  headline: string;
  caption: string;
}

async function reviewRun(item: Label, model: string, run: number) {
  const png = readFileSync(join(out, item.file));
  await measure(item.file, model, run, async () => {
    const verdict = await reviewStillOrCarouselWithClaude({
      previewPngs: [
        {
          label: `Finished still (${item.file})`,
          png: await makeVisionPreview(png),
        },
        {
          label: `375px phone preview (${item.file})`,
          png: await mobilePreviewPng(png),
        },
      ],
      caption: item.caption,
      headline: item.headline,
      brief: item.brief,
      brandName: item.brand,
      contentLanguage: "English",
    });
    const p0 = verdict.findings.filter((finding) => finding.severity === "p0");
    const ships = p0.length === 0 && verdict.craftScore >= 6;
    return {
      accepted: ships === (item.label === "good"),
      detail: {
        label: item.label,
        ships,
        craftScore: verdict.craftScore,
        pass: verdict.pass,
        p0: p0.map(
          (finding) => `${finding.category}: ${finding.detail.slice(0, 140)}`,
        ),
      },
    };
  });
}

// --- report -----------------------------------------------------------------

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function report() {
  const records = readFileSync(resultsFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RunRecord);
  const lines: string[] = [];
  for (const kind of ["strategy", "piece", "research", "review"]) {
    const ofJob = records.filter((record) => record.job === kind);
    if (ofJob.length === 0) continue;
    lines.push(
      `\n## ${kind}\n`,
      kind === "review"
        ? "| Model | Items | Agrees with label | Bad caught | Good passed | $ total | Median s |"
        : "| Model | Brand | Runs | Accepted | $ total | $ per accepted | Median s | Retries | Tokens in / cached / out / reasoning |",
      kind === "review"
        ? "| --- | --- | --- | --- | --- | --- | --- |"
        : "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    const contenders = [...new Set(ofJob.map((record) => record.model))];
    for (const model of contenders) {
      const mine = ofJob.filter((record) => record.model === model);
      if (kind === "review") {
        const bad = mine.filter((record) => record.detail.label === "bad");
        const good = mine.filter((record) => record.detail.label === "good");
        lines.push(
          `| ${model} | ${mine.length} | ${mine.filter((r) => r.accepted).length}/${mine.length} | ${bad.filter((r) => !r.detail.ships).length}/${bad.length} | ${good.filter((r) => r.detail.ships).length}/${good.length} | ${mine.reduce((s, r) => s + r.costUsd, 0).toFixed(3)} | ${(median(mine.map((r) => r.ms)) / 1000).toFixed(0)} |`,
        );
        continue;
      }
      const groups = [
        ...[...new Set(mine.map((record) => record.brand))].map((name) => ({
          name,
          rows: mine.filter((record) => record.brand === name),
        })),
        { name: "**all**", rows: mine },
      ];
      for (const { name, rows } of groups) {
        const accepted = rows.filter((record) => record.accepted).length;
        const total = rows.reduce((sum, record) => sum + record.costUsd, 0);
        const sum = (key: keyof Usage) =>
          rows.reduce(
            (s, record) =>
              s +
              Object.values(record.usage).reduce((t, line) => t + line[key], 0),
            0,
          );
        lines.push(
          `| ${model} | ${name} | ${rows.length} | ${accepted} | ${total.toFixed(3)} | ${accepted ? (total / accepted).toFixed(3) : "none accepted"} | ${(median(rows.map((record) => record.ms)) / 1000).toFixed(0)} | ${rows.reduce((s, record) => s + record.retries, 0)} | ${sum("inputTokens")} / ${sum("cachedInputTokens")} / ${sum("outputTokens")} / ${sum("reasoningTokens")} |`,
        );
      }
    }
  }
  const total = records.reduce((sum, record) => sum + record.costUsd, 0);
  lines.push(
    `\nRecorded run spend: $${total.toFixed(2)}; folder spend: $${spentSoFar().toFixed(2)}`,
  );
  say(lines.join("\n"));
}

it.skipIf(!job || !out)("runs the bakeoff", async () => {
  for (const dir of ["corpus", "research", "strategy", "pieces"])
    mkdirSync(join(out, dir), { recursive: true });
  spendAtStart = spentSoFar();
  if (job === "report") return report();
  if (job === "review") {
    const labels = JSON.parse(
      readFileSync(join(out, "labels.json"), "utf8"),
    ) as Label[];
    for (let run = 1; run <= runs; run++)
      for (const model of models)
        for (const item of labels) await reviewRun(item, model, run);
    return;
  }
  if (job === "research" && seed) {
    for (const name of brandNames) await seedCorpus(name);
    return;
  }
  const one = { research: researchRun, strategy: strategyRun, piece: pieceRun }[
    job as "research" | "strategy" | "piece"
  ];
  if (!one) throw new Error(`Unknown BAKEOFF_JOB ${job}`);
  for (let run = 1; run <= runs; run++)
    for (const model of models)
      for (const name of brandNames) await one(name, model, run);
});

/** The first balanced {...} in a reply that may carry text after it. */
function firstJsonObject(text: string): string {
  const start = text.indexOf("{");
  if (start < 0) return "";
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return text.slice(start, index + 1);
  }
  return text.slice(start);
}

const COUNT_KEYS = new Set(["maxLength", "minLength", "maxItems", "minItems"]);

function withoutCounts(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutCounts);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      if (key === "properties" && value && typeof value === "object")
        return [
          [
            key,
            Object.fromEntries(
              Object.entries(value).map(([name, inner]) => [
                name,
                withoutCounts(inner),
              ]),
            ),
          ],
        ];
      return COUNT_KEYS.has(key) && typeof value === "number"
        ? []
        : [[key, withoutCounts(value)]];
    }),
  );
}
