import assert from "node:assert/strict";
import {
  CMO_NATURAL_WRITING,
  type CmoCalendarEntry,
  cmoGtmChannelTierGuidance,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  marketingStrategyPlanSchema,
  normalizeCmoChannelKey,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as envMod from "@/config/env";
import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import { type CmoPiece } from "@/services/cmo-production.service";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";

const m = vi.hoisted(() => ({
  generateText: vi.fn(),
  modelRequest: vi.fn(),
  evaluateWithJev: vi.fn(),
  append: vi.fn(),
  turnFindUnique: vi.fn(),
  toolCallFindMany: vi.fn(),
  readCmoProduction: vi.fn(),
  findStyleReferences: vi.fn(),
  getSocialPost: vi.fn(),
  startCmoProduction: vi.fn(),
  draftProblems: vi.fn(),
  chargeCheck: vi.fn(),
  runTextPieceHarness: vi.fn(),
  loadCmoProductionTurnSnapshot: vi.fn(),
  referenceFindMany: vi.fn(),
  styles: { on: true },
  pages: [] as unknown[],
  brain: null as Record<string, unknown> | null,
  industry: null as Record<string, unknown> | null,
  toolTimeoutMs: 115_000,
}));

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: m.generateText,
}));
vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: (opts: unknown) => {
    m.modelRequest(opts);
    return { model: "test-model" };
  },
}));
vi.mock("@/lib/soko-bot/jev", async (original) => ({
  ...(await original<typeof import("@/lib/soko-bot/jev")>()),
  evaluateWithJev: m.evaluateWithJev,
}));
vi.mock("@/lib/soko-bot/turn-loop", () => ({
  RuntimeEventLog: class {
    append = m.append;
  },
  runtimeEvent: (type: string, data: unknown) => ({ type, data }),
  sokoBotToolCallTimeoutMs: () => m.toolTimeoutMs,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotTurn: { findUnique: m.turnFindUnique },
    sokoBotToolCall: { findMany: m.toolCallFindMany },
    referenceImage: { findMany: m.referenceFindMany },
  },
}));
vi.mock("@/services/brand-brain.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/brand-brain.service")>();
  return {
    ...actual,
    getBrandBrain: async () => (m.brain ? { body: m.brain } : null),
    parseBrandBrain: (body: unknown) => body ?? null,
    compactBrandBrain: () => null,
  };
});
vi.mock("@/services/cmo-brand-media.service", () => ({
  listCmoBrandPictures: async () => [
    { fileId: "file-home", alt: "Home", kind: "page" },
    { fileId: "file-section", alt: "Product detail", kind: "section" },
  ],
  readCmoResearchJson: async () => null,
  readCmoResearchTextsByFileIds: async () => new Map(),
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  startCmoProduction: m.startCmoProduction,
  findCusoForBot: async () => ({
    sokoBotId: "bot-1",
    projectId: "project-1",
    businessName: "nmkr.io",
    websiteUrl: "https://nmkr.io",
    brandBrain: m.brain,
  }),
}));
vi.mock("@/services/cmo-production.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-production.service")>()),
  cmoConnectedChannels: async () => new Set(["x"]),
  readCmoProduction: async (...args: unknown[]) => {
    const read = await m.readCmoProduction(...args);
    return {
      strategyPieces: read.pieces ?? read.pending,
      activeVideoHarnessIds: new Set<string>(),
      ...read,
    };
  },
}));
vi.mock("@/services/reference-library.service", async (original) => ({
  ...(await original<typeof import("@/services/reference-library.service")>()),
  findStyleReferences: m.findStyleReferences,
  referenceLibraryAvailable: () => m.styles.on,
}));
vi.mock("@/services/cmo-plan-review.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-plan-review.service")>()),
  cmoDraftProblems: m.draftProblems,
}));
vi.mock("./cmo", () => ({
  chargeCheck: m.chargeCheck,
  loadCmoProductionTurnSnapshot: m.loadCmoProductionTurnSnapshot,
}));
// No site captured and no industry research yet.
vi.mock("@/services/cmo-site-pages.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-site-pages.service")>()),
  readCmoSitePages: async () => (m.pages.length ? { pages: m.pages } : null),
}));
vi.mock("@/services/cmo-industry.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-industry.service")>()),
  readCmoIndustry: async () => m.industry,
}));
vi.mock("@/services/cmo-trend-packet.service", () => ({
  buildChannelTrendFormatMap: async () => new Map<string, string>(),
}));
vi.mock("@/services/social-posts.service", () => ({
  getSocialPost: m.getSocialPost,
}));
vi.mock("@/services/cmo-piece-harness.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-piece-harness.service")>()),
  runTextPieceHarness: m.runTextPieceHarness,
}));

import { X_SINGLE_POST_GUIDE } from "@/services/cmo-post-formats";
import { feedImageDirection } from "@/services/cmo-visual-mix";
import {
  clipTalkingVoice,
  cmoBriefFirstCommentUrl,
  cmoChunkPrompt,
  cmoChunkProof,
  cmoCompactChannelSkill,
  cmoHandedBackIds,
  cmoMonthWriterBudgetMs,
  cmoPrimaryWriterChunks,
  cmoShortOf,
  cmoWriterChunks,
  cmoWriterModelConfig,
  cmoWriterModelTimeoutMs,
  cmoWriterSystem,
  cmoWrittenChunkSchema,
  compactSystemSitePageLines,
  selectWriterIndustryItems,
  writeCmoMonthPieces,
} from "./cmo-month-writer";
import { type RuntimeOperations } from "./operations";

const strategy = {
  summary: "Launch on Cardano",
  contentLanguage: "English",
  pillars: [{ name: "Launch", share: 100 }],
  mix: [{ approach: "educational", share: 100 }],
  campaigns: [],
  calendar: [] as unknown[],
};

function piece(id: string, extra: Partial<CmoPiece> = {}): CmoPiece {
  return {
    id,
    date: "2026-11-21",
    channel: "x",
    format: "post",
    title: `Title ${id}`,
    status: "idea",
    approach: "educational",
    pillar: "Launch",
    media: [],
    ...extra,
  } as CmoPiece;
}

function written(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    onlyUs: "NMKR Studio",
    ideaTension: null,
    hookCandidates: null,
    openingAngles: null,
    offerDestination: null,
    draft: `Words of ${id}`,
    firstComment: null,
    visual: null,
    visualFileIds: null,
    slides: null,
    styleLook: null,
    pictureKind: null,
    purpose: null,
    headline: null,
    slideHeadlines: null,
    feedCopy: null,
    script: null,
    presenter: null,
    voice: null,
    languageCode: null,
    shortFormat: null,
    hookLine: null,
    ...extra,
  };
}

const input = {
  turnId: "turn-1",
  sessionId: "session-1",
  toolCallId: "call-1",
  capability: "write_month_pieces",
  input: {},
} as never;
const authorizedTurn = {
  id: "turn-1",
  sokoBotId: "bot-1",
  workspaceId: "ws-1",
  versionId: "cmo-v6",
};
const authorized = { turn: authorizedTurn } as never;

type RecordedToolCall = Omit<
  Parameters<RuntimeOperations["executeTool"]>[0],
  "capability" | "input"
> &
  (
    | {
        capability: "save_strategy";
        input: { strategy: { calendar: CmoCalendarEntry[] } };
      }
    | {
        capability: "update_social_post";
        input: { postId: string; revision: number; text: string };
      }
  );

function runtime(
  refuse: (call: RecordedToolCall) => string | null = () => null,
) {
  const executeTool = vi.fn(async (call: RecordedToolCall) => {
    const reason = refuse(call);
    if (reason) throw new Error(reason);
    return {};
  });
  return { executeTool };
}

function writerRuntime(
  tools: ReturnType<typeof runtime>,
): Pick<RuntimeOperations, "executeTool"> {
  // The month writer only calls save_strategy and update_social_post.
  return { executeTool: (call) => tools.executeTool(call as RecordedToolCall) };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.styles.on = true;
  m.pages = [];
  m.brain = null;
  m.industry = null;
  m.toolTimeoutMs = 115_000;
  m.turnFindUnique.mockResolvedValue({
    clientTurnId: "cmo:production:bot-1:1:1:0",
  });
  m.toolCallFindMany.mockResolvedValue([]);
  m.getSocialPost.mockResolvedValue({ revision: 3 });
  m.draftProblems.mockResolvedValue({ problems: [], costUsd: 0 });
  m.evaluateWithJev.mockImplementation(
    async ({ state }: { state: { points?: { index: number }[] } }) => ({
      answers: new Map(
        (state.points ?? []).map(({ index }) => [
          `p${index}`,
          { type: "boolean", probability: 1 },
        ]),
      ),
      costUsd: 0,
    }),
  );
  m.referenceFindMany.mockResolvedValue([]);
  m.loadCmoProductionTurnSnapshot.mockResolvedValue(null);
  m.findStyleReferences.mockResolvedValue([
    { id: "ref-used" },
    { id: "ref-a" },
    { id: "ref-b" },
  ]);
  // The month as read for its checks and at the end, unless a test says.
  m.readCmoProduction.mockResolvedValue({
    strategy,
    pending: [],
    failedMedia: new Set(),
  });
});

describe("cmoWriterChunks", () => {
  it("chunks pieces per network in date order, three at most", () => {
    const pieces = [
      ...Array.from({ length: 12 }, (_, n) =>
        piece(`x${n}`, { date: `2026-11-${String(30 - n).padStart(2, "0")}` }),
      ),
      piece("li", { channel: "linkedin" }),
    ];
    const chunks = cmoWriterChunks(pieces);
    expect(chunks.map((chunk) => chunk.length)).toEqual([3, 3, 3, 3, 1]);
    expect(chunks[0]![0]!.id).toBe("x11");
    expect(new Set(chunks[4]!.map((one) => one.channel))).toEqual(
      new Set(["linkedin"]),
    );
  });
});

describe("cmoChunkProof", () => {
  it("gives each chunk its own named proof, so chunks written at once do not repeat a customer", () => {
    const proof = ["Deel", "Mintlify", "Ramp", "Linear", "Vercel"];
    const shares = [0, 1, 2].map((chunk) => cmoChunkProof(proof, chunk, 3));
    expect(shares).toEqual([
      ["Deel", "Linear"],
      ["Mintlify", "Vercel"],
      ["Ramp"],
    ]);
    expect(new Set(shares.flat()).size).toBe(proof.length);
    // More chunks than proof: each still gets one, shared as little as can be.
    expect(cmoChunkProof(["Deel", "Mintlify"], 3, 4)).toEqual(["Mintlify"]);
    expect(cmoChunkProof([], 0, 2)).toEqual([]);
  });
});

