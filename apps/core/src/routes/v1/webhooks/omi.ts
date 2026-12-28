import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { waitUntil } from "@vercel/functions";
import { getEnv } from "@/config/env";
import { badRequest, forbidden, serviceUnavailable } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { recordCoreError } from "@/lib/evlog";
import { defaultValidationHook } from "@/lib/hono";
import { parseOmiWebhookJson } from "@/lib/omi/payloads";
import { DEFAULT_OMI_SAMPLE_RATE } from "@/lib/omi/wav";
import { omiWebhookResponseSchema } from "@/schemas/omi.schema";
import {
  createPendingOmiAudioSnippet,
  processOmiAudioSnippet,
  resolveOmiOwnerUser,
  summarizeSnippetAndRefreshDay,
  upsertOmiMemorySnippet,
  upsertOmiTranscriptSnippet,
  verifyOmiWebhookSecret,
} from "@/services/omi.service";

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const querySchema = z.object({
  secret: z.string().optional(),
  sample_rate: z.coerce.number().int().positive().optional(),
  session_id: z.string().trim().min(1).max(200).optional(),
  uid: z.string().trim().min(1).max(200).optional(),
});

const route = createRoute({
  method: "post",
  path: "/omi",
  tags: ["Webhooks"],
  security: [],
  description:
    "Receive Omi Developer Mode webhooks (raw PCM16 audio bytes, real-time transcript segments, or completed memories). Authenticates via OMI_WEBHOOK_SECRET in `?secret=` or `x-omi-secret` header and processes AI transcription and summarization asynchronously.",
  request: {
    query: querySchema,
  },
  responses: {
    200: jsonSuccessResponse(
      omiWebhookResponseSchema,
      "Webhook accepted for processing",
    ),
    400: jsonErrorResponse("Bad Request"),
    403: jsonErrorResponse("Invalid webhook secret"),
    404: jsonErrorResponse("Owner user not found"),
    503: jsonErrorResponse("Omi webhook is not configured"),
  },
});

function isJsonRequest(contentType: string): boolean {
  const normalized = contentType.toLowerCase();
  return (
    normalized.includes("application/json") || normalized.includes("+json")
  );
}

const app = new OpenAPIHono({ defaultHook: defaultValidationHook });

app.openapi(route, async (c) => {
  const env = getEnv();
  if (!env.OMI_WEBHOOK_SECRET) {
    throw serviceUnavailable("Omi webhook is not configured");
  }

  const query = c.req.valid("query");
  const providedSecret = query.secret ?? c.req.header("x-omi-secret");
  if (!verifyOmiWebhookSecret(providedSecret, env.OMI_WEBHOOK_SECRET)) {
    throw forbidden("Invalid Omi webhook secret");
  }

  const owner = await resolveOmiOwnerUser();
  const contentType = c.req.header("content-type") ?? "";
  const rawBuffer = new Uint8Array(await c.req.arrayBuffer());

  if (rawBuffer.byteLength === 0) {
    throw badRequest("Empty Omi webhook body");
  }

  // Try JSON when Content-Type declares JSON, or if the payload looks like JSON object/array.
  const firstByte = rawBuffer[0];
  const looksLikeJson =
    isJsonRequest(contentType) ||
    (!contentType.toLowerCase().includes("octet-stream") &&
      !contentType.toLowerCase().startsWith("audio/") &&
      (firstByte === 0x7b || firstByte === 0x5b));

  if (looksLikeJson) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(new TextDecoder().decode(rawBuffer));
    } catch {
      if (isJsonRequest(contentType)) {
        throw badRequest("Invalid JSON payload");
      }
      parsedJson = undefined;
    }

    if (parsedJson !== undefined) {
      const classified = parseOmiWebhookJson(parsedJson);

      if (classified.kind === "transcript") {
        const snippet = await upsertOmiTranscriptSnippet({
          userId: owner.id,
          sessionId: query.session_id ?? query.uid ?? null,
          transcript: classified.transcript,
          durationSeconds: classified.durationSeconds,
        });

        waitUntil(
          summarizeSnippetAndRefreshDay({
            snippetId: snippet.id,
            userId: owner.id,
            transcript: snippet.transcript,
            recordedAt: snippet.recordedAt,
            existingTitle: snippet.title,
            baseCostUsd: snippet.costUsd ?? 0,
          }).catch((error: unknown) => {
            recordCoreError(
              { operation: "omi.webhook.transcript", snippetId: snippet.id },
              {
                message: "Unhandled error in Omi transcript background summary",
                why: error instanceof Error ? error.message : String(error),
              },
            );
          }),
        );

        return ok(
          c,
          omiWebhookResponseSchema.parse({
            received: true,
            kind: "transcript",
            snippetId: snippet.id,
          }),
        );
      }

      if (classified.kind === "memory") {
        const { snippet, needsSummary } = await upsertOmiMemorySnippet({
          userId: owner.id,
          memory: classified.memory,
          source: "memory_webhook",
        });

        if (needsSummary) {
          waitUntil(
            summarizeSnippetAndRefreshDay({
              snippetId: snippet.id,
              userId: owner.id,
              transcript: snippet.transcript,
              recordedAt: snippet.recordedAt,
              existingTitle: snippet.title,
              baseCostUsd: snippet.costUsd ?? 0,
            }).catch((error: unknown) => {
              recordCoreError(
                { operation: "omi.webhook.memory", snippetId: snippet.id },
                {
                  message: "Unhandled error in Omi memory background summary",
                  why: error instanceof Error ? error.message : String(error),
                },
              );
            }),
          );
        }

        return ok(
          c,
          omiWebhookResponseSchema.parse({
            received: true,
            kind: "memory",
            snippetId: snippet.id,
          }),
        );
      }

      return ok(
        c,
        omiWebhookResponseSchema.parse({
          received: true,
          kind: "ignored",
          snippetId: null,
        }),
      );
    }
  }

  if (rawBuffer.byteLength > MAX_AUDIO_BYTES) {
    throw badRequest("Audio payload exceeds 25 MB limit");
  }

  const sampleRate = query.sample_rate ?? DEFAULT_OMI_SAMPLE_RATE;
  const { snippet, durationSeconds } = await createPendingOmiAudioSnippet({
    userId: owner.id,
    audioBytes: rawBuffer,
    sampleRate,
    sessionId: query.session_id ?? query.uid ?? null,
  });

  waitUntil(
    processOmiAudioSnippet({
      snippetId: snippet.id,
      userId: owner.id,
      audioBytes: rawBuffer,
      sampleRate,
      durationSeconds,
      recordedAt: snippet.recordedAt,
    }).catch((error: unknown) => {
      recordCoreError(
        { operation: "omi.webhook.audio", snippetId: snippet.id },
        {
          message: "Unhandled error in Omi audio background processing",
          why: error instanceof Error ? error.message : String(error),
        },
      );
    }),
  );

  return ok(
    c,
    omiWebhookResponseSchema.parse({
      received: true,
      kind: "audio",
      snippetId: snippet.id,
    }),
  );
});

export default app;
