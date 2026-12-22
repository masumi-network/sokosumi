import { experimental_generateVideo } from "ai";
import { getEnv } from "@/config/env";
import { aiGateway } from "@/lib/ai-gateway-purpose";
import {
  gatewayRefusedRequest,
  readGatewayCostUsd,
} from "@/services/cmo-creative-harness.service";

/**
 * Default Vercel AI Gateway video model used when fal rejects or fails a
 * commercial shot (or when `FAL_KEY` is unavailable). Probed live: returns a
 * clean 5s H.264 MP4 in ~18s at $0.30 with exact gateway cost reporting and no
 * audio-copyright rejections on silent commercial B-roll.
 */
export const GATEWAY_VIDEO_FALLBACK_MODEL_ID = "bfl/flux-3.1-video";
const REFERENCE_VIDEO_MODEL = "bytedance/seedance-2.5-flash";

/** Backup AI Gateway video models tried in order if the primary model refuses. */
export const GATEWAY_VIDEO_FALLBACK_CANDIDATES = [
  GATEWAY_VIDEO_FALLBACK_MODEL_ID,
  REFERENCE_VIDEO_MODEL,
] as const;

const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_VIDEO_BYTES = 80 * 1024 * 1024;

/** A silent 2–4s extract or one still from the reference library. */
export interface GatewayVideoReference {
  data: Buffer;
  mediaType: "video/mp4" | "image/jpeg";
}

export interface GatewayVideoRequest {
  prompt: string;
  reference?: GatewayVideoReference;
  aspectRatio: "9:16" | "16:9" | "1:1" | "4:5";
  durationSeconds?: number;
  modelId?: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}

export interface GatewayVideoResult {
  bytes: Uint8Array;
  mediaType: string;
  modelId: string;
  costUsd: number | null;
}

export class GatewayVideoError extends Error {
  constructor(
    message: string,
    readonly mayHaveCharged: boolean,
    readonly costUsd: number | null = mayHaveCharged ? null : 0,
    readonly modelId?: string,
  ) {
    super(message);
  }
}

export function isGatewayVideoFallbackAvailable(): boolean {
  return Boolean(getEnv().AI_GATEWAY_API_KEY);
}

/**
 * Generates one short live-action video clip directly through Vercel AI
 * Gateway (`experimental_generateVideo`). Used as a resilient commercial-shot
 * fallback when fal's queue refuses or fails a take.
 */
export async function generateGatewayVideoClip(
  request: GatewayVideoRequest,
): Promise<GatewayVideoResult> {
  if (!isGatewayVideoFallbackAvailable()) {
    throw new GatewayVideoError(
      "AI_GATEWAY_API_KEY is not configured for video fallback.",
      false,
    );
  }
  const timeoutMs = Math.min(
    request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
  );
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = request.abortSignal
    ? AbortSignal.any([request.abortSignal, timeoutSignal])
    : timeoutSignal;

  const candidates = request.modelId
    ? [request.modelId]
    : request.reference
      ? [REFERENCE_VIDEO_MODEL, GATEWAY_VIDEO_FALLBACK_MODEL_ID]
      : GATEWAY_VIDEO_FALLBACK_CANDIDATES;
  const aspectRatio =
    request.aspectRatio === "4:5" ? "9:16" : request.aspectRatio;
  let lastError: GatewayVideoError | null = null;

  for (const modelId of candidates) {
    const reference =
      modelId === REFERENCE_VIDEO_MODEL ? request.reference : undefined;
    let response: Awaited<ReturnType<typeof experimental_generateVideo>>;
    try {
      response = await experimental_generateVideo({
        model: aiGateway("cmo").video(modelId),
        prompt: reference
          ? `${request.prompt} Use ${reference.mediaType === "video/mp4" ? "[Video 1] only for camera movement and timing" : "[Image 1] only for composition and light"}. Create an original shot. Never reproduce the reference's people, products, logos or words.`
          : request.prompt,
        ...(reference
          ? {
              inputReferences: [reference],
              generateAudio: false,
              ...(aspectRatio === "9:16"
                ? { resolution: "720x1280" as const }
                : {}),
            }
          : {}),
        aspectRatio: aspectRatio as `${number}:${number}`,
        duration: request.durationSeconds ?? 5,
        maxRetries: 0,
        abortSignal: signal,
      });
    } catch (error) {
      lastError = new GatewayVideoError(
        error instanceof Error
          ? `AI Gateway video generation failed: ${error.message}`
          : "AI Gateway video generation failed.",
        !gatewayRefusedRequest(error),
        undefined,
        modelId,
      );
      if (lastError.mayHaveCharged || signal.aborted) throw lastError;
      continue;
    }

    const video = response.videos?.[0] ?? response.video;
    const costUsd = readGatewayCostUsd(response.providerMetadata);
    if (!video?.uint8Array?.byteLength) {
      throw new GatewayVideoError(
        "AI Gateway video generation returned no video bytes.",
        true,
        costUsd,
        modelId,
      );
    }
    if (reference?.data.equals(video.uint8Array)) {
      throw new GatewayVideoError(
        "AI Gateway returned the reference unchanged.",
        true,
        costUsd,
        modelId,
      );
    }
    if (video.uint8Array.byteLength > MAX_VIDEO_BYTES) {
      throw new GatewayVideoError(
        `AI Gateway video exceeded ${MAX_VIDEO_BYTES} byte limit.`,
        true,
        costUsd,
        modelId,
      );
    }

    return {
      bytes: video.uint8Array,
      mediaType: video.mediaType || "video/mp4",
      modelId,
      costUsd,
    };
  }

  throw (
    lastError ??
    new GatewayVideoError("AI Gateway video generation failed.", true)
  );
}