describe("writeCmoMonthPieces", () => {
  it("works in a production run only", async () => {
    m.turnFindUnique.mockResolvedValue({ clientTurnId: "chat:1" });
    await expect(
      writeCmoMonthPieces(runtime() as never, input, authorized),
    ).rejects.toThrow("production run only");
  });

  it("writes every chunk at once and saves each piece through Cuso's own tools", async () => {
    const pieces = [
      piece("p1"),
      piece("p2", { format: "image" }),
      piece("p3", { format: "image" }),
    ];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [{ styleReferenceId: "ref-used" }] },
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({ strategy, pending: [], failedMedia: new Set() });
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written("p1"),
          written("p2", {
            visual: "A mint screen",
            styleLook: "poster",
            headline: "Mint in minutes",
          }),
          written("p3", {
            visual: "A wallet",
            styleLook: "label",
            visualFileIds: ["file-home"],
          }),
        ],
      },
      usage: { inputTokens: 12_000, outputTokens: 2_000 },
      providerMetadata: { gateway: { cost: "0.002" } },
    });
    const tools = runtime();
    const result = await writeCmoMonthPieces(tools as never, input, authorized);

    expect(result).toMatchObject({ written: 3, refused: [], left: 0 });
    const calls = tools.executeTool.mock.calls.map(([call]) => call);
    const visuals = calls.filter((call) => call.capability === "save_strategy");
    expect(visuals).toHaveLength(1);
    const saved = visuals[0]!.input.strategy.calendar;
    // A style per piece, never one the month already uses.
    expect(
      saved.map((entry) => [entry.id, entry.styleReferenceId, entry.headline]),
    ).toEqual([
      ["p2", "ref-a", "Mint in minutes"],
      ["p3", "ref-b", undefined],
    ]);
    expect(saved[1].visualFileIds).toEqual(["file-home"]);
    const texts = calls.filter(
      (call) => call.capability === "update_social_post",
    );
    expect(
      texts.map((call) => [
        call.input.postId,
        call.input.revision,
        call.input.text,
      ]),
    ).toEqual([
      ["p1", 3, "Words of p1"],
      ["p2", 3, "Words of p2"],
      ["p3", 3, "Words of p3"],
    ]);
    // Core schedules and starts the pictures at once.
    expect(m.startCmoProduction).toHaveBeenCalledWith("bot-1", {
      harnessChain: {
        startedAtMs: expect.any(Number),
      },
    });
    // Each save is its own child call of this one.
    expect(new Set(calls.map((call) => call.toolCallId)).size).toBe(
      calls.length,
    );
    expect(calls.every((call) => call.toolCallId.startsWith("call-1:"))).toBe(
      true,
    );
    // The writer's tokens are charged to the turn.
    expect(m.append).toHaveBeenCalledWith({
      type: "step.completed",
      data: expect.objectContaining({
        modelId: "openai/gpt-6-luna",
        usage: expect.objectContaining({ inputTokens: 12_000, costUsd: 0.002 }),
      }),
    });
  });

  // cmo-v8: NMKR's how-to month took an infographic for 56 of 69 pictures.
  it("picks each cmo-v8 picture's print among the kinds that keep the month varied", async () => {
    const pieces = [
      piece("v1", { format: "image", date: "2026-11-21", time: "09:00" }),
      piece("v2", { format: "image", date: "2026-11-22", time: "09:00" }),
    ];
    m.referenceFindMany.mockResolvedValue([{ id: "ref-used", kind: "poster" }]);
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: {
          ...strategy,
          calendar: [
            ...pieces,
            {
              ...piece("v0", { format: "image", date: "2026-11-20" }),
              styleReferenceId: "ref-used",
            },
          ],
        },
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({ strategy, pending: [], failedMedia: new Set() });
    m.findStyleReferences
      .mockResolvedValueOnce([{ id: "ref-label", kind: "label" }])
      .mockResolvedValueOnce([{ id: "ref-chart", kind: "infographic" }]);
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written("v1", {
            visual: "Three steps of a mint",
            styleLook: "steps",
            purpose: "how-to",
          }),
          written("v2", {
            visual: "Fees by plan",
            styleLook: "a chart",
            purpose: "data",
          }),
        ],
      },
      usage: { inputTokens: 1_000, outputTokens: 200 },
      providerMetadata: { gateway: { cost: "0.001" } },
    });
    const tools = runtime();
    await writeCmoMonthPieces(tools as never, input, {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v8",
      },
    } as never);

    const [first, second] = m.findStyleReferences.mock.calls.map(
      ([query]) => query,
    );
    // After a poster on x, a how-to piece takes neither a poster nor an
    // infographic; a piece of numbers may take an infographic. Both prefetch
    // in parallel against the initial exclude set and pick in date order.
    expect(first).toMatchObject({ purpose: "how-to", exclude: ["ref-used"] });
    expect(first.kinds).not.toContain("poster");
    expect(first.kinds).not.toContain("infographic");
    expect(second).toMatchObject({ purpose: "data", exclude: ["ref-used"] });
    expect(second.kinds).toContain("infographic");
    expect(m.findStyleReferences).toHaveBeenCalledTimes(2);
    const saved = tools.executeTool.mock.calls
      .map(([call]) => call)
      .find((call) => call.capability === "save_strategy")?.input
      .strategy.calendar;
    assert(saved);
    expect(
      saved.map((entry: { id: string; styleReferenceId?: string }) => [
        entry.id,
        entry.styleReferenceId,
      ]),
    ).toEqual([
      ["v1", "ref-label"],
      ["v2", "ref-chart"],
    ]);
  });

  it("leaves a cmo-v7 Cuso's search as it was", async () => {
    const pieces = [piece("v1", { format: "image" })];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({ strategy, pending: [], failedMedia: new Set() });
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written("v1", {
            visual: "Steps",
            styleLook: "steps",
            purpose: "how-to",
          }),
        ],
      },
      usage: { inputTokens: 1_000, outputTokens: 200 },
      providerMetadata: { gateway: { cost: "0.001" } },
    });
    await writeCmoMonthPieces(runtime() as never, input, authorized);
    const [query] = m.findStyleReferences.mock.calls[0]!;
    expect(query.kinds).toBeUndefined();
    expect(query.purpose).toBeUndefined();
  });

  it("asks once more with Core's reason, then hands back what still fails", async () => {
    const pieces = [piece("p1"), piece("p2")];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({ strategy, pending: [], failedMedia: new Set() })
      .mockResolvedValueOnce({
        strategy,
        pending: [pieces[1]],
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: { pieces: [written("p1"), written("p2")] },
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p1", { draft: "Fresh p1" }),
            written("p2", { draft: "Again p2" }),
          ],
        },
      });
    const tools = runtime(({ capability, input: body }) =>
      capability === "update_social_post" &&
      (body.text === "Words of p1" || body.postId === "p2")
        ? "Rewrite the post: it says nearly what another post says."
        : null,
    );
    const result = await writeCmoMonthPieces(tools as never, input, authorized);

    const repair = m.generateText.mock.calls[1]![0].prompt as string;
    expect(repair).toContain(
      "Core refused your last version: Rewrite the post",
    );
    expect(repair).toContain("Last version: Words of p1");
    expect(result.written).toBe(1);
    expect(result.refused).toEqual([
      {
        id: "p2",
        title: "Title p2",
        reason: "Rewrite the post: it says nearly what another post says.",
      },
    ]);
    expect(result.left).toBe(0);
    expect(result.next).toContain("Fix each refused piece yourself");
    expect(result.next).toContain("at most 10 a call");
    expect(result.next).not.toContain("in one");
  });

  it("moves past the pieces it handed back earlier in the turn", async () => {
    const month = Array.from({ length: 40 }, (_, index) =>
      piece(`p${index + 1}`),
    );
    const handedBack = month.slice(0, 30);
    m.toolCallFindMany.mockResolvedValue([
      {
        result: {
          refused: handedBack.map((each) => ({ id: each.id, reason: "x" })),
        },
      },
    ]);
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: month,
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy,
        pending: handedBack,
        failedMedia: new Set(),
      });
    const named = (id: string, prompt: string) =>
      new RegExp(`\\b${id}\\b`).test(prompt);
    m.generateText.mockImplementation(
      async ({ prompt }: { prompt: string }) => ({
        output: {
          pieces: month
            .filter((each) => named(each.id, prompt))
            .map((each) => written(each.id)),
        },
      }),
    );
    const result = await writeCmoMonthPieces(
      runtime() as never,
      input,
      authorized,
    );

    const prompts = m.generateText.mock.calls.map(
      (call) => (call[0] as { prompt: string }).prompt,
    );
    expect(prompts.some((prompt) => named("p5", prompt))).toBe(false);
    expect(prompts.some((prompt) => named("p31", prompt))).toBe(true);
    expect(result.written).toBe(10);
    expect(result.left).toBe(0);
    expect(result.next).toContain("Fix each refused piece yourself");
  });

  it("keeps a 30-piece receipt's handed-back ids when its row is cut to 16 KB", async () => {
    const { persistedToolResult } = await import(
      "@/lib/soko-bot/persisted-value"
    );
    const ids = Array.from(
      { length: 30 },
      (_, n) => `0193f0c2-7d1e-7a00-8000-${String(n).padStart(12, "0")}`,
    );
    const receipt = {
      written: 0,
      handedBack: ids,
      refused: ids.map((id, n) => ({
        id,
        title: `Ein Beitrag über Ökosysteme 日本語のタイトル ${n}`,
        reason:
          "Rewrite the post: Dieser Beitrag sagt fast dasselbe wie ein anderer, 同じ書き出しです。 ".repeat(
            4,
          ),
      })),
      left: 0,
      next: "Fix each refused piece yourself.",
    };
    const stored = persistedToolResult(receipt, "write_month_pieces");

    expect(Buffer.byteLength(JSON.stringify(receipt))).toBeGreaterThan(16_384);
    expect((stored as { truncated?: boolean }).truncated).toBe(true);
    expect(cmoHandedBackIds(stored)).toEqual(ids);
  });

  it("says what is Cuso's when only handed-back pieces are left", async () => {
    const month = [piece("p1"), piece("p2")];
    m.toolCallFindMany.mockResolvedValue([
      { result: { refused: [{ id: "p1" }, { id: "p2" }] } },
    ]);
    m.readCmoProduction.mockResolvedValue({
      strategy,
      pending: month,
      failedMedia: new Set(),
    });
    const result = await writeCmoMonthPieces(
      runtime() as never,
      input,
      authorized,
    );

    expect(m.generateText).not.toHaveBeenCalled();
    expect(result).toMatchObject({ written: 0, left: 0 });
    expect(result.next).toContain("Fix each refused piece yourself");
  });

  it("unblocks dependent videoOf copies and drops stale FIX_REFUSED once a handed-back parent is fixed", async () => {
    const v26 = {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v26",
      },
    } as never;
    const script =
      "Every cup leaves our kiln after forty-eight hours of slow cooling so the glaze never crazes in daily service.";
    const parent = piece("parent", {
      channel: "instagram",
      format: "reel",
      claim: "Slow-cooled glaze lasts daily service.",
      shortFormat: "voiceover",
      script,
      visual: "Finished replacement studio scene.",
      draft: "Fixed parent caption.",
    });
    const copy1 = piece("copy1", {
      channel: "youtube",
      format: "short",
      videoOf: "parent",
      claim: parent.claim,
    });
    const copy2 = piece("copy2", {
      channel: "x",
      format: "video",
      videoOf: "parent",
      claim: parent.claim,
    });
    m.toolCallFindMany.mockResolvedValue([
      { result: { handedBack: ["parent"] } },
    ]);
    const calendar = [parent, copy1, copy2];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar },
        pending: [copy1, copy2],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: { ...strategy, calendar },
        pending: [copy2],
        failedMedia: new Set(),
      });
    m.generateText.mockImplementation(
      async ({ prompt }: { prompt: string }) => ({
        output: {
          pieces: [copy1, copy2]
            .filter((each) => prompt.includes(`- ${each.id} `))
            .map((each) => written(each.id)),
        },
      }),
    );

    const partial = await writeCmoMonthPieces(runtime() as never, input, v26);

    expect(partial.blocked).toBeUndefined();
    expect(partial.left).toBe(1);
    expect(partial.next).not.toContain("Fix each refused piece yourself");

    // Once copy2 finishes too, no handed-back pieces remain in `after`, so `next` has no stale FIX_REFUSED.
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar },
        pending: [copy2],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: { ...strategy, calendar },
        pending: [],
        failedMedia: new Set(),
      });

    const done = await writeCmoMonthPieces(runtime() as never, input, v26);

    expect(done.blocked).toBeUndefined();
    expect(done.left).toBe(0);
    expect(done.next).not.toContain("Fix each refused piece yourself");
  });

  it("short-circuits before cmoPraiseOnly when only an unfixed handed-back parent and its videoOf child remain", async () => {
    const v26 = {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v26",
      },
    } as never;
    m.brain = {
      profile: {
        customers: {
          answer: "Customer results.",
          findings: [
            { point: "A partner shipped 12,000 passes.", evidence: "fact" },
          ],
          openQuestions: [],
        },
      },
    };
    const parent = piece("parent", {
      channel: "instagram",
      format: "reel",
      claim: "See the studio.",
    });
    const copy = piece("copy", {
      channel: "youtube",
      format: "short",
      videoOf: "parent",
      claim: "See the studio.",
    });
    m.toolCallFindMany.mockResolvedValue([
      { result: { handedBack: ["parent"] } },
    ]);
    m.readCmoProduction.mockResolvedValue({
      strategy: { ...strategy, calendar: [parent, copy] },
      pending: [parent, copy],
      failedMedia: new Set(),
    });

    const result = await writeCmoMonthPieces(runtime() as never, input, v26);

    expect(m.evaluateWithJev).not.toHaveBeenCalled();
    expect(m.generateText).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      written: 0,
      refused: [],
      left: 0,
      blocked: [{ id: "copy", title: "Title copy", waitingOn: "parent" }],
    });
    expect(result.next).toContain("Fix each refused piece yourself");
    expect(result.next).toContain("dependent video copies");
  });

  it("rewrites what the month's own checks find before anything goes back to Cuso", async () => {
    const pieces = [piece("p1"), piece("p2")];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy: {
          ...strategy,
          calendar: [
            { id: "p1", draft: "Words of p1" },
            { id: "p2", draft: "Words of p2" },
          ],
        },
        pending: [],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: {
          ...strategy,
          calendar: [
            { id: "p1", draft: "Words of p1" },
            { id: "p2", draft: "Fresh p2" },
          ],
        },
        pending: [],
        failedMedia: new Set(),
      });
    m.draftProblems
      .mockResolvedValueOnce({
        problems: [
          'p2 opens like p1 ("Words of p…"); give it its own first line.',
          '"team booking" is in 3 drafts (x9, p1, p2); keep it in at most 2 and say something new in the rest.',
        ],
        costUsd: 0.0001,
      })
      .mockResolvedValueOnce({ problems: [], costUsd: 0 });
    m.generateText
      .mockResolvedValueOnce({
        output: { pieces: [written("p1"), written("p2")] },
      })
      .mockResolvedValueOnce({
        output: { pieces: [written("p2", { draft: "Fresh p2" })] },
      });
    const tools = runtime();
    const result = await writeCmoMonthPieces(tools as never, input, authorized);

    const repair = m.generateText.mock.calls[1]![0].prompt as string;
    expect(repair).toContain("p2 opens like p1");
    expect(repair).toContain("Last version: Words of p2");
    expect(m.chargeCheck).toHaveBeenCalledWith(
      input,
      expect.any(String),
      0.0001,
    );
    expect(result.refused).toEqual([]);
    const texts = tools.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "update_social_post")
      .map((call) => call.input.text);
    expect(texts).toEqual(["Words of p1", "Words of p2", "Fresh p2"]);
  });

  it("answers inside its tool timeout when the chunks were slow", async () => {
    // NMKR's test copy, 2026-11-21: calls took 96 to 119 s against a 90 s
    // limit, so Cuso read "timed out twice" and ended the run.
    let now = Date.parse("2026-11-21T08:31:49Z");
    const start = now;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: [piece("p1")],
        failedMedia: new Set(),
      })
      .mockResolvedValue({ strategy, pending: [], failedMedia: new Set() });
    m.draftProblems.mockResolvedValue({ problems: [], costUsd: 0 });
    m.loadCmoProductionTurnSnapshot.mockResolvedValue(null);
    m.generateText.mockImplementation(async () => {
      now += 90_000;
      return { output: { pieces: [written("p1")] } };
    });
    await writeCmoMonthPieces(runtime() as never, input, authorized);
    clock.mockRestore();

    // The month's checks would have run past the deadline: the next call does them.
    expect(m.draftProblems).not.toHaveBeenCalled();
    expect(now - start).toBeLessThan(115_000);
  });

  it("writes a 24-piece month in chunks of three, each answered in time", async () => {
    // cmo-month-timed, 2026-11-25: chunks of ten ran past 75 s, and the
    // month wrote nothing.
    const pieces = Array.from({ length: 24 }, (_, n) =>
      piece(`p${n}`, { date: `2026-12-${String(n + 1).padStart(2, "0")}` }),
    );
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValue({ strategy, pending: [], failedMedia: new Set() });
    m.draftProblems.mockResolvedValue({ problems: [], costUsd: 0 });
    m.loadCmoProductionTurnSnapshot.mockResolvedValue(null);
    m.generateText.mockImplementation(
      async ({ prompt }: { prompt: string }) => ({
        output: {
          pieces: pieces
            .filter((one) => new RegExp(`\\b${one.id}\\b`).test(prompt))
            .map((one) => written(one.id)),
        },
        usage: { inputTokens: 1_000, outputTokens: 200 },
      }),
    );
    const result = await writeCmoMonthPieces(
      runtime() as never,
      input,
      authorized,
    );

    expect(m.generateText).toHaveBeenCalledTimes(8);
    expect(result).toMatchObject({ written: 24, refused: [], left: 0 });
    // Low effort: at the default a 3-piece chunk reasoned past 75 s.
    expect(m.generateText.mock.calls[0]![0].providerOptions.openai).toEqual({
      reasoningEffort: "low",
    });
  });

  it("writes a chunk again once when its call failed fast", async () => {
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: [piece("p1")],
        failedMedia: new Set(),
      })
      .mockResolvedValue({ strategy, pending: [], failedMedia: new Set() });
    m.draftProblems.mockResolvedValue({ problems: [], costUsd: 0 });
    m.loadCmoProductionTurnSnapshot.mockResolvedValue(null);
    m.generateText
      .mockRejectedValueOnce(new Error("Gateway answered 502"))
      .mockResolvedValue({
        output: { pieces: [written("p1")] },
        usage: { inputTokens: 1_000, outputTokens: 200 },
      });
    const result = await writeCmoMonthPieces(
      runtime() as never,
      input,
      authorized,
    );

    expect(m.generateText).toHaveBeenCalledTimes(2);
    expect(
      m.generateText.mock.calls.map(
        ([call]) => call.providerOptions.openai.reasoningEffort,
      ),
    ).toEqual(["low", "high"]);
    expect(result).toMatchObject({ written: 1, refused: [], left: 0 });
  });

  it.each([
    new AiGatewayBudgetError(),
    Object.assign(new Error("The operation was aborted due to timeout"), {
      name: "TimeoutError",
    }),
  ])("does not retry a chunk after %s", async (error) => {
    m.readCmoProduction.mockResolvedValue({
      strategy,
      pending: [piece("p1")],
      failedMedia: new Set(),
    });
    m.draftProblems.mockResolvedValue({ problems: [], costUsd: 0 });
    m.loadCmoProductionTurnSnapshot.mockResolvedValue(null);
    m.generateText.mockRejectedValue(error);
    expectCoreLog("warn", "A chunk of the month wrote nothing");
    expectCoreLog("error", "Core's month writer wrote nothing");
    await writeCmoMonthPieces(runtime() as never, input, authorized);

    expect(m.generateText).toHaveBeenCalledTimes(1);
  });

  it("says plainly that Core failed when every chunk wrote nothing", async () => {
    // entry.fyi, 2026-11-23 to 25: every call answered "written 0, call again".
    m.readCmoProduction.mockResolvedValue({
      strategy,
      pending: [piece("p1")],
      failedMedia: new Set(),
    });
    m.draftProblems.mockResolvedValue({ problems: [], costUsd: 0 });
    m.loadCmoProductionTurnSnapshot.mockResolvedValue(null);
    m.generateText.mockRejectedValue(new Error("Invalid schema"));
    expectCoreLog("warn", "A chunk of the month wrote nothing");
    expectCoreLog("error", "Core's month writer wrote nothing");
    const result = await writeCmoMonthPieces(
      runtime() as never,
      input,
      authorized,
    );

    expect(result).toMatchObject({ written: 0, refused: [], left: 1 });
    expect(result.next).toContain("fault on our side");
    expect(result.next).toContain("Do not call write_month_pieces again");
  });

  it("gives a model call only what the deadline leaves", () => {
    expect(cmoWriterModelTimeoutMs(100_000, 0)).toBe(75_000);
    expect(cmoWriterModelTimeoutMs(100_000, 50_000)).toBe(35_000);
    expect(cmoWriterModelTimeoutMs(100_000, 90_000)).toBe(0);
    expect(cmoMonthWriterBudgetMs()).toBe(100_000);
  });

  it("rotates photo viewpoints in chronological order independently on three channels", async () => {
    m.styles.on = false;
    const channels = ["x", "linkedin", "instagram"];
    const photoDays = [20, 21, 26];
    const saved: Record<number, CmoPiece["imageTreatment"]> = {
      21: "photo",
      24: "card",
    };
    const calendar = [26, 25, 24, 23, 22, 21, 20].flatMap((day) =>
      channels.map((channel) =>
        piece(`${channel}-${day}`, {
          channel,
          date: `2026-11-${day}`,
          format: "image",
          claim: "Check the release date before publishing.",
          imageTreatment: saved[day],
        }),
      ),
    );
    const pending = calendar.filter((post) =>
      photoDays.some((day) => post.date === `2026-11-${day}`),
    );
    const snapshot = {
      strategy: { ...strategy, calendar },
      failedMedia: new Set(),
    };
    m.readCmoProduction
      .mockResolvedValueOnce({ ...snapshot, pending })
      .mockResolvedValue({ ...snapshot, pending: [] });
    m.generateText.mockImplementation(async ({ prompt, telemetry }) => {
      if (telemetry?.functionId === "cmo-post-humanizer")
        return { output: { posts: [] } };
      const pieces = pending
        .filter((post) => prompt.includes(`- ${post.id} `))
        .map((post) =>
          written(post.id, {
            headline: "Check the date",
            visual: "A publisher reviews a proof.",
          }),
        );
      return { output: { pieces } };
    });

    await writeCmoMonthPieces(writerRuntime(runtime()), input, {
      turn: { ...authorizedTurn, versionId: "cmo-v37" },
    } as never);

    const lines: string[] = m.generateText.mock.calls.flatMap(([call]) =>
      call.prompt.split("\n"),
    );
    for (const channel of channels) {
      for (const [photoIndex, day] of photoDays.entries()) {
        const id = `${channel}-${day}`;
        const post = pending.find((entry) => entry.id === id)!;
        const direction = feedImageDirection("photo", post, false, {
          photoIndex,
        });
        expect(lines.find((line) => line.startsWith(`- ${id}: `))).toBe(
          `- ${id}: ${direction}`,
        );
      }
    }
  });

  it("assigns a treatment when the hydrated calendar uses the Social post id", async () => {
    m.styles.on = false;
    const post = piece("post-row", {
      format: "image",
      claim: "Print from the studio",
    });
    m.readCmoProduction.mockResolvedValueOnce({
      strategy: { ...strategy, calendar: [post] },
      pending: [post],
      failedMedia: new Set(),
      pieceEntryIds: new Map([[post.id, "calendar-entry"]]),
    });
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written(post.id, {
            visual: "A printer weighs ink on a worn bench",
            slides: ["First", "Second"],
            slideHeadlines: ["First title", "Second title"],
            headline: "In the studio",
          }),
        ],
      },
      usage: { inputTokens: 1000, outputTokens: 200 },
    });
    const tools = runtime();
    await writeCmoMonthPieces(writerRuntime(tools), input, {
      turn: { ...authorizedTurn, versionId: "cmo-v11" },
    } as never);
    const save = tools.executeTool.mock.calls
      .map(([call]) => call)
      .find((call) => call.capability === "save_strategy");
    expect(save?.input.strategy.calendar[0]).not.toHaveProperty("slides");
    expect(save?.input.strategy.calendar[0]).not.toHaveProperty(
      "slideHeadlines",
    );
    expect(save?.input.strategy.calendar[0]).toMatchObject({
      id: post.id,
      imageTreatment: "photo",
      pictureKind: "photographic scene",
      headline: "In the studio",
    });
  });

  it.each([
    [
      "page",
      {},
      { visualFileIds: ["file-home"] },
      { imageTreatment: "card", visualFileIds: ["file-home"] },
    ],
    [
      "page on an image with a stray short format",
      {},
      { visualFileIds: ["file-home"], shortFormat: "voiceover" },
      { imageTreatment: "card", visualFileIds: ["file-home"] },
    ],
    [
      "section",
      {},
      { visualFileIds: ["file-section"] },
      { imageTreatment: "card", visualFileIds: ["file-section"] },
    ],
    [
      "unknown capture",
      {},
      { visualFileIds: ["unknown"] },
      { imageTreatment: "template", visualFileIds: [] },
    ],
    [
      "multiple captures",
      {},
      { visualFileIds: ["file-home", "file-section"] },
      { visualFileIds: [] },
    ],
    [
      "headline over 60 characters",
      {},
      { visualFileIds: ["file-home"], headline: "a".repeat(61) },
      { visualFileIds: [] },
    ],
    [
      "carousel",
      { channel: "instagram", format: "carousel" },
      { visualFileIds: ["file-section"], slides: ["Order", "Ship", "Deliver"] },
      { visualFileIds: [], slides: ["Order", "Ship", "Deliver"] },
    ],
    [
      "industry humor",
      { angle: "industry_humor" },
      {
        visualFileIds: ["file-home"],
        draft:
          "My order is out for delivery.\nSo am I. We just passed each other.",
      },
      { visualFileIds: [] },
    ],
  ] as const)(
    "keeps only a usable capture for a single product card (%s)",
    async (_case, entry, draft, expected) => {
      m.styles.on = false;
      const post = piece("product-row", {
        format: "image",
        claim: "See the delivery date",
        ...entry,
      });
      m.readCmoProduction.mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [post] },
        pending: [post],
        failedMedia: new Set(),
      });
      m.generateText.mockResolvedValue({
        output: {
          pieces: [
            written(post.id, {
              purpose: "product",
              visual: "A delivery estimate at checkout",
              headline: "Check the date",
              ...draft,
            }),
          ],
        },
        usage: { inputTokens: 1000, outputTokens: 200 },
      });
      const tools = runtime();
      await writeCmoMonthPieces(writerRuntime(tools), input, {
        turn: { ...authorizedTurn, versionId: "cmo-v11" },
      } as never);
      const save = tools.executeTool.mock.calls
        .map(([call]) => call)
        .find((call) => call.capability === "save_strategy");
      expect(save?.input.strategy.calendar[0]).toMatchObject(expected);
    },
  );

  it("leaves pictures to the brand's own pictures where no library is set up", async () => {
    m.styles.on = false;
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: [piece("p1", { format: "image" })],
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({ strategy, pending: [], failedMedia: new Set() });
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written("p1", {
            visual: "A wallet",
            styleLook: "poster",
            headline: "Hi",
          }),
        ],
      },
    });
    const tools = runtime();
    await writeCmoMonthPieces(tools as never, input, authorized);
    const [save] = tools.executeTool.mock.calls[0]!;
    assert(save.capability === "save_strategy");
    const entry = save.input.strategy.calendar[0];
    expect(entry.styleReferenceId).toBeUndefined();
    expect(entry.headline).toBeUndefined();
    expect(m.findStyleReferences).not.toHaveBeenCalled();
  });

  it("scopes write_month_pieces strictly to turnSnapshot.entryIds and leaves untouched pre-existing posts alone", async () => {
    const untouched = piece("post-untouched-row", {
      title: "Untouched pre-existing post",
    });
    const added = piece("post-new-row", {
      title: "New patch post",
    });
    const pieceEntryIds = new Map([
      ["post-untouched-row", "entry-untouched"],
      ["post-new-row", "entry-new"],
    ]);
    m.turnFindUnique.mockResolvedValueOnce({
      clientTurnId: "cmo:production:bot-1:1795249520088:1:0",
    });
    m.getSocialPost.mockResolvedValueOnce({
      revision: 1,
      marketingStrategyId: "ver-2",
    });
    m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
      versionId: "ver-2",
      approvedAtMs: 1_795_249_520_088,
      postRevisions: { "post-new-row": 1 },
      entryIds: ["entry-new"],
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        version: { id: "ver-2" },
        approvedAt: new Date(1_795_249_520_088),
        strategy: { ...strategy, calendar: [untouched, added] },
        pending: [untouched, added],
        pieceEntryIds,
        postRevisions: new Map([
          ["post-untouched-row", 1],
          ["post-new-row", 1],
        ]),
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        version: { id: "ver-2" },
        approvedAt: new Date(1_795_249_520_088),
        strategy: {
          ...strategy,
          calendar: [untouched, { ...added, draft: "New patch draft." }],
        },
        pending: [untouched],
        pieceEntryIds,
        postRevisions: new Map([
          ["post-untouched-row", 1],
          ["post-new-row", 2],
        ]),
        failedMedia: new Set(),
      });
    m.generateText.mockResolvedValueOnce({
      output: {
        pieces: [written("post-new-row", { draft: "New patch draft." })],
      },
      usage: { inputTokens: 800, outputTokens: 200 },
    });

    const rt = runtime();
    const out = await writeCmoMonthPieces(writerRuntime(rt), input, authorized);

    expect(out.written).toBe(1);
    expect(out.left).toBe(0);
    expect(out.next).toBe(
      "All scoped pieces are written. Report with report_update kind production and end with DONE:. Leave all other calendar entries untouched.",
    );
    expect(m.generateText).toHaveBeenCalledTimes(1);
    const prompt = String(m.generateText.mock.calls[0]?.[0]?.prompt ?? "");
    expect(prompt).toContain("New patch post");
    expect(prompt).not.toContain("Untouched pre-existing post");
    expect(rt.executeTool).toHaveBeenCalledTimes(1);
    expect(rt.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "update_social_post",
        input: expect.objectContaining({ postId: "post-new-row" }),
      }),
    );
    expect(m.startCmoProduction).toHaveBeenCalledWith("bot-1", {
      onlyForEntryIds: ["entry-new"],
      harnessChain: {
        startedAtMs: expect.any(Number),
      },
    });
  });

  it("tells scoped runs when non-writer pieces remain for Cuso and handles empty scoped writer batches", async () => {
    const addedPost = piece("post-new-row", {
      title: "New patch post",
    });
    const addedAd = piece("ad-new", {
      channel: "google_ads",
      format: "search",
      title: "New search ad",
    });
    const pieceEntryIds = new Map([["post-new-row", "entry-new"]]);

    // Case 1: another in-scope non-writer piece remains for Cuso after write_month_pieces
    m.turnFindUnique.mockResolvedValueOnce({
      clientTurnId: "cmo:production:bot-1:1795249520088:1:0",
    });
    m.getSocialPost.mockResolvedValueOnce({
      revision: 1,
      marketingStrategyId: "ver-2",
    });
    m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
      versionId: "ver-2",
      approvedAtMs: 1_795_249_520_088,
      postRevisions: { "post-new-row": 1 },
      entryIds: ["entry-new", "ad-new"],
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        version: { id: "ver-2" },
        approvedAt: new Date(1_795_249_520_088),
        strategy: { ...strategy, calendar: [addedPost, addedAd] },
        pending: [addedPost, addedAd],
        pieceEntryIds,
        postRevisions: new Map([["post-new-row", 1]]),
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        version: { id: "ver-2" },
        approvedAt: new Date(1_795_249_520_088),
        strategy: {
          ...strategy,
          calendar: [{ ...addedPost, draft: "New patch draft." }, addedAd],
        },
        pending: [addedAd],
        pieceEntryIds,
        postRevisions: new Map([["post-new-row", 2]]),
        failedMedia: new Set(),
      });
    m.generateText.mockResolvedValueOnce({
      output: {
        pieces: [written("post-new-row", { draft: "New patch draft." })],
      },
      usage: { inputTokens: 800, outputTokens: 200 },
    });

    const rt = runtime();
    const withCusoWork = await writeCmoMonthPieces(
      writerRuntime(rt),
      input,
      authorized,
    );
    expect(withCusoWork.left).toBe(0);
    expect(withCusoWork.next).toBe(
      "Write the pieces your brief lists as yours, then report.",
    );

    // Case 2: batch.length === 0 in scoped run with no Cuso pieces left
    m.turnFindUnique.mockResolvedValueOnce({
      clientTurnId: "cmo:production:bot-1:1795249520088:1:0",
    });
    m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
      versionId: "ver-2",
      approvedAtMs: 1_795_249_520_088,
      postRevisions: {},
      entryIds: ["entry-new"],
    });
    m.readCmoProduction.mockReset().mockResolvedValueOnce({
      version: { id: "ver-2" },
      approvedAt: new Date(1_795_249_520_088),
      strategy: { ...strategy, calendar: [] },
      pending: [],
      pieceEntryIds: new Map(),
      postRevisions: new Map(),
      failedMedia: new Set(),
    });
    const alreadyDone = await writeCmoMonthPieces(
      writerRuntime(rt),
      input,
      authorized,
    );
    expect(alreadyDone.left).toBe(0);
    expect(alreadyDone.next).toBe(
      "All scoped pieces are written. Report with report_update kind production and end with DONE:. Leave all other calendar entries untouched.",
    );
  });

  it("ignores already-written social posts waiting on Core media/scheduling when checking remaining Cuso pieces and gates brief instructions on refused scoped runs", async () => {
    const addedMediaPost = piece("post-media-row", {
      channel: "linkedin",
      format: "post",
      title: "Launch visual post",
      visual: "Clean team workflow screenshot",
    });
    const writtenMediaPost: CmoPiece = {
      ...addedMediaPost,
      draft: "Written caption waiting on Core image rendering.",
    };
    const pieceEntryIds = new Map([["post-media-row", "entry-media"]]);

    // Case 1: post still sits in pending awaiting Core image/scheduling (has draft + visual, not failedMedia)
    m.turnFindUnique.mockResolvedValueOnce({
      clientTurnId: "cmo:production:bot-1:1795249520088:1:0",
    });
    m.getSocialPost.mockResolvedValueOnce({
      revision: 1,
      marketingStrategyId: "ver-2",
    });
    m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
      versionId: "ver-2",
      approvedAtMs: 1_795_249_520_088,
      postRevisions: { "post-media-row": 1 },
      entryIds: ["entry-media"],
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        version: { id: "ver-2" },
        approvedAt: new Date(1_795_249_520_088),
        strategy: { ...strategy, calendar: [addedMediaPost] },
        pending: [addedMediaPost],
        pieceEntryIds,
        postRevisions: new Map([["post-media-row", 1]]),
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        version: { id: "ver-2" },
        approvedAt: new Date(1_795_249_520_088),
        strategy: { ...strategy, calendar: [writtenMediaPost] },
        pending: [writtenMediaPost],
        pieceEntryIds,
        postRevisions: new Map([["post-media-row", 2]]),
        failedMedia: new Set(),
      });
    m.generateText.mockResolvedValueOnce({
      output: {
        pieces: [
          written("post-media-row", {
            draft: "Written caption waiting on Core image rendering.",
            visual: "Clean team workflow screenshot",
          }),
        ],
      },
      usage: { inputTokens: 800, outputTokens: 200 },
    });

    const rt = runtime();
    const coreWaitingResult = await writeCmoMonthPieces(
      writerRuntime(rt),
      input,
      authorized,
    );
    expect(coreWaitingResult.left).toBe(0);
    expect(coreWaitingResult.next).toBe(
      "All scoped pieces are written. Report with report_update kind production and end with DONE:. Leave all other calendar entries untouched.",
    );

    // Case 2: scoped run with refused piece and no remaining Cuso brief work omits brief-piece instructions
    m.turnFindUnique.mockResolvedValueOnce({
      clientTurnId: "cmo:production:bot-1:1795249520088:1:0",
    });
    m.getSocialPost.mockResolvedValueOnce({
      revision: 1,
      marketingStrategyId: "ver-2",
    });
    m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
      versionId: "ver-2",
      approvedAtMs: 1_795_249_520_088,
      postRevisions: { "post-media-row": 1 },
      entryIds: ["entry-media"],
    });
    m.readCmoProduction.mockReset().mockResolvedValue({
      version: { id: "ver-2" },
      approvedAt: new Date(1_795_249_520_088),
      strategy: { ...strategy, calendar: [addedMediaPost] },
      pending: [addedMediaPost],
      pieceEntryIds,
      postRevisions: new Map([["post-media-row", 1]]),
      failedMedia: new Set(),
    });
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written("post-media-row", {
            draft: "Banned draft text",
          }),
        ],
      },
      usage: { inputTokens: 800, outputTokens: 200 },
    });
    const refusingTools = runtime(({ capability }) =>
      capability === "update_social_post" ? "Use specific proof." : null,
    );
    const refusedResult = await writeCmoMonthPieces(
      writerRuntime(refusingTools),
      input,
      authorized,
    );
    expect(refusedResult.refused).toHaveLength(1);
    expect(refusedResult.next).toMatch(/Then report\.$/);
    expect(refusedResult.next).not.toContain(
      "write the pieces your brief lists as yours",
    );
  });
});

