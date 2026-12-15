import { setTimeout as sleep } from "node:timers/promises";
import { APICallError, generateImage } from "ai";
import sharp, { type OverlayOptions } from "sharp";
import { getEnv } from "@/config/env";
import { aiGateway } from "@/lib/ai-gateway-purpose";
import { imageModel } from "@/lib/image-studio/catalog";
import {
  type AuditRect,
  LOGO_MIN_CONTRAST,
  logoContrastRatio,
} from "@/lib/image-studio/creative-mechanical-audit";
import {
  buildFalInput,
  cancelQueued,
  downloadMedia,
  falModelForKind,
  fetchQueueResult,
  fetchQueueStatus,
  submitToQueue,
  uploadReference,
} from "@/lib/image-studio/fal-client";
import { readGatewayCostUsd } from "@/services/cmo-creative-harness.service";

/** The Content Studio models the piece harness may ask for a poster or a scene. */
export const STUDIO_HARNESS_MODELS = [
  "mai-image-2-7",
  "gpt-image-2-6-flare",
  "recraft-v4-1-pro",
  "ideogram-v3",
  "nano-banana-2-1",
  "seedream-5-pro",
  "gemini-pro",
  "flux-3-1-image",
] as const;
export type StudioHarnessModel = (typeof STUDIO_HARNESS_MODELS)[number];

/** Content Studio models served directly through Vercel AI Gateway (no FAL_KEY needed). */
const GATEWAY_STUDIO_MODELS: Readonly<
  Partial<Record<StudioHarnessModel, string>>
> = {
  "mai-image-2-7": "microsoft/mai-image-2.7",
  "gpt-image-2-6-flare": "openai/gpt-image-2.6-flare",
  "recraft-v4-1-pro": "recraft/recraft-v4.1-pro",
  "flux-3-1-image": "bfl/flux-3.1-image",
};

type GatewaySizeSpec = `${number}x${number}`;

/**
 * Gateway models that require an explicit pixel `size` instead of `aspectRatio`.
 * Sizes are probed against the live Vercel AI Gateway.
 */
function gatewayImageSizeFor(
  model: StudioHarnessModel,
  aspectRatio: string,
): GatewaySizeSpec | null {
  const [wStr, hStr] = aspectRatio.split(":");
  const w = Number(wStr);
  const h = Number(hStr);
  const ratio = Number.isFinite(w) && Number.isFinite(h) && h > 0 ? w / h : 1;
  if (model === "gpt-image-2-6-flare") {
    if (ratio > 1.15) return "1536x1024";
    if (ratio < 0.87) return "1024x1536";
    return "1024x1024";
  }
  if (model === "recraft-v4-1-pro") {
    if (ratio >= 1.45) return "2688x1536";
    if (ratio <= 0.72) return "1536x2688";
    // 1:1, 4:5, 3:4, 4:3, 5:4: 2048x2048 gives crisp 2K with minimal cover trim.
    return "2048x2048";
  }
  return null;
}

const GATEWAY_FALLBACK_MODEL: StudioHarnessModel = "mai-image-2-7";

/**
 * What one 1K image is held at, in USD. Never below the catalog's own figure:
 * Ideogram v3 is listed at its cheapest tier and billed at the default one.
 */
export const STUDIO_HARNESS_COST_USD: Readonly<
  Record<StudioHarnessModel, number>
> = {
  "mai-image-2-7": 0.05,
  "gpt-image-2-6-flare": 0.1,
  "recraft-v4-1-pro": 0.21,
  "ideogram-v3": 0.06,
  "nano-banana-2-1": 0.08,
  "seedream-5-pro": 0.0675,
  "gemini-pro": 0.15,
  "flux-3-1-image": 0.14,
};

