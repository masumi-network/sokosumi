import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { verifyOmiWebhookSecret } from "@/services/omi.service";

const {
  waitUntilTasks,
  mockPrisma,
  mockEnv,
  mockTranscribeOmiAudio,
  mockSummarizeOmiSnippet,
  mockSummarizeOmiDay,
} = vi.hoisted(() => ({
  waitUntilTasks: [] as Promise<unknown>[],
  mockEnv: {
    OMI_WEBHOOK_SECRET: "test-omi-webhook-secret" as string | undefined,
    OMI_API_KEY: "test-omi-api-key" as string | undefined,
  },
  mockPrisma: {
    user: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    omiSnippet: {
      create: vi.fn(),
      update: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    omiDailySummary: {
      upsert: vi.fn(),
      findMany: vi.fn(),
    },
    syncMetadata: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
  },
  mockTranscribeOmiAudio: vi.fn(),
  mockSummarizeOmiSnippet: vi.fn(),
  mockSummarizeOmiDay: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((promise: Promise<unknown>) => {
    waitUntilTasks.push(promise);
  }),
}));

vi.mock("@/config/env", () => ({
  getEnv: () => mockEnv,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: mockPrisma,
}));

vi.mock("@/lib/omi/ai", () => ({
  transcribeOmiAudio: mockTranscribeOmiAudio,
  summarizeOmiSnippet: mockSummarizeOmiSnippet,
  summarizeOmiDay: mockSummarizeOmiDay,
}));

import omiWebhookApp from "./omi";

function createTestApp() {
  omiWebhookApp.onError(errorHandler);
  return omiWebhookApp;
}

describe("POST /v1/webhooks/omi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    waitUntilTasks.length = 0;
    mockEnv.OMI_WEBHOOK_SECRET = "test-omi-webhook-secret";
    mockPrisma.user.findFirst.mockResolvedValue({
      id: "user_patrick",
      email: "patrick@nmkr.io",
    });
    mockTranscribeOmiAudio.mockResolvedValue({
      transcript: "Remember to ship Omi beta today.",
      costUsd: 0.0005,
    });
    mockSummarizeOmiSnippet.mockResolvedValue({
      title: "Ship Omi beta",
      summary: "Reminder to ship the Omi beta today.",
      keyPoints: ["Ship Omi beta"],
      actionItems: ["Deploy Omi beta today"],
      category: "work",
      costUsd: 0.0002,
    });
    mockSummarizeOmiDay.mockResolvedValue({
      headline: "Shipping Omi beta",
      summary: "Focused on shipping the Omi beta.",
      highlights: ["Ship Omi beta"],
      actionItems: ["Deploy Omi beta today"],
      costUsd: 0.0003,
    });
    mockPrisma.omiDailySummary.upsert.mockResolvedValue({
      id: "daily_1",
      date: "2026-12-11",
      headline: "Shipping Omi beta",
      summary: "Focused on shipping the Omi beta.",
      highlights: ["Ship Omi beta"],
      actionItems: ["Deploy Omi beta today"],
      snippetCount: 1,
      lastSnippetAt: new Date("2026-12-11T10:00:00.000Z"),
      costUsd: 0.0003,
      createdAt: new Date("2026-12-11T10:00:00.000Z"),
      updatedAt: new Date("2026-12-11T10:00:00.000Z"),
    });
  });

  it("uses constant-time verification for webhook secrets", () => {
    expect(verifyOmiWebhookSecret("secret-1", "secret-1")).toBe(true);
    expect(verifyOmiWebhookSecret("secret-1", "secret-2")).toBe(false);
    expect(verifyOmiWebhookSecret("", "secret-1")).toBe(false);
    expect(verifyOmiWebhookSecret(undefined, "secret-1")).toBe(false);
  });

  it("returns 503 when OMI_WEBHOOK_SECRET is not configured", async () => {
    mockEnv.OMI_WEBHOOK_SECRET = undefined;
    const app = createTestApp();
    const response = await app.request("http://localhost/omi?secret=abc", {
      method: "POST",
      body: JSON.stringify([]),
    });

    expect(response.status).toBe(503);
  });

  it("returns 403 when webhook secret is missing or invalid", async () => {
    const app = createTestApp();
    const response = await app.request("http://localhost/omi?secret=wrong", {
      method: "POST",
      body: JSON.stringify([]),
    });

    expect(response.status).toBe(403);
  });

  it("ingests raw PCM16 audio bytes, wraps to WAV, transcribes, summarizes, and refreshes daily summary", async () => {
    const recordedAt = new Date("2026-12-11T10:00:00.000Z");
    const createdSnippet = {
      id: "snip_audio_1",
      userId: "user_patrick",
      source: "audio_webhook",
      recordedAt,
      durationSeconds: 1,
      transcript: "",
      title: null,
      summary: null,
      keyPoints: [],
      actionItems: [],
      status: "pending",
      costUsd: null,
    };
    mockPrisma.omiSnippet.create.mockResolvedValue(createdSnippet);
    mockPrisma.omiSnippet.update.mockResolvedValue(createdSnippet);
    mockPrisma.omiSnippet.findMany.mockResolvedValue([
      {
        ...createdSnippet,
        transcript: "Remember to ship Omi beta today.",
        title: "Ship Omi beta",
        summary: "Reminder to ship the Omi beta today.",
      },
    ]);

    const app = createTestApp();
    const rawPcm = new Uint8Array(32_000);
    const response = await app.request(
      "http://localhost/omi?sample_rate=16000&session_id=sess-1",
      {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "x-omi-secret": "test-omi-webhook-secret",
        },
        body: rawPcm,
      },
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { received: boolean; kind: string; snippetId: string };
    };
    expect(body.data).toEqual({
      received: true,
      kind: "audio",
      snippetId: "snip_audio_1",
    });

    await Promise.all(waitUntilTasks);
    expect(mockTranscribeOmiAudio).toHaveBeenCalledTimes(1);
    const wavArg = mockTranscribeOmiAudio.mock.calls[0]?.[0] as Uint8Array;
    expect(wavArg.byteLength).toBe(44 + rawPcm.byteLength);
    expect(mockSummarizeOmiSnippet).toHaveBeenCalledTimes(1);
    expect(mockSummarizeOmiDay).toHaveBeenCalledTimes(1);
    expect(mockPrisma.omiDailySummary.upsert).toHaveBeenCalledTimes(1);
  });

  it("merges real-time transcript segments into an existing session snippet", async () => {
    const recordedAt = new Date("2026-12-11T11:00:00.000Z");
    mockPrisma.omiSnippet.findFirst.mockResolvedValue({
      id: "snip_tx_1",
      userId: "user_patrick",
      sessionId: "sess-live",
      source: "transcript_webhook",
      recordedAt,
      durationSeconds: 4,
      transcript: "You: First thought",
      title: null,
      costUsd: 0,
    });
    mockPrisma.omiSnippet.update.mockResolvedValue({
      id: "snip_tx_1",
      userId: "user_patrick",
      sessionId: "sess-live",
      source: "transcript_webhook",
      recordedAt,
      durationSeconds: 9,
      transcript: "You: First thought\nYou: Second thought about roadmap",
      title: null,
      costUsd: 0,
    });
    mockPrisma.omiSnippet.findMany.mockResolvedValue([
      {
        id: "snip_tx_1",
        recordedAt,
        transcript: "You: First thought\nYou: Second thought about roadmap",
        title: "Roadmap",
        summary: "Thoughts about roadmap.",
        keyPoints: [],
        actionItems: [],
      },
    ]);

    const app = createTestApp();
    const response = await app.request(
      "http://localhost/omi?secret=test-omi-webhook-secret&session_id=sess-live",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          {
            text: "Second thought about roadmap",
            is_user: true,
            start: 4,
            end: 9,
          },
        ]),
      },
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { kind: string; snippetId: string };
    };
    expect(body.data.kind).toBe("transcript");
    expect(body.data.snippetId).toBe("snip_tx_1");

    await Promise.all(waitUntilTasks);
    expect(mockPrisma.omiSnippet.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "snip_tx_1" },
        data: expect.objectContaining({
          transcript: "You: First thought\nYou: Second thought about roadmap",
        }),
      }),
    );
    expect(mockSummarizeOmiSnippet).toHaveBeenCalledTimes(1);
  });

  it("upserts completed memory webhooks by externalId", async () => {
    const recordedAt = new Date("2026-12-11T12:00:00.000Z");
    mockPrisma.omiSnippet.findUnique.mockResolvedValue(null);
    mockPrisma.omiSnippet.create.mockResolvedValue({
      id: "snip_mem_1",
      userId: "user_patrick",
      externalId: "mem_99",
      source: "memory_webhook",
      recordedAt,
      durationSeconds: 60,
      transcript: "You: Finalized partnership terms with NMKR.",
      title: "Partnership call",
      costUsd: 0,
    });
    mockPrisma.omiSnippet.update.mockResolvedValue({});
    mockPrisma.omiSnippet.findMany.mockResolvedValue([
      {
        id: "snip_mem_1",
        recordedAt,
        transcript: "You: Finalized partnership terms with NMKR.",
        title: "Partnership call",
        summary: "Finalized partnership terms.",
        keyPoints: [],
        actionItems: [],
      },
    ]);

    const app = createTestApp();
    const response = await app.request(
      "http://localhost/omi?secret=test-omi-webhook-secret",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "mem_99",
          started_at: "2026-12-11T12:00:00.000Z",
          finished_at: "2026-12-11T12:01:00.000Z",
          transcript_segments: [
            { text: "Finalized partnership terms with NMKR.", is_user: true },
          ],
          structured: {
            title: "Partnership call",
            overview: "Finalized partnership terms.",
          },
        }),
      },
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { kind: string; snippetId: string };
    };
    expect(body.data.kind).toBe("memory");
    expect(body.data.snippetId).toBe("snip_mem_1");

    await Promise.all(waitUntilTasks);
    expect(mockSummarizeOmiSnippet).toHaveBeenCalledTimes(1);
    expect(mockSummarizeOmiDay).toHaveBeenCalledTimes(1);
  });
});