describe("writeCmoMonthPieces on cmo-v20", () => {
  const v17 = {
    turn: { ...authorizedTurn, versionId: "cmo-v20" },
  } as never;
  const month = {
    ...strategy,
    offer: {
      what: "Studio",
      why: "w",
      proof: [],
      action: "Open a free Studio account",
    },
    funnel: [
      { stage: "action", goal: "g", owner: "cuso", channels: ["x"], plays: [] },
    ],
  };
  const usage = { inputTokens: 1_000, outputTokens: 200 };
  beforeEach(() => {
    m.referenceFindMany.mockResolvedValue([]);
  });

  it("first gives the batch its points, in a call of their own, saved as claims", async () => {
    const pieces = [piece("p1"), piece("p2", { date: "2026-11-22" })];
    m.readCmoProduction.mockResolvedValue({
      strategy: { ...month, calendar: pieces },
      pending: pieces,
      failedMedia: new Set(),
    });
    m.generateText.mockResolvedValueOnce({
      output: {
        facts: [
          { id: "f1", fact: "3% a token" },
          { id: "f2", fact: "No monthly fee" },
        ],
        points: [
          {
            id: "a",
            pillar: "Launch",
            factId: "f1",
            point: "Studio mints at 3% a token",
          },
          {
            id: "b",
            pillar: "Launch",
            factId: "f2",
            point: "Studio has no monthly fee",
          },
        ],
        pieces: [
          { id: "p1", point: "a" },
          { id: "p2", point: "b" },
        ],
      },
      usage,
    });
    const tools = runtime();
    const result = await writeCmoMonthPieces(tools as never, input, v17);

    expect(result).toMatchObject({ written: 0, left: 2 });
    expect(result.next).toMatch(/again/);
    expect(m.generateText).toHaveBeenCalledTimes(1);
    const [save] = tools.executeTool.mock.calls.map(([call]) => call);
    assert(save?.capability === "save_strategy");
    expect(
      save.input.strategy.calendar.map((entry) => [entry.id, entry.claim]),
    ).toEqual([
      ["p1", "Studio mints at 3% a token"],
      ["p2", "Studio has no monthly fee"],
    ]);
  });

  it("locks the materialized X offer to its approved destination across a harness rewrite", async () => {
    vi.spyOn(envMod, "getEnv").mockReturnValue({
      ...envMod.getEnv(),
      CMO_PIECE_HARNESS_MODE: "all",
    });
    const post = piece("social-post", {
      approach: "promotional",
      claim: "Try the Studio workflow.",
    });
    m.readCmoProduction.mockResolvedValueOnce({
      strategy: {
        ...month,
        calendar: [post],
        offer: { ...month.offer, proof: ["Includes 42 test mints"] },
      },
      pending: [post],
      pieceEntryIds: new Map([[post.id, "m-x-1"]]),
      failedMedia: new Set(),
    });
    m.getSocialPost.mockResolvedValue({
      provider: "x",
      revision: 3,
      firstComment: "https://unapproved.example/old",
    });
    m.generateText
      .mockResolvedValueOnce({ output: { pieces: [written(post.id)] }, usage })
      .mockResolvedValueOnce({
        output: { pieces: [written(post.id, { offerDestination: 1 })] },
        usage,
      });
    m.runTextPieceHarness.mockResolvedValueOnce({
      caption: "Open a free Studio account to test your mint.",
      firstComment: "https://unapproved.example/",
      settledUsd: 0.01,
    });
    const tools = runtime();
    const result = await writeCmoMonthPieces(writerRuntime(tools), input, v17);
    expect(result.refused).toEqual([]);
    expect(m.generateText).toHaveBeenCalledTimes(2);
    expect(m.runTextPieceHarness).toHaveBeenCalledTimes(1);
    const harness = m.runTextPieceHarness.mock.calls[0]?.[0];
    expect(harness.requireFirstComment).toBe(true);
    expect(harness.offerNote).toContain("https://nmkr.io");
    expect(harness.offerNote).not.toMatch(
      /offerDestination|leave firstComment null/i,
    );
    expect(harness.brief).not.toContain("offerDestination");
    expect(harness.verifiedFacts.join(" ")).toContain("Includes 42 test mints");
    expect(harness.verifiedFacts.join(" ")).not.toContain("offerDestination");
    expect(
      tools.executeTool.mock.calls.map(([call]) => call.input),
    ).toContainEqual(
      expect.objectContaining({
        postId: post.id,
        firstComment: "https://nmkr.io",
      }),
    );
  });

  it("writes claimed pieces with their network's skill and the offer line, and sends an offer piece back without its link", async () => {
    m.pages = [
      {
        url: "https://store.example/help",
        purpose: "docs",
        summary: "Setup guide",
        facts: [],
      },
      {
        url: "https://store.example/get",
        purpose: "signup",
        summary: "Create an account",
        facts: [],
      },
    ];
    const pieces = [
      piece("p1", {
        approach: "product-led",
        claim: "Studio mints at 3% a token",
      }),
      piece("p2", { date: "2026-11-22", claim: "Studio has no monthly fee" }),
    ];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...month, calendar: pieces },
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: month,
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [written("p1"), written("p2")],
        },
        usage,
      })
      // The repair round, told why p1 was refused.
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p1", {
              offerDestination: 1,
              firstComment: "https://store.example/help",
            }),
          ],
        },
        usage,
      });
    const tools = runtime();
    const result = await writeCmoMonthPieces(tools as never, input, v17);

    const prompts = m.generateText.mock.calls.map(
      ([call]) => call.prompt as string,
    );
    const systems = m.generateText.mock.calls.map(
      ([call]) => call.system as string,
    );
    expect(systems[0]).toContain("claim: Studio has no monthly fee");
    expect(systems[0]).not.toContain('<skill id="x">');
    expect(prompts[0]).toContain('<skill id="x">');
    expect(prompts[0]).toMatch(/p1 .*claim: Studio mints at 3% a token/);
    expect(prompts[0]).toContain("choose offerDestination");
    expect(systems[0]).toContain('"kind":"signup"');
    expect(systems[0]).toContain('"kind":"docs"');
    expect(
      tools.executeTool.mock.calls.map(([call]) => call.input),
    ).toContainEqual(
      expect.objectContaining({
        postId: "p1",
        firstComment: "https://store.example/get",
      }),
    );
    // Both are offer pieces (two a week); p1 came back without its link,
    // and the repair round was told so.
    expect(prompts[1]).toMatch(/p1 .*This offer needs an approved destination/);
    expect(prompts[1]).toContain("revise ONLY draft and offerDestination");
    expect(result.refused).toEqual([]);
    expect(
      tools.executeTool.mock.calls
        .map(([call]) => call)
        .filter((call) => call.capability === "update_social_post")
        .map((call) => call.input.postId),
    ).toEqual(["p2", "p1"]);
  });

  it("skips forced offer lines on scoped non-promotional pieces while keeping them on scoped promotional pieces", async () => {
    const story = piece("p-story", {
      approach: "educational",
      brief: "Share how Maya cut reporting from 6 hours to 45 minutes",
      claim: "Maya cut weekly reporting from 6 hours to 45 minutes",
    });
    const promo = piece("p-promo", {
      date: "2026-11-22",
      approach: "promotional",
      brief: "Launch spotlight",
      claim: "Studio has no monthly fee",
    });
    m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
      versionId: "ver-scoped",
      approvedAtMs: 1_795_249_520_088,
      postRevisions: { "p-story": 1, "p-promo": 1 },
      entryIds: ["p-story", "p-promo"],
    });
    m.turnFindUnique.mockResolvedValueOnce({
      clientTurnId: "cmo:production:bot-1:1795249520088:1:0",
    });
    m.getSocialPost.mockResolvedValue({
      revision: 1,
      marketingStrategyId: "ver-scoped",
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        version: { id: "ver-scoped" },
        approvedAt: new Date(1_795_249_520_088),
        strategy: { ...month, calendar: [story, promo] },
        pending: [story, promo],
        postRevisions: new Map([
          ["p-story", 1],
          ["p-promo", 1],
        ]),
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        version: { id: "ver-scoped" },
        approvedAt: new Date(1_795_249_520_088),
        strategy: { ...month, calendar: [story, promo] },
        pending: [],
        postRevisions: new Map([
          ["p-story", 2],
          ["p-promo", 2],
        ]),
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            // Non-promotional story omits firstComment and must save on pass 1.
            written("p-story", {
              draft:
                "Maya replaced six hours of weekly manual rollups with one automated Friday view.",
              firstComment: null,
            }),
            // Promotional piece omits firstComment and must route to repair.
            written("p-promo", {
              draft: "Studio runs with zero monthly fee on every workspace.",
              firstComment: null,
            }),
          ],
        },
        usage,
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p-promo", {
              draft:
                "Studio runs with zero monthly fee on every workspace. Open a free Studio account. Link below.",
              firstComment: "https://nmkr.io",
            }),
          ],
        },
        usage,
      });

    const rt = runtime();
    const result = await writeCmoMonthPieces(writerRuntime(rt), input, v17);

    const prompts = m.generateText.mock.calls.map(([call]) =>
      String(call.prompt ?? ""),
    );
    expect(prompts[0]).not.toMatch(/p-story[^\n]*offer piece:/);
    expect(prompts[0]).toMatch(/p-promo[^\n]*offer piece:/);
    expect(prompts[1]).not.toContain("p-story");
    expect(prompts[1]).toMatch(
      /p-promo .*This offer needs an approved destination/,
    );
    expect(result.refused).toEqual([]);
    expect(
      rt.executeTool.mock.calls
        .map(([call]) => call)
        .filter((call) => call.capability === "update_social_post")
        .map((call) => call.input.postId),
    ).toEqual(["p-story", "p-promo"]);
  });

  it("pre-validates formatting and stacked caveats before calling update_social_post so repair leaves zero failed child tool calls", async () => {
    const p1 = piece("p-bad-format", {
      claim: "Studio runs with zero monthly fee",
    });
    const p2 = piece("p-bad-caveats", {
      date: "2026-11-22",
      claim: "Studio settles in seconds",
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [p1, p2] },
        pending: [p1, p2],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: { ...strategy, calendar: [p1, p2] },
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p-bad-format", {
              draft: `Check the details on our site \u2014 Studio runs free.`,
            }),
            written("p-bad-caveats", {
              draft:
                "Results depend on setup and are subject to network timing.",
            }),
          ],
        },
        usage,
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p-bad-format", {
              draft: "Studio has zero monthly fee for every workspace.",
            }),
            written("p-bad-caveats", {
              draft: "Studio settles workspace jobs in under ten seconds.",
            }),
          ],
        },
        usage,
      });

    const rt = runtime();
    const result = await writeCmoMonthPieces(writerRuntime(rt), input, v17);

    expect(result.refused).toEqual([]);
    const prompts = m.generateText.mock.calls.map(([call]) =>
      String(call.prompt ?? ""),
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatch(/p-bad-format .*em dash/);
    expect(prompts[1]).toMatch(/p-bad-caveats .*stacks caveats/);
    const postCalls = rt.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "update_social_post");
    // Only the clean repaired drafts hit update_social_post; bad drafts never
    // wrote FAILED child tool-call rows.
    expect(postCalls).toHaveLength(2);
    expect(
      postCalls.map((call) => [call.input.postId, call.input.text]),
    ).toEqual([
      ["p-bad-format", "Studio has zero monthly fee for every workspace."],
      ["p-bad-caveats", "Studio settles workspace jobs in under ten seconds."],
    ]);
  });

  it("puts one X length guide above the batch, including mixed-case channels", () => {
    const batch = Array.from({ length: 10 }, (_, index) =>
      piece(String(index), { channel: "X" }),
    );
    const prompt = cmoChunkPrompt(batch, new Set(), new Map(), [], []);
    expect(prompt.split(X_SINGLE_POST_GUIDE)).toHaveLength(2);
    expect(prompt.indexOf(X_SINGLE_POST_GUIDE)).toBeLessThan(
      prompt.indexOf("Write these 10 pieces"),
    );
    expect(
      cmoChunkPrompt(
        [piece("li", { channel: "linkedin" })],
        new Set(),
        new Map(),
        [],
        [],
      ),
    ).not.toContain(X_SINGLE_POST_GUIDE);
  });

  it("does not mistake shared or brand words for a sibling's proof", async () => {
    const target = piece("trial", {
      channel: "linkedin",
      pillar: "Activation",
      claim: "Free trials need no card",
    });
    const calendar = [
      target,
      piece("build", {
        pillar: "Integrations",
        claim: "NMKR builders deploy faster",
      }),
      piece("growth", { pillar: "Adoption", claim: "Builders ship faster" }),
    ];
    const plan = {
      ...month,
      calendar,
      pillars: calendar.map(({ pillar }) => ({ name: pillar, share: 33 })),
    };
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: plan,
        pending: [target],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: plan,
        pending: [],
        failedMedia: new Set(),
      });
    const draft =
      "NMKR gets builders started faster. Leave your wallet at home.";
    m.generateText.mockResolvedValue({
      output: { pieces: [written("trial", { draft })] },
      usage,
    });
    const rt = runtime();
    const result = await writeCmoMonthPieces(writerRuntime(rt), input, v17);
    expect(result.refused).toEqual([]);
    expect(
      rt.executeTool.mock.calls.some(
        ([call]) =>
          call.capability === "update_social_post" && call.input.text === draft,
      ),
    ).toBe(true);
  });

  it("returns a sibling pillar's copy to the writer with the original proof before any post write", async () => {
    const checkout = piece("checkout", {
      channel: "linkedin",
      pillar: "Checkout reliability",
      title: "Test card retries",
      claim: "Card retries restore interrupted payments",
      angle: "contrarian",
      brief: "Show a payment retry.",
    });
    const other = piece("other", {
      channel: "linkedin",
      pillar: "Warehouse safety",
      title: "Safe forklift inspections",
      claim: "Check forklift brakes before each shift",
    });
    const calendar = [checkout, other];
    const plan = {
      ...month,
      calendar,
      pillars: [
        { name: checkout.pillar, share: 50 },
        { name: other.pillar, share: 50 },
      ],
    };
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: plan,
        pending: calendar,
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: plan,
        pending: [],
        failedMedia: new Set(),
      });
    const drift =
      "Are the forklift brakes working? Check them before each shift.";
    const correct =
      "A dropped signal interrupted the payment. Our card retries restored it.";
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("checkout", { draft: drift }),
            written("other", {
              draft: "Inspect the forklift brakes before the shift.",
            }),
          ],
        },
        usage,
      })
      .mockResolvedValueOnce({
        output: { pieces: [written("checkout", { draft: correct })] },
        usage,
      });
    const rt = runtime();
    const result = await writeCmoMonthPieces(writerRuntime(rt), input, v17);
    expect(result.refused).toEqual([]);
    const prompts = m.generateText.mock.calls.map(([call]) =>
      String(call.prompt),
    );
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain('Assigned pillar: "Checkout reliability"');
      expect(prompt).toContain(
        "Proof anchor: Card retries restore interrupted payments",
      );
      expect(prompt).toContain("contrarian");
    }
    expect(prompts[0]).toContain('Assigned pillar: "Warehouse safety"');
    expect(prompts[1]).toContain("off pillar");
    const saved = rt.executeTool.mock.calls.flatMap(([call]) =>
      call.capability === "update_social_post" ? [call.input.text] : [],
    );
    expect(saved).toEqual([
      "Inspect the forklift brakes before the shift.",
      correct,
    ]);
  });

  it("returns a post planned off the brand's main topics to the writer", async () => {
    m.industry = {
      researchedAt: "2026-12-20T00:00:00Z",
      industry: "NFT minting",
      buyer: "Creators",
      items: [],
      topics: [],
      mainTopics: [
        { name: "NFTs", variants: ["NFT"] },
        { name: "Cardano", variants: ["ADA"] },
      ],
    };
    const shipping = piece("shipping", {
      pillar: "Education",
      title: "4pm Pacific is not a time",
      brief: "Write launch times with a time zone.",
      claim: "A time without its zone confuses buyers",
    });
    const plan = {
      ...strategy,
      calendar: [shipping],
      pillars: [{ name: "Education", share: 100 }],
    };
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: plan,
        pending: [shipping],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: plan,
        pending: [],
        failedMedia: new Set(),
      });
    const correct =
      "Your Cardano drop opens at 4pm Pacific: put the time zone next to it.";
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("shipping", {
              draft: "Write 4pm Pacific with its time zone.",
            }),
          ],
        },
        usage,
      })
      .mockResolvedValueOnce({
        output: { pieces: [written("shipping", { draft: correct })] },
        usage,
      });
    const rt = runtime();
    const result = await writeCmoMonthPieces(writerRuntime(rt), input, {
      turn: { ...authorizedTurn, versionId: "cmo-v21" },
    } as never);
    expect(result.refused).toEqual([]);
    const prompts = m.generateText.mock.calls.map(([call]) =>
      String(call.prompt),
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain(
      "Off topic: it names none of nmkr.io's main topics (NFTs (NFT); Cardano (ADA))",
    );
    const saved = rt.executeTool.mock.calls.flatMap(([call]) =>
      call.capability === "update_social_post" ? [call.input.text] : [],
    );
    expect(saved).toEqual([correct]);
  });

  it("holds standard and Premium X singles to 255 weighted characters and preserves existing offer replies", async () => {
    await checkLengthRetry(
      "界".repeat(156),
      "312/280 weighted characters (32 weighted characters over",
      "cut at least 57",
    );
  });

  it("asks for a singular character when only one over the limit", async () => {
    await checkLengthRetry(
      "A".repeat(281),
      "281/280 weighted characters (1 weighted character over",
      "cut at least 26",
    );
  });

  async function checkLengthRetry(
    longDraft: string,
    overage: string,
    cut: string,
  ) {
    m.pages = [
      {
        url: "https://nmkr.io/studio",
        purpose: "product",
        summary: "Studio",
        facts: [],
      },
    ];
    const overLongX = piece("p-long-x", {
      channel: "x",
      claim: "Studio runs with zero monthly fee",
    });
    const premiumX = piece("p-premium-x", {
      date: "2026-11-22",
      channel: "x",
      claim: "Studio supports long posts on Premium",
    });
    const offerWithExistingComment = piece("p-existing-comment", {
      date: "2026-11-23",
      channel: "x",
      approach: "promotional",
      claim: "Studio starts free",
    });

    m.getSocialPost.mockImplementation(
      async ({ postId }: { postId: string }) => {
        if (postId === "p-premium-x") {
          return {
            revision: 3,
            provider: "x",
            socialConnection: { subscriptionType: "Premium" },
          };
        }
        if (postId === "p-existing-comment") {
          return {
            revision: 3,
            provider: "x",
            firstComment: "https://nmkr.io/studio",
          };
        }
        return { revision: 3, provider: "x", socialConnection: null };
      },
    );
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: {
          ...month,
          calendar: [overLongX, premiumX, offerWithExistingComment],
        },
        pending: [overLongX, premiumX, offerWithExistingComment],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: {
          ...month,
          calendar: [overLongX, premiumX, offerWithExistingComment],
        },
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p-long-x", {
              draft: longDraft,
              firstComment: "https://nmkr.io/studio",
            }),
            written("p-premium-x", { draft: "A".repeat(256) }),
            // Offer piece omits firstComment in output, satisfied by existing post.firstComment.
            written("p-existing-comment", {
              draft: "Studio starts free with zero monthly fee.",
              firstComment: null,
            }),
          ],
        },
        usage,
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p-premium-x", { draft: "A".repeat(255) }),
            written("p-long-x", {
              draft: "Start a Studio project without a monthly subscription.",
              firstComment: "https://nmkr.io/studio",
            }),
          ],
        },
        usage,
      });

    const rt = runtime();
    const result = await writeCmoMonthPieces(writerRuntime(rt), input, v17);

    expect(result.refused).toEqual([]);
    const prompts = m.generateText.mock.calls.map(([call]) =>
      String(call.prompt ?? ""),
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatch(/p-long-x .*at most 280 characters/);
    expect(prompts[0]).toContain("255");
    expect(prompts[1]).toContain(overage);
    expect(prompts[1]).toContain(cut);
    expect(prompts[1]).toContain("concrete fact");
    expect(prompts[1]).toMatch(
      /p-premium-x .*256.*cut at least 1 weighted character\b/,
    );
    expect(prompts[1]).not.toContain("p-existing-comment");
    const postCalls = rt.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "update_social_post");
    // Over-length p-long-x never called update_social_post before repair.
    expect(postCalls.map((call) => call.input.postId)).toEqual([
      "p-existing-comment",
      "p-premium-x",
      "p-long-x",
    ]);
  }

  it("writes as before when the points call fails, and says it went on without them", async () => {
    const warnings = expectCoreLog(
      "warn",
      "The month writer went on without one of its inputs",
    );
    const pieces = [piece("p1")];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...month, calendar: pieces },
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: month,
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValue({
        output: {
          pieces: [written("p1", { firstComment: "https://nmkr.io" })],
        },
        usage,
      });
    const result = await writeCmoMonthPieces(runtime() as never, input, v17);
    expect(result).toMatchObject({ written: 1, refused: [] });
    expect(warnings[0]?.event).toMatchObject({ writerInput: "points" });
  });

  it("carries source strategy version and post revisions through batch/per-piece retries and refuses stale draft writes", async () => {
    const pieces = [
      piece("p1", { format: "image" }),
      piece("p2", { format: "image" }),
    ];
    m.readCmoProduction
      .mockResolvedValueOnce({
        version: { id: "strat-v1", monthReview: null },
        strategy: { ...strategy, calendar: pieces },
        pending: pieces,
        postRevisions: new Map([
          ["p1", 4],
          ["p2", 7],
        ]),
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        version: { id: "strat-v1", monthReview: null },
        strategy,
        pending: [],
        postRevisions: new Map(),
        failedMedia: new Set(),
      });
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written("p1", {
            visual: "Desk calendar view",
            styleLook: "poster",
            headline: "Ship on time",
          }),
          written("p2", {
            visual: "Studio desk",
            styleLook: "label",
          }),
        ],
      },
      usage: { inputTokens: 1_000, outputTokens: 200 },
    });
    const tools = runtime();
    // Batch save fails -> retries piece by piece; p1 succeeds (rev 4 -> 5), p2 conflicts.
    let saveAttempt = 0;
    tools.executeTool.mockImplementation(async (call) => {
      if (call.capability === "save_strategy") {
        saveAttempt += 1;
        if (saveAttempt === 1) throw new Error("chunk conflict");
        if (call.input.strategy.calendar.some((entry) => entry.id === "p2")) {
          throw new Error("The approved strategy changed");
        }
      }
      return {};
    });
    // p1 was moved to a newer approved strategy before draft write; p2 drifted revision.
    m.getSocialPost.mockImplementation(
      async ({ postId }: { postId: string }) =>
        postId === "p1"
          ? { revision: 5, marketingStrategyId: "strat-v2" }
          : { revision: 8, marketingStrategyId: "strat-v1" },
    );

    const result = await writeCmoMonthPieces(tools as never, input, authorized);
    const saveCalls = tools.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "save_strategy");
    // 1 batch + 2 per-piece retries + repair round: every single save carries
    // cmoBaseVersionId + cmoExpectedPostRevisions.
    expect(saveCalls.length).toBeGreaterThanOrEqual(3);
    expect(
      saveCalls.every((call) => call.cmoBaseVersionId === "strat-v1"),
    ).toBe(true);
    expect(saveCalls[0]).toMatchObject({
      cmoBaseVersionId: "strat-v1",
      cmoExpectedPostRevisions: { p1: 4, p2: 7 },
    });
    expect(saveCalls[1]).toMatchObject({
      cmoBaseVersionId: "strat-v1",
      cmoExpectedPostRevisions: { p1: 4 },
    });
    expect(saveCalls[2]).toMatchObject({
      cmoBaseVersionId: "strat-v1",
      cmoExpectedPostRevisions: { p2: 7 },
    });
    // Neither stale post gets an update_social_post call.
    const draftCalls = tools.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "update_social_post");
    expect(draftCalls).toHaveLength(0);
    expect(result.refused.map((item) => item.id).sort()).toEqual(["p1", "p2"]);
  });

  it("excludes FAILED/PUBLISHING copies from copyIdsOf when unpublishedCopyIdsByParent is provided", async () => {
    const parentPiece = {
      ...piece("vid-1"),
      channel: "youtube",
      format: "talking_video",
      media: [] as string[],
    };
    const failedCopy = {
      ...piece("copy-failed"),
      channel: "linkedin",
      format: "talking_video",
      videoOf: "vid-1",
      status: "draft" as const,
      notSent: "LinkedIn refused it.",
    };
    const draftCopy = {
      ...piece("copy-draft"),
      channel: "instagram",
      format: "talking_video",
      videoOf: "vid-1",
      status: "draft" as const,
    };
    const stratWithCopies = {
      ...strategy,
      calendar: [parentPiece, failedCopy, draftCopy],
    };
    const baseRead = {
      version: { id: "strat-v1", monthReview: null },
      approvedAt: new Date("2026-11-29T00:00:00Z"),
      strategy: stratWithCopies,
      postRevisions: new Map([
        ["vid-1", 1],
        ["copy-failed", 2],
        ["copy-draft", 3],
      ]),
      unpublishedCopyIdsByParent: new Map([["vid-1", ["copy-draft"]]]),
      failedMedia: new Set(),
    };
    m.readCmoProduction
      .mockResolvedValueOnce({ ...baseRead, pending: [parentPiece] })
      .mockResolvedValue({ ...baseRead, pending: [] });
    m.generateText.mockResolvedValueOnce({
      output: {
        pieces: [
          written("vid-1", {
            script:
              "Name the asset, map the buyer path, then pick a mint route cleanly.",
            draft:
              "How to map a buyer path and choose a clean mint route in 60s",
          }),
        ],
      },
    });
    m.getSocialPost.mockResolvedValue({
      revision: 2,
      marketingStrategyId: "strat-v1",
    });
    const tools = runtime();
    await writeCmoMonthPieces(tools as never, input, authorized);
    const saveCall = tools.executeTool.mock.calls
      .map(([call]) => call)
      .find((call) => call.capability === "save_strategy");
    expect(saveCall?.cmoExpectedPostRevisions).toEqual({
      "vid-1": 1,
      "copy-draft": 3,
    });
    expect(saveCall?.cmoExpectedPostRevisions).not.toHaveProperty(
      "copy-failed",
    );
  });

  it("refuses a stale production turn at entry when approval was replaced and binds update_social_post to sourceVersionId", async () => {
    const oldApprovalMs = 1_795_900_000_000;
    const newApprovalMs = 1_795_900_060_000;
    m.turnFindUnique.mockResolvedValue({
      clientTurnId: `cmo:production:bot-1:${oldApprovalMs}:1:0`,
    });
    m.readCmoProduction.mockResolvedValueOnce({
      version: { id: "strat-v2", monthReview: null },
      approvedAt: new Date(newApprovalMs),
      strategy,
      pending: [piece("p1")],
      postRevisions: new Map([["p1", 0]]),
      failedMedia: new Set(),
    });
    const tools = runtime();
    await expect(
      writeCmoMonthPieces(tools as never, input, authorized),
    ).rejects.toThrow(/approved strategy changed before production ran/);
    expect(m.generateText).not.toHaveBeenCalled();
    expect(tools.executeTool).not.toHaveBeenCalled();

    // When the turn's approval matches, update_social_post receives cmoBaseVersionId.
    m.turnFindUnique.mockResolvedValue({
      clientTurnId: `cmo:production:bot-1:${newApprovalMs}:1:0`,
    });
    m.readCmoProduction.mockResolvedValueOnce({
      version: { id: "strat-v2", monthReview: null },
      approvedAt: new Date(newApprovalMs),
      strategy,
      pending: [piece("p1")],
      postRevisions: new Map([["p1", 3]]),
      failedMedia: new Set(),
    });
    m.generateText.mockResolvedValueOnce({
      output: {
        pieces: [written("p1", { draft: "Fresh approved caption." })],
      },
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    m.getSocialPost.mockResolvedValueOnce({
      revision: 3,
      marketingStrategyId: "strat-v2",
    });
    await writeCmoMonthPieces(tools as never, input, authorized);
    const updateCalls = tools.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "update_social_post");
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]).toMatchObject({
      cmoBaseVersionId: "strat-v2",
      input: expect.objectContaining({ postId: "p1", revision: 3 }),
    });
  });
});

