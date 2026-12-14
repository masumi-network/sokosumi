import { getEnv } from "@/config/env";
import {
  imageModel,
  imageModelForEndpoint,
  resolveImageSettings,
} from "./catalog";
import { RECRAFT_VECTOR_ENDPOINT } from "./catalog-overrides";
import { imageDimensions } from "./image-model";
import { studioRgbColors } from "./palette";

/**
 * The fal queue protocol, and nothing else.
 *
 * Everything here is transport. No database, no authorization, no policy — so
 * the service above can be read as "what we do about what fal said" without
 * also holding the shape of fal's API in mind.
 *
 * Reference: https://fal.ai/docs/model-endpoints/queue
 */

const QUEUE_ORIGIN = "https://queue.fal.run";
const STORAGE_INITIATE_URL =
  "https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3";

const SUBMIT_TIMEOUT_MS = 20_000;
const STATUS_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const LARGE_MEDIA_DOWNLOAD_THRESHOLD_BYTES = 64 * 1024 * 1024;
const LARGE_MEDIA_DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * What we learned from trying to submit.
 *
 * The three cases are not three flavours of failure — they are three different
 * facts about whether money may have been spent, and the caller must treat
 * them differently. `uncertain` is the one that matters: it means a retry could
 * buy a second image.
 */
export type FalSubmitOutcome =
  | { kind: "queued"; requestId: string }
  /** fal answered and refused. Nothing was enqueued; retrying is free. */
  | { kind: "rejected"; status: number; message: string }
  /** No usable answer. The request may or may not be in the queue. */
  | { kind: "uncertain"; message: string };

/**
 * What a status read found.
 *
 * `unreachable` is deliberately distinct from `error`. `error` means fal
 * answered and told us something about the request; `unreachable` means we
 * never got an answer, which says nothing about the job. Collapsing the two
 * turned a momentary network blip into a permanently abandoned paid request.
 */
export type FalStatus =
  | { kind: "in_queue"; queuePosition: number | null }
  | { kind: "in_progress" }
  | { kind: "completed" }
  | { kind: "not_found" }
  | { kind: "error"; message: string }
  | { kind: "unreachable"; message: string };

export interface FalMedia {
  url: string;
  width: number | null;
  height: number | null;
  contentType: string | null;
}

export interface FalGenerationInput {
  prompt: string;
  brandColors?: string[];
  aspectRatio: string;
  resolution: string;
  outputFormat: string;
  seed: number | null;
  /** Provider-hosted URLs only. Never one of our own asset URLs. */
  imageUrls: string[];
  /**
   * Hosted mask for an inpaint endpoint. Same dimensions as the first
   * `imageUrls` entry. Required when submitting to {@link ImageModel.inpaintEndpoint}.
   */
  maskUrl?: string | null;
  /** Remix `strength` of the input image. fal's Ideogram v3 default is 0.8. */
  strength?: number | null;
}

function requireKey(): string {
  const key = getEnv().FAL_KEY;
  if (!key) throw new Error("FAL_KEY is not configured");
  return key;
}

function authHeaders(): Record<string, string> {
  return {
    authorization: `Key ${requireKey()}`,
    "content-type": "application/json",
  };
}

/**
 * The endpoint a job of this kind goes to.
 *
 * Throws for an EDIT against a model fal lists no `/edit` variant for. That is
 * the whole reason `editEndpoint` is nullable: such a model generates and cannot
 * refine, and the alternative — falling back to the generate endpoint — silently
 * drops the references and hands the person an unrelated fresh image while
 * charging them for a refinement.
 */
export function falModelForKind(
  kind: "GENERATE" | "EDIT",
  modelId?: string,
): string {
  const model = imageModel(modelId);
  if (kind === "GENERATE") return model.generateEndpoint;
  if (!model.editEndpoint) {
    throw new Error(
      `${model.label} cannot refine an existing image: fal lists no edit endpoint for it.`,
    );
  }
  return model.editEndpoint;
}

/**
 * fal's documented default for Ideogram v3 remix: higher keeps more of the
 * input image. Studio Refine uses this value so a general edit does not
 * redraw the scene.
 *
 * https://fal.ai/models/fal-ai/ideogram/v3/remix/api
 */