const RESOLUTION = "1K";
const MAX_WAIT_MS = 90_000;
const POLL_INTERVAL_MS = 1_500;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export function studioHarnessCostUsd(model: StudioHarnessModel): number {
  const estimate = STUDIO_HARNESS_COST_USD[model];
  try {
    const { price } = imageModel(model);
    const listed =
      price.perImageUsd?.[RESOLUTION] ??
      (price.unit === "images" ? price.unitPriceUsd : 0);
    return Math.max(estimate, listed);
  } catch {
    return estimate;
  }
}

/** A Studio image that did not arrive. */
export class StudioHarnessImageError extends Error {
  constructor(
    message: string,
    /** False only when the provider refused the request before queueing it. */
    readonly mayHaveCharged: boolean,
  ) {
    super(message);
  }
}

export interface StudioHarnessImage {
  png: Buffer;
  width: number;
  height: number;
  costUsd: number;
  model: StudioHarnessModel;
}

export interface StudioHarnessReferenceImage {
  bytes: Buffer;
  fileName?: string;
}

export interface StudioHarnessImageRequest {
  model: StudioHarnessModel;
  prompt: string;
  aspectRatio: string;
  /**
   * Optional visual reference image(s) (e.g. a curated Reference Library poster
   * for style/composition transfer, or a Brand Cast character pose for identity
   * consistency). When provided and `FAL_KEY` is configured, routes through an
   * image-conditioned edit endpoint instead of text-only generation.
   */
  referenceImages?: readonly StudioHarnessReferenceImage[];
  abortSignal?: AbortSignal;
  /** Capped at 90 seconds. */
  timeoutMs?: number;
  pollIntervalMs?: number;
}

async function generateViaGateway(
  model: StudioHarnessModel,
  gatewayModelId: string,
  request: StudioHarnessImageRequest,
): Promise<StudioHarnessImage> {
  const timeoutMs = Math.min(request.timeoutMs ?? MAX_WAIT_MS, MAX_WAIT_MS);
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = request.abortSignal
    ? AbortSignal.any([request.abortSignal, timeoutSignal])
    : timeoutSignal;
  let response: Awaited<ReturnType<typeof generateImage>>;
  const explicitSize = gatewayImageSizeFor(model, request.aspectRatio);
  try {
    response = await generateImage({
      model: aiGateway("cmo").image(gatewayModelId),
      prompt: request.prompt,
      ...(explicitSize
        ? { size: explicitSize }
        : { aspectRatio: request.aspectRatio as `${number}:${number}` }),
      n: 1,
      maxRetries: 0,
      abortSignal: signal,
    });
  } catch (error) {
    const clientRefused =
      APICallError.isInstance(error) &&
      error.statusCode !== undefined &&
      error.statusCode >= 400 &&
      error.statusCode < 500 &&
      error.statusCode !== 408 &&
      error.statusCode !== 499;
    throw new StudioHarnessImageError(
      error instanceof Error
        ? `Content Studio gateway image failed: ${error.message}`
        : "Content Studio gateway image failed.",
      !clientRefused,
    );
  }
  try {
    const { data, info } = await sharp(response.image.uint8Array)
      .png()
      .toBuffer({ resolveWithObject: true });
    const reported = readGatewayCostUsd(response.providerMetadata);
    return {
      png: data,
      width: info.width,
      height: info.height,
      costUsd: reported ?? studioHarnessCostUsd(model),
      model,
    };
  } catch (error) {
    throw new StudioHarnessImageError(
      error instanceof Error
        ? `Content Studio gateway image decode failed: ${error.message}`
        : "Content Studio gateway image decode failed.",
      true,
    );
  }
}

/**
 * Generates one image on a Content Studio model: directly through Vercel AI
 * Gateway for gateway-native models (`mai-image-2-7`, `flux-3-1-image`) when
 * `AI_GATEWAY_API_KEY` is configured, or through fal's queue (`ideogram-v3`,
 * `nano-banana-2-1`, `seedream-5-pro`, `gemini-pro`, and `mai-image-2-7` when
 * only `FAL_KEY` is set) with automatic fallback to `mai-image-2-7` on AI
 * Gateway when fal is unavailable or refuses before queueing.
 */
