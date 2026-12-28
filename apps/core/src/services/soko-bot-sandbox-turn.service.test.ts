import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { createGateway, stepCountIs, tool } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";
import {
  MODEL_CALL_MAX_MS,
  MODEL_STREAM_IDLE_MS,
  ModelStreamStalledError,
  streamModelCall,
} from "@/lib/soko-bot/stream-model-call";
import { resolveRunnableSokoBotVersion } from "@/services/soko-bot-version.service";
import { expectCoreLog } from "@/test/core-log";

const envState = vi.hoisted(() => ({
  value: {} as Record<string, string>,
}));

const {
  authorizeMock,
  getContextMock,
  storedTurnMock,
  createEventMock,
  executeToolMock,
  grantUploadMock,
  findFirstEventMock,
  countEventMock,
  fetchMock,
  modelCallCreateMock,
  toolCallUpsertMock,
  toolCallUpdateManyMock,
  turnFindUniqueMock,
  turnUpdateManyMock,
  stopSandboxMock,
  reconcileRuntimeCompletionMock,
  afterCommit,
  scheduleFindFirstMock,
} = vi.hoisted(() => ({
  scheduleFindFirstMock: vi.fn(),
  reconcileRuntimeCompletionMock: vi.fn(),
  /** Runs once after the next locked append commits: who waited on its lock. */
  afterCommit: { next: null as null | (() => Promise<void>) },
  turnFindUniqueMock: vi.fn(),
  turnUpdateManyMock: vi.fn(),
  stopSandboxMock: vi.fn(),
  toolCallUpsertMock: vi.fn(),
  toolCallUpdateManyMock: vi.fn(),
  authorizeMock: vi.fn(),
  getContextMock: vi.fn(),
  storedTurnMock: vi.fn(),
  createEventMock: vi.fn(),
  executeToolMock: vi.fn(),
  grantUploadMock: vi.fn(),
  findFirstEventMock: vi.fn(),
  countEventMock: vi.fn(),
  fetchMock: vi.fn(),
  modelCallCreateMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({
  getEnv: () => envState.value,
}));
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => {
  const client = {
    $queryRaw: async () => [{ now: new Date() }],
    sokoBotRuntimeEvent: {
      create: createEventMock,
      findFirst: findFirstEventMock,
      count: countEventMock,
    },
    evalLane: { findUnique: evalLaneFindUniqueMock },
    sokoBotModelCall: { create: modelCallCreateMock },
    sokoBotTurn: {
      findMany: sokoBotTurnFindManyMock,
      findUnique: turnFindUniqueMock,
      findUniqueOrThrow: storedTurnMock,
      updateMany: turnUpdateManyMock,
    },
    sokoBotToolCall: {
      upsert: toolCallUpsertMock,
      updateMany: toolCallUpdateManyMock,
    },
    sokoBot: {
      findUnique: sokoBotFindUniqueMock,
    },
    sokoBotSchedule: {
      findFirst: scheduleFindFirstMock,
    },
  };
  return {
    default: {
      ...client,
      // The event log's locked append: the same models, plus the lock.
      $transaction: async (operation: (tx: unknown) => Promise<unknown>) => {
        const result = await operation({
          ...client,
          $executeRaw: vi.fn(),
        });
        const waiting = afterCommit.next;
        afterCommit.next = null;
        await waiting?.();
        return result;
      },
    },
  };
});
vi.mock("@/services/soko-bot-runtime.service", () => ({
  sokoBotRuntimeService: {
    authorize: authorizeMock,
    getContext: getContextMock,
    executeTool: executeToolMock,
    grantWorkspaceUpload: grantUploadMock,
  },
  WORKSPACE_UPLOAD_GRANTED_EVENT: "sandbox.upload_granted",
}));
vi.mock("@/services/cmo-hiring.service", () => ({
  cmoTurnParts: cmoTurnPartsMock,
}));
vi.mock("@/services/soko-bot-version.service", () => ({
  resolveRunnableSokoBotVersion: resolveRunnableSokoBotVersionMock,
}));
vi.mock("@/lib/soko-bot/sandbox/sandbox-runtime", () => ({
  stopTurnSandbox: stopSandboxMock,
}));
vi.mock("@/services/soko-bot-control-plane.service", () => ({
  sokoBotControlPlane: {
    endPreCutoverGuestTurn: vi.fn(async () => false),
    reconcileRuntimeCompletion: reconcileRuntimeCompletionMock,
  },
}));

import {
  failSandboxTurn,
  grantSandboxUpload,
  proxySandboxModelCall,
  reasoningSummaryOptions,
  recordSandboxAction,
  recordSandboxActionResult,
  runSandboxTool,
  startSandboxTurn,
} from "./soko-bot-sandbox-turn.service";

const {
  evalLaneFindUniqueMock,
  sokoBotTurnFindManyMock,
  sokoBotFindUniqueMock,
  cmoTurnPartsMock,
  resolveRunnableSokoBotVersionMock,
} = vi.hoisted(() => ({
  evalLaneFindUniqueMock: vi.fn(),
  sokoBotTurnFindManyMock: vi.fn(),
  sokoBotFindUniqueMock: vi.fn(),
  cmoTurnPartsMock: vi.fn(),
  resolveRunnableSokoBotVersionMock: vi.fn(),
}));

const claims = {
  reconciliationLeaseToken: "launch-lease",
  turnId: "01960001-0001-7001-8001-000000000001",
  sessionId: "sess_1",
  expiresAt: Date.now() + 60_000,
};

function events(): { type: string; data: Record<string, unknown> }[] {
  return createEventMock.mock.calls.map((call) => call[0].data);
}

function modelRequest(overrides: Record<string, string> = {}) {
  return {
    headers: new Headers({
      "ai-language-model-id": "google/gemini-3.6-flash",
      "ai-language-model-streaming": "true",
      "ai-language-model-specification-version": "4",
      ...overrides,
    }),
    body: JSON.stringify({
      prompt: [],
      providerOptions: { gateway: { only: ["openai"] } },
    }),
  };
}

function headersTimeoutError() {
  return Object.assign(new Error("Headers Timeout Error"), {
    name: "HeadersTimeoutError",
    code: "UND_ERR_HEADERS_TIMEOUT",
  });
}

/** The Gateway's streamed answer: one SSE `data:` line per part. */
function sse(parts: unknown[]): string {
  return parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("");
}

const FINISH = {
  type: "finish",
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: { total: 1_000, cacheRead: 200 },
    outputTokens: { total: 50, reasoning: 17 },
  },
  providerMetadata: {
    gateway: {
      cost: "0.004",
      routing: { finalProvider: "vertex" },
    },
  },
};