export const IDEOGRAM_REMIX_STRENGTH = 0.8;

/**
 * The Ideogram inpaint endpoint used to letter a headline onto a delivered
 * scene. Distinct from {@link falModelForKind}(EDIT), which is Studio Refine
 * and for Ideogram v3 is `/remix`.
 */
export function falModelForLettering(modelId = "ideogram-v3"): string {
  const model = imageModel(modelId);
  if (model.inpaintEndpoint) return model.inpaintEndpoint;
  if (model.editEndpoint) return model.editEndpoint;
  throw new Error(
    `${model.label} cannot letter a headline onto an existing image: fal lists no inpaint or edit endpoint for it.`,
  );
}

function isRefineEndpoint(
  endpoint: string,
  model: ReturnType<typeof imageModelForEndpoint>,
): boolean {
  return (
    endpoint === model.editEndpoint ||
    (model.inpaintEndpoint != null && endpoint === model.inpaintEndpoint)
  );
}

/** Recraft V3's schema caps prompts at 1000 characters, including brand context. */
function fitRecraftV3Prompt(prompt: string): string {
  const maxChars = 1000;
  const characters = Array.from(prompt);
  if (characters.length <= maxChars) return prompt;

  const separator = "\n\nBrief:\n";
  const briefIndex = prompt.startsWith("Follow this project's brand.\n\n")
    ? prompt.lastIndexOf(separator)
    : -1;
  const brief =
    briefIndex < 0 ? prompt : prompt.slice(briefIndex + separator.length);
  const briefCharacters = Array.from(brief);
  if (briefIndex < 0 || briefCharacters.length >= maxChars) {
    return briefCharacters.slice(0, maxChars).join("");
  }
  const brandBudget = maxChars - separator.length - briefCharacters.length;
  if (brandBudget <= 0) return brief;
  return `${Array.from(prompt.slice(0, briefIndex)).slice(0, brandBudget).join("")}${separator}${brief}`;
}

/**
 * The id the queue's per-request routes are mounted under.
 *
 * A model id is `owner/app`; anything after that is a sub-path selecting a
 * variant, such as `/edit`. Submission goes to the full path, but status,
 * result and cancel live under `owner/app` only — asking for them under the
 * sub-path answers 405. fal's own submit response says the same thing in its
 * `status_url`, which always drops the variant.
 *
 * Verified against the live queue on 2026-09-25: polling
 * `…/gemini-3.1-flash-image-preview/edit/requests/{id}/status` returns 405,
 * while `…/gemini-3.1-flash-image-preview/requests/{id}/status` returns the
 * request. Getting this wrong makes every refinement look like a failure.
 */
export function queueRequestModel(model: string): string {
  const segments = model.split("/");
  return segments.length > 2 ? segments.slice(0, 2).join("/") : model;
}

/** The output frame shared by the submission payload and the offline cost meter. */
export function falImageFrame(
  model: ReturnType<typeof imageModel>,
  endpoint: string,
  input: Pick<FalGenerationInput, "aspectRatio" | "resolution">,
): {
  image_size?: { width: number; height: number };
  aspect_ratio?: string;
  resolution?: string;
} {
  // fal-ai/ideogram/v3/edit has no image_size: the output is the input size.
  // Sending one is a 422. Remix and the generate endpoint do take it.
  if (model.inpaintEndpoint === endpoint) return {};
  if (model.dimensionMode === "image-size") {
    return { image_size: imageDimensions(input.aspectRatio, input.resolution) };
  }
  return {
    aspect_ratio: input.aspectRatio,
    ...(model.providerFields.includes("resolution") && {
      resolution: input.resolution,
    }),
  };
}

/**
 * The provider payload for one generation.
 *
 * Only fields the endpoint's own fal schema declares are sent. That is not
 * caution, it is the difference between a generation and a 422: `num_images` and
 * `limit_generations` are Gemini's fields, not the catalog's, and the studio now
 * offers a hundred and fifty models that have never heard of them.
 */