export async function generateStudioHarnessImage(
  request: StudioHarnessImageRequest,
): Promise<StudioHarnessImage> {
  const { model, abortSignal } = request;
  const hasGatewayKey = Boolean(getEnv().AI_GATEWAY_API_KEY);
  const hasFalKey = Boolean(getEnv().FAL_KEY);
  if (!hasGatewayKey && !hasFalKey) {
    throw new StudioHarnessImageError(
      "No image provider API key is configured.",
      false,
    );
  }
  const hasRefs = Boolean(
    request.referenceImages && request.referenceImages.length > 0,
  );
  const gatewayModelId = GATEWAY_STUDIO_MODELS[model];
  if (gatewayModelId && hasGatewayKey && !(hasRefs && hasFalKey)) {
    return await generateViaGateway(model, gatewayModelId, request);
  }

  if (!hasFalKey && hasGatewayKey) {
    return await generateViaGateway(
      GATEWAY_FALLBACK_MODEL,
      GATEWAY_STUDIO_MODELS[GATEWAY_FALLBACK_MODEL]!,
      request,
    );
  }

  let effectiveModel: StudioHarnessModel = model;
  let endpoint: string;
  let falInput: Record<string, unknown>;
  try {
    if (hasRefs && request.referenceImages) {
      const imageUrls: string[] = [];
      for (let i = 0; i < Math.min(3, request.referenceImages.length); i++) {
        const ref = request.referenceImages[i]!;
        const normalized = await sharp(ref.bytes)
          .resize({
            width: 1400,
            height: 1400,
            fit: "inside",
            withoutEnlargement: true,
          })
          .jpeg({ quality: 90 })
          .toBuffer();
        const url = await uploadReference({
          bytes: normalized,
          contentType: "image/jpeg",
          fileName: ref.fileName ?? `ref-${i + 1}.jpg`,
        });
        imageUrls.push(url);
      }
      // Resolve an edit-capable Content Studio model; fall back to nano-banana-2-1
      // (google/nano-banana-2.1/edit) when a model has no edit endpoint or rejects
      // the requested aspect ratio (e.g. mai-image-2-7/edit on 16:9).
      const editLookupId =
        model === "gpt-image-2-6-flare" ? "gpt-image-2-6" : model;
      const editPayload = {
        prompt: request.prompt,
        aspectRatio: request.aspectRatio,
        resolution: RESOLUTION,
        outputFormat: "png",
        seed: null,
        imageUrls,
      };
      try {
        endpoint = falModelForKind("EDIT", editLookupId);
        falInput = buildFalInput(editPayload, endpoint);
      } catch {
        effectiveModel = "nano-banana-2-1";
        endpoint = falModelForKind("EDIT", effectiveModel);
        falInput = buildFalInput(editPayload, endpoint);
      }
    } else {
      endpoint = falModelForKind("GENERATE", model);
      falInput = buildFalInput(
        {
          prompt: request.prompt,
          aspectRatio: request.aspectRatio,
          resolution: RESOLUTION,
          outputFormat: "png",
          seed: null,
          imageUrls: [],
        },
        endpoint,
      );
    }
  } catch (error) {
    throw new StudioHarnessImageError(
      error instanceof Error
        ? `Content Studio model ${model} is unavailable on fal without AI_GATEWAY_API_KEY: ${error.message}`
        : `Content Studio model ${model} is unavailable on fal.`,
      false,
    );
  }
  const submitted = await submitToQueue({
    model: endpoint,
    input: falInput,
    webhookUrl: null,
  });
  if (submitted.kind !== "queued") {
    if (submitted.kind === "rejected" && hasGatewayKey && !hasRefs) {
      return await generateViaGateway(
        GATEWAY_FALLBACK_MODEL,
        GATEWAY_STUDIO_MODELS[GATEWAY_FALLBACK_MODEL]!,
        request,
      );
    }
    throw new StudioHarnessImageError(
      `Content Studio did not accept the image: ${submitted.message}`,
      submitted.kind === "uncertain",
    );
  }
  const { requestId } = submitted;
  const abandon = async (message: string): Promise<never> => {
    await cancelQueued({ model: endpoint, requestId });
    throw new StudioHarnessImageError(message, true);
  };

  const deadline =
    Date.now() + Math.min(request.timeoutMs ?? MAX_WAIT_MS, MAX_WAIT_MS);
  const interval = request.pollIntervalMs ?? POLL_INTERVAL_MS;
  for (;;) {
    if (abortSignal?.aborted) {
      return await abandon("Content Studio image was cancelled.");
    }
    const status = await fetchQueueStatus({ model: endpoint, requestId });
    if (status.kind === "error" || status.kind === "not_found") {
      throw new StudioHarnessImageError(
        `Content Studio image failed: ${status.kind === "error" ? status.message : "the request was not found"}`,
        true,
      );
    }
    if (status.kind === "completed") {
      const result = await fetchQueueResult({ model: endpoint, requestId });
      if (result.kind === "error") {
        throw new StudioHarnessImageError(
          `Content Studio image failed: ${result.message}`,
          true,
        );
      }
      if (result.kind === "media") {
        const mediaUrl = result.media[0]?.url;
        if (!mediaUrl) {
          throw new StudioHarnessImageError(
            "Content Studio returned an empty media list.",
            true,
          );
        }
        try {
          const { bytes } = await downloadMedia(mediaUrl, MAX_IMAGE_BYTES);
          const { data, info } = await sharp(bytes)
            .png()
            .toBuffer({ resolveWithObject: true });
          return {
            png: data,
            width: info.width,
            height: info.height,
            costUsd: studioHarnessCostUsd(effectiveModel),
            model: effectiveModel,
          };
        } catch (error) {
          throw new StudioHarnessImageError(
            error instanceof Error
              ? `Content Studio image download/decode failed: ${error.message}`
              : "Content Studio image download/decode failed.",
            true,
          );
        }
      }
    }
    if (Date.now() + interval > deadline) {
      return await abandon("Content Studio image timed out.");
    }
    await sleep(interval, undefined, { signal: abortSignal }).catch(() => {});
  }
}