describe("a cmo-v20 short video", () => {
  const script =
    "Your GitHub says a lot about you. Nobody reads it. Entry turns it into one clear page.";

  it("keeps its kind, script and hook line", () => {
    expect(
      cmoShortOf(
        {
          shortFormat: "top_three",
          script: ` ${script} `,
          hookLine: " One  page ",
        },
        true,
      ),
    ).toEqual({ shortFormat: "top_three", script, hookLine: "One page" });
  });

  it("tells a website tour as a story when the brand has no website", () => {
    expect(
      cmoShortOf({ shortFormat: "site_tour", script, hookLine: null }, false),
    ).toEqual({ shortFormat: "voiceover", script });
  });

  it("keeps no hook line on a slideshow and drops one too long to show", () => {
    expect(
      cmoShortOf({ shortFormat: "slideshow", script, hookLine: "Hi" }, true),
    ).toEqual({ shortFormat: "slideshow", script });
    expect(
      cmoShortOf(
        { shortFormat: "voiceover", script, hookLine: "x".repeat(49) },
        true,
      ),
    ).toEqual({ shortFormat: "voiceover", script });
  });

  it("keeps the spoken language and removes a title that would repeat the caption", () => {
    const script = "Die Bohnen knacken. Wir rösten jeden Morgen frisch.";
    expect(
      cmoShortOf(
        {
          shortFormat: "voiceover",
          script,
          hookLine: "Die Bohnen knacken",
          languageCode: "de",
        },
        true,
      ),
    ).toEqual({ shortFormat: "voiceover", script, languageCode: "de" });
  });

  it("is not a short without a kind or a script Core can speak", () => {
    expect(
      cmoShortOf({ shortFormat: null, script, hookLine: null }, true),
    ).toBe(null);
    expect(
      cmoShortOf(
        { shortFormat: "voiceover", script: "Too short", hookLine: null },
        true,
      ),
    ).toBe(null);
  });

  const base = {
    businessName: "Entry",
    strategy: strategy as never,
    brain: null,
    proof: [],
    brandPictures: [],
    styles: false,
  };

  it("keeps the same writing guidance in regular and single-pass drafts", () => {
    const versionSkills = getSokoBotVersion("cmo-v38").skills;
    for (const singlePass of [
      undefined,
      "buyer",
      "carousel",
      "short",
      "facebook_image",
      "visual_image",
      "meme",
    ] as const) {
      expect(
        cmoWriterSystem({
          ...base,
          versionSkills,
          singlePass,
          editorialSocialV38: true,
        }),
      ).toContain(CMO_NATURAL_WRITING);
    }
  });

  it("is briefed only to a cmo-v20 writer, without a tour for a brand with no site", () => {
    const v16 = cmoWriterSystem({ ...base, shorts: { website: false } });
    expect(v16).toContain("## Short videos");
    expect(v16).toContain("This brand has no website: never site_tour.");
    expect(cmoWriterSystem(base)).toContain(
      "Leave shortFormat and hookLine null.",
    );
    expect(cmoWriterSystem(base)).not.toContain("## Short videos");
    expect(v16).toContain(
      'Always write in Entry\'s own first-person voice ("we"/"our"',
    );
    expect(v16).toContain("Never write in third-person brand self-citation");
    expect(v16).toContain(
      'Never include prompt meta-labels (such as "Hook:", "CTA:", "Caption:", or "Slide 1:")',
    );
    expect(v16).toContain("Omit unsupported details silently");
    expect(v16).not.toContain("for illustrative purposes only");

    const v20Prompt = cmoWriterSystem({
      ...base,
      brandPictures: [
        { fileId: "paid", kind: "section", alt: "Paid orders" },
        { fileId: "shop", kind: "page", alt: "Shop overview" },
      ],
      shorts: { website: true },
      versionSkills: getSokoBotVersion("cmo-v20").skills,
    });
    expect(v20Prompt).toContain("and every kind is used");
    expect(v20Prompt).toContain("paid: [section] Paid orders");
    expect(v20Prompt).toContain("shop: [page] Shop overview");
    expect(v20Prompt).not.toContain("searchable 40 to 70 character title");

    const v23Prompt = cmoWriterSystem({
      ...base,
      shorts: { website: true },
      versionSkills: getSokoBotVersion("cmo-v23").skills,
    });
    expect(v23Prompt).toContain("searchable 40 to 70 character title");
    expect(v23Prompt).toContain(
      "never force website tours onto restaurants, venues or physical shops",
    );
    expect(v23Prompt).not.toContain("and every kind is used");
  });

  it("requests picture IDs for short cuts and a presenter for spoken talking videos", () => {
    const prompt = (format: string) =>
      cmoChunkPrompt(
        [piece("s1", { channel: "instagram", format })],
        new Set(),
        new Map(),
        [],
        [],
      );
    expect(prompt("reel")).toContain("visualFileIds");
    expect(prompt("reel")).toContain("languageCode");
    expect(prompt("talking_video")).toContain("presenter");
    expect(prompt("talking_video")).not.toContain("visualFileIds");
    expect(prompt("talking_video")).toContain("languageCode");
  });

  it("refuses a short video with an unusable script instead of dropping it, and repairs cleanly", async () => {
    const v20 = {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v20",
      },
    } as never;
    const shortPiece = piece("s1", {
      channel: "tiktok",
      format: "video",
      claim: "Studio launches collections in minutes.",
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [shortPiece] },
        pending: [shortPiece],
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [shortPiece] },
        pending: [shortPiece],
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [shortPiece] },
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("s1", {
              draft: "Orphaned caption that must not save before script.",
              visual: "Screen recording of upload flow.",
              shortFormat: null,
              script: "Too short",
            }),
          ],
        },
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("s1", {
              draft: "Upload your files once and launch in three minutes.",
              visual: "Phone tour of the NMKR Studio upload screen.",
              shortFormat: "voiceover",
              script,
            }),
          ],
        },
      });
    const tools = runtime();
    const result = await writeCmoMonthPieces(tools as never, input, v20);

    expect(result.refused).toEqual([]);
    expect(result.written).toBe(1);
    expect(
      m.generateText.mock.calls.map(
        ([call]) => call.providerOptions.openai.reasoningEffort,
      ),
    ).toEqual(["high", "high"]);
    const repairPrompt = m.generateText.mock.calls[1]![0].prompt as string;
    expect(repairPrompt).toContain("Short video needs shortFormat");
    const postUpdates = tools.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "update_social_post");
    // Only the repaired valid short video saved a caption; the invalid pass-1 caption was skipped.
    expect(postUpdates.map((call) => call.input.text)).toEqual([
      "Upload your files once and launch in three minutes.",
    ]);
    const strategySaves = tools.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "save_strategy");
    expect(strategySaves).toHaveLength(1);
    expect(strategySaves[0]!.input.strategy.calendar[0]).toMatchObject({
      id: "s1",
      shortFormat: "voiceover",
      script,
    });
    expect(strategySaves[0]!.input.strategy.calendar[0]).toHaveProperty(
      "visualFileIds",
      [],
    );
    expect(strategySaves[0]!.input.strategy.calendar[0]).not.toHaveProperty(
      "visual",
    );
  });

  it("unblocks a voiceover copy from the saved script alone and ignores leftover scene directions", async () => {
    const v20 = {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v20",
      },
    } as never;
    // Deliberately put the videoOf child BEFORE its parent in pending.
    const childPiece = piece("v1-yt", {
      channel: "youtube",
      format: "short",
      videoOf: "v1",
      claim: "Studio turns files into a minted drop.",
    });
    const parentPiece = piece("v1", {
      channel: "instagram",
      format: "reel",
      claim: "Studio turns files into a minted drop.",
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [childPiece, parentPiece] },
        pending: [childPiece, parentPiece],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: { ...strategy, calendar: [childPiece, parentPiece] },
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("v1", {
              draft: "We built Studio so creators skip custom mint scripts.",
              visual: "Close-up phone tour of the live mint dashboard.",
              visualFileIds: [],
              shortFormat: "voiceover",
              script,
            }),
          ],
        },
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("v1-yt", {
              draft: "Watch how one upload turns into a live page.",
            }),
          ],
        },
      });
    const tools = runtime();
    const result = await writeCmoMonthPieces(tools as never, input, v20);

    expect(result).toMatchObject({ written: 2, refused: [], left: 0 });
    const save = tools.executeTool.mock.calls
      .map(([call]) => call)
      .find((call) => call.capability === "save_strategy");
    expect(save?.input.strategy.calendar[0]).toMatchObject({
      id: "v1",
      visualFileIds: [],
    });
    expect(m.generateText).toHaveBeenCalledTimes(2);
    const parentPrompt = m.generateText.mock.calls[0]![0].prompt as string;
    const childPrompt = m.generateText.mock.calls[1]![0].prompt as string;
    expect(parentPrompt).toContain("- v1 ");
    expect(parentPrompt).not.toContain("- v1-yt ");
    expect(childPrompt).toContain("- v1-yt ");
    expect(childPrompt).toContain(`says: "${script}"`);
    expect(childPrompt).not.toContain("Close-up phone tour");
  });
});