export function buildFalInput(
  input: FalGenerationInput,
  endpoint = falModelForKind(input.imageUrls.length ? "EDIT" : "GENERATE"),
): Record<string, unknown> {
  const model = imageModelForEndpoint(endpoint);
  resolveImageSettings(model.id, input, input.imageUrls.length);
  if (input.imageUrls.length > 0 !== isRefineEndpoint(endpoint, model)) {
    throw new Error("Reference images require the model edit endpoint.");
  }
  const accepts = (field: (typeof model.providerFields)[number]): boolean =>
    model.providerFields.includes(field);
  const inpaint = model.inpaintEndpoint === endpoint;

  const body: Record<string, unknown> = {
    prompt:
      endpoint === "fal-ai/recraft/v3/text-to-image"
        ? fitRecraftV3Prompt(input.prompt)
        : endpoint === RECRAFT_VECTOR_ENDPOINT
          ? Array.from(input.prompt).slice(0, 10_000).join("")
          : input.prompt,
  };
  if (endpoint === RECRAFT_VECTOR_ENDPOINT && input.brandColors) {
    const colors = studioRgbColors(input.brandColors);
    if (colors.length) body.colors = colors;
  }
  if (accepts("output_format")) body.output_format = input.outputFormat;
  Object.assign(body, falImageFrame(model, endpoint, input));
  // One image per job, because one job is one charge. A model that cannot be
  // told this returns whatever its own default is, and settlement keeps the
  // first image either way.
  if (accepts("num_images")) body.num_images = 1;
  if (accepts("limit_generations")) body.limit_generations = true;
  if (input.seed !== null && accepts("seed")) body.seed = input.seed;
  applyReferenceFields(body, {
    endpoint,
    model,
    accepts,
    inpaint,
    input,
  });
  return body;
}

/**
 * Attach the reference the endpoint's own schema actually names.
 *
 * Most studio models take `image_urls` on `/edit`. Ideogram v3 does not:
 * `/remix` (Studio Refine) requires singular `image_url` and takes `strength`;
 * `/edit` (lettering) requires `image_url` plus `mask_url`. Sending
 * `image_urls` instead is how a Refine or lettering job comes back as a
 * provider_error without a charge — fal refuses the request as invalid.
 */
function applyReferenceFields(
  body: Record<string, unknown>,
  options: {
    endpoint: string;
    model: ReturnType<typeof imageModelForEndpoint>;
    accepts: (
      field: "image_urls" | "image_url" | "mask_url" | "strength",
    ) => boolean;
    inpaint: boolean;
    input: FalGenerationInput;
  },
): void {
  const { endpoint, model, accepts, inpaint, input } = options;
  if (input.imageUrls.length === 0) return;

  if (inpaint) {
    if (!input.maskUrl) {
      throw new Error(
        "Ideogram lettering needs a mask of the same size as the backdrop.",
      );
    }
    body.image_url = input.imageUrls[0];
    body.mask_url = input.maskUrl;
    // MagicPrompt would rewrite a tight "add only this headline" brief.
    body.enable_prompt_expansion = false;
    return;
  }

  const usesSingularImage =
    endpoint === model.editEndpoint &&
    (accepts("image_url") || endpoint.endsWith("/remix"));
  if (usesSingularImage) {
    body.image_url = input.imageUrls[0];
    if (accepts("strength")) {
      body.strength = input.strength ?? IDEOGRAM_REMIX_STRENGTH;
    }
    // Further images are style references, not the base frame.
    if (accepts("image_urls") && input.imageUrls.length > 1) {
      body.image_urls = input.imageUrls.slice(1);
    }
    return;
  }

  // Only the refine endpoint accepts this field. Sending it to the base
  // endpoint would be silently ignored, which is exactly how a refinement
  // turns into an unrelated fresh image, so the caller picks the endpoint from
  // the same fact that fills this array.
  body.image_urls = input.imageUrls;
}

/**
 * Submit one request to the queue.
 *
 * `webhookUrl` is optional because it only works from a host fal can reach.
 * Without it the job settles through polling, which is what local development
 * and preview deployments actually do.
 */
