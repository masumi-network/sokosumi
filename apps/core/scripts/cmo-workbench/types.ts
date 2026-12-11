import type { BrandBrain, MarketingStrategyPlan } from "@sokosumi/soko-bot";
import type { CmoSitePage } from "@/services/cmo-site-index";

export type StepId =
  | "step0"
  | "step1"
  | "step2"
  | "step3"
  | "step4"
  | "step5"
  | "step6"
  | "step7"
  | "step8"
  | "step9"
  | "step10"
  | "step11";

export type StepStatus =
  | "pending"
  | "running"
  | "done"
  | "cached"
  | "skipped"
  | "error";

export interface StepCheck {
  name: string;
  passed: boolean;
  detail?: string;
}

export interface StepPromptCapture {
  label: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  rawOutput: unknown;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
}

export interface StepRecord {
  id: StepId;
  index: number;
  title: string;
  subtitle: string;
  sourceFiles: string[];
  model: string;
  status: StepStatus;
  fromCache?: boolean;
  startedAt?: string;
  finishedAt?: string;
  durationMs: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  prompts: StepPromptCapture[];
  input?: unknown;
  output?: unknown;
  checks: StepCheck[];
  error?: string;
}

export interface HookCandidateTrace {
  angle: string;
  hook: string;
  score: number;
}

export interface PostTrace {
  id: string;
  day: number;
  date: string;
  channel: string;
  format: string;
  pillar: string;
  approach: string;
  funnel: string;
  formatBlueprint?: {
    id: string;
    name: string;
    archetype: string;
    lengthClass: string;
    structure: string;
    visualShape: string;
  };
  story?: {
    id: string;
    headline: string;
    coreStance: string;
    subAngle: string;
  };
  brief?: {
    topic: string;
    goal: string;
    hook: string;
    angle?: string;
    proof?: string;
    visual?: string;
  };
  productContextPaths: string[];
  productContextChars: number;
  writer?: {
    model: string;
    ideaTension: string | null;
    hookCandidates: HookCandidateTrace[];
    winningHook: string | null;
    rawDraft: string;
    firstComment: string | null;
    script: string | null;
  };
  editorialGate?: {
    model: string;
    selfAudit: string | null;
    finalDraft: string;
    changed: boolean;
    validationError: string | null;
    preflightErrors: string[];
    bannedPhrases: string[];
    hasEmDash: boolean;
    hasFirstCommentLeakOnX: boolean;
    charCount: number;
  };
  visual?: {
    enabled: boolean;
    model: string;
    prompt: string;
    imageUrl?: string | null;
    error?: string | null;
  };
  jev?: {
    passed: boolean;
    followsSkill: boolean;
    soundsLikeBrand: boolean;
    pillar: string | null;
    missed: string[];
    problems: string[];
  };
}

export interface EvalScorecard {
  totalPosts: number;
  preflightPassCount: number;
  preflightPassRate: number;
  jevCheckedCount: number;
  jevPassCount: number;
  jevPassRate: number | null;
  eduTotalCount: number;
  eduPitchFreeCount: number;
  eduPitchFreeRate: number | null;
  xTotalCount: number;
  xMicroCount: number;
  xShortCount: number;
  xMediumCount: number;
  uniqueFormatsCount: number;
  triviaLeakCount: number;
  emDashCount: number;
  bannedPhraseCount: number;
  xFirstCommentLeakCount: number;
  totalCostUsd: number;
  totalDurationMs: number;
}

export interface WorkbenchIndustryItem {
  id: string;
  kind: "competitor" | "problem" | "trend" | "news";
  bucket:
    | "stats_benchmarks"
    | "buyer_debates"
    | "news_shifts"
    | "practical_craft";
  point: string;
  date: string;
  sourceTitle: string;
  sourceUrl: string;
  isTrap?: boolean;
}

export interface WorkbenchBrandPreset {
  id: string;
  label: string;
  businessName: string;
  websiteUrl: string;
  description: string;
  sitePages: CmoSitePage[];
  pageNotes: Record<string, string>;
  brandBrain: BrandBrain;
  strategy: MarketingStrategyPlan;
  industryItems: WorkbenchIndustryItem[];
  dailyNewsLines: string[];
  competitorLines: string[];
  searchQueryLines: string[];
  pastWinnerLines: string[];
}

export interface WorkbenchRunConfig {
  presetId: string;
  customUrl?: string;
  customBusinessName?: string;
  sampleSize: number;
  startFromStep: number;
  baseRunId?: string;
  includeTriviaTraps: boolean;
  runJevGuardrail: boolean;
  enableVisuals: boolean;
  maxVisuals: number;
  models: {
    storyBank: string;
    calendar: string;
    writer: string;
    editorialGate: string;
  };
  promptOverrides?: {
    storyBankSystem?: string;
    writerSystemAppend?: string;
    editorialGateSystemAppend?: string;
  };
  triggerReason?: string;
}

export interface WorkbenchCheckpoint {
  businessName: string;
  websiteUrl: string;
  sitePages: CmoSitePage[];
  pageNotes: Record<string, string>;
  brandBrain: BrandBrain;
  strategy: MarketingStrategyPlan;
  industryItems: WorkbenchIndustryItem[];
  dailyNewsLines: string[];
  competitorLines: string[];
  searchQueryLines: string[];
  pastWinnerLines: string[];
  slots?: unknown[];
  formatMap?: Record<string, unknown>;
  storyBank?: unknown;
  rejectedSourceIds?: string[];
  filteredIndustryItems?: WorkbenchIndustryItem[];
  storyAssignments?: Record<string, unknown>;
  calendarEntries?: unknown[];
  productContextByPiece?: Record<
    string,
    { paths: string[]; excerpt: string; chars: number }
  >;
  writtenPieces?: unknown[];
  humanizedPieces?: unknown[];
  visualsByPiece?: Record<
    string,
    { prompt: string; imageUrl?: string | null; error?: string | null }
  >;
}