describe("repair prompt grounding and remaining-deadline guard", () => {
  it("passes proof lead, written openings, and batch-scoped options to repair when enough deadline remains", async () => {
    m.brain = {
      ownerVerified: {
        proof: ["Book.io sold over 130,000 NFT books with NMKR."],
      },
      profile: {
        proof: {
          answer: "Milestones.",
          findings: [
            {
              point: "Book.io sold over 130,000 NFT books with NMKR.",
              evidence: "fact",
              confidence: "high",
            },
          ],
          openQuestions: [],
        },
      },
    };
    // Longer tool timeout: pass 1 takes 65 s, leaving 100 s (> 60 s repair threshold).
    m.toolTimeoutMs = 180_000;
    let now = Date.parse("2026-11-21T08:00:00Z");
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const pieces = [piece("p1"), piece("p2")];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: {
          ...strategy,
          calendar: [
            { id: "prev-1", draft: "Earlier opening line from batch one." },
            ...pieces,
          ],
        },
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy: {
          ...strategy,
          calendar: [
            { id: "prev-1", draft: "Earlier opening line from batch one." },
            { id: "p1", draft: "Opening line from pass one p1." },
            { id: "p2", draft: "Opening line from pass one p2." },
          ],
        },
        pending: [],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy,
        pending: [],
        failedMedia: new Set(),
      });
    m.draftProblems
      .mockResolvedValueOnce({
        problems: [
          'p2 opens like p1 ("opening line from pass…"); give it its own first line.',
        ],
        costUsd: 0,
      })
      .mockResolvedValueOnce({ problems: [], costUsd: 0 });
    m.generateText
      .mockImplementationOnce(async () => {
        now += 65_000;
        return {
          output: {
            pieces: [
              written("p1", { draft: "Opening line from pass one p1." }),
              written("p2", { draft: "Opening line from pass one p2." }),
            ],
          },
        };
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p2", { draft: "Completely fresh opening for p2." }),
          ],
        },
      });
    try {
      await writeCmoMonthPieces(runtime() as never, input, authorized);
    } finally {
      clock.mockRestore();
    }

    expect(m.draftProblems).toHaveBeenCalledWith(expect.any(Array), undefined, {
      only: new Set(["p1", "p2"]),
    });
    expect(m.generateText).toHaveBeenCalledTimes(2);
    expect(
      m.generateText.mock.calls.map(
        ([call]) => call.providerOptions.openai.reasoningEffort,
      ),
    ).toEqual(["low", "high"]);
    const repairPrompt = m.generateText.mock.calls[1]![0].prompt as string;
    expect(repairPrompt).toContain(
      "Book.io sold over 130,000 NFT books with NMKR.",
    );
    expect(repairPrompt).toContain("Opening line from pass one p1.");
  });

  it("skips the repair round when remaining time is at or below REPAIR_START_MS", async () => {
    // Standard 115 s timeout => 100 s budget; 45 s elapsed leaves 55 s (<= 60 s).
    m.toolTimeoutMs = 115_000;
    let now = Date.parse("2026-11-21T08:00:00Z");
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const pieces = [piece("p1")];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: {
          ...strategy,
          calendar: [{ id: "p1", draft: "Words of p1" }],
        },
        pending: pieces,
        failedMedia: new Set(),
      });
    m.draftProblems.mockResolvedValue({
      problems: ["p1 uses banned copy."],
      costUsd: 0,
    });
    m.generateText.mockImplementationOnce(async () => {
      now += 70_000;
      return { output: { pieces: [written("p1")] } };
    });
    try {
      const result = await writeCmoMonthPieces(
        runtime() as never,
        input,
        authorized,
      );
      expect(result.refused).toEqual([
        { id: "p1", title: "Title p1", reason: "p1 uses banned copy." },
      ]);
    } finally {
      clock.mockRestore();
    }

    // Checks ran (30 s > 15 s reserve), but repair was skipped (30 s <= 35 s).
    expect(m.draftProblems).toHaveBeenCalledTimes(1);
    expect(m.generateText).toHaveBeenCalledTimes(1);
  });

  it("gates proof through cmoPraiseOnly even on older writer versions", async () => {
    const complaint = "Support tickets waited ten days on an older version.";
    const win = "A partner launched 12,000 passes on day one.";
    m.brain = {
      ownerVerified: { customers: [complaint, win] },
      profile: {
        customers: {
          answer: "Customer results.",
          findings: [
            { point: complaint, evidence: "fact", confidence: "high" },
            { point: win, evidence: "fact", confidence: "high" },
          ],
          openQuestions: [],
        },
      },
    };
    m.evaluateWithJev.mockResolvedValueOnce({
      answers: new Map([
        ["p0", { type: "boolean", probability: 0 }],
        ["p1", { type: "boolean", probability: 1 }],
      ]),
      costUsd: 0.0001,
    });
    const entry = piece("p1");
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [entry] },
        pending: [entry],
        failedMedia: new Set(),
      })
      .mockResolvedValue({ strategy, pending: [], failedMedia: new Set() });
    m.generateText.mockResolvedValueOnce({
      output: { pieces: [written("p1")] },
    });

    await writeCmoMonthPieces(runtime() as never, input, authorized);

    const call = m.generateText.mock.calls[0]![0];
    expect(call.system).toContain(win);
    expect(call.system).not.toContain(complaint);
    expect(call.prompt).toContain(win);
    expect(call.prompt).not.toContain(complaint);
  });

  it("holds a videoOf copy when a parent with a pre-existing visual fails short-video script validation", async () => {
    const v20 = {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v20",
      },
    } as never;
    const parent = piece("parent", {
      channel: "instagram",
      format: "reel",
      claim: "See the studio.",
      visual: "Initial storyboard.",
    });
    const copy = piece("copy", {
      channel: "youtube",
      format: "short",
      videoOf: "parent",
      claim: "See the studio.",
    });
    m.readCmoProduction.mockResolvedValue({
      strategy: { ...strategy, calendar: [parent, copy] },
      pending: [parent, copy],
      failedMedia: new Set(),
    });
    m.generateText.mockImplementation(async ({ prompt }) => ({
      output: {
        pieces: prompt.includes("- copy ")
          ? [written("copy")]
          : [
              written("parent", {
                shortFormat: "voiceover",
                script: "Too short.",
              }),
            ],
      },
    }));

    const result = await writeCmoMonthPieces(runtime() as never, input, v20);

    expect(
      m.generateText.mock.calls.some(([req]) =>
        (req.prompt as string).includes("- copy "),
      ),
    ).toBe(false);
    expect(result.refused.map((item) => item.id)).toContain("parent");
    expect(result.left).toBe(0);
    expect(result.blocked).toEqual([
      { id: "copy", title: "Title copy", waitingOn: "parent" },
    ]);
  });

  it("replaces a child's stale visual snapshot with Phase 1's newly saved visual and passes Phase 1 openings into Phase 2 said", async () => {
    const v20 = {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v20",
      },
    } as never;
    const script =
      "Our studio shows every detail of the process, from the first sketch to the finished print. ".repeat(
        2,
      );
    const parent = piece("parent", {
      channel: "instagram",
      format: "reel",
      claim: "See the studio.",
      visual: "Former mountain scene.",
    });
    const copy = piece("copy", {
      channel: "youtube",
      format: "short",
      videoOf: "parent",
      claim: "See the studio.",
      visual: "Former mountain scene.",
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [parent, copy] },
        pending: [parent, copy],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: { ...strategy, calendar: [parent, copy] },
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("parent", {
              draft: "First line from the parent reel\nBody text.",
              script,
              shortFormat: "top_three",
              visual: "New studio scene.",
            }),
          ],
        },
      })
      .mockResolvedValue({ output: { pieces: [written("copy")] } });

    await writeCmoMonthPieces(runtime() as never, input, v20);

    const prompt = m.generateText.mock.calls.find(([req]) =>
      (req.prompt as string).includes("- copy "),
    )?.[0].prompt as string;
    expect(prompt).toContain("shows: New studio scene.");
    expect(prompt).not.toContain("Former mountain scene.");
    expect(prompt).toContain("First line from the parent reel");
  });

  it("ignores unrequested Phase 2 child IDs returned during Phase 1", async () => {
    const v20 = {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v20",
      },
    } as never;
    const parent = piece("parent", {
      channel: "instagram",
      format: "reel",
      claim: "See the studio.",
    });
    const copy = piece("copy", {
      channel: "youtube",
      format: "short",
      videoOf: "parent",
      claim: "See the studio.",
    });
    m.readCmoProduction.mockResolvedValue({
      strategy: { ...strategy, calendar: [parent, copy] },
      pending: [parent, copy],
      failedMedia: new Set(),
    });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("copy", { draft: "Premature caption." }),
            written("parent", {
              shortFormat: "voiceover",
              script: "Too short.",
            }),
          ],
        },
      })
      .mockResolvedValue({ output: { pieces: [] } });
    const tools = runtime();

    await writeCmoMonthPieces(tools as never, input, v20);

    expect(
      tools.executeTool.mock.calls.some(
        ([call]) =>
          call.capability === "update_social_post" &&
          call.input.postId === "copy",
      ),
    ).toBe(false);
  });

  it("keeps a month-quality refusal when repair returns no new caption", async () => {
    const original = piece("repair");
    const saved = { ...original, draft: "Opening shared with another post." };
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [original] },
        pending: [original],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: { ...strategy, calendar: [saved] },
        pending: [],
        failedMedia: new Set(),
      });
    m.draftProblems.mockResolvedValue({
      problems: [
        "repair opens like an earlier post; give it its own first line.",
      ],
      costUsd: 0,
    });
    m.generateText
      .mockResolvedValueOnce({
        output: { pieces: [written("repair", { draft: saved.draft })] },
      })
      .mockResolvedValueOnce({
        output: { pieces: [written("repair", { draft: null })] },
      });
    const tools = runtime();

    const result = await writeCmoMonthPieces(tools as never, input, authorized);

    expect(
      tools.executeTool.mock.calls.filter(
        ([call]) => call.capability === "update_social_post",
      ),
    ).toHaveLength(1);
    expect(result.refused.map((item) => item.id)).toContain("repair");
  });

  it("ignores unrequested batch IDs returned during repair and keeps refusal when repair echoes the rejected draft", async () => {
    const p1 = piece("p1");
    const p2 = piece("p2");
    const saved = [
      { ...p1, draft: "Healthy first post." },
      { ...p2, draft: "Opening shared with another post." },
    ];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [p1, p2] },
        pending: [p1, p2],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: { ...strategy, calendar: saved },
        pending: [],
        failedMedia: new Set(),
      });
    m.draftProblems.mockResolvedValue({
      problems: ["p2 opens like p1; give it its own first line."],
      costUsd: 0,
    });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p1", { draft: "Healthy first post." }),
            written("p2", { draft: "Opening shared with another post." }),
          ],
        },
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p1", { draft: "Unrequested overwrite of p1." }),
            written("p2", { draft: "Opening shared with another post." }),
          ],
        },
      });
    const tools = runtime();

    const result = await writeCmoMonthPieces(tools as never, input, authorized);

    const p1Updates = tools.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "update_social_post")
      .filter((call) => call.input.postId === "p1");
    expect(p1Updates).toHaveLength(1);
    expect(p1Updates[0]!.input.text).toBe("Healthy first post.");
    expect(result.refused.map((item) => item.id)).toContain("p2");
  });

  it("preserves each piece's original chunk proof lead when repairing a subset of chunks", async () => {
    const leads = [
      "Our brick was used at Oak Hall.",
      "Our tile was used at Bay Market.",
      "Our glaze was used at Sun Gallery.",
    ];
    m.brain = {
      ownerVerified: { proof: leads },
      profile: {
        proof: {
          findings: leads.map((point) => ({
            point,
            evidence: "fact",
            confidence: "high",
          })),
        },
      },
    };
    const entries = ["x", "facebook", "linkedin"].map((channel, index) =>
      piece(`p${index}`, { channel, format: "post" }),
    );
    const initial = {
      strategy: { ...strategy, calendar: entries },
      pending: entries,
      failedMedia: new Set(),
    };
    m.readCmoProduction
      .mockResolvedValueOnce(initial)
      .mockResolvedValue({ ...initial, pending: [] });
    m.draftProblems.mockResolvedValue({
      problems: ["p1 opens like p0.", "p2 opens like p0."],
      costUsd: 0,
    });
    m.generateText.mockImplementation(async ({ prompt }) => {
      const id = entries.find((entry) =>
        (prompt as string).includes(`- ${entry.id} `),
      )!.id;
      return { output: { pieces: [written(id)] } };
    });

    await writeCmoMonthPieces(runtime() as never, input, authorized);

    for (const id of ["p1", "p2"]) {
      const prompts = m.generateText.mock.calls
        .map(([req]) => req.prompt as string)
        .filter((prompt) => prompt.includes(`- ${id} `));
      expect(prompts).toHaveLength(2);
      const extractLead = (prompt: string) =>
        prompt
          .slice(
            prompt.indexOf("Lead with this proof"),
            prompt.indexOf("Write these"),
          )
          .split("\n")
          .filter((line) => line.startsWith("- Our "));
      expect(extractLead(prompts[1]!)).toEqual(extractLead(prompts[0]!));
    }
  });

  it("re-runs cmoDraftProblems on repaired drafts and keeps the refusal when a repair still repeats the opening", async () => {
    const p1 = piece("p1");
    const p2 = piece("p2");
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [p1, p2] },
        pending: [p1, p2],
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy: {
          ...strategy,
          calendar: [
            { ...p1, draft: "Stop guessing your prices on every launch." },
            { ...p2, draft: "Stop guessing your prices before shipping." },
          ],
        },
        pending: [],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: {
          ...strategy,
          calendar: [
            { ...p1, draft: "Stop guessing your prices on every launch." },
            {
              ...p2,
              draft: "Stop guessing your prices today with fixed fees.",
            },
          ],
        },
        pending: [],
        failedMedia: new Set(),
      });
    m.draftProblems
      .mockResolvedValueOnce({
        problems: [
          'p2 opens like p1 ("stop guessing your prices…"); give it its own first line.',
        ],
        costUsd: 0.0001,
      })
      .mockResolvedValueOnce({
        problems: [
          'p2 opens like p1 ("stop guessing your prices…"); give it its own first line.',
        ],
        costUsd: 0.0002,
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p1", {
              draft: "Stop guessing your prices on every launch.",
            }),
            written("p2", {
              draft: "Stop guessing your prices before shipping.",
            }),
          ],
        },
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p2", {
              draft: "Stop guessing your prices today with fixed fees.",
            }),
          ],
        },
      });
    const tools = runtime();

    const result = await writeCmoMonthPieces(tools as never, input, authorized);

    expect(m.draftProblems).toHaveBeenCalledTimes(2);
    expect(m.draftProblems).toHaveBeenNthCalledWith(
      2,
      expect.any(Array),
      undefined,
      { only: new Set(["p2"]) },
    );
    expect(m.chargeCheck).toHaveBeenCalledWith(
      input,
      expect.any(String),
      0.0002,
    );
    expect(result.refused).toEqual([
      {
        id: "p2",
        title: "Title p2",
        reason:
          'p2 opens like p1 ("stop guessing your prices…"); give it its own first line.',
      },
    ]);
  });

  it("keeps the initial image caption and only polishes the text post in a mixed chunk", async () => {
    vi.spyOn(envMod, "getEnv").mockReturnValue({
      ...envMod.getEnv(),
      CMO_PIECE_HARNESS_MODE: "stills_and_decks",
    });
    m.styles.on = false;
    const calendar = [
      piece("still", {
        channel: "linkedin",
        format: "image",
        claim: "Clay is shaped by hand.",
      }),
      piece("text", { channel: "linkedin", claim: "Glaze needs time to dry." }),
    ];
    m.readCmoProduction.mockResolvedValueOnce({
      strategy: { ...strategy, calendar },
      pending: calendar,
      failedMedia: new Set(),
    });
    const preview = "What do the ridges on a handmade vase tell you?";
    const polished = "Let the glaze dry before adding the second coat.";
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("still", {
              draft: preview,
              visual: "Hands shaping wet clay.",
            }),
            written("text", { draft: "It takes time for the glaze to dry." }),
          ],
        },
      })
      .mockResolvedValueOnce({
        output: {
          posts: [
            { id: "text", selfAudit: "Shorter", draft: polished, script: null },
          ],
        },
      });
    const tools = runtime();
    await writeCmoMonthPieces(writerRuntime(tools), input, {
      turn: { ...authorizedTurn, versionId: "cmo-v36" },
    } as never);
    const editor = m.generateText.mock.calls.find(
      ([call]) => call.telemetry?.functionId === "cmo-post-humanizer",
    );
    expect(editor?.[0].prompt).toContain("id: text");
    expect(editor?.[0].prompt).not.toContain("id: still");
    const drafts = tools.executeTool.mock.calls.flatMap(([call]) =>
      call.capability === "update_social_post" ? [call.input.text] : [],
    );
    expect(drafts).toEqual([preview, polished]);
  });

  it.each([
    { mode: "all", split: false, active: false },
    { mode: "off", split: false, active: false },
    { mode: "all", split: true, active: false },
    { mode: "off", split: true, active: true },
  ] as const)(
    "only polishes cross-posts outside the video harness ($mode, split $split, active $active)",
    async ({ mode, split, active }) => {
      vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_PIECE_HARNESS_MODE: mode,
      });
      const claim = "The gallery shows how each piece was made.";
      const preview = "Follow the potter from wheel to kiln.";
      const tour = {
        shortFormat: "site_tour" as const,
        script:
          "Open the gallery and choose a vase to see every stage from wet clay to fired glaze.",
        visual: "Tour the gallery and open the vase detail page.",
      };
      const calendar = [
        piece("copy", {
          channel: "youtube",
          format: "short",
          videoOf: "tour",
          claim,
        }),
        piece("tour", {
          channel: "instagram",
          format: "reel",
          claim,
          ...(split ? { ...tour, draft: preview } : {}),
        }),
      ];
      m.readCmoProduction.mockResolvedValueOnce({
        strategy: { ...strategy, calendar },
        strategyPieces: calendar,
        activeVideoHarnessIds: new Set(active ? ["tour"] : []),
        pending: split ? [calendar[0]] : calendar,
        failedMedia: new Set(),
      });
      const title = "How a clay vase goes from the wheel to the kiln";
      m.generateText.mockImplementation(async ({ prompt, telemetry }) => {
        if (telemetry?.functionId === "cmo-post-humanizer")
          return { output: { posts: [] } };
        const post = prompt.includes("- copy ")
          ? written("copy", { draft: title })
          : written("tour", { ...tour, draft: preview });
        return { output: { pieces: [post] } };
      });

      const tools = runtime();
      const result = await writeCmoMonthPieces(writerRuntime(tools), input, {
        turn: { ...authorizedTurn, versionId: "cmo-v36" },
      } as never);
      expect(result.refused).toEqual([]);
      const drafts = tools.executeTool.mock.calls.flatMap(([call]) =>
        call.capability === "update_social_post" ? [call.input.text] : [],
      );
      expect(drafts).toEqual(split ? [title] : [preview, title]);
      const editors = m.generateText.mock.calls.filter(
        ([call]) => call.telemetry?.functionId === "cmo-post-humanizer",
      );
      if (mode === "all" || active) {
        expect(editors).toHaveLength(0);
      } else {
        const editor = editors.find(([call]) =>
          call.prompt.includes("id: copy"),
        );
        expect(editor?.[0].prompt).toContain('"mode":"site_tour"');
      }
    },
  );

  it("unlocks Phase 2 videoOf copies when a failedMedia short-video parent updates only visual", async () => {
    const v20 = {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v20",
      },
    } as never;
    const savedScript =
      "Every cup leaves our kiln after forty-eight hours of slow cooling so the glaze never crazes in daily service.";
    const parent = piece("parent", {
      channel: "instagram",
      format: "reel",
      claim: "Slow-cooled glaze lasts daily service.",
      shortFormat: "top_three",
      script: savedScript,
      visual: "Old failed studio visual",
    });
    const copy = piece("copy", {
      channel: "youtube",
      format: "short",
      videoOf: "parent",
      claim: "Slow-cooled glaze lasts daily service.",
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: { ...strategy, calendar: [parent, copy] },
        pending: [parent, copy],
        failedMedia: new Set(["parent"]),
      })
      .mockResolvedValue({
        strategy: {
          ...strategy,
          calendar: [
            {
              ...parent,
              visual: "Warm close-up of the stoneware rim beside a kiln shelf.",
              draft: "Parent caption.",
            },
            {
              ...copy,
              draft:
                "How slow-cooled stoneware glaze survives daily cafe service",
            },
          ],
        },
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("parent", {
              shortFormat: null,
              visualFileIds: ["file-section", "file-home"],
              script: null,
              visual: "Warm close-up of the stoneware rim beside a kiln shelf.",
              draft: "Parent caption.",
            }),
          ],
        },
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("copy", {
              draft:
                "How slow-cooled stoneware glaze survives daily cafe service",
            }),
          ],
        },
      });
    const tools = runtime();

    const result = await writeCmoMonthPieces(tools as never, input, v20);

    const saved = tools.executeTool.mock.calls.flatMap(([call]) =>
      call.capability === "save_strategy" ? call.input.strategy.calendar : [],
    );
    expect(
      saved.find((entry) => entry.id === parent.id)?.visualFileIds,
    ).toEqual(["file-section"]);
    expect(m.generateText).toHaveBeenCalledTimes(2);
    const phase2Prompt = m.generateText.mock.calls[1]![0].prompt as string;
    expect(phase2Prompt).toContain(savedScript);
    expect(phase2Prompt).toContain(
      "Warm close-up of the stoneware rim beside a kiln shelf.",
    );
    expect(
      tools.executeTool.mock.calls.some(
        ([call]) =>
          call.capability === "update_social_post" &&
          call.input.postId === "copy" &&
          call.input.text ===
            "How slow-cooled stoneware glaze survives daily cafe service",
      ),
    ).toBe(true);
    expect(result.refused).toEqual([]);
    expect(result.blocked).toBeUndefined();
  });

  it("keeps the known quality refusal when a slow repair leaves no time for post-repair recheck", async () => {
    const first = piece("p1", {
      draft: "Stop guessing your prices on every launch.",
    });
    const target = piece("p2");
    const bad = "Stop guessing your prices before shipping.";
    const stillBad = "Stop guessing your prices today with fixed fees.";
    const view = (caption: string | null) => ({
      strategy: {
        ...strategy,
        calendar: [first, { ...target, draft: caption }],
      },
      pending: caption ? [] : [target],
      failedMedia: new Set<string>(),
    });
    m.readCmoProduction
      .mockResolvedValueOnce(view(null))
      .mockResolvedValueOnce(view(bad))
      .mockResolvedValue(view(stillBad));
    m.draftProblems.mockResolvedValue({
      problems: ["p2 opens like p1; give it its own first line."],
      costUsd: 0,
    });
    let now = Date.parse("2026-11-21T08:00:00Z");
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    m.generateText
      .mockImplementationOnce(async () => {
        now += 30_000;
        return { output: { pieces: [written("p2", { draft: bad })] } };
      })
      .mockImplementationOnce(async () => {
        now += 52_000;
        return { output: { pieces: [written("p2", { draft: stillBad })] } };
      });
    const tools = runtime(({ capability, input: args }) => {
      if (capability === "update_social_post" && args.text === stillBad)
        now += 4_000;
      return null;
    });
    try {
      const result = await writeCmoMonthPieces(
        tools as never,
        input,
        authorized,
      );
      expect(m.generateText).toHaveBeenCalledTimes(2);
      expect(
        tools.executeTool.mock.calls.some(
          ([call]) =>
            call.capability === "update_social_post" &&
            call.input.text === stillBad,
        ),
      ).toBe(true);
      expect(m.draftProblems).toHaveBeenCalledTimes(1);
      expect(result.refused.map((item) => item.id)).toContain("p2");
      expect(result.refused[0]?.reason).toMatch(/could not be rechecked/);
      expect(result.next).toContain("Fix each refused piece");
    } finally {
      clock.mockRestore();
    }
  });

  it("does not re-save visual/entry metadata during a caption-only repair pass", async () => {
    await checkCaptionRepair(false);
  });

  it("keeps saved media when a caption repair drifts onto a sibling pillar", async () => {
    await checkCaptionRepair(true);
  });

  async function checkCaptionRepair(drift: boolean) {
    const first = piece("p1", {
      pillar: "Warehouse safety",
      draft: "Stop guessing your prices on every launch.",
    });
    const target = piece("p2", { format: "image" });
    const bad = "Stop guessing your prices before shipping.";
    const fixed = drift
      ? "Warehouse safety starts with a daily inspection."
      : "Publish fixed pricing before launch day.";
    const view = (caption: string | null) => ({
      strategy: {
        ...strategy,
        pillars: [
          { name: "Warehouse safety", share: 50 },
          { name: "Launch", share: 50 },
        ],
        calendar: [first, { ...target, draft: caption }],
      },
      pending: caption ? [] : [target],
      failedMedia: new Set<string>(),
    });
    m.readCmoProduction
      .mockResolvedValueOnce(view(null))
      .mockResolvedValueOnce(view(bad))
      .mockResolvedValue(view(drift ? bad : fixed));
    m.draftProblems
      .mockResolvedValueOnce({
        problems: ["p2 opens like p1; give it its own first line."],
        costUsd: 0,
      })
      .mockResolvedValueOnce({ problems: [], costUsd: 0 });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p2", {
              draft: bad,
              visual: "Founder pointing at a clear price card on a clean desk",
            }),
          ],
        },
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("p2", {
              draft: fixed,
              visual: "Completely different visual that must not overwrite",
            }),
          ],
        },
      });
    const tools = runtime(() => null);

    const result = await writeCmoMonthPieces(tools as never, input, authorized);
    if (drift) expect(result.refused[0]?.reason).toContain("off pillar");

    const strategyPieceSaves = tools.executeTool.mock.calls.filter(
      ([call]) =>
        call.capability === "save_strategy" &&
        (call.input as { part?: string }).part === "pieces",
    );
    // Pass 1 saved the visual once; the caption-only repair pass did NOT overwrite it.
    expect(strategyPieceSaves).toHaveLength(1);
    expect(
      tools.executeTool.mock.calls.some(
        ([call]) =>
          call.capability === "update_social_post" && call.input.text === fixed,
      ),
    ).toBe(!drift);
  }

  it.each([
    { alreadyDrafted: false, returnedVisual: null },
    {
      alreadyDrafted: false,
      returnedVisual: "Rejected visual of the potter's kiln.",
    },
    { alreadyDrafted: true, returnedVisual: null },
  ])(
    "holds dependent child captions until a failed parent visual is replaced (alreadyDrafted=$alreadyDrafted, returnedVisual=$returnedVisual)",
    async ({ alreadyDrafted, returnedVisual }) => {
      const script =
        "Every cup leaves our kiln after forty-eight hours of slow cooling so the glaze never crazes in daily service.";
      const parent = piece("parent", {
        channel: "instagram",
        format: "reel",
        claim: "Slow-cooled glaze lasts daily service.",
        shortFormat: "top_three",
        script,
        visual: "Rejected visual of the potter's kiln.",
        ...(alreadyDrafted ? { draft: "Parent's saved caption." } : {}),
      });
      const child = piece("copy", {
        channel: "youtube",
        format: "short",
        videoOf: "parent",
        claim: parent.claim,
      });
      const calendar = [parent, child];
      m.readCmoProduction.mockResolvedValue({
        strategy: { ...strategy, calendar },
        pending: calendar,
        failedMedia: new Set(["parent"]),
      });
      m.generateText.mockImplementation(async ({ prompt }) => ({
        output: {
          pieces: prompt.includes("- copy ")
            ? [
                written("copy", {
                  draft: "Child caption for the rejected visual.",
                }),
              ]
            : [
                written("parent", {
                  shortFormat: "top_three",
                  script,
                  visual: returnedVisual,
                  draft: "Parent's saved caption.",
                }),
              ],
        },
      }));
      const tools = runtime();
      const result = await writeCmoMonthPieces(tools as never, input, {
        turn: {
          id: "turn-1",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "cmo-v20",
        },
      } as never);
      const childCaptions = tools.executeTool.mock.calls.filter(
        ([call]) =>
          call.capability === "update_social_post" &&
          call.input.postId === "copy",
      );
      expect(childCaptions).toHaveLength(0);
      expect(result.blocked).toEqual([
        expect.objectContaining({ id: "copy", waitingOn: "parent" }),
      ]);
      if (!alreadyDrafted) {
        expect(result.refused.map((item) => item.id)).toContain("parent");
      }
    },
  );

  it("does not clear a still-failing repair hidden behind the six-message display cap", async () => {
    const { cmoDraftProblems: realCheck } = await vi.importActual<
      typeof import("../cmo-plan-review.service")
    >("../cmo-plan-review.service");
    const anchor = piece("older", {
      draft:
        "Our studio prints on paper made from cotton. A visit to the kiln.",
    });
    // Isolate the semantic repair cap from the weekly feed check.
    const targets = Array.from({ length: 6 }, (_, i) =>
      piece(`p${i + 1}`, { channel: "facebook" }),
    );
    const first = (id: string) =>
      `Our studio prints on recycled pulp for ${id}.`;
    const fixed = (id: string) =>
      id === "p6"
        ? "Cotton paper comes from the mill and goes to the kiln."
        : `Our studio prints on paper made from cotton in run ${id}.`;
    const snapshot = (caption?: (id: string) => string) => ({
      strategy: {
        ...strategy,
        calendar: [
          anchor,
          ...targets.map((p) => (caption ? { ...p, draft: caption(p.id) } : p)),
        ],
      },
      pending: caption ? [] : targets,
      failedMedia: new Set<string>(),
    });
    const last = snapshot(fixed);
    const embed = async (texts: readonly string[]) => ({
      costUsd: 0,
      embeddings: texts.map((t, i) => {
        const v = Array<number>(68).fill(0);
        v[t.toLowerCase().includes("kiln") ? 0 : i + 1] = 1;
        return v;
      }),
    });
    m.readCmoProduction
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(snapshot(first))
      .mockResolvedValue(last);
    m.draftProblems.mockImplementation((calendar, _embed, opts) =>
      realCheck(calendar, embed, opts),
    );
    const writtenIds = new Set<string>();
    m.generateText.mockImplementation(async ({ prompt }) => ({
      output: {
        pieces: targets
          .filter((p) => prompt.includes(`- ${p.id} `))
          .map((p) => {
            const text = writtenIds.has(p.id) ? fixed(p.id) : first(p.id);
            writtenIds.add(p.id);
            return written(p.id, { draft: text });
          }),
      },
    }));
    const run = await writeCmoMonthPieces(
      runtime() as never,
      input,
      authorized,
    );
    expect(m.draftProblems).toHaveBeenCalledTimes(2);
    expect(m.draftProblems.mock.calls[1]![2].only.has("p6")).toBe(true);
    const hidden = await realCheck(
      last.strategy.calendar as Parameters<typeof realCheck>[0],
      embed,
      { only: new Set(["p6"]) },
    );
    expect(
      hidden.problems.some((x) =>
        x.startsWith("p6 says nearly what older says"),
      ),
    ).toBe(true);
    expect(run.refused.map((r) => r.id)).toContain("p6");
  });
});