export async function submitToQueue(options: {
  model: string;
  input: Record<string, unknown>;
  webhookUrl: string | null;
}): Promise<FalSubmitOutcome> {
  const url = new URL(`${QUEUE_ORIGIN}/${options.model}`);
  if (options.webhookUrl)
    url.searchParams.set("fal_webhook", options.webhookUrl);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        ...authHeaders(),
        // fal retries a failed runner up to 10 times on its own. That is fine
        // and is not a second charge; what we must not do is submit twice.
        "x-fal-request-timeout": "300",
      },
      body: JSON.stringify(options.input),
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
    });
  } catch (error) {
    // Timed out, aborted, DNS, socket reset. The request may be sitting in
    // fal's queue right now and we will never know from here.
    return {
      kind: "uncertain",
      message: error instanceof Error ? error.message : "submission failed",
    };
  }

  if (response.status >= 500) {
    // A gateway 5xx can mean "rejected before enqueue" or "enqueued, then the
    // response was lost". Both look identical from here, so it is uncertain.
    return {
      kind: "uncertain",
      message: `fal returned ${response.status}`,
    };
  }

  if (!response.ok) {
    return {
      kind: "rejected",
      status: response.status,
      message: await readErrorMessage(response),
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // 2xx with an unreadable body: fal almost certainly accepted it.
    return { kind: "uncertain", message: "fal returned an unreadable body" };
  }

  const requestId =
    typeof body === "object" && body !== null && "request_id" in body
      ? (body as { request_id?: unknown }).request_id
      : undefined;
  if (typeof requestId !== "string" || requestId.length === 0) {
    return { kind: "uncertain", message: "fal returned no request id" };
  }
  return { kind: "queued", requestId };
}

/** Bounded, quiet read of a provider error body. Never surfaces the key. */
async function readErrorMessage(response: Response): Promise<string> {
  try {
    const text = (await response.text()).slice(0, 500);
    return text.length > 0 ? text : `fal returned ${response.status}`;
  } catch {
    return `fal returned ${response.status}`;
  }
}

export async function fetchQueueStatus(options: {
  model: string;
  requestId: string;
}): Promise<FalStatus> {
  const url = `${QUEUE_ORIGIN}/${queueRequestModel(options.model)}/requests/${encodeURIComponent(options.requestId)}/status`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      kind: "unreachable",
      message: error instanceof Error ? error.message : "status read failed",
    };
  }
  if (response.status === 404) return { kind: "not_found" };
  // A gateway 5xx is fal's infrastructure, and a 429 is "ask again", not a
  // verdict on the request. Neither says the job failed.
  if (response.status >= 500 || response.status === 429) {
    return { kind: "unreachable", message: `fal returned ${response.status}` };
  }
  if (!response.ok) {
    return { kind: "error", message: await readErrorMessage(response) };
  }
  const body = (await response.json().catch(() => null)) as {
    status?: string;
    queue_position?: number;
  } | null;
  if (body === null) {
    return { kind: "unreachable", message: "fal returned an unreadable body" };
  }
  switch (body?.status) {
    case "IN_QUEUE":
      return {
        kind: "in_queue",
        queuePosition:
          typeof body.queue_position === "number" ? body.queue_position : null,
      };
    case "IN_PROGRESS":
      return { kind: "in_progress" };
    case "COMPLETED":
      return { kind: "completed" };
    default:
      // A status we do not recognise is not a verdict. Treating it as one
      // turned a provider adding a queue state into discarded paid work.
      return {
        kind: "unreachable",
        message: `fal returned an unrecognised status (${String(body?.status ?? "missing")})`,
      };
  }
}

/**
 * Read a completed request's payload.
 *
 * Returns `null` when the request is not finished, which the caller treats as
 * "keep waiting" rather than as a failure.
 */
export async function fetchQueueResult(options: {
  model: string;
  requestId: string;
}): Promise<
  | { kind: "media"; media: FalMedia[] }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "unreachable"; message: string }