function gatewayAnswer(parts: unknown[] = []) {
  return new Response(sse([...parts, FINISH]), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

beforeEach(() => {
  storedTurnMock.mockResolvedValue({ userMessage: "Hello" });
  modelCallCreateMock.mockResolvedValue({});
  evalLaneFindUniqueMock.mockResolvedValue(null);
  sokoBotTurnFindManyMock.mockResolvedValue([]);
  sokoBotFindUniqueMock.mockResolvedValue(null);
  cmoTurnPartsMock.mockResolvedValue([]);
  resolveRunnableSokoBotVersionMock.mockResolvedValue({
    model: "google/gemini-3.6-flash",
    inferenceRegion: "eu",
    skills: [],
  });
});

describe("sandbox turn service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.value = { AI_GATEWAY_API_KEY: "gateway-key" };
    vi.stubGlobal("fetch", fetchMock);
    findFirstEventMock.mockResolvedValue(null);
    turnFindUniqueMock.mockResolvedValue(null);
    createEventMock.mockResolvedValue({});
    authorizeMock.mockResolvedValue({
      scope: { network: "mainnet" },
      turn: { id: claims.turnId, versionId: "v16" },
      grant: {
        capabilities: [
          "web_fetch",
          "post_chat",
          "update_plan",
          "workspace_write",
        ],
      },
    });
  });

  it("gives the sandbox only the prepared meeting evidence and recipient", async () => {
    const userMessage = "The guest confirmed the planning meeting.";
    authorizeMock.mockResolvedValueOnce({
      turn: { id: claims.turnId },
      grant: { capabilities: [] },
      meetingPrep: true,
    });
    getContextMock.mockResolvedValueOnce({
      version: { id: "v16", name: "v16", systemPrompt: "Be useful." },
      packet: {
        actor: { name: "Recipient" },
        memory: { markdown: "other-project" },
      },
    });
    storedTurnMock.mockResolvedValueOnce({
      userMessage,
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
    });
    const start = await startSandboxTurn(claims);
    expect(start.message).toBe(userMessage);
    expect(start.system).toContain("Recipient");
    expect(start.system).not.toContain("other-project");
    expect(start.capabilities).toEqual([]);
    expect(start.deferredTools).toBeUndefined();
    expect(start.partSystem).toBeUndefined();
  });

  it("sends both indexed system and pre-index partSystem when deferredTools is enabled", async () => {
    vi.mocked(resolveRunnableSokoBotVersion).mockResolvedValueOnce({
      ...getSokoBotVersion("cmo-v24"),
      deferredTools: true,
    });
    authorizeMock.mockResolvedValueOnce({
      scope: { network: "mainnet" },
      turn: {
        id: claims.turnId,
        versionId: "cmo-v24",
        source: "CHAT",
        chainDepth: 0,
      },
      grant: {
        capabilities: [
          "search_exa",
          "web_fetch",
          "save_brand_brain",
          "create_newsletter_issue",
        ],
      },
    });
    getContextMock.mockResolvedValueOnce({
      version: {
        id: "cmo-v24",
        name: "cmo-v24",
        systemPrompt: "You are Cuso.",
      },
      packet: { actor: { name: "Owner" }, memory: { version: 1 } },
    });
    storedTurnMock.mockResolvedValueOnce({
      userMessage: "Onboard this brand",
      createdAt: new Date(),
      deadlineAt: new Date(Date.now() + 60_000),
      parentTurnId: null,
      sokoBotId: "bot_1",
      source: "CHAT",
      versionId: "cmo-v24",
    });

    const start = await startSandboxTurn(claims);
    expect(start.system).toContain("# Deferred tools");
    expect(start.system).toContain("- save_brand_brain:");
    expect(start.partSystem).toBeDefined();
    expect(start.partSystem).toContain("You are Cuso.");
    expect(start.partSystem).not.toContain("# Deferred tools");
    expect(start.partSystem).not.toContain("find_tool");
    expect(start.partSystem).not.toContain("call_tool");
    expect(start.deferredTools?.deferred).toContain("save_brand_brain");
  });

  it("keeps ordinary CHAT prepared prompts free of the schedule taint note and honors persisted owner_schedule budgetClass despite 12s startup latency", async () => {
    const { OWNER_SCHEDULE_WEB_TAINT_NOTE, SANDBOX_GUIDANCE } = await import(
      "@/lib/soko-bot/turn-loop"
    );
    const scheduleId = "01960000-0000-7000-8000-000000000810";
    const roomId = "01960000-0000-7000-8000-000000000811";
    const version = getSokoBotVersion("v36");

    // 1. Ordinary CHAT control turn: exact SANDBOX_GUIDANCE baseline, zero schedule note.
    vi.mocked(resolveRunnableSokoBotVersion).mockResolvedValueOnce(version);
    authorizeMock.mockResolvedValueOnce({
      turn: {
        id: claims.turnId,
        versionId: "v36",
        source: "CHAT",
        chainDepth: 0,
      },
      grant: { capabilities: ["bash", "web_fetch", "upload_file"] },
    });
    getContextMock.mockResolvedValueOnce({
      version: { id: "v36", name: "v36", systemPrompt: "You are Joseph." },
      packet: { actor: { name: "Owner" }, memory: { version: 1 } },
    });
    storedTurnMock.mockResolvedValueOnce({
      userMessage: "Summarize my day",
      createdAt: new Date("2026-11-29T18:00:00.000Z"),
      deadlineAt: new Date("2026-11-29T19:00:00.000Z"),
      parentTurnId: null,
      sokoBotId: "bot_1",
      source: "CHAT",
      versionId: "v36",
      classification: { budgetClass: "person" },
    });
    const chatStart = await startSandboxTurn(claims);
    expect(chatStart.system).toContain(SANDBOX_GUIDANCE);
    expect(chatStart.system).not.toContain(OWNER_SCHEDULE_WEB_TAINT_NOTE);
    expect(chatStart.preamble).not.toContain(OWNER_SCHEDULE_WEB_TAINT_NOTE);
    expect(chatStart.maxSteps).toBe(160);

    // 2. Verified owner custom SCHEDULE turn with 12s startup drift (29m48s):
    // persisted budgetClass keeps 80 steps (not 79) & 3M tokens, and injects the note.
    vi.mocked(resolveRunnableSokoBotVersion).mockResolvedValueOnce(version);
    authorizeMock.mockResolvedValueOnce({
      turn: {
        id: claims.turnId,
        versionId: "v36",
        source: "SCHEDULE",
        chainDepth: 0,
      },
      grant: {
        capabilities: ["bash", "web_fetch", "upload_file", "post_chat"],
      },
    });
    getContextMock.mockResolvedValueOnce({
      version: { id: "v36", name: "v36", systemPrompt: "You are Joseph." },
      packet: { actor: { name: "Owner" }, memory: { version: 1 } },
    });
    const schedTurnRow = {
      id: claims.turnId,
      sokoBotId: "bot_1",
      workspaceId: "ws_1",
      versionId: "v36",
      source: "SCHEDULE",
      status: "RUNNING",
      clientTurnId: `schedule:${scheduleId}:2026-11-29T18:00:00.000Z`,
      parentTurnId: null,
      askedByUserId: null,
      requestedByUserId: "owner_1",
      chainDepth: 0,
      sokoBot: { userId: "owner_1" },
      userMessage: "Post PR roundup to #Everyone.",
      createdAt: new Date("2026-11-29T18:00:12.000Z"),
      deadlineAt: new Date("2026-11-29T18:30:00.000Z"),
      classification: {
        budgetClass: "owner_schedule",
        ownerSchedule: { scheduleId, allowedRoomIds: [roomId] },
      },
    };
    turnFindUniqueMock.mockResolvedValue(schedTurnRow);
    storedTurnMock.mockResolvedValueOnce(schedTurnRow);
    scheduleFindFirstMock.mockResolvedValueOnce({
      id: scheduleId,
      sokoBotId: "bot_1",
      workspaceId: "ws_1",
      name: "Evening roundup",
      prompt: "Post PR roundup to #Everyone.",
      systemKey: null,
      requestedByUserId: "owner_1",
      enabled: true,
      runOnce: false,
      lastRunAt: null,
      authority: {
        version: 1,
        grantId: "grant-1",
        origin: "owner_ui",
        sokoBotId: "bot_1",
        workspaceId: "ws_1",
        ownerUserId: "owner_1",
        rootTurnId: null,
        scheduleId,
        targetScope: { kind: "workspace" },
        scope: "owner_writes",
        socialMode: "draft_only",
        stopRule: { mode: "never" },
      },
      sokoBot: { userId: "owner_1" },
    });
    try {
      const schedStart = await startSandboxTurn(claims);
      expect(schedStart.maxSteps).toBe(80);
      expect(schedStart.inputTokenBudget).toBe(3_000_000);
      expect(schedStart.system).toContain(SANDBOX_GUIDANCE);
      expect(`${schedStart.system}\n${schedStart.preamble}`).toContain(
        OWNER_SCHEDULE_WEB_TAINT_NOTE,
      );
    } finally {
      turnFindUniqueMock.mockReset();
    }
  });

  it("marks the 409 of a turn that is no longer active, so the runner stops", async () => {
    authorizeMock.mockRejectedValueOnce(new Error("Turn was cancelled"));
    await expect(
      recordSandboxAction(claims, {
        name: "web_fetch",
        toolCallId: "call_1",
        toolInput: {},
      }),
    ).rejects.toMatchObject({
      status: 409,
      cause: { kind: "soko_bot_turn_inactive" },
    });
  });

  it("refuses an unstreamed call and any model but the turn's", async () => {
    await expect(
      proxySandboxModelCall(
        claims,
        modelRequest({ "ai-language-model-streaming": "false" }),
      ),
    ).rejects.toThrow("must stream");
    await expect(
      proxySandboxModelCall(
        claims,
        modelRequest({ "ai-language-model-id": "openai/gpt-5.5" }),
      ),
    ).rejects.toThrow("not this turn's");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("alerts once per Gateway key or team budget in the shared Redis window", async () => {
    expectCoreLog("error", "AI Gateway budget exhausted", 3);
    expectCoreLog("warn", "AI Gateway budget exhausted", 2);
    const counts = new Map<string, number>();
    const increment = vi.mocked(incrementRedisRateLimit);
    increment.mockImplementation(async (key) => {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count;
    });
    for (const [apiKey, message] of [
      ["first-key", "API key budget exceeded. Limit: $400."],
      ["first-key", "API key budget exceeded. Limit: $400."],
      ["second-key", "API key budget exceeded. Limit: $200."],
      ["first-key", "Team budget exceeded. Limit: $1000."],
      ["second-key", "Team budget exceeded. Limit: $1000."],
      ["second-key", "Temporary upstream failure"],
    ]) {
      envState.value = { AI_GATEWAY_API_KEY: apiKey };
      const body = { error: { type: "internal_server_error", message } };
      fetchMock.mockResolvedValueOnce(Response.json(body, { status: 500 }));
      await expect(
        proxySandboxModelCall(claims, modelRequest()),
      ).resolves.toMatchObject({ status: 500, body: JSON.stringify(body) });
    }
    expect(increment.mock.calls.map(([, ttl]) => ttl)).toEqual(
      Array(5).fill(3_600),
    );
    expect([...counts.values()]).toEqual([2, 1, 2]);
    expect([...counts.keys()].join()).not.toMatch(/first-key|second-key/);
  });

  it.each([
    ["chat:1", "bot-key"],
    ["cmo-daily-run:1", "cmo-key"],
    ["lab:eval:r1", "evals-key"],
  ])("bills turn %s to its purpose key", async (clientTurnId, key) => {
    envState.value = {
      AI_GATEWAY_API_KEY: "gateway-key",
      SOKO_BOT_AI_GATEWAY_API_KEY: "bot-key",
      CMO_AI_GATEWAY_API_KEY: "cmo-key",
      EVALS_AI_GATEWAY_API_KEY: "evals-key",
    };
    turnFindUniqueMock.mockResolvedValue({
      clientTurnId,
      versionId: "v16",
      workspaceId: "ws-1",
    });
    fetchMock.mockResolvedValue(gatewayAnswer());
    await proxySandboxModelCall(claims, modelRequest());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${key}`,
    );
  });

  it("keeps the shared key for every turn until a purpose key is set", async () => {
    for (const clientTurnId of ["chat:1", "cmo-daily-run:1", "lab:eval:r1"]) {
      turnFindUniqueMock.mockResolvedValue({
        clientTurnId,
        versionId: "v16",
        workspaceId: "ws-1",
      });
      fetchMock.mockResolvedValue(gatewayAnswer());
      await proxySandboxModelCall(claims, modelRequest());
    }
    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][])
      expect(new Headers(init.headers).get("authorization")).toBe(
        "Bearer gateway-key",
      );
  });

  it("forwards with Core's key and EU routing, and meters the step itself", async () => {
    fetchMock.mockResolvedValue(gatewayAnswer());
    const result = await proxySandboxModelCall(
      claims,
      modelRequest({ "ai-o11y-sneaky": "x" }),
    );

    expect(result.status).toBe(200);
    expect(result.contentType).toBe("text/event-stream");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sentHeaders = new Headers(init.headers);
    expect(sentHeaders.get("ai-language-model-streaming")).toBe("true");
    expect(sentHeaders.get("authorization")).toBe("Bearer gateway-key");
    expect(sentHeaders.get("ai-o11y-sneaky")).toBeNull();
    const sent = JSON.parse(String(init.body));
    // Core's provider options replace the runner's entirely.
    expect(Object.keys(sent.providerOptions)).toEqual(["gateway"]);
    expect(sent.providerOptions.gateway.only).not.toContain("openai");
    expect(sent.providerOptions.gateway.inferenceRegion).toBeDefined();
    expect(events().map((event) => event.type)).toEqual([
      "step.started",
      "step.completed",
    ]);
    expect(events()[1]?.data).toMatchObject({
      usage: {
        inputTokens: 1_000,
        outputTokens: 50,
        reasoningTokens: 17,
        cacheReadTokens: 200,
        costUsd: 0.004,
      },
    });
  });

  it("passes the runner's reasoning-summary switches through, and nothing else", async () => {
    fetchMock.mockResolvedValue(gatewayAnswer());
    await proxySandboxModelCall(claims, {
      ...modelRequest(),
      body: JSON.stringify({
        prompt: [],
        providerOptions: {
          gateway: { only: ["openai"] },
          openai: { reasoningSummary: "auto", store: true },
          google: {
            thinkingConfig: { includeThoughts: true, thinkingBudget: 99 },
          },
          anthropic: { thinking: { type: "enabled" } },
        },
      }),
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(String(init.body));
    expect(sent.providerOptions.openai).toEqual({ reasoningSummary: "auto" });
    expect(sent.providerOptions.google).toEqual({
      thinkingConfig: { includeThoughts: true },
    });
    expect(sent.providerOptions).not.toHaveProperty("anthropic");
    expect(sent.providerOptions.gateway.only).not.toContain("openai");
  });

  it("still meters a call whose region is rejected", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        sse([
          {
            type: "tool-call",
            toolCallId: "call_1",
            toolName: "post_chat",
            input: "{}",
          },
          {
            type: "finish",
            usage: { inputTokens: 10, outputTokens: 1 },
            providerMetadata: {
              gateway: {
                cost: "0.001",
                routing: {
                  modelAttempts: [
                    {
                      providerAttempts: [
                        {
                          provider: "openai",
                          inferenceEndpoint: { geoRegion: "us" },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        ]),
        { status: 200 },
      ),
    );
    await expect(
      proxySandboxModelCall(claims, modelRequest()),
    ).rejects.toMatchObject({ status: 502 });
    expect(events().map((event) => event.type)).toContain("step.completed");
  });

  /** A Gateway answer that sends one part every `gapMs`, then maybe stalls. */
  function slowGateway(parts: unknown[], gapMs: number, stall = false) {
    const encoder = new TextEncoder();
    const cancelled = vi.fn();
    fetchMock.mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              for (const part of parts) {
                await new Promise((resolve) => setTimeout(resolve, gapMs));
                controller.enqueue(encoder.encode(sse([part])));
              }
              if (!stall) controller.close();
            },
            cancel: cancelled,
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
    );
    return { cancelled };
  }

  /** The runner's own Gateway client, pointed at Core's proxy. */
  function runnerGateway() {
    return createGateway({
      baseURL: "https://core.test/gateway",
      apiKey: "sandbox",
      fetch: async (_url, init) => {
        const proxied = await proxySandboxModelCall(claims, {
          headers: new Headers(init?.headers),
          body: String(init?.body),
        });
        return new Response(proxied.body, {
          status: proxied.status,
          headers: { "content-type": proxied.contentType },
        });
      },
    });
  }

  it("runs one long tool call that streams for minutes, metered once", async () => {
    // The preview's failing step: one upload_file call carrying a whole
    // month's calendar. A non-streamed Gateway call dies at about 60 seconds;
    // this one arrives over two and a half minutes.
    const content = Array.from(
      { length: 30 },
      (_, day) => `Day ${day + 1}: ${"draft ".repeat(16)}`,
    );
    const input = JSON.stringify({
      name: "calendar.md",
      content: content.join(""),
    });
    const slices = input.match(/.{1,200}/g) ?? [];
    slowGateway(
      [
        { type: "tool-input-start", id: "call_1", toolName: "save_file" },
        ...slices.map((delta) => ({
          type: "tool-input-delta",
          id: "call_1",
          delta,
        })),
        { type: "tool-input-end", id: "call_1" },
        {
          type: "tool-call",
          toolCallId: "call_1",
          toolName: "save_file",
          input,
        },
        {
          ...FINISH,
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
        },
      ],
      10_000,
    );
    const execute = vi.fn(
      async (_input: { name: string; content: string }) => ({ saved: true }),
    );

    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const pending = streamModelCall({
        model: runnerGateway()("google/gemini-3.6-flash"),
        prompt: "Save the month's calendar as one file",
        maxRetries: 0,
        tools: {
          save_file: tool({
            inputSchema: z.object({ name: z.string(), content: z.string() }),
            execute,
          }),
        },
        stopWhen: stepCountIs(1),
      });
      await vi.advanceTimersByTimeAsync((slices.length + 5) * 10_000);
      const result = await pending;
      expect(result.finishReason).toBe("tool-calls");
    } finally {
      vi.useRealTimers();
    }
    expect(slices.length * 10_000).toBeGreaterThan(120_000);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[0]).toEqual(JSON.parse(input));
    expect(events().map((event) => event.type)).toEqual([
      "step.started",
      "step.completed",
    ]);
    expect(events()[1]?.data).toMatchObject({
      usage: { inputTokens: 1_000, outputTokens: 50, costUsd: 0.004 },
    });
  });

  it("fails a stalled Gateway stream fast with a 502 the runner retries", async () => {
    // The preview hit this: the Gateway left a streamed answer open and
    // silent, and Core waited until Vercel killed it at 300 seconds.
    const { cancelled } = slowGateway(
      [{ type: "tool-input-start", id: "call_1", toolName: "save_file" }],
      1_000,
      true,
    );

    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const settled = proxySandboxModelCall(claims, modelRequest()).then(
        () => expect.unreachable("expected 502"),
        (caught: unknown) => caught,
      );
      await vi.advanceTimersByTimeAsync(MODEL_STREAM_IDLE_MS + 2_000);
      const error = await settled;
      expect(error).toMatchObject({ status: 502 });
      expect((error as Error).cause).toBeInstanceOf(ModelStreamStalledError);
    } finally {
      vi.useRealTimers();
    }
    expect(cancelled).toHaveBeenCalled();
    expect(events().map((event) => event.type)).toEqual(["step.started"]);
  });

  it("gives every Gateway call a deadline inside Core's function limit", async () => {
    fetchMock.mockResolvedValue(gatewayAnswer());
    await proxySandboxModelCall(claims, modelRequest());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(MODEL_CALL_MAX_MS).toBeLessThan(300_000);
  });

  it("keeps a stream that broke off from the runner, unmetered", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        sse([
          {
            type: "tool-call",
            toolCallId: "call_1",
            toolName: "post_chat",
            input: "{}",
          },
          { type: "error", error: { message: "Provider overloaded" } },
        ]),
        { status: 200 },
      ),
    );
    await expect(
      proxySandboxModelCall(claims, modelRequest()),
    ).rejects.toMatchObject({ status: 502 });
    expect(events().map((event) => event.type)).toEqual(["step.started"]);
  });

  it("answers the runner's own Gateway client with a stream it can read", async () => {
    fetchMock.mockResolvedValue(
      gatewayAnswer([
        { type: "text-start", id: "answer" },
        { type: "text-delta", id: "answer", delta: "Hi Patrick." },
        { type: "text-end", id: "answer" },
      ]),
    );
    const result = await streamModelCall({
      model: runnerGateway()("google/gemini-3.6-flash"),
      prompt: "hi",
      maxRetries: 0,
    });

    expect(result.text).toBe("Hi Patrick.");
    expect(result.steps).toHaveLength(1);
    expect(
      events().filter((event) => event.type === "step.completed"),
    ).toHaveLength(1);
  });

  it("passes a Gateway error through with its status", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "Rate limited" } }), {
        status: 429,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(
      proxySandboxModelCall(claims, modelRequest()),
    ).resolves.toMatchObject({ status: 429, contentType: "application/json" });
    expect(events().map((event) => event.type)).toEqual(["step.started"]);
  });

  it("maps an AI Gateway fetch timeout to 502 instead of an unexpected 500", async () => {
    const fetchFailed = Object.assign(new TypeError("fetch failed"), {
      cause: headersTimeoutError(),
    });
    fetchMock.mockRejectedValue(fetchFailed);
    const error = await proxySandboxModelCall(claims, modelRequest()).then(
      () => expect.unreachable("expected 502"),
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ status: 502 });
    expect((error as Error).cause).toBe(fetchFailed);
    expect(((error as Error).cause as Error).cause).toMatchObject({
      name: "HeadersTimeoutError",
      code: "UND_ERR_HEADERS_TIMEOUT",
    });
  });

  it("maps a bare undici headers timeout to 502", async () => {
    const timeout = headersTimeoutError();
    fetchMock.mockRejectedValue(timeout);
    const error = await proxySandboxModelCall(claims, modelRequest()).then(
      () => expect.unreachable("expected 502"),
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ status: 502 });
    expect((error as Error).cause).toBe(timeout);
  });

  it("does not map an unrelated TypeError to 502", async () => {
    const boom = new TypeError("Cannot read properties of undefined");
    fetchMock.mockRejectedValue(boom);
    await expect(proxySandboxModelCall(claims, modelRequest())).rejects.toBe(
      boom,
    );
  });

  it("pins the stored tier across steps and ignores the runner's effort and retention", async () => {
    fetchMock.mockImplementation(async () => gatewayAnswer());
    authorizeMock.mockResolvedValue({
      turn: { id: claims.turnId, versionId: "v16" },
      grant: { capabilities: [] },
      reasoningEffort: "high",
    });
    for (const thinkingLevel of ["low", "minimal"]) {
      await proxySandboxModelCall(claims, {
        ...modelRequest(),
        body: JSON.stringify({
          prompt: [],
          reasoning: "max",
          maxOutputTokens: thinkingLevel === "low" ? 1_000_000 : 400,
          providerOptions: {
            google: {
              thinkingConfig: {
                includeThoughts: true,
                thinkingLevel,
                thinkingBudget: 30000,
              },
            },
            openai: {
              reasoningEffort: "high",
              promptCacheKey: "v16:0123456789abcdef",
              promptCacheRetention: "in-memory",
            },
          },
        }),
      });
    }
    const payloads = fetchMock.mock.calls.map(([, init]) =>
      JSON.parse(String(init?.body)),
    );
    expect(payloads.map((call) => call.maxOutputTokens)).toEqual([32000, 400]);
    for (const call of payloads) expect(call).not.toHaveProperty("reasoning");
    const calls = payloads.map((call) => call.providerOptions);
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0].google).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingLevel: "high" },
    });
    expect(calls[0].openai).toEqual({
      promptCacheKey: "v16:0123456789abcdef",
      promptCacheRetention: "24h",
    });
  });

  it("sets OpenAI parallelToolCalls only when version.parallelReads is true on an OpenAI model", async () => {
    const { resolveRunnableSokoBotVersion } = await import(
      "@/services/soko-bot-version.service"
    );
    const resolveMock = vi.mocked(resolveRunnableSokoBotVersion);
    fetchMock.mockImplementation(async () => gatewayAnswer());
    authorizeMock.mockResolvedValue({
      turn: { id: claims.turnId, versionId: "v37" },
      grant: { capabilities: [] },
      reasoningEffort: "low",
    });

    resolveMock
      .mockResolvedValueOnce({
        model: "openai/gpt-6-luna",
        inferenceRegion: undefined,
        skills: [],
        parallelReads: true,
      } as never)
      .mockResolvedValueOnce({
        model: "openai/gpt-6-luna",
        inferenceRegion: undefined,
        skills: [],
      } as never)
      .mockResolvedValueOnce({
        model: "google/gemini-3.6-flash",
        inferenceRegion: "eu",
        skills: [],
        parallelReads: true,
      } as never);

    await proxySandboxModelCall(
      claims,
      modelRequest({ "ai-language-model-id": "openai/gpt-6-luna" }),
    );
    await proxySandboxModelCall(
      claims,
      modelRequest({ "ai-language-model-id": "openai/gpt-6-luna" }),
    );
    await proxySandboxModelCall(
      claims,
      modelRequest({ "ai-language-model-id": "google/gemini-3.6-flash" }),
    );

    const [flaggedOpenAi, unflaggedOpenAi, flaggedGemini] =
      fetchMock.mock.calls.map(
        ([, init]) => JSON.parse(String(init?.body)).providerOptions,
      );
    expect(flaggedOpenAi.openai).toEqual({
      parallelToolCalls: true,
      reasoningEffort: "low",
    });
    expect(unflaggedOpenAi.openai).toEqual({ reasoningEffort: "low" });
    expect(flaggedGemini.openai).toBeUndefined();
  });

  it("records agent toolCallCount on step.completed and omits it on provider-executed web_search steps", async () => {
    fetchMock
      .mockResolvedValueOnce(
        gatewayAnswer([
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "list_tasks",
            input: "{}",
          },
          {
            type: "tool-call",
            toolCallId: "c2",
            toolName: "list_files",
            input: "{}",
          },
          {
            type: "tool-call",
            toolCallId: "c3",
            toolName: "provider_helper",
            input: "{}",
            providerExecuted: true,
          },
        ]),
      )
      .mockResolvedValueOnce(gatewayAnswer([]))
      .mockResolvedValueOnce(
        gatewayAnswer([
          {
            type: "tool-call",
            toolCallId: "search_1",
            toolName: "web_search",
            input: "{}",
          },
          {
            type: "tool-result",
            toolCallId: "search_1",
            toolName: "web_search",
            result: {},
          },
        ]),
      );

    await proxySandboxModelCall(claims, modelRequest());
    await proxySandboxModelCall(claims, modelRequest());
    await proxySandboxModelCall(claims, modelRequest());

    const completed = events().filter(
      (event) => event.type === "step.completed",
    );
    expect(completed).toHaveLength(3);
    expect(completed[0]?.data.modelId).toBe("google/gemini-3.6-flash");
    expect(completed[0]?.data.toolCallCount).toBe(2);
    expect(completed[1]?.data.modelId).toBe("google/gemini-3.6-flash");
    expect(completed[1]?.data.toolCallCount).toBe(0);
    expect(completed[2]?.data.modelId).toBe("web_search");
    expect(completed[2]?.data.toolCallCount).toBeUndefined();
    expect(
      modelCallCreateMock.mock.calls.map(([arg]) => arg.data.role),
    ).toEqual(["agent", "agent", "search"]);
  });

  it("counts Core web_search alongside list_tasks as an agent step and preserves mixed provider-search steps", async () => {
    fetchMock
      .mockResolvedValueOnce(
        gatewayAnswer([
          {
            type: "tool-input-start",
            id: "c1",
            toolName: "web_search",
          },
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "web_search",
            input: JSON.stringify({ query: "sokosumi" }),
          },
          {
            type: "tool-input-start",
            id: "c2",
            toolName: "list_tasks",
          },
          {
            type: "tool-call",
            toolCallId: "c2",
            toolName: "list_tasks",
            input: "{}",
          },
        ]),
      )
      .mockResolvedValueOnce(
        gatewayAnswer([
          {
            type: "tool-call",
            toolCallId: "provider_search_1",
            toolName: "web_search",
            input: JSON.stringify({ query: "sokosumi" }),
            providerExecuted: true,
          },
          {
            type: "tool-result",
            toolCallId: "provider_search_1",
            toolName: "web_search",
            result: { results: [] },
          },
          {
            type: "tool-call",
            toolCallId: "c3",
            toolName: "list_tasks",
            input: "{}",
          },
        ]),
      );

    await proxySandboxModelCall(claims, modelRequest());
    expect(
      events().some((event) => event.type === "sandbox.untrusted_input"),
    ).toBe(false);

    await proxySandboxModelCall(claims, modelRequest());

    const completed = events().filter(
      (event) => event.type === "step.completed",
    );
    expect(completed).toHaveLength(2);
    expect(completed[0]?.data.modelId).toBe("google/gemini-3.6-flash");
    expect(completed[0]?.data.toolCallCount).toBe(2);
    expect(completed[1]?.data.modelId).toBe("google/gemini-3.6-flash");
    expect(completed[1]?.data.toolCallCount).toBe(1);
    expect(
      modelCallCreateMock.mock.calls.map(([arg]) => arg.data.role),
    ).toEqual(["agent", "agent"]);
    expect(events().map((event) => event.type)).toContain(
      "sandbox.untrusted_input",
    );
  });

  it("marks the turn once the Gateway ran a web search", async () => {
    fetchMock.mockResolvedValue(
      gatewayAnswer([
        {
          type: "tool-result",
          toolCallId: "search_1",
          toolName: "web_search",
          result: {},
        },
      ]),
    );
    await proxySandboxModelCall(claims, modelRequest());
    expect(events().map((event) => event.type)).toContain(
      "sandbox.untrusted_input",
    );
  });

  it("marks the turn before a sandbox tool runs, but not for the plan or a file it writes", async () => {
    await recordSandboxAction(claims, {
      name: "update_plan",
      toolCallId: "c1",
      toolInput: { steps: [] },
    });
    expect(events().map((event) => event.type)).toEqual(["actions.requested"]);
    // Writing down what the bot has brings in no input, so "write the notes
    // and put them in my Files" is not refused halfway.
    await recordSandboxAction(claims, {
      name: "workspace_write",
      toolCallId: "c0",
      toolInput: { path: "notes.md", content: "- one" },
    });
    expect(events().map((event) => event.type)).toEqual([
      "actions.requested",
      "actions.requested",
    ]);
    createEventMock.mockClear();

    await recordSandboxAction(claims, {
      name: "web_fetch",
      toolCallId: "c2",
      toolInput: { url: "https://example.com" },
    });
    expect(events().map((event) => event.type)).toEqual([
      "sandbox.untrusted_input",
      "actions.requested",
    ]);
  });

  it("records each untrusted source, so a page fetched after an MCP read still counts", async () => {
    // The turn already read its MCP server; a fetched page is a second source.
    findFirstEventMock.mockImplementation(
      async (query: { where: { data?: { equals?: string } } }) =>
        query.where.data?.equals === "mcp:server-1" ? { id: "taint" } : null,
    );
    await recordSandboxAction(claims, {
      name: "web_fetch",
      toolCallId: "c3",
      toolInput: { url: "https://example.com" },
    });
    expect(findFirstEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          data: { path: ["source"], equals: "web_fetch" },
        }),
      }),
    );
    expect(events()).toContainEqual(
      expect.objectContaining({
        type: "sandbox.untrusted_input",
        data: { source: "web_fetch" },
      }),
    );
  });

  it("records a sandbox tool as a tool call with what it could cite", async () => {
    await recordSandboxAction(claims, {
      name: "web_fetch",
      toolCallId: "c9",
      toolInput: { url: "https://example.com" },
    });
    expect(toolCallUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          toolCallId: "c9",
          capability: "web_fetch",
          input: { url: "https://example.com" },
        }),
        update: {},
      }),
    );
    expect(toolCallUpsertMock.mock.calls[0][0].create).not.toHaveProperty(
      "actorBotId",
    );

    await recordSandboxActionResult(claims, {
      name: "web_fetch",
      toolCallId: "c9",
      status: "completed",
      output: '{"url":"https://example.com","status":200,"text":"Hi"}',
      sources: ["https://example.com"],
    });
    expect(toolCallUpdateManyMock).toHaveBeenLastCalledWith({
      where: expect.objectContaining({
        toolCallId: "c9",
        capability: "web_fetch",
        status: "PENDING",
      }),
      data: {
        status: "COMPLETED",
        result: {
          output: '{"url":"https://example.com","status":200,"text":"Hi"}',
          sources: ["https://example.com"],
        },
      },
    });

    await recordSandboxActionResult(claims, {
      name: "web_fetch",
      toolCallId: "c10",
      status: "failed",
      output: '{"error":"fetch failed"}',
    });
    expect(toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "FAILED",
      errorDetail: '{"error":"fetch failed"}',
    });

    // A failure can echo a credential; it is redacted before it is stored.
    await recordSandboxActionResult(claims, {
      name: "web_fetch",
      toolCallId: "c12",
      status: "failed",
      output:
        "401 from https://api.example.com with Authorization: Bearer fake-test-credential-4f9a2c7e1b8d",
    });
    const redacted = toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data;
    expect(redacted.status).toBe("FAILED");
    expect(redacted.errorDetail).not.toContain("fake-test-credential");

    // Oversized sandbox output (>12,288 bytes) or explicit truncated flag persists truncated: true.
    await recordSandboxActionResult(claims, {
      name: "web_fetch",
      toolCallId: "c13",
      status: "completed",
      output: "x".repeat(13_000),
      sources: ["https://example.com/pricing"],
    });
    expect(toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "COMPLETED",
      result: expect.objectContaining({ truncated: true }),
    });
    await recordSandboxActionResult(claims, {
      name: "workspace_read",
      toolCallId: "c14",
      status: "completed",
      output: '{"path":"prices.txt","content":"short","totalChars":9000}',
      truncated: true,
    });
    expect(toolCallUpdateManyMock.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "COMPLETED",
      result: expect.objectContaining({ truncated: true }),
    });
  });

  it("settles only sandbox tools from the runner", async () => {
    await expect(
      recordSandboxActionResult(claims, {
        name: "hire_agent",
        toolCallId: "c11",
        status: "failed",
      }),
    ).rejects.toThrow("Not a sandbox tool");
    expect(toolCallUpdateManyMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ toolCallId: "c11" }),
      }),
    );
  });

  it("refuses a sandbox tool the turn was not granted", async () => {
    await expect(
      recordSandboxAction(claims, {
        name: "bash",
        toolCallId: "c3",
        toolInput: { command: "id" },
      }),
    ).rejects.toThrow("not granted");
  });

  it("keeps sandbox tools off the Sokosumi tool path", async () => {
    await expect(
      runSandboxTool(claims, {
        capability: "bash",
        toolCallId: "c4",
        toolInput: { command: "id" },
      }),
    ).rejects.toThrow("Unknown Sokosumi tool");
  });

  it("answers a short-form save without saving, so the runner offers the full tool", async () => {
    const result = await runSandboxTool(claims, {
      capability: "save_strategy",
      toolCallId: "short",
      toolInput: { shortForm: true, what: "move Friday's post" },
    });
    expect(result).toMatchObject({ saved: false });
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it("gives a script's read its own call id and the bare result", async () => {
    executeToolMock.mockResolvedValue({ messages: [], nextPageToken: null });
    const result = await runSandboxTool(claims, {
      capability: "search_inbox",
      toolInput: { query: "in:sent" },
    });
    expect(result).toEqual({ messages: [], nextPageToken: null });
    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "search_inbox",
        toolCallId: expect.stringMatching(/^script:/),
      }),
    );
  });

  it("refuses a script's outward action after the turn read the web", async () => {
    findFirstEventMock.mockResolvedValue({ id: "taint" });
    await expect(
      runSandboxTool(claims, { capability: "post_chat", toolInput: {} }),
    ).rejects.toThrow("ask the owner in chat");
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it("refuses an outward action after the turn read the web", async () => {
    findFirstEventMock.mockResolvedValue({ id: "taint" });
    await expect(
      runSandboxTool(claims, {
        capability: "post_chat",
        toolCallId: "c5",
        toolInput: {},
      }),
    ).rejects.toThrow("ask the owner in chat");
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it("lets work the owner asked for brief a Coworker after reading the web", async () => {
    findFirstEventMock.mockResolvedValue({ id: "taint" });
    turnFindUniqueMock.mockResolvedValue({
      id: claims.turnId,
      sokoBotId: "bot",
      workspaceId: "ws",
      versionId: "v36",
      source: "CHAT",
      parentTurnId: null,
      askedByUserId: null,
      requestedByUserId: "owner",
      chainDepth: 0,
      chatMentionId: "mention",
      sokoBot: { userId: "owner" },
    });
    executeToolMock.mockResolvedValue({ ok: true });
    await runSandboxTool(claims, {
      capability: "assign_task",
      toolCallId: "c6",
      toolInput: { taskId: "task", coworkerId: "hannah" },
    });
    expect(executeToolMock).toHaveBeenCalledOnce();
  });

  it("lets a background run save to Files after running a command, but not post to others", async () => {
    findFirstEventMock.mockResolvedValue({ id: "taint" });
    turnFindUniqueMock.mockResolvedValue({
      id: claims.turnId,
      sokoBotId: "bot",
      workspaceId: "ws",
      versionId: "v36",
      source: "CHAT",
      parentTurnId: "parent",
      askedByUserId: null,
      requestedByUserId: "owner",
      chainDepth: 0,
      chatMentionId: null,
      sokoBot: { userId: "owner" },
      parentTurn: {
        id: "parent",
        sokoBotId: "bot",
        workspaceId: "ws",
        versionId: "v36",
        source: "CHAT",
        parentTurnId: null,
        askedByUserId: null,
        requestedByUserId: "owner",
        chainDepth: 0,
        sokoBot: { userId: "owner" },
      },
    });
    executeToolMock.mockResolvedValue({ ok: true });
    await runSandboxTool(claims, {
      capability: "upload_file",
      toolCallId: "c7",
      toolInput: { filename: "index.html", content: "<h1>Hi</h1>" },
    });
    await expect(
      runSandboxTool(claims, {
        capability: "post_chat",
        toolCallId: "c8",
        toolInput: {},
      }),
    ).rejects.toThrow("ask the owner in chat");
    expect(executeToolMock).toHaveBeenCalledOnce();
  });

  it("grants no upload where upload_file would be refused, nor past the cap", async () => {
    findFirstEventMock.mockResolvedValue({ id: "taint" });
    turnFindUniqueMock.mockResolvedValue({
      id: claims.turnId,
      sokoBotId: "bot",
      workspaceId: "ws",
      versionId: "v36",
      source: "SCHEDULE",
      parentTurnId: null,
      askedByUserId: null,
      requestedByUserId: "owner",
      chainDepth: 0,
      chatMentionId: null,
      sokoBot: { userId: "owner" },
    });
    await expect(
      grantSandboxUpload(claims, { filename: "a.mp4", size: 10 }),
    ).rejects.toThrow("ask the owner in chat");
    findFirstEventMock.mockResolvedValue(null);
    countEventMock.mockResolvedValue(21);
    await expect(
      grantSandboxUpload(claims, { filename: "a.mp4", size: 10 }),
    ).rejects.toThrow("up to 20");
    expect(countEventMock).toHaveBeenCalledWith({
      where: { turnId: claims.turnId, type: "sandbox.upload_reserved" },
    });
    expect(createEventMock.mock.invocationCallOrder.at(-1)).toBeLessThan(
      countEventMock.mock.invocationCallOrder.at(-1) ?? 0,
    );
    expect(grantUploadMock).not.toHaveBeenCalled();
  });

  it("allows sandbox preflight for a member's own request on a shared bot after a command", async () => {
    findFirstEventMock.mockResolvedValue({ id: "taint" });
    turnFindUniqueMock.mockResolvedValue({
      id: claims.turnId,
      sokoBotId: "bot",
      workspaceId: "ws",
      versionId: "v36",
      source: "CHAT",
      parentTurnId: null,
      askedByUserId: "member",
      requestedByUserId: "member",
      chainDepth: 0,
      chatMentionId: "mention",
      sokoBot: { userId: null },
    });
    executeToolMock.mockResolvedValue({ ok: true });
    await runSandboxTool(claims, {
      capability: "create_social_post",
      toolCallId: "c20",
      toolInput: {},
    });
    expect(executeToolMock).toHaveBeenCalledOnce();
  });

  it("records the address it grants, so upload_file can check it", async () => {
    countEventMock.mockResolvedValue(1);
    findFirstEventMock.mockResolvedValue(null);
    grantUploadMock.mockResolvedValue({
      grant: {
        uploadUrl: "https://blob.example/put",
        headers: { "Content-Type": "video/mp4" },
        pathname: "users/u/files/launch-1f3c9a2b.mp4",
      },
      displayName: "launch.mp4",
      folder: "",
      contentType: "video/mp4",
    });
    const result = await grantSandboxUpload(claims, {
      filename: "launch.mp4",
      size: 12_000_000,
    });
    expect(result).toEqual({
      uploadUrl: "https://blob.example/put",
      headers: { "Content-Type": "video/mp4" },
      pathname: "users/u/files/launch-1f3c9a2b.mp4",
    });
    expect(createEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: "sandbox.upload_granted",
          data: expect.objectContaining({
            pathname: "users/u/files/launch-1f3c9a2b.mp4",
            contentType: "video/mp4",
          }),
        }),
      }),
    );
  });

  describe("Social posts after running a command", () => {
    const ownerTurn = {
      id: claims.turnId,
      sokoBotId: "bot",
      workspaceId: "ws",
      versionId: "v36",
      source: "CHAT",
      parentTurnId: null,
      askedByUserId: null,
      requestedByUserId: "owner",
      chainDepth: 0,
      chatMentionId: "mention",
      sokoBot: { userId: "owner" },
    };
    const postId = "01a0f600-0000-7000-8000-000000000001";
    beforeEach(() => {
      findFirstEventMock.mockResolvedValue({ id: "taint" });
      turnFindUniqueMock.mockResolvedValue(ownerTurn);
      executeToolMock.mockResolvedValue({ ok: true });
    });

    it.each([
      "create_social_post",
      "update_social_post",
      "update_social_posts",
    ] as const)(
      "lets the owner's request run %s (draft-state enforced in social.ts)",
      async (capability) => {
        await runSandboxTool(claims, {
          capability,
          toolCallId: `c10-${capability}`,
          toolInput: capability === "create_social_post" ? {} : { postId },
        });
        expect(executeToolMock).toHaveBeenCalledOnce();
      },
    );

    it("refuses create_social_post with scheduledAt after running a command", async () => {
      await expect(
        runSandboxTool(claims, {
          capability: "create_social_post",
          toolCallId: "c11-scheduled",
          toolInput: {
            text: "Launch post",
            scheduledAt: "2026-12-01T09:00:00.000Z",
          },
        }),
      ).rejects.toThrow("without scheduledAt");
      expect(executeToolMock).not.toHaveBeenCalled();
    });

    it.each([
      "schedule_social_post",
      "cancel_social_post",
      "publish_social_post",
    ])("refuses %s, so an approved post never changes", async (capability) => {
      await expect(
        runSandboxTool(claims, {
          capability,
          toolCallId: "c12",
          toolInput: { postId },
        }),
      ).rejects.toThrow("ask the owner in chat");
      expect(executeToolMock).not.toHaveBeenCalled();
    });

    it.each([
      "create_social_post",
      "update_social_post",
      "update_social_posts",
    ] as const)("keeps a scheduled run from running %s", async (capability) => {
      turnFindUniqueMock.mockResolvedValue({
        ...ownerTurn,
        source: "SCHEDULE",
        chatMentionId: null,
      });
      await expect(
        runSandboxTool(claims, {
          capability,
          toolCallId: `c13-${capability}`,
          toolInput: capability === "create_social_post" ? {} : { postId },
        }),
      ).rejects.toThrow("ask the owner in chat");
      expect(executeToolMock).not.toHaveBeenCalled();
    });
  });

  it("keeps a teammate's turn from briefing a Coworker after reading the web", async () => {
    findFirstEventMock.mockResolvedValue({ id: "taint" });
    turnFindUniqueMock.mockResolvedValue({
      source: "CHAT",
      parentTurnId: null,
      askedByUserId: "teammate",
      chainDepth: 0,
      chatMentionId: "mention",
    });
    await expect(
      runSandboxTool(claims, {
        capability: "assign_task",
        toolCallId: "c9",
        toolInput: {},
      }),
    ).rejects.toThrow("ask the owner in chat");
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  describe("a runner's failure report", () => {
    const died = { code: "runner_exited", message: "exit code 1" };
    const recorded = (...types: string[]) =>
      findFirstEventMock.mockImplementation(
        async ({ where }: { where: { type?: string | { in: string[] } } }) => {
          const asked =
            typeof where.type === "string"
              ? [where.type]
              : (where.type?.in ?? []);
          return asked.some((type) => types.includes(type))
            ? { id: "event" }
            : null;
        },
      );
    const types = () => events().map((event) => event.type);
    // The turn's row as Postgres keeps it; a conditional update writes it
    // only when its filter holds.
    let row: {
      status: string;
      cancellationRequestedAt: Date | null;
      runnerDiagnosticAt: Date | null;
    };
    beforeEach(() => {
      row = {
        status: "RUNNING",
        cancellationRequestedAt: null,
        runnerDiagnosticAt: null,
      };
      turnUpdateManyMock.mockImplementation(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown> & { status?: { in: string[] } };
          data: Partial<typeof row>;
        }) => {
          const holds =
            (!where.status || where.status.in.includes(row.status)) &&
            (!("cancellationRequestedAt" in where) ||
              row.cancellationRequestedAt === null) &&
            (!("runnerDiagnosticAt" in where) ||
              row.runnerDiagnosticAt === null);
          if (!holds) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      );
    });
    const cancelled = () => {
      row.status = "CANCEL_REQUESTED";
      row.cancellationRequestedAt = new Date();
    };
    const failureDiagnostic = {
      event: "start_failed" as const,
      coreResponse: { status: 503 },
      errorName: "Error" as const,
    };

    describe.each([
      ["without", undefined],
      ["with", failureDiagnostic],
    ])(
      "%s a diagnostic, after a cancellation passed authorization",
      (_, diagnostic) => {
        it("leaves the turn to the cancellation once its row is cancelled", async () => {
          recorded("turn.started");
          cancelled();

          await failSandboxTurn(claims, died, diagnostic);

          expect(types()).not.toContain("turn.failed");
          expect(row.runnerDiagnosticAt).toBeNull();
          expect(stopSandboxMock).toHaveBeenCalled();
        });

        it("leaves the turn to the cancellation once turn.cancelled is recorded", async () => {
          recorded("turn.started", "turn.cancelled");
          cancelled();

          await failSandboxTurn(claims, died, diagnostic);

          expect(types()).not.toContain("turn.failed");
          expect(row.runnerDiagnosticAt).toBeNull();
          expect(stopSandboxMock).toHaveBeenCalled();
        });

        it("fails a turn that deadline cleanup cancelled, since its owner did not", async () => {
          // The watchdog's runtime cancel appends turn.cancelled and leaves the
          // row alone.
          recorded("turn.started", "turn.cancelled");
          if (diagnostic)
            expectCoreLog(
              "error",
              "A Soko Bot turn could not start in its sandbox",
              1,
            );

          await failSandboxTurn(claims, died, diagnostic);

          expect(types()).toEqual(["turn.failed", "session.waiting"]);
        });

        it("fails a live turn", async () => {
          recorded("turn.started");
          if (diagnostic)
            expectCoreLog(
              "error",
              "A Soko Bot turn could not start in its sandbox",
              1,
            );

          await failSandboxTurn(claims, died, diagnostic);

          expect(types()).toEqual(["turn.failed", "session.waiting"]);
          expect(stopSandboxMock).toHaveBeenCalled();
        });
      },
    );

    it("announces a turn that never started, so the failure settles it", async () => {
      recorded();
      await failSandboxTurn(claims, died);
      expect(types()).toEqual([
        "session.started",
        "turn.started",
        "message.received",
        "turn.failed",
        "session.waiting",
      ]);
    });

    it("fails a started turn once", async () => {
      recorded("turn.started");
      await failSandboxTurn(claims, died);
      expect(types()).toEqual(["turn.failed", "session.waiting"]);
    });

    describe("with the runner's diagnostic", () => {
      const diagnostic = failureDiagnostic;
      const logged = (times: number) =>
        expectCoreLog(
          "error",
          "A Soko Bot turn could not start in its sandbox",
          times,
        );

      it("logs it once, claimed on the live turn's row", async () => {
        recorded("turn.started");
        const entries = logged(1);

        await failSandboxTurn(claims, died, diagnostic);

        expect(turnUpdateManyMock.mock.calls).toEqual([
          [
            {
              where: {
                id: claims.turnId,
                status: { in: ["STARTING", "RUNNING"] },
                cancellationRequestedAt: null,
              },
              data: { updatedAt: expect.any(Date) },
            },
          ],
          [
            {
              where: { id: claims.turnId, runnerDiagnosticAt: null },
              data: { runnerDiagnosticAt: expect.any(Date) },
            },
          ],
        ]);
        expect(entries[0]?.event).toMatchObject({
          turnId: claims.turnId,
          sessionId: claims.sessionId,
          source: "soko-bot-runner",
          coreResponse: { status: 503 },
        });
      });

      it("logs once for two reports that both passed authorization", async () => {
        recorded("turn.started");
        logged(1);

        await Promise.all([
          failSandboxTurn(claims, died, diagnostic),
          failSandboxTurn(claims, died, diagnostic),
        ]);
      });

      it("logs the report that failed the turn, though a duplicate settles it right after", async () => {
        // Settling marks the row FAILED.
        reconcileRuntimeCompletionMock.mockImplementation(async () => {
          row.status = "FAILED";
        });
        findFirstEventMock.mockImplementation(
          async ({
            where,
          }: {
            where: { type?: string | { in: string[] } };
          }) => {
            const asked =
              typeof where.type === "string"
                ? [where.type]
                : (where.type?.in ?? []);
            const held = ["turn.started", ...types()];
            return asked.some((type) => held.includes(type))
              ? { id: "event" }
              : null;
          },
        );
        // The duplicate waits on the append's lock, then sees the failure
        // and settles the turn.
        afterCommit.next = () => failSandboxTurn(claims, died, diagnostic);
        logged(1);

        await failSandboxTurn(claims, died, diagnostic);

        expect(row.status).toBe("FAILED");
      });

      it("still fails the turn when the claim breaks its write, and logs nothing", async () => {
        recorded("turn.started");
        const onRow = turnUpdateManyMock.getMockImplementation();
        turnUpdateManyMock.mockImplementation(async (args) => {
          if ("runnerDiagnosticAt" in args.where)
            throw new Error("claim failed");
          return onRow?.(args);
        });
        logged(0);

        await failSandboxTurn(claims, died, diagnostic);

        // The claim broke before the insert; the plain retry recorded the
        // failure.
        expect(types().filter((type) => type === "turn.failed")).toHaveLength(
          1,
        );
        expect(stopSandboxMock).toHaveBeenCalled();
      });

      it("logs nothing for a late report after the next turn cleared the events", async () => {
        // The runtime events are gone; the turn row still holds the claim.
        recorded();
        row.status = "FAILED";
        row.runnerDiagnosticAt = new Date();
        logged(0);

        await failSandboxTurn(claims, died, diagnostic);
      });

      it("logs it before the sandbox stops, so a stop that never ends cannot lose it", async () => {
        recorded("turn.started");
        const entries = logged(1);
        let stopped!: () => void;
        stopSandboxMock.mockReturnValueOnce(
          new Promise<void>((resolve) => {
            stopped = resolve;
          }),
        );

        const report = failSandboxTurn(claims, died, diagnostic);
        await vi.waitFor(() => expect(stopSandboxMock).toHaveBeenCalled());

        expect(entries).toHaveLength(1);
        stopped();
        await report;
      });
    });

    it.each(["turn.completed", "turn.failed"])(
      "keeps a recorded %s and still closes the turn",
      async (outcome) => {
        recorded("turn.started", outcome);
        await failSandboxTurn(claims, died);
        expect(types()).toEqual(["session.waiting"]);
        // The recorded outcome decides before the row is read.
        expect(turnUpdateManyMock).not.toHaveBeenCalled();
        expect(stopSandboxMock).toHaveBeenCalled();
      },
    );
  });
});

describe("reasoningSummaryOptions", () => {
  it("passes a prompt cache key through with the longest cache life, and nothing else", () => {
    expect(
      reasoningSummaryOptions(
        {
          openai: {
            reasoningSummary: "auto",
            promptCacheKey: "cmo-v24:0123456789abcdef",
            store: true,
          },
          gateway: { only: ["openai"] },
        },
        "openai/gpt-6-luna",
      ),
    ).toEqual({
      openai: {
        reasoningSummary: "auto",
        promptCacheKey: "cmo-v24:0123456789abcdef",
        promptCacheOptions: { ttl: "12h" },
      },
    });
    expect(
      reasoningSummaryOptions(
        { openai: { promptCacheKey: "anything else" } },
        "openai/gpt-6-luna",
      ),
    ).toEqual({});
  });
});