describe("single-pass social copy", () => {
  it.each([
    ["photo", "14 days", true],
    ["card", "14 days", true],
    ["card", "4 days", false],
    ["card", "14%", false],
  ] as const)(
    "saves grounded lettering for a %s with a proposed stat of %s",
    async (imageTreatment, label, grounded) => {
      m.styles.on = imageTreatment === "photo";
      const visual =
        "An illustrator checks a calendar with no screens visible.";
      const post = piece("trial", {
        format: "image",
        imageTreatment,
        claim: "The trial lasts 14 days.",
      });
      const draft =
        "Your trial ends in 14 days. Set a reminder before renewal.";
      const feedCopy = {
        kind: "stat",
        kicker: "Trial terms",
        takeaway: "Set a reminder before renewal.",
        items: [{ label, text: "until the trial ends" }],
      };
      m.readCmoProduction
        .mockResolvedValueOnce({
          strategy: { ...strategy, calendar: [post] },
          pending: [post],
          failedMedia: new Set(),
        })
        .mockResolvedValue({
          strategy: { ...strategy, calendar: [{ ...post, draft }] },
          pending: [],
          failedMedia: new Set(),
        });
      m.generateText.mockResolvedValueOnce({
        output: {
          pieces: [
            written(post.id, {
              draft,
              visual,
              styleLook: "Studio portrait",
              headline: "When does your trial end?",
              feedCopy,
            }),
          ],
        },
      });
      const tools = runtime();
      await writeCmoMonthPieces(writerRuntime(tools), input, {
        turn: { ...authorizedTurn, versionId: "cmo-v37" },
      } as never);
      expect(m.generateText).toHaveBeenCalledTimes(1);
      const saved = tools.executeTool.mock.calls
        .map(([call]) => call)
        .find((call) => call.capability === "save_strategy")?.input.strategy
        .calendar[0];
      expect(saved).toMatchObject({ imageTreatment });
      if (imageTreatment === "photo") expect(saved?.visual).toBe(visual);
      expect(saved?.feedCopy).toEqual(grounded ? feedCopy : undefined);
      expect(m.generateText.mock.calls[0]?.[0].system).toContain("feedCopy");
    },
  );

  it("writes and grounds an original v37 Reel in one low-effort strong model call", async () => {
    const reel = piece("reel", {
      channel: "instagram",
      format: "reel",
      approach: "product-led",
      claim: "The shipping screen shows the delivery date before checkout.",
    });
    const script =
      "The party starts before your parcel arrives. Check the delivery date beside each shipping option before you pay.";
    const hookLine = "Parcel arrives too late";
    m.readCmoProduction.mockResolvedValueOnce({
      strategy: { ...strategy, calendar: [reel] },
      pending: [reel],
      failedMedia: new Set(),
    });
    m.generateText.mockResolvedValueOnce({
      output: {
        pieces: [
          written(reel.id, {
            shortFormat: "voiceover",
            script,
            hookLine,
            languageCode: "en",
            visualFileIds: ["file-home", "file-section", "unknown"],
          }),
        ],
      },
      usage: { inputTokens: 1200, outputTokens: 400 },
    });

    const tools = runtime();
    await writeCmoMonthPieces(writerRuntime(tools), input, {
      turn: { ...authorizedTurn, versionId: "cmo-v37" },
    } as never);

    expect(m.generateText).toHaveBeenCalledTimes(1);
    const call = m.generateText.mock.calls[0]![0];
    expect(call.system).toContain("Leave hookCandidates null");
    expect(call.system).not.toContain("Each slide must advance the argument");
    expect(call.system).not.toContain("a place, hands, an object, light");
    expect(call.prompt).toContain("For voiceover set visual to null");
    expect(call.prompt).toContain("write its script and choose a shortFormat");
    expect(call.prompt).not.toContain("(write its visual)");
    expect(call.prompt).toContain("40 to 60 spoken words");
    expect(call.prompt).toContain(
      "The spoken opening and hookLine work as a pair",
    );
    expect(call.providerOptions.openai.reasoningEffort).toBe("low");
    expect(m.append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "step.completed",
        data: expect.objectContaining({
          modelId: "openai/gpt-6.2-sol",
          reasoningEffort: "low",
        }),
      }),
    );
    const save = tools.executeTool.mock.calls.find(
      ([call]) => call.capability === "save_strategy",
    )?.[0];
    expect(save?.input).toMatchObject({
      strategy: {
        calendar: [
          {
            id: reel.id,
            script,
            hookLine,
            languageCode: "en",
            visualFileIds: ["file-section"],
          },
        ],
      },
    });
  });

  it("requires a new script after a failed voiceover, even when the writer invents a fresh scene", async () => {
    const script =
      "The parcel comes too late. Check the arrival date before paying for delivery.";
    const reel = piece("reel", {
      channel: "instagram",
      format: "reel",
      approach: "product-led",
      claim: "The shipping screen shows delivery dates.",
      shortFormat: "voiceover",
      script,
    });
    m.readCmoProduction.mockResolvedValue({
      strategy: { ...strategy, calendar: [reel] },
      pending: [reel],
      failedMedia: new Set([reel.id]),
    });
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written(reel.id, {
            shortFormat: "voiceover",
            script,
            visual: "A clock beside a parcel.",
          }),
        ],
      },
    });
    const tools = runtime();
    const result = await writeCmoMonthPieces(writerRuntime(tools), input, {
      turn: { ...authorizedTurn, versionId: "cmo-v37" },
    } as never);
    expect(result.refused[0]?.reason).toContain("Write a different script");
    expect(
      tools.executeTool.mock.calls.some(
        ([call]) => call.capability === "save_strategy",
      ),
    ).toBe(false);
  });

  it("keeps the opening, script and proof together for original vertical shorts", () => {
    const originals = [
      piece("clip", { channel: "tiktok", format: "video" }),
      piece("reel", { channel: "instagram", format: "reel" }),
      piece("short", { channel: "youtube", format: "short" }),
    ];
    const batch = [
      ...originals,
      piece("copy", { channel: "youtube", format: "short", videoOf: "clip" }),
      piece("host", { channel: "instagram", format: "talking_video" }),
    ];
    const strongIds = (id: "cmo-v36" | "cmo-v37") => {
      const version = getSokoBotVersion(id);
      return cmoPrimaryWriterChunks(batch, version, new Map()).flatMap(
        ({ chunk, singlePassModel }) =>
          singlePassModel === version.strongModel ? chunk.map((p) => p.id) : [],
      );
    };
    expect(strongIds("cmo-v36")).toEqual([]);
    expect(strongIds("cmo-v37")).toEqual(["clip", "reel", "short"]);
    const prompt = (singlePass?: "short") =>
      cmoChunkPrompt(originals, new Set(), new Map(), [], [], { singlePass });
    expect(prompt("short")).toContain("verified calculation with its units");
    expect(prompt("short")).toContain("explicit exclusion");
    expect(prompt()).toContain("Never invent physical props");
    expect(prompt()).toContain("Set visualFileIds to []");
    expect(prompt()).not.toContain("verified calculation with its units");
  });

  it("separates buyer posts, Instagram carousels and Reels even on the same model", () => {
    const posts = [
      piece("x1"),
      piece("offer"),
      piece("li", {
        channel: "linkedin",
        format: "image",
        approach: "product-led",
      }),
      piece("news", { angle: "news_share" }),
      piece("x2"),
      piece("video", { format: "video" }),
      piece("child", { videoOf: "video" }),
      piece("other", { channel: "instagram", format: "image" }),
      piece("slides", { channel: "instagram", format: "carousel" }),
      piece("reel", { channel: "instagram", format: "reel" }),
      piece("demo", {
        channel: "instagram",
        format: "carousel",
        approach: "product-led",
      }),
      piece("proof", {
        channel: "instagram",
        format: "carousel",
        approach: "social-proof",
      }),
      piece("promo", {
        channel: "facebook",
        format: "link",
        approach: "promotional",
      }),
      piece("newsSlides", {
        channel: "instagram",
        format: "carousel",
        angle: "news_share",
      }),
      piece("x3"),
    ];
    const offers = new Map([
      ["offer", "Visit the site"],
      ["promo", "View plans"],
    ]);
    const original = cmoPrimaryWriterChunks(
      posts,
      getSokoBotVersion("cmo-v36"),
      offers,
    );
    expect(original.map(({ chunk }) => chunk)).toEqual(cmoWriterChunks(posts));
    expect(
      original.every(
        ({ singlePass, singlePassModel }) => !singlePass && !singlePassModel,
      ),
    ).toBe(true);
    const routes = cmoPrimaryWriterChunks(
      posts,
      getSokoBotVersion("cmo-v37"),
      offers,
    );
    expect(
      routes
        .filter(({ singlePassModel }) => singlePassModel)
        .map(({ chunk, singlePass, singlePassModel }) => [
          singlePass,
          singlePassModel,
          chunk.map((p) => p.id),
        ]),
    ).toEqual([
      ["buyer", "openai/gpt-6.2-sol", ["x1", "x2"]],
      ["buyer", "openai/gpt-6.2-sol", ["x3"]],
      ["buyer", "openai/gpt-6.2-sol", ["li"]],
      ["carousel", "openai/gpt-6.2-sol", ["slides", "demo"]],
      ["short", "openai/gpt-6.2-sol", ["reel"]],
    ]);
    expect(
      routes
        .flatMap(({ chunk }) => chunk)
        .map((p) => p.id)
        .sort(),
    ).toEqual(posts.map((p) => p.id).sort());
  });

  it("writes a carousel and caption together without a second rewrite", async () => {
    const post = piece("slides", {
      channel: "instagram",
      format: "carousel",
      claim: "Which release can wait?",
    });
    const slides = [
      "Which release can wait?",
      "The demo expires tomorrow",
      "Send the demo first",
    ];
    const slideHeadlines = ["Two releases", "One deadline", "Demo first"];
    const caption = "Check which invitation expires before Friday.";
    const plan = { ...strategy, calendar: [post] };
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: plan,
        pending: [post],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        strategy: {
          ...plan,
          calendar: [{ ...post, draft: caption, slides, slideHeadlines }],
        },
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText.mockResolvedValueOnce({
      output: {
        pieces: [
          written(post.id, {
            draft: caption,
            slides,
            slideHeadlines,
            visual: "A launch calendar",
          }),
        ],
      },
    });
    const tools = runtime();
    await writeCmoMonthPieces(writerRuntime(tools), input, {
      turn: { ...authorizedTurn, versionId: "cmo-v37" },
    } as never);
    expect(m.generateText).toHaveBeenCalledTimes(1);
    const call = m.generateText.mock.calls[0]![0];
    expect(call.providerOptions.openai.reasoningEffort).toBe("low");
    expect(call.system).toContain("Each slide must advance the argument");
    expect(call.system).toContain("sentence case");
    expect(call.system).toContain("a practical test that adds to the image");
    expect(call.prompt).toContain("carousel of 3 slides");
    expect(call.prompt).not.toContain("one sentence per selected picture");
    expect(call.prompt).not.toContain(
      "slides (instagram/educational): format ",
    );
    expect(tools.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "save_strategy",
        input: expect.objectContaining({
          strategy: expect.objectContaining({
            calendar: [
              expect.objectContaining({ id: post.id, slides, slideHeadlines }),
            ],
          }),
        }),
      }),
    );
    expect(tools.executeTool).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "update_social_post",
        input: expect.objectContaining({ postId: post.id, text: caption }),
      }),
    );
    expect(m.append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "step.completed",
        data: expect.objectContaining({ modelId: "openai/gpt-6.2-sol" }),
      }),
    );
  });

  it("keeps buyer and carousel guides separate in a mixed X and Instagram batch", async () => {
    const posts = [
      piece("notice", { claim: "When should a team announce a release?" }),
      piece("gallery", {
        channel: "instagram",
        format: "carousel",
        claim: "Which demo shows the fix?",
      }),
    ];
    m.readCmoProduction.mockResolvedValueOnce({
      strategy: { ...strategy, calendar: posts },
      pending: posts,
      failedMedia: new Set(),
    });
    m.generateText.mockImplementation(async ({ prompt }) => ({
      output: {
        pieces: prompt.includes("- gallery ")
          ? [
              written("gallery", {
                visual: "Two versions of a calendar",
                slides: ["Before", "Change", "After"],
              }),
            ]
          : [written("notice")],
      },
    }));
    await writeCmoMonthPieces(writerRuntime(runtime()), input, {
      turn: { ...authorizedTurn, versionId: "cmo-v37" },
    } as never);
    expect(m.generateText).toHaveBeenCalledTimes(2);
    const systemFor = (id: string) =>
      m.generateText.mock.calls.find(([call]) =>
        call.prompt.includes(`- ${id} `),
      )?.[0].system;
    const buyer = systemFor("notice");
    const carousel = systemFor("gallery");
    expect(buyer).toContain("Use any assigned shape");
    expect(buyer).not.toContain("Each slide must advance the argument");
    expect(carousel).toContain("Each slide must advance the argument");
    expect(carousel).not.toContain("Use any assigned shape");
  });

  it.each([
    ["educational", "x", null, null],
    ["product-led", "x", "file-home", null],
    ["product-led", "x", "file-home", "Check the release date"],
    ["product-led", "linkedin", "file-section", "Who approves the release?"],
  ] as const)(
    "writes %s copy for %s in one pass and grounds %s with headline %s",
    async (approach, channel, capture, headline) => {
      const post = piece("first", {
        approach,
        channel,
        format: capture ? "image" : "post",
        claim: "Who approves the release?",
      });
      const plan = {
        ...strategy,
        focus: {
          segment: "Release managers",
          problem: "Posts miss the launch while waiting for sign-off.",
          objections: ["We need to verify the release date."],
          where: ["X"],
        } satisfies MarketingStrategyPlan["focus"],
        calendar: [post],
      };
      const tools = runtime();
      m.readCmoProduction
        .mockResolvedValueOnce({
          strategy: plan,
          pending: [post],
          failedMedia: new Set(),
        })
        .mockResolvedValue({
          strategy: {
            ...plan,
            calendar: [{ ...post, draft: "Words of first" }],
          },
          pending: [],
          failedMedia: new Set(),
        });
      m.generateText.mockResolvedValueOnce({
        output: {
          pieces: [
            written(
              post.id,
              capture
                ? {
                    visual: "A release date circled on a calendar",
                    visualFileIds: [capture],
                    headline,
                  }
                : {},
            ),
          ],
        },
        usage: { inputTokens: 1200, outputTokens: 400 },
      });
      await writeCmoMonthPieces(writerRuntime(tools), input, {
        turn: { ...authorizedTurn, versionId: "cmo-v37" },
      } as never);
      expect(tools.executeTool).toHaveBeenCalledWith(
        expect.objectContaining({
          capability: "update_social_post",
          input: expect.objectContaining({
            postId: post.id,
            text: "Words of first",
          }),
        }),
      );
      if (capture) {
        const save = tools.executeTool.mock.calls.find(
          ([call]) => call.capability === "save_strategy",
        )?.[0];
        expect(save?.input).toMatchObject({
          strategy: {
            calendar: [
              {
                id: post.id,
                imageTreatment: headline ? "card" : "template",
                visualFileIds: headline ? [capture] : [],
              },
            ],
          },
        });
      }
      expect(m.generateText).toHaveBeenCalledTimes(1);
      const call = m.generateText.mock.calls[0]?.[0];
      expect(
        call.prompt.includes(`first (${channel}/${approach}): format `),
      ).toBe(approach === "educational");
      expect(call.system).toContain("Release managers");
      expect(call.system).toContain('"kind":"homepage"');
      expect(call.system).toContain("Use the editorial evidence privately");
      expect(call.system).toContain(
        "Plan the visual before writing the caption",
      );
      expect(call.system).toContain("Leave hookCandidates null");
      expect(call.system).toContain("Use any assigned shape");
      expect(call.system).toContain("internal research IDs");
      expect(call.system).toContain('"first comment" on X');
      expect(call.providerOptions.openai.reasoningEffort).toBe("low");
      expect(m.append).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "step.completed",
          data: expect.objectContaining({ modelId: "openai/gpt-6.2-sol" }),
        }),
      );
    },
  );
});