> {
  const url = `${QUEUE_ORIGIN}/${queueRequestModel(options.model)}/requests/${encodeURIComponent(options.requestId)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      kind: "unreachable",
      message: error instanceof Error ? error.message : "result read failed",
    };
  }
  if (response.status === 202 || response.status === 404) {
    return { kind: "pending" };
  }
  if (response.status >= 500 || response.status === 429) {
    return { kind: "unreachable", message: `fal returned ${response.status}` };
  }
  if (!response.ok) {
    return { kind: "error", message: await readErrorMessage(response) };
  }
  const body = await response.json().catch(() => null);
  if (body === null) {
    return { kind: "unreachable", message: "fal returned an unreadable body" };
  }
  const media = parseMedia(body);
  if (media.length === 0) {
    return { kind: "error", message: "fal returned no image or video" };
  }
  return { kind: "media", media };
}

/**
 * Reads the produced media out of a payload without trusting its shape: an
 * image model's `images[]`, a video model's `video`, which is one file or,
 * for a cut-out, a list of them (colour, then alpha), or a music model's
 * `audio`.
 */
export function parseMedia(payload: unknown): FalMedia[] {
  if (typeof payload !== "object" || payload === null) return [];
  const {
    images: rawImages,
    video,
    audio,
  } = payload as {
    images?: unknown;
    video?: unknown;
    audio?: unknown;
  };
  const raw = Array.isArray(rawImages)
    ? rawImages
    : Array.isArray(video)
      ? video
      : video
        ? [video]
        : audio
          ? [audio]
          : [];
  const images: FalMedia[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const {
      url,
      width,
      height,
      content_type: contentType,
    } = entry as Record<string, unknown>;
    if (typeof url !== "string" || url.length === 0) continue;
    images.push({
      url,
      width: typeof width === "number" ? width : null,
      height: typeof height === "number" ? height : null,
      contentType: typeof contentType === "string" ? contentType : null,
    });
  }
  return images;
}

export async function cancelQueued(options: {
  model: string;
  requestId: string;
}): Promise<"accepted" | "already_finished" | "unknown"> {
  const url = `${QUEUE_ORIGIN}/${queueRequestModel(options.model)}/requests/${encodeURIComponent(options.requestId)}/cancel`;
  try {
    const response = await fetch(url, {
      method: "PUT",
      headers: authHeaders(),
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    if (response.status === 202) return "accepted";
    if (response.status === 400) return "already_finished";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Put reference bytes in fal's own storage and return the URL fal should read.
 *
 * This exists so a reference image never requires a publicly readable URL on
 * our side. Our originals stay in private storage; the provider gets its own
 * copy, on its own CDN, for as long as it keeps it.
 */
export async function uploadReference(options: {
  bytes: Uint8Array;
  contentType: string;
  fileName: string;
}): Promise<string> {
  // One more try after a pause: a cmo-v11 month starts fifteen pictures at
  // once, and 9 of 70 failed here on a local month (2026-11-21) while the
  // same references went through a moment later.
  try {
    return await uploadReferenceOnce(options);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, UPLOAD_RETRY_MS));
    return uploadReferenceOnce(options);
  }
}

const UPLOAD_RETRY_MS = 1_500;

async function uploadReferenceOnce(options: {
  bytes: Uint8Array;
  contentType: string;
  fileName: string;
}): Promise<string> {
  const initiate = await fetch(STORAGE_INITIATE_URL, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      content_type: options.contentType,
      file_name: options.fileName,
    }),
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  if (!initiate.ok) {
    throw new Error(`fal storage initiate failed (${initiate.status})`);
  }
  const body = (await initiate.json()) as {
    file_url?: unknown;
    upload_url?: unknown;
  };
  if (
    typeof body.file_url !== "string" ||
    typeof body.upload_url !== "string"
  ) {
    throw new Error("fal storage initiate returned an unusable response");
  }

  const upload = await fetch(body.upload_url, {
    method: "PUT",
    headers: { "content-type": options.contentType },
    // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
    body: options.bytes as unknown as BodyInit,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  if (!upload.ok) {
    throw new Error(`fal storage upload failed (${upload.status})`);
  }
  return body.file_url;
}

/**
 * Hosts whose media we will fetch.
 *
 * The URL being downloaded comes from a provider payload, so it is input, not
 * a constant. Without this list a compromised or spoofed payload could point
 * Core at an internal address and have it fetch and store the response —
 * server-side request forgery with a storage bucket attached. An allow-list is
 * checked after every redirect hop, so a permitted host cannot bounce us
 * somewhere else either.
 */
const ALLOWED_MEDIA_HOST_SUFFIXES = [".fal.media", ".fal.ai"] as const;

/** Bounded so a redirect loop cannot spin. */
const MAX_REDIRECTS = 3;

export function isAllowedMediaUrl(candidate: string): boolean {
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_MEDIA_HOST_SUFFIXES.some(
    (suffix) => host === suffix.slice(1) || host.endsWith(suffix),
  );
}

/**
 * The host served a file over the size limit. Asking again returns the same
 * file, so a settler treats this as a verdict, not an outage. Everything else
 * (a redirect fault, an empty answer, a 5xx) can heal and stays a plain error.
 */
export class MediaRefusedError extends Error {
  constructor(
    message: string,
    /** The size the host declared, when that was the refusal. */
    readonly declaredBytes?: number,
  ) {
    super(message);
  }
}

/**
 * Download a generated image or video.
 *
 * Redirects are followed by hand so every hop is re-checked against the
 * allow-list, and the body is read incrementally so the limit is enforced as
 * bytes arrive rather than after the whole response is already in memory. A
 * response that lies about `content-length` therefore cannot make Core buffer
 * an unbounded amount.
 */
export async function downloadMedia<T = never>(
  url: string,
  maxBytes: number,
  /** What to call the bytes when the host sends no content type. */
  fallbackContentType = "image/png",
  streamMedia?: (
    body: ReadableStream<Uint8Array>,
    contentType: string,
  ) => Promise<T> | undefined,
): Promise<{ bytes: Uint8Array; contentType: string } | T> {
  let current = url;
  for (let hop = 0; ; hop += 1) {
    if (!isAllowedMediaUrl(current)) {
      throw new Error("image URL is not an allowed provider host");
    }
    const downloadTimeoutMs =
      maxBytes > LARGE_MEDIA_DOWNLOAD_THRESHOLD_BYTES
        ? LARGE_MEDIA_DOWNLOAD_TIMEOUT_MS
        : DOWNLOAD_TIMEOUT_MS;
    const response = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(downloadTimeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      if (hop >= MAX_REDIRECTS) throw new Error("too many redirects");
      const location = response.headers.get("location");
      if (!location) throw new Error("redirect without a location");
      // Resolve relative redirects against the hop we are on, then re-check.
      current = new URL(location, current).toString();
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`image download failed (${response.status})`);
    }

    const declared = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new MediaRefusedError(
        `image is larger than ${maxBytes} bytes`,
        declared,
      );
    }
    if (!response.body) throw new Error("image response had no body");

    const contentType =
      response.headers.get("content-type") ?? fallbackContentType;
    let total = 0;
    const reader = response.body.getReader();
    async function readChunk() {
      const { done, value } = await reader.read();
      if (done) return;
      total += value.byteLength;
      // Enforced per chunk: `content-length` is a claim, the body is the
      // fact, and waiting for the end to find out is the whole problem.
      if (total > maxBytes) {
        throw new MediaRefusedError(`image is larger than ${maxBytes} bytes`);
      }
      return value;
    }

    const chunks: Uint8Array[] = [];
    try {
      if (streamMedia) {
        let downloadError: unknown;
        const body = new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              try {
                const chunk = await readChunk();
                if (chunk) controller.enqueue(chunk);
                else controller.close();
              } catch (error) {
                downloadError = error;
                throw error;
              }
            },
            cancel: (reason) => reader.cancel(reason),
          },
          { highWaterMark: 0 },
        );
        try {
          const stored = streamMedia(body, contentType);
          if (stored) return await stored;
        } catch (error) {
          // The upload can wrap a rejection from the download in its own error.
          throw downloadError ?? error;
        }
      }
      for (;;) {
        const chunk = await readChunk();
        if (!chunk) break;
        chunks.push(chunk);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes, contentType };
  }
}