export interface WorkbenchRun {
  id: string;
  createdAt: string;
  finishedAt?: string;
  status: "running" | "done" | "error" | "stopped";
  gitBranch: string;
  gitCommit: string;
  dirtyFiles: string[];
  config: WorkbenchRunConfig;
  steps: StepRecord[];
  posts: PostTrace[];
  scorecard: EvalScorecard | null;
  checkpoint: WorkbenchCheckpoint;
  error?: string;
}

export type WorkbenchStreamEvent =
  | { type: "run-started"; run: WorkbenchRun }
  | { type: "step-update"; runId: string; step: StepRecord }
  | { type: "progress"; runId: string; stepId: StepId; message: string }
  | { type: "posts-update"; runId: string; posts: PostTrace[] }
  | { type: "run-finished"; run: WorkbenchRun }
  | {
      type: "file-changed";
      file: string;
      mappedStep: number;
      mappedStepId: StepId;
      timestamp: string;
    };

export const STEP_DEFINITIONS: ReadonlyArray<{
  id: StepId;
  index: number;
  title: string;
  subtitle: string;
  sourceFiles: string[];
}> = [
  {
    id: "step0",
    index: 0,
    title: "URL Crawl & Site Pages",
    subtitle: "Fetch live pages and extract structured product facts",
    sourceFiles: [
      "apps/core/src/services/cmo-site-pages.service.ts",
      "apps/core/src/services/cmo-site-index.ts",
    ],
  },
  {
    id: "step1",
    index: 1,
    title: "Brand Brain Synthesis",
    subtitle: "Build verified positioning, offers, voice rules, and checks",
    sourceFiles: [
      "apps/core/src/services/brand-brain.service.ts",
      "apps/core/src/services/evals/cmo-brand-checks.ts",
    ],
  },
  {
    id: "step2",
    index: 2,
    title: "Industry & Daily News",
    subtitle: "Assemble market evidence, buyer debates, and trivia traps",
    sourceFiles: [
      "apps/core/src/services/cmo-industry.service.ts",
      "apps/core/src/services/cmo-daily-news.service.ts",
    ],
  },
  {
    id: "step3",
    index: 3,
    title: "Monthly Strategy",
    subtitle: "Pillars, approach mix, channels, offer, and strategy checks",
    sourceFiles: [
      "apps/core/src/services/cmo-strategy.service.ts",
      "apps/core/src/services/evals/cmo-brand-checks.ts",
    ],
  },
  {
    id: "step4",
    index: 4,
    title: "Slots & 100-Format Library",
    subtitle:
      "Deterministic calendar slots, voice profile, and format blueprints",
    sourceFiles: [
      "apps/core/src/services/cmo-month-slots.ts",
      "apps/core/src/services/cmo-post-formats.ts",
    ],
  },
  {
    id: "step5",
    index: 5,
    title: "Pass A: Story Bank & Trivia Filter",
    subtitle:
      "Synthesize Big Ideas and strip rejectedSourceIds before planning",
    sourceFiles: [
      "apps/core/src/services/cmo-story-bank.service.ts",
      "apps/core/src/services/cmo-story-bank-schema.ts",
    ],
  },
  {
    id: "step6",
    index: 6,
    title: "Pass B: Calendar Briefs",
    subtitle: "Turn stories and filtered facts into per-slot channel briefs",
    sourceFiles: ["apps/core/src/services/cmo-month-calendar.service.ts"],
  },
  {
    id: "step7",
    index: 7,
    title: "Product Context Loader",
    subtitle: "Map each post to crawled site page excerpts for exact grounding",
    sourceFiles: ["apps/core/src/services/cmo-product-context.service.ts"],
  },
  {
    id: "step8",
    index: 8,
    title: "Step 5A: Writer & Hook Tournament",
    subtitle: "Generate 6 scored hooks per post and draft in assigned format",
    sourceFiles: [
      "apps/core/src/services/soko-bot-runtime/cmo-month-writer.ts",
      "apps/core/src/services/soko-bot-runtime/cmo-month-points.ts",
    ],
  },
  {
    id: "step9",
    index: 9,
    title: "Step 5B: Editorial Gate & Preflight",
    subtitle: "Sections 4-5 polish, selfAudit, and deterministic copy checks",
    sourceFiles: [
      "apps/core/src/services/soko-bot-runtime/cmo-post-humanizer.ts",
      "apps/core/src/lib/social-post-writing.ts",
    ],
  },
  {
    id: "step10",
    index: 10,
    title: "Visuals (Muse Image)",
    subtitle:
      "Build visual brief and optionally render live meta/muse-image art",
    sourceFiles: [
      "apps/core/src/services/cmo-pictures.service.ts",
      "apps/core/src/services/cmo-picture-style.service.ts",
    ],
  },
  {
    id: "step11",
    index: 11,
    title: "Step 6: Jev Guardrails & Scorecard",
    subtitle: "Independent factual, voice, and clean-copy guardrail audit",
    sourceFiles: ["apps/core/src/services/cmo-month-review.service.ts"],
  },
];