describe("cmoWriterModelConfig (opt-in strongPostWriter)", () => {
  it("keeps frozen shipped versions on version.model at low effort and upgrades opted-in strongPostWriter to strongModel at medium", () => {
    const frozen = cmoWriterModelConfig({
      profile: "cmo",
      model: "openai/gpt-6-luna",
      strongModel: "openai/gpt-6.2-sol",
    });
    expect(frozen).toEqual({
      modelId: "openai/gpt-6-luna",
      reasoningEffort: "low",
      chunkTimeoutMs: 75_000,
    });

    const optedIn = cmoWriterModelConfig({
      profile: "cmo",
      model: "openai/gpt-6-luna",
      strongModel: "openai/gpt-6.2-sol",
      strongPostWriter: true,
    });
    expect(optedIn).toEqual({
      modelId: "openai/gpt-6.2-sol",
      reasoningEffort: "medium",
      chunkTimeoutMs: 85_000,
    });
    expect(
      cmoWriterModelTimeoutMs(
        cmoMonthWriterBudgetMs(),
        0,
        optedIn.chunkTimeoutMs,
      ),
    ).toBe(85_000);

    // Non-CMO or missing strongModel never upgrades.
    expect(
      cmoWriterModelConfig({
        model: "openai/gpt-6-luna",
        strongModel: "openai/gpt-6.2-sol",
        strongPostWriter: true,
      }).modelId,
    ).toBe("openai/gpt-6-luna");
    expect(
      cmoWriterModelConfig({
        profile: "cmo",
        model: "openai/gpt-6-luna",
        strongPostWriter: true,
      }).modelId,
    ).toBe("openai/gpt-6-luna");
  });

  it.each(["primary", "volume", "syndicated", null])(
    "writes cmo-v45's %s posts on GPT-6.2 Sol at low effort, and cmo-v43's on DeepSeek",
    async (role) => {
      const { getSokoBotVersion } =
        await vi.importActual<typeof import("@sokosumi/soko-bot")>(
          "@sokosumi/soko-bot",
        );
      expect(cmoWriterModelConfig(getSokoBotVersion("cmo-v45"), role)).toEqual({
        modelId: "openai/gpt-6.2-sol",
        reasoningEffort: "low",
        chunkTimeoutMs: 85_000,
      });
      expect(
        cmoWriterModelConfig(getSokoBotVersion("cmo-v43"), role).modelId,
      ).toBe("deepseek/deepseek-v4.1-flash");
    },
  );

  it("runs writeCmoMonthPieces chunks on strongModel at medium reasoningEffort when strongPostWriter is enabled", async () => {
    const sokoBot = await import("@sokosumi/soko-bot");
    const baseVersion = sokoBot.getSokoBotVersion("cmo-v25");
    const spy = vi.spyOn(sokoBot, "getSokoBotVersion").mockReturnValue({
      ...baseVersion,
      strongModel: "openai/gpt-6.2-sol",
      strongPostWriter: true,
    });
    try {
      m.referenceFindMany.mockResolvedValue([]);
      const p1 = piece("sol-1", { claim: "Unique industry angle." });
      m.readCmoProduction
        .mockResolvedValueOnce({
          strategy: { ...strategy, calendar: [p1] },
          pending: [p1],
          failedMedia: new Set(),
        })
        .mockResolvedValue({
          strategy: { ...strategy, calendar: [{ ...p1, draft: "Sol draft." }] },
          pending: [],
          failedMedia: new Set(),
        });
      m.generateText.mockResolvedValueOnce({
        output: { pieces: [written("sol-1", { draft: "Sol draft." })] },
        usage: { inputTokens: 1200, outputTokens: 400 },
      });

      await writeCmoMonthPieces(runtime() as never, input, {
        turn: {
          id: "turn-1",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "cmo-v25",
        },
      } as never);

      expect(m.modelRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          role: "agent",
          model: "openai/gpt-6.2-sol",
        }),
      );
      expect(m.generateText).toHaveBeenCalledWith(
        expect.objectContaining({
          providerOptions: expect.objectContaining({
            openai: { reasoningEffort: "medium" },
          }),
        }),
      );
      expect(m.append).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "step.completed",
          data: expect.objectContaining({ modelId: "openai/gpt-6.2-sol" }),
        }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("routes supporting, syndicated, and side channel roles to version.model at low effort while keeping primary on strongModel", () => {
    const version = {
      profile: "cmo" as const,
      model: "openai/gpt-6-luna",
      strongModel: "openai/gpt-6.2-sol",
      strongPostWriter: true as const,
    };

    for (const primaryRole of ["primary", "main", undefined, null]) {
      expect(cmoWriterModelConfig(version, primaryRole)).toEqual({
        modelId: "openai/gpt-6.2-sol",
        reasoningEffort: "medium",
        chunkTimeoutMs: 85_000,
      });
    }

    for (const volumeRole of ["supporting", "syndicated", "side"]) {
      expect(cmoWriterModelConfig(version, volumeRole)).toEqual({
        modelId: "openai/gpt-6-luna",
        reasoningEffort: "low",
        chunkTimeoutMs: 75_000,
      });
    }
  });

  it("uses strongModel for primary channel chunks and version.model for syndicated/supporting chunks in the same batch", async () => {
    const sokoBot = await import("@sokosumi/soko-bot");
    const baseVersion = sokoBot.getSokoBotVersion("cmo-v25");
    const spy = vi.spyOn(sokoBot, "getSokoBotVersion").mockReturnValue({
      ...baseVersion,
      model: "openai/gpt-6-luna",
      strongModel: "openai/gpt-6.2-sol",
      strongPostWriter: true,
    });
    try {
      m.referenceFindMany.mockResolvedValue([]);
      const primaryPiece = piece("x-1", {
        channel: "x",
        format: "post",
        claim: "Primary angle.",
      });
      const syndicatedPiece = piece("fb-1", {
        channel: "facebook",
        format: "image",
        claim: "Syndicated angle.",
      });
      const tieredStrategy = {
        ...strategy,
        channels: [
          { channel: "x", cadence: "6 a day", why: "Primary", role: "primary" },
          {
            channel: "facebook",
            cadence: "2 a day",
            why: "Syndicated",
            role: "syndicated",
          },
        ],
        calendar: [primaryPiece, syndicatedPiece],
      };
      m.readCmoProduction
        .mockResolvedValueOnce({
          strategy: tieredStrategy,
          pending: [primaryPiece, syndicatedPiece],
          failedMedia: new Set(),
        })
        .mockResolvedValue({
          strategy: {
            ...tieredStrategy,
            calendar: [
              { ...primaryPiece, draft: "X draft." },
              { ...syndicatedPiece, draft: "FB draft." },
            ],
          },
          pending: [],
          failedMedia: new Set(),
        });
      m.generateText.mockImplementation(async (req: { prompt: string }) => {
        if (req.prompt.includes("- x-1 ")) {
          return {
            output: { pieces: [written("x-1", { draft: "X draft." })] },
            usage: { inputTokens: 800, outputTokens: 200 },
          };
        }
        return {
          output: { pieces: [written("fb-1", { draft: "FB draft." })] },
          usage: { inputTokens: 800, outputTokens: 200 },
        };
      });

      await writeCmoMonthPieces(runtime() as never, input, {
        turn: {
          id: "turn-1",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "cmo-v25",
        },
      } as never);

      const xCall = m.generateText.mock.calls.find(([req]) =>
        (req.prompt as string).includes("- x-1 "),
      )?.[0];
      const fbCall = m.generateText.mock.calls.find(([req]) =>
        (req.prompt as string).includes("- fb-1 "),
      )?.[0];

      expect(xCall?.providerOptions?.openai).toEqual({
        reasoningEffort: "medium",
      });
      expect(fbCall?.providerOptions?.openai).toEqual({
        reasoningEffort: "low",
      });
      expect(m.modelRequest).toHaveBeenCalledWith(
        expect.objectContaining({ role: "agent", model: "openai/gpt-6.2-sol" }),
      );
      expect(m.modelRequest).toHaveBeenCalledWith(
        expect.objectContaining({ role: "agent", model: "openai/gpt-6-luna" }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("prefers postWriterModel across all channel roles and omits unsupported effort on DeepSeek", async () => {
    const version = {
      profile: "cmo" as const,
      model: "openai/gpt-6-luna",
      strongModel: "openai/gpt-6.2-sol",
      strongPostWriter: true as const,
      postWriterModel: "deepseek/deepseek-v4.1-flash",
    };

    for (const role of ["primary", "supporting", "syndicated", "side", null]) {
      expect(cmoWriterModelConfig(version, role)).toEqual({
        modelId: "deepseek/deepseek-v4.1-flash",
        reasoningEffort: "low",
        chunkTimeoutMs: 85_000,
      });
    }

    // Non-CMO versions ignore postWriterModel.
    expect(
      cmoWriterModelConfig({
        model: "openai/gpt-6-luna",
        postWriterModel: "deepseek/deepseek-v4.1-flash",
      }).modelId,
    ).toBe("openai/gpt-6-luna");

    const sokoBot = await import("@sokosumi/soko-bot");
    const baseVersion = sokoBot.getSokoBotVersion("cmo-v25");
    const spy = vi.spyOn(sokoBot, "getSokoBotVersion").mockReturnValue({
      ...baseVersion,
      strongModel: "openai/gpt-6.2-sol",
      strongPostWriter: true,
      postWriterModel: "deepseek/deepseek-v4.1-flash",
    });
    try {
      m.referenceFindMany.mockResolvedValue([]);
      const p1 = piece("ds-1", { claim: "Unique industry angle." });
      m.readCmoProduction
        .mockResolvedValueOnce({
          strategy: { ...strategy, calendar: [p1] },
          pending: [p1],
          failedMedia: new Set(),
        })
        .mockResolvedValue({
          strategy: {
            ...strategy,
            calendar: [{ ...p1, draft: "DeepSeek draft." }],
          },
          pending: [],
          failedMedia: new Set(),
        });
      m.generateText.mockResolvedValueOnce({
        output: { pieces: [written("ds-1", { draft: "DeepSeek draft." })] },
        usage: { inputTokens: 1200, outputTokens: 400 },
      });

      await writeCmoMonthPieces(runtime() as never, input, {
        turn: {
          id: "turn-1",
          sokoBotId: "bot-1",
          workspaceId: "ws-1",
          versionId: "cmo-v25",
        },
      } as never);

      expect(m.modelRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          role: "agent",
          model: "deepseek/deepseek-v4.1-flash",
        }),
      );
      const chunkCall = m.generateText.mock.calls.at(-1)?.[0];
      expect(chunkCall?.providerOptions?.openai).toBeUndefined();
      expect(m.append).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "step.completed",
          data: expect.objectContaining({
            modelId: "deepseek/deepseek-v4.1-flash",
          }),
        }),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

// 2026-11-25: an optional key made OpenAI's strict structured output refuse
// the schema, and every chunk of every month wrote nothing for two days.
describe("cmoWrittenChunkSchema", () => {
  it("requires every key, as strict structured output demands", () => {
    const schema = z.toJSONSchema(cmoWrittenChunkSchema) as unknown as {
      properties: {
        pieces: {
          items: { properties: Record<string, unknown>; required?: string[] };
        };
      };
    };
    const piece = schema.properties.pieces.items;
    expect([...(piece.required ?? [])].sort()).toEqual(
      Object.keys(piece.properties).sort(),
    );
    expect(piece.properties.feedCopy).toMatchObject({
      anyOf: [
        {
          required: ["kind", "kicker", "takeaway", "items"],
          properties: { items: { items: { required: ["label", "text"] } } },
        },
        { type: "null" },
      ],
    });
  });
});

describe("GTM channel-weighting injection in cmoWriterSystem and cmoChunkPrompt", () => {
  it("keeps prompts byte-identical when gtmChannelWeighting is off and injects archetype + channel role when on", () => {
    const gtmStrategy = marketingStrategyPlanSchema.parse({
      month: "2026-12",
      summary: "Developer webhook API growth plan",
      goals: ["More API sign-ups"],
      contentLanguage: "English",
      pillars: [{ name: "Launch", share: 100 }],
      mix: [
        {
          approach: "educational",
          share: 100,
          why: "Show engineers real webhook architecture patterns",
        },
      ],
      channels: [
        { channel: "x", cadence: "6 a day", role: "primary" },
        { channel: "linkedin", cadence: "1 a day", role: "supporting" },
        { channel: "tiktok", cadence: "3 a day", role: "syndicated" },
      ],
      calendar: [],
    });
    const devtoolBrain = {
      summary: "Webhook infrastructure API for engineering teams.",
      voice: { tone: "Technical and direct", do: [], dont: [], examples: [] },
      audience: ["Backend engineers"],
      products: ["HookStream"],
      offers: [],
      competitors: [],
      alternatives: [],
      channels: [],
      profile: {},
      questions: [],
      gtmModel: "devtool" as const,
    };

    const offSystem = cmoWriterSystem({
      businessName: "HookStream",
      strategy: gtmStrategy,
      brain: devtoolBrain,
      proof: [],
      brandPictures: [],
      styles: false,
    });
    expect(offSystem).not.toContain("Channel weighting and buyer focus:");
    expect(offSystem).toContain("Customer-story grounding:");
    expect(offSystem).toContain(
      "Never extrapolate general product mechanics, features, or outcomes onto a named customer's story.",
    );

    const onSystem = cmoWriterSystem({
      businessName: "HookStream",
      strategy: gtmStrategy,
      brain: devtoolBrain,
      proof: [],
      brandPictures: [],
      styles: false,
      gtmChannelWeighting: true,
    });
    expect(onSystem).toContain("Channel weighting and buyer focus:");
    expect(onSystem).toContain("Business model: devtool (Developer tool).");
    expect(onSystem).toContain("technical proof");
    expect(onSystem).toContain(
      "Channel tiers: x: primary; linkedin: supporting; tiktok: syndicated.",
    );

    const chunk = [piece("p1", { channel: "x" })];
    const offChunk = cmoChunkPrompt(chunk, new Set(), new Map(), [], []);
    expect(offChunk).not.toContain("Channel x (primary):");

    const channelRoleOf = new Map(
      gtmStrategy.channels.map((channel) => [
        normalizeCmoChannelKey(channel.channel),
        channel.role,
      ]),
    );
    const onChunk = cmoChunkPrompt(chunk, new Set(), new Map(), [], [], {
      gtmGuidance: cmoGtmChannelTierGuidance({
        gtmModel: "devtool",
        channel: "x",
        role: channelRoleOf.get(normalizeCmoChannelKey("x")),
      }),
    });
    expect(onChunk).toContain("Channel x (primary): Primary channel:");
    expect(onChunk).not.toContain("Business model");

    // Legacy "twitter" normalizes to "x" and picks up the planned x role without repeating business-model text.
    const twitterChunk = cmoChunkPrompt(
      [piece("p2", { channel: "twitter" })],
      new Set(),
      new Map(),
      [],
      [],
      {
        gtmGuidance: cmoGtmChannelTierGuidance({
          gtmModel: "devtool",
          channel: "twitter",
          role: channelRoleOf.get(normalizeCmoChannelKey("twitter")),
        }),
      },
    );
    expect(twitterChunk).toContain("Channel x (primary): Primary channel:");
    expect(twitterChunk).not.toContain("Business model");

    const localChunk = cmoChunkPrompt(
      [piece("p3", { channel: "instagram" })],
      new Set(),
      new Map(),
      [],
      [],
      {
        gtmGuidance: cmoGtmChannelTierGuidance({
          gtmModel: "local_service",
          channel: "instagram",
          role: "main",
        }),
      },
    );
    expect(localChunk).toContain("Channel instagram (primary):");
    expect(localChunk).not.toContain("Business model");
  });
});

describe("batch sizing, parallel save prefetches, and structured telemetry", () => {
  it("caps each call at 24 pieces across eight 3-piece chunks and leaves the rest pending", async () => {
    const month = Array.from({ length: 30 }, (_, index) =>
      piece(`b${index + 1}`, {
        date: `2026-11-${String((index % 28) + 1).padStart(2, "0")}`,
      }),
    );
    const remaining = month.slice(24);
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: month,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy,
        pending: remaining,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy,
        pending: remaining,
        failedMedia: new Set(),
      });
    const named = (id: string, prompt: string) =>
      new RegExp(`\\b${id}\\b`).test(prompt);
    m.generateText.mockImplementation(
      async ({ prompt }: { prompt: string }) => ({
        output: {
          pieces: month
            .filter((each) => named(each.id, prompt))
            .map((each) => written(each.id)),
        },
      }),
    );

    const result = await writeCmoMonthPieces(
      runtime() as never,
      input,
      authorized,
    );

    expect(m.generateText).toHaveBeenCalledTimes(8);
    expect(result).toMatchObject({ written: 24, refused: [], left: 6 });
    const summary = coreLogEvents().find(
      (event) => event.operation === "cmo_month_writer",
    );
    expect(summary).toMatchObject({
      operation: "cmo_month_writer",
      project: { id: "project-1" },
      turn: { id: "turn-1" },
      batch: 24,
      chunks: 8,
      chunkErrors: 0,
      written: 24,
      refused: 0,
      droppedOnDeadline: 0,
      left: 6,
      repaired: 0,
    });
    expect(typeof summary?.durationMs).toBe("number");
  });

  it("prefetches style references in parallel and falls back with updated neighbor constraints when an earlier neighbor claims all prefetched candidates", async () => {
    const pieces = [
      piece("s1", { format: "image", date: "2026-11-21", time: "09:00" }),
      piece("s2", { format: "image", date: "2026-11-22", time: "09:00" }),
      piece("s3", { format: "image", date: "2026-11-23", time: "09:00" }),
    ];
    m.referenceFindMany.mockResolvedValue([{ id: "ref-used", kind: "poster" }]);
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy: {
          ...strategy,
          calendar: [
            ...pieces,
            {
              ...piece("s0", { format: "image", date: "2026-11-20" }),
              styleReferenceId: "ref-used",
            },
          ],
        },
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValue({ strategy, pending: [], failedMedia: new Set() });

    let inFlight = 0;
    let maxInFlight = 0;
    let callNumber = 0;
    m.findStyleReferences.mockImplementation(async () => {
      callNumber += 1;
      const current = callNumber;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      // Prefetch 1 (s1): claims ref-label (kind: label)
      if (current === 1) return [{ id: "ref-label", kind: "label" }];
      // Prefetch 2 (s2): only returned candidates invalidated by s1 (same ID + neighbor kind "label") -> triggers fallback!
      if (current === 2)
        return [
          { id: "ref-label", kind: "label" },
          { id: "ref-other-label", kind: "label" },
        ];
      // Prefetch 3 (s3): first candidate is already claimed by s1, second is valid magazine-cover -> no fallback needed!
      if (current === 3)
        return [
          { id: "ref-label", kind: "label" },
          { id: "ref-magazine", kind: "magazine-cover" },
        ];
      // Fallback 4 (s2): called sequentially after s1 claimed ref-label & kind "label"
      return [{ id: "ref-chart", kind: "infographic" }];
    });
    m.generateText.mockResolvedValue({
      output: {
        pieces: [
          written("s1", {
            visual: "Three steps of a mint",
            styleLook: "steps",
            purpose: "how-to",
          }),
          written("s2", {
            visual: "Fees by plan",
            styleLook: "a chart",
            purpose: "data",
          }),
          written("s3", {
            visual: "Founder quote",
            styleLook: "editorial",
            purpose: "story",
          }),
        ],
      },
    });

    const tools = runtime();
    await writeCmoMonthPieces(tools as never, input, {
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        workspaceId: "ws-1",
        versionId: "cmo-v8",
      },
    } as never);

    // Initial 3 lookups ran concurrently without mutating usedStyles.
    expect(maxInFlight).toBe(3);
    expect(m.findStyleReferences).toHaveBeenCalledTimes(4);
    // Fallback query (4th call) carries s1's claimed ID in exclude and removes s1's kind ("label").
    const fallbackQuery = m.findStyleReferences.mock.calls[3]?.[0];
    expect(fallbackQuery).toMatchObject({
      purpose: "data",
      exclude: ["ref-used", "ref-label"],
    });
    expect(fallbackQuery.kinds).toContain("infographic");
    expect(fallbackQuery.kinds).not.toContain("label");

    const saved = tools.executeTool.mock.calls
      .map(([call]) => call)
      .find((call) => call.capability === "save_strategy")?.input
      .strategy.calendar;
    assert(saved);
    expect(
      saved.map((entry: { id: string; styleReferenceId?: string }) => [
        entry.id,
        entry.styleReferenceId,
      ]),
    ).toEqual([
      ["s1", "ref-label"],
      ["s2", "ref-chart"],
      ["s3", "ref-magazine"],
    ]);
  });

  it("prefetches getSocialPost in parallel while keeping update_social_post writes sequential", async () => {
    const pieces = [piece("p1"), piece("p2"), piece("p3")];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: pieces,
        failedMedia: new Set(),
      })
      .mockResolvedValue({ strategy, pending: [], failedMedia: new Set() });
    m.generateText.mockResolvedValue({
      output: { pieces: pieces.map((each) => written(each.id)) },
    });

    let readsInFlight = 0;
    let maxReadsInFlight = 0;
    m.getSocialPost.mockImplementation(async () => {
      readsInFlight += 1;
      maxReadsInFlight = Math.max(maxReadsInFlight, readsInFlight);
      await Promise.resolve();
      readsInFlight -= 1;
      return { revision: 3 };
    });

    let writesInFlight = 0;
    let maxWritesInFlight = 0;
    const executeTool = vi.fn(async (call: { capability: string }) => {
      if (call.capability === "update_social_post") {
        writesInFlight += 1;
        maxWritesInFlight = Math.max(maxWritesInFlight, writesInFlight);
        await Promise.resolve();
        writesInFlight -= 1;
      }
      return {};
    });

    const result = await writeCmoMonthPieces(
      { executeTool } as never,
      input,
      authorized,
    );

    expect(result).toMatchObject({ written: 3, refused: [], left: 0 });
    expect(maxReadsInFlight).toBe(3);
    expect(maxWritesInFlight).toBe(1);
  });

  it("emits cmo_month_writer summary telemetry covering chunkErrors, repaired, and droppedOnDeadline", async () => {
    // 1) Partial chunk error + repair count
    const sixPieces = Array.from({ length: 6 }, (_, index) =>
      piece(`m${index + 1}`),
    );
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: sixPieces,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy,
        pending: sixPieces.slice(3),
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy,
        pending: sixPieces.slice(3),
        failedMedia: new Set(),
      });
    m.generateText
      .mockResolvedValueOnce({
        output: { pieces: [written("m1"), written("m2"), written("m3")] },
      })
      .mockRejectedValueOnce(
        Object.assign(new Error("The operation was aborted due to timeout"), {
          name: "TimeoutError",
        }),
      )
      .mockResolvedValueOnce({
        output: { pieces: [written("m1", { draft: "Fixed m1" })] },
      });
    expectCoreLog("warn", "A chunk of the month wrote nothing", 1);
    const tools = runtime(({ capability, input: body }) =>
      capability === "update_social_post" && body.text === "Words of m1"
        ? "Rewrite m1."
        : null,
    );
    const partial = await writeCmoMonthPieces(
      tools as never,
      input,
      authorized,
    );

    expect(partial).toMatchObject({ written: 3, refused: [], left: 3 });
    const partialSummary = coreLogEvents().find(
      (event) => event.operation === "cmo_month_writer" && event.batch === 6,
    );
    expect(partialSummary).toMatchObject({
      operation: "cmo_month_writer",
      project: { id: "project-1" },
      turn: { id: "turn-1" },
      batch: 6,
      chunks: 3,
      chunkErrors: 1,
      chunkErrorDetails: [{ errorName: "TimeoutError" }],
      written: 3,
      refused: 0,
      droppedOnDeadline: 0,
      left: 3,
      repaired: 1,
    });

    // 2) Deadline hit mid-save records droppedOnDeadline
    let now = Date.parse("2026-12-02T10:00:00Z");
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const three = [piece("d1"), piece("d2"), piece("d3")];
      m.readCmoProduction
        .mockResolvedValueOnce({
          strategy,
          pending: three,
          failedMedia: new Set(),
        })
        .mockResolvedValue({
          strategy,
          pending: three.slice(1),
          failedMedia: new Set(),
        });
      m.generateText.mockResolvedValueOnce({
        output: { pieces: three.map((each) => written(each.id)) },
      });
      const slowTools = {
        executeTool: vi.fn(async (call: { capability: string }) => {
          if (call.capability === "update_social_post") {
            now += 110_000;
          }
          return {};
        }),
      };
      const dropped = await writeCmoMonthPieces(
        slowTools as never,
        input,
        authorized,
      );

      expect(dropped).toMatchObject({ written: 1, refused: [], left: 2 });
      const droppedSummary = coreLogEvents().find(
        (event) => event.operation === "cmo_month_writer" && event.batch === 3,
      );
      expect(droppedSummary).toMatchObject({
        operation: "cmo_month_writer",
        project: { id: "project-1" },
        turn: { id: "turn-1" },
        batch: 3,
        chunks: 1,
        chunkErrors: 0,
        written: 1,
        refused: 0,
        droppedOnDeadline: 2,
        left: 2,
        repaired: 0,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it("emits cmo_month_writer with failure and rethrows unchanged when post-cuso work throws", async () => {
    const two = [piece("e1"), piece("e2")];
    m.readCmoProduction
      .mockResolvedValueOnce({
        strategy,
        pending: two,
        failedMedia: new Set(),
      })
      .mockResolvedValueOnce({
        strategy,
        pending: [],
        failedMedia: new Set(),
      });
    m.generateText.mockResolvedValueOnce({
      output: { pieces: [written("e1"), written("e2")] },
    });
    const boom = new Error("startCmoProduction boom");
    m.startCmoProduction.mockRejectedValueOnce(boom);

    await expect(
      writeCmoMonthPieces(runtime() as never, input, authorized),
    ).rejects.toBe(boom);

    const events = coreLogEvents().filter(
      (event) => event.operation === "cmo_month_writer",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      operation: "cmo_month_writer",
      project: { id: "project-1" },
      turn: { id: "turn-1" },
      batch: 2,
      chunks: 1,
      chunkErrors: 0,
      written: 0,
      refused: 0,
      left: 2,
      failure: {
        errorName: "Error",
      },
    });
    expect(typeof events[0]?.durationMs).toBe("number");
  });

  it("lets sibling style prefetches finish cleanly when one rejects, then rethrows with failure telemetry", async () => {
    const styledPieces = [
      piece("s1", { date: "2026-11-10", format: "image" }),
      piece("s2", { date: "2026-11-12", format: "image" }),
    ];
    m.readCmoProduction.mockResolvedValueOnce({
      strategy: { ...strategy, calendar: styledPieces },
      pending: styledPieces,
      failedMedia: new Set(),
    });
    m.generateText.mockResolvedValueOnce({
      output: {
        pieces: styledPieces.map((each) =>
          written(each.id, {
            visual: `Visual for ${each.id}`,
            styleLook: `Look for ${each.id}`,
            headline: `Headline ${each.id}`,
          }),
        ),
      },
    });

    const styleBoom = new Error("style lookup failed");
    let siblingSettled = false;
    let releaseSibling!: () => void;
    const siblingGate = new Promise<void>((resolve) => {
      releaseSibling = resolve;
    });
    m.findStyleReferences.mockImplementation(
      async ({ about }: { about: string }) => {
        if (about.includes("s1")) {
          releaseSibling();
          throw styleBoom;
        }
        await siblingGate;
        await Promise.resolve();
        siblingSettled = true;
        return [{ id: "ref-s2", kind: "poster" }];
      },
    );

    await expect(
      writeCmoMonthPieces(runtime() as never, input, authorized),
    ).rejects.toBe(styleBoom);

    expect(siblingSettled).toBe(true);
    expect(m.findStyleReferences).toHaveBeenCalledTimes(2);
    const events = coreLogEvents().filter(
      (event) => event.operation === "cmo_month_writer",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      operation: "cmo_month_writer",
      project: { id: "project-1" },
      turn: { id: "turn-1" },
      batch: 2,
      chunks: 1,
      failure: {
        errorName: "Error",
      },
    });
  });

  it("renders per-channel Trend Radar format guidance in cmoChunkPrompt when supplied", () => {
    const prompt = cmoChunkPrompt(
      [piece("t1", { channel: "tiktok", format: "video" })],
      new Set(),
      new Map(),
      [],
      [],
      {
        trendGuidance:
          "Proven formats working right now on tiktok: split_screen + before_after",
      },
    );
    expect(prompt).toContain(
      "Proven formats working right now on tiktok: split_screen + before_after",
    );
  });

  it("places ChunkExtras.productContext after skill/GTM/trend, preserves shot IDs when compacting sitePages, and keeps cited industry items beyond 30", () => {
    const prompt = cmoChunkPrompt(
      [piece("p1", { channel: "linkedin", format: "post" })],
      new Set(),
      new Map(),
      [],
      [],
      {
        skill: "SKILL_BLOCK",
        gtmGuidance: "GTM_BLOCK",
        trendGuidance: "TREND_BLOCK",
        productContext: "PRODUCT_EXCERPT_BLOCK",
      },
    );
    expect(prompt.indexOf("SKILL_BLOCK")).toBeLessThan(
      prompt.indexOf("TREND_BLOCK"),
    );
    expect(prompt.indexOf("TREND_BLOCK")).toBeLessThan(
      prompt.indexOf("PRODUCT_EXCERPT_BLOCK"),
    );

    const verboseSitePages = Array.from(
      { length: 40 },
      (_, i) =>
        `/page-${i}: Summary for page ${i}. Facts: ${"detail ".repeat(45)}. (shot shot-file-${i})`,
    );
    const compacted = compactSystemSitePageLines(verboseSitePages, 6_000);
    // Every page keeps its path, summary, and (shot ...) ID; later pages strip Facts: ...
    expect(compacted).toHaveLength(40);
    expect(
      compacted.map((line) => `- ${line}`).join("\n\n").length,
    ).toBeLessThanOrEqual(6000);
    const longSummaries = compactSystemSitePageLines(
      Array.from(
        { length: 40 },
        (_, id) => `/page-${id}: ${"x".repeat(160)} (shot photo-${id})`,
      ),
    );
    expect(longSummaries).toHaveLength(40);
    expect(longSummaries[39]).toContain("(shot photo-39)");
    expect(
      longSummaries.map((line) => `- ${line}`).join("\n\n").length,
    ).toBeLessThanOrEqual(6000);
    expect(compacted[0]).toContain("Facts:");
    expect(compacted[0]).toContain("(shot shot-file-0)");
    expect(compacted[39]).toContain("/page-39: Summary for page 39.");
    expect(compacted[39]).toContain("(shot shot-file-39)");
    expect(compacted[39]).not.toContain("Facts:");

    // cmo-v32 (editorial craft) compacts Facts: beyond 6,000 chars while keeping every shot ID.
    const v32System = cmoWriterSystem({
      businessName: "CMO.xyz",
      strategy: {
        month: "2026-12",
        summary: "Summary",
        goals: [],
        pillars: [],
        mix: [],
        channels: [],
        calendar: [],
      } as never,
      brain: null,
      proof: [],
      brandPictures: [],
      styles: false,
      versionSkills: getSokoBotVersion("cmo-v32").skills,
      sitePages: verboseSitePages,
    });
    expect(v32System).toContain("(shot shot-file-39)");
    expect(v32System).toContain("/page-0: Summary for page 0. Facts:");
    expect(v32System).not.toContain("/page-39: Summary for page 39. Facts:");

    // cmo-v31 (no editorial craft) leaves sitePages lines untouched.
    const v31System = cmoWriterSystem({
      businessName: "CMO.xyz",
      strategy: {
        month: "2026-12",
        summary: "Summary",
        goals: [],
        pillars: [],
        mix: [],
        channels: [],
        calendar: [],
      } as never,
      brain: null,
      proof: [],
      brandPictures: [],
      styles: false,
      versionSkills: getSokoBotVersion("cmo-v31").skills,
      sitePages: verboseSitePages,
    });
    expect(v31System).toContain("/page-39: Summary for page 39. Facts:");

    // Industry item i112 beyond index 30 is always kept when cited in batch sourceIds.
    const industryItems = Array.from({ length: 120 }, (_, i) => ({
      id: `i${i + 1}`,
      point: `Finding ${i + 1}`,
    }));
    const selected = selectWriterIndustryItems(industryItems, [
      piece("p1", { sourceIds: ["i112"] }),
    ]);
    expect(selected.map((item) => item.id)).toContain("i112");
    expect(selected.map((item) => item.id)).toContain("i1");
    expect(selected.map((item) => item.id)).not.toContain("i111");
    expect(selected).toHaveLength(31);
  });

  it("cmoCompactChannelSkill keeps only the target channel checklist and skips redundant global skill prose", () => {
    const liSkill = cmoCompactChannelSkill("linkedin");
    const xSkill = cmoCompactChannelSkill("x");
    expect(liSkill).toContain("Channel rules (linkedin):");
    expect(liSkill).not.toContain("brand-voice");
    expect(liSkill).not.toContain("plain-text");
    expect(liSkill).not.toContain("<skill id=");
    expect(liSkill.length).toBeLessThan(2_500);
    expect(xSkill).toContain("Channel rules (x):");
    expect(xSkill.length).toBeLessThan(2_500);
  });

  it("bounds the shared Brand Brain in cmoWriterSystem and injects topic-matched deep findings in cmoChunkPrompt", async () => {
    const { selectBrandBrainFindingsForChunk } = await import(
      "@/services/brand-brain.service"
    );
    const makeFindings = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        point: `${prefix} concrete product fact #${idx + 1} `.repeat(3).trim(),
        evidence: "fact" as const,
        confidence: "high" as const,
        sourceUrl: `https://acme.io/${prefix}/${idx + 1}`,
        implication: `Implication ${idx + 1}`,
      }));
    const richBrain = {
      summary: "Acme automates event ticketing and multi-chain minting.",
      voice: {
        tone: "Sharp and practical.",
        do: ["Lead with concrete numbers"],
        dont: ["Use filler"],
        examples: ["Mint 10,000 passes without gas spikes."],
      },
      audience: ["Event teams"],
      products: Array.from({ length: 20 }, (_, i) => `Product ${i + 1}`),
      offers: Array.from({ length: 16 }, (_, i) => ({
        name: `Tier ${i + 1}`,
        what: `Automated tier ${i + 1} package`,
        price: `$${(i + 1) * 20}/mo`,
      })),
      competitors: [],
      alternatives: [],
      channels: [],
      questions: [],
      profile: {
        company: {
          answer: "Built in Berlin.",
          findings: makeFindings("Company", 10),
          openQuestions: ["Should stay out of writer"],
        },
        technology: {
          answer: "REST API and webhooks.",
          findings: [
            ...makeFindings("Tech", 6),
            {
              point:
                "Idempotency keys guarantee zero duplicate mints under webhook retries.",
              evidence: "fact" as const,
              confidence: "high" as const,
              sourceUrl: "https://docs.acme.io/idempotency",
            },
          ],
          openQuestions: [],
        },
        team: {
          answer: "Founded by protocol engineers.",
          findings: [
            ...makeFindings("Team", 5),
            {
              point:
                "Co-founder Lena previously led checkout reliability at PayGrid.",
              evidence: "fact" as const,
              confidence: "high" as const,
              sourceUrl: "https://acme.io/team",
            },
          ],
          openQuestions: [],
        },
      },
    } as never;

    const systemPrompt = cmoWriterSystem({
      businessName: "Acme",
      strategy: {
        month: "2026-12",
        summary: "Summary",
        goals: [],
        pillars: [],
        mix: [],
        channels: [],
        calendar: [],
      } as never,
      brain: richBrain,
      proof: [],
      brandPictures: [],
      styles: false,
      versionSkills: getSokoBotVersion("cmo-v32").skills,
    });
    const brainMarker = "Brand Brain:\n";
    const brainStart = systemPrompt.indexOf(brainMarker) + brainMarker.length;
    const brainEnd = systemPrompt.indexOf("\n\n", brainStart);
    const serializedBrain = systemPrompt.slice(brainStart, brainEnd);
    expect(serializedBrain.length).toBeLessThanOrEqual(7_500);
    expect(serializedBrain).not.toContain("openQuestions");
    expect(serializedBrain).not.toContain("findingsStored");

    const chunkPieces = [
      piece("p-tech", {
        pillar: "Reliability",
        title: "How idempotency keys stop duplicate mints",
        brief: "Walk through webhook retries and checkout reliability.",
        approach: "product-led",
      }),
    ];
    const selectedFindings = selectBrandBrainFindingsForChunk(
      richBrain,
      chunkPieces,
    );
    const chunkPrompt = cmoChunkPrompt(
      chunkPieces,
      new Set(),
      new Map(),
      [],
      [],
      { brandBrainContext: selectedFindings },
    );
    expect(chunkPrompt).toContain(
      "Relevant Brand Brain details for this batch's topics",
    );
    expect(chunkPrompt).toContain(
      "Co-founder Lena previously led checkout reliability",
    );
    expect(chunkPrompt).not.toContain(
      "Idempotency keys guarantee zero duplicate mints",
    );
  });

  it("cmo-v38 puts formatBrandBrainForWriter at the top of cmoWriterSystem, drops redundant foundation skills and format-mismatched rules, removes LOOK_WORDS, and raises site-page budget with priority paths", () => {
    const v38 = getSokoBotVersion("cmo-v38");
    expect(v38.editorialSocialV38).toBe(true);

    // Foundation skills ("post-formatting", "hooks-and-endings", "brand-voice") are stripped,
    // and reply-only X rules / multi-image LinkedIn rules are filtered out on text-only chunks.
    const xTextSkill = cmoCompactChannelSkill("x", [], ["post"]);
    expect(xTextSkill).not.toContain("post-formatting");
    expect(xTextSkill).not.toContain("hooks-and-endings");
    expect(xTextSkill.toLowerCase()).not.toContain("replying to another");
    const liTextSkill = cmoCompactChannelSkill("linkedin", [], ["post"]);
    expect(liTextSkill).not.toContain("hooks-and-endings");
    expect(liTextSkill.toLowerCase()).not.toContain("swipe");

    const brain = {
      summary: "Northwind automates wire controls for finance teams.",
      voice: {
        tone: "Dry, precise, founder-to-founder",
        do: ["Use concrete numbers"],
        dont: ["No hype"],
        examples: ["Every wire rule is auditable before a dollar moves."],
      },
      audience: ["Finance leads"],
      products: ["Approval Rules"],
      offers: [],
      competitors: [],
      alternatives: [],
      channels: [],
      questions: [],
      profile: {
        customers: {
          answer: "400+ finance teams use Northwind for monthly close.",
          findings: [
            {
              point: "400+ finance teams run monthly close through Northwind.",
              evidence: "fact",
              confidence: "high",
            },
          ],
          openQuestions: [],
        },
      },
    } as never;

    const manySitePages = [
      ...Array.from(
        { length: 18 },
        (_, i) =>
          `/blog/post-${i + 1}: Generic commentary number ${i + 1} ${"filler ".repeat(45)}`,
      ),
      "/pricing: Transparent tiers starting at $0/mo. Facts: Starter is $0/mo, Pro is $49/mo.",
      "/customers: Verified teams. Facts: 400+ seed-to-Series-B teams.",
    ];

    const system = cmoWriterSystem({
      businessName: "Northwind",
      strategy: {
        month: "2026-12",
        summary: "Summary",
        goals: [],
        pillars: [],
        mix: [],
        channels: [],
        calendar: [],
      } as never,
      brain,
      proof: [],
      brandPictures: [],
      sitePages: manySitePages,
      siteSignatureLines: ["Close the books before lunch."],
      styles: false,
      versionSkills: v38.skills,
      editorialSocialV38: true,
    });

    // VOICE DNA sits immediately after the 1-line role sentence (top of system prompt).
    const voiceIndex = system.indexOf("VOICE DNA");
    const groundingIndex = system.indexOf("Grounding");
    expect(voiceIndex).toBeGreaterThan(0);
    expect(voiceIndex).toBeLessThan(250);
    if (groundingIndex !== -1) {
      expect(voiceIndex).toBeLessThan(groundingIndex);
    }
    // Uses siteSignatureLines and prioritizes /pricing and /customers within 12,000-char site budget.
    expect(system).toContain("Close the books before lunch.");
    expect(system).toContain("/pricing:");
    expect(system).toContain("/customers:");
    // Removes LOOK_WORDS self-sabotage from CMO_COMPACT_OUTPUT_GUIDE.
    expect(system).not.toContain(
      "minimalist magazine-cartoon or clean graphic aesthetic",
    );
  });

  it("cmoPrimaryWriterChunks routes expanded cmo-v38 channels/formats onto openai/gpt-6.2-sol and preserves singlePass + reasoningEffort medium on repair", async () => {
    const v38 = getSokoBotVersion("cmo-v38");
    const items = [
      piece("x-edu", { channel: "x", format: "post", approach: "educational" }),
      piece("x-proof", {
        channel: "x",
        format: "post",
        approach: "social-proof",
      }),
      piece("li-promo", {
        channel: "linkedin",
        format: "post",
        approach: "promotional",
      }),
      piece("x-meme", {
        channel: "x",
        format: "image",
        approach: "educational",
        angle: "industry_humor",
      }),
      piece("fb-img", {
        channel: "facebook",
        format: "image",
        approach: "educational",
      }),
      piece("ig-car", {
        channel: "instagram",
        format: "carousel",
        approach: "product-led",
      }),
      piece("ig-img", {
        channel: "instagram",
        format: "image",
        approach: "educational",
      }),
      piece("tt-short", {
        channel: "tiktok",
        format: "video",
        approach: "educational",
      }),
    ];

    const chunks = cmoPrimaryWriterChunks(
      items,
      v38,
      new Map([["li-promo", "Starter Plan"]]),
    );
    const routeById = new Map<
      string,
      { singlePass?: string; model?: string }
    >();
    for (const ch of chunks) {
      for (const p of ch.chunk) {
        routeById.set(p.id, {
          singlePass: ch.singlePass,
          model: ch.singlePassModel,
        });
      }
    }
    expect(routeById.get("x-edu")).toEqual({
      singlePass: "buyer",
      model: "openai/gpt-6.2-sol",
    });
    expect(routeById.get("x-proof")).toEqual({
      singlePass: "buyer",
      model: "openai/gpt-6.2-sol",
    });
    expect(routeById.get("li-promo")).toEqual({
      singlePass: "buyer",
      model: "openai/gpt-6.2-sol",
    });
    expect(routeById.get("x-meme")).toEqual({
      singlePass: "meme",
      model: "openai/gpt-6.2-sol",
    });
    expect(routeById.get("fb-img")).toEqual({
      singlePass: "facebook_image",
      model: "openai/gpt-6.2-sol",
    });
    expect(routeById.get("ig-car")).toEqual({
      singlePass: "carousel",
      model: "openai/gpt-6.2-sol",
    });
    expect(routeById.get("ig-img")).toEqual({
      singlePass: "visual_image",
      model: "openai/gpt-6.2-sol",
    });
    expect(routeById.get("tt-short")).toEqual({
      singlePass: "short",
      model: "openai/gpt-6.2-sol",
    });

    // Repair round under editorialSocialV38 preserves gpt-6.2-sol + singlePass system + bumps to medium effort,
    // and locks media on caption-only refusals. Also verifies read() forwards onlyForEntryIds from turnSnapshot.
    const repairPiece = piece("v38-li", {
      channel: "linkedin",
      format: "image",
      approach: "product-led",
      angle: "teardown",
      claim: "Dual approvals catch duplicate wires before settlement.",
    });
    m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
      versionId: "version-1",
      approvedAtMs: Date.now() - 60_000,
      entryIds: ["v38-li"],
      postRevisions: {},
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        version: { id: "version-1" },
        strategy: { ...strategy, calendar: [repairPiece] },
        pending: [repairPiece],
        failedMedia: new Set(),
      })
      .mockResolvedValue({
        version: { id: "version-1" },
        strategy: {
          ...strategy,
          calendar: [
            { ...repairPiece, draft: "Opening shared with another post." },
          ],
        },
        pending: [],
        failedMedia: new Set(),
      });
    m.draftProblems.mockResolvedValueOnce({
      problems: [
        "v38-li opens like an earlier post; give it its own first line.",
      ],
      costUsd: 0,
    });
    m.generateText
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("v38-li", {
              draft: "Opening shared with another post.",
              headline: "Wire control check",
              imageTreatment: "card",
              visual: "Show the homepage wire approval threshold table.",
              visualFileIds: ["file-home", "file-home"],
              openingAngles: [
                "First candidate line",
                "Second candidate line",
                "Third candidate line",
              ],
            }),
          ],
        },
      })
      .mockResolvedValueOnce({
        output: {
          pieces: [
            written("v38-li", {
              draft:
                "A duplicate wire stops at threshold two before a dollar leaves the account.",
              headline: "Wire control check",
              visual:
                "Two finance leads reviewing an approval threshold table.",
              visualFileIds: ["file-home"],
              openingAngles: null,
            }),
          ],
        },
      });
    const tools = runtime();
    await writeCmoMonthPieces(tools as never, input, {
      turn: { ...authorizedTurn, versionId: "cmo-v38" },
    } as never);

    // readCmoProduction received onlyForEntryIds from turnSnapshot.
    expect(m.readCmoProduction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ onlyForEntryIds: ["v38-li"] }),
    );
    // visualFileIds deduplicated on save.
    const calendarUpdate = tools.executeTool.mock.calls
      .map(([call]) => call)
      .find((call) => call.capability === "save_strategy");
    expect(
      calendarUpdate?.input.strategy?.calendar?.[0]?.visualFileIds,
    ).toEqual(["file-home"]);
    // Repair call stayed on gpt-6.2-sol (never downgraded to DeepSeek Flash), preserved singlePass system,
    // and bumped reasoningEffort from low -> medium.
    expect(m.modelRequest).toHaveBeenCalledWith(
      expect.objectContaining({ model: "openai/gpt-6.2-sol" }),
    );
    const firstGenerateArgs = m.generateText.mock.calls[0]?.[0] as
      | {
          system?: string;
          providerOptions?: { openai?: { reasoningEffort?: string } };
        }
      | undefined;
    const repairGenerateArgs = m.generateText.mock.calls[1]?.[0] as
      | {
          system?: string;
          providerOptions?: { openai?: { reasoningEffort?: string } };
        }
      | undefined;
    expect(firstGenerateArgs?.providerOptions?.openai?.reasoningEffort).toBe(
      "low",
    );
    expect(repairGenerateArgs?.providerOptions?.openai?.reasoningEffort).toBe(
      "medium",
    );
    expect(repairGenerateArgs?.system).toBe(firstGenerateArgs?.system);
    // Repair prompt locked media on caption-only refusal and omitted CMO_HOOK_OPENERS.
    const firstPrompt = String(m.generateText.mock.calls[0]?.[0]?.prompt ?? "");
    const repairPrompt = String(
      m.generateText.mock.calls[1]?.[0]?.prompt ?? "",
    );
    expect(firstPrompt).not.toContain("Opening hook:");
    expect(repairPrompt).toContain(
      "already locked: return null for them and revise ONLY draft",
    );
    // product-led retains angle-aligned format blueprint under editorialSocialV38.
    expect(firstPrompt).toContain("Assigned format blueprints");
  });

  it("clips verbose talking-video voice labels to <= 40 characters so save_strategy never rejects them", () => {
    expect(clipTalkingVoice(null)).toBeUndefined();
    expect(clipTalkingVoice("   \n\t  ")).toBeUndefined();
    expect(clipTalkingVoice("  Warm   founder   voice  ")).toBe(
      "Warm founder voice",
    );
    const verbose =
      "Warm, confident male founder voice with crisp technical diction and energetic pacing";
    const clipped = clipTalkingVoice(verbose);
    expect(clipped).toBeDefined();
    expect(clipped!.length).toBeLessThanOrEqual(40);
    expect(clipped).toBe("Warm, confident male founder voice with");
  });

  it("preserves languageCode on SHORT_VIDEO_TEXT_FORMATS (slideshow) in cmoShortOf", () => {
    const out = cmoShortOf(
      {
        shortFormat: "slideshow",
        script:
          "Drei Gruende warum automatisierte Kalender pro Woche vier Stunden sparen und Teams schneller liefern.",
        hookLine: null,
        languageCode: "de",
      },
      true,
    );
    expect(out).toEqual({
      shortFormat: "slideshow",
      script:
        "Drei Gruende warum automatisierte Kalender pro Woche vier Stunden sparen und Teams schneller liefern.",
      languageCode: "de",
    });
  });

  it.each(["caption", "reply", "thread"])(
    "refuses a prohibited X %s on both attempts after the text harness fails",
    async (part) => {
      vi.spyOn(envMod, "getEnv").mockReturnValue({
        ...envMod.getEnv(),
        CMO_PIECE_HARNESS_MODE: "all",
      });
      const post = piece("x-text", { claim: "One API runs the mint." });
      const banned = "A magic solution for creators.";
      m.brain = {
        profile: {},
        questions: [],
        voice: {
          tone: "Direct",
          do: [],
          dont: [],
          neverSay: ["Magic solution"],
          examples: [],
        },
      };
      m.readCmoProduction.mockResolvedValue({
        strategy: { ...strategy, calendar: [post] },
        pending: [post],
        failedMedia: new Set(),
      });
      m.getSocialPost.mockResolvedValue({
        revision: 3,
        provider: "x",
        firstComment: part === "reply" ? banned : null,
        threadParts: part === "thread" ? [{ text: banned }] : [],
      });
      const draft = part === "caption" ? banned : "One API runs the mint.";
      m.generateText.mockResolvedValue({
        output: { pieces: [written(post.id, { draft })] },
      });
      m.runTextPieceHarness.mockRejectedValue(new Error("timeout"));
      expectCoreLog("warn", "Text piece harness failed", 2);
      const tools = runtime();
      const result = await writeCmoMonthPieces(writerRuntime(tools), input, {
        turn: { ...authorizedTurn, versionId: "cmo-v38" },
      } as never);
      expect(m.generateText.mock.calls[1]?.[0].prompt).toContain(
        "Magic solution",
      );
      expect(result.refused[0]?.reason).toContain("Magic solution");
      expect(tools.executeTool).not.toHaveBeenCalled();
    },
  );

  it("routes text-only X posts through runTextPieceHarness when CMO_PIECE_HARNESS_MODE is all", async () => {
    const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
      ...envMod.getEnv(),
      CMO_CREATIVE_HARNESS_ENABLED: true,
      CMO_PIECE_HARNESS_MODE: "all",
    });
    try {
      m.brain = {
        profile: {
          company: {
            answer: "NMKR mints NFTs via API.",
            findings: [],
            openQuestions: [],
          },
        },
        questions: [],
        voice: {
          tone: "Direct",
          do: [],
          dont: [],
          neverSay: ["Magic solution"],
          examples: ["Build your own mint."],
        },
      };
      m.runTextPieceHarness.mockReset();
      m.runTextPieceHarness.mockResolvedValueOnce({
        caption:
          "Minting infrastructure should not eat three weeks of your launch. Connect one API and ship your Cardano drop today.",
        firstComment: null,
        drafts: 1,
        review: "Clear to any cold reader.",
        claudeReview: null,
        totalUsd: 0.012,
        settledUsd: 0.012,
        charges: [],
      });
      const xPiece = piece("x-text-1", {
        channel: "x",
        format: "post",
        title: "Skip custom minting code",
        brief: "Explain why teams use one API instead of custom minting code.",
        approach: "educational",
        claim: "One API replaces custom minting code.",
      });
      m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
        versionId: "version-1",
        approvedAtMs: Date.now() - 60_000,
        entryIds: ["x-text-1"],
        postRevisions: {},
      });
      m.readCmoProduction
        .mockResolvedValueOnce({
          version: { id: "version-1" },
          strategy: { ...strategy, calendar: [xPiece] },
          pending: [xPiece],
          failedMedia: new Set<string>(),
        })
        .mockResolvedValue({
          version: { id: "version-1" },
          strategy: {
            ...strategy,
            calendar: [
              {
                ...xPiece,
                draft:
                  "Minting infrastructure should not eat three weeks of your launch. Connect one API and ship your Cardano drop today.",
              },
            ],
          },
          pending: [],
          failedMedia: new Set<string>(),
        });
      m.getSocialPost.mockResolvedValue({
        id: "x-text-1",
        provider: "x",
        revision: 1,
        marketingStrategyId: "version-1",
        planning: { format: "post" },
        socialConnection: { subscriptionType: null },
      });
      m.generateText.mockResolvedValueOnce({
        output: {
          pieces: [
            written("x-text-1", {
              draft:
                "Alexa says a link I sign runs the minting code on Cardano.",
            }),
          ],
        },
      });
      const tools = runtime();
      await writeCmoMonthPieces(tools as never, input, {
        turn: { ...authorizedTurn, versionId: "cmo-v38" },
      } as never);

      expect(m.runTextPieceHarness).toHaveBeenCalledTimes(1);
      const harnessCall = m.runTextPieceHarness.mock.calls[0]?.[0];
      expect(harnessCall?.channel).toBe("x");
      expect(harnessCall?.format).toBe("post");
      expect(harnessCall?.brand).toMatchObject({
        contentLanguage: "English",
        voiceTone: "Direct",
        voiceNeverSay: ["Magic solution"],
        voiceExamples: ["Build your own mint."],
      });
      expect(harnessCall?.captionLimit).toBe(255);
      expect(harnessCall?.verifiedFacts).not.toContain(
        "Alexa says a link I sign runs the minting code on Cardano.",
      );
      expect(harnessCall?.verifiedFacts).toContain(
        "One API replaces custom minting code.",
      );
      expect(harnessCall?.verifiedFacts.join(" ")).not.toMatch(
        /Magic solution|Build your own mint/,
      );
      expect(harnessCall?.seedCopy?.caption).toBe(
        "Alexa says a link I sign runs the minting code on Cardano.",
      );
      const postUpdate = tools.executeTool.mock.calls
        .map(([call]) => call)
        .find((call) => call.capability === "update_social_post");
      expect(postUpdate?.input.text).toBe(
        "Minting infrastructure should not eat three weeks of your launch. Connect one API and ship your Cardano drop today.",
      );
      expect(m.chargeCheck).toHaveBeenCalledWith(
        input,
        expect.any(String),
        0.012,
      );
    } finally {
      envSpy.mockRestore();
    }
  });

  it("preserves seed firstComment source URL when text harness returns null firstComment on a news post", async () => {
    const envSpy = vi.spyOn(envMod, "getEnv").mockReturnValue({
      ...envMod.getEnv(),
      CMO_CREATIVE_HARNESS_ENABLED: true,
      CMO_PIECE_HARNESS_MODE: "all",
    });
    try {
      m.brain = {
        profile: {
          company: {
            answer: "NMKR mints NFTs via API.",
            findings: [],
            openQuestions: [],
          },
        },
        questions: [],
        voice: {
          tone: "Direct",
          do: [],
          dont: [],
          neverSay: ["Magic solution"],
          examples: ["Build your own mint."],
        },
      };
      m.runTextPieceHarness.mockReset();
      m.runTextPieceHarness.mockResolvedValueOnce({
        caption: "Cardano shipped CIP-113 on mainnet today. Link in the reply.",
        firstComment: null,
        drafts: 1,
        review: "Clear news lead.",
        claudeReview: null,
        totalUsd: 0.01,
        settledUsd: 0.01,
        charges: [],
      });
      const post = piece("x-news-1", {
        channel: "x",
        format: "post",
        angle: "news_share",
        title: "Cardano CIP live",
        brief: "Explain what changed and include source URL in firstComment.",
        claim: "CIP-113 launched on Cardano mainnet today.",
      });
      const tools = runtime();
      m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
        versionId: "version-1",
        approvedAtMs: Date.now() - 60_000,
        entryIds: [post.id],
        postRevisions: {},
      });
      m.readCmoProduction
        .mockResolvedValueOnce({
          version: { id: "version-1" },
          strategy: { ...strategy, calendar: [post] },
          pending: [post],
          failedMedia: new Set<string>(),
        })
        .mockResolvedValue({
          version: { id: "version-1" },
          strategy: {
            ...strategy,
            calendar: [
              {
                ...post,
                draft:
                  "Cardano shipped CIP-113 on mainnet today. Link in the reply.",
                firstComment: "https://cardano.org/news/cip-113",
              },
            ],
          },
          pending: [],
          failedMedia: new Set<string>(),
        });
      m.getSocialPost.mockResolvedValue({
        id: post.id,
        provider: "x",
        revision: 1,
        marketingStrategyId: "version-1",
        planning: { format: "post" },
        socialConnection: { subscriptionType: null },
      });
      m.generateText.mockResolvedValueOnce({
        output: {
          pieces: [
            written(post.id, {
              draft:
                "Cardano shipped CIP-113 on mainnet today. Link in the reply.",
              firstComment: "https://cardano.org/news/cip-113",
            }),
          ],
        },
      });

      await writeCmoMonthPieces(tools as never, input, {
        turn: { ...authorizedTurn, versionId: "cmo-v38" },
      } as never);

      expect(
        tools.executeTool.mock.calls.map(([call]) => call.input),
      ).toContainEqual(
        expect.objectContaining({
          postId: post.id,
          firstComment: "https://cardano.org/news/cip-113",
        }),
      );
    } finally {
      envSpy.mockRestore();
    }
  });

  function newsShareSetup(provider: string) {
    const post = piece(`${provider}-news`, {
      channel: provider,
      format: "post",
      angle: "news_share",
      title: "UiPath self-hosted agents",
      brief:
        "NEWS: UiPath shipped agents in every self-hosted option. Put the source URL in the first comment: https://www.uipath.com/newsroom/automation-suite.",
      claim: "UiPath Automation Suite 2.2610 adds agents to self-hosted.",
    });
    m.loadCmoProductionTurnSnapshot.mockResolvedValueOnce({
      versionId: "version-1",
      approvedAtMs: Date.now() - 60_000,
      entryIds: [post.id],
      postRevisions: {},
    });
    m.readCmoProduction
      .mockResolvedValueOnce({
        version: { id: "version-1" },
        strategy: { ...strategy, calendar: [post] },
        pending: [post],
        failedMedia: new Set<string>(),
      })
      .mockResolvedValue({
        version: { id: "version-1" },
        strategy: { ...strategy, calendar: [post] },
        pending: [],
        failedMedia: new Set<string>(),
      });
    m.getSocialPost.mockResolvedValue({
      id: post.id,
      provider,
      revision: 1,
      marketingStrategyId: "version-1",
      planning: { format: "post" },
      socialConnection: { subscriptionType: null },
    });
    return post;
  }

  function writerReplies(firstComments: readonly (string | null)[]) {
    const draft =
      "UiPath now ships agents in every self-hosted Automation Suite option. Deciding what an agent may change is still your call.";
    const prompts: string[] = [];
    m.generateText.mockImplementation(async ({ prompt, telemetry }) => {
      if (telemetry?.functionId === "cmo-post-humanizer")
        return { output: { posts: [] } };
      const id = /- (\S+-news) /.exec(prompt)?.[1] ?? "";
      const firstComment = firstComments[prompts.length] ?? null;
      prompts.push(prompt);
      return { output: { pieces: [written(id, { draft, firstComment })] } };
    });
    return prompts;
  }

  const savedPosts = (tools: ReturnType<typeof runtime>) =>
    tools.executeTool.mock.calls
      .map(([call]) => call)
      .filter((call) => call.capability === "update_social_post")
      .map((call) => call.input);

  it("saves the brief's source URL as the first comment when the writer leaves it out", async () => {
    const post = newsShareSetup("linkedin");
    writerReplies([null]);
    const tools = runtime();

    await writeCmoMonthPieces(tools as never, input, {
      turn: { ...authorizedTurn, versionId: "cmo-v38" },
    } as never);

    expect(savedPosts(tools)).toEqual([
      expect.objectContaining({
        postId: post.id,
        firstComment: "https://www.uipath.com/newsroom/automation-suite",
      }),
    ]);
  });

  it("sends a first comment without the brief's source URL back to the writer", async () => {
    const post = newsShareSetup("facebook");
    const prompts = writerReplies([
      "Source below.",
      "https://www.uipath.com/newsroom/automation-suite",
    ]);
    const tools = runtime();

    await writeCmoMonthPieces(tools as never, input, {
      turn: { ...authorizedTurn, versionId: "cmo-v38" },
    } as never);

    expect(prompts[1]).toContain(
      "set firstComment to https://www.uipath.com/newsroom/automation-suite",
    );
    expect(savedPosts(tools)).toEqual([
      expect.objectContaining({
        postId: post.id,
        firstComment: "https://www.uipath.com/newsroom/automation-suite",
      }),
    ]);
  });
});

