import { setTimeout as sleep } from "node:timers/promises";
import { generateImage } from "ai";
import sharp, { type OverlayOptions } from "sharp";
import { getEnv } from "@/config/env";
import { aiGateway, aiGatewayApiKey } from "@/lib/ai-gateway-purpose";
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
  fetchQueueResult,
  fetchQueueStatus,
  submitToQueue,
  uploadReference,
} from "@/lib/image-studio/fal-client";
import type { ImageModel } from "@/lib/image-studio/image-model";
import {
  type CreativeBudgetLedger,
  gatewayRefusedRequest,
  readGatewayCostUsd,
} from "@/services/cmo-creative-harness.service";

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
    // The asked shape itself: 2:3 cut down to 4:5 took the headline's top line.
    const side = (scale: number) => Math.round((1024 * scale) / 16) * 16;
    return ratio >= 1 ? `${side(ratio)}x1024` : `1024x${side(1 / ratio)}`;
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

const FAL_STUDIO_MODELS: Readonly<Record<StudioHarnessModel, string | null>> = {
  "mai-image-2-7": "mai-image-2-7",
  "gpt-image-2-6-flare": "gpt-image-2-6",
  "recraft-v4-1-pro": "recraft-v4-1-pro-text-to-image",
  "ideogram-v3": "ideogram-v3",
  "nano-banana-2-1": "nano-banana-2-1",
  "seedream-5-pro": "seedream-5-pro",
  "gemini-pro": "gemini-pro",
  "flux-3-1-image": null,
};

function falStudioModel(model: StudioHarnessModel): ImageModel | null {
  const id = FAL_STUDIO_MODELS[model];
  if (!id) return null;
  try {
    return imageModel(id);
  } catch {
    return null;
  }
}

function supportsFrame(row: ImageModel, aspectRatio?: string): boolean {
  return (
    row.resolutions.includes(RESOLUTION) &&
    (!row.outputFormats.length || row.outputFormats.includes("png")) &&
    (!aspectRatio || row.aspectRatios.includes(aspectRatio))
  );
}

export function availableStudioHarnessModels(
  aspectRatio?: string,
): StudioHarnessModel[] {
  const gatewayKey = aiGatewayApiKey("cmo");
  const falKey = getEnv().FAL_KEY;
  return STUDIO_HARNESS_MODELS.filter((model) => {
    if (gatewayKey && GATEWAY_STUDIO_MODELS[model]) return true;
    const row = falKey && falStudioModel(model);
    return Boolean(row && supportsFrame(row, aspectRatio));
  });
}

export function studioUsesStylePixels(
  model: StudioHarnessModel,
  aspectRatio?: string,
  referenceCount = 1,
): boolean {
  const row = falStudioModel(model);
  return Boolean(
    !GATEWAY_STUDIO_MODELS[model] &&
      row?.editEndpoint &&
      row.maxReferences >= referenceCount &&
      supportsFrame(row, aspectRatio),
  );
}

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

function falStudioCostUsd(model: StudioHarnessModel, row: ImageModel): number {
  const { price } = row;
  const listed =
    price.perImageUsd?.[RESOLUTION] ??
    (price.unit === "images" ? price.unitPriceUsd : 0);
  return Math.max(STUDIO_HARNESS_COST_USD[model], listed);
}

export function studioHarnessCostUsd(
  model: StudioHarnessModel,
  needsEditor = false,
): number {
  const estimate = STUDIO_HARNESS_COST_USD[model];
  if (!needsEditor && GATEWAY_STUDIO_MODELS[model] && aiGatewayApiKey("cmo")) {
    return estimate;
  }
  const row = falStudioModel(model);
  return row ? falStudioCostUsd(model, row) : estimate;
}