type LogoCorner = "bottom-left" | "bottom-right" | "top-right";
const LOGO_CORNERS: readonly LogoCorner[] = [
  "bottom-left",
  "bottom-right",
  "top-right",
];
const LOGO_WIDTH_SHARE = 0.2;
const LOGO_HEIGHT_SHARE = 0.07;
const LOGO_MARGIN_SHARE = 0.05;
const DARK_PILL = { r: 17, g: 17, b: 17, alpha: 0.82 };
const LIGHT_PILL = { r: 255, g: 255, b: 255, alpha: 0.9 };

async function fittedLogo(logo: Uint8Array, width: number, height: number) {
  const { data, info } = await sharp(logo)
    .resize({
      width: Math.max(1, Math.round(width * LOGO_WIDTH_SHARE)),
      height: Math.max(1, Math.round(height * LOGO_HEIGHT_SHARE)),
      fit: "inside",
    })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Mean brightness of a logo's own ink, 0 to 1. */
async function inkBrightness(logo: Uint8Array): Promise<number> {
  const { data, info } = await sharp(logo)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  let count = 0;
  for (let at = 0; at < data.length; at += info.channels) {
    if (data[at + 3]! < 128) continue;
    sum += 0.2126 * data[at]! + 0.7152 * data[at + 1]! + 0.0722 * data[at + 2]!;
    count += 1;
  }
  return count === 0 ? 0 : sum / count / 255;
}

function cornerRect(
  corner: LogoCorner,
  frame: { width: number; height: number },
  logo: { width: number; height: number },
): AuditRect {
  const margin = Math.round(
    Math.min(frame.width, frame.height) * LOGO_MARGIN_SHARE,
  );
  return {
    x: corner === "bottom-left" ? margin : frame.width - margin - logo.width,
    y: corner === "top-right" ? margin : frame.height - margin - logo.height,
    width: logo.width,
    height: logo.height,
  };
}

/**
 * Sets the brand's real logo on a generated poster, so the image model never
 * draws one. The calmest of three corners is used, the logo variant is picked
 * by what is behind it, and a translucent pill goes under it when neither
 * variant reaches 3 to 1.
 */
export async function compositeLogoOnStudioPoster(input: {
  posterPng: Uint8Array;
  width: number;
  height: number;
  /** Light ink, for dark backgrounds. */
  logoLight?: Uint8Array | null;
  /** Dark ink, for light backgrounds. */
  logoDark?: Uint8Array | null;
  logoFallback?: Uint8Array | null;
}): Promise<{ png: Buffer; logoRect: AuditRect | null }> {
  const { width, height } = input;
  const poster = await sharp(input.posterPng)
    .resize({ width, height, fit: "cover" })
    .removeAlpha()
    .png()
    .toBuffer();
  const sized = input.logoLight ?? input.logoDark ?? input.logoFallback;
  if (!sized) return { png: poster, logoRect: null };

  // The corner is chosen once, on the size of the first logo at hand.
  const probe = await fittedLogo(sized, width, height);
  const corners = await Promise.all(
    LOGO_CORNERS.map(async (corner) => {
      const rect = cornerRect(corner, { width, height }, probe);
      // `stats()` reads the input, not the pipeline, so the crop is made first.
      const region = await sharp(poster)
        .extract({
          left: rect.x,
          top: rect.y,
          width: rect.width,
          height: rect.height,
        })
        .greyscale()
        .png()
        .toBuffer();
      const stats = await sharp(region).stats();
      const channel = stats.channels[0]!;
      return { corner, busy: channel.stdev, brightness: channel.mean / 255 };
    }),
  );
  const calmest = corners.reduce((a, b) => (a.busy <= b.busy ? a : b));
  const darkBehind = calmest.brightness < 0.5;
  const candidates = [
    darkBehind ? input.logoLight : input.logoDark,
    darkBehind ? input.logoDark : input.logoLight,
    input.logoFallback,
  ].filter((logo): logo is Uint8Array => Boolean(logo));

  const place = async (logo: Uint8Array, withPill: boolean) => {
    const fitted = await fittedLogo(logo, width, height);
    const rect = cornerRect(calmest.corner, { width, height }, fitted);
    const layers: OverlayOptions[] = [];
    if (withPill) {
      const maxPadX = Math.min(rect.x, width - (rect.x + fitted.width));
      const maxPadY = Math.min(rect.y, height - (rect.y + fitted.height));
      const maxPad = Math.max(0, Math.min(maxPadX, maxPadY));
      const pad = Math.min(
        maxPad,
        Math.max(4, Math.round(fitted.height * 0.45)),
      );
      const pill =
        (await inkBrightness(fitted.data)) > 0.5 ? DARK_PILL : LIGHT_PILL;
      const pillWidth = Math.min(width, fitted.width + pad * 2);
      const pillHeight = Math.min(height, fitted.height + pad * 2);
      layers.push({
        input: Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${pillWidth}" height="${pillHeight}"><rect width="100%" height="100%" rx="${pillHeight / 2}" fill="rgb(${pill.r},${pill.g},${pill.b})" fill-opacity="${pill.alpha}"/></svg>`,
        ),
        left: Math.max(0, Math.min(width - pillWidth, rect.x - pad)),
        top: Math.max(0, Math.min(height - pillHeight, rect.y - pad)),
      });
    }
    layers.push({ input: fitted.data, left: rect.x, top: rect.y });
    const png = await sharp(poster).composite(layers).png().toBuffer();
    return { png, logoRect: rect };
  };

  for (const logo of candidates) {
    const placed = await place(logo, false);
    if (
      (await logoContrastRatio(placed.png, placed.logoRect)) >=
      LOGO_MIN_CONTRAST
    ) {
      return placed;
    }
  }
  return await place(candidates[0]!, true);
}