describe("cmoBriefFirstCommentUrl", () => {
  const brief =
    "NEWS: Bittensor rebuilt its Discord. Source: https://taodaily.io/bittensor-discord/ Put this source URL in firstComment.";

  it("reads the first URL from a brief that asks for it in the first comment", () => {
    for (const provider of ["x", "LinkedIn", "facebook"]) {
      expect(cmoBriefFirstCommentUrl({ provider, brief, isOffer: false })).toBe(
        "https://taodaily.io/bittensor-discord/",
      );
    }
    expect(
      cmoBriefFirstCommentUrl({
        provider: "x",
        brief:
          "Put the exact source URL in firstComment: https://sipo.tokyo/a.",
        isOffer: false,
      }),
    ).toBe("https://sipo.tokyo/a");
  });

  it("skips the brand's own site when it comes before the source", () => {
    expect(
      cmoBriefFirstCommentUrl({
        provider: "linkedin",
        brief:
          "Tie it to https://www.daxeon.bot/features. Put the source URL in firstComment: https://taodaily.io/story.",
        isOffer: false,
        brandWebsiteUrl: "https://daxeon.bot",
      }),
    ).toBe("https://taodaily.io/story");
    expect(
      cmoBriefFirstCommentUrl({
        provider: "x",
        brief: "See https://blog.daxeon.bot/post. Put it in the first comment.",
        isOffer: false,
        brandWebsiteUrl: "https://www.daxeon.bot/",
      }),
    ).toBeNull();
  });

  it("picks the URL nearest the first-comment instruction and drops trailing punctuation", () => {
    expect(
      cmoBriefFirstCommentUrl({
        provider: "facebook",
        brief:
          "Background: https://other.example/a, https://other.example/b. Source: https://news.example/c! Put this source URL in firstComment. Compare with https://far.example/d later in the month.",
        isOffer: false,
      }),
    ).toBe("https://news.example/c");
    expect(
      cmoBriefFirstCommentUrl({
        provider: "x",
        brief:
          "Context https://old.example/x. Put the exact source URL in firstComment: https://news.example/y?ref=1;",
        isOffer: false,
      }),
    ).toBe("https://news.example/y?ref=1");
  });

  it("returns null for offers, networks without first comments, and briefs that do not ask", () => {
    expect(
      cmoBriefFirstCommentUrl({ provider: "x", brief, isOffer: true }),
    ).toBeNull();
    expect(
      cmoBriefFirstCommentUrl({ provider: "tiktok", brief, isOffer: false }),
    ).toBeNull();
    expect(
      cmoBriefFirstCommentUrl({
        provider: "linkedin",
        brief: "React to https://example.com/news in the post.",
        isOffer: false,
      }),
    ).toBeNull();
    expect(
      cmoBriefFirstCommentUrl({
        provider: "linkedin",
        brief: "Put the source URL in the first comment.",
        isOffer: false,
      }),
    ).toBeNull();
  });
});