/** A Studio image that did not arrive. */
export class StudioHarnessImageError extends Error {
  constructor(
    message: string,
    /** False only when the provider refused the request before queueing it. */
    readonly mayHaveCharged: boolean,
    readonly model?: StudioHarnessModel,
    readonly costUsd: number | undefined = mayHaveCharged ? undefined : 0,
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
  purpose?: "style" | "subject";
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

export function studioHoldUsdFor(
  model: StudioHarnessModel,
  hasRefs: boolean,
): number {
  return hasRefs
    ? Math.max(
        studioHarnessCostUsd(model, true),
        studioHarnessCostUsd("nano-banana-2-1"),
      )
    : studioHarnessCostUsd(model);
}

/** One Content Studio image, held and settled at its exact price. */
export async function generateBudgetedStudioImage(
  ledger: CreativeBudgetLedger,
  step: number,
  generate: typeof generateStudioHarnessImage,
  request: StudioHarnessImageRequest,
): Promise<StudioHarnessImage> {
  request.abortSignal?.throwIfAborted();
  const hasRefs = Boolean(request.referenceImages?.length);
  const hold = ledger.reserve(
    step,
    `studio/${request.model}`,
    studioHoldUsdFor(request.model, hasRefs),
  );
  const started = performance.now();
  const settle = (usd: number, model = request.model) =>
    ledger.settleUsd(
      { ...hold, kind: `studio/${model}` },
      usd,
      Math.round(performance.now() - started),
    );
  try {
    const image = await generate(request);
    settle(image.costUsd, image.model);
    return image;
  } catch (error) {
    const failure = error instanceof StudioHarnessImageError ? error : null;
    const costUsd =
      failure?.costUsd ??
      (failure?.model
        ? studioHarnessCostUsd(failure.model, hasRefs)
        : hold.holdUsd);
    settle(costUsd, failure?.model);
    throw error;
  }
}

async function decodeStudioImage(
  bytes: Uint8Array,
  model: StudioHarnessModel,
  costUsd: number,
): Promise<StudioHarnessImage> {
  const { data, info } = await sharp(bytes)
    .png()
    .toBuffer({ resolveWithObject: true });
  return { png: data, width: info.width, height: info.height, costUsd, model };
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
  if (signal.aborted) {
    throw new StudioHarnessImageError(
      "Content Studio image was cancelled before submission.",
      false,
      model,
    );
  }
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
    const clientRefused = gatewayRefusedRequest(error);
    throw new StudioHarnessImageError(
      error instanceof Error
        ? `Content Studio gateway image failed: ${error.message}`
        : "Content Studio gateway image failed.",
      !clientRefused,
      model,
      clientRefused ? 0 : STUDIO_HARNESS_COST_USD[model],
    );
  }
  const costUsd =
    readGatewayCostUsd(response.providerMetadata) ??
    STUDIO_HARNESS_COST_USD[model];
  try {
    return await decodeStudioImage(response.image.uint8Array, model, costUsd);
  } catch (error) {
    throw new StudioHarnessImageError(
      error instanceof Error
        ? `Content Studio gateway image decode failed: ${error.message}`
        : "Content Studio gateway image decode failed.",
      true,
      model,
      costUsd,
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
  const hasGatewayKey = Boolean(aiGatewayApiKey("cmo"));
  const hasFalKey = Boolean(getEnv().FAL_KEY);
  if (!hasGatewayKey && !hasFalKey) {
    throw new StudioHarnessImageError(
      "No image provider API key is configured.",
      false,
      model,
    );
  }
  const refs = (request.referenceImages ?? []).filter(
    (ref) =>
      ref.purpose !== "style" ||
      (hasFalKey && studioUsesStylePixels(model, request.aspectRatio)),
  );
  const hasRefs = refs.length > 0;
  if (hasRefs && !hasFalKey) {
    throw new StudioHarnessImageError(
      "A subject reference needs a configured image editor.",
      false,
      model,
    );
  }
  const gatewayModelId = GATEWAY_STUDIO_MODELS[model];
  if (gatewayModelId && hasGatewayKey && !hasRefs) {
    return await generateViaGateway(model, gatewayModelId, request);
  }

  if (!hasFalKey && hasGatewayKey) {
    return await generateViaGateway(
      GATEWAY_FALLBACK_MODEL,
      GATEWAY_STUDIO_MODELS[GATEWAY_FALLBACK_MODEL]!,
      request,
    );
  }

  const requested = falStudioModel(model);
  // Resolve an edit-capable Content Studio model; fall back to nano-banana-2-1
  // (google/nano-banana-2.1/edit) when a model has no edit endpoint or rejects
  // the requested aspect ratio (e.g. mai-image-2-7/edit on 16:9).
  const needsFallback =
    refs.some((ref) => ref.purpose !== "style") &&
    (!requested?.editEndpoint ||
      !supportsFrame(requested, request.aspectRatio) ||
      requested.maxReferences < Math.min(3, refs.length));
  const effectiveModel = needsFallback ? "nano-banana-2-1" : model;
  const row = needsFallback ? falStudioModel(effectiveModel) : requested;
  const endpoint = hasRefs ? row?.editEndpoint : row?.generateEndpoint;
  if (!row || !endpoint) {
    throw new StudioHarnessImageError(
      `Content Studio model ${effectiveModel} is unavailable on fal.`,
      false,
      effectiveModel,
    );
  }
  const costUsd = falStudioCostUsd(effectiveModel, row);
  const failure = (message: string, mayHaveCharged = true) =>
    new StudioHarnessImageError(
      message,
      mayHaveCharged,
      effectiveModel,
      mayHaveCharged ? costUsd : 0,
    );
  let falInput: Record<string, unknown>;
  try {
    const imageUrls: string[] = [];
    for (const [index, ref] of refs.slice(0, 3).entries()) {
      abortSignal?.throwIfAborted();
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
        fileName: ref.fileName ?? `ref-${index + 1}.jpg`,
      });
      imageUrls.push(url);
    }
    falInput = buildFalInput(
      {
        prompt: request.prompt,
        aspectRatio: request.aspectRatio,
        resolution: RESOLUTION,
        outputFormat: "png",
        seed: null,
        imageUrls,
      },
      endpoint,
    );
    abortSignal?.throwIfAborted();
  } catch (error) {
    throw failure(
      error instanceof Error
        ? `Content Studio could not prepare ${effectiveModel}: ${error.message}`
        : `Content Studio could not prepare ${effectiveModel}.`,
      false,
    );
  }
  try {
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
      throw failure(
        `Content Studio did not accept the image: ${submitted.message}`,
        submitted.kind === "uncertain",
      );
    }
    const url = await waitForStudioImage(
      endpoint,
      submitted.requestId,
      request,
    );
    const { bytes } = await downloadMedia(url, MAX_IMAGE_BYTES);
    return await decodeStudioImage(bytes, effectiveModel, costUsd);
  } catch (error) {
    if (error instanceof StudioHarnessImageError) throw error;
    throw failure(
      error instanceof Error
        ? `Content Studio image failed: ${error.message}`
        : "Content Studio image failed.",
    );
  }
}

async function waitForStudioImage(
  endpoint: string,
  requestId: string,
  request: StudioHarnessImageRequest,
): Promise<string> {
  const { abortSignal } = request;
  const abandon = async (message: string): Promise<never> => {
    await cancelQueued({ model: endpoint, requestId });
    throw new Error(message);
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
      throw new Error(
        status.kind === "error" ? status.message : "the request was not found",
      );
    }
    if (status.kind === "completed") {
      const result = await fetchQueueResult({ model: endpoint, requestId });
      if (result.kind === "error") {
        throw new Error(result.message);
      }
      if (result.kind === "media") {
        const mediaUrl = result.media[0]?.url;
        if (!mediaUrl) {
          throw new Error("Content Studio returned an empty media list.");
        }
        return mediaUrl;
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
