import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import {
  Prisma,
  type ProjectImageJob,
  ProjectImageJobKind,
  ProjectImageJobStatus,
  ProjectImageMediaType,
} from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import {
  CORE_API_ERROR_KINDS,
  convertCentsToCredits,
  convertCreditsToCents,
  createImageDimensionReader,
  DEFAULT_VIDEO_SHAPE,
  enrichStudioAdBrief,
  readImageDimensionsFromBytes,
  SHORT_VIDEO_MAX_PICTURES,
  SHORT_VIDEO_TEXT_FORMATS,
  type ShortVideoFormat,
  type StudioImageIntent,
  sniffImageMimeFromBytes,
  studioAdVariationIndex,
  studioHeadlineArea,
  studioImageIntentSchema,
  TALKING_VIDEO_PRICE,
  talkingVideoQuotedSeconds,
  usdToCreditsRoundedUp,
  VIDEO_SHAPE_FRAMES,
  type VideoShape,
  videoRecipeFor,
  videoShapesFor,
  withStudioAdCta,
} from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import { HTTPException } from "hono/http-exception";
import pLimit from "p-limit";
import type { z } from "zod";
import { LIMITS } from "@/config/constants";
import { getBetterAuthPublicBaseUrl, getEnv } from "@/config/env";
import { projectBrandName } from "@/helpers/cmo-project-name";
import { DriveFileDownloadError } from "@/helpers/drive-file-download";
import {
  badRequest,
  conflict,
  notFound,
  serviceUnavailable,
  tooManyRequests,
  unprocessableEntity,
} from "@/helpers/error";
import {
  isPrismaRecordNotFoundError,
  requireWrittenRow,
} from "@/helpers/prisma";
import { jsonInput } from "@/helpers/prisma-json";
import {
  createTaskEventTransaction,
  isInsufficientBalanceError,
} from "@/helpers/task-credits";
import { resolveShortVideoReference } from "@/lib/cmo-video-format/resolve";
import { getBalance } from "@/lib/credits/balance";
import { DATA_ROOM_PEOPLE_KINDS } from "@/lib/data-room-visibility";
import { createNetworkScope, type MainnetScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { driveHead, driveReadUrl } from "@/lib/drive-blob";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import {
  BENCHMARK_PAID_MEDIA_REFUSAL,
  EVAL_STUB_REQUEST_PREFIX,
  EVAL_STUB_SOURCE,
  isEvalStubRequest,
  isEvalStubSource,
  stubImage,
  stubVector,
  stubVideo,
} from "@/lib/evals/media-stub";
import {
  createCoreLogger,
  emitCoreWarning,
  recordCoreError,
  recordCoreWarning,
  runAsBackgroundWork,
} from "@/lib/evlog";
import { failOpen } from "@/lib/fail-open";
import type { FileActor } from "@/lib/files/actor";
import {
  DecodeBusy,
  decodeImage,
  enterShortVideoRun,
  runBefore,
  tryTakeHeavySlot,
} from "@/lib/heavy-work";
import {
  type ProjectAccess,
  requireProjectAccess,
  requireProjectAccessForUser,
} from "@/lib/image-studio/access";
import { judgeAdImage } from "@/lib/image-studio/ad-eval-judge";
import {
  readStudioBlobToken,
  requireStudioBlobToken,
  studioDelete,
  studioGet,
  studioPut,
  studioRename,
} from "@/lib/image-studio/blob-store";
import { flattenSurfaceColor } from "@/lib/image-studio/brand-overlay";
import { imageModel, resolveImageSettings } from "@/lib/image-studio/catalog";
import { RECRAFT_VECTOR_ENDPOINT } from "@/lib/image-studio/catalog-overrides";
import {
  advanceFilm,
  briefSchema,
  type CommercialBrief,
  commercialEdit,
  commercialShots,
  creditsPerCommercialVideo,
  FILM_FPS,
  type Film,
  fallbackFailedShotToGateway,
  filmCredits,
  filmSchema,
  maxCommercialRetakes,
  nextTake,
  retryFailedShot,
  type Story,
  withStandIns,
} from "@/lib/image-studio/commercial-board";
import type { CommercialRenderStage } from "@/lib/image-studio/commercial-edit";
import {
  CREATIVE_SAFE_ASSET_NAME,
  withCreativeRenderer,
} from "@/lib/image-studio/creative-harness-renderer";
import {
  HARNESS_OUTAGE_REASON,
  type ImageJobFailureReason,
  imageJobFailureMessage,
} from "@/lib/image-studio/failure-reason";
import {
  buildFalInput,
  cancelQueued,
  downloadMedia,
  type FalMedia,
  falModelForKind,
  falModelForLettering,
  fetchQueueResult,
  fetchQueueStatus,
  MediaRefusedError,
  submitToQueue,
  uploadReference,
} from "@/lib/image-studio/fal-client";
import { renderHeadlineMask } from "@/lib/image-studio/headline-mask";
import { creditsPerImage } from "@/lib/image-studio/image-model";
import {
  judgePreview,
  judgeReferenceSheet,
} from "@/lib/image-studio/judge-preview";
import {
  clearLaunchStore,
  LAUNCH_GIVE_UP_MS,
  LAUNCH_NEVER_REACHED,
  LAUNCH_VOICE_NAME,
  type LaunchOutcome,
  type LaunchPlan,
  type LaunchState,
  type LaunchStore,
  launchBrief,
  launchFilmApplies,
  launchSectionSpans,
  newLaunchState,
  noLaunchSpend,
  readLaunchOutcome,
  readLaunchState,
  saveLaunchState,
} from "@/lib/image-studio/launch-film";
import { filmMusicInput } from "@/lib/image-studio/launch-film-music";
import {
  LAUNCH_SCORE_ENDPOINT,
  type LaunchMusic,
  launchMusicSchema,
  launchScoreRequest,
} from "@/lib/image-studio/launch-film-score";
import {
  composeStudioProductCutout,
  isFlatStudioCutout,
  validateStudioProductCutout,
} from "@/lib/image-studio/product-cutout";
import { rasterizeStudioSvg } from "@/lib/image-studio/rasterize-svg";
import { requireStudioReferenceFiles } from "@/lib/image-studio/reference-files";
import {
  applyStudioBrandPrompt,
  buildStudioLetteringPrompt,
  isApprovedStudioHeadline,
  loadStudioBrand,
  readStudioBrandKit,
  requireApprovedStudioHeadline,
  STUDIO_PROMPT_ASSEMBLY_VERSION,
  studioBrandPromptBlock,
} from "@/lib/image-studio/studio-brand";
import {
  remakeDirection,
  resolveStudioIntent,
  type StudioQaState,
  scenePrompt,
  selectStudioImage,
  studioSceneDirection,
} from "@/lib/image-studio/studio-self-qa";
import {
  buildTalkingVideoBrollInput,
  buildTalkingVideoCaptionInput,
  buildTalkingVideoCutoutInput,
  buildTalkingVideoInput,
  buildTalkingVideoMusicInput,
  creditsPerShortVideo,
  creditsPerTalkingVideo,
  DEFAULT_TALKING_VIDEO_VOICE,
  findTalkingVideoPresenter,
  fitVideoPicture,
  frameTalkingVideoPresenter,
  keepVideoPicture,
  posesAsCustomerTestimonial,
  readTalkingVideoSettings,
  resolveTalkingVideoVoice,
  TALKING_VIDEO_BROLL_ENDPOINT,
  TALKING_VIDEO_CAPTION_ENDPOINT,
  TALKING_VIDEO_CUTOUT_ENDPOINT,
  TALKING_VIDEO_MUSIC_ENDPOINT,
  TALKING_VIDEO_RESOLUTION,
  TALKING_VIDEO_TESTIMONIAL_MESSAGE,
  type TalkingVideoModel,
  type TalkingVideoSettings,
  talkingVideoModel,
  talkingVideoModelForEndpoint,
  VIDEO_REVIEW_FAILED,
} from "@/lib/image-studio/talking-video";
import {
  captureTalkingVideoSitePage,
  loadTalkingVideoEndCard,
  siteAddress,
} from "@/lib/image-studio/talking-video-brand";
import {
  editShortVideo,
  editTalkingVideo,
  plannedBroll,
  readingTimings,
  reviewPresenterFallback,
  type SpokenWord,
  talkingVideoCaptionAccent,
  VideoReviewError,
} from "@/lib/image-studio/talking-video-edit";
import type { ReviewMaster } from "@/lib/image-studio/talking-video-review";
import { timeSpokenWords } from "@/lib/image-studio/talking-video-words";
import {
  findVideoModelForEndpoint,
  videoModel,
} from "@/lib/image-studio/video-catalog";
import {
  generateGatewayVideoClip,
  isGatewayVideoFallbackAvailable,
} from "@/lib/image-studio/video-gateway-fallback";
import {
  buildFalVideoInput,
  creditsPerVideo,
  defaultVideoSettings,
  type VideoModel,
  type VideoSettings,
  validateVideoSettings,
} from "@/lib/image-studio/video-model";
import { directVoiceover } from "@/lib/image-studio/voiceover-story";
import { layoutBlockMap } from "@/lib/reference-library/layout";
import {
  classifyFromErrorChain,
  messageSafeErrorFields,
  safeCauseErrorNames,
  safeErrorCode,
  safeErrorName,
} from "@/lib/safe-error-fields";
import {
  BrowserBusy,
  type CaptureMiss,
  SiteShotUnavailable,
  turnedAway,
  withBrowser,
} from "@/lib/site-capture";
import { requireDailyCreditsForMedia } from "@/lib/soko-bot/daily-credit-cap";
import { speakVoiceover } from "@/lib/soko-bot/voiceover";
import { isDiskFull } from "@/lib/temp-space";
import {
  type ImageStudioRoute,
  readImageStudioRoute,
  readStudioRouterArm,
  type StudioRouterArm,
} from "@/schemas/image-studio-route.schema";
import type { StudioProductIdentity } from "@/schemas/studio-product.schema";
import { enqueueAdEval } from "@/services/ad-eval.service";
import {
  attachBrandCastPoseAssets,
  ensureBrandCastForProject,
  loadBrandCastForProject,
  pickBrandCastCharacter,
} from "@/services/cmo-brand-cast-store.service";
import {
  listCmoBrandPictures,
  videoFallbackPictureIds,
} from "@/services/cmo-brand-media.service";
import {
  CMO_COMMERCIAL_PREFIX,
  CMO_COMMERCIAL_RETIRED_PREFIX,
  requireCmoCommercialSlot,
} from "@/services/cmo-commercial";
import {
  CREATIVE_HARNESS_MODEL_ID,
  CreativeBudgetLedger,
  type CreativeDesignKind,
  type CreativeHarnessBrandContext,
  CreativeHarnessBudgetError,
  CreativeHarnessRunError,
  creativeHarnessDimensions,
  runCreativeHarness,
} from "@/services/cmo-creative-harness.service";
import { isCmoProject } from "@/services/cmo-cuso.service";
import {
  type PieceHarnessInput,
  type PieceHarnessOutcome,
  pieceHarnessOutcomeSchema,
  runPieceHarness,
} from "@/services/cmo-piece-harness.service";
import {
  ensureBrandMusicBedForProject,
  generateShortVideoHeyGenClips,
  loadHarnessBrandVideos,
} from "@/services/cmo-short-video-audio.service";
import {
  pickShortVideoClosing,
  runShortVideoPieceHarness,
  SHORT_VIDEO_HARNESS_TIMEOUT_MS,
  type ShortVideoSitePage,
} from "@/services/cmo-short-video-harness.service";
import { resolveUgcFormatForPiece } from "@/services/cmo-ugc-formats.service";
import {
  readAssetBytes,
  readStoredAssetBytes,
} from "@/services/image-studio-assets.service";
import {
  ensureStudioAssetDriveFile,
  publishStudioAssetToFiles,
} from "@/services/image-studio-drive.service";
import { recordStudioAdEvent } from "@/services/image-studio-events.service";
import { readReferenceImage } from "@/services/reference-library.service";
import {
  type AcquiredSyncLock,
  syncLockService,
} from "@/services/sync-lock.service";
import {
  writeTalkingVideoBrollPrompt,
  writeTalkingVideoHookLine,
} from "@/services/talking-video-scripts.service";
import { unsafeSvgReason } from "./soko-bot-svg";

/**
 * The job lifecycle: submit once, settle once.
 *
 * Two properties are load-bearing and everything else here exists to serve
 * them.
 *
 * 1. **A paid request is never sent twice for one job row.** The row is
 *    written before the network call, and the right to make that call is a
 *    lease taken in a single conditional UPDATE. A second caller — a retried
 *    HTTP request, a concurrent agent tool call, a process that restarted —
 *    loses that UPDATE and returns the existing job without touching fal.
 *
 * 2. **A row whose submission outcome is unknown is never resubmitted.** Once
 *    `submitAttempts` is non-zero the row can only move forward. A crash
 *    during preparation leaves a claimed PENDING row. From the first paid
 *    call onward, a stalled SUBMITTING row has an uncertain outcome. The
 *    one way back to zero is a video refused for preparation capacity
 *    (`returnToReservations`), before anything was prepared or bought.
 */

const DRAW_SVG_MODEL = "studio-draw-svg";
export const CREATIVE_HARNESS_MODEL = "studio-creative-harness";
/** Exceeds api/sync.mjs 800s Fluid Compute maxDuration with margin so live 9m video runs are never reaped mid-flight. */
const CREATIVE_HARNESS_STALL_MS = 900_000;
/** Wall-clock ceiling for creative harness work inside one 300s Vercel invocation (`index.js`). */
export const CREATIVE_HARNESS_LAMBDA_BUDGET_MS = 240_000;
/**
 * Wall-clock ceiling for creative harness work inside one 800s Fluid Compute
 * sync invocation (`api/sync.mjs`): 60 s are left to save a finished video.
 */
export const CREATIVE_HARNESS_SYNC_LAMBDA_BUDGET_MS = 740_000;
/** The longest one picture may take, where the invocation has that long. */
const CREATIVE_HARNESS_DEFAULT_TIMEOUT_MS = 600_000;
const CREATIVE_HARNESS_MIN_TIMEOUT_MS = 30_000;
/** Short videos a Project's next one looks back on to differ from. */
const RECENT_SHORT_VIDEOS = 8;
/** The most of a short video's time the search for reference posts may take. */
const UGC_LOOKUP_BUDGET_MS = 30_000;

export interface CreativeHarnessChainBudget {
  /** Wall-clock timestamp (ms) when the first harness job in this invocation started. */
  startedAtMs: number;
  /** Optional wall-clock ceiling (ms) for this invocation (e.g. 680s on api/sync.mjs maxDuration 800s). */
  lambdaBudgetMs?: number;
}

/** Worst-case credit quote for one Creative Sandbox Harness job. */
export function creativeHarnessQuoteCredits(maxUsd?: number): number {
  const env = getEnv();
  const usd = maxUsd ?? env.CMO_CREATIVE_HARNESS_MAX_USD;
  return Math.max(1, usdToCreditsRoundedUp(usd, env.SOKO_BOT_CREDITS_PER_USD));
}

const OUTAGE_ERROR_NAMES = new Set([
  "BrowserBusy",
  "CreativeRendererUnavailable",
  "DecodeBusy",
  "AiGatewayBudgetError",
]);

/**
 * Whether a harness run stopped because a dependency was down or full (a
 * busy browser, the render sandbox down, a spent AI budget, a provider
 * answering 429 or 5xx, an instance whose temp directory is full), not
 * because its own work failed a review or ran out of time.
 */
export function isHarnessOutage(error: unknown): boolean {
  if (isDiskFull(error)) return true;
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (OUTAGE_ERROR_NAMES.has(safeErrorName(current))) return true;
    current = current.cause;
  }
  const { status } = messageSafeErrorFields(error);
  return status === 429 || (status !== undefined && status >= 500);
}

/**
 * What a failed run had made, where its time went and what it cost, for the
 * job's log. The owner never pays for it: they got nothing.
 */
function harnessFailureFields(error: unknown, settledUsd: number) {
  const runError =
    error instanceof CreativeHarnessRunError ||
    error instanceof CreativeHarnessBudgetError
      ? error
      : undefined;
  const diagnostics = runError?.diagnostics;
  return {
    unchargedUsd: Math.max(settledUsd, runError?.settledUsd ?? 0),
    ...(error instanceof Error && error.cause
      ? { cause: messageSafeErrorFields(error.cause) }
      : {}),
    ...(diagnostics ? { harness: diagnostics } : {}),
  };
}

function studioObjectPath(job: { projectId: string; id: string }) {
  return `projects/${job.projectId}/image-studio/${job.id}`;
}

const STUDIO_BLOB_MULTIPART_THRESHOLD_BYTES = 5 * 1024 * 1024;

function putStudioBlob(
  path: string,
  bytes: Uint8Array,
  contentType: string,
  token: string,
) {
  return studioPut(path, bytes, {
    access: "private",
    token,
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType,
    ...(bytes.byteLength >= STUDIO_BLOB_MULTIPART_THRESHOLD_BYTES
      ? { multipart: true }
      : {}),
    abortSignal: AbortSignal.timeout(60_000),
  });
}

class StudioRasterStorageError extends Error {}

async function storeStudioRaster(
  body: ReadableStream<Uint8Array>,
  contentType: string,
  objectPath: string,
  lease: string,
  token: string,
  exactPngRatio?: string,
) {
  if (exactPngRatio && contentType === "image/png") {
    const { exactStudioPngFrame } = await import(
      "@/lib/image-studio/brand-overlay"
    );
    body = await exactStudioPngFrame(body, exactPngRatio);
  }
  // Each lease owns its stage. TTL covers a killed worker or a failed delete.
  const stage = `${objectPath}.staging/${lease}`;
  const hash = crypto.createHash("sha256");
  const header = createImageDimensionReader();
  let sizeBytes = 0;
  let complete = false;
  const stream = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        sizeBytes += chunk.byteLength;
        hash.update(chunk);
        header.push(chunk);
        controller.enqueue(chunk);
      },
      flush() {
        complete = true;
      },
    }),
  );
  const options = {
    access: "private" as const,
    token,
    addRandomSuffix: false,
    contentType,
  };
  try {
    await studioPut(stage, stream, {
      ...options,
      ttlDays: 1,
      abortSignal: AbortSignal.timeout(60_000),
    });
    if (!complete) throw new Error("Studio upload did not consume the image");
    const checksum = hash.digest("hex");
    const blob = await studioRename(
      stage,
      `${objectPath}-${checksum.slice(0, 16)}`,
      {
        ...options,
        allowOverwrite: true,
        abortSignal: AbortSignal.timeout(60_000),
      },
    );
    return {
      blob,
      contentType,
      sizeBytes,
      checksum,
      dimensions: header.size(),
    };
  } catch (error) {
    await studioDelete(stage, {
      token,
      abortSignal: AbortSignal.timeout(5_000),
    }).catch(() => {});
    throw new StudioRasterStorageError(
      error instanceof Error ? error.message : "image storage write failed",
      { cause: error },
    );
  }
}

/** How long a submitter may hold the lease before the sweeper calls it. */
const SUBMIT_LEASE_MS = 90_000;

const UNCERTAIN_SUBMISSION_GRACE_MS = 45 * 60_000;

/** Statuses that still cost concurrency budget. */
const ACTIVE_STATUSES: ProjectImageJobStatus[] = [
  ProjectImageJobStatus.PENDING,
  ProjectImageJobStatus.SUBMITTING,
  ProjectImageJobStatus.QUEUED,
  ProjectImageJobStatus.RUNNING,
];

/** The idempotency key of a shape cut from another job: `video-shape:<source>:<shape>`. */
const VIDEO_SHAPE_KEY_PREFIX = "video-shape";

/**
 * Jobs that take a slot: every one but another shape of a delivered video,
 * which costs nothing and asks no provider.
 */
export const NOT_A_VIDEO_SHAPE_JOB = {
  NOT: { idempotencyKey: { startsWith: `${VIDEO_SHAPE_KEY_PREFIX}:` } },
} satisfies Prisma.ProjectImageJobWhereInput;

const SPEND_WINDOW_MS = 60 * 60 * 1000;
/** The start of every job key a Cuso's month makes (`cmo-media-maker`). */
export const CMO_MONTH_JOB_KEY_PREFIX = "cmo-media";

export interface ImageJobSettings {
  aspectRatio: string;
  resolution: string;
  outputFormat: string;
  seed: number | null;
}

export const DEFAULT_SETTINGS: ImageJobSettings = {
  aspectRatio: "1:1",
  resolution: "1K",
  outputFormat: "png",
  seed: null,
};

export interface CreateImageJobInput {
  composerAd?: boolean;
  studioQaBrief?: string;
  studioImageIntent?: StudioImageIntent;
  studioPlacementId?: string;
  route?: ImageStudioRoute;
  experimentArm?: StudioRouterArm;
  modelId?: string;
  /**
   * Core's month media (cmo-media-maker): its own limit at a time and no
   * hourly cap, because the approved plan already bounds how many it makes.
   * Never set from a request.
   */
  forCmoMonth?: boolean;
  /**
   * A remake Alexa asked for: the platform pays and the owner is never
   * charged. Never set from a request.
   */
  platformPaid?: boolean;
  projectId: string;
  workspaceId: string;
  userId: string;
  sessionId: string | null;
  prompt: string;
  /**
   * Optional billable prompt builder run only after Studio reserves and claims
   * the job for submission (never on admission refusals or idempotent replays).
   * Persists the resolved prompt on the job row before sending to the provider.
   */
  preparePrompt?: () => Promise<string>;
  /**
   * Immutable Studio Blob pathname of the exact brand logo bytes pinned on the
   * initial submission, forwarded on retries so Drive overwrites under the same
   * file ID never change the logo sent to the provider or graded by QA.
   */
  submittedLogoPathname?: string;
  product?: StudioProductIdentity;
  batchId?: string;
  templateId?: string;
  creativeDirection?: string;
  variationIndex?: number;
  /** Continue the same campaign ad when the request edits one source image. */
  reuseParentBatchSlot?: boolean;
  exportHeadline?: string;
  lettering?: "overlay" | "ideogram";
  useProductCutout?: boolean;
  preferProductCutout?: boolean;
  groundedProduct?: boolean;
  backdropPrompt?: string;
  /** Refine a source backdrop and reapply its original product photo. */
  reuseParentCutout?: boolean;
  settings: ImageJobSettings;
  /** Assets whose bytes become references. Empty means text-to-image. */
  referenceAssetIds: string[];
  /** Number of leading file references selected from the brand kit. */
  brandReferenceCount?: number;
  /**
   * Files in this workspace sent as references after the assets: a brand's
   * product photos. The caller checks the person may open them.
   */
  referenceFileIds?: string[];
  /** The REST caller, whose file access must be checked for new requests. */
  referenceFileActor?: FileActor;
  /** Override the default reference-image cap (e.g. short videos allow up to 6). */
  maxReferences?: number;
  /**
   * Reference library images sent first, as the style to borrow. Core only:
   * Cuso's media maker sets them, no route does.
   */
  referenceLibraryIds?: string[];
  /**
   * Send the reference library image as a block map of its layout only
   * (cmo-v11): the picture borrows where things sit, not the print's look.
   */
  styleLayoutOnly?: boolean;
  /**
   * How many of the Project's month jobs may run at once; Core's media maker
   * raises it for a version that makes several alternatives per picture.
   */
  monthConcurrency?: number;
  /** Keep the source ad's product photo when an assistant edit can use it. */
  reuseParentPhotoIfAvailable?: boolean;
  /** Keep a source ad's currently approved headline on a visual refinement. */
  reuseParentHeadlineIfAvailable?: boolean;
  /** The version being refined, when the user started from a selection. */
  parentAssetId: string | null;
  idempotencyKey: string;
}

function readSettingsRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function isPromptPending(value: Prisma.JsonValue): boolean {
  return readSettingsRecord(value).promptPending === true;
}

function readSubmittedLogoPathname(value: Prisma.JsonValue): string | null {
  const pathname = readSettingsRecord(value).submittedLogoPathname;
  return typeof pathname === "string" && pathname.trim().length > 0
    ? pathname
    : null;
}

function isUnpreparedStyledChatPrompt(job: {
  idempotencyKey: string;
  styleLayoutOnly?: boolean | null;
  referenceLibraryIds?: string[] | null;
  prompt: string;
}): boolean {
  return Boolean(
    job.styleLayoutOnly === true &&
      (job.referenceLibraryIds?.length ?? 0) > 0 &&
      job.idempotencyKey.startsWith("soko-bot:") &&
      !job.prompt.includes("Image 1 is a block map of a layout:"),
  );
}

function readSettings(value: Prisma.JsonValue): ImageJobSettings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return DEFAULT_SETTINGS;
  }
  const raw = value as Record<string, unknown>;
  return {
    aspectRatio:
      typeof raw.aspectRatio === "string"
        ? raw.aspectRatio
        : DEFAULT_SETTINGS.aspectRatio,
    resolution:
      typeof raw.resolution === "string"
        ? raw.resolution
        : DEFAULT_SETTINGS.resolution,
    outputFormat:
      typeof raw.outputFormat === "string"
        ? raw.outputFormat
        : DEFAULT_SETTINGS.outputFormat,
    seed: typeof raw.seed === "number" ? raw.seed : null,
  };
}

/**
 * What reserving a job needs beyond what the caller asked for.
 *
 * `chargedCredits` is computed once, outside the transaction, from the resolved
 * catalog — the same `creditsPerImage` figure the composer showed before anybody
 * pressed generate. Recomputing it inside the reservation would let a catalog
 * refresh land between the estimate and the debit, and the person would be
 * charged a number they were never shown.
 */
interface ReserveImageJobInput
  extends Omit<CreateImageJobInput, "settings" | "modelId"> {
  retryCommercialJobId?: string;
  kind: ProjectImageJobKind;
  /** The provider endpoint the job is sent to. */
  model: string;
  settings: ImageJobSettings | VideoSettings;
  /** Null for a personal workspace; otherwise the pot being charged. */
  organizationId: string | null;
  /** Credits (= cents) to debit for this one image. */
  chargedCredits: number;
  letteringQuoteCents?: bigint;
  letteringSettings?: ImageJobSettings;
  letteringModel?: string;
  renderSettings?: ImageJobSettings;
  renderModel?: string;
  presenterConsentAt?: Date;
}

/** Whether a product cutout, which composites no lettering, would lose requested copy. */
function dropsRequiredCopy(
  intent: StudioImageIntent | undefined,
  exportHeadline: string | undefined,
) {
  if (!intent?.requiredLines?.length) return false;
  const required = intent.requiredLines.join(
    intent.lineLock === "multiple" ? "\n" : " ",
  );
  const headline = exportHeadline?.replace(
    /\r\n?|\n/g,
    intent.lineLock ? "\n" : " ",
  );
  return headline !== required;
}

function isReservationReplay(job: ProjectImageJob, retryJobId?: string) {
  return (
    !retryJobId ||
    (job.id !== retryJobId &&
      job.kind === ProjectImageJobKind.TALKING_VIDEO &&
      readSettingsRecord(job.settings).retryCommercialJobId === retryJobId)
  );
}

async function reserveJob(input: ReserveImageJobInput) {
  if (
    input.idempotencyKey.startsWith(CMO_COMMERCIAL_RETIRED_PREFIX) ||
    (input.idempotencyKey.startsWith(CMO_COMMERCIAL_PREFIX) &&
      !(input.forCmoMonth && "commercialBrief" in input.settings))
  )
    throw unprocessableEntity(
      "This key is reserved for scheduled commercials.",
    );
  try {
    return await reserveJobTransaction(input);
  } catch (error) {
    // Two callers passed the existence check together and the index caught the
    // loser. The answer the caller wants is the row that won — but the losing
    // statement aborted its transaction, so it has to be read on a fresh one.
    // Re-querying inside the aborted transaction raised P2039 (SQLSTATE 25P02)
    // and turned a handled race into a 500.
    if (!isPrismaUniqueViolation(error)) throw error;
    const winner = await prisma.projectImageJob.findUnique({
      where: {
        projectId_idempotencyKey: {
          projectId: input.projectId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (!winner) throw error;
    if (!isReservationReplay(winner, input.retryCommercialJobId))
      throw conflict("This commercial has already changed. Refresh Calendar.");
    return { job: winner, created: false };
  }
}

// The active job is the reservation. A serializable read and insert protect
// concurrent submissions. Settlement replaces the quote with the actual debit.
async function requireBalanceForQuote(options: {
  userId: string;
  organizationId: string | null;
  workspaceId: string;
  /** The job's Project: the balance its delivery will charge (ADR 0067). */
  projectId: string;
  chargedCents: bigint;
  tx: Prisma.TransactionClient;
}): Promise<void> {
  if (options.chargedCents <= 0n) return;

  const { tx, workspaceId, userId, organizationId, projectId } = options;
  const pending = {
    workspaceId,
    status: {
      in: [...ACTIVE_STATUSES, ProjectImageJobStatus.SUBMISSION_UNCERTAIN],
    },
    NOT: {
      AND: [
        { status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN },
        { falRequestId: null },
        { idempotencyKey: { not: { startsWith: CMO_COMMERCIAL_PREFIX } } },
        {
          updatedAt: {
            lt: new Date(Date.now() - UNCERTAIN_SUBMISSION_GRACE_MS),
          },
        },
      ],
    },
  };
  const _sum = { chargedCents: true, letteringQuoteCents: true } as const;
  const committed = await tx.projectImageJob.aggregate({
    where: {
      ...pending,
      ...(organizationId ? { projectId } : { requestedByUserId: userId }),
    },
    _sum,
  });
  let inFlight =
    (committed._sum.chargedCents ?? 0n) +
    (committed._sum.letteringQuoteCents ?? 0n);
  const scope = createNetworkScope("mainnet");
  const balance = await getBalance(scope, userId, organizationId, tx, {
    projectId,
  });
  if (organizationId && balance >= inFlight + options.chargedCents) {
    // Each Project spends its own buckets first. Only its excess demand
    // competes with other Projects for the Organization pool (ADR 0067).
    const siblings = await tx.projectImageJob.groupBy({
      by: ["projectId"],
      where: { ...pending, projectId: { not: projectId } },
      _sum,
    });
    if (siblings.length) {
      const pool = await getBalance(scope, userId, organizationId, tx);
      let reservedPool = 0n;
      for (const sibling of siblings) {
        if (reservedPool >= pool) break;
        const quote =
          (sibling._sum.chargedCents ?? 0n) +
          (sibling._sum.letteringQuoteCents ?? 0n);
        if (!quote) continue;
        const funds = await getBalance(scope, userId, organizationId, tx, {
          projectId: sibling.projectId,
        });
        const excess = quote - (funds - pool);
        if (excess > 0n) reservedPool += excess;
      }
      inFlight += reservedPool < pool ? reservedPool : pool;
    }
  }
  const required = inFlight + options.chargedCents;
  if (balance >= required) return;

  // Credits, not cents, and the studio's own register — the repository's own
  // message is about bucket arithmetic and is no use to the person reading it.
  const price = convertCentsToCredits(options.chargedCents);
  const available = convertCentsToCredits(balance);
  throw unprocessableEntity(
    inFlight > 0n
      ? `Not enough credits. This image costs ${price}, your balance is ${available}, and ${convertCentsToCredits(inFlight)} is already committed to images still generating.`
      : `Not enough credits. This image costs ${price} and your balance is ${available}.`,
    { kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE },
  );
}

async function reserveJobTransaction(input: ReserveImageJobInput) {
  // Read before the reservation: inside it, only `tx` may touch the database.
  const benchmarkLane = await isEvalWorkspaceNow(prisma, input.workspaceId);
  return await serializableTransaction(async (tx) => {
    const existing = await tx.projectImageJob.findUnique({
      where: {
        projectId_idempotencyKey: {
          projectId: input.projectId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    // The replay answer. Returning the existing row — rather than creating a
    // second one — is what makes the HTTP endpoint safe to retry.
    if (existing && isReservationReplay(existing, input.retryCommercialJobId))
      return { job: existing, created: false };

    if (input.forCmoMonth && "commercialBrief" in input.settings) {
      await requireCmoCommercialSlot(
        tx,
        input.projectId,
        input.idempotencyKey,
        input.retryCommercialJobId,
      );
    }

    const source =
      input.parentAssetId &&
      (!input.product ||
        input.reuseParentHeadlineIfAvailable ||
        input.reuseParentBatchSlot ||
        input.reuseParentCutout)
        ? await tx.projectImageAsset.findFirst({
            where: { id: input.parentAssetId, projectId: input.projectId },
            select: {
              ...(input.reuseParentHeadlineIfAvailable
                ? { headline: { select: { text: true } } }
                : {}),
              ...(input.reuseParentCutout
                ? { backdropBlobPathname: true, backdropContentType: true }
                : {}),
              job: {
                select: {
                  productId: true,
                  productName: true,
                  ...(input.reuseParentPhotoIfAvailable
                    ? { brandReferenceCount: true }
                    : {}),
                  referenceFileIds: true,
                  ...(input.reuseParentCutout
                    ? {
                        useProductCutout: true,
                        productCutoutChecksum: true,
                        settings: true,
                      }
                    : {}),
                  ...(input.reuseParentBatchSlot
                    ? { id: true, batchId: true, batchSlotId: true }
                    : {}),
                },
              },
            },
          })
        : null;

    const batchSlotId =
      source?.job.batchSlotId ??
      (source?.job.batchId ? source.job.id : undefined);
    const sameProduct = input.product
      ? input.product.id === source?.job.productId
      : (input.referenceFileIds?.length ?? 0) ===
        (input.brandReferenceCount ?? 0);
    const inheritedHeadline = sameProduct ? source?.headline?.text : undefined;
    let exportHeadline = input.exportHeadline;
    if (exportHeadline || inheritedHeadline) {
      const brand = await tx.brandBrain.findUnique({
        where: { projectId: input.projectId },
        select: { body: true },
      });
      if (exportHeadline)
        requireApprovedStudioHeadline(exportHeadline, brand?.body);
      else if (
        inheritedHeadline &&
        // New required copy replaces the parent's: never send or save both.
        !dropsRequiredCopy(input.studioImageIntent, inheritedHeadline) &&
        isApprovedStudioHeadline(inheritedHeadline, brand?.body)
      ) {
        exportHeadline = inheritedHeadline;
      }
    }

    const maxReferences =
      input.maxReferences ?? LIMITS.IMAGE_STUDIO_MAX_REFERENCES_PER_JOB;
    const referenceCount =
      input.referenceAssetIds.length + (input.referenceFileIds?.length ?? 0);
    if (input.referenceFileActor && referenceCount > maxReferences) {
      throw unprocessableEntity(
        `Choose up to ${maxReferences} reference images.`,
      );
    }

    if (input.referenceFileActor && input.referenceFileIds?.length) {
      await requireStudioReferenceFiles(
        {
          workspaceId: input.workspaceId,
          actor: input.referenceFileActor,
          resourceIds: input.referenceFileIds,
        },
        tx,
      );
    }

    let referenceFileIds = input.referenceFileIds ?? [];
    const inheritsCutout =
      input.reuseParentCutout &&
      sameProduct &&
      source?.job.useProductCutout &&
      // The cutout path letters nothing, so new required copy leaves it.
      !dropsRequiredCopy(input.studioImageIntent, exportHeadline);
    if (inheritsCutout) {
      if (
        !source?.backdropBlobPathname ||
        !source.backdropContentType ||
        !source.job.productCutoutChecksum ||
        source.job.referenceFileIds.length !== 1 ||
        !input.referenceFileActor
      ) {
        throw unprocessableEntity(
          "This ad has no saved backdrop to refine. Create a new ad with the original product photo first.",
        );
      }
      referenceFileIds = source.job.referenceFileIds;
      await requireStudioReferenceFiles(
        {
          workspaceId: input.workspaceId,
          actor: input.referenceFileActor,
          resourceIds: referenceFileIds,
        },
        tx,
      );
    }
    const inheritedPhotoId = input.reuseParentPhotoIfAvailable
      ? source?.job.referenceFileIds
          .slice(source.job.brandReferenceCount)
          .at(-1)
      : undefined;
    if (!inheritsCutout && inheritedPhotoId && input.referenceFileActor) {
      try {
        await requireStudioReferenceFiles(
          {
            workspaceId: input.workspaceId,
            actor: input.referenceFileActor,
            resourceIds: [inheritedPhotoId],
          },
          tx,
        );
        referenceFileIds = [inheritedPhotoId];
      } catch (error) {
        if (
          !(error instanceof HTTPException) ||
          (error.status !== 404 && error.status !== 422)
        ) {
          throw error;
        }
      }
    }

    if (input.model === CREATIVE_HARNESS_MODEL) {
      const inFlightHarness = await tx.projectImageJob.count({
        where: {
          projectId: input.projectId,
          model: CREATIVE_HARNESS_MODEL,
          status: { in: ACTIVE_STATUSES },
        },
      });
      if (inFlightHarness >= LIMITS.CMO_CREATIVE_HARNESS_CONCURRENT_JOBS) {
        throw tooManyRequests(
          `This project already has ${LIMITS.CMO_CREATIVE_HARNESS_CONCURRENT_JOBS} creative designs running. Wait for one to finish.`,
          { kind: "image_studio_project_busy" },
        );
      }
    }

    // Another shape of a delivered video costs nothing and asks no provider,
    // so it holds none of the project's slots and none of the hourly ones.
    const inFlight = await tx.projectImageJob.count({
      where: {
        projectId: input.projectId,
        status: { in: ACTIVE_STATUSES },
        ...NOT_A_VIDEO_SHAPE_JOB,
      },
    });
    const atOnce = input.forCmoMonth
      ? (input.monthConcurrency ?? LIMITS.CMO_MONTH_CONCURRENT_JOBS_PER_PROJECT)
      : LIMITS.IMAGE_STUDIO_CONCURRENT_JOBS_PER_PROJECT;
    if (inFlight >= atOnce) {
      throw tooManyRequests(
        `This project already has ${atOnce} images being generated. Wait for one to finish.`,
        { kind: "image_studio_project_busy" },
      );
    }

    // A Cuso's month makes its pictures under the owner's name: they never
    // count against the picture the owner asks for in chat. A benchmark
    // lane's pictures are the media stub's, which spend nothing, and its one
    // owner makes every journey's pictures back to back.
    const recent =
      input.forCmoMonth || benchmarkLane
        ? 0
        : await tx.projectImageJob.count({
            where: {
              requestedByUserId: input.userId,
              createdAt: { gte: new Date(Date.now() - SPEND_WINDOW_MS) },
              NOT: [
                {
                  idempotencyKey: {
                    startsWith: `${CMO_MONTH_JOB_KEY_PREFIX}:`,
                  },
                },
                { idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX } },
                {
                  idempotencyKey: { startsWith: CMO_COMMERCIAL_RETIRED_PREFIX },
                },
                {
                  idempotencyKey: { startsWith: `${VIDEO_SHAPE_KEY_PREFIX}:` },
                },
              ],
            },
          });
    if (recent >= LIMITS.IMAGE_STUDIO_GENERATIONS_PER_USER_PER_HOUR) {
      throw tooManyRequests(
        `You can start at most ${LIMITS.IMAGE_STUDIO_GENERATIONS_PER_USER_PER_HOUR} image generations per hour.`,
        { kind: "image_studio_rate_limited" },
      );
    }

    // A quote, not a charge. The studio charges when it delivers an image, so this
    // transaction takes no money and writes no consumption rows — `insertAsset` is
    // the only place a debit happens. A platform-paid job quotes nothing.
    const chargedCents = input.platformPaid
      ? 0n
      : convertCreditsToCents(input.chargedCredits);
    const letteringQuoteCents =
      input.platformPaid && input.letteringQuoteCents !== undefined
        ? 0n
        : input.letteringQuoteCents;
    const quotedCents = chargedCents + (letteringQuoteCents ?? 0n);
    await requireDailyCreditsForMedia(tx, input, quotedCents);
    await requireBalanceForQuote({
      userId: input.userId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      chargedCents: quotedCents,
      tx,
    });

    // A unique violation here aborts this transaction. It is caught by the
    // caller, on a fresh connection, because the aborted one cannot answer
    // another query.
    const productId = input.product?.id ?? source?.job.productId;
    const productName = input.product?.name ?? source?.job.productName;
    const useProductCutout = inheritsCutout || input.useProductCutout;
    const productCutoutChecksum = inheritsCutout
      ? source?.job.productCutoutChecksum
      : undefined;
    const inheritedGrounding = inheritsCutout
      ? readSettingsRecord(source.job.settings).groundedProduct
      : undefined;
    const groundedProduct = input.groundedProduct ?? inheritedGrounding;
    const job = await tx.projectImageJob.create({
      data: {
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        requestedByUserId: input.userId,
        kind: input.kind,
        model: input.model,
        prompt: input.prompt,
        ...(productId !== undefined ? { productId } : {}),
        ...(productName !== undefined ? { productName } : {}),
        ...(input.batchId !== undefined ? { batchId: input.batchId } : {}),
        ...(input.templateId !== undefined
          ? { templateId: input.templateId }
          : {}),
        ...(input.creativeDirection !== undefined
          ? { creativeDirection: input.creativeDirection }
          : {}),
        ...(input.variationIndex !== undefined
          ? { variationIndex: input.variationIndex }
          : {}),
        ...(batchSlotId !== undefined ? { batchSlotId } : {}),
        ...(exportHeadline !== undefined ? { exportHeadline } : {}),
        lettering: input.lettering ?? (exportHeadline ? "ideogram" : "overlay"),
        ...(letteringQuoteCents !== undefined ? { letteringQuoteCents } : {}),
        ...(input.presenterConsentAt !== undefined
          ? { presenterConsentAt: input.presenterConsentAt }
          : {}),
        ...(useProductCutout !== undefined ? { useProductCutout } : {}),
        ...(productCutoutChecksum !== undefined
          ? { productCutoutChecksum }
          : {}),
        settings: jsonInput({
          ...input.settings,
          ...(input.retryCommercialJobId && {
            retryCommercialJobId: input.retryCommercialJobId,
          }),
          ...(input.composerAd && { composerAd: true }),
          ...(input.studioPlacementId
            ? { placementId: input.studioPlacementId }
            : {}),
          ...(input.studioQaBrief
            ? {
                studioImageIntent: resolveStudioIntent(
                  input.studioQaBrief,
                  input.settings.aspectRatio === "9:16",
                  input.studioImageIntent,
                ),
              }
            : {}),
          ...(useProductCutout &&
            input.backdropPrompt && { backdropPrompt: input.backdropPrompt }),
          ...(useProductCutout &&
            typeof groundedProduct === "boolean" && { groundedProduct }),
          ...(input.studioQaBrief &&
          process.env.STUDIO_IMAGE_SELF_QA === "1" &&
          !benchmarkLane
            ? { studioQaBrief: input.studioQaBrief }
            : {}),
          ...(input.route && { route: input.route }),
          ...(input.experimentArm && { experimentArm: input.experimentArm }),
          ...(input.preparePrompt ? { promptPending: true } : {}),
          ...(input.submittedLogoPathname
            ? { submittedLogoPathname: input.submittedLogoPathname }
            : {}),
          ...(input.renderSettings && {
            renderSettings: input.renderSettings,
            renderModel: input.renderModel,
          }),
          ...(input.letteringSettings
            ? {
                letteringSettings: { ...input.letteringSettings },
                ...(input.letteringModel !== undefined
                  ? { letteringModel: input.letteringModel }
                  : {}),
              }
            : {}),
        }),
        ...(input.brandReferenceCount
          ? { brandReferenceCount: input.brandReferenceCount }
          : {}),
        referenceAssetIds: input.referenceAssetIds,
        referenceFileIds,
        referenceLibraryIds: input.referenceLibraryIds ?? [],
        styleLayoutOnly: input.styleLayoutOnly ?? false,
        parentAssetId: input.parentAssetId,
        idempotencyKey: input.idempotencyKey,
        ...(input.model === DRAW_SVG_MODEL ||
        input.model === CREATIVE_HARNESS_MODEL
          ? {
              status: ProjectImageJobStatus.RUNNING,
              promptSnapshot: {
                create: {
                  finalPrompt: input.prompt,
                  route:
                    input.model === CREATIVE_HARNESS_MODEL
                      ? "creative_harness"
                      : "svg_diagram",
                  experimentArm: input.experimentArm ?? null,
                  // Core adds no brand prompt block to agent-authored artwork.
                  brandContextHash: crypto
                    .createHash("sha256")
                    .update("")
                    .digest("hex"),
                  assemblyVersion: STUDIO_PROMPT_ASSEMBLY_VERSION,
                },
              },
            }
          : { status: ProjectImageJobStatus.PENDING }),
        // The price the person was shown, kept so the figure taken at delivery is
        // the figure they agreed to even if the catalog refreshes in between.
        // `transactionId` stays null until there is an image to charge for.
        chargedCents,
      },
    });
    return { job, created: true };
  }, "Another image request is being accepted for this project. Try again.");
}

const CLAIMED_SUBMISSION = {
  status: {
    in: [ProjectImageJobStatus.PENDING, ProjectImageJobStatus.SUBMITTING],
  },
  submitAttempts: 1,
  AND: { falRequestId: null },
} satisfies Prisma.ProjectImageJobWhereInput;

class SubmissionClosed extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SubmissionClosed";
  }
}

/** A single preview render can outlive the lease. Keep the claim without
 * advancing the send marker or moving a newer provider lease backwards. */
function holdVideoPreparationLease(id: string) {
  let renewing = false;
  const timer = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    try {
      const now = new Date();
      await prisma.projectImageJob.updateMany({
        where: { id, ...CLAIMED_SUBMISSION, submitLeaseAt: { lt: now } },
        data: { submitLeaseAt: now },
      });
    } catch {
      // Retry next tick. The guarded write before each paid call decides
      // whether this worker still owns the claim.
    } finally {
      renewing = false;
    }
  }, SUBMIT_LEASE_MS / 3);
  timer.unref();
  return () => clearInterval(timer);
}

/** Only the claim winner reaches here. Renew before each paid video stage too. */
async function markProviderCall(id: string) {
  const now = new Date();
  const marked = await prisma.projectImageJob.updateMany({
    where: { id, ...CLAIMED_SUBMISSION },
    data: {
      status: ProjectImageJobStatus.SUBMITTING,
      submittedAt: now,
      submitLeaseAt: now,
      error: null,
      failureReason: null,
    },
  });
  if (!marked.count) throw new SubmissionClosed();
}

/**
 * Take the exclusive right to send this job to fal.
 *
 * One conditional UPDATE, guarded on the row still being `PENDING` with no
 * prior attempt. Postgres serializes the two writers; the loser's `count` is
 * zero and it simply does not call the provider. This is the whole answer to
 * "two callers with the same key must not each reach fal".
 */
async function claimForSubmission(jobId: string): Promise<boolean> {
  const claimed = await prisma.projectImageJob.updateMany({
    where: {
      id: jobId,
      status: ProjectImageJobStatus.PENDING,
      submitAttempts: 0,
    },
    data: {
      // PENDING with one claim identifies preparation. Older workers always
      // entered SUBMITTING on claim, even before recording a provider ID.
      submitLeaseAt: new Date(),
      submitAttempts: { increment: 1 },
    },
  });
  return claimed.count === 1;
}

/** The idempotency key of a shape cut from another job. */
export function videoShapeJobKey(sourceJobId: string, shape: VideoShape) {
  return `${VIDEO_SHAPE_KEY_PREFIX}:${sourceJobId}:${shape}`;
}

/**
 * States in which the provider may still have something to tell us.
 *
 * `SUBMISSION_UNCERTAIN` belongs here. It means we lost contact, not that the
 * request was lost: the job may well be running, and if we hold its
 * `falRequestId` we can still ask. Treating it as terminal made every paid
 * image behind a six-hour outage permanently unreachable — polling, the cron
 * and the completion callback all refused to look at it again.
 *
 * Recovery never re-submits. Submission is the part that costs money and is
 * fenced by `submitAttempts`; this is only ever reading and settling.
 */
const LIVE_STATUSES = [
  ProjectImageJobStatus.QUEUED,
  ProjectImageJobStatus.RUNNING,
  ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
] as const;

/**
 * The rows a bounded provider-recovery sweep may usefully pick up.
 *
 * Live *and* holding a provider request id. Without an id there is nothing to
 * ask the provider, so `reconcileJob` returns immediately and never touches
 * the row's ordering timestamp — which meant a handful of such rows sat at the
 * head of `updatedAt asc` forever and consumed the whole batch, starving every
 * job that could actually have made progress. They stay in the table, and the
 * no-resubmission fence still covers them; they are simply not candidates for
 * a sweep whose only tool is a provider read.
 */
function recoverableSelection() {
  return {
    status: { in: [...LIVE_STATUSES] },
    falRequestId: { not: null },
  } satisfies Prisma.ProjectImageJobWhereInput;
}

/**
 * Shapes cut from a delivered video wait here. They ask no provider, so they
 * have their own slot in a reconcile pass, and only one: each edit takes up
 * to a settlement's whole time, and a pass that ran several would outlast
 * the request that runs it.
 */
function videoShapeSelection() {
  return {
    status: { in: [...LIVE_STATUSES] },
    falRequestId: null,
    idempotencyKey: { startsWith: `${VIDEO_SHAPE_KEY_PREFIX}:` },
  } satisfies Prisma.ProjectImageJobWhereInput;
}

/** The oldest shape waiting to be cut, as one more job for a reconcile pass. */
async function nextVideoShape(
  where: Prisma.ProjectImageJobWhereInput,
  orderBy: Prisma.ProjectImageJobOrderByWithRelationInput,
): Promise<{ id: string }[]> {
  const shape = await prisma.projectImageJob.findFirst({
    where: { ...where, ...videoShapeSelection() },
    orderBy,
    select: { id: true },
  });
  return shape ? [shape] : [];
}

/** A video cut in another shape from a delivered job's parts. */
function isVideoShapeJob(job: {
  kind: ProjectImageJobKind;
  falRequestId: string | null;
  idempotencyKey: string;
}): boolean {
  return (
    job.kind === ProjectImageJobKind.TALKING_VIDEO &&
    !job.falRequestId &&
    job.idempotencyKey.startsWith(`${VIDEO_SHAPE_KEY_PREFIX}:`)
  );
}

/**
 * Take the exclusive right to settle this job.
 *
 * Reuses `submitLeaseAt`: a job being settled is past submission, so the field
 * is free, and one conditional UPDATE is all the mutual exclusion this needs.
 * A settler that dies leaves the lease behind; the deadline is what lets the
 * next one through.
 */
async function claimForSettlement(
  jobId: string,
  /** Claim only while the job still waits on this provider request. */
  falRequestId?: string,
): Promise<string | null> {
  const owner = crypto.randomUUID();
  const deadline = new Date(Date.now() - SETTLE_LEASE_MS);
  const claimed = await prisma.projectImageJob.updateMany({
    where: {
      id: jobId,
      ...(falRequestId !== undefined ? { falRequestId } : {}),
      status: { in: [...LIVE_STATUSES] },
      OR: [{ settleLeaseAt: null }, { settleLeaseAt: { lt: deadline } }],
    },
    data: { settleLeaseAt: new Date(), settleLeaseOwner: owner },
  });
  return claimed.count === 1 ? owner : null;
}

/**
 * Give the settlement lease back, if we are the ones holding it.
 *
 * Fenced by owner. An unconditional release let an unrelated failed status
 * read — which never held this lease — unlock a settler that was still
 * downloading, so two workers stored the same image at once.
 */
async function releaseSettlementLease(
  jobId: string,
  owner: string,
): Promise<void> {
  await prisma.projectImageJob.updateMany({
    where: { id: jobId, settleLeaseOwner: owner },
    data: { settleLeaseAt: null, settleLeaseOwner: null },
  });
}

/**
 * Check a lease-fenced write made after a paid fal submission. A count of 0
 * means another settler took the expired lease: the row never learns this
 * request, so its webhook finds no job. The charge stays with that settler.
 */
function checkPaidLeaseWrite(
  written: { count: number },
  jobId: string,
  step: string,
  falRequestId: string | null,
): void {
  if (written.count === 1) return;
  recordCoreWarning(
    {
      operation: "image_job_settle",
      imageJobs: [{ id: jobId, lostLease: { step, falRequestId } }],
    },
    {
      message: "Lost the settlement lease after a paid fal request",
      why: "Another settler took the expired lease before this write",
      fix: "The job is settled by the other worker and its charge is unchanged. fal may still run and bill the dropped request; if this repeats, raise SETTLE_LEASE_MS or shorten the work before the write.",
    },
  );
}

/** Long enough for a download and an upload, short enough to retry. */
const SETTLE_LEASE_MS = 180_000;

/**
 * Turn the assets a refinement names into URLs fal can read.
 *
 * The bytes are copied into fal's own storage. Our originals stay in private
 * storage and never acquire a durable public URL, so nothing in a job record,
 * an API response, or a tool result hands out a readable handle on them.
 */
async function buildReferenceUrls(
  job: {
    id: string;
    projectId: string;
    workspaceId: string;
    requestedByUserId: string;
    idempotencyKey: string;
    settings: Prisma.JsonValue;
    brandReferenceCount?: number;
    referenceAssetIds: string[];
    referenceFileIds: string[];
    referenceLibraryIds?: string[];
    styleLayoutOnly?: boolean;
    useProductCutout?: boolean;
  },
  organizationId: string | null,
): Promise<string[]> {
  const providerFileIds = job.useProductCutout ? [] : job.referenceFileIds;
  const libraryIds = job.referenceLibraryIds ?? [];
  const count =
    libraryIds.length + job.referenceAssetIds.length + providerFileIds.length;
  if (count === 0) return [];
  if (count > LIMITS.IMAGE_STUDIO_MAX_REFERENCES_PER_JOB) {
    throw unprocessableEntity(
      `At most ${LIMITS.IMAGE_STUDIO_MAX_REFERENCES_PER_JOB} reference images are allowed.`,
    );
  }
  const assets =
    job.referenceAssetIds.length === 0
      ? []
      : await prisma.projectImageAsset.findMany({
          where: {
            id: { in: job.referenceAssetIds },
            projectId: job.projectId,
          },
          select: {
            id: true,
            blobPathname: true,
            contentType: true,
            bytes: true,
            ...(job.useProductCutout
              ? {
                  backdropBlobPathname: true,
                  backdropContentType: true,
                  job: { select: { useProductCutout: true } },
                }
              : {}),
          },
        });
  if (assets.length !== job.referenceAssetIds.length) {
    throw notFound("A reference image was not found in this project");
  }

  const urls: string[] = [];
  // The style reference goes first: the prompt names it as the first image.
  for (const id of libraryIds) {
    const reference = await readReferenceImage(id);
    if (!reference) throw notFound("A style reference was not found.");
    urls.push(
      await uploadReference(
        job.styleLayoutOnly
          ? {
              bytes: await decodeImage(() => layoutBlockMap(reference.bytes)),
              contentType: "image/png",
              fileName: `layout-${id}.png`,
            }
          : {
              bytes: reference.bytes,
              contentType: reference.contentType,
              fileName: `style-${id}.${reference.contentType.split("/")[1] ?? "jpg"}`,
            },
      ),
    );
  }
  // Order matters to the model, so follow the caller's order rather than the
  // order the database happened to return.
  for (const assetId of job.referenceAssetIds) {
    const asset = assets.find((candidate) => candidate.id === assetId);
    if (!asset)
      throw notFound("A reference image was not found in this project");
    // A first cutout edit of a regular photo uses that version as its framing
    // reference. An existing cutout always edits the clean, stored backdrop.
    const useSavedBackdrop =
      job.useProductCutout &&
      (asset.backdropBlobPathname || asset.job?.useProductCutout);
    const pathname = useSavedBackdrop
      ? asset.backdropBlobPathname
      : asset.blobPathname;
    const contentType = useSavedBackdrop
      ? asset.backdropContentType
      : asset.contentType;
    if (!pathname || !contentType)
      throw notFound("This ad's original backdrop is unavailable.");
    if (
      !useSavedBackdrop &&
      asset.bytes > LIMITS.IMAGE_STUDIO_MAX_REFERENCE_BYTES
    )
      throw unprocessableEntity("A reference image is too large to send.");
    const bytes = await readAssetBytes(
      pathname,
      LIMITS.IMAGE_STUDIO_MAX_REFERENCE_BYTES,
    );
    urls.push(
      await uploadReference({
        bytes,
        contentType,
        fileName: `${asset.id}.${contentType.split("/")[1] ?? "png"}`,
      }),
    );
  }
  const styledLogoIndex =
    libraryIds.length > 0 &&
    (job.brandReferenceCount ?? 0) > 0 &&
    providerFileIds.length > 0
      ? 0
      : -1;
  const existingLogoPathname = readSubmittedLogoPathname(job.settings);
  for (let index = 0; index < providerFileIds.length; index += 1) {
    const fileId = providerFileIds[index]!;
    const actor: FileActor = {
      userId: job.requestedByUserId,
      organizationId,
      kind: automatedRequestKind(job.idempotencyKey),
    };
    if (index === styledLogoIndex) {
      let pinnedBytes: Uint8Array | null = existingLogoPathname
        ? await readAssetBytes(existingLogoPathname).catch(() => null)
        : null;
      let mimeType =
        existingLogoPathname?.endsWith(".jpg") ||
        existingLogoPathname?.endsWith(".jpeg")
          ? "image/jpeg"
          : existingLogoPathname?.endsWith(".webp")
            ? "image/webp"
            : "image/png";
      if (!pinnedBytes) {
        const downloaded = await downloadStudioFileReference(
          job.workspaceId,
          fileId,
          actor,
        );
        pinnedBytes = downloaded.bytes;
        mimeType = downloaded.mimeType;
        const ext = mimeType.split("/")[1] ?? "png";
        let stored: { pathname?: string } | null = null;
        try {
          stored = await studioPut(
            `projects/${job.projectId}/image-studio/${job.id}-logo.${ext}`,
            Buffer.from(pinnedBytes),
            {
              access: "private",
              token: requireStudioBlobToken(),
              addRandomSuffix: false,
              allowOverwrite: true,
              contentType: mimeType,
              abortSignal: AbortSignal.timeout(30_000),
            },
          );
        } catch {
          stored = null;
        }
        if (stored?.pathname) {
          const nextSettings = {
            ...readSettingsRecord(job.settings),
            submittedLogoPathname: stored.pathname,
          };
          job.settings = nextSettings as Prisma.JsonValue;
          await prisma.projectImageJob
            .update({
              where: { id: job.id, ...CLAIMED_SUBMISSION },
              data: { settings: jsonInput(nextSettings) },
              select: { id: true },
            })
            .catch(() => null);
        }
      }
      urls.push(
        await uploadReferenceBytes(pinnedBytes, mimeType, fileId, true),
      );
      continue;
    }
    urls.push(
      await uploadFileReference(
        job.workspaceId,
        fileId,
        actor,
        // A styled picture's logo is often a transparent PNG, which a model
        // can read as a black square.
        libraryIds.length > 0,
      ),
    );
  }
  return urls;
}

async function uploadReferenceBytes(
  bytes: Uint8Array,
  mimeType: string,
  fileId: string,
  onPaper = false,
): Promise<string> {
  if (onPaper && mimeType === "image/png") {
    const { default: sharp } = await import("sharp");
    const flat = await decodeImage(async () =>
      sharp(bytes)
        .flatten({ background: await flattenSurfaceColor(bytes) })
        .png()
        .toBuffer(),
    );
    return await uploadReference({
      bytes: flat,
      contentType: "image/png",
      fileName: `${fileId}.png`,
    });
  }
  return await uploadReference({
    bytes,
    contentType: mimeType,
    fileName: `${fileId}.${mimeType.split("/")[1] ?? "png"}`,
  });
}

/** A workspace image File, sent to fal the way an asset reference is. */
async function uploadFileReference(
  workspaceId: string,
  fileId: string,
  actor: FileActor,
  onPaper = false,
): Promise<string> {
  const { bytes, mimeType } = await downloadStudioFileReference(
    workspaceId,
    fileId,
    actor,
  );
  return await uploadReferenceBytes(bytes, mimeType, fileId, onPaper);
}

export async function downloadStudioFileReference(
  workspaceId: string,
  fileId: string,
  actor: FileActor,
) {
  // The requester can lose access to a private room while the reservation is
  // pending. Resolve the current, authorized pathname before opening the file.
  const [sourceId] = await requireStudioReferenceFiles({
    workspaceId,
    actor,
    resourceIds: [fileId],
  });
  if (!sourceId)
    throw notFound("A reference image was not found in your Files.");
  const blob = await driveHead(sourceId);
  if (!blob) throw new DriveFileDownloadError("unavailable");
  if (blob.size > LIMITS.IMAGE_STUDIO_MAX_REFERENCE_BYTES)
    throw new DriveFileDownloadError("too_large");
  // A data room's picture is private: a short-lived signed address instead.
  const url =
    blob.access === "public" ? blob.url : await driveReadUrl(sourceId);
  // The address comes from our own blob store, never from a person, so it
  // needs no SSRF guard; and the store's bot check answered the guarded
  // client 403 after its first request, failing every brand picture after
  // the first.
  const download = async () => {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new DriveFileDownloadError("unavailable");
    const mimeType = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (!mimeType?.startsWith("image/"))
      throw new DriveFileDownloadError("wrong_type");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > LIMITS.IMAGE_STUDIO_MAX_REFERENCE_BYTES)
      throw new DriveFileDownloadError("too_large");
    return { bytes, mimeType };
  };
  // One retry: a live test once got a passing error status for a stored
  // photo, and nothing is charged before the job is sent.
  return await download().catch(async (error) => {
    if (!(error instanceof DriveFileDownloadError)) throw error;
    if (error.reason !== "unavailable") throw error;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return await download();
  });
}

async function readProductCutout(
  job: {
    workspaceId: string;
    requestedByUserId: string;
    referenceFileIds: string[];
  },
  organizationId: string | null,
) {
  const fileId = job.referenceFileIds[0];
  if (!fileId)
    throw unprocessableEntity("Choose a transparent PNG product photo.");
  const { bytes } = await downloadStudioFileReference(job.workspaceId, fileId, {
    kind: "interactive",
    userId: job.requestedByUserId,
    organizationId,
  });
  await decodeImage(() => validateStudioProductCutout(bytes));
  return {
    bytes,
    checksum: crypto.createHash("sha256").update(bytes).digest("hex"),
  };
}

function webhookUrl(): string | null {
  // Core's own public origin: the callback has to arrive here, not at Web.
  const base = getBetterAuthPublicBaseUrl();
  // A webhook only works from somewhere fal can reach. Local development
  // registers nothing and settles by polling instead, which is why
  // `reconcileProjectJobs` exists.
  if (
    !base ||
    base.includes("localhost") ||
    base.includes("127.0.0.1") ||
    base.startsWith("http://")
  ) {
    return null;
  }
  return `${base.replace(/\/$/, "")}/webhooks/fal/image-jobs`;
}

export async function createDrawnSvgJob(
  input: Pick<
    CreateImageJobInput,
    | "projectId"
    | "workspaceId"
    | "userId"
    | "prompt"
    | "experimentArm"
    | "idempotencyKey"
  > & {
    scope: MainnetScope;
    svg: string;
    aspectRatio: string;
    placementId?: string | null;
  },
) {
  const access = await requireProjectAccess(input);
  if (Buffer.byteLength(input.svg) > 128 * 1024)
    throw badRequest("SVG source exceeds 128 KiB.");
  const reason = unsafeSvgReason(input.svg);
  if (reason) throw badRequest(reason, { kind: "unsafe_svg" });
  if (/<svg\b/i.test(input.prompt) || /<svg\b/i.test(input.placementId ?? ""))
    throw badRequest("Keep SVG markup in the drawing field only.");
  const token = requireStudioBlobToken();
  const settings = {
    ...DEFAULT_SETTINGS,
    aspectRatio: input.aspectRatio,
    ...(input.placementId && { placementId: input.placementId }),
  };
  const { job, created } = await reserveJob({
    ...input,
    settings,
    route: "svg_diagram",
    model: DRAW_SVG_MODEL,
    kind: ProjectImageJobKind.GENERATE,
    sessionId: null,
    parentAssetId: null,
    referenceAssetIds: [],
    organizationId: access.organizationId,
    chargedCredits: 1,
  });
  if (!created) return job;

  let png: Buffer;
  let assetId: string;
  try {
    const source = Buffer.from(input.svg);
    png = await rasterizeStudioSvg(source);
    const checksum = crypto.createHash("sha256").update(png).digest("hex");
    const path = studioObjectPath(job);
    await putStudioBlob(`${path}-source.svg`, source, "image/svg+xml", token);
    const blob = await putStudioBlob(
      `${path}-${checksum.slice(0, 16)}`,
      png,
      "image/png",
      token,
    );
    const dimensions = readImageDimensionsFromBytes(png)!;
    const delivered = await insertAsset({
      settlement: null,
      isRender: false,
      startsRender: false,
      scope: input.scope,
      job: { ...job, organizationId: access.organizationId },
      blobPathname: blob.pathname,
      contentType: "image/png",
      mediaType: ProjectImageMediaType.IMAGE,
      aiGenerated: false,
      durationSeconds: null,
      ...dimensions,
      bytes: png.byteLength,
      checksum,
    });
    if (!delivered) throw new Error("The drawing job is closed");
    assetId = delivered.assetId;
  } catch {
    await failImageJob(input.scope, job.id, "invalid_vector_image");
    return await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: job.id },
    });
  }
  waitUntil(
    runAsBackgroundWork(() =>
      publishStudioAssetToFiles({
        assetId,
        jobId: job.id,
        workspaceId: job.workspaceId,
        organizationId: access.organizationId,
        userId: input.userId,
        prompt: job.prompt,
        bytes: png,
        contentType: "image/png",
      }),
    ),
  );
  return await prisma.projectImageJob.findUniqueOrThrow({
    where: { id: job.id },
  });
}

export interface NamedHarnessReferenceFile {
  name: string;
  fileId: string;
  description: string;
}

export interface CreateCreativeHarnessJobInput
  extends Pick<
    CreateImageJobInput,
    | "projectId"
    | "workspaceId"
    | "userId"
    | "prompt"
    | "experimentArm"
    | "idempotencyKey"
    | "forCmoMonth"
    | "platformPaid"
    | "monthConcurrency"
    | "referenceFileIds"
    | "referenceFileActor"
  > {
  scope?: MainnetScope;
  aspectRatio?: string;
  channel?: string | null;
  designKind?: CreativeDesignKind;
  headline?: string | null;
  captionContext?: string | null;
  allowPhoto?: boolean;
  brand?: CreativeHarnessBrandContext | null;
  assets?: Readonly<Record<string, Buffer>>;
  assetDescriptions?: Readonly<Record<string, string>>;
  namedReferenceFiles?: readonly NamedHarnessReferenceFile[];
  maxUsd?: number;
  /** Invocation-scoped harness chain budget so waitUntil nudges never outlive Vercel maxDuration. */
  harnessChain?: CreativeHarnessChainBudget;
  /**
   * Set to write the piece's words and design its visual together in the
   * Piece Harness. Left out, the job designs a visual only (harness v1).
   */
  piece?: Pick<
    PieceHarnessInput,
    | "mode"
    | "slideCount"
    | "format"
    | "seedCopy"
    | "verifiedFacts"
    | "recentChannelArchetypes"
    | "recentPieces"
    | "angle"
    | "trendFormat"
    | "styleReference"
  >;
}

function pieceHarnessOutcomePath(job: { projectId: string; id: string }) {
  return `${studioObjectPath(job)}-piece.json`;
}

/**
 * What a Piece Harness job wrote beside its picture: the co-authored copy,
 * the archetype, and a carousel's slides after the first. Null for a job
 * that designed a visual only (nothing is stored) or whose record cannot be
 * read as one. A failed read throws, so the next sync tries again.
 */
export async function readPieceHarnessOutcome(job: {
  projectId: string;
  id: string;
}): Promise<PieceHarnessOutcome | null> {
  const bytes = await readStoredAssetBytes(pieceHarnessOutcomePath(job));
  if (!bytes) return null;
  let record: unknown;
  try {
    record = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return null;
  }
  const parsed = pieceHarnessOutcomeSchema.safeParse(record);
  return parsed.success ? parsed.data : null;
}

/** Stores a carousel's later slides and the outcome record of a piece job. */
async function storePieceHarnessOutcome(
  job: { projectId: string; id: string },
  piece: Omit<
    PieceHarnessOutcome,
    "seedCaption" | "extraSlides" | "visibleText"
  > & {
    frames: readonly { png: Buffer; visibleText: string }[];
    visibleText?: string[];
  },
  seedCaption: string | null,
  token: string,
): Promise<void> {
  const objectPath = studioObjectPath(job);
  const extraSlides: PieceHarnessOutcome["extraSlides"] = [];
  for (const [index, frame] of piece.frames.entries()) {
    if (index === 0) continue;
    const blob = await putStudioBlob(
      `${objectPath}-slide-${index + 1}`,
      frame.png,
      "image/png",
      token,
    );
    extraSlides.push({ blobPathname: blob.pathname });
  }
  const outcome: PieceHarnessOutcome = {
    mode: piece.mode,
    archetypeUsed: piece.archetypeUsed,
    copy: piece.copy,
    script: piece.script,
    hookLine: piece.hookLine,
    crossPostCaptions: piece.crossPostCaptions,
    ...(piece.video ? { video: piece.video } : {}),
    ...(piece.reviewFindings ? { reviewFindings: piece.reviewFindings } : {}),
    seedCaption,
    extraSlides,
    visibleText:
      piece.visibleText ?? piece.frames.map((frame) => frame.visibleText),
  };
  await putStudioBlob(
    pieceHarnessOutcomePath(job),
    Buffer.from(JSON.stringify(outcome), "utf8"),
    "application/json",
    token,
  );
}

async function loadHarnessReferenceAssets(input: {
  workspaceId: string;
  userId: string;
  organizationId: string | null;
  referenceFileIds: readonly string[];
  referenceFileActor?: FileActor;
  namedReferenceFiles?: readonly NamedHarnessReferenceFile[];
  initialAssets?: Readonly<Record<string, Buffer>>;
  initialAssetDescriptions?: Readonly<Record<string, string>>;
}): Promise<{
  assets: Record<string, Buffer>;
  assetDescriptions: Record<string, string>;
}> {
  const assets: Record<string, Buffer> = { ...(input.initialAssets ?? {}) };
  const assetDescriptions: Record<string, string> = {
    ...(input.initialAssetDescriptions ?? {}),
  };
  const named = input.namedReferenceFiles ?? [];
  if (named.length === 0 && input.referenceFileIds.length === 0) {
    return { assets, assetDescriptions };
  }
  const { default: sharp } = await import("sharp");
  const actor: FileActor = input.referenceFileActor ?? {
    userId: input.userId,
    organizationId: input.organizationId,
    kind: "soko_bot",
  };
  const seenFileIds = new Set<string>();
  // One logo file may stand under two names (`logo.png` and `logo-dark.png`).
  const namedPngs = new Map<string, Buffer>();
  for (const item of named) {
    const fileId = item.fileId.trim();
    if (!fileId || !CREATIVE_SAFE_ASSET_NAME.test(item.name)) continue;
    if (Object.hasOwn(assets, item.name)) continue;
    try {
      let png = namedPngs.get(fileId);
      if (!png) {
        const downloaded = await downloadStudioFileReference(
          input.workspaceId,
          fileId,
          actor,
        );
        png = await sharp(downloaded.bytes).png().toBuffer();
        namedPngs.set(fileId, png);
      }
      assets[item.name] = png;
      const desc = item.description.replace(/\s+/g, " ").trim().slice(0, 160);
      if (desc) {
        assetDescriptions[item.name] = desc;
      }
      seenFileIds.add(fileId);
    } catch (error) {
      emitCoreWarning(
        {
          operation: "image_studio.creative_harness_asset",
          workspaceId: input.workspaceId,
          assetName: item.name,
          fileId,
        },
        {
          message:
            "Skipped optional creative harness reference asset that failed to load",
          why: "Reference file download or PNG conversion threw",
          fix: "Harness continues with remaining assets.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }
  let refIndex = 1;
  for (const rawFileId of input.referenceFileIds) {
    const fileId = rawFileId.trim();
    if (!fileId || seenFileIds.has(fileId)) continue;
    while (Object.hasOwn(assets, `ref-${refIndex}.png`)) {
      refIndex += 1;
    }
    const name = `ref-${refIndex}.png`;
    refIndex += 1;
    try {
      const downloaded = await downloadStudioFileReference(
        input.workspaceId,
        fileId,
        actor,
      );
      assets[name] = await sharp(downloaded.bytes).png().toBuffer();
      seenFileIds.add(fileId);
    } catch (error) {
      emitCoreWarning(
        {
          operation: "image_studio.creative_harness_asset",
          workspaceId: input.workspaceId,
          assetName: name,
          fileId,
        },
        {
          message:
            "Skipped creative harness reference file that failed to load",
          why: "Reference file download or PNG conversion threw",
          fix: "Harness continues with remaining assets.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }
  return { assets, assetDescriptions };
}

/**
 * Reserves a durable Studio job for the Creative Sandbox Harness, settles
 * immediately with a 0-credit stub in eval workspaces, and otherwise runs the
 * 2-option coding-agent loop asynchronously in `waitUntil`, storing private
 * artifacts (PNG, source HTML, manifest JSON) and settling actual metered
 * credits clamped to `[1, maxCreditsQuote]`.
 */
export async function createCreativeHarnessJob(
  input: CreateCreativeHarnessJobInput,
) {
  const access = await requireProjectAccess(input);
  const token = requireStudioBlobToken();
  const scope = input.scope ?? createNetworkScope("mainnet");
  const env = getEnv();
  const maxUsd = input.maxUsd ?? env.CMO_CREATIVE_HARNESS_MAX_USD;
  const maxCreditsQuote = creativeHarnessQuoteCredits(maxUsd);
  const isEval = await isEvalWorkspaceNow(prisma, input.workspaceId);
  const dimensions = creativeHarnessDimensions(
    input.aspectRatio,
    input.channel,
  );
  const settings: ImageJobSettings = {
    ...DEFAULT_SETTINGS,
    outputFormat: "png",
    ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
  };

  const { job, created } = await reserveJob({
    ...input,
    settings,
    model: CREATIVE_HARNESS_MODEL,
    kind: ProjectImageJobKind.GENERATE,
    sessionId: null,
    parentAssetId: null,
    referenceAssetIds: [],
    referenceFileIds: input.referenceFileIds ?? [],
    organizationId: access.organizationId,
    chargedCredits: isEval ? 0 : maxCreditsQuote,
  });
  if (!created) return job;

  if (isEval) {
    try {
      const stub = await stubImage(job.id);
      const png = Buffer.from(stub.bytes);
      const checksum = crypto.createHash("sha256").update(png).digest("hex");
      const objectPath = studioObjectPath(job);
      const blob = await putStudioBlob(
        `${objectPath}-${checksum.slice(0, 16)}`,
        png,
        "image/png",
        token,
      );
      const imageDimensions = readImageDimensionsFromBytes(png) ?? dimensions;
      if (input.piece) {
        const slides = Math.max(1, input.piece.slideCount ?? 1);
        await storePieceHarnessOutcome(
          job,
          {
            mode: input.piece.mode,
            archetypeUsed: "swiss_editorial_poster",
            copy: {
              ...input.piece.seedCopy,
              caption: input.piece.seedCopy?.caption?.trim() || input.prompt,
            },
            frames: Array.from({ length: slides }, () => ({
              png,
              visibleText: "",
            })),
          },
          input.piece.seedCopy?.caption?.trim() || null,
          token,
        );
      }
      const delivered = await insertAsset({
        settlement: null,
        isRender: false,
        startsRender: false,
        scope,
        job: {
          ...job,
          chargedCents: 0n,
          organizationId: access.organizationId,
        },
        blobPathname: blob.pathname,
        contentType: "image/png",
        mediaType: ProjectImageMediaType.IMAGE,
        aiGenerated: true,
        durationSeconds: null,
        width: imageDimensions.width,
        height: imageDimensions.height,
        bytes: png.byteLength,
        checksum,
      });
      if (delivered) {
        waitUntil(
          runAsBackgroundWork(() =>
            publishStudioAssetToFiles({
              assetId: delivered.assetId,
              jobId: job.id,
              workspaceId: job.workspaceId,
              organizationId: access.organizationId,
              userId: input.userId,
              prompt: job.prompt,
              bytes: png,
              contentType: "image/png",
            }),
          ),
        );
        nudgeCmoMonth(job.id);
      }
      return await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
    } catch {
      await failImageJob(scope, job.id, "creative_harness_failed");
      return await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
    }
  }

  const harnessChain: CreativeHarnessChainBudget = input.harnessChain ?? {
    startedAtMs: Date.now(),
  };

  waitUntil(
    runAsBackgroundWork(async () => {
      let harnessSettledUsd = 0;
      try {
        const remainingBudgetMs =
          (harnessChain.lambdaBudgetMs ?? CREATIVE_HARNESS_LAMBDA_BUDGET_MS) -
          (Date.now() - harnessChain.startedAtMs);
        const timeoutMs = Math.min(
          CREATIVE_HARNESS_DEFAULT_TIMEOUT_MS,
          Math.max(CREATIVE_HARNESS_MIN_TIMEOUT_MS, remainingBudgetMs),
        );
        const { assets, assetDescriptions } = await loadHarnessReferenceAssets({
          workspaceId: input.workspaceId,
          userId: input.userId,
          organizationId: access.organizationId,
          referenceFileIds: input.referenceFileIds ?? [],
          referenceFileActor: input.referenceFileActor,
          namedReferenceFiles: input.namedReferenceFiles,
          initialAssets: input.assets,
          initialAssetDescriptions: input.assetDescriptions,
        });
        const cachedCast = await loadBrandCastForProject(input.projectId);
        const castCharacter = pickBrandCastCharacter(
          cachedCast,
          job.idempotencyKey ?? job.id,
          input.piece?.angle ?? null,
        );
        attachBrandCastPoseAssets(castCharacter, assets, assetDescriptions);
        const shared = {
          jobId: job.id,
          brief: input.prompt,
          channel: input.channel,
          width: dimensions.width,
          height: dimensions.height,
          allowPhoto: input.allowPhoto ?? true,
          brand: input.brand,
          assets,
          ...(Object.keys(assetDescriptions).length > 0
            ? { assetDescriptions }
            : {}),
          maxUsd,
          timeoutMs,
        };
        const piece = input.piece
          ? await runPieceHarness({ ...shared, ...input.piece })
          : null;
        const result = piece
          ? { ...piece, ...piece.frames[0]! }
          : await runCreativeHarness({
              ...shared,
              headline: input.headline,
              captionContext: input.captionContext,
              designKind: input.designKind,
            });
        harnessSettledUsd = result.settledUsd;
        const checksum = result.hash;
        const objectPath = studioObjectPath(job);
        if (piece) {
          await storePieceHarnessOutcome(
            job,
            piece,
            input.piece?.seedCopy?.caption?.trim() || null,
            token,
          );
        }
        await putStudioBlob(
          `${objectPath}-source.html`,
          Buffer.from(
            piece
              ? piece.frames
                  .map((frame) => frame.html)
                  .join("\n<!-- next slide -->\n")
              : result.html,
            "utf8",
          ),
          "text/html; charset=utf-8",
          token,
        );
        await putStudioBlob(
          `${objectPath}-manifest.json`,
          Buffer.from(JSON.stringify(result.manifest, null, 2), "utf8"),
          "application/json",
          token,
        );
        const blob = await putStudioBlob(
          `${objectPath}-${checksum.slice(0, 16)}`,
          result.png,
          "image/png",
          token,
        );
        const meteredCredits = usdToCreditsRoundedUp(
          result.totalUsd,
          getEnv().SOKO_BOT_CREDITS_PER_USD,
        );
        const settledCredits = input.platformPaid
          ? 0
          : Math.min(maxCreditsQuote, Math.max(1, meteredCredits));
        const delivered = await insertAsset({
          settlement: null,
          isRender: false,
          startsRender: false,
          scope,
          job: {
            ...job,
            chargedCents: convertCreditsToCents(settledCredits),
            organizationId: access.organizationId,
          },
          blobPathname: blob.pathname,
          contentType: "image/png",
          mediaType: ProjectImageMediaType.IMAGE,
          aiGenerated: true,
          durationSeconds: null,
          width: result.width,
          height: result.height,
          bytes: result.png.byteLength,
          checksum,
        });
        if (!delivered) throw new Error("The creative harness job is closed");
        await publishStudioAssetToFiles({
          assetId: delivered.assetId,
          jobId: job.id,
          workspaceId: job.workspaceId,
          organizationId: access.organizationId,
          userId: input.userId,
          prompt: job.prompt,
          bytes: result.png,
          contentType: "image/png",
        }).catch((publishError: unknown) => {
          emitCoreWarning(
            {
              operation: "creative_harness_publish",
              imageJobs: [{ id: job.id }],
            },
            {
              message: "Could not publish creative harness PNG to Files",
              why: "publishStudioAssetToFiles threw after settlement",
              fix: "The asset stays in Studio and is copied lazily when read.",
            },
            { failure: messageSafeErrorFields(publishError) },
          );
        });
        nudgeCmoMonth(job.id, { harnessChain });
      } catch (error) {
        emitCoreWarning(
          {
            operation: "creative_harness_job",
            imageJobs: [{ id: job.id }],
          },
          {
            message: "Creative harness job failed",
            why: "The creative harness did not produce an accepted PNG",
            fix: "Marked failed with 0 Studio credits charged; calendar slots fall back to the standard media pipeline.",
          },
          {
            failure: messageSafeErrorFields(error),
            ...harnessFailureFields(error, harnessSettledUsd),
          },
        );
        await failImageJob(
          scope,
          job.id,
          "creative_harness_failed",
          undefined,
          undefined,
          {
            harnessChain,
          },
        );
      }
    }),
  );

  return job;
}

async function selectedShortVideoPresenter(
  input: CreateShortVideoHarnessJobInput,
  signal: AbortSignal,
) {
  const choice = input.direction?.presenter;
  if (!choice) return null;
  let portrait: Uint8Array;
  if (choice.kind === "stock") {
    const stock = findTalkingVideoPresenter(choice.id);
    if (!stock) throw new Error("Unknown short video presenter.");
    const response = await fetch(stock.imageUrl, {
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    const size = Number(response.headers.get("content-length"));
    if (
      !response.ok ||
      !(size > 0 && size <= LIMITS.IMAGE_STUDIO_MAX_ASSET_BYTES)
    ) {
      await response.body?.cancel();
      throw new Error("Stock portrait unavailable.");
    }
    portrait = new Uint8Array(await response.arrayBuffer());
  } else {
    const current = await prisma.project.findUnique({
      where: { id: input.projectId },
      select: { presenterFileId: true, presenterConsentAt: true },
    });
    if (
      current?.presenterFileId !== choice.fileId ||
      current.presenterConsentAt?.getTime() !== choice.consentAt.getTime()
    )
      throw new Error("Presenter consent has changed.");
    portrait = (
      await downloadStudioFileReference(
        input.workspaceId,
        choice.fileId,
        choice.actor,
      )
    ).bytes;
  }
  const { default: sharp } = await import("sharp");
  return {
    id: choice.kind === "stock" ? choice.id : "owner",
    name: "Presenter",
    role: "host",
    vibe: "natural",
    voice: input.direction?.voice ?? DEFAULT_TALKING_VIDEO_VOICE,
    portraitPng: await sharp(portrait)
      .rotate()
      .resize(1080, 1920, { fit: "cover" })
      .png()
      .toBuffer(),
  };
}

export interface CreateShortVideoHarnessJobInput
  extends Pick<
    CreateImageJobInput,
    | "projectId"
    | "workspaceId"
    | "userId"
    | "prompt"
    | "experimentArm"
    | "idempotencyKey"
    | "forCmoMonth"
    | "platformPaid"
    | "monthConcurrency"
    | "referenceFileIds"
    | "referenceFileActor"
  > {
  direction?: {
    talking: boolean;
    music: boolean;
    broll: boolean;
    voice?: string;
    presenter?: CreateTalkingVideoJobInput["presenter"];
  };
  scope?: MainnetScope;
  channel?: string | null;
  angle?: string | null;
  trendFormat?: string | null;
  seedCaption?: string | null;
  crossPostCaptions?: PieceHarnessOutcome["crossPostCaptions"];
  seedScript?: string | null;
  seedHook?: string | null;
  languageCode?: string | null;
  verifiedFacts: readonly string[];
  recentPieces?: readonly string[];
  brand?: CreativeHarnessBrandContext | null;
  audience?: string | null;
  namedReferenceFiles?: readonly NamedHarnessReferenceFile[];
  brandVideoFileIds?: readonly string[];
  /** The brand site's pages closest to this video, for the director's capture_page. */
  sitePages?: readonly ShortVideoSitePage[];
  /** The owner's reviewer's note for this remake. */
  ownerDirection?: string | null;
  maxUsd?: number;
  harnessChain?: CreativeHarnessChainBudget;
}

const SHORT_VIDEO_HARNESS_DEFAULT_MAX_USD = 2.2;

/**
 * Reserves a durable Studio job for the Short Video Piece Harness (vertical
 * 9:16 Reels, TikToks, and YouTube Shorts with persistent Brand Cast
 * characters, live ugcformats.com blueprints, audio-first ElevenLabs
 * voiceover, per-beat HeyGen Avatar 6 Turbo lip-sync, real moving B-roll, and
 * multimodal Gemini + Claude Creative Director review).
 *
 * Fails cleanly to `creative_harness_failed` so calendar slots fall back
 * transparently to the legacy short/talking video path if anything fails.
 */
export async function createShortVideoHarnessJob(
  input: CreateShortVideoHarnessJobInput,
) {
  const startedAtMs = Date.now();
  const access = await requireProjectAccess(input);
  const token = requireStudioBlobToken();
  const scope = input.scope ?? createNetworkScope("mainnet");
  const env = getEnv();
  const maxUsd =
    input.maxUsd ??
    Math.max(
      env.CMO_CREATIVE_HARNESS_MAX_USD,
      SHORT_VIDEO_HARNESS_DEFAULT_MAX_USD,
    );
  const maxCreditsQuote = creativeHarnessQuoteCredits(maxUsd);
  const isEval = await isEvalWorkspaceNow(prisma, input.workspaceId);
  const settings: ImageJobSettings = {
    ...DEFAULT_SETTINGS,
    outputFormat: "png",
    aspectRatio: "9:16",
  };

  const { job, created } = await reserveJob({
    ...input,
    settings,
    model: CREATIVE_HARNESS_MODEL,
    kind: ProjectImageJobKind.GENERATE,
    sessionId: null,
    parentAssetId: null,
    referenceAssetIds: [],
    referenceFileIds: input.referenceFileIds ?? [],
    presenterConsentAt:
      input.direction?.presenter?.kind === "file"
        ? input.direction.presenter.consentAt
        : undefined,
    organizationId: access.organizationId,
    chargedCredits: isEval ? 0 : maxCreditsQuote,
  });
  if (!created) return job;

  if (isEval) {
    try {
      const stub = await stubVideo();
      const mp4 = Buffer.from(stub.bytes);
      const checksum = crypto.createHash("sha256").update(mp4).digest("hex");
      const objectPath = studioObjectPath(job);
      const blob = await putStudioBlob(
        `${objectPath}-${checksum.slice(0, 16)}.mp4`,
        mp4,
        "video/mp4",
        token,
      );
      const caption =
        input.seedCaption?.trim() || input.prompt.trim() || "Video preview";
      const hookLine = (input.seedHook?.trim() || caption).slice(0, 48);
      const script = input.seedScript?.trim() || caption;
      await storePieceHarnessOutcome(
        job,
        {
          mode: "still",
          archetypeUsed: "short_video_harness",
          crossPostCaptions: input.crossPostCaptions,
          script: pieceHarnessOutcomeSchema.shape.script
            .unwrap()
            .catch("This is a preview of the short video.")
            .parse(script),
          hookLine,
          copy: { caption, headline: hookLine },
          frames: [{ png: Buffer.alloc(0), visibleText: hookLine }],
        },
        input.seedCaption?.trim() || null,
        token,
      );
      const delivered = await insertAsset({
        settlement: null,
        isRender: false,
        startsRender: false,
        scope,
        job: {
          ...job,
          chargedCents: 0n,
          organizationId: access.organizationId,
        },
        blobPathname: blob.pathname,
        contentType: "video/mp4",
        mediaType: ProjectImageMediaType.VIDEO,
        aiGenerated: true,
        durationSeconds: 12,
        width: 1080,
        height: 1920,
        bytes: mp4.byteLength,
        checksum,
      });
      if (delivered) {
        waitUntil(
          runAsBackgroundWork(() =>
            publishStudioAssetToFiles({
              assetId: delivered.assetId,
              jobId: job.id,
              workspaceId: job.workspaceId,
              organizationId: access.organizationId,
              userId: input.userId,
              prompt: job.prompt,
              bytes: mp4,
              contentType: "video/mp4",
            }),
          ),
        );
        nudgeCmoMonth(job.id);
      }
      return await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
    } catch {
      await failImageJob(scope, job.id, "creative_harness_failed");
      return await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
    }
  }

  const harnessChain: CreativeHarnessChainBudget = input.harnessChain ?? {
    startedAtMs,
  };
  const deadlineMs = Math.min(
    startedAtMs + SHORT_VIDEO_HARNESS_TIMEOUT_MS,
    harnessChain.startedAtMs +
      (harnessChain.lambdaBudgetMs ?? CREATIVE_HARNESS_LAMBDA_BUDGET_MS),
  );

  // Counted before this returns, so the next Project's pass sees it.
  const leaveRun = enterShortVideoRun();
  waitUntil(
    runAsBackgroundWork(async () => {
      const ledger = new CreativeBudgetLedger(maxUsd);
      let harnessSettledUsd = 0;
      try {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs <= 0) {
          throw new Error("Short video deadline expired before preparation.");
        }
        const runSignal = AbortSignal.timeout(remainingMs);
        // The render sandbox before anything paid: an outage ends the job
        // before Brand Cast or the format ranking spends (Core never renders).
        const { result, ugcFormat, character } = await withCreativeRenderer(
          async (renderer) => {
            const referenceShortVideos = input.direction !== undefined;
            const loadCast = () =>
              input.brand?.businessName
                ? ensureBrandCastForProject({
                    projectId: input.projectId,
                    businessName: input.brand.businessName,
                    website: input.brand.website ?? null,
                    brandSummary: input.brand.brandSummary ?? null,
                    audience: input.audience ?? null,
                    voiceTone: input.brand.voiceTone ?? null,
                    designDirection: input.brand.designDirection ?? null,
                    colours: input.brand.colours,
                    ledger,
                    signal: runSignal,
                  })
                : Promise.resolve([]);
            const [{ assets, assetDescriptions }, videoAssets, parallelCast] =
              await Promise.all([
                loadHarnessReferenceAssets({
                  workspaceId: input.workspaceId,
                  userId: input.userId,
                  organizationId: access.organizationId,
                  referenceFileIds: input.referenceFileIds ?? [],
                  namedReferenceFiles: input.namedReferenceFiles,
                }),
                loadHarnessBrandVideos({
                  workspaceId: input.workspaceId,
                  userId: input.userId,
                  organizationId: access.organizationId,
                  fileIds: input.brandVideoFileIds ?? [],
                }),
                referenceShortVideos ? null : loadCast(),
              ]);
            const recentShortJobs = await prisma.projectImageJob
              .findMany({
                where: {
                  projectId: input.projectId,
                  model: CREATIVE_HARNESS_MODEL,
                  status: ProjectImageJobStatus.SUCCEEDED,
                  id: { not: job.id },
                  asset: { is: { contentType: "video/mp4" } },
                },
                orderBy: { createdAt: "desc" },
                take: RECENT_SHORT_VIDEOS,
                select: { id: true, projectId: true },
              })
              .catch(() => []);
            // Newest first.
            const recentOutcomes = (
              await Promise.all(
                (Array.isArray(recentShortJobs) ? recentShortJobs : []).map(
                  (recent) => readPieceHarnessOutcome(recent).catch(() => null),
                ),
              )
            ).filter((outcome) => outcome !== null);
            const recentFormatIds = recentOutcomes
              .slice(0, 2)
              .map((outcome) => outcome.archetypeUsed);
            const brandContext = [
              input.brand?.businessName,
              input.brand?.brandSummary,
              input.audience,
            ]
              .map((v) => v?.trim())
              .filter((v): v is string => Boolean(v))
              .join(" — ");

            const selected = input.direction
              ? await resolveShortVideoReference({
                  channel: input.channel ?? undefined,
                  brief: [
                    input.prompt,
                    input.angle,
                    input.trendFormat,
                    input.seedScript,
                  ]
                    .filter(Boolean)
                    .join(" "),
                  brand: [
                    brandContext,
                    input.brand?.voiceTone,
                    input.brand?.designDirection,
                  ]
                    .filter(Boolean)
                    .join(" "),
                  presenter: input.direction.talking,
                  video: Object.keys(videoAssets).length > 0,
                  phone: Object.keys(assets).some((name) =>
                    name.startsWith("mobile-site-"),
                  ),
                  recent: recentFormatIds,
                  budgetUsd: ledger.remainingUsd(),
                  ledger,
                  music: input.direction.music,
                  signal: runSignal,
                }).catch((error: unknown) => {
                  emitCoreWarning(
                    { operation: "image_studio.reference_selection" },
                    {
                      message: "Video library unavailable",
                      why: "The reference lookup failed.",
                      fix: "Check the format store. This edit uses the UGC catalog.",
                      cause: error,
                    },
                  );
                  return null;
                })
              : null;
            runSignal.throwIfAborted();
            const selectedPresenter = referenceShortVideos
              ? await selectedShortVideoPresenter(input, runSignal)
              : null;
            const brandCast =
              parallelCast ??
              (!selectedPresenter && input.direction?.talking
                ? await loadCast()
                : []);

            // Compute the harness timeout AFTER cold-path Brand Cast generation so
            // the video run never overshoots the Lambda budget and gets hard-killed.
            if (deadlineMs - Date.now() < 45_000) {
              throw new Error(
                "Insufficient Lambda budget remaining after Brand Cast setup",
              );
            }

            const character =
              selectedPresenter ??
              pickBrandCastCharacter(
                brandCast,
                job.idempotencyKey ?? job.id,
                input.angle ?? null,
                recentOutcomes.flatMap((outcome) =>
                  outcome.video?.presenterId ? [outcome.video.presenterId] : [],
                ),
              );
            if (selected?.reference.needsPresenter && !character)
              throw new Error(
                "No presenter available for the selected reference.",
              );
            const closing =
              selected?.closing ??
              pickShortVideoClosing({
                hasCharacter: Boolean(character),
                recent: recentOutcomes.flatMap(
                  (outcome) => outcome.video?.closing ?? [],
                ),
              });
            const ugcFormat = selected
              ? null
              : await resolveUgcFormatForPiece({
                  brief: input.prompt,
                  brandContext: brandContext || null,
                  language: input.languageCode ?? "en",
                  hasCharacter: Boolean(character),
                  hasWebsiteVideo: Object.keys(videoAssets).length > 0,
                  recentFormatIds,
                  recentHookTypes: recentOutcomes
                    .slice(0, 3)
                    .flatMap(
                      (outcome) => outcome.video?.hookTypes.slice(0, 1) ?? [],
                    ),
                  recentExampleSlugs: recentOutcomes.flatMap(
                    (outcome) => outcome.video?.exampleSlugs ?? [],
                  ),
                  signal: AbortSignal.timeout(UGC_LOOKUP_BUDGET_MS),
                }).catch(() => null);

            const result = await runShortVideoPieceHarness({
              renderer,
              jobId: job.id,
              brief: input.prompt,
              channel: input.channel,
              angle: input.angle ?? null,
              trendFormat: input.trendFormat ?? null,
              seedCaption: input.seedCaption ?? null,
              seedScript: input.seedScript ?? null,
              seedHook: input.seedHook ?? null,
              languageCode: input.languageCode,
              verifiedFacts: input.verifiedFacts,
              recentPieces: input.recentPieces,
              closing,
              ownerDirection: input.ownerDirection ?? null,
              recentHooks: recentOutcomes.flatMap(
                (outcome) => outcome.hookLine ?? [],
              ),
              brand: input.brand,
              ugcFormat,
              referenceShortVideos,
              reference: selected?.reference,
              allowBroll: input.direction?.broll,
              ...(input.sitePages?.length
                ? { sitePages: input.sitePages }
                : {}),
              brandCharacter: character
                ? {
                    id: character.id,
                    name: character.name,
                    role: character.role,
                    vibe: character.vibe,
                    voice: character.voice,
                    portraitPng: character.portraitPng,
                  }
                : null,
              assets,
              ...(Object.keys(assetDescriptions).length > 0
                ? { assetDescriptions }
                : {}),
              ...(Object.keys(videoAssets).length > 0 ? { videoAssets } : {}),
              loadMusicAudio:
                input.direction?.music === false
                  ? undefined
                  : () =>
                      ensureBrandMusicBedForProject({
                        reference: selected?.music,
                        projectId: input.projectId,
                        signal: runSignal,
                        deadlineMs,
                        ledger,
                        ...(input.brand
                          ? {
                              brand: {
                                voiceTone: input.brand.voiceTone ?? null,
                              },
                            }
                          : {}),
                      }),
              maxUsd,
              ledger,
              deadlineMs,
              signal: runSignal,
              prepareVoiceover: async ({ voiceover, character: chosen }) => {
                const voice =
                  input.direction?.voice ??
                  chosen?.voice ??
                  DEFAULT_TALKING_VIDEO_VOICE;
                const tts = await speakVoiceover({
                  text: voiceover,
                  voice,
                  languageCode: input.languageCode ?? undefined,
                  signal: runSignal,
                });
                const voiceoverAudio = Buffer.from(tts.bytes);
                const durationSeconds =
                  tts.durationSeconds ??
                  Math.max(4, voiceoverAudio.byteLength / MP3_BYTES_PER_SECOND);
                return {
                  voiceoverAudio,
                  durationSeconds,
                  wordTimings: tts.words,
                  sentenceTimings: tts.sentences,
                  costUsd: tts.costUsd,
                };
              },
              prepareAudioAndCharacter: async ({
                usesTalkingCharacter,
                talkingWindows,
                clipCache,
                character: chosen,
                existingVoiceover,
                waitMs,
              }) => {
                if (
                  !usesTalkingCharacter ||
                  !chosen?.portraitPng ||
                  !existingVoiceover ||
                  talkingWindows.length === 0
                ) {
                  return { costUsd: 0 };
                }
                const generated = await generateShortVideoHeyGenClips({
                  portraitPng: chosen.portraitPng,
                  voiceoverMp3: existingVoiceover.audio,
                  voiceoverDurationSec: existingVoiceover.durationSeconds,
                  talkingWindows,
                  clipCache,
                  waitMs,
                  signal: runSignal,
                });
                return {
                  talkingCharacterClips: generated.clips,
                  costUsd: generated.costUsd,
                };
              },
            });
            return { result, ugcFormat, character };
          },
          { jobId: job.id, signal: runSignal, timeoutMs: remainingMs },
        );

        harnessSettledUsd = result.settledUsd;
        const checksum = crypto
          .createHash("sha256")
          .update(result.mp4)
          .digest("hex");
        const objectPath = studioObjectPath(job);
        await storePieceHarnessOutcome(
          job,
          {
            mode: "still",
            archetypeUsed:
              result.manifest.reference?.id ??
              ugcFormat?.id ??
              "short_video_harness",
            video: {
              presenterId: character?.id ?? null,
              closing: result.closing,
              hookTypes: (ugcFormat?.liveExamples ?? []).flatMap((example) =>
                example.hookType ? [example.hookType] : [],
              ),
              exampleSlugs: (ugcFormat?.liveExamples ?? []).map(
                (example) => example.slug,
              ),
            },
            script: result.script.voiceover,
            hookLine: result.script.hook,
            crossPostCaptions: input.crossPostCaptions,
            copy: {
              caption: result.script.caption,
              headline: result.script.hook,
            },
            frames: [],
            visibleText: result.visibleText,
            ...(result.reviewFindings
              ? { reviewFindings: result.reviewFindings }
              : {}),
          },
          input.seedCaption?.trim() || null,
          token,
        );
        await putStudioBlob(
          `${objectPath}-manifest.json`,
          Buffer.from(JSON.stringify(result.manifest, null, 2), "utf8"),
          "application/json",
          token,
        );
        await putStudioBlob(
          `${objectPath}-sheet.png`,
          result.contactSheetPng,
          "image/png",
          token,
        );
        const blob = await putStudioBlob(
          `${objectPath}-${checksum.slice(0, 16)}.mp4`,
          result.mp4,
          "video/mp4",
          token,
        );
        const meteredCredits = usdToCreditsRoundedUp(
          result.totalUsd,
          getEnv().SOKO_BOT_CREDITS_PER_USD,
        );
        // A held cut is free, as a failed run was: the owner never pays for
        // a video no review passed, even once Alexa lets it out.
        const settledCredits =
          result.reviewFindings || input.platformPaid
            ? 0
            : Math.min(maxCreditsQuote, Math.max(1, meteredCredits));
        const delivered = await insertAsset({
          settlement: null,
          isRender: false,
          startsRender: false,
          scope,
          job: {
            ...job,
            chargedCents: convertCreditsToCents(settledCredits),
            organizationId: access.organizationId,
          },
          blobPathname: blob.pathname,
          contentType: "video/mp4",
          mediaType: ProjectImageMediaType.VIDEO,
          aiGenerated: true,
          durationSeconds: Math.max(1, Math.round(result.durationSeconds)),
          width: result.manifest.width,
          height: result.manifest.height,
          bytes: result.mp4.byteLength,
          checksum,
        });
        if (!delivered) {
          throw new Error("The short video harness job is closed");
        }
        await publishStudioAssetToFiles({
          assetId: delivered.assetId,
          jobId: job.id,
          workspaceId: job.workspaceId,
          organizationId: access.organizationId,
          userId: input.userId,
          prompt: job.prompt,
          bytes: result.mp4,
          contentType: "video/mp4",
        }).catch((publishError: unknown) => {
          emitCoreWarning(
            {
              operation: "short_video_harness_publish",
              imageJobs: [{ id: job.id }],
            },
            {
              message: "Could not publish short video harness MP4 to Files",
              why: "publishStudioAssetToFiles threw after settlement",
              fix: "The asset stays in Studio and is copied lazily when read.",
            },
            { failure: messageSafeErrorFields(publishError) },
          );
        });
        if (result.reviewFindings) {
          emitCoreWarning(
            {
              operation: "short_video_harness_held",
              imageJobs: [{ id: job.id }],
            },
            {
              message: "Short video held for human review",
              why: "No cut passed review, so the least flawed one was delivered",
              fix: "Its post stays a draft in the Alexa review queue until a reviewer approves or regenerates it.",
            },
            {
              findings: result.reviewFindings
                .slice(0, 4)
                .map((finding) => finding.slice(0, 200)),
            },
          );
        }
        nudgeCmoMonth(job.id, { harnessChain });
      } catch (error) {
        emitCoreWarning(
          {
            operation: "short_video_harness_job",
            imageJobs: [{ id: job.id }],
          },
          {
            message: "Short video harness job failed",
            why: "The short video harness did not produce an accepted MP4",
            fix: "Marked failed with 0 Studio credits charged; calendar slots fall back to the legacy short/talking video pipeline.",
          },
          {
            failure: messageSafeErrorFields(error),
            ...harnessFailureFields(
              error,
              Math.max(harnessSettledUsd, ledger.settledUsd()),
            ),
          },
        );
        await failImageJob(
          scope,
          job.id,
          // An outage is not one of the piece's two tries (`cmoSlotAction`).
          isHarnessOutage(error)
            ? HARNESS_OUTAGE_REASON
            : "creative_harness_failed",
          undefined,
          undefined,
          { harnessChain },
        );
      }
    }).finally(leaveRun),
  );

  return job;
}

/**
 * Create (or replay) a job and, when this caller owns the lease, send it.
 */
export async function createImageJob(requested: CreateImageJobInput) {
  const makeRealistic = requested.route === "make_realistic";
  const input = makeRealistic
    ? {
        ...requested,
        brandReferenceCount: 0,
        referenceAssetIds: [],
        referenceFileIds: [],
        referenceLibraryIds: [],
        useProductCutout: false,
        styleLayoutOnly: false,
      }
    : requested;
  const access = await requireProjectAccess({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
  });

  // Checked before anything is reserved or sent, because the alternative is
  // paying fal for an image that then has nowhere it is allowed to go. The
  // first version of this bug did exactly that: generations completed at the
  // provider and were lost at settlement.
  requireStudioBlobToken();

  // Chat can request exact placement before it knows whether the photo has alpha.
  // Choose the route before quoting or reserving the single delivery.
  let chatCutout = false;
  if (
    input.preferProductCutout &&
    !dropsRequiredCopy(input.studioImageIntent, input.exportHeadline) &&
    !makeRealistic &&
    input.product &&
    input.referenceFileActor &&
    isUserFileActor(input.referenceFileActor) &&
    input.referenceFileIds?.length === 1 &&
    !input.brandReferenceCount &&
    !(await isEvalWorkspaceNow(prisma, input.workspaceId))
  ) {
    const validSource =
      input.parentAssetId === null
        ? input.referenceAssetIds.length === 0
        : input.referenceAssetIds.length === 1 &&
          input.referenceAssetIds[0] === input.parentAssetId;
    if (validSource) {
      const photo = await downloadStudioFileReference(
        input.workspaceId,
        input.referenceFileIds[0],
        input.referenceFileActor,
      );
      try {
        await validateStudioProductCutout(photo.bytes);
        chatCutout = true;
      } catch (error) {
        if (!(error instanceof HTTPException) || error.status !== 422)
          throw error;
      }
    }
  }
  if (
    input.useProductCutout &&
    (!isUserFileActor(input.referenceFileActor) ||
      input.referenceFileIds?.length !== 1 ||
      input.referenceAssetIds.length !== 0 ||
      input.parentAssetId !== null)
  ) {
    throw unprocessableEntity(
      "Choose one transparent PNG product photo to create a new ad with the original product.",
    );
  }
  const lettering = makeRealistic
    ? "overlay"
    : (input.lettering ?? (input.exportHeadline ? "ideogram" : "overlay"));
  if (lettering === "ideogram" && !input.exportHeadline) {
    throw unprocessableEntity(
      "Choose an approved headline for Ideogram lettering.",
    );
  }
  const startsLettering =
    lettering === "ideogram" && input.modelId !== "ideogram-v3";
  const requestedModelId = makeRealistic
    ? "recraft-v4-1-text-to-vector"
    : startsLettering
      ? "gemini-pro"
      : input.modelId;
  // A library style is a reference too: without it the job takes the model's
  // generate endpoint, which refuses the reference it is then sent.
  if (
    input.brandReferenceCount &&
    (input.brandReferenceCount > (input.referenceFileIds?.length ?? 0) ||
      input.useProductCutout)
  ) {
    throw unprocessableEntity(
      "Brand image references must match the attached files.",
    );
  }
  const references =
    input.referenceAssetIds.length +
    (input.referenceLibraryIds?.length ?? 0) +
    (input.useProductCutout || chatCutout
      ? 0
      : (input.referenceFileIds?.length ?? 0));
  let settings: ImageJobSettings;
  try {
    settings = resolveImageSettings(
      requestedModelId,
      makeRealistic
        ? {
            ...input.settings,
            outputFormat: "png",
            seed: null,
            resolution:
              input.settings.resolution === "0.5K"
                ? "1K"
                : input.settings.resolution,
          }
        : input.settings,
      references,
    );
  } catch (error) {
    throw unprocessableEntity(
      error instanceof Error ? error.message : "Invalid image settings",
      { kind: "invalid_image_settings" },
    );
  }
  // The charge, decided here and nowhere else. Same catalog row, same function
  // and therefore the same number the composer's pre-flight estimate showed.
  let chargedCredits: number;
  let maxReferences: number;
  let letteringSettings: ImageJobSettings | undefined;
  let letteringModel: string | undefined;
  let renderSettings: ImageJobSettings | undefined;
  let renderModel: string | undefined;
  let letteringQuoteCents: bigint | undefined;
  try {
    const model = imageModel(requestedModelId);
    chargedCredits = creditsPerImage(model, settings);
    if (makeRealistic) {
      renderSettings = resolveImageSettings("gemini-pro", settings, 1);
      letteringQuoteCents = convertCreditsToCents(
        creditsPerImage(imageModel("gemini-pro"), renderSettings),
      );
      renderModel = falModelForKind(ProjectImageJobKind.EDIT, "gemini-pro");
    } else if (startsLettering) {
      letteringSettings = resolveImageSettings("ideogram-v3", settings, 1);
      letteringQuoteCents = convertCreditsToCents(
        creditsPerImage(imageModel("ideogram-v3"), letteringSettings),
      );
      letteringModel = falModelForLettering("ideogram-v3");
    } else if (
      lettering === "ideogram" &&
      (references !== 1 || input.useProductCutout)
    ) {
      throw new Error(
        "Ideogram lettering needs one delivered image reference.",
      );
    }
    maxReferences = Math.min(
      model.maxReferences,
      LIMITS.IMAGE_STUDIO_MAX_REFERENCES_PER_JOB,
    );
  } catch (error) {
    throw unprocessableEntity(
      error instanceof Error ? error.message : "Invalid image settings",
      { kind: "invalid_image_settings" },
    );
  }

  const kind =
    references > 0 ? ProjectImageJobKind.EDIT : ProjectImageJobKind.GENERATE;
  const { modelId: _modelId, ...request } = input;
  const refinesParent =
    input.parentAssetId !== null &&
    input.referenceAssetIds.includes(input.parentAssetId);
  const refinesSingleSource =
    refinesParent && input.referenceAssetIds.length === 1;
  return await reserveAndSend({
    ...request,
    useProductCutout: chatCutout || input.useProductCutout,
    reuseParentPhotoIfAvailable:
      (lettering !== "ideogram" || startsLettering) &&
      input.reuseParentPhotoIfAvailable &&
      !input.product &&
      !input.referenceFileIds?.length &&
      refinesParent &&
      references < maxReferences,
    reuseParentHeadlineIfAvailable:
      input.reuseParentHeadlineIfAvailable && refinesSingleSource,
    reuseParentBatchSlot:
      input.reuseParentBatchSlot && !input.batchId && refinesSingleSource,
    reuseParentCutout:
      (lettering !== "ideogram" || startsLettering) &&
      input.reuseParentCutout &&
      isUserFileActor(input.referenceFileActor) &&
      !input.referenceFileIds?.length &&
      refinesSingleSource,
    kind,
    model: falModelForKind(kind, requestedModelId),
    lettering,
    renderSettings,
    renderModel,
    letteringSettings,
    letteringModel,
    letteringQuoteCents,
    settings,
    organizationId: access.organizationId,
    chargedCredits,
  });
}

export interface CreateVideoJobInput {
  modelId?: string;
  /**
   * Core's month media (cmo-media-maker): its own limit at a time and no
   * hourly cap, because the approved plan already bounds how many it makes.
   * Never set from a request.
   */
  forCmoMonth?: boolean;
  /** A remake Alexa asked for, as for an image. */
  platformPaid?: boolean;
  projectId: string;
  workspaceId: string;
  userId: string;
  sessionId: string | null;
  prompt: string;
  /** Missing fields take the model's defaults. */
  settings: Partial<VideoSettings>;
  /** A gallery image to animate. Null makes a video from the prompt alone. */
  sourceAssetId: string | null;
  idempotencyKey: string;
}

/**
 * Create (or replay) a video job and, when this caller owns the lease, send it.
 *
 * The same row, lease, quote, webhook and settlement as an image: a video is one
 * more thing the studio buys from fal, so it takes the same fences against
 * buying it twice and the same charge-on-delivery.
 */
export async function createVideoJob(input: CreateVideoJobInput) {
  const access = await requireProjectAccess({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
  });
  requireStudioBlobToken();

  const hasSource = input.sourceAssetId !== null;
  let model: VideoModel;
  let settings: VideoSettings;
  let chargedCredits: number;
  try {
    model = videoModel(input.modelId, hasSource ? "image" : "text");
    settings = validateVideoSettings(
      model,
      { ...defaultVideoSettings(model), ...input.settings },
      hasSource,
    );
    chargedCredits = creditsPerVideo(model, settings);
  } catch (error) {
    throw unprocessableEntity(
      error instanceof Error ? error.message : "Invalid video settings",
      { kind: "invalid_video_settings" },
    );
  }

  let product: StudioProductIdentity | undefined;
  if (input.sourceAssetId) {
    const source = await prisma.projectImageAsset.findFirst({
      where: { id: input.sourceAssetId, projectId: input.projectId },
      select: {
        mediaType: true,
        job: { select: { productId: true, productName: true } },
      },
    });
    if (!source) throw notFound("The image to animate was not found");
    if (source.mediaType !== ProjectImageMediaType.IMAGE)
      throw unprocessableEntity("Only an image can be animated.", {
        kind: "invalid_video_settings",
      });
    const { productId, productName } = source.job;
    if (productId && productName) {
      product = { id: productId, name: productName };
    }
  }

  return await reserveAndSend({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    sessionId: input.sessionId,
    prompt: input.prompt,
    product,
    idempotencyKey: input.idempotencyKey,
    forCmoMonth: input.forCmoMonth,
    platformPaid: input.platformPaid,
    kind: hasSource
      ? ProjectImageJobKind.IMAGE_TO_VIDEO
      : ProjectImageJobKind.TEXT_TO_VIDEO,
    model: model.endpoint,
    settings,
    referenceAssetIds: input.sourceAssetId ? [input.sourceAssetId] : [],
    parentAssetId: null,
    organizationId: access.organizationId,
    chargedCredits,
  });
}

export interface CreateTalkingVideoJobInput {
  modelId?: string;
  /**
   * Core's month media (cmo-media-maker): its own limit at a time and no
   * hourly cap, because the approved plan already bounds how many it makes.
   * Never set from a request.
   */
  forCmoMonth?: boolean;
  /** A remake Alexa asked for, as for an image. */
  platformPaid?: boolean;
  projectId: string;
  workspaceId: string;
  userId: string;
  /** The words the presenter speaks. */
  script: string;
  voice: string;
  /** ISO 639-1 language of the script. */
  languageCode: string;
  /** A stock presenter, or the requester's own photo in Files. */
  presenter:
    | { kind: "stock"; id: string }
    | { kind: "file"; fileId: string; actor: FileActor; consentAt: Date };
  /** Show the Project's website; omitted, it is shown when there is one. */
  siteShots?: boolean;
  /** Open on a generated B-roll clip. */
  broll?: boolean;
  /** Lay generated music under the voice. */
  music?: boolean;
  /** The shapes to cut it in; vertical alone when omitted. */
  shapes?: VideoShape[];
  idempotencyKey: string;
}

/**
 * Whether a talking video shows the Project's website: unless it was turned
 * off, whenever the Project has one. Decided before the quote, which it is
 * part of.
 */
export async function talkingVideoShowsSite(
  projectId: string,
  requested?: boolean,
): Promise<boolean> {
  if (requested === false) return false;
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { websiteUrl: true },
  });
  return Boolean(project?.websiteUrl);
}

/**
 * The shapes a new video is made in: the first is the job itself, the rest
 * are cut from its parts once it is delivered. Vertical when none are named.
 */
function wantedShapes(
  format: ShortVideoFormat | null,
  shapes: readonly VideoShape[] | undefined,
): Pick<
  TalkingVideoSettings,
  "aspectRatio" | "shape" | "shapes" | "sourceJobId" | "siteDesktopPagePathname"
> {
  const [shape, ...rest] = videoShapesFor(
    videoRecipeFor(format),
    shapes ?? [DEFAULT_VIDEO_SHAPE],
  );
  return {
    aspectRatio: shape!,
    shape: shape!,
    shapes: rest,
    sourceJobId: null,
    siteDesktopPagePathname: null,
  };
}

/**
 * Create (or replay) a talking video job and, when this caller owns the lease,
 * send it. The same row, lease, quote and settlement as every studio job.
 *
 * The quote comes from the script, because the video is as long as the voice
 * and the voice is not made until the job is sent.
 */
export async function createTalkingVideoJob(input: CreateTalkingVideoJobInput) {
  const access = await requireProjectAccess({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
  });
  requireStudioBlobToken();

  let model: TalkingVideoModel;
  try {
    model = talkingVideoModel(input.modelId);
  } catch (error) {
    throw unprocessableEntity(
      error instanceof Error ? error.message : "Invalid talking video model",
      { kind: "invalid_video_settings" },
    );
  }
  if (posesAsCustomerTestimonial(input.script))
    throw unprocessableEntity(TALKING_VIDEO_TESTIMONIAL_MESSAGE, {
      kind: "talking_video_testimonial",
    });
  if (
    input.presenter.kind === "stock" &&
    !findTalkingVideoPresenter(input.presenter.id)
  )
    throw unprocessableEntity("Choose a presenter from the list.", {
      kind: "invalid_video_settings",
    });

  const settings: TalkingVideoSettings = {
    durationSeconds: talkingVideoQuotedSeconds(input.script),
    resolution: TALKING_VIDEO_RESOLUTION,
    voice: resolveTalkingVideoVoice(input.presenter, input.voice),
    presenterId: input.presenter.kind === "stock" ? input.presenter.id : null,
    languageCode: input.languageCode,
    words: [],
    hookLine: null,
    siteShots: await talkingVideoShowsSite(input.projectId, input.siteShots),
    sitePagePathname: null,
    broll: input.broll === true,
    brollRequestId: null,
    music: input.music === true,
    musicRequestId: null,
    format: null,
    picturePathnames: [],
    ...wantedShapes(null, input.shapes),
  };
  const ownPhoto = input.presenter.kind === "file" ? input.presenter : null;
  return await reserveAndSend({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    sessionId: null,
    prompt: input.script,
    idempotencyKey: input.idempotencyKey,
    forCmoMonth: input.forCmoMonth,
    platformPaid: input.platformPaid,
    kind: ProjectImageJobKind.TALKING_VIDEO,
    model: model.endpoint,
    settings,
    referenceAssetIds: [],
    referenceFileIds: ownPhoto ? [ownPhoto.fileId] : [],
    referenceFileActor: ownPhoto?.actor,
    presenterConsentAt: ownPhoto?.consentAt,
    parentAssetId: null,
    organizationId: access.organizationId,
    chargedCredits: creditsPerTalkingVideo(model, input.script, settings),
  });
}

interface CommercialScope {
  projectId: string;
  workspaceId: string;
  userId: string;
  idempotencyKey: string;
  forCmoMonth?: boolean;
  retryCommercialJobId?: string;
  /** Drive image files attached as product proof; actor is verified in reserveAndSend. */
  files?: { ids: string[]; actor: FileActor };
}

export async function createCommercialVideoJob(
  input: CommercialScope & z.input<typeof briefSchema>,
) {
  const access = await requireProjectAccess({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
  });
  const parsed = briefSchema.safeParse(input);
  if (!parsed.success)
    throw unprocessableEntity(
      "Check the commercial brief and choose 15 or 30 seconds.",
    );
  const brief = parsed.data;
  const fileIds = [...new Set(input.files?.ids ?? [])];
  if (brief.assetIds.length + fileIds.length > 4)
    throw unprocessableEntity("Choose at most 4 distinct images.");
  const chargedCredits = creditsPerCommercialVideo(brief.durationSeconds);
  if (brief.maxCredits !== undefined && chargedCredits > brief.maxCredits)
    throw unprocessableEntity(
      `This commercial needs a limit of ${chargedCredits} credits including up to ${maxCommercialRetakes(brief.durationSeconds)} retakes.`,
    );
  if (posesAsCustomerTestimonial(brief.prompt))
    throw unprocessableEntity(TALKING_VIDEO_TESTIMONIAL_MESSAGE);
  const siteShots = await talkingVideoShowsSite(input.projectId);
  if (!brief.assetIds.length && !fileIds.length && !siteShots)
    throw unprocessableEntity(
      "Add a product image or a Project website for the demonstration.",
    );
  if (
    brief.assetIds.length &&
    (await prisma.projectImageAsset.count({
      where: {
        id: { in: brief.assetIds },
        projectId: input.projectId,
        mediaType: ProjectImageMediaType.IMAGE,
        hiddenAt: null,
      },
    })) !== brief.assetIds.length
  )
    throw notFound("Choose distinct images from this Project.");
  requireStudioBlobToken();
  const settings = {
    ...readTalkingVideoSettings({
      shape: brief.aspectRatio,
      voice: DEFAULT_TALKING_VIDEO_VOICE,
      music: true,
      siteShots,
      durationSeconds: brief.durationSeconds,
    }),
    commercialBrief: brief,
  };
  return await reserveAndSend({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    sessionId: null,
    prompt: brief.prompt,
    idempotencyKey: input.idempotencyKey,
    forCmoMonth: input.forCmoMonth,
    retryCommercialJobId: input.retryCommercialJobId,
    kind: ProjectImageJobKind.TALKING_VIDEO,
    model: commercialShots(brief.durationSeconds)[0]!.model.endpoint,
    settings,
    referenceAssetIds: brief.assetIds,
    ...(fileIds.length > 0 && input.files
      ? { referenceFileIds: fileIds, referenceFileActor: input.files.actor }
      : {}),
    parentAssetId: null,
    organizationId: access.organizationId,
    chargedCredits,
  });
}

async function commercialSources(
  job: ProjectImageJob,
  settings: TalkingVideoSettings,
) {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: job.projectId },
    select: { id: true, name: true, websiteUrl: true, logo: true },
  });
  const page = shapePagePathname(settings);
  return {
    brand: projectBrandName(project.name),
    pictures: await Promise.all(
      settings.picturePathnames.map((p) =>
        readAssetBytes(p, LIMITS.IMAGE_STUDIO_MAX_ASSET_BYTES),
      ),
    ),
    page: page ? await readAssetBytes(page) : null,
    card: await loadTalkingVideoEndCard(project),
  };
}

async function isCmoVideoJob(
  job: Pick<ProjectImageJob, "idempotencyKey" | "projectId">,
): Promise<boolean> {
  if (
    job.idempotencyKey.startsWith(CMO_COMMERCIAL_PREFIX) ||
    job.idempotencyKey.startsWith(`${CMO_MONTH_JOB_KEY_PREFIX}:`)
  )
    return true;
  if (!job.idempotencyKey.startsWith("soko-bot:")) return false;
  return isCmoProject(job.projectId).catch(
    failOpen(
      false,
      { operation: "video_writing_style" },
      {
        message: "Could not load the project's writing style for this video",
      },
    ),
  );
}

type CommercialPrepStage =
  | "brief"
  | "sources"
  | "direction"
  | CommercialRenderStage
  | "blob_upload"
  | "voice"
  | "voice_limit"
  | "persist";

async function prepareCommercial(
  job: ProjectImageJob,
  organizationId: string | null,
  step: (reason: ImageJobFailureReason, stage?: CommercialPrepStage) => void,
  /** When this preparation must be done, for the launch script at its end. */
  deadlineMs: number,
) {
  const { directCommercial } = await import(
    "@/lib/image-studio/commercial-direction"
  );
  const { renderCommercial } = await import(
    "@/lib/image-studio/commercial-edit"
  );
  step("reference_not_sendable", "brief");
  const brief = briefSchema.parse(
    readSettingsRecord(job.settings).commercialBrief,
  );
  const settings = readTalkingVideoSettings(job.settings);
  step("reference_not_sendable", "sources");
  const [{ pages, miss }, ownPictures, brand, isCmo] = await Promise.all([
    storeTalkingVideoSitePages(job, settings),
    storeShortVideoPictures(job, organizationId),
    loadStudioBrand(job.projectId),
    isCmoVideoJob(job),
  ]);
  const pictures =
    ownPictures.length || pages.siteShots
      ? ownPictures
      : await storeBrandPictures(job, organizationId, settings.shape);
  if (!pictures.length && !pages.siteShots) {
    step(nothingToShowReason(miss), "sources");
    throw new Error("Missing commercial product proof");
  }
  const picturePathnames = pictures.map((picture) => picture.pathname);
  Object.assign(settings, pages, { picturePathnames });
  const sources = await commercialSources(job, settings);
  const colors = brand.look?.colors.length
    ? brand.look.colors
    : (brand.designColors ?? []);
  step("creative_harness_failed", "direction");
  const { story, planningTokens } = await directCommercial(
    brief,
    sources.brand + "\n" + studioBrandPromptBlock(brand),
    colors,
    isCmo,
  );
  const preview = await renderCommercial(
    { ...sources, brief, story, colors },
    undefined,
    (renderStage) => step("creative_harness_failed", renderStage),
  );
  step("storage_unavailable", "blob_upload");
  const stored = await putStudioBlob(
    studioObjectPath(job) + "-preview.mp4",
    preview,
    "video/mp4",
    requireStudioBlobToken(),
  );
  const hero = nextTake(brief, story, "hero");
  const film: Film = {
    brief,
    story,
    colors,
    planningTokens,
    preview: stored.pathname,
    takes: [hero],
    processing: false,
  };
  step("voice_unavailable", "voice");
  const spoken = await speakScript(
    { ...job, prompt: story.narration },
    { ...settings, languageCode: story.languageCode, hookLine: story.hook },
  );
  step("voice_unavailable", "voice_limit");
  const payoffCut = commercialEdit(brief.durationSeconds).find(
    (cut) => cut.source === "payoff",
  );
  if (!payoffCut) {
    throw new Error("Missing payoff cut in commercial timeline");
  }
  const voiceLimit = payoffCut.start / FILM_FPS;
  if (
    !spoken.words.length ||
    spoken.words.at(-1)!.end > voiceLimit ||
    spoken.spokenSeconds > Math.ceil(voiceLimit)
  )
    throw new Error("The narration leaves no room for the payoff");
  // After the browser work and the ordinary voice: a launch film that cannot
  // be planned leaves a complete ordinary commercial behind.
  const launch = await prepareLaunchPlan(job, {
    brief,
    story,
    sources,
    colors,
    facts: studioBrandPromptBlock(brand),
    voice: settings.voice,
    deadlineMs,
  });
  if (launch) film.launch = launch;
  step("voice_unavailable", "persist");
  requireWrittenRow(
    await prisma.projectImageJob.update({
      where: { id: job.id, ...CLAIMED_SUBMISSION },
      data: {
        voiceBlobPathname: spoken.voiceBlobPathname,
        settings: jsonInput({
          ...settings,
          commercialBrief: brief,
          retryCommercialJobId: readSettingsRecord(job.settings)
            .retryCommercialJobId,
          film,
          words: spoken.words,
          languageCode: story.languageCode,
          hookLine: story.hook,
        }),
      },
    }),
  );
  return buildFalVideoInput(commercialShots(brief.durationSeconds)[0]!.model, {
    prompt: hero.prompt,
    settings: {
      aspectRatio: brief.aspectRatio,
      resolution: "768P",
      durationSeconds: 5,
    },
    imageUrl: null,
  });
}

/** One request a film sends: a shot, or its music. */
interface FilmRequest {
  model: string;
  input: Record<string, unknown>;
  /** For a launch film's music: what is kept on the film about it. */
  music?: LaunchMusic;
}

/** A commercial is waiting on its music, the last request before its cut. */
function isFilmMusicModel(model: string): boolean {
  return (
    model === TALKING_VIDEO_MUSIC_ENDPOINT || model === LAUNCH_SCORE_ENDPOINT
  );
}

/**
 * The one music request of a commercial. A launch film asks for a score
 * written to where its script's sections are spoken (the director's cuts may
 * still move; the cut lays the score on them), unless the deployment picks
 * the clip, the film's parts make no plan, or `after` says the score was
 * already refused or failed. Every other commercial asks for its quiet bed.
 */
function filmMusicRequest(
  film: Film,
  after?: NonNullable<LaunchMusic["after"]>,
): FilmRequest {
  const env = getEnv();
  const launch =
    film.launch && env.CMO_VIDEO_MUSIC === "on" ? film.launch : null;
  if (launch && !after && env.CMO_LAUNCH_FILM_MUSIC === "structured") {
    try {
      const score = launchScoreRequest({
        brief: launch.brief,
        spans: launchSectionSpans(launch.script, launch.words),
        seconds: film.brief.durationSeconds,
      });
      if (score)
        return {
          model: LAUNCH_SCORE_ENDPOINT,
          input: { ...score.input },
          music: score.music,
        };
    } catch {
      // The clip below needs nothing the plan needed.
    }
  }
  return {
    model: TALKING_VIDEO_MUSIC_ENDPOINT,
    input: {
      ...buildTalkingVideoMusicInput(),
      ...filmMusicInput({
        direction: film.story.music,
        launchBrief: launch?.brief ?? null,
      }),
    },
    ...(launch
      ? {
          music: {
            kind: "clip" as const,
            usd: TALKING_VIDEO_PRICE.musicUsd,
            ...(after ? { after } : {}),
          },
        }
      : {}),
  };
}

function warnLaunchScore(jobId: string, why: string): void {
  recordCoreWarning(
    {
      operation: LAUNCH_FILM_OPERATION,
      imageJobs: [{ id: jobId }],
    },
    {
      message: "A launch film's score was replaced by a music clip",
      why,
      fix: "Nothing to do: the film is cut with the clip, fitted and shaped in the mix. If this repeats, check the score model on fal (elevenlabs/music/v2.5) or set CMO_LAUNCH_FILM_MUSIC=lyria.",
    },
  );
}

/** What the provider is asked for one shot of a film. */
async function commercialShotInput(film: Film, take: Film["takes"][number]) {
  const shot = commercialShots(film.brief.durationSeconds).find(
    (s) => s.name === take.name,
  )!;
  // A payoff without the hero's frame is shot from words, on the take's own model.
  const model = findVideoModelForEndpoint(take.model) ?? shot.model;
  const imageUrl =
    take.name === "payoff" && film.reference
      ? await uploadReference({
          bytes: await readAssetBytes(film.reference),
          contentType: "image/png",
          fileName: "hero.png",
        })
      : null;
  return buildFalVideoInput(model, {
    prompt: take.prompt,
    settings: { ...shot.settings, aspectRatio: film.brief.aspectRatio },
    imageUrl,
  });
}

/**
 * Sends a commercial's shot again when the provider failed it, once per film,
 * so one dropped take does not end the week's commercial. True when the job
 * lives on and must not be failed.
 *
 * Under the settlement lease, as the next shot is sent: the film is saved as
 * `processing` before the request, so a worker that dies here leaves a film
 * no one sends again, and the next verdict on the old request fails the job.
 * The retry is the same take, so the film's credits stay within its quote.
 */
async function retryCommercialShot(
  jobId: string,
  requestId: string,
): Promise<boolean> {
  const waiting = await prisma.projectImageJob.findUnique({
    where: { id: jobId },
    select: { settings: true },
  });
  if (!waiting || !("commercialBrief" in readSettingsRecord(waiting.settings)))
    return false;
  const lease = await claimForSettlement(jobId, requestId);
  if (!lease) {
    // Another worker holds this request: a second verdict on it must not fail
    // the job under that worker. A job that settled meanwhile fails as before.
    const held = await prisma.projectImageJob.findFirst({
      where: {
        id: jobId,
        falRequestId: requestId,
        status: { in: [...LIVE_STATUSES] },
      },
      select: { id: true },
    });
    return held !== null;
  }
  const where = {
    id: jobId,
    settleLeaseOwner: lease,
    falRequestId: requestId,
    status: { in: [...LIVE_STATUSES] },
  };
  try {
    const job = await prisma.projectImageJob.findUnique({
      where: { id: jobId },
    });
    const record = readSettingsRecord(job?.settings);
    const parsed = filmSchema.safeParse(record.film);
    const film = parsed.success ? parsed.data : null;
    if (!job || !film || job.cancelRequestedAt) {
      await releaseSettlementLease(jobId, lease);
      return false;
    }
    const settings = () => jsonInput({ ...record, film });
    const rescueViaGateway = async (
      take: Film["takes"][number],
    ): Promise<boolean> => {
      if (!isGatewayVideoFallbackAvailable()) return false;
      // Payoff shots require image-to-video continuity against film.reference.
      if (take.name === "payoff" && film.reference) return false;
      film.processing = true;
      const saved = await prisma.projectImageJob.updateMany({
        where: { ...where, cancelRequestedAt: null },
        data: { settings: settings(), settleLeaseAt: new Date() },
      });
      if (saved.count !== 1) return false;
      const clip = await generateGatewayVideoClip({
        prompt: take.prompt,
        aspectRatio: film.brief.aspectRatio,
        durationSeconds: take.seconds,
        timeoutMs: 110_000,
      });
      film.processing = false;
      const cleared = await prisma.projectImageJob.updateMany({
        where: { ...where, cancelRequestedAt: null },
        data: { settings: settings(), settleLeaseAt: new Date() },
      });
      if (cleared.count !== 1) {
        checkPaidLeaseWrite(cleared, jobId, "commercial_gateway_rescue", null);
        return true;
      }
      recordCoreWarning(
        {
          operation: "image_job_settle",
          imageJobs: [{ id: jobId, failureReason: "provider_error" }],
        },
        {
          message:
            "Rescued a commercial's failed shot through Vercel AI Gateway video fallback",
          why: `fal did not deliver the shot; generated via ${clip.modelId}`,
          fix: "Nothing to do: the film continues within its original quote.",
        },
      );
      await continueCommercial(job, film, lease, clip.bytes);
      return true;
    };

    if (
      job.model === LAUNCH_SCORE_ENDPOINT &&
      film.launchMusic?.kind === "score" &&
      !film.processing
    ) {
      // The score failed outright: the film asks once for the clip instead.
      // Saved as `processing` first, as a shot is, so it is never sent twice.
      const clip = filmMusicRequest(film, "failed");
      if (clip.music) film.launchMusic = clip.music;
      film.processing = true;
      const saved = await prisma.projectImageJob.updateMany({
        where: { ...where, cancelRequestedAt: null },
        data: { settings: settings() },
      });
      if (saved.count !== 1) {
        await releaseSettlementLease(jobId, lease);
        return false;
      }
      const outcome = await submitToQueue({
        model: clip.model,
        input: clip.input,
        webhookUrl: webhookUrl(),
      });
      if (outcome.kind === "rejected") {
        await releaseSettlementLease(jobId, lease);
        return false;
      }
      if (outcome.kind === "uncertain") {
        const marked = await prisma.projectImageJob.updateMany({
          where,
          data: {
            model: clip.model,
            falRequestId: null,
            status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
            error: imageJobFailureMessage("submission_uncertain"),
            failureReason: "submission_uncertain",
            settleLeaseOwner: null,
            settleLeaseAt: null,
          },
        });
        checkPaidLeaseWrite(marked, jobId, "commercial_clip_uncertain", null);
        return true;
      }
      film.processing = false;
      const queued = await prisma.projectImageJob.updateMany({
        where,
        data: {
          settings: settings(),
          model: clip.model,
          falRequestId: outcome.requestId,
          status: ProjectImageJobStatus.RUNNING,
          settleLeaseOwner: null,
          settleLeaseAt: null,
        },
      });
      checkPaidLeaseWrite(queued, jobId, "commercial_clip", outcome.requestId);
      warnLaunchScore(jobId, "fal reported the score's request as failed");
      return true;
    }

    const take = retryFailedShot(film);
    if (!take) {
      const gatewayTake = fallbackFailedShotToGateway(film);
      if (
        gatewayTake &&
        gatewayTake.model === job.model &&
        convertCreditsToCents(filmCredits(film)) <= (job.chargedCents ?? 0n) &&
        (await rescueViaGateway(gatewayTake))
      ) {
        return true;
      }
      await releaseSettlementLease(jobId, lease);
      return false;
    }
    if (
      take.model !== job.model ||
      convertCreditsToCents(filmCredits(film)) > (job.chargedCents ?? 0n)
    ) {
      await releaseSettlementLease(jobId, lease);
      return false;
    }
    // A lost response must never cause a second paid submission.
    film.processing = true;
    const saved = await prisma.projectImageJob.updateMany({
      where: { ...where, cancelRequestedAt: null },
      data: { settings: settings() },
    });
    if (saved.count !== 1) {
      await releaseSettlementLease(jobId, lease);
      return false;
    }
    const outcome = await submitToQueue({
      model: take.model,
      input: await commercialShotInput(film, take),
      webhookUrl: webhookUrl(),
    });
    if (outcome.kind === "rejected") {
      film.processing = false;
      const gatewayTake = fallbackFailedShotToGateway(film);
      if (gatewayTake && (await rescueViaGateway(gatewayTake))) {
        return true;
      }
      await prisma.projectImageJob.updateMany({
        where,
        data: { settings: settings() },
      });
      await releaseSettlementLease(jobId, lease);
      return false;
    }
    if (outcome.kind === "uncertain") {
      const marked = await prisma.projectImageJob.updateMany({
        where,
        data: {
          falRequestId: null,
          status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
          error: imageJobFailureMessage("submission_uncertain"),
          failureReason: "submission_uncertain",
          settleLeaseOwner: null,
          settleLeaseAt: null,
        },
      });
      checkPaidLeaseWrite(marked, jobId, "commercial_retry_uncertain", null);
      return true;
    }
    film.processing = false;
    const queued = await prisma.projectImageJob.updateMany({
      where,
      data: {
        settings: settings(),
        falRequestId: outcome.requestId,
        status: ProjectImageJobStatus.RUNNING,
        settleLeaseOwner: null,
        settleLeaseAt: null,
      },
    });
    checkPaidLeaseWrite(queued, jobId, "commercial_retry", outcome.requestId);
    recordCoreWarning(
      {
        operation: "image_job_settle",
        imageJobs: [{ id: jobId, failureReason: "provider_error" }],
      },
      {
        message: "Sent a commercial's shot again after the provider failed it",
        why: "fal reported one shot of the film as failed",
        fix: "Nothing to do: the film goes on within its quote. A second failed shot fails the job and nothing is charged.",
      },
    );
    return true;
  } catch (error) {
    await releaseSettlementLease(jobId, lease);
    const activeElsewhere = await prisma.projectImageJob.findFirst({
      where: {
        id: jobId,
        falRequestId: requestId,
        status: { in: [...LIVE_STATUSES] },
        settleLeaseOwner: { not: null },
      },
      select: { id: true },
    });
    if (activeElsewhere) return true;
    recordCoreWarning(
      {
        operation: "image_job_settle",
        imageJobs: [{ id: jobId, failure: messageSafeErrorFields(error) }],
      },
      {
        message: "Could not send a commercial's failed shot again",
        why: "Reading the film's reference or submitting the shot threw",
        fix: "The job is marked failed and nothing is charged.",
      },
    );
    return false;
  }
}

async function continueCommercial(
  job: ProjectImageJob,
  film: Film,
  lease: string,
  bytes: Uint8Array,
) {
  const { inspectTake } = await import("@/lib/image-studio/video-review");
  const { reviewCommercialTake } = await import(
    "@/lib/image-studio/commercial-direction"
  );
  if (film.processing || !job.falRequestId)
    throw new Error("Commercial interrupted before the next shot");
  const take = film.takes.at(-1)!;
  if (take.model !== job.model || take.path)
    throw new Error("Unexpected commercial response");
  const where = {
    id: job.id,
    settleLeaseOwner: lease,
    falRequestId: job.falRequestId,
    status: { in: [...LIVE_STATUSES] },
  };
  const settings = () =>
    jsonInput({ ...readSettingsRecord(job.settings), film });
  const checkpoint = async () => {
    const saved = await prisma.projectImageJob.updateMany({
      where: { ...where, cancelRequestedAt: null },
      data: { settings: settings(), settleLeaseAt: new Date() },
    });
    if (saved.count !== 1) throw new Error("Lost commercial lease");
  };
  take.requestId = job.falRequestId;
  // A lost response must never cause a second paid review or submission.
  film.processing = true;
  await checkpoint();
  const prefix = studioObjectPath(job) + "-take-" + film.takes.length;
  const token = requireStudioBlobToken();
  const inspected = await inspectTake(bytes, film.brief.aspectRatio);
  if ("defect" in inspected) take.defect = inspected.defect;
  else {
    take.sheet = (
      await putStudioBlob(
        prefix + "-sheet.jpg",
        inspected.sheet,
        "image/jpeg",
        token,
      )
    ).pathname;
    take.movingFrames = inspected.moving;
    const reference =
      take.name === "payoff" && film.reference
        ? await readAssetBytes(film.reference)
        : undefined;
    const review = await reviewCommercialTake(
      take,
      inspected.sheet,
      reference,
      (await isCmoVideoJob(job)) ? { isCmo: true } : undefined,
    );
    Object.assign(take, review);
    if (!take.defect) {
      take.path = (
        await putStudioBlob(prefix + ".mp4", bytes, "video/mp4", token)
      ).pathname;
      if (take.name === "hero")
        film.reference = (
          await putStudioBlob(
            prefix + ".png",
            inspected.reference,
            "image/png",
            token,
          )
        ).pathname;
    }
  }
  await checkpoint();
  const next = advanceFilm(film);
  let request: FilmRequest = next
    ? { model: next.model, input: await commercialShotInput(film, next) }
    : filmMusicRequest(film);
  if (request.music) film.launchMusic = request.music;
  if (convertCreditsToCents(filmCredits(film)) > (job.chargedCents ?? 0n))
    throw new Error("Commercial exceeds original quote");
  await checkpoint();
  const send = () =>
    submitToQueue({
      model: request.model,
      input: request.input,
      webhookUrl: webhookUrl(),
    });
  let outcome = await send();
  if (outcome.kind === "rejected" && request.model === LAUNCH_SCORE_ENDPOINT) {
    // A refused score was never made: the film gets the clip instead.
    warnLaunchScore(job.id, "fal refused the score's request");
    request = filmMusicRequest(film, "refused");
    if (request.music) film.launchMusic = request.music;
    await checkpoint();
    outcome = await send();
  }
  const { model } = request;
  if (outcome.kind === "uncertain") {
    const marked = await prisma.projectImageJob.updateMany({
      where,
      data: {
        model,
        falRequestId: null,
        status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
        error: imageJobFailureMessage("submission_uncertain"),
        failureReason: "submission_uncertain",
        settleLeaseOwner: null,
        settleLeaseAt: null,
      },
    });
    checkPaidLeaseWrite(marked, job.id, "commercial_uncertain", null);
    return;
  }
  if (outcome.kind === "rejected")
    throw new Error("Commercial request refused");
  film.processing = false;
  const queued = await prisma.projectImageJob.updateMany({
    where,
    data: {
      settings: settings(),
      model,
      falRequestId: outcome.requestId,
      status: ProjectImageJobStatus.RUNNING,
      settleLeaseOwner: null,
      settleLeaseAt: null,
    },
  });
  checkPaidLeaseWrite(queued, job.id, "commercial_next", outcome.requestId);
  if (film.launch) kickLaunchFilm(job.id);
}

async function finishCommercial(
  job: ProjectImageJob,
  settings: TalkingVideoSettings,
  film: Film,
  music: Uint8Array,
  lease: string,
  /** The film's finished checkpoint (`launchFilmToCut`), or null for the ordinary edit. */
  launch: LaunchState | null,
) {
  const { renderCommercial } = await import(
    "@/lib/image-studio/commercial-edit"
  );
  if (
    !job.voiceBlobPathname ||
    film.processing ||
    convertCreditsToCents(filmCredits(film)) > (job.chargedCents ?? 0n)
  )
    throw new Error("Incomplete commercial");
  let footage: Partial<Record<Film["takes"][number]["name"], Uint8Array>> = {};
  for (const take of film.takes)
    if (take.path)
      footage[take.name] = await readAssetBytes(
        take.path,
        LIMITS.IMAGE_STUDIO_MAX_VIDEO_BYTES,
      );
  // A shot skipped after its retakes plays another accepted take.
  footage = withStandIns(film.brief.durationSeconds, footage);
  if (film.launch && launch) {
    const launched = await cutLaunchFilm(job, film.launch, launch, {
      seconds: film.brief.durationSeconds,
      footage,
      music,
      ...(film.launchMusic ? { asked: film.launchMusic } : {}),
      lease,
    });
    if (launched)
      return { bytes: launched, durationSeconds: film.brief.durationSeconds };
  }
  const bytes = await renderCommercial(
    {
      ...(await commercialSources(job, settings)),
      brief: film.brief,
      story: film.story,
      colors: film.colors,
    },
    {
      footage,
      music,
      // A launch film's music is mastered to carry the film, not to sit under
      // dialogue: the ordinary edit lays it below its usual bed.
      ...(film.launchMusic ? { musicVolume: LAUNCH_MUSIC_IN_EDIT_VOLUME } : {}),
      words: settings.words,
      voice: await readAssetBytes(job.voiceBlobPathname),
    },
  );
  return { bytes, durationSeconds: film.brief.durationSeconds };
}

/** A launch film's music in the ordinary edit: half the edit's bed (0.3), about 6 dB under it. */
const LAUNCH_MUSIC_IN_EDIT_VOLUME = 0.15;

/** Writing and speaking a launch film's script, inside a commercial's preparation. */
const LAUNCH_SCRIPT_BUDGET_MS = 120_000;
/**
 * What a commercial's preparation may use of its invocation, counted from
 * when it starts: the 300 s function cap less what ran before it and the
 * send after it. The launch script and the director's first run fit inside.
 */
const LAUNCH_PREP_INVOCATION_MS = 240_000;
/** Under this much time the launch script is not started, nor a director run. */
const LAUNCH_MIN_RUN_MS = 45_000;
/** Kept free after the launch script for saving the film and sending its first shot. */
const LAUNCH_PREP_RESERVE_MS = 20_000;
/** Time a film's director gets after a shot, in that webhook's invocation. */
const LAUNCH_KICK_BUDGET_MS = 200_000;
/** How long a commercial with its music waits for its launch film before it is cut the ordinary way. */
const LAUNCH_WAIT_MS = 15 * 60_000;
/** Kept free at the end of a cron pass for saving and releasing. */
const LAUNCH_SYNC_MARGIN_MS = 10_000;
/** Films one cron pass directs at a time; they share its deadline and its one browser. */
const LAUNCH_SYNC_CONCURRENCY = 4;
/** A film's run renews its lock this often; one silent this long was killed and is taken over. */
const LAUNCH_LOCK_RENEW_MS = 15_000;
const LAUNCH_LOCK_STALE_MS = 60_000;
/** One read from the film's store. */
const LAUNCH_STORE_GET_MS = 30_000;
/**
 * The cut's time limit inside a settlement. A cut measured at 20 s; with the
 * ordinary edit's 110 s after a failed one, both stay inside the 180 s lease
 * when the cut fails early, and a cut that fails late leaves the ordinary
 * edit to the next settlement.
 */
const LAUNCH_CUT_TIMEOUT_MS = 60_000;
const LAUNCH_CUT_INLINE_FALLBACK_MS = 30_000;
/** How long after its job ended a film's stored parts are still looked for. */
const LAUNCH_SWEEP_WINDOW_MS = 7 * 24 * 60 * 60_000;
const LAUNCH_FILM_OPERATION = "cmo_launch_film";

/** The launch film is still being directed or rendered: settle this commercial later. */
class LaunchFilmPending extends Error {
  /** When the commercial first had its music and no film. */
  constructor(readonly since: number) {
    super("The launch film is not ready yet");
  }
}

/** A film's script voice, checkpoint and rendered parts, beside the job's other objects. */
function launchStore(job: { projectId: string; id: string }): LaunchStore {
  const prefix = `${studioObjectPath(job)}-launch/`;
  const token = requireStudioBlobToken();
  return {
    // The checkpoint is rewritten in place: read it from the store, not a cache.
    get: async (name) => {
      // The signal ends the request and the reading of its body.
      const found = await studioGet(prefix + name, {
        access: "private",
        token,
        useCache: false,
        abortSignal: AbortSignal.timeout(LAUNCH_STORE_GET_MS),
      });
      return found?.statusCode === 200 && found.stream
        ? new Uint8Array(await new Response(found.stream).arrayBuffer())
        : null;
    },
    put: async (name, bytes, contentType) => {
      await putStudioBlob(prefix + name, bytes, contentType, token);
    },
    delete: async (name) => {
      await studioDelete(prefix + name, { token });
    },
  };
}

function warnLaunchFilm(jobId: string, why: string, cause?: unknown): void {
  recordCoreWarning(
    {
      operation: LAUNCH_FILM_OPERATION,
      imageJobs: [
        {
          id: jobId,
          ...(cause === undefined
            ? {}
            : { failure: messageSafeErrorFields(cause) }),
        },
      ],
    },
    {
      message: "A weekly commercial is not a launch film",
      why,
      fix: "The commercial is cut the ordinary way and charged as quoted. If this repeats, read the film's checkpoint (<job>-launch/state.json in the studio store).",
    },
  );
}

/**
 * Plans a weekly commercial as a launch film: writes its six-part script,
 * speaks it and opens the director's checkpoint. Undefined when launch films
 * do not apply or the plan failed; the commercial is then the ordinary edit.
 */
async function prepareLaunchPlan(
  job: ProjectImageJob,
  input: {
    brief: CommercialBrief;
    story: Story;
    sources: Awaited<ReturnType<typeof commercialSources>>;
    colors: string[];
    facts: string;
    voice: string;
    /** When this preparation must be done; the script gets only the time really left. */
    deadlineMs: number;
  },
): Promise<LaunchPlan | undefined> {
  const env = getEnv();
  const { brief, story, sources } = input;
  if (
    !launchFilmApplies({
      weekly: job.idempotencyKey.startsWith(CMO_COMMERCIAL_PREFIX),
      durationSeconds: brief.durationSeconds,
      aspectRatio: brief.aspectRatio,
      switch: env.CMO_LAUNCH_FILM,
    })
  )
    return undefined;
  const budgetMs = Math.min(
    LAUNCH_SCRIPT_BUDGET_MS,
    input.deadlineMs - Date.now() - LAUNCH_PREP_RESERVE_MS,
  );
  if (budgetMs < LAUNCH_MIN_RUN_MS) {
    warnLaunchFilm(
      job.id,
      "Its preparation had too little time left to write the launch script",
    );
    return undefined;
  }
  try {
    const [{ writeLaunchScript }, { launchAssetSet }] = await Promise.all([
      import("@/lib/image-studio/launch-film-script"),
      import("@/lib/image-studio/launch-film-render"),
    ]);
    const signal = AbortSignal.timeout(budgetMs);
    const { lines } = await launchAssetSet({
      page: sources.page,
      logo: sources.card?.logo ?? null,
    });
    const text = launchBrief({
      seconds: brief.durationSeconds,
      purpose: brief.prompt,
      brandName: sources.brand,
      domain: sources.card?.text ?? null,
      look: `colours ${input.colors.join(", ") || "none"}`,
      assets: lines,
      shots: story.actions,
      facts: `${sources.brand}\n${input.facts}`,
    });
    const spend = noLaunchSpend();
    const written = await writeLaunchScript({
      brief: text,
      brandName: sources.brand,
      seconds: brief.durationSeconds,
      languageCode: story.languageCode,
      model: CREATIVE_HARNESS_MODEL_ID,
      ledger: new CreativeBudgetLedger(env.CMO_LAUNCH_FILM_MAX_USD),
      spend,
      speak: async (script) => {
        await markProviderCall(job.id);
        const voice = await speakVoiceover({
          text: script,
          voice: input.voice,
          languageCode: story.languageCode,
          signal,
        });
        return { bytes: voice.bytes, words: voice.words };
      },
      signal,
    });
    if ("failed" in written) {
      warnLaunchFilm(job.id, `No script fit the film: ${written.failed}`);
      return undefined;
    }
    const store = launchStore(job);
    await store.put(LAUNCH_VOICE_NAME, written.voice, "audio/mpeg");
    await saveLaunchState(store, newLaunchState(spend, Date.now()));
    return {
      script: written.script,
      voice: LAUNCH_VOICE_NAME,
      words: written.words,
      brief: text,
    };
  } catch (error) {
    if (error instanceof SubmissionClosed) throw error;
    warnLaunchFilm(job.id, "Writing or speaking its script threw", error);
    return undefined;
  }
}

/**
 * Moves one commercial's launch film forward until `deadlineMs`: directs it
 * and renders the parts that need no footage. One run per film at a time,
 * whoever starts it (preparation, a shot's webhook, the cron); it never holds
 * the settlement lease. `idle` when there is nothing to do, `busy` when
 * another run or the browser is taken: the next run resumes the checkpoint.
 */
export async function advanceLaunchFilmJob(
  jobId: string,
  deadlineMs: number,
): Promise<"advanced" | "idle" | "busy"> {
  const load = async () => {
    const job = await prisma.projectImageJob.findUnique({
      where: { id: jobId },
    });
    if (
      !job ||
      job.cancelRequestedAt ||
      !(LIVE_STATUSES as readonly string[]).includes(job.status)
    )
      return null;
    const film = filmSchema.safeParse(readSettingsRecord(job.settings).film);
    return film.success && film.data.launch
      ? { job, film: film.data, plan: film.data.launch }
      : null;
  };
  const found = await load();
  if (!found) return "idle";
  const { job, plan } = found;
  const shared = launchStore(job);
  const before = await readLaunchState(shared);
  if (!before || before.status === "ready" || before.status === "failed")
    return "idle";
  let lock: AcquiredSyncLock;
  try {
    lock = await syncLockService.acquireLock(`launch-film:${job.id}`, {
      staleAfterMs: LAUNCH_LOCK_STALE_MS,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "LOCK_IS_LOCKED")
      return "busy";
    throw error;
  }
  const startedAt = Date.now();
  // The run is over when it returns or when another run took the film over:
  // from then on nothing it left behind (a render still unwinding after its
  // browser was taken away) writes to the film.
  const run = new AbortController();
  const renewing = setInterval(() => {
    void syncLockService
      .renewLock(lock.key, lock.ownerToken)
      .then((held) => {
        if (!held) run.abort(new Error("The film's lock was taken over"));
      })
      .catch(() => undefined);
  }, LAUNCH_LOCK_RENEW_MS);
  const store: LaunchStore = {
    ...shared,
    put: async (name, bytes, contentType) => {
      run.signal.throwIfAborted();
      await shared.put(name, bytes, contentType);
    },
  };
  try {
    const [{ advanceLaunchFilm }, { launchAssetSet, launchPageStrips }] =
      await Promise.all([
        import("@/lib/image-studio/launch-film-director"),
        import("@/lib/image-studio/launch-film-render"),
      ]);
    const sources = await commercialSources(
      job,
      readTalkingVideoSettings(job.settings),
    );
    const { assets } = await launchAssetSet({
      page: sources.page,
      logo: sources.card?.logo ?? null,
    });
    const shots = async () => (await load())?.film.takes ?? [];
    const state = await advanceLaunchFilm({
      seconds: found.film.brief.durationSeconds,
      plan,
      store,
      assets,
      pageStrips: sources.page ? await launchPageStrips(sources.page) : [],
      takes: async () => {
        const takes: Partial<
          Record<Film["takes"][number]["name"], Uint8Array>
        > = {};
        for (const take of await shots())
          if (take.path)
            takes[take.name] = await readAssetBytes(
              take.path,
              LIMITS.IMAGE_STUDIO_MAX_VIDEO_BYTES,
            );
        return takes;
      },
      takeSheets: async () => {
        const sheets: { label: string; jpeg: Uint8Array }[] = [];
        for (const take of await shots())
          if (take.path && take.sheet)
            sheets.push({
              label: `Footage shot ${take.name}`,
              jpeg: await readAssetBytes(take.sheet),
            });
        return sheets;
      },
      withBrowser: (work, signal) =>
        withBrowser(work, { signal: AbortSignal.any([signal, run.signal]) }),
      deadlineMs,
      maxUsd: getEnv().CMO_LAUNCH_FILM_MAX_USD,
      model: CREATIVE_HARNESS_MODEL_ID,
      onBeat: getEnv().CMO_VIDEO_MUSIC === "on",
    });
    if (state?.failure === LAUNCH_NEVER_REACHED)
      warnLaunchFilm(job.id, LAUNCH_NEVER_REACHED);
    const log = createCoreLogger({ operation: LAUNCH_FILM_OPERATION });
    log.set({
      imageJobs: [{ id: job.id }],
      launchFilm: {
        from: before.status,
        to: state?.status,
        ms: Date.now() - startedAt,
        scenes: state?.scenes.length,
        partsRendered: state?.rendered.length,
        framesRendered: state?.framesRendered,
        renderMs: state?.renderMs,
        spend: state?.spend,
        ...(state?.failure ? { failure: state.failure } : {}),
      },
    });
    log.emit();
    return "advanced";
  } catch (error) {
    // Taken over, or no browser in time: the film's next run goes on.
    if (error instanceof BrowserBusy || run.signal.aborted) return "busy";
    throw error;
  } finally {
    clearInterval(renewing);
    run.abort(new Error("The film's run ended"));
    await syncLockService
      .releaseLock(lock.key, lock.ownerToken)
      .catch(() => undefined);
  }
}

function hasLaunchPlan(settings: Prisma.JsonValue): boolean {
  const film = readSettingsRecord(settings).film;
  return typeof film === "object" && film !== null && "launch" in film;
}

/** Starts a film's director in the background of this invocation, until `deadlineMs`. */
function kickLaunchFilm(
  jobId: string,
  deadlineMs = Date.now() + LAUNCH_KICK_BUDGET_MS,
): void {
  waitUntil(
    runAsBackgroundWork(() => advanceLaunchFilmJob(jobId, deadlineMs)).catch(
      (error: unknown) => {
        emitCoreWarning(
          {
            operation: LAUNCH_FILM_OPERATION,
            imageJobs: [{ id: jobId, failure: messageSafeErrorFields(error) }],
          },
          {
            message: "A launch film's director stopped early",
            why: "Directing or rendering threw in the background of this invocation",
            fix: "The cron (/sync/launch-films) resumes the film from its checkpoint; past its time the commercial is cut the ordinary way.",
          },
        );
      },
    ),
  );
}

const LAUNCH_PLAN_FILTER = {
  kind: ProjectImageJobKind.TALKING_VIDEO,
  settings: { path: ["film", "launch", "voice"], string_starts_with: "" },
} satisfies Prisma.ProjectImageJobWhereInput;

/** Runs `work` over `items`, `width` at a time, in order. */
async function inParallel<T>(
  items: readonly T[],
  width: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}

/**
 * The cron's pass. Only films that need the director are taken (directing or
 * rendering, not the ready or failed ones), the one left alone longest first,
 * a few at a time: they share the pass's deadline, and the one browser in
 * turns (`LAUNCH_RENDER_SLICE_MS`). A film the pass does not reach is first in
 * the next one. Then it removes what finished commercials left in the store.
 */
export async function advanceLaunchFilms(options: {
  msRemaining: () => number;
  shouldContinue: () => boolean;
}): Promise<{ advanced: number; busy: number; failed: number }> {
  const result = { advanced: 0, busy: 0, failed: 0 };
  if (getEnv().CMO_LAUNCH_FILM !== "on") return result;
  const jobs = await prisma.projectImageJob.findMany({
    where: {
      ...LAUNCH_PLAN_FILTER,
      status: { in: [...LIVE_STATUSES] },
      cancelRequestedAt: null,
      createdAt: { gt: new Date(Date.now() - 2 * LAUNCH_GIVE_UP_MS) },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, projectId: true },
  });
  const waiting: { id: string; advancedAt: number }[] = [];
  await inParallel(jobs, 8, async (job) => {
    const state = await readLaunchState(launchStore(job)).catch(() => null);
    if (state?.status === "directing" || state?.status === "rendering")
      waiting.push({
        id: job.id,
        advancedAt: state.advancedAt ?? state.startedAt,
      });
  });
  waiting.sort((a, b) => a.advancedAt - b.advancedAt);
  const timeLeft = () => options.msRemaining() - LAUNCH_SYNC_MARGIN_MS;
  await inParallel(waiting, LAUNCH_SYNC_CONCURRENCY, async (job) => {
    if (!options.shouldContinue() || timeLeft() < LAUNCH_MIN_RUN_MS) return;
    try {
      const outcome = await advanceLaunchFilmJob(
        job.id,
        Date.now() + timeLeft(),
      );
      if (outcome !== "idle") result[outcome] += 1;
    } catch (error) {
      result.failed += 1;
      emitCoreWarning(
        {
          operation: LAUNCH_FILM_OPERATION,
          imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
        },
        {
          message: "A launch film's director stopped early",
          why: "Directing or rendering threw during the cron's pass",
          fix: "The next pass resumes the film from its checkpoint; past its time the commercial is cut the ordinary way.",
        },
      );
    }
  });
  if (options.shouldContinue()) await sweepLaunchStores();
  return result;
}

/** Removes a film's stored parts and marks the job, so it is done once. */
async function cleanLaunchFilm(job: {
  id: string;
  projectId: string;
}): Promise<void> {
  await clearLaunchStore(launchStore(job));
  // Read now: the outcome settlement recorded is kept beside the mark.
  const current = await prisma.projectImageJob.findUnique({
    where: { id: job.id },
    select: { settings: true },
  });
  if (!current) return;
  const outcome = readSettingsRecord(current.settings).launchFilm;
  await patchSettlementSettings(
    current.settings,
    { id: job.id },
    {
      launchFilm: {
        ...(outcome && typeof outcome === "object" ? outcome : {}),
        cleanedAt: Date.now(),
      },
    },
  );
}

/** Commercials that ended (delivered, failed, cancelled) with a film still in the store. */
async function sweepLaunchStores(): Promise<void> {
  const ended = await prisma.projectImageJob.findMany({
    where: {
      ...LAUNCH_PLAN_FILTER,
      status: { notIn: [...LIVE_STATUSES] },
      createdAt: { gt: new Date(Date.now() - LAUNCH_SWEEP_WINDOW_MS) },
      AND: {
        settings: { path: ["launchFilm", "cleanedAt"], equals: Prisma.DbNull },
      },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, projectId: true },
    take: 5,
  });
  for (const job of ended)
    await cleanLaunchFilm(job).catch((error: unknown) => {
      emitCoreWarning(
        {
          operation: LAUNCH_FILM_OPERATION,
          imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
        },
        {
          message: "A launch film's stored parts were not removed",
          why: "Deleting them from the studio store threw",
          fix: "The next pass of /sync/launch-films tries again.",
        },
      );
    });
}

/**
 * Writes what became of the film (`launchOutcomeSchema`) under the settlement
 * lease, renewing the lease with it. False when the lease is no longer ours.
 */
async function recordLaunchOutcome(
  job: ProjectImageJob,
  lease: string,
  launchFilm: LaunchOutcome & Record<string, unknown>,
): Promise<boolean> {
  const music = launchMusicCost(job.settings);
  const written = await patchSettlementSettings(
    job.settings,
    { id: job.id, settleLeaseOwner: lease },
    { launchFilm: { ...launchFilm, ...(music ? { music } : {}) } },
    { settleLeaseAt: new Date() },
  );
  return written.count > 0;
}

/**
 * What the film's music cost at fal's list price, beside the director's spend.
 * Every outcome carries it, so the film, the cut that failed and the ordinary
 * edit all show it once.
 */
function launchMusicCost(settings: Prisma.JsonValue) {
  const film = readSettingsRecord(settings).film;
  const asked = launchMusicSchema.safeParse(
    typeof film === "object" && film !== null && "launchMusic" in film
      ? film.launchMusic
      : undefined,
  ).data;
  if (!asked) return undefined;
  return {
    model:
      asked.kind === "score"
        ? LAUNCH_SCORE_ENDPOINT
        : TALKING_VIDEO_MUSIC_ENDPOINT,
    usd: asked.usd,
    ...(asked.after ? { scoreWas: asked.after } : {}),
  };
}

/**
 * The film's finished checkpoint when settlement may cut it, or null when
 * the commercial must be cut the ordinary way: the film failed, was not ready
 * in time, or a cut of it was already tried. Throws `LaunchFilmPending` while
 * the film may still become ready. Reads the stored outcome and the
 * checkpoint only, so settlement asks before it downloads or reads anything.
 */
async function launchFilmToCut(
  job: ProjectImageJob,
  lease: string,
): Promise<LaunchState | null> {
  const giveUp = async (why: string, also: Record<string, unknown> = {}) => {
    warnLaunchFilm(job.id, why);
    await recordLaunchOutcome(job, lease, { ...also, delivered: false }).catch(
      () => false,
    );
    return null;
  };
  const outcome = readLaunchOutcome(job.settings);
  if (outcome.delivered === false) return null;
  // One try at the cut: an earlier one that started and never recorded how it
  // ended died or timed out, and would again.
  if (outcome.cutStartedAt !== undefined && outcome.delivered !== true)
    return giveUp("An earlier cut of the film did not finish", {
      cutStartedAt: outcome.cutStartedAt,
    });
  let state: LaunchState | null;
  try {
    state = await readLaunchState(launchStore(job));
  } catch (error) {
    warnLaunchFilm(job.id, "Reading its checkpoint threw", error);
    await recordLaunchOutcome(job, lease, { delivered: false }).catch(
      () => false,
    );
    return null;
  }
  if (!state || state.status === "failed")
    return giveUp(state?.failure ?? "Its checkpoint could not be read", {
      spend: state?.spend,
    });
  if (state.status === "ready") return state;
  const since =
    Number(readSettingsRecord(job.settings).launchFilmWaitingSince) ||
    Date.now();
  if (
    Date.now() - since < LAUNCH_WAIT_MS &&
    Date.now() - state.startedAt < LAUNCH_GIVE_UP_MS
  )
    throw new LaunchFilmPending(since);
  return giveUp(
    state.scenes.length
      ? `Its parts were not ready in time (${state.status})`
      : LAUNCH_NEVER_REACHED,
    { spend: state.spend },
  );
}

/**
 * The launch film cut from its finished checkpoint, or null when the cut
 * failed and the commercial is cut the ordinary way now. A cut that failed
 * late throws `LaunchFilmPending`: the ordinary edit would not fit in what is
 * left of this settlement's lease, so the next settlement makes it.
 */
async function cutLaunchFilm(
  job: ProjectImageJob,
  plan: LaunchPlan,
  state: LaunchState,
  input: {
    seconds: number;
    footage: Partial<Record<Film["takes"][number]["name"], Uint8Array>>;
    music: Uint8Array;
    /** What the film's music request was, from the film. */
    asked?: LaunchMusic;
    lease: string;
  },
): Promise<Uint8Array | null> {
  const cutStartedAt = Date.now();
  // Before the cut, as a talking video's edit is marked: a cut that takes the
  // invocation down with it must not be started again.
  const marked = await recordLaunchOutcome(job, input.lease, {
    cutStartedAt,
  }).catch((error: unknown) => {
    warnLaunchFilm(job.id, "Its cut could not be marked as started", error);
    return null;
  });
  if (marked === null) return null;
  if (!marked) throw new SettlementLeaseLost();
  try {
    const store = launchStore(job);
    const [{ assembleLaunchFilm }, voice] = await Promise.all([
      import("@/lib/image-studio/launch-film-render"),
      store.get(plan.voice),
    ]);
    if (!voice) throw new Error("The launch film's voice is missing");
    let sound: Record<string, unknown> = { designed: false };
    const film = await assembleLaunchFilm({
      scenes: state.scenes,
      seconds: input.seconds,
      // One part at a time, straight to the cut's disk.
      parts: (name) => store.get(name),
      takes: input.footage,
      voice,
      music: input.music,
      ...(getEnv().CMO_VIDEO_MUSIC === "on"
        ? {
            sound: {
              spans: launchSectionSpans(plan.script, plan.words),
              ...(input.asked?.kind === "score" && input.asked.times
                ? { score: input.asked.times }
                : {}),
              onPlan: (made) => {
                sound = {
                  designed: true,
                  bpm: made.beat?.bpm,
                  beatConfidence: made.beat?.confidence,
                  fitted: made.fit !== null,
                  onBars: made.fit?.bars ?? false,
                  sounds: made.sounds.length,
                  ...(made.score ? { score: made.score } : {}),
                };
              },
              onFallback: (error) =>
                recordCoreWarning(
                  {
                    operation: LAUNCH_FILM_OPERATION,
                    imageJobs: [
                      { id: job.id, failure: messageSafeErrorFields(error) },
                    ],
                  },
                  {
                    message: "A launch film got the plain music mix",
                    why: "Measuring its music, making its sounds or mixing them threw",
                    fix: "The film is delivered with the voice over the music as it came. If this repeats, cut the film again in the launch film lab (FILM_RECUT) and read the error.",
                  },
                ),
            },
          }
        : {}),
      timeoutMs: LAUNCH_CUT_TIMEOUT_MS,
    });
    const delivered = {
      cutStartedAt,
      delivered: true,
      spend: state.spend,
      scenes: state.scenes.length,
      framesRendered: state.framesRendered,
      renderMs: state.renderMs,
      cutMs: Date.now() - cutStartedAt,
      sound,
    };
    // The review reads this record: without it the film is not delivered.
    if (!(await recordLaunchOutcome(job, input.lease, delivered)))
      throw new SettlementLeaseLost();
    return film;
  } catch (error) {
    if (error instanceof SettlementLeaseLost) throw error;
    warnLaunchFilm(job.id, "Cutting the finished film threw", error);
    await recordLaunchOutcome(job, input.lease, {
      cutStartedAt,
      delivered: false,
    }).catch(() => false);
    if (Date.now() - cutStartedAt > LAUNCH_CUT_INLINE_FALLBACK_MS)
      throw new LaunchFilmPending(
        Number(readSettingsRecord(job.settings).launchFilmWaitingSince) ||
          cutStartedAt,
      );
    return null;
  }
}

const COMMERCIAL_ERROR_CODES = new Map<string, string>([
  ["Unsupported or overlong commercial copy", "copy_validation"],
  ["Missing commercial product proof", "missing_product_proof"],
  ["The narration leaves no room for the payoff", "narration_too_long"],
  ["Commercial exceeds original quote", "exceeds_original_quote"],
  ["Commercial exceeds quote", "exceeds_quote"],
  ["Commercial request refused", "request_refused"],
  ["Commercial interrupted before the next shot", "interrupted"],
  ["Unexpected commercial response", "unexpected_response"],
  ["Lost commercial lease", "lost_lease"],
  ["Incomplete commercial", "incomplete"],
  ["No real product images", "no_product_images"],
  ["Missing accepted shot", "missing_shot"],
  ["Incomplete edit or audio out of sync", "edit_sync"],
  ["Silent video master", "silent_master"],
  ["BLOB_READ_WRITE_TOKEN is not set", "blob_storage"],
]);

const KNOWN_TAKE_DEFECT_KINDS = new Set([
  "short take",
  "blank frames",
  "frozen action",
  "wrong aspect ratio",
]);

const KNOWN_MODEL_DEFECT_CATEGORIES = new Set([
  "anatomy",
  "garbled_objects",
  "unwanted_text",
  "unsafe",
  "wrong_scene",
  "identity_mismatch",
]);

function classifySpecificCommercialError(error: unknown): string | undefined {
  const safeName = safeErrorName(error);
  const safeCode = safeErrorCode(error);
  let message = "";
  try {
    if (error instanceof Error && typeof error.message === "string") {
      message = error.message;
    }
  } catch {
    message = "";
  }
  const known = COMMERCIAL_ERROR_CODES.get(message);
  if (known) return known;
  if (safeName === "ZodError") return "schema_validation";
  if (safeName === "AiGatewayBudgetError") return "ai_budget_exceeded";
  if (safeName === "SokoBotModelPolicyError") return "model_policy";
  if (safeName === "VideoReviewError") return "video_review";
  if (safeName === "BrowserBusy" || safeName === "DecodeBusy") {
    return "capacity_busy";
  }
  if (safeName.startsWith("Blob")) return "blob_storage";
  if (
    safeName === "GatewayTimeoutError" ||
    safeName === "TimeoutError" ||
    safeName === "AbortError"
  ) {
    return "prep_timeout";
  }
  if (safeName.startsWith("Gateway")) return "gateway_error";
  if (
    /^Download of .* failed \(\d+\)$/.test(message) ||
    message.endsWith("does not match its pinned hash") ||
    message.startsWith("Set FFMPEG_PATH ")
  ) {
    return "ffmpeg_setup";
  }
  if (message.startsWith("ffmpeg exited with ") || safeCode === "ENOENT") {
    return "ffmpeg_error";
  }
  if (
    safeCode === "EACCES" ||
    safeCode === "EPERM" ||
    safeCode === "ENOSPC" ||
    safeCode === "ENOMEM"
  ) {
    return "runtime_resource_error";
  }
  if (
    message === "Commercial edit exceeds source" ||
    message === "Commercial edit has the wrong length"
  ) {
    return "edit_timeline";
  }
  if (
    /\b(?:extract|composite|unsupported image format|Input buffer|Input image|pixel limit|sharp|Vips)\b/i.test(
      message,
    )
  ) {
    return "render_image_error";
  }
  return undefined;
}

function classifyCommercialErrorCode(error: unknown): string {
  try {
    return (
      classifyFromErrorChain(error, classifySpecificCommercialError) ??
      classifyFromErrorChain(error, (entry) =>
        safeErrorName(entry).startsWith("AI_")
          ? "model_direction_error"
          : undefined,
      ) ??
      "unknown"
    );
  } catch {
    return "unknown";
  }
}

function classifyTakeDefectKind(
  defect: string | undefined,
  defectCategory?: string,
): string | null {
  if (!defect) return null;
  if (KNOWN_TAKE_DEFECT_KINDS.has(defect)) return defect;
  if (defectCategory && KNOWN_MODEL_DEFECT_CATEGORIES.has(defectCategory)) {
    return `model_review:${defectCategory}`;
  }
  return "model_review";
}

export interface CreateShortVideoJobInput {
  /** Core's month media (cmo-media-maker), as for a talking video. */
  forCmoMonth?: boolean;
  /** A remake Alexa asked for, as for an image. */
  platformPaid?: boolean;
  projectId: string;
  workspaceId: string;
  userId: string;
  format: ShortVideoFormat;
  /** What the voice says, or for a slideshow the lines shown, one a picture. */
  script: string;
  /** The words over the first seconds; omitted, they are written from the script. */
  hookLine?: string | null;
  /** Owner feedback on a visual remake, never spoken. */
  direction?: string;
  /** A launch's real date, as its card shows it. */
  launchDate?: string;
  voice: string;
  /** ISO 639-1 language of the script. */
  languageCode: string;
  /**
   * The studio's pictures and Files images the short shows, in order. A
   * person's request names who reads the Files, checked at once; Core's
   * month media is checked when the short is sent.
   */
  pictures: { assetIds: string[]; fileIds: string[]; actor?: FileActor };
  /** The shapes to cut it in; vertical alone when omitted. */
  shapes?: VideoShape[];
  idempotencyKey: string;
}

/**
 * Create (or replay) a short: a vertical video without a presenter, cut from
 * the brand's pictures and site to a voice or to music. Stored as a talking
 * video, so it is listed, published and charged like one.
 */
export async function createShortVideoJob(input: CreateShortVideoJobInput) {
  const access = await requireProjectAccess({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
  });
  requireStudioBlobToken();
  const spoken = !SHORT_VIDEO_TEXT_FORMATS.includes(input.format);
  const pictureCount =
    input.pictures.assetIds.length + input.pictures.fileIds.length;
  if (pictureCount > SHORT_VIDEO_MAX_PICTURES)
    throw unprocessableEntity(
      `A short shows at most ${SHORT_VIDEO_MAX_PICTURES} pictures.`,
      { kind: "invalid_video_settings" },
    );
  const shapes = wantedShapes(input.format, input.shapes);
  const storyboardPending =
    input.forCmoMonth === true &&
    input.format === "voiceover" &&
    shapes.shape === "9:16";
  const needsSource = !storyboardPending || shapes.shapes.length > 0;
  const showsSite =
    needsSource && (await talkingVideoShowsSite(input.projectId));
  if (needsSource && pictureCount === 0 && !showsSite)
    throw unprocessableEntity(
      "Add a picture, or a website to the Project, for the short to show.",
      { kind: "invalid_video_settings" },
    );
  if (input.format === "site_tour" && !showsSite)
    throw unprocessableEntity("A website tour needs the Project's website.", {
      kind: "invalid_video_settings",
    });
  const launchDate =
    input.format === "launch" ? input.launchDate?.trim() || null : null;
  if (input.format === "launch" && !launchDate)
    throw unprocessableEntity("A launch needs the date of what it announces.", {
      kind: "invalid_video_settings",
    });
  if (posesAsCustomerTestimonial(input.script))
    throw unprocessableEntity(TALKING_VIDEO_TESTIMONIAL_MESSAGE, {
      kind: "talking_video_testimonial",
    });
  if (input.pictures.assetIds.length > 0) {
    const found = await prisma.projectImageAsset.count({
      where: {
        id: { in: input.pictures.assetIds },
        projectId: input.projectId,
        mediaType: ProjectImageMediaType.IMAGE,
      },
    });
    if (found !== new Set(input.pictures.assetIds).size)
      throw notFound("A picture for the short was not found");
  }

  const settings: TalkingVideoSettings = {
    durationSeconds: talkingVideoQuotedSeconds(input.script),
    resolution: TALKING_VIDEO_RESOLUTION,
    voice: spoken ? input.voice : "",
    presenterId: null,
    languageCode: input.languageCode,
    words: [],
    hookLine: spoken ? input.hookLine?.trim() || null : null,
    siteShots: showsSite,
    sitePagePathname: null,
    broll: false,
    brollRequestId: null,
    music: true,
    musicRequestId: null,
    format: input.format,
    ...(storyboardPending ? { storyboardPending: true } : {}),
    ...(storyboardPending && input.direction?.trim()
      ? { direction: input.direction.trim() }
      : {}),
    ...(launchDate ? { launchDate } : {}),
    picturePathnames: [],
    ...shapes,
  };
  return await reserveAndSend({
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    sessionId: null,
    prompt: input.script,
    idempotencyKey: input.idempotencyKey,
    forCmoMonth: input.forCmoMonth,
    platformPaid: input.platformPaid,
    kind: ProjectImageJobKind.TALKING_VIDEO,
    model: TALKING_VIDEO_MUSIC_ENDPOINT,
    settings,
    referenceAssetIds: input.pictures.assetIds,
    referenceFileIds: input.pictures.fileIds,
    referenceFileActor: input.pictures.actor,
    maxReferences: SHORT_VIDEO_MAX_PICTURES,
    parentAssetId: null,
    organizationId: access.organizationId,
    chargedCredits: creditsPerShortVideo(input.script, input.format),
  });
}

function isVideoKind(kind: ProjectImageJobKind): boolean {
  return (
    kind === ProjectImageJobKind.TEXT_TO_VIDEO ||
    kind === ProjectImageJobKind.IMAGE_TO_VIDEO ||
    kind === ProjectImageJobKind.TALKING_VIDEO
  );
}

/**
 * A talking video's second provider request, made once its presenter clip is
 * back: the presenter's cut-out when the video shows the brand's site, or
 * captions when the voice's words could not be timed for Core's own edit.
 * Null when the clip needs neither.
 */
function talkingVideoSecondStep(
  settings: TalkingVideoSettings,
  videoUrl: string,
): { endpoint: string; input: Record<string, unknown> } | null {
  if (settings.format) return null;
  if (settings.words.length === 0)
    return {
      endpoint: TALKING_VIDEO_CAPTION_ENDPOINT,
      input: buildTalkingVideoCaptionInput({
        videoUrl,
        languageCode: settings.languageCode,
      }),
    };
  if (settings.sitePagePathname || settings.siteDesktopPagePathname)
    return {
      endpoint: TALKING_VIDEO_CUTOUT_ENDPOINT,
      input: buildTalkingVideoCutoutInput({ videoUrl }),
    };
  return null;
}

/**
 * The endpoint a job's provider request was sent to. A talking video's second
 * request is on another endpoint than the model the row names.
 */
function queueModel(job: {
  model: string;
  pendingMediaUrl: string | null;
  settings: Prisma.JsonValue;
}): string {
  if (!job.pendingMediaUrl) return job.model;
  return (
    talkingVideoSecondStep(
      readTalkingVideoSettings(job.settings),
      job.pendingMediaUrl,
    )?.endpoint ?? job.model
  );
}

/**
 * The voice is a constant 128 kbps mp3, so its size gives its length when the
 * voice service sends no word timings.
 */
const MP3_BYTES_PER_SECOND = 16_000;

/** How much longer than its quote a voice may run before the job is refused. */
const VOICE_OVERRUN_LIMIT = 2;

/**
 * Speak a talking video's script and name the presenter photo, as the input
 * its model takes. The voice is kept in the studio's store and on the row.
 */
async function prepareTalkingVideo(
  job: {
    id: string;
    projectId: string;
    workspaceId: string;
    requestedByUserId: string;
    idempotencyKey: string;
    prompt: string;
    model: string;
    settings: Prisma.JsonValue;
    referenceFileIds: string[];
    chargedCents: bigint | null;
  },
  organizationId: string | null,
  step: (reason: ImageJobFailureReason) => void,
): Promise<Record<string, unknown>> {
  const settings = readTalkingVideoSettings(job.settings);
  // Started first: the page loads while the presenter is framed. Awaited
  // before the voice is bought, so a busy browser defers an unpaid job.
  const sitePage = storeTalkingVideoSitePages(job, settings);
  sitePage.catch(() => undefined);
  step("reference_not_sendable");
  const stock = settings.presenterId
    ? findTalkingVideoPresenter(settings.presenterId)
    : null;
  let imageUrl = stock?.imageUrl;
  if (!imageUrl) {
    const fileId = job.referenceFileIds[0];
    if (!fileId) throw new Error("The talking video has no presenter photo.");
    const { bytes } = await downloadStudioFileReference(
      job.workspaceId,
      fileId,
      {
        userId: job.requestedByUserId,
        organizationId,
        kind: automatedRequestKind(job.idempotencyKey),
      },
    );
    imageUrl = await uploadReference({
      bytes: await frameTalkingVideoPresenter(bytes),
      contentType: "image/jpeg",
      fileName: `${fileId}.jpg`,
    });
  }

  const { pages } = await sitePage;
  step("voice_unavailable");
  const { voiceBlobPathname, audioUrl, spokenSeconds, words, hookLine } =
    await speakScript(job, settings);
  const broll = settings.broll ? plannedBroll(words, spokenSeconds) : null;
  // Finish the prompt before renewing so neither paid extra waits on it.
  const prompt = broll
    ? await writeTalkingVideoBrollPrompt({ script: job.prompt, ...broll })
    : null;
  if (prompt || settings.music) await markProviderCall(job.id);
  const [brollRequestId, musicRequestId] = await Promise.all([
    prompt
      ? startTalkingVideoExtra(
          TALKING_VIDEO_BROLL_ENDPOINT,
          buildTalkingVideoBrollInput({ prompt }),
        )
      : null,
    settings.music
      ? startTalkingVideoExtra(
          TALKING_VIDEO_MUSIC_ENDPOINT,
          buildTalkingVideoMusicInput(),
        )
      : null,
  ]);
  const made: TalkingVideoSettings = {
    ...settings,
    durationSeconds: spokenSeconds,
    words,
    hookLine,
    ...pages,
    broll: brollRequestId !== null,
    brollRequestId,
    music: musicRequestId !== null,
    musicRequestId,
  };
  requireWrittenRow(
    await prisma.projectImageJob.update({
      where: { id: job.id, ...CLAIMED_SUBMISSION },
      data: {
        voiceBlobPathname,
        settings: jsonInput(made),
        // What could not be started is not charged for. A job quoted at
        // nothing (platform-paid) stays at nothing.
        ...((job.chargedCents ?? 0n) > 0n &&
        ((settings.siteShots && !made.siteShots) ||
          (settings.broll && !made.broll) ||
          (settings.music && !made.music))
          ? {
              chargedCents: convertCreditsToCents(
                creditsPerTalkingVideo(
                  talkingVideoModelForEndpoint(job.model),
                  job.prompt,
                  made,
                ),
              ),
            }
          : {}),
      },
      select: { id: true },
    }),
  );
  step("request_not_supported");
  return buildTalkingVideoInput({ imageUrl, audioUrl });
}

/**
 * Speak a script, keep the voice in the studio's store, and time its words. The hook line is written beside it unless one was given.
 */
async function speakScript(
  job: Pick<ProjectImageJob, "id" | "projectId" | "prompt" | "idempotencyKey">,
  settings: TalkingVideoSettings,
): Promise<{
  voiceBlobPathname: string;
  audioUrl: string;
  spokenSeconds: number;
  words: SpokenWord[];
  hookLine: string | null;
}> {
  await markProviderCall(job.id);
  const voice = await speakVoiceover({
    text: job.prompt,
    voice: settings.voice,
    languageCode: settings.languageCode,
  });
  const quotedSeconds = settings.durationSeconds;
  const spokenSeconds = Math.ceil(
    voice.durationSeconds ?? voice.bytes.byteLength / MP3_BYTES_PER_SECOND,
  );
  if (spokenSeconds > quotedSeconds * VOICE_OVERRUN_LIMIT)
    throw new Error("The voice ran far longer than the script was quoted at.");
  const stored = await studioPut(
    `projects/${job.projectId}/image-studio/${job.id}-voice.mp3`,
    // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
    voice.bytes as unknown as Buffer,
    {
      access: "private",
      token: requireStudioBlobToken(),
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "audio/mpeg",
      abortSignal: AbortSignal.timeout(60_000),
    },
  );
  const audioUrl = await uploadReference({
    bytes: voice.bytes,
    contentType: "audio/mpeg",
    fileName: `${job.id}.mp3`,
  });
  await markProviderCall(job.id);
  const [words, hookLine] = await Promise.all([
    timeSpokenWords({
      audioUrl,
      script: job.prompt,
      languageCode: settings.languageCode,
    }),
    settings.storyboardPending
      ? null
      : (settings.hookLine ??
        isCmoVideoJob(job).then((isCmo) =>
          writeTalkingVideoHookLine({
            isCmo,
            script: job.prompt,
            languageCode: settings.languageCode,
          }),
        )),
  ]);
  return {
    voiceBlobPathname: stored.pathname,
    audioUrl,
    spokenSeconds,
    words,
    hookLine,
  };
}

/** A short's pictures, framed 9:16 and kept in the studio's store, in order. */
async function storeShortVideoPictures(
  job: {
    id: string;
    projectId: string;
    workspaceId: string;
    requestedByUserId: string;
    idempotencyKey: string;
    referenceAssetIds: string[];
    referenceFileIds: string[];
  },
  organizationId: string | null,
): Promise<{ pathname: string; bytes: Uint8Array }[]> {
  if (!job.referenceAssetIds.length && !job.referenceFileIds.length) return [];
  const assets = await prisma.projectImageAsset.findMany({
    where: { id: { in: job.referenceAssetIds }, projectId: job.projectId },
    select: { id: true, blobPathname: true },
  });
  const sources = [
    ...job.referenceAssetIds.map(async (assetId) => {
      const asset = assets.find((candidate) => candidate.id === assetId);
      if (!asset) throw notFound("A picture for the short was not found");
      return await readAssetBytes(asset.blobPathname);
    }),
    ...job.referenceFileIds.map(
      async (fileId) =>
        (
          await downloadStudioFileReference(job.workspaceId, fileId, {
            userId: job.requestedByUserId,
            organizationId,
            kind: automatedRequestKind(job.idempotencyKey),
          })
        ).bytes,
    ),
  ];
  return await Promise.all(
    sources.map(async (source, index) => {
      const framed = await keepVideoPicture(await source);
      const stored = await studioPut(
        `projects/${job.projectId}/image-studio/${job.id}-picture-${index}.jpg`,
        // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
        framed as unknown as Buffer,
        {
          access: "private",
          token: requireStudioBlobToken(),
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: "image/jpeg",
          abortSignal: AbortSignal.timeout(60_000),
        },
      );
      return { pathname: stored.pathname, bytes: framed };
    }),
  );
}

/** Saved brand pictures one video shows in place of its site. */
const MAX_BRAND_PICTURES = 4;

/**
 * What a video shows when it was given no pictures and its site cannot be
 * captured: the brand's real pictures the Project already has. Empty when it
 * has none; nothing is ever drawn in their place.
 */
async function storeBrandPictures(
  job: Parameters<typeof storeShortVideoPictures>[0],
  organizationId: string | null,
  shape: VideoShape,
) {
  const referenceFileIds = videoFallbackPictureIds(
    await listCmoBrandPictures(job.projectId),
    { tall: shape !== "16:9", limit: MAX_BRAND_PICTURES },
  );
  return await storeShortVideoPictures(
    { ...job, referenceAssetIds: [], referenceFileIds },
    organizationId,
  );
}

/** Why a video has nothing real to show, as its owner can act on it. */
function nothingToShowReason(miss: CaptureMiss | null): ImageJobFailureReason {
  return miss && turnedAway(miss) ? "site_blocked" : "no_product_pictures";
}

/**
 * Get a short ready to send: its pictures copied in, its site captured, its
 * voice spoken and timed (or its lines timed for reading). The request
 * returned is its one paid call: the music.
 */
async function prepareShortVideo(
  job: {
    id: string;
    projectId: string;
    workspaceId: string;
    requestedByUserId: string;
    idempotencyKey: string;
    prompt: string;
    settings: Prisma.JsonValue;
    referenceAssetIds: string[];
    referenceFileIds: string[];
  },
  organizationId: string | null,
  step: (reason: ImageJobFailureReason) => void,
): Promise<Record<string, unknown>> {
  const settings = readTalkingVideoSettings(job.settings);
  const format = settings.format!;
  const sitePage = storeTalkingVideoSitePages(job, settings);
  sitePage.catch(() => undefined);
  step("reference_not_sendable");
  let pictures = await storeShortVideoPictures(job, organizationId);
  // Both sources before the voice is bought: a busy browser defers the short
  // unpaid, and a short with nothing to show fails before it costs anything.
  const { pages, miss } = await sitePage;
  const { storyboardPending, ...prepared } = settings;
  if (
    (!storyboardPending || settings.shapes.length > 0) &&
    !pictures.length &&
    !pages.siteShots
  ) {
    pictures = await storeBrandPictures(job, organizationId, settings.shape);
    if (!pictures.length) {
      step(nothingToShowReason(miss));
      throw new Error("The short has neither pictures nor a site to show.");
    }
  }
  let words: SpokenWord[];
  let seconds: number;
  let hookLine: string | null = null;
  let voiceBlobPathname: string | null = null;
  if (SHORT_VIDEO_TEXT_FORMATS.includes(format)) {
    words = readingTimings(job.prompt);
    seconds = Math.ceil(words.at(-1)?.end ?? 0);
  } else {
    step("voice_unavailable");
    const spoken = await speakScript(job, settings);
    seconds = spoken.spokenSeconds;
    hookLine = spoken.hookLine;
    voiceBlobPathname = spoken.voiceBlobPathname;
    // Words the voice service could not time are spread over the voice.
    words = spoken.words.length
      ? spoken.words
      : readingTimings(job.prompt, seconds);
  }
  step("request_not_supported");
  const storyboard = storyboardPending
    ? await directVoiceover({
        words,
        seconds,
        pictures: pictures.map((picture) => picture.bytes),
        proposedHook: settings.hookLine,
        direction: settings.direction,
      })
    : undefined;
  const made: TalkingVideoSettings = {
    ...prepared,
    durationSeconds: seconds,
    words,
    hookLine: storyboard?.beats[0]?.title ?? hookLine,
    ...(storyboard ? { storyboard } : {}),
    ...pages,
    picturePathnames: pictures.map((picture) => picture.pathname),
  };
  requireWrittenRow(
    await prisma.projectImageJob.update({
      where: { id: job.id, ...CLAIMED_SUBMISSION },
      data: { voiceBlobPathname, settings: jsonInput(made) },
      select: { id: true },
    }),
  );
  return buildTalkingVideoMusicInput();
}

/**
 * Start one of a talking video's extras (its B-roll clip, its music) beside
 * the presenter. No webhook: the edit reads the result when it needs it. Null
 * when fal did not take the request, and the video is made without it.
 */
async function startTalkingVideoExtra(
  model: string,
  input: Record<string, unknown>,
): Promise<string | null> {
  const outcome = await submitToQueue({ model, input, webhookUrl: null });
  return outcome.kind === "queued" ? outcome.requestId : null;
}

/** How long the edit waits for an extra that is still being made. */
const EXTRA_WAIT_MS = 30_000;
const EXTRA_POLL_MS = 5_000;

/**
 * An extra's file, once fal has made it. Null when it failed or is not ready
 * within the wait: the video is edited without it.
 */
async function readTalkingVideoExtra(
  model: string,
  requestId: string | null,
  fallbackContentType: string,
): Promise<Uint8Array | null> {
  if (!requestId) return null;
  try {
    const deadline = Date.now() + EXTRA_WAIT_MS;
    for (;;) {
      const result = await fetchQueueResult({ model, requestId });
      if (result.kind === "media") {
        const { bytes } = await downloadMedia(
          result.media[0]!.url,
          LIMITS.IMAGE_STUDIO_MAX_TALKING_VIDEO_BYTES,
          fallbackContentType,
        );
        return bytes;
      }
      if (result.kind === "error" || Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, EXTRA_POLL_MS));
    }
  } catch {
    return null;
  }
}

/**
 * The site as each wanted shape shows it: a phone's page for the upright and
 * square shapes, a desktop's for widescreen. One after the other, so only one
 * browser runs at a time, and a site that turned the first away is not asked
 * again. `miss` is why a page is missing.
 */
async function storeTalkingVideoSitePages(
  job: { id: string; projectId: string },
  settings: TalkingVideoSettings,
): Promise<{
  pages: Pick<
    TalkingVideoSettings,
    "siteShots" | "sitePagePathname" | "siteDesktopPagePathname"
  >;
  miss: CaptureMiss | null;
}> {
  let miss: CaptureMiss | null = null;
  const store = async (device: "phone" | "desktop") =>
    miss && turnedAway(miss)
      ? null
      : await storeTalkingVideoSitePage(job, device, undefined, (reason) => {
          miss = reason;
        });
  const shapes = settings.storyboardPending
    ? settings.shapes
    : [settings.shape, ...settings.shapes];
  const sitePagePathname =
    settings.siteShots && shapes.some((shape) => shape !== "16:9")
      ? await store("phone")
      : null;
  const siteDesktopPagePathname =
    settings.siteShots && shapes.includes("16:9")
      ? await store("desktop")
      : null;
  return {
    pages: {
      siteShots: sitePagePathname !== null || siteDesktopPagePathname !== null,
      sitePagePathname,
      siteDesktopPagePathname,
    },
    miss,
  };
}

/**
 * Screenshot the Project's website for a talking video and keep it in the
 * studio's store. Null when the Project has no website or it gave no picture;
 * `onMiss` is told why.
 */
async function storeTalkingVideoSitePage(
  job: {
    id: string;
    projectId: string;
  },
  device: "phone" | "desktop" = "phone",
  knownWebsiteUrl?: string | null,
  onMiss?: (miss: CaptureMiss) => void,
): Promise<string | null> {
  try {
    const websiteUrl =
      knownWebsiteUrl !== undefined
        ? knownWebsiteUrl
        : (
            await prisma.project.findUnique({
              where: { id: job.projectId },
              select: { websiteUrl: true },
            })
          )?.websiteUrl;
    if (!websiteUrl) return null;
    const page = await captureTalkingVideoSitePage(websiteUrl, device);
    const stored = await studioPut(
      `projects/${job.projectId}/image-studio/${job.id}-site${device === "desktop" ? "-desktop" : ""}.jpg`,
      // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
      page as unknown as Buffer,
      {
        access: "private",
        token: requireStudioBlobToken(),
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "image/jpeg",
        abortSignal: AbortSignal.timeout(60_000),
      },
    );
    return stored.pathname;
  } catch (error) {
    // No browser came free, or no room to unpack one: the instance's
    // condition, retried later, not a site to go without.
    if (error instanceof BrowserBusy || isDiskFull(error)) throw error;
    const miss = error instanceof SiteShotUnavailable ? error.miss : null;
    if (miss) onMiss?.(miss);
    recordCoreWarning(
      {
        operation: "video_site_shot",
        imageJobs: [
          {
            id: job.id,
            siteShot: { device, ...(miss ?? { reason: "not_stored" }) },
            ...(miss ? {} : { failure: messageSafeErrorFields(error) }),
          },
        ],
      },
      {
        message: "A video went without a picture of the brand's website",
        why:
          miss && turnedAway(miss)
            ? "The website turned our browser away: a bot check, or a 403 or 429"
            : "The page did not load as a usable picture, or could not be stored",
        fix: "The video shows its own or the Project's saved pictures instead, and fails unpaid when there are none. Read siteShot.reason; for bot_check or refused the owner allows CMOxyzBot on their firewall. Never work around the check.",
      },
    );
    return null;
  }
}

/**
 * A person's own credential: a session, an API key or an OAuth token
 * (ADR 0077). Only these may cut a product out of a Drive photo; a Soko Bot
 * may not.
 */
function isUserFileActor(actor: FileActor | undefined): boolean {
  return actor !== undefined && DATA_ROOM_PEOPLE_KINDS.includes(actor.kind);
}

/**
 * These durable prefixes identify automated requests even during recovery.
 * A bot must never inherit the human requester's data-room access.
 */
function automatedRequestKind(
  idempotencyKey: string,
): "soko_bot" | "interactive" {
  return idempotencyKey.startsWith("soko-bot:") ||
    idempotencyKey.startsWith("cmo-media:") ||
    idempotencyKey.startsWith(CMO_COMMERCIAL_PREFIX)
    ? "soko_bot"
    : "interactive";
}

function readVideoSettings(value: Prisma.JsonValue): VideoSettings {
  const raw =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    aspectRatio: typeof raw.aspectRatio === "string" ? raw.aspectRatio : "",
    durationSeconds:
      typeof raw.durationSeconds === "number" ? raw.durationSeconds : 0,
    resolution: typeof raw.resolution === "string" ? raw.resolution : "",
  };
}

/** Reserve the row, then send it if this caller holds the lease. */
async function reserveAndSend(input: ReserveImageJobInput) {
  const { job, created } = await reserveJob(input);
  if (!created) return job;

  if (input.retryCommercialJobId) {
    waitUntil(
      runAsBackgroundWork(async () => {
        if (await claimForSubmission(job.id))
          await sendClaimedJob(job.id, input.organizationId);
      }).catch((error: unknown) => warnStaleJob(job.id, error)),
    );
    return job;
  }

  if (job.parentAssetId) {
    await recordStudioAdEvent({
      workspaceId: input.workspaceId,
      assetId: job.parentAssetId,
      userId: input.userId,
      type: "refined",
      meta: { jobId: job.id },
    });
  }

  if (!(await claimForSubmission(job.id))) {
    // Someone else is already sending this row. Never a second call.
    return (await prisma.projectImageJob.findUnique({
      where: { id: job.id },
    }))!;
  }

  return await sendClaimedJob(
    job.id,
    input.organizationId,
    input.preparePrompt,
  );
}

/**
 * A benchmark lane's job, "sent" to the in-process stub: queued with a stub
 * request id, then settled with deterministic media at once, as fal's webhook
 * would settle it. A talking video (voice, lip-sync, a second provider step)
 * has no stub and fails closed, unsent and uncharged.
 */
async function sendToEvalStub(job: RenderJobIdentity) {
  if (job.kind === ProjectImageJobKind.TALKING_VIDEO)
    return await failBeforeSend(
      job,
      "request_not_supported",
      new Error(BENCHMARK_PAID_MEDIA_REFUSAL),
    );
  requireWrittenRow(
    await prisma.projectImageJob.update({
      where: { id: job.id, ...CLAIMED_SUBMISSION },
      data: {
        status: ProjectImageJobStatus.QUEUED,
        falRequestId: `${EVAL_STUB_REQUEST_PREFIX}${job.id}`,
        submittedAt: new Date(),
        submitLeaseAt: null,
      },
    }),
  );
  // Image Studio is Mainnet only.
  await settleWithMedia(
    createNetworkScope("mainnet"),
    job.id,
    EVAL_STUB_SOURCE,
  );
  return await prisma.projectImageJob.findUniqueOrThrow({
    where: { id: job.id },
  });
}

/** Sends a job whose lease this caller already holds. */
async function sendClaimedJob(
  jobId: string,
  organizationId: string | null,
  preparePrompt?: () => Promise<string>,
) {
  try {
    return await prepareAndSend(jobId, organizationId, preparePrompt);
  } catch (error) {
    // A guarded update can lose to the sweep while an upload is in flight.
    const lostClaim = error instanceof SubmissionClosed;
    if (!lostClaim && !isPrismaRecordNotFoundError(error)) throw error;
    const current = await prisma.projectImageJob.findUniqueOrThrow({
      where: { id: jobId },
    });
    if (
      !lostClaim &&
      (current.status === ProjectImageJobStatus.PENDING ||
        current.status === ProjectImageJobStatus.SUBMITTING)
    )
      throw error;
    return current;
  }
}

/**
 * Hand a claimed job back to reservation recovery, before anything was
 * prepared or bought. Answers at once: a POST or a sync never waits behind
 * another preparation, and the sweep's `recoverReservation` claims it again.
 */
async function returnToReservations(jobId: string) {
  const returned = await prisma.projectImageJob.updateMany({
    where: {
      id: jobId,
      ...CLAIMED_SUBMISSION,
      status: ProjectImageJobStatus.PENDING,
      submittedAt: null,
    },
    // `submitLeaseAt` on an unclaimed row marks the deferral; recovery gives
    // such a row its attempt instead of abandoning it (`recoverReservation`).
    data: { submitAttempts: 0, submitLeaseAt: new Date() },
  });
  // Null once a paid call was marked: then it is no longer provably unsent.
  if (returned.count !== 1) return null;
  return await prisma.projectImageJob.findUniqueOrThrow({
    where: { id: jobId },
  });
}

async function prepareAndSend(
  jobId: string,
  organizationId: string | null,
  preparePrompt?: () => Promise<string>,
) {
  const job = await prisma.projectImageJob.findUniqueOrThrow({
    where: { id: jobId },
  });
  // A benchmark lane buys no media: the job goes to the in-process stub
  // before anything below could prepare or send a paid request.
  // Authoritative, not the cached lane list: a lane registered a moment ago
  // by another process must never reach fal.
  if (await isEvalWorkspaceNow(prisma, job.workspaceId))
    return await sendToEvalStub(job);

  // Keep preparation errors separate from a lost provider response. A
  // withdrawn model, for example, can make buildFalInput throw before send.
  if (job.kind === ProjectImageJobKind.TALKING_VIDEO) {
    // A video's preparation renders a preview, captures the site and decodes
    // every picture: it holds the instance's heavy slot, which settlement and
    // Chromium share (`lib/heavy-work.ts`). Busy, the video goes back to
    // reservation recovery at once; a POST or a sync never waits for it.
    const heavy = tryTakeHeavySlot();
    if (!heavy) {
      const deferred = await returnToReservations(job.id);
      if (deferred) return deferred;
      return await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: job.id },
      });
    }
    // No assembled prompt and no snapshot: the script is spoken as written.
    const isCommercial = Boolean(
      readSettingsRecord(job.settings).commercialBrief,
    );
    let reason: ImageJobFailureReason = "reference_not_sendable";
    let commercialStage: CommercialPrepStage | undefined = isCommercial
      ? "brief"
      : undefined;
    let request: Record<string, unknown>;
    const stopRenewing = holdVideoPreparationLease(job.id);
    const prepDeadlineMs = Date.now() + LAUNCH_PREP_INVOCATION_MS;
    try {
      // The voice is bought here, before the video: a few cents the studio
      // carries when a later step fails, since only a delivery is charged.
      const prepare = isCommercial
        ? prepareCommercial
        : readTalkingVideoSettings(job.settings).format
          ? prepareShortVideo
          : prepareTalkingVideo;
      request = await heavy.run(() =>
        prepare(
          job,
          organizationId,
          (step, stage) => {
            reason = step;
            if (stage) commercialStage = stage;
          },
          prepDeadlineMs,
        ),
      );
    } catch (error) {
      if (error instanceof SubmissionClosed) throw error;
      // Sources are read before the first paid call, so a busy browser or a
      // full temp directory defers the video unpaid; past a paid call it
      // fails as before.
      const deferred =
        error instanceof BrowserBusy || isDiskFull(error)
          ? await returnToReservations(job.id)
          : null;
      if (deferred) return deferred;
      return await failBeforeSend(job, reason, error, commercialStage);
    } finally {
      stopRenewing();
      heavy.release();
    }
    const sent = await submitPreparedJob(job, request);
    // Only with time left in this invocation: a run the platform kills holds
    // the film's lock until it goes stale. The cron starts the film otherwise.
    if (
      isCommercial &&
      hasLaunchPlan(sent.settings) &&
      prepDeadlineMs - Date.now() >= LAUNCH_MIN_RUN_MS
    )
      kickLaunchFilm(job.id, prepDeadlineMs);
    return sent;
  }
  // Decodes wait for their lane only within the first half of the 90 s
  // submission lease, so the upload and the send still fit (`decodeImage`).
  return await runBefore(Date.now() + SUBMIT_LEASE_MS / 2, () =>
    prepareAndSendImage(job, organizationId, preparePrompt),
  );
}

async function prepareAndSendImage(
  job: ProjectImageJob,
  organizationId: string | null,
  preparePrompt?: () => Promise<string>,
) {
  const makeRealistic = readImageStudioRoute(job.settings) === "make_realistic";
  const letteringEdit =
    job.lettering === "ideogram" && job.letteringQuoteCents == null;
  let input: Record<string, unknown>;
  let snapshot: Prisma.ProjectImagePromptSnapshotUncheckedCreateInput;
  // Which half failed, so the person is told the right thing. Set before each
  // step rather than guessed from the message afterwards.
  let preflightReason: ImageJobFailureReason = job.useProductCutout
    ? "product_cutout_unavailable"
    : "reference_not_sendable";
  try {
    if (preparePrompt) {
      preflightReason = "request_not_supported";
      const prepared = await preparePrompt();
      const { promptPending: _pending, ...cleanSettings } = readSettingsRecord(
        job.settings,
      );
      job.prompt = prepared;
      job.settings = cleanSettings as Prisma.JsonValue;
      requireWrittenRow(
        await prisma.projectImageJob.update({
          where: { id: job.id, ...CLAIMED_SUBMISSION },
          data: { prompt: prepared, settings: jsonInput(cleanSettings) },
          select: { id: true },
        }),
      );
      preflightReason = job.useProductCutout
        ? "product_cutout_unavailable"
        : "reference_not_sendable";
    } else if (
      isPromptPending(job.settings) ||
      isUnpreparedStyledChatPrompt(job)
    ) {
      preflightReason = "request_not_supported";
      throw unprocessableEntity(
        "Styled image prompt preparation did not complete before submission.",
      );
    }
    let flatCutout = false;
    if (job.useProductCutout) {
      const cutout = await readProductCutout(job, organizationId);
      flatCutout = await decodeImage(() => isFlatStudioCutout(cutout.bytes));
      const { checksum } = cutout;
      if (job.productCutoutChecksum && job.productCutoutChecksum !== checksum)
        throw unprocessableEntity("The original product photo has changed.");
      if (!job.productCutoutChecksum) {
        requireWrittenRow(
          await prisma.projectImageJob.update({
            where: { id: job.id, ...CLAIMED_SUBMISSION },
            data: { productCutoutChecksum: checksum },
            select: { id: true },
          }),
        );
      }
      preflightReason = "reference_not_sendable";
    }
    // A picture in a reference library style is Cuso's brief alone: the
    // brand block (ad copy, Brand Brain, DESIGN.md, Memory) made its prompt
    // 4,300 characters and was lettered into it (2026-11-20).
    const styled = (job.referenceLibraryIds?.length ?? 0) > 0;
    const includeWebsiteLook =
      (!(letteringEdit && job.exportHeadline) && !styled) ||
      job.model === RECRAFT_VECTOR_ENDPOINT;
    const [imageUrls, brand] = await Promise.all([
      buildReferenceUrls(job, organizationId),
      loadStudioBrand(job.projectId, { includeWebsiteLook }),
    ]);
    preflightReason = "request_not_supported";
    // Brand is for fal only. The stored prompt stays the brief. A missing
    // Design or Memory is ignored so a brand read never blocks a generation.
    const intent = studioImageIntentSchema.safeParse(
      readSettingsRecord(job.settings).studioImageIntent,
    );
    const unlettered = intent.data?.noText === true;
    const backdropPrompt = readSettingsRecord(job.settings).backdropPrompt;
    const backdropInstruction = imageUrls.length
      ? "Edit the supplied advertising backdrop according to the brief. Preserve its camera and framing. Remove any existing product and its shadow."
      : flatCutout
        ? "Illustrate only the empty setting in a restrained flat-color editorial style: clean geometric planes, a clear tabletop and simple directional shadows. Translate the setting and lighting description into graphic shapes that harmonize with flat printed artwork."
        : "Photograph only the empty setting. A single quiet tabletop surface fills the foreground, in focus at the lower center, with soft directional light and subtle material detail.";
    const promptBrand = job.useProductCutout
      ? { ...brand, brandBrain: null, approvedLines: undefined, memory: null }
      : job.exportHeadline
        ? { ...brand, approvedLines: undefined }
        : brand;
    const composedBrief =
      job.variationIndex != null && studioAdVariationIndex(job.prompt) == null
        ? enrichStudioAdBrief(job.prompt, job.variationIndex)
        : job.prompt;
    const brief =
      readSettingsRecord(job.settings).composerAd === true &&
      !job.exportHeadline &&
      !job.useProductCutout
        ? withStudioAdCta(composedBrief)
        : composedBrief;
    const prompt =
      letteringEdit && job.exportHeadline
        ? ""
        : isRealisticRender(job)
          ? `Regenerate the supplied image as a finished illustration or photograph according to the original brief. Preserve the composition, layout, placement, proportions and shapes exactly. Keep every word, spelling and text position exactly as shown. Do not add, remove or rewrite text.\n\nOriginal brief:\n${job.prompt}`
          : styled
            ? job.prompt
            : applyStudioBrandPrompt(
                job.useProductCutout
                  ? backdropInstruction +
                      (readSettingsRecord(job.settings).groundedProduct ===
                      false
                        ? " Leave space in the lower center for a floating product."
                        : " Leave a surface in the lower center for a product cutout.") +
                      " Make an empty advertising backdrop. For a tabletop, keep its top face continuous through the bottom of the frame with its front edge outside the crop. Keep the central area clear. Leave products, people, promotional text, and logos out of the artwork. Use the brief for the setting, palette, and lighting only.\n\n" +
                      (typeof backdropPrompt === "string"
                        ? backdropPrompt
                        : job.prompt)
                  : brief,
                promptBrand,
                job.model === RECRAFT_VECTOR_ENDPOINT,
                unlettered,
              );
    let finalPrompt = prompt;
    if (isVideoKind(job.kind)) {
      const model = findVideoModelForEndpoint(job.model);
      if (!model) throw new Error("Unsupported video model endpoint.");
      input = buildFalVideoInput(model, {
        prompt,
        settings: readVideoSettings(job.settings),
        imageUrl: imageUrls[0] ?? null,
      });
    } else {
      const settings = readSettings(job.settings);
      const photoCount =
        job.useProductCutout || styled
          ? 0
          : job.referenceFileIds.length - (job.brandReferenceCount ?? 0);
      const brandGuidance =
        !styled && job.brandReferenceCount
          ? "\n\nUse the supplied brand images as visual references for the subjects in the brief. Preserve their identifying shapes, colors, and details."
          : "";
      const productPhotoGuidance = photoCount
        ? `\n\nUse the ${photoCount === 1 ? "last reference image" : `last ${photoCount} reference images`} for the advertised product's appearance. Keep its shape, colors, materials, packaging, and any legible label text unless the brief explicitly asks to change them. Preserve the count, orientation, spacing and relative positions of identifying details. Frame the whole silhouette and every identifying feature with breathing room unless the person requested a detail crop. Use the brand palette in the lighting and setting while keeping the product’s own colors.`
        : "";
      const editGeometryGuidance =
        photoCount &&
        job.parentAssetId &&
        job.referenceAssetIds.includes(job.parentAssetId)
          ? " Preserve the source ad’s camera, crop, framing and background arrangement unless the brief changes them. Match the product photo’s landmark positions, handedness and label hues. For a requested lighting change, show the new illumination on the tabletop and background reflections as well as subject highlights. Preserve the underlying label colors."
          : "";
      const [ratioWidth, ratioHeight] = settings.aspectRatio
        .split(":")
        .map(Number);
      const preferredArea = studioHeadlineArea(
        (ratioWidth || 1) * 100,
        (ratioHeight || 1) * 100,
        "top",
      );
      const headlineGuidance =
        job.exportHeadline && makeRealistic
          ? "\n\nInclude this headline exactly as written: " +
            JSON.stringify(job.exportHeadline)
          : job.exportHeadline && !letteringEdit
            ? `\n\nStudio adds the approved headline after generation. Prefer empty space in ${preferredArea}. If the subject occupies it, leave ${studioHeadlineArea((ratioWidth || 1) * 100, (ratioHeight || 1) * 100, "bottom")} clear instead. In either case, leave marketing text out of the artwork. Preserve text printed on the product and its packaging.`
            : "";
      let maskUrl: string | undefined;
      if (letteringEdit) {
        preflightReason = "reference_not_sendable";
        if (!imageUrls[0]) {
          throw new Error(
            "Ideogram lettering needs the delivered backdrop as a reference.",
          );
        }
        const backdropUrl = imageUrls[0];
        const backdrop = await downloadMedia(
          backdropUrl,
          LIMITS.IMAGE_STUDIO_MAX_ASSET_BYTES,
        );
        const mask = await decodeImage(() =>
          renderHeadlineMask(backdrop.bytes),
        );
        if (job.exportHeadline)
          finalPrompt = buildStudioLetteringPrompt(
            job.exportHeadline,
            await readStudioBrandKit(job.projectId),
            studioHeadlineArea(mask.width, mask.height, mask.band),
          );
        await prisma.projectImageJob.update({
          where: { id: job.id },
          data: {
            settings: jsonInput({
              ...readSettingsRecord(job.settings),
              headlineBand: mask.band,
            }),
          },
          select: { id: true },
        });
        maskUrl = await uploadReference({
          bytes: mask.bytes,
          contentType: "image/png",
          fileName: "headline-mask.png",
        });
        preflightReason = "request_not_supported";
      }
      finalPrompt +=
        brandGuidance +
        productPhotoGuidance +
        editGeometryGuidance +
        headlineGuidance;
      if (intent.success && !job.useProductCutout) {
        finalPrompt = [
          scenePrompt(finalPrompt, intent.data),
          studioSceneDirection(
            intent.data,
            settings.aspectRatio === "9:16",
            job.prompt,
            ratioHeight > ratioWidth,
          ),
        ]
          .filter(Boolean)
          .join("\n\n");
      }
      input = buildFalInput(
        {
          prompt: finalPrompt,
          brandColors: brand.look?.colors ?? brand.designColors,
          aspectRatio: settings.aspectRatio,
          resolution: settings.resolution,
          outputFormat: settings.outputFormat,
          seed: settings.seed,
          imageUrls,
          maskUrl,
        },
        job.model,
      );
    }
    snapshot = {
      jobId: job.id,
      finalPrompt:
        typeof input.prompt === "string" ? input.prompt : finalPrompt,
      brandContextHash: crypto
        .createHash("sha256")
        .update(studioBrandPromptBlock(promptBrand, job.prompt, unlettered))
        .digest("hex"),
      brandLook: brand.look ? jsonInput(brand.look) : Prisma.DbNull,
      route: readImageStudioRoute(job.settings) ?? null,
      experimentArm: readStudioRouterArm(job.settings),
      assemblyVersion: STUDIO_PROMPT_ASSEMBLY_VERSION,
      templateId: job.templateId ?? null,
      creativeDirection: job.creativeDirection ?? null,
      variationIndex: job.variationIndex ?? null,
    };
  } catch (error) {
    // No decode turn before the deadline: capacity, so the image goes back
    // to reservations unpaid instead of failing.
    const deferred =
      error instanceof DecodeBusy ? await returnToReservations(job.id) : null;
    if (deferred) return deferred;
    return await failBeforeSend(job, preflightReason, error);
  }

  // Track the write through response completion without holding up the paid call.
  waitUntil(
    runAsBackgroundWork(async () => {
      const { jobId: snapshotJobId, ...data } = snapshot;
      await prisma.projectImagePromptSnapshot.upsert({
        where: { jobId: snapshotJobId },
        create: snapshot,
        update: data,
      });
    }).catch((error: unknown) => {
      // The write carries the prompt, which a database error can quote.
      emitCoreWarning(
        {
          operation: "image_prompt_snapshot",
          imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
        },
        {
          message: "Could not save the prompt snapshot of an image generation",
          why: "The database write of the snapshot failed",
          fix: "The generation goes on without it; only the record of the prompt sent is missing.",
        },
      );
    }),
  );

  return await submitPreparedJob(job, input);
}

interface RenderJobIdentity {
  id: string;
  projectId: string;
  idempotencyKey: string;
  kind: ProjectImageJobKind;
  parentAssetId: string | null;
  settings: Prisma.JsonValue;
}

function isRealisticRender(job: RenderJobIdentity): boolean {
  return (
    job.kind === ProjectImageJobKind.EDIT &&
    readImageStudioRoute(job.settings) === "make_realistic" &&
    job.idempotencyKey.startsWith("studio-realistic:")
  );
}

/** Restore the paid layout only if this render actually transitioned to a terminal state. */
async function withRenderFallback<T extends { id: string } | { count: number }>(
  job: RenderJobIdentity | null,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const parentId = job?.parentAssetId;
  if (!parentId || !isRealisticRender(job)) return write(prisma);
  const { result, restored } = await serializableTransaction(async (tx) => {
    const result = await write(tx);
    if ("count" in result && result.count === 0)
      return { result, restored: null };
    const [restored] = await tx.projectImageAsset.updateManyAndReturn({
      where: {
        id: parentId,
        projectId: job.projectId,
        jobId: job.idempotencyKey.slice("studio-realistic:".length),
        model: RECRAFT_VECTOR_ENDPOINT,
        hiddenAt: { not: null },
      },
      data: { hiddenAt: null },
      select: {
        id: true,
        projectId: true,
        job: { select: { requestedByUserId: true } },
      },
    });
    return { result, restored };
  }, "The image changed while finishing the render. Try again.");
  if (restored) {
    try {
      const access = await requireProjectAccessForUser({
        projectId: restored.projectId,
        userId: restored.job.requestedByUserId,
      });
      const file = await ensureStudioAssetDriveFile({
        ...access,
        assetId: restored.id,
      });
      if (!file) throw new Error("Restored layout file was not activated");
    } catch (error) {
      recordCoreWarning(
        {
          operation: "image_job_settle",
          imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
        },
        {
          message: "Could not add the restored layout to Files",
          why: "Copying the layout into the Content Studio folder failed",
          fix: "The layout is available in Studio. Attaching it retries the copy.",
        },
      );
    }
  }
  return result;
}

function finishWithoutAsset(
  job: RenderJobIdentity | null,
  where: Prisma.ProjectImageJobWhereInput,
  status: "FAILED" | "CANCELED" | "ORPHANED",
  reason: ImageJobFailureReason,
  error = imageJobFailureMessage(reason),
) {
  return withRenderFallback(job, (tx) =>
    tx.projectImageJob.updateMany({
      where,
      data: {
        status,
        error,
        failureReason: reason,
        settledAt: new Date(),
      },
    }),
  );
}

function failSubmission(
  job: RenderJobIdentity,
  reason: ImageJobFailureReason,
  where: Prisma.ProjectImageJobWhereUniqueInput = {
    id: job.id,
    ...CLAIMED_SUBMISSION,
  },
) {
  return withRenderFallback(job, (tx) =>
    tx.projectImageJob
      .update({
        where,
        data: {
          status: ProjectImageJobStatus.FAILED,
          error: imageJobFailureMessage(reason),
          failureReason: reason,
          settledAt: new Date(),
          submitLeaseAt: null,
        },
      })
      .then(requireWrittenRow),
  );
}

/** Settle a job whose request could not be prepared. Nothing was sent. */
async function failBeforeSend(
  job: RenderJobIdentity,
  reason: ImageJobFailureReason,
  error: unknown,
  commercialStage?: CommercialPrepStage,
) {
  const jobId = job.id;
  const commercialErrorCode = classifyCommercialErrorCode(error);
  const causeErrorNames = commercialStage ? safeCauseErrorNames(error) : [];
  // The error can quote the prompt it was building, so no cause.
  recordCoreWarning(
    {
      operation: "image_job_submit",
      imageJobs: [
        {
          id: jobId,
          failureReason: reason,
          failure: messageSafeErrorFields(error),
          ...(commercialErrorCode !== "unknown" ? { commercialErrorCode } : {}),
          ...(commercialStage
            ? {
                commercialPrep: {
                  stage: commercialStage,
                  code: commercialErrorCode,
                  ...(causeErrorNames.length ? { causeErrorNames } : {}),
                },
              }
            : {}),
        },
      ],
    },
    {
      message: "An image generation failed before it was sent",
      why: "Preparing the request for the image provider threw",
      fix: "Nothing was sent or charged and the job is marked failed. If this repeats, look up failureReason and the error name under failure.",
    },
  );
  // Nothing to give back: the charge happens on delivery, and there was none.
  return await failSubmission(job, reason);
}

/** The paid call: send a prepared request and record what the provider said. */
async function submitPreparedJob(
  job: RenderJobIdentity & { model: string },
  input: Record<string, unknown>,
) {
  const url = webhookUrl();
  await markProviderCall(job.id);
  const where = {
    id: job.id,
    status: {
      in: [
        ProjectImageJobStatus.SUBMITTING,
        ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
      ],
    },
    AND: { falRequestId: null },
  };
  const outcome = await submitToQueue({
    model: job.model,
    input,
    webhookUrl: url,
  });

  switch (outcome.kind) {
    case "queued":
      return requireWrittenRow(
        await prisma.projectImageJob.update({
          where,
          data: {
            status: ProjectImageJobStatus.QUEUED,
            falRequestId: outcome.requestId,
            error: null,
            failureReason: null,
            submitLeaseAt: null,
          },
        }),
      );
    case "rejected": {
      // fal answered and refused, so it enqueued nothing and charged nothing.
      // The provider's message can quote the prompt, so only its status.
      recordCoreWarning(
        {
          operation: "image_job_submit",
          imageJobs: [
            { id: job.id, provider: { name: "fal", status: outcome.status } },
          ],
        },
        {
          message: "The image provider refused a generation",
          why: "fal answered the submission with a rejection",
          fix: "Nothing was queued or charged and the job is marked failed. Look up the status under provider.",
        },
      );
      return await failSubmission(job, "provider_rejected", where);
    }
    case "uncertain":
      recordCoreWarning(
        { operation: "image_job_submit", imageJobs: [{ id: job.id }] },
        {
          message:
            "Could not tell whether the image provider received a generation",
          why: "The submission to fal ended without a clear answer",
          fix: "The job is marked uncertain and is never refunded on its own; reconciling it asks fal for the outcome.",
        },
      );
      return requireWrittenRow(
        await prisma.projectImageJob.update({
          where,
          data: {
            status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
            error: imageJobFailureMessage("submission_uncertain"),
            failureReason: "submission_uncertain",
            submitLeaseAt: null,
          },
        }),
      );
  }
}

function warnStaleJob(id: string, error: unknown) {
  recordCoreWarning(
    {
      operation: "image_job_reconcile",
      imageJobs: [{ id, failure: messageSafeErrorFields(error) }],
    },
    {
      message: "Could not reconcile a stale image job",
      why: "Recovering, cancelling or reconciling the job threw",
      fix: "The job stays live; the next image-jobs sync tries again.",
    },
  );
}

/**
 * Resolve rows whose submitter never came back.
 *
 * Before the send marker, failing the row releases its credit hold. Charges
 * happen on delivery. After the marker, fal may have received the request
 * even if we lost its answer. Neither case permits a second claim.
 *
 * A read sweeps only the Project it reads: one workspace's page load must not
 * touch another's jobs. Only the maintenance cron sweeps every Project.
 */
export async function sweepStalledSubmissions(
  now: Date = new Date(),
  scope?: { projectId: string },
): Promise<number> {
  const stalled = {
    ...(scope ? { projectId: scope.projectId } : {}),
    submitLeaseAt: { lt: new Date(now.getTime() - SUBMIT_LEASE_MS) },
  };
  const preparing = {
    ...stalled,
    status: ProjectImageJobStatus.PENDING,
    submitAttempts: 1,
    submittedAt: null,
    falRequestId: null,
  };
  const expired = await prisma.projectImageJob.findMany({
    where: preparing,
    select: {
      id: true,
      projectId: true,
      kind: true,
      settings: true,
      parentAssetId: true,
      idempotencyKey: true,
    },
  });
  let abandoned = 0;
  for (const job of expired) {
    try {
      // Recheck the claim inside the write. A concurrent sender may have
      // renewed it since selection. Restore a paid layout only if we won.
      const result = await withRenderFallback(job, (tx) =>
        tx.projectImageJob.updateMany({
          where: { id: job.id, ...preparing },
          data: {
            status: ProjectImageJobStatus.FAILED,
            failureReason: "abandoned_before_send",
            error: imageJobFailureMessage("abandoned_before_send"),
            settledAt: now,
            submitLeaseAt: null,
          },
        }),
      );
      abandoned += result.count;
    } catch (error) {
      warnStaleJob(job.id, error);
    }
  }
  // Old workers could send without a timestamp. Treat every expired
  // SUBMITTING lease conservatively across the deployment boundary.
  const uncertain = await prisma.projectImageJob.updateMany({
    where: { ...stalled, status: ProjectImageJobStatus.SUBMITTING },
    data: {
      status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
      error: imageJobFailureMessage("submission_uncertain"),
      failureReason: "submission_uncertain",
      submitLeaseAt: null,
    },
  });
  // Agent markup lives only on the request until stored. A crashed renderer
  // cannot be resumed by polling a provider.
  const drawings = await prisma.projectImageJob.updateMany({
    where: {
      ...(scope ? { projectId: scope.projectId } : {}),
      model: DRAW_SVG_MODEL,
      status: ProjectImageJobStatus.RUNNING,
      createdAt: { lt: new Date(now.getTime() - SETTLE_LEASE_MS) },
    },
    data: {
      status: ProjectImageJobStatus.FAILED,
      failureReason: "invalid_vector_image",
      error: imageJobFailureMessage("invalid_vector_image"),
      settledAt: now,
    },
  });
  const creativeHarnesses = await prisma.projectImageJob.updateMany({
    where: {
      ...(scope ? { projectId: scope.projectId } : {}),
      model: CREATIVE_HARNESS_MODEL,
      status: {
        in: [
          ProjectImageJobStatus.PENDING,
          ProjectImageJobStatus.SUBMITTING,
          ProjectImageJobStatus.RUNNING,
        ],
      },
      createdAt: { lt: new Date(now.getTime() - CREATIVE_HARNESS_STALL_MS) },
    },
    data: {
      status: ProjectImageJobStatus.FAILED,
      failureReason: "creative_harness_failed",
      error: imageJobFailureMessage("creative_harness_failed"),
      settledAt: now,
    },
  });
  // A missing request id cannot be polled or matched by a webhook. Close
  // only the stalled attempt. A replacement still requires an explicit retry.
  const lostCommercials = await prisma.projectImageJob.updateMany({
    where: {
      ...(scope ? { projectId: scope.projectId } : {}),
      kind: ProjectImageJobKind.TALKING_VIDEO,
      idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX },
      status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
      falRequestId: null,
      updatedAt: {
        lt: new Date(now.getTime() - UNCERTAIN_SUBMISSION_GRACE_MS),
      },
    },
    data: {
      status: ProjectImageJobStatus.FAILED,
      failureReason: "submission_uncertain",
      error:
        "The video provider did not confirm this request. No credits were charged.",
      settledAt: now,
      settleLeaseAt: null,
      settleLeaseOwner: null,
      submitLeaseAt: null,
    },
  });
  return (
    abandoned +
    uncertain.count +
    drawings.count +
    creativeHarnesses.count +
    lostCommercials.count
  );
}

type PrefetchedStatus = {
  requestId: string;
  status: Awaited<ReturnType<typeof fetchQueueStatus>>;
};

/**
 * The provider status read `reconcileJob` would make for this job, made ahead
 * of it, or undefined when it settles without one. Only a read: nothing here
 * writes or settles, so reads for several jobs can run at once. Errors are left
 * to `reconcileJob`, which reads again and reports them.
 */
async function prefetchProviderStatus(
  jobId: string,
): Promise<PrefetchedStatus | undefined> {
  try {
    const job = await prisma.projectImageJob.findUnique({
      where: { id: jobId },
    });
    if (
      !job?.falRequestId ||
      isVideoShapeJob(job) ||
      !(LIVE_STATUSES as readonly string[]).includes(job.status) ||
      readRefusedMedia(job) ||
      isEvalStubRequest(job.falRequestId)
    )
      return undefined;
    const requestId = job.falRequestId;
    const status = await fetchQueueStatus({
      model: queueModel(job),
      requestId,
    });
    return { requestId, status };
  } catch {
    return undefined;
  }
}

/**
 * Ask fal what happened, and settle the job if it has an answer.
 *
 * Safe to call from a webhook, a status read, or the cron sweep. Settlement is
 * keyed on the job row, so concurrent callers converge on one asset.
 */
export async function reconcileJob(
  scope: MainnetScope,
  jobId: string,
  prefetched?: PrefetchedStatus,
): Promise<void> {
  const job = await prisma.projectImageJob.findUnique({ where: { id: jobId } });
  if (!job) return;
  if (isVideoShapeJob(job)) {
    await settleVideoShapeJob(scope, job);
    return;
  }
  // Without a provider request id there is nothing to ask about.
  if (!job.falRequestId) return;
  // Includes SUBMISSION_UNCERTAIN: we hold its request id, so the provider can
  // still tell us it succeeded. Refusing to look was what made paid images
  // behind an outage permanently unreachable.
  if (!(LIVE_STATUSES as readonly string[]).includes(job.status)) {
    return;
  }
  // fal already delivered it and settlement was refused for capacity.
  const refused = readRefusedMedia(job);
  if (refused) {
    const { url, requestId, ...mediaInfo } = refused;
    await settleWithMedia(scope, job.id, url, mediaInfo, requestId, {
      fromReconcile: true,
    });
    return;
  }
  // A benchmark lane's stub job: fal never saw it, so it's never asked.
  if (isEvalStubRequest(job.falRequestId)) {
    await settleWithMedia(
      scope,
      job.id,
      EVAL_STUB_SOURCE,
      undefined,
      undefined,
      { fromReconcile: true },
    );
    return;
  }

  // A status read ahead of this call counts only for the request it asked about.
  const status =
    prefetched?.requestId === job.falRequestId
      ? prefetched.status
      : await fetchQueueStatus({
          model: queueModel(job),
          requestId: job.falRequestId,
        });

  // A read that never reached fal tells us nothing about the job, so it must
  // not settle it. Count it, keep the row live, and let a later attempt — or
  // the provider's own callback — finish it. Only a run of failures long
  // enough to be structural gives up.
  if (status.kind === "unreachable") {
    await noteUnreachable(job.id, status.message, "status");
    return;
  }

  await prisma.projectImageJob.updateMany({
    where: { id: job.id },
    data: { polledAt: new Date() },
  });
  // Only the status read got through. A continuing result or authorization
  // failure keeps its own elapsed time.
  await noteReachable(job.id, "status");

  switch (status.kind) {
    case "in_queue":
      if (isTalkingVideoSecondStepStalled(job)) {
        await cancelQueued({
          model: queueModel(job),
          requestId: job.falRequestId,
        });
        if (
          await deliverUncaptionedTalkingVideo(
            scope,
            job,
            "The talking video's second step stayed queued past 15 minutes",
          )
        )
          return;
      }
      // The provider still has it. If we had given up on it, take that back.
      await prisma.projectImageJob.updateMany({
        where: {
          id: job.id,
          status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
        },
        data: { status: ProjectImageJobStatus.QUEUED, settledAt: null },
      });
      return;
    case "in_progress":
      if (isTalkingVideoSecondStepStalled(job)) {
        await cancelQueued({
          model: queueModel(job),
          requestId: job.falRequestId,
        });
        if (
          await deliverUncaptionedTalkingVideo(
            scope,
            job,
            "The talking video's second step stayed running past 15 minutes",
          )
        )
          return;
      }
      await prisma.projectImageJob.updateMany({
        where: {
          id: job.id,
          status: {
            in: [
              ProjectImageJobStatus.QUEUED,
              ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
            ],
          },
        },
        data: { status: ProjectImageJobStatus.RUNNING, settledAt: null },
      });
      return;
    case "not_found":
      // fal answered, and the answer is that the request is gone. Nothing more
      // is coming, so this one really is terminal — but if somebody asked for
      // it to stop, "gone" means the cancellation took, and calling that a
      // failure misreports what happened.
      if (job.cancelRequestedAt) {
        // A cancelled caption step leaves the presenter's video, which fal
        // has already made and billed: keep it, as a finished image is kept.
        if (await deliverUncaptionedTalkingVideo(scope, job)) return;
        await finishWithoutAsset(
          job,
          {
            id: job.id,
            falRequestId: job.falRequestId,
            settings: { equals: jsonInput(job.settings) },
            status: { in: [...LIVE_STATUSES] },
          },
          ProjectImageJobStatus.CANCELED,
          "cancelled",
        );
        return;
      }
      await failImageJob(
        scope,
        job.id,
        "provider_lost_request",
        undefined,
        job.falRequestId,
      );
      return;
    case "error":
      await failImageJob(
        scope,
        job.id,
        "provider_error",
        status.message,
        job.falRequestId,
      );
      return;
    case "completed":
      break;
  }

  const result = await fetchQueueResult({
    model: queueModel(job),
    requestId: job.falRequestId,
  });
  if (result.kind === "pending") {
    // Status already reported COMPLETED; track the missing result so a permanently
    // expired/unreadable result cannot loop silently in RUNNING forever.
    await noteUnreachable(
      job.id,
      "fal reported completed before result was available",
      "result",
    );
    return;
  }
  if (result.kind === "unreachable") {
    await noteUnreachable(job.id, result.message, "result");
    return;
  }
  if (result.kind === "error") {
    // A verdict, so the dependency answered and there are no bytes to come.
    await noteReachable(job.id, "result");
    await failImageJob(
      scope,
      job.id,
      "provider_error",
      result.message,
      job.falRequestId,
    );
    return;
  }
  // Deliberately *not* cleared here. Getting the image's address is half of
  // this dependency; fetching its bytes is the other half, and it is the half
  // that was failing. Clearing on the metadata read reset the clock of an
  // outage that had not ended, on every reconcile, so it could never run out.
  // {@link settleWithMedia} clears it once the bytes are actually stored.
  //
  // Settled even when cancellation was requested: fal may accept a
  // cancellation and finish anyway, and an image we paid for should be kept.
  const produced = result.media[0]!;
  await settleWithMedia(
    scope,
    job.id,
    produced.url,
    produced,
    job.falRequestId,
    { fromReconcile: true },
  );
}

/**
 * How long one outage may last before we stop waiting on a request.
 *
 * Bounds the outage, not the request. Measuring from submission meant a job
 * that had been queued for seven hours was written off by its very first
 * failed read, and a count of attempts was worse still: the browser polls
 * every three seconds and several readers can poll at once, so a twelve-
 * attempt budget could be spent inside a minute.
 */
const UNREACHABLE_GRACE_MS = 6 * 60 * 60 * 1000;

/**
 * Which dependency a read needed.
 *
 * These fail independently, so each keeps its own clock. `status` is the queue
 * status read, `result` the result fetch and image download, `authorization`
 * our own ownership lookup.
 */
type UnreachableSource = "status" | "result" | "authorization" | "storage";

/**
 * The column holding each dependency's outage start.
 *
 * `storage` deliberately shares `result`'s clock rather than owning one. This
 * dependency is "get the produced image into our hands and keep it", and the
 * two halves — fetching the bytes and writing them — are sequential steps of
 * one attempt that never overlap. `noteReachable("result")` is already only
 * called once the bytes are *stored*, not when their address is read, so the
 * clock already spans the write. Splitting it would need a column and a
 * migration to record nothing the shared clock does not already say.
 */
const OUTAGE_COLUMN = {
  status: "statusUnreachableSince",
  result: "resultUnreachableSince",
  authorization: "authUnreachableSince",
  storage: "resultUnreachableSince",
} as const satisfies Record<UnreachableSource, string>;

/**
 * How the reader is told which dependency let them down.
 *
 * `storage` is separate from `result` because the two failures are not the
 * same news. Telling someone the provider "produced an image we could not
 * fetch" when the fetch worked and our own store refused the write points them
 * at the wrong system.
 */
const OUTAGE_WORDING: Record<UnreachableSource, (hours: number) => string> = {
  status: (hours) =>
    `The provider could not be reached for this request for ${hours} hours`,
  result: (hours) =>
    `The provider produced an image we could not fetch for ${hours} hours`,
  authorization: (hours) =>
    `Could not confirm who this image belongs to for ${hours} hours`,
  storage: (hours) =>
    `The image was generated, but storing it has been failing for ${hours} hours`,
};

/**
 * The stable code a client localises, per dependency.
 *
 * `authorization` maps to no code on purpose. The other three are things a person
 * can be told in one clause; "we could not confirm who this image belongs to" is
 * not one of them, and the wording above already says it better than any code
 * would. Such a row keeps its sentence and leaves `failureReason` null, which a
 * client already has to handle for every job written before this existed.
 */
const OUTAGE_REASON: Record<UnreachableSource, ImageJobFailureReason | null> = {
  status: "provider_unreachable",
  result: "provider_unreachable",
  authorization: null,
  storage: "storage_unavailable",
};

/**
 * Record a read that never arrived, against the dependency that failed.
 *
 * Never settles the job on its own, and never touches the settlement lease —
 * it does not hold it. It gives up only once *this dependency's* outage has
 * run for {@link UNREACHABLE_GRACE_MS}, and even then the job stays
 * recoverable: {@link LIVE_STATUSES} keeps polling and settlement open to it.
 *
 * Per dependency because a shared clock reported the wrong thing twice over.
 * A newly failing dependency inherited the previous one's start time, so the
 * first failed provider read after a long authorization outage was announced
 * as a seven-hour provider outage.
 */
async function noteUnreachable(
  jobId: string,
  message: string,
  source: UnreachableSource = "status",
): Promise<void> {
  const now = new Date();
  const column = OUTAGE_COLUMN[source];
  const updated = await prisma.projectImageJob.update({
    where: { id: jobId },
    data: {
      polledAt: now,
      pollFailures: { increment: 1 },
      lastPollError: message.slice(0, 500),
      unreachableSource: source,
    },
    select: {
      statusUnreachableSince: true,
      resultUnreachableSince: true,
      authUnreachableSince: true,
    },
  });

  const startedAt = updated[column];

  // First failure of this dependency's current run: start its clock and wait.
  if (!startedAt) {
    await prisma.projectImageJob.updateMany({
      where: { id: jobId, [column]: null },
      data: { [column]: now },
    });
    return;
  }

  const outageMs = now.getTime() - startedAt.getTime();
  if (outageMs < UNREACHABLE_GRACE_MS) return;

  const hours = Math.round(outageMs / 3_600_000);
  const reason = OUTAGE_REASON[source];
  await prisma.projectImageJob.updateMany({
    where: { id: jobId, status: { in: [...LIVE_STATUSES] } },
    data: {
      // Not FAILED: this request was sent and may have been billed, so
      // offering a retry that looks free would be a lie. Not terminal either —
      // this status stays pollable, so the image is still recoverable.
      status: ProjectImageJobStatus.SUBMISSION_UNCERTAIN,
      // The raw dependency message stays out of it: the wording above already
      // says which dependency failed and for how long, which is the part a
      // person can act on. The detail is in `lastPollError` for whoever is
      // debugging the row.
      error: `${OUTAGE_WORDING[source](hours)}.`,
      ...(reason ? { failureReason: reason } : {}),
      settledAt: now,
    },
  });
}

/**
 * A read that got through ends *that dependency's* outage, and no other.
 *
 * A successful queue-status read used to clear the single shared clock, which
 * meant a continuing result or authorization failure had its elapsed time
 * reset on every ordinary reconcile and could never reach the grace period.
 *
 * "Got through" means the whole operation the clock covers, not its first
 * step. The `result` clock covers fetching the image's address *and*
 * downloading its bytes, so only a stored image ends it.
 */
async function noteReachable(
  jobId: string,
  source: UnreachableSource,
): Promise<void> {
  const column = OUTAGE_COLUMN[source];
  await prisma.projectImageJob.updateMany({
    where: { id: jobId, [column]: { not: null } },
    data: { [column]: null },
  });
}

/**
 * Settle a job on a definite answer from the provider, and pay it back.
 *
 * Only for verdicts: a runner error, a refused request, a request fal says it no
 * longer has. Never for a read that did not arrive — that is
 * {@link noteUnreachable}.
 *
 * Exported because it is the *only* place allowed to write a terminal failure on
 * an image job. fal's completion webhook used to write FAILED itself, with its
 * own `updateMany`, and so never refunded: a failed generation on preview took
 * eight credits and kept them. One owner is the fix — a second writer is a second
 * place that has to remember about money, and it did not.
 */
export async function failImageJob(
  /** The charge's Network: delivering a talking video without captions charges. */
  scope: MainnetScope,
  jobId: string,
  reason: ImageJobFailureReason,
  /** The provider's own words. Logged, never shown. */
  providerDetail?: string,
  requestId?: string,
  nudgeOptions?: { harnessChain?: CreativeHarnessChainBudget },
): Promise<void> {
  if (
    reason === "provider_error" &&
    requestId &&
    (await retryCommercialShot(jobId, requestId))
  )
    return;
  const job = await prisma.projectImageJob.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      falRequestId: true,
      kind: true,
      projectId: true,
      parentAssetId: true,
      idempotencyKey: true,
      settings: true,
      pendingMediaUrl: true,
    },
  });
  // A queue verdict may have raced a completed delivery or a new request.
  if (
    requestId &&
    job &&
    (job.falRequestId !== requestId || readRefusedMedia(job))
  )
    return;
  if (await deliverUncaptionedTalkingVideo(scope, job)) return;
  await markImageJobFailed(
    jobId,
    reason,
    providerDetail,
    job,
    requestId,
    nudgeOptions,
  );
}

/**
 * Fails a job as it stands, without `failImageJob`'s fallback to a talking
 * video's presenter clip: for a failure of Core's own edit, where that
 * fallback would only run the same edit again.
 */
async function markImageJobFailed(
  jobId: string,
  reason: ImageJobFailureReason,
  providerDetail?: string,
  job: RenderJobIdentity | null = null,
  requestId?: string,
  nudgeOptions?: { harnessChain?: CreativeHarnessChainBudget },
): Promise<void> {
  if (providerDetail) {
    // Where a raw transport string belongs. "Unexpected status code: 422" is
    // useful to whoever is debugging the job and useless to whoever was waiting
    // for the image.
    // Its text can quote the prompt, so only that it came with one.
    recordCoreWarning(
      {
        operation: "image_job_settle",
        imageJobs: [{ id: jobId, failureReason: reason }],
      },
      {
        message: "The image provider failed a generation",
        why: "fal reported the generation as failed",
        fix: "The job is marked failed and nothing is charged. Look up failureReason; the provider's own text is not logged because it can quote the prompt.",
      },
    );
  }
  const finished = await finishWithoutAsset(
    job,
    {
      id: jobId,
      ...(requestId &&
        job && {
          falRequestId: requestId,
          settings: { equals: jsonInput(job.settings) },
        }),
      status: { in: [...LIVE_STATUSES] },
    },
    ProjectImageJobStatus.FAILED,
    reason,
  );
  if ((finished?.count ?? 1) > 0) nudgeCmoMonth(jobId, nudgeOptions);
}

/**
 * A job Core started for a CMO month settled: the month moves on now, so
 * the next picture starts and this one goes on its post without waiting
 * for the ten-minute sync (cmo-media-maker.service).
 */
function nudgeCmoMonth(
  jobId: string,
  options?: { harnessChain?: CreativeHarnessChainBudget },
): void {
  waitUntil(
    runAsBackgroundWork(async () => {
      const job = await prisma.projectImageJob.findUnique({
        where: { id: jobId },
        select: { projectId: true, idempotencyKey: true, settings: true },
      });
      if (!job) return;
      // A shape of a month's video moves the month on like the video itself.
      const { sourceJobId } = readTalkingVideoSettings(job.settings);
      const key = sourceJobId
        ? (
            await prisma.projectImageJob.findUnique({
              where: { id: sourceJobId },
              select: { idempotencyKey: true },
            })
          )?.idempotencyKey
        : job.idempotencyKey;
      if (!key?.startsWith("cmo-media:")) return;
      const { startCmoProductionForProject } = await import(
        "@/services/cmo-cuso.service"
      );
      if (options?.harnessChain) {
        await startCmoProductionForProject(job.projectId, {
          harnessChain: options.harnessChain,
        });
      } else {
        await startCmoProductionForProject(job.projectId);
      }
    }).catch((error: unknown) => {
      // CMO production writes generated text, which its errors can quote.
      emitCoreWarning(
        {
          operation: "image_job_cmo_nudge",
          imageJobs: [{ id: jobId, failure: messageSafeErrorFields(error) }],
        },
        {
          message: "Could not move a CMO month on after an image settled",
          why: "Starting CMO production for the project threw",
          fix: "Nothing is lost: the CMO production sync moves the month on within ten minutes.",
        },
      );
    }),
  );
}

type StudioMediaInfo = Pick<FalMedia, "width" | "height"> &
  Partial<Pick<FalMedia, "contentType">>;

interface StudioMediaRequests {
  /** The provider request this media answers. */
  requestId?: string | undefined;
  /** A shape job's source request, whose cut-out its site shots read. */
  sourceRequestId?: string;
  /** True when invoked from reconcileJob or settleVideoShapeJob so deferrals log telemetry. */
  fromReconcile?: boolean;
}

type SettlementDeferReason =
  | "lease_busy"
  | "qa_deferred"
  | "download_unreachable"
  | "storage_unreachable"
  | "access_unavailable"
  | "asset_already_attached"
  | "browser_busy"
  | "disk_full"
  | "launch_film_pending";

function warnSettlementDeferred(
  jobId: string,
  reason: SettlementDeferReason,
  fromReconcile: boolean | undefined,
): void {
  if (!fromReconcile) return;
  recordCoreWarning(
    {
      operation: "image_job_settle",
      imageJobs: [{ id: jobId, reason }],
    },
    {
      message: "Deferred settling an image job",
      why: "Settlement could not finish during reconciliation and left the job live",
      fix: "Check the reason on imageJobs to see why the job did not settle.",
    },
  );
}

/**
 * Store the generated image and publish the version.
 *
 * Idempotent on the job: `ProjectImageAsset.jobId` is unique, so a webhook and
 * a poll arriving together produce one asset and one of them loses the insert.
 */
export async function settleWithMedia(
  /** The charge's Network. */
  scope: MainnetScope,
  jobId: string,
  sourceUrl: string,
  mediaInfo?: StudioMediaInfo,
  /** The provider request this media answers. */
  requestId?: string,
  options?: { fromReconcile?: boolean },
): Promise<void> {
  if (await startTalkingVideoSecondStep(jobId, sourceUrl, requestId)) return;
  const settled = await storeMedia(scope, jobId, sourceUrl, mediaInfo, {
    requestId,
    fromReconcile: options?.fromReconcile,
  });
  if (settled) nudgeCmoMonth(jobId);
}

/**
 * A talking video came back from its presenter model and needs a second
 * step (`talkingVideoSecondStep`): send it on instead of storing it. True
 * when this media is not the one to store.
 *
 * The same row carries both requests, so the answer to the first can arrive
 * again after the second was sent: a webhook retry, or a poll that read the
 * old request id. `requestId` tells those apart, and the lease is taken on it,
 * so the second request is sent once.
 */
async function startTalkingVideoSecondStep(
  jobId: string,
  sourceUrl: string,
  requestId: string | undefined,
): Promise<boolean> {
  const job = await prisma.projectImageJob.findUnique({
    where: { id: jobId },
    select: {
      kind: true,
      falRequestId: true,
      pendingMediaUrl: true,
      settings: true,
    },
  });
  if (job?.kind !== ProjectImageJobKind.TALKING_VIDEO) return false;
  if (requestId && job.falRequestId !== requestId) return true;
  if (job.pendingMediaUrl || readSettingsRecord(job.settings).commercialBrief)
    return false;
  const candidate = readTalkingVideoSettings(job.settings);
  if (
    candidate.secondStepAttempted ||
    !talkingVideoSecondStep(candidate, sourceUrl)
  )
    return false;

  const lease = await claimForSettlement(
    jobId,
    requestId ?? job.falRequestId ?? undefined,
  );
  if (!lease) return true;
  const claimed = await prisma.projectImageJob.findUnique({
    where: { id: jobId, settleLeaseOwner: lease },
    select: { pendingMediaUrl: true, settings: true },
  });
  if (!claimed) return true;
  const settings = readTalkingVideoSettings(claimed.settings);
  const next = talkingVideoSecondStep(settings, sourceUrl);
  if (claimed.pendingMediaUrl || settings.secondStepAttempted || !next) {
    await releaseSettlementLease(jobId, lease);
    return claimed.pendingMediaUrl !== null;
  }

  // A retried settlement must not buy the step again, even if fal accepted it
  // and this worker lost the response or died before it could record the result.
  const marked = await patchSettlementSettings(
    claimed.settings,
    { id: jobId, settleLeaseOwner: lease },
    {
      secondStepAttempted: true,
      secondStepStartedAt: new Date().toISOString(),
    },
  );
  if (marked.count !== 1) return true;

  const outcome = await submitToQueue({
    model: next.endpoint,
    input: next.input,
    webhookUrl: webhookUrl(),
  });
  if (outcome.kind !== "queued") {
    await releaseSettlementLease(jobId, lease);
    recordCoreWarning(
      {
        operation: "image_job_settle",
        imageJobs: [{ id: jobId, secondStep: { outcome: outcome.kind } }],
      },
      {
        message: "Delivered a talking video without its second step",
        why: "fal did not accept the cut-out or caption request",
        fix: "The video was made from its presenter clip alone: no site shots, or no captions. If this repeats, check that endpoint and its input.",
      },
    );
    return false;
  }
  const queued = await prisma.projectImageJob.updateMany({
    where: { id: jobId, settleLeaseOwner: lease },
    data: {
      falRequestId: outcome.requestId,
      pendingMediaUrl: sourceUrl,
      status: ProjectImageJobStatus.RUNNING,
      settleLeaseAt: null,
      settleLeaseOwner: null,
    },
  });
  checkPaidLeaseWrite(queued, jobId, "second_step", outcome.requestId);
  return true;
}

/**
 * A video delivered only as Core's edit: a shape other than vertical, or a
 * shape cut from another job. The provider's own clip is vertical, so it is
 * never a fallback for these.
 */
function onlyEdited(talking: TalkingVideoSettings): boolean {
  return talking.sourceJobId !== null || talking.shape !== "9:16";
}

/**
 * A talking video whose caption step failed is still a video the studio paid
 * for: deliver it as its presenter model made it. True when it was handled.
 */
async function deliverUncaptionedTalkingVideo(
  scope: MainnetScope,
  job: {
    id: string;
    kind: ProjectImageJobKind;
    pendingMediaUrl: string | null;
  } | null,
  why = "fal reported the caption step as failed",
): Promise<boolean> {
  // A shape other than vertical is still edited from the clip, without the
  // step that failed; a failure of that edit fails the job for good
  // (`markImageJobFailed`), so this never runs it twice.
  if (job?.kind !== ProjectImageJobKind.TALKING_VIDEO || !job.pendingMediaUrl)
    return false;
  recordCoreWarning(
    { operation: "image_job_settle", imageJobs: [{ id: job.id }] },
    {
      message: "Delivered a talking video without captions",
      why,
      fix: "The video was kept as its presenter model made it. If this repeats, check the caption endpoint and its input.",
    },
  );
  if (await storeMedia(scope, job.id, job.pendingMediaUrl)) {
    nudgeCmoMonth(job.id);
  }
  return true;
}

/**
 * How long a talking video's optional second step (cut-out or captions) may
 * remain queued/running on fal before Core falls back to the presenter clip
 * already stored in `pendingMediaUrl`.
 */
const TALKING_VIDEO_SECOND_STEP_STALL_MS = 15 * 60 * 1000;

function isTalkingVideoSecondStepStalled(
  job: {
    kind: ProjectImageJobKind;
    pendingMediaUrl: string | null;
    settings: Prisma.JsonValue;
    createdAt: Date;
  },
  now = new Date(),
): boolean {
  if (job.kind !== ProjectImageJobKind.TALKING_VIDEO || !job.pendingMediaUrl) {
    return false;
  }
  const { secondStepStartedAt } = readTalkingVideoSettings(job.settings);
  const startedMs = secondStepStartedAt
    ? Date.parse(secondStepStartedAt)
    : Number.NaN;
  const baselineMs = Number.isFinite(startedMs)
    ? startedMs
    : job.createdAt.getTime();
  return now.getTime() - baselineMs >= TALKING_VIDEO_SECOND_STEP_STALL_MS;
}

/**
 * How long a talking video's edit is retried before the presenter clip ships
 * without it: several passes of the five-minute `/sync/image-jobs` cron.
 */
const TALKING_VIDEO_EDIT_RETRY_MS = 30 * 60 * 1000;

/**
 * True once the edit first started or threw {@link TALKING_VIDEO_EDIT_RETRY_MS}
 * ago. Its own clock, in the job's settings: no other failure moves it.
 */
function editRetriesSpent(
  talking: TalkingVideoSettings,
  now = new Date(),
): boolean {
  // Only a vertical source ever writes `editFailedAt`; a shape carrying one
  // copied it from its source before shapes stopped copying the clock.
  const failedAt = onlyEdited(talking) ? undefined : talking.editFailedAt;
  const first = [talking.editStartedAt, failedAt]
    .map((at) => (at === undefined ? Number.NaN : Date.parse(at)))
    .filter(Number.isFinite);
  return (
    first.length > 0 &&
    now.getTime() - Math.min(...first) >= TALKING_VIDEO_EDIT_RETRY_MS
  );
}

/** The site's page as this job's shape shows it: a desktop's for widescreen. */
function shapePagePathname(settings: TalkingVideoSettings): string | null {
  return settings.shape === "16:9"
    ? settings.siteDesktopPagePathname
    : settings.sitePagePathname;
}

/**
 * What the site shots of a talking video are made from: the clip's matte,
 * from the cut-out the job last asked for, and the site's stored screenshot.
 * Null when either cannot be read: the video is then edited without them.
 */
async function readTalkingVideoSite(
  job: { falRequestId: string | null },
  settings: TalkingVideoSettings,
): Promise<{ alpha: Uint8Array; page: Uint8Array } | null> {
  const pagePathname = shapePagePathname(settings);
  if (!job.falRequestId || !pagePathname) return null;
  try {
    const result = await fetchQueueResult({
      model: TALKING_VIDEO_CUTOUT_ENDPOINT,
      requestId: job.falRequestId,
    });
    if (result.kind !== "media") return null;
    // Colour first, then alpha; the alpha file is also named for it.
    const matte =
      result.media.find((file) => /alpha/i.test(file.url)) ?? result.media[1];
    if (!matte) return null;
    const [alpha, page] = await Promise.all([
      downloadMedia(
        matte.url,
        LIMITS.IMAGE_STUDIO_MAX_TALKING_VIDEO_BYTES,
        "video/mp4",
      ),
      readAssetBytes(pagePathname),
    ]);
    return { alpha: alpha.bytes, page };
  } catch {
    return null;
  }
}

/**
 * A short, put together from its music, its stored voice, pictures and site,
 * and the brand's end card. Null when it has no words to time by.
 */
async function makeShortVideo(
  job: {
    prompt: string;
    id: string;
    projectId: string;
    voiceBlobPathname: string | null;
  },
  settings: TalkingVideoSettings,
  music: Uint8Array,
  withReview: ReviewMaster,
): Promise<{ bytes: Uint8Array; durationSeconds: number } | null> {
  const { storyboard } = settings;
  const pagePathname = storyboard ? null : shapePagePathname(settings);
  const [voice, pictures, page, { endCard, brandName }, brand] =
    await Promise.all([
      job.voiceBlobPathname ? readAssetBytes(job.voiceBlobPathname) : null,
      Promise.all(
        settings.picturePathnames.map(async (pathname, index) => {
          const bytes = await readAssetBytes(pathname);
          if (storyboard) return { bytes };
          return await fitVideoPicture(
            bytes,
            settings.shape,
            settings.format === "voiceover"
              ? { opening: index === 0 }
              : undefined,
          );
        }),
      ),
      pagePathname ? readAssetBytes(pagePathname).catch(() => null) : null,
      prisma.project
        .findUnique({
          where: { id: job.projectId },
          select: { id: true, name: true, logo: true, websiteUrl: true },
        })
        .then(async (project) => ({
          endCard: project ? await loadTalkingVideoEndCard(project) : null,
          brandName:
            storyboard && project
              ? (siteAddress(project.websiteUrl) ??
                projectBrandName(project.name))
              : "",
        })),
      loadStudioBrand(job.projectId),
    ]);
  const colors = brand.look?.colors.length
    ? brand.look.colors
    : (brand.designColors ?? []);
  const colour = colors.find((value) => /^#[0-9a-f]{6}$/i.test(value));
  const accentColour = talkingVideoCaptionAccent(colors);
  const edited = await editShortVideo({
    script: job.prompt,
    withReview,
    ...(storyboard
      ? { storyboard: { story: storyboard, colors, brandName } }
      : {}),
    ...(settings.format === "launch" && settings.launchDate
      ? {
          launch: {
            date: settings.launchDate,
            brand: { colors, font: brand.look?.fonts[0] ?? null },
          },
        }
      : {}),
    shape: settings.shape,
    format: settings.format!,
    words: settings.words,
    seconds: settings.durationSeconds,
    hookLine: settings.hookLine,
    pictures,
    music,
    ...(voice ? { voice } : {}),
    ...(page ? { page } : {}),
    ...(endCard ? { endCard } : {}),
    ...(colour ? { cardColour: `0x${colour.slice(1)}` } : {}),
    ...(accentColour ? { accentColour } : {}),
  });
  return edited;
}

/** Media types a log may name; the rest of a Content-Type is the provider's text. */
const LOGGABLE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image/avif",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "image/tiff",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);

/** The provider's Content-Type cut to a known media type, else `unrecognized`. */
function loggableMediaType(contentType: string | null | undefined): string {
  const type = contentType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return LOGGABLE_MEDIA_TYPES.has(type) ? type : "unrecognized";
}

function isSvgContentType(contentType: string | null | undefined): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "image/svg+xml";
}

/**
 * Settlements in flight on this instance, by job id. Keep talking videos, whose
 * FFmpeg edit takes about 1.2 GB, apart from every other kind. Webhooks and
 * the sync sweep share them, because they share the instance's memory.
 * One shared slot keeps the edit and all other settlements mutually exclusive.
 */
const settlingMedia = new Set<string>();

/**
 * A delivery refused for capacity, kept on the job: fal stops retrying a
 * webhook, and its queue result can expire, before a slot frees. The sweep
 * settles from it first (`reconcileJob`), so the result is never asked of fal
 * again.
 */
interface RefusedMedia extends StudioMediaInfo {
  requestId: string;
  url: string;
}

// A refusal can arrive on another instance while the lease holder records
// paid work. Compare the whole snapshot and retry only the owned keys.
async function patchSettlementSettings(
  settings: Prisma.JsonValue | Record<string, unknown>,
  where: Prisma.ProjectImageJobWhereInput & { id: string },
  patch: Record<string, unknown>,
  data: Prisma.ProjectImageJobUpdateManyMutationInput = {},
) {
  for (;;) {
    const updated = await prisma.projectImageJob.updateMany({
      where: { ...where, settings: { equals: jsonInput(settings) } },
      data: {
        ...data,
        settings: jsonInput({ ...readSettingsRecord(settings), ...patch }),
      },
    });
    if (updated.count) return updated;
    const current = await prisma.projectImageJob.findFirst({
      where,
      select: { settings: true },
    });
    if (!current) return updated;
    settings = current.settings;
  }
}

async function keepRefusedMedia(
  job: ProjectImageJob,
  url: string,
  mediaInfo: StudioMediaInfo | undefined,
  requestId: string | undefined,
  /** Written with it, in the same write. */
  also: Record<string, unknown> = {},
): Promise<void> {
  // Only the answer to the request the job is waiting on.
  if (!requestId || requestId !== job.falRequestId) return;
  const refusedMedia: RefusedMedia = {
    width: mediaInfo?.width ?? null,
    height: mediaInfo?.height ?? null,
    contentType: mediaInfo?.contentType ?? null,
    requestId,
    url,
  };
  await patchSettlementSettings(
    job.settings,
    {
      id: job.id,
      falRequestId: requestId,
      status: { in: [...LIVE_STATUSES] },
    },
    { refusedMedia, ...also },
  );
}

function readRefusedMedia(job: {
  settings: Prisma.JsonValue;
  falRequestId: string | null;
}): RefusedMedia | null {
  const kept = readSettingsRecord(job.settings).refusedMedia as
    | Partial<RefusedMedia>
    | undefined;
  if (
    typeof kept?.url !== "string" ||
    !job.falRequestId ||
    kept.requestId !== job.falRequestId
  )
    return null;
  return kept as RefusedMedia;
}

/**
 * Store the generated image and publish the version.
 *
 * Idempotent on the job: `ProjectImageAsset.jobId` is unique, so a webhook and
 * a poll arriving together produce one asset and one of them loses the insert.
 */
async function storeMedia(
  scope: MainnetScope,
  jobId: string,
  sourceUrl: string,
  /**
   * What the provider said the image measures, when it said anything.
   *
   * fal reports `width`/`height` for some endpoints and not others, and settlement
   * used to take only the URL and throw these away — so even the endpoints that
   * *did* report a size had it discarded, and every non-PNG stored 0x0.
   */
  mediaInfo?: StudioMediaInfo,
  requests?: StudioMediaRequests,
): Promise<boolean> {
  const job = await prisma.projectImageJob.findUnique({
    where: { id: jobId },
    include: { asset: { select: { id: true } } },
  });
  if (!job) return false;
  if (job.asset) {
    if ((LIVE_STATUSES as readonly string[]).includes(job.status)) {
      const repaired = await prisma.projectImageJob.updateMany({
        where: { id: job.id, status: { in: [...LIVE_STATUSES] } },
        data: {
          status: ProjectImageJobStatus.SUCCEEDED,
          settledAt: new Date(),
          error: null,
          failureReason: null,
          settleLeaseAt: null,
          settleLeaseOwner: null,
          statusUnreachableSince: null,
          resultUnreachableSince: null,
          authUnreachableSince: null,
          unreachableSource: null,
        },
      });
      recordCoreWarning(
        {
          operation: "image_job_settle",
          imageJobs: [{ id: job.id, reason: "asset_already_attached" }],
        },
        {
          message: "Repaired a live image job that already had an asset",
          why: "The job row stayed in a live status even though its ProjectImageAsset already existed",
          fix: "The job status was moved to SUCCEEDED so reconciliation stops revisiting it.",
        },
      );
      return (repaired?.count ?? 0) > 0;
    }
    return false;
  }
  // An uncertain job is still settleable. The callback that arrives after an
  // outage is exactly the case this has to accept, and it is the one the
  // webhook takes.
  if (!(LIVE_STATUSES as readonly string[]).includes(job.status)) {
    return false;
  }

  // A benchmark lane's stub is never fetched, and its create settles it inline.
  if (isEvalStubSource(sourceUrl)) {
    return await storeLiveMedia(scope, job, sourceUrl, mediaInfo, requests);
  }
  // Settlement buffers media and can decode it or run an FFmpeg edit. Bound
  // what runs at once per instance and refuse the rest before we take a
  // lease, so a burst never waits in this invocation holding media or a lease:
  // fal retries the webhook and the sync sweep's next pass takes the job.
  if (settlingMedia.has(job.id)) {
    warnSettlementDeferred(job.id, "lease_busy", requests?.fromReconcile);
    return false;
  }
  // The heavy slot also keeps out a video's preparation and Chromium beside
  // it (`lib/heavy-work.ts`); the settlement's own cards run under its hold.
  const heavy =
    settlingMedia.size < LIMITS.IMAGE_STUDIO_SETTLEMENTS_PER_INSTANCE
      ? tryTakeHeavySlot()
      : null;
  if (!heavy) {
    await keepRefusedMedia(job, sourceUrl, mediaInfo, requests?.requestId);
    throw serviceUnavailable("Image settlement is busy. Please retry.", {
      retryAfterSeconds: 10,
      reportToSentry: false,
    });
  }
  settlingMedia.add(job.id);
  try {
    return await heavy.run(() =>
      storeLiveMedia(scope, job, sourceUrl, mediaInfo, requests),
    );
  } finally {
    settlingMedia.delete(job.id);
    heavy.release();
  }
}

async function composeJobCutout(
  job: ProjectImageJob,
  organizationId: string | null,
  backdrop: Uint8Array,
) {
  const cutout = await readProductCutout(job, organizationId);
  if (cutout.checksum !== job.productCutoutChecksum)
    throw unprocessableEntity(
      "The original product photo changed during generation.",
    );
  return composeStudioProductCutout(
    backdrop,
    cutout.bytes,
    readSettings(job.settings).outputFormat,
    { grounded: readSettingsRecord(job.settings).groundedProduct === true },
  );
}

async function settleStudioQa(
  job: ProjectImageJob,
  lease: string,
  organizationId: string | null,
  first: FalMedia,
) {
  // Read after acquiring the lease: a concurrent webhook may have loaded an older phase.
  const current = await prisma.projectImageJob.findFirstOrThrow({
    where: { id: job.id, settleLeaseOwner: lease },
    select: { settings: true },
  });
  const settings = readSettingsRecord(current.settings);
  const snapshot = await prisma.projectImagePromptSnapshot.findUnique({
    where: { jobId: job.id },
  });
  const brief = String(settings.studioQaBrief ?? job.prompt);
  const intent =
    studioImageIntentSchema.safeParse(settings.studioImageIntent).data ?? {};
  return await selectStudioImage(
    first,
    settings.studioQa as StudioQaState | undefined,
    {
      imageEstimateUsd: convertCentsToCredits(job.chargedCents ?? 0n) / 100,
      async checkpoint(state) {
        const updated = await patchSettlementSettings(
          current.settings,
          {
            id: job.id,
            settleLeaseOwner: lease,
            status: { in: [...LIVE_STATUSES] },
          },
          {
            studioQa: {
              ...state,
              totalLatencyMs: Date.now() - job.createdAt.getTime(),
            },
          },
          { settleLeaseAt: new Date() },
        );
        if (!updated.count)
          throw new Error("Studio QA settlement lease expired");
      },
      async score(url) {
        const refs: Uint8Array[] = [];
        const roles: ("parent" | "sku")[] = [];
        for (const id of job.referenceAssetIds) {
          const asset = await prisma.projectImageAsset.findFirstOrThrow({
            where: { id, projectId: job.projectId },
            select: { blobPathname: true },
          });
          refs.push(
            await readAssetBytes(
              asset.blobPathname,
              LIMITS.IMAGE_STUDIO_MAX_REFERENCE_BYTES,
            ),
          );
          roles.push("parent");
        }
        for (const id of job.referenceFileIds.slice(
          job.brandReferenceCount ?? 0,
        )) {
          const photo = await downloadStudioFileReference(job.workspaceId, id, {
            userId: job.requestedByUserId,
            organizationId,
            kind: automatedRequestKind(job.idempotencyKey),
          });
          refs.push(photo.bytes);
          roles.push("sku");
        }
        const media = await downloadMedia(
          url,
          LIMITS.IMAGE_STUDIO_MAX_ASSET_BYTES,
        );
        const { inspectStudioPixels } = await import(
          "@/lib/image-studio/studio-pixel-review"
        );
        const review = await inspectStudioPixels(
          media.bytes,
          readSettings(job.settings).aspectRatio,
          intent,
        ).catch(() => undefined);
        const result = await judgeAdImage({
          image: await judgePreview(
            job.useProductCutout
              ? (await composeJobCutout(job, organizationId, media.bytes)).bytes
              : media.bytes,
          ),
          useProductCutout: job.useProductCutout,
          referenceImage: await judgeReferenceSheet(refs),
          referencePanels: roles.length ? roles : undefined,
          finalPrompt: [
            brief,
            studioSceneDirection(intent, false, brief),
            JSON.stringify(review?.findings ?? []),
          ].join("\n"),
          brandLook:
            snapshot?.brandLook ?? (await loadStudioBrand(job.projectId)).look,
          headline: job.exportHeadline,
          conciseReasons: true,
        });
        return {
          findings: review?.findings ?? [],
          verdict: result.judge,
          model: result.judgeModel,
          costUsd:
            result.costUsdMicros === null
              ? null
              : Number(result.costUsdMicros) / 1e6,
          latencyMs: result.latencyMs,
        };
      },
      async submit(critique) {
        const brand = await loadStudioBrand(job.projectId);
        const prompt =
          (snapshot?.finalPrompt ?? job.prompt) +
          "\n\nKeep the original brief, copy and references. Correct these visible defects in this remake: " +
          (job.useProductCutout
            ? "Keep the original visual medium for the empty setting. Leave the lower center as a continuous, naturally lit tabletop in the focal plane, with quiet detail and a grounded perspective."
            : remakeDirection(critique, intent));
        const input = buildFalInput(
          {
            ...readSettings(job.settings),
            prompt,
            seed: null,
            imageUrls: await buildReferenceUrls(job, organizationId),
            brandColors: brand.look?.colors ?? brand.designColors,
          },
          job.model,
        );
        const outcome = await submitToQueue({
          model: job.model,
          input,
          webhookUrl: null,
        });
        return outcome.kind === "queued" ? outcome.requestId : null;
      },
      async poll(requestId) {
        const request = { model: job.model, requestId };
        const status = await fetchQueueStatus(request);
        if (status.kind === "error") return null;
        if (status.kind !== "completed") return "pending";
        const result = await fetchQueueResult(request);
        if (result.kind === "media") return result.media[0] ?? null;
        return result.kind === "error" ? null : "pending";
      },
    },
  );
}

async function storeLiveMedia(
  scope: MainnetScope,
  candidate: ProjectImageJob,
  sourceUrl: string,
  mediaInfo?: StudioMediaInfo,
  requests?: StudioMediaRequests,
): Promise<boolean> {
  // One settler does the paid work. A webhook, a page load and the cron can
  // all arrive together, and the unique index on `jobId` deduplicates the
  // *row* — but only after each of them has already downloaded the image and
  // written it to storage. The lease moves that deduplication in front of the
  // network, so the work happens once rather than being undone afterwards.
  const talkingVideo = candidate.kind === ProjectImageJobKind.TALKING_VIDEO;
  const animation =
    candidate.kind === ProjectImageJobKind.IMAGE_TO_VIDEO &&
    candidate.idempotencyKey?.startsWith(`${CMO_MONTH_JOB_KEY_PREFIX}:`);
  const lease = await claimForSettlement(
    candidate.id,
    talkingVideo ? requests?.requestId : undefined,
  );
  if (!lease) {
    warnSettlementDeferred(candidate.id, "lease_busy", requests?.fromReconcile);
    return false;
  }
  const job =
    talkingVideo || animation
      ? await prisma.projectImageJob.findUnique({
          where: { id: candidate.id, settleLeaseOwner: lease },
        })
      : candidate;
  if (!job) {
    warnSettlementDeferred(candidate.id, "lease_busy", requests?.fromReconcile);
    return false;
  }
  // Queue expiry can race a refused caption delivery. The fallback presenter
  // clip must not replace the completed video when the sweep can recover it.
  if (!requests && readRefusedMedia(job)) {
    await releaseSettlementLease(job.id, lease);
    return false;
  }
  const video = isVideoKind(job.kind);

  // Re-check the destination *and* the person who asked for this, at the
  // moment the image arrives.
  //
  // There is no request context here — this runs from a webhook, a cron, or
  // somebody else's page load — so the check has to be made explicitly.
  // Without it, a job started by someone who has since been removed from the
  // organization still downloaded the image, wrote it into blob storage, and
  // published a version into a project they can no longer see.
  // `organizationId` too: it decides which pot the delivery debit comes out of, and
  // the access check has already read it.
  let project: {
    id: string;
    workspaceId: string;
    organizationId: string | null;
  };
  try {
    const access = await requireProjectAccessForUser({
      projectId: job.projectId,
      userId: job.requestedByUserId,
    });
    project = {
      id: access.projectId,
      workspaceId: access.workspaceId,
      organizationId: access.organizationId,
    };
    await noteReachable(job.id, "authorization");
  } catch (error) {
    if (!isAccessDenied(error)) {
      await releaseSettlementLease(job.id, lease);
      // We could not find out. That is not a refusal, and discarding a paid
      // image because a connection blipped is the worse of the two mistakes.
      // Leave the job live; a later reconcile or the cron will ask again.
      await noteUnreachable(
        job.id,
        error instanceof Error ? error.message : "access check unavailable",
        "authorization",
      );
      warnSettlementDeferred(
        job.id,
        "access_unavailable",
        requests?.fromReconcile,
      );
      return false;
    }
    // A real refusal: the project is gone, or the requester no longer has
    // access to it. Nothing is downloaded and nothing is stored.
    await releaseSettlementLease(job.id, lease);
    await finishWithoutAsset(
      job,
      { id: job.id, status: { in: [...LIVE_STATUSES] } },
      ProjectImageJobStatus.ORPHANED,
      "access_revoked",
    );
    // The person keeps nothing and pays nothing: the charge only happens when an
    // asset is written, and none was.
    return false;
  }

  // The studio's private store, and only it. A job can outlive the
  // configuration that started it — the token can be removed between
  // submission and settlement — so this is re-checked here rather than relying
  // on the guard in `createImageJob`. It fails the job instead of falling back
  // to the shared public store: an image nobody can see is recoverable, an
  // image published by accident is not.
  const studioBlobToken = readStudioBlobToken();
  if (!studioBlobToken) {
    recordCoreError(
      { operation: "image_job_settle", imageJobs: [{ id: job.id }] },
      {
        message: "Deferred storing a generated image",
        why: "IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN is not set, so the image has nowhere private to go",
        fix: "Set IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN for this deployment; the job stays live and settles on the next reconcile.",
      },
    );
    await releaseSettlementLease(job.id, lease);
    // An outage, not a verdict. `failImageJob` was wrong here: fal has already
    // produced and charged for this image, and `FAILED` is outside
    // `LIVE_STATUSES`, so the row would drop out of `recoverableSelection()`
    // and neither polling nor the webhook could ever pick it up again —
    // putting the token back would not bring the image back. Worse, the UI
    // offers a plain "Try again" on a failed job with
    // `retryMayDuplicateCharge` false, inviting a second paid generation for
    // an image that already exists. Left live, the configuration can be fixed
    // and the next reconcile settles the image that was already paid for.
    await noteUnreachable(job.id, "image storage is not configured", "storage");
    return false;
  }

  if (
    process.env.STUDIO_IMAGE_SELF_QA === "1" &&
    typeof readSettingsRecord(job.settings).studioQaBrief === "string" &&
    !video &&
    !job.exportHeadline &&
    !isRealisticRender(job) &&
    job.model !== RECRAFT_VECTOR_ENDPOINT &&
    !isEvalStubSource(sourceUrl) &&
    !(await isEvalWorkspaceNow(prisma, job.workspaceId))
  ) {
    const chosen = await settleStudioQa(job, lease, project.organizationId, {
      url: sourceUrl,
      width: mediaInfo?.width ?? null,
      height: mediaInfo?.height ?? null,
      contentType: mediaInfo?.contentType ?? null,
    });
    if (!chosen) {
      await releaseSettlementLease(job.id, lease);
      warnSettlementDeferred(job.id, "qa_deferred", requests?.fromReconcile);
      return false;
    }
    sourceUrl = chosen.url;
    mediaInfo = chosen;
  }

  const talking =
    job.kind === ProjectImageJobKind.TALKING_VIDEO
      ? readTalkingVideoSettings(job.settings)
      : null;
  // A short's one paid request is its music: Core makes the video around it.
  const endVideo = async (failure?: { reviewError: unknown }) => {
    const where = {
      id: job.id,
      status: { in: [...LIVE_STATUSES] },
      settleLeaseOwner: lease,
      falRequestId: job.falRequestId,
    };
    const failed =
      !job.cancelRequestedAt &&
      (await finishWithoutAsset(
        job,
        { ...where, cancelRequestedAt: null },
        ProjectImageJobStatus.FAILED,
        "unknown",
        failure && VIDEO_REVIEW_FAILED,
      ));
    if (failed && failed.count) {
      nudgeCmoMonth(job.id);
      if (failure) {
        recordCoreWarning(
          {
            operation: "image_job_settle",
            imageJobs: [
              {
                id: job.id,
                failure: messageSafeErrorFields(failure.reviewError),
                ...(failure.reviewError instanceof VideoReviewError
                  ? { reason: failure.reviewError.message.slice(0, 200) }
                  : {}),
              },
            ],
          },
          {
            message: "Withheld a video after visual review",
            why: "The rendered frames did not pass the review or the review could not finish",
            fix: "Check the video review and source media before making another edit.",
          },
        );
      }
    } else {
      // Cancellation can also win while a take is being reviewed.
      await finishWithoutAsset(
        job,
        { ...where, cancelRequestedAt: { not: null } },
        ProjectImageJobStatus.CANCELED,
        "cancelled",
      );
    }
    await releaseSettlementLease(job.id, lease);
    return false;
  };
  let film: Film | null = null;
  if (talking && "commercialBrief" in readSettingsRecord(job.settings)) {
    if (job.cancelRequestedAt) return endVideo();
    const parsed = filmSchema.safeParse(readSettingsRecord(job.settings).film);
    if (!parsed.success) return endVideo();
    film = parsed.data;
  }
  // Capacity or a film still being made, not a broken video: keep the
  // delivery and let the sweep settle it later, as a refused settlement is.
  const deferVideo = async (
    reason: "browser_busy" | "disk_full" | "launch_film_pending",
    also: Record<string, unknown> = {},
  ) => {
    await keepRefusedMedia(
      job,
      sourceUrl,
      mediaInfo,
      requests?.requestId ?? job.falRequestId ?? undefined,
      also,
    );
    await releaseSettlementLease(job.id, lease);
    warnSettlementDeferred(job.id, reason, requests?.fromReconcile);
    return false;
  };
  // Asked before the music is downloaded and the takes are read: a commercial
  // waiting for its launch film is settled again every sweep.
  let launchReady: LaunchState | null = null;
  if (film?.launch && isFilmMusicModel(job.model)) {
    try {
      launchReady = await launchFilmToCut(job, lease);
    } catch (error) {
      if (!(error instanceof LaunchFilmPending)) throw error;
      return deferVideo("launch_film_pending", {
        launchFilmWaitingSince: error.since,
      });
    }
  }
  const short = talking?.format || film ? talking : null;
  // Core edits a clip whose words were timed. After a cut-out, `sourceUrl`
  // is the cut-out and the clip to edit is the one it was made from.
  const edits = talking !== null && !short && talking.words.length > 0;
  const clipUrl =
    edits && job.pendingMediaUrl ? job.pendingMediaUrl : sourceUrl;
  const cutOut = edits && clipUrl !== sourceUrl;

  const isRender = isRealisticRender(job);
  const streamRaster =
    !isRender &&
    !job.useProductCutout &&
    job.model !== RECRAFT_VECTOR_ENDPOINT &&
    !isSvgContentType(mediaInfo?.contentType);
  let downloaded:
    | Awaited<ReturnType<typeof downloadMedia<never>>>
    | Awaited<ReturnType<typeof storeStudioRaster>>;
  try {
    downloaded = isEvalStubSource(sourceUrl)
      ? video
        ? await stubVideo()
        : job.model === RECRAFT_VECTOR_ENDPOINT
          ? stubVector(job.id)
          : await stubImage(job.id)
      : video
        ? await downloadMedia(
            clipUrl,
            job.kind === ProjectImageJobKind.TALKING_VIDEO
              ? LIMITS.IMAGE_STUDIO_MAX_TALKING_VIDEO_BYTES
              : LIMITS.IMAGE_STUDIO_MAX_VIDEO_BYTES,
            short && (!film || isFilmMusicModel(job.model))
              ? "audio/wav"
              : "video/mp4",
          )
        : streamRaster
          ? await downloadMedia(
              sourceUrl,
              LIMITS.IMAGE_STUDIO_MAX_ASSET_BYTES,
              undefined,
              (body, contentType) =>
                isSvgContentType(contentType)
                  ? undefined
                  : storeStudioRaster(
                      body,
                      contentType,
                      studioObjectPath(job),
                      lease,
                      studioBlobToken,
                      readSettingsRecord(job.settings).studioImageIntent
                        ? readSettings(job.settings).aspectRatio
                        : undefined,
                    ),
            )
          : await downloadMedia(sourceUrl, LIMITS.IMAGE_STUDIO_MAX_ASSET_BYTES);
    // A CDN that calls an mp4 `application/octet-stream` would make it
    // unplayable in the gallery and unattachable in Social.
    if (video && !short && !downloaded.contentType.startsWith("video/"))
      downloaded = { ...downloaded, contentType: "video/mp4" };
  } catch (error) {
    // Except when the file is over the size limit: every retry gets the same
    // answer, so leaving the row live made every poll redo the whole
    // settlement for ever. Nothing was debited (that happens only when an
    // asset is written), so failing it moves no money.
    if (error instanceof MediaRefusedError) {
      // A captioned video's presenter clip is another file: deliver that, as
      // a failed caption step does. Not through `failImageJob`, whose
      // `storeMedia` would find this job already settling here and defer.
      // The clip's own download never comes back here: it is `clipUrl` then.
      const refusedUrl = video ? clipUrl : sourceUrl;
      if (
        job.kind === ProjectImageJobKind.TALKING_VIDEO &&
        job.pendingMediaUrl &&
        job.pendingMediaUrl !== refusedUrl
      ) {
        await releaseSettlementLease(job.id, lease);
        return await storeLiveMedia(
          scope,
          job,
          job.pendingMediaUrl,
          undefined,
          {
            requestId: job.falRequestId ?? undefined,
            fromReconcile: requests?.fromReconcile,
          },
        );
      }
      // Under the lease: released first, a webhook or sync settler could take
      // the job and deliver it while this write failed it. `job` lets a
      // make_realistic render put its paid layout back.
      const failed = await finishWithoutAsset(
        job,
        {
          id: job.id,
          status: { in: [...LIVE_STATUSES] },
          settleLeaseOwner: lease,
        },
        ProjectImageJobStatus.FAILED,
        "storage_unavailable",
      );
      await releaseSettlementLease(job.id, lease);
      if (!failed.count) return false;
      recordCoreWarning(
        {
          operation: "image_job_settle",
          imageJobs: [
            {
              id: job.id,
              reason: "download_refused",
              failure: messageSafeErrorFields(error),
              ...(error.declaredBytes !== undefined && {
                declaredBytes: error.declaredBytes,
              }),
            },
          ],
        },
        {
          message: "Failed an image job whose media Core refuses",
          why: "The provider served the file, but it is over the size limit",
          fix: "Nothing was charged. If declaredBytes shows a model routinely over the limit, raise the limit or change that model's output size.",
        },
      );
      nudgeCmoMonth(job.id);
      return false;
    }
    // fal has already produced the image, so it has already been paid for. A
    // failed download is our problem, not a verdict on the job: leave the row
    // live so a later reconcile or the webhook can fetch it again rather than
    // offering the person another paid generation.
    await releaseSettlementLease(job.id, lease);
    const storageError = error instanceof StudioRasterStorageError;
    await noteUnreachable(
      job.id,
      error instanceof Error ? error.message : "image download failed",
      storageError ? "storage" : "result",
    );
    warnSettlementDeferred(
      job.id,
      storageError ? "storage_unreachable" : "download_unreachable",
      requests?.fromReconcile,
    );
    return false;
  }

  if (isRender && "bytes" in downloaded) {
    const { default: sharp } = await import("sharp");
    try {
      if (sniffImageMimeFromBytes(downloaded.bytes) !== "image/png")
        throw new Error("Expected a PNG");
      await sharp(downloaded.bytes, { limitInputPixels: 16_000_000 })
        .timeout({ seconds: 10 })
        .stats();
    } catch {
      await failImageJob(scope, job.id, "provider_error");
      return false;
    }
    downloaded.contentType = "image/png";
  }

  let vectorSource: Uint8Array | undefined;
  if (
    "bytes" in downloaded &&
    !video &&
    !isRender &&
    (job.model === RECRAFT_VECTOR_ENDPOINT ||
      [mediaInfo?.contentType, downloaded.contentType].some(isSvgContentType))
  ) {
    try {
      const svg = new TextDecoder("utf-8", { fatal: true }).decode(
        downloaded.bytes,
      );
      if (unsafeSvgReason(svg)) throw new Error("Unsafe SVG");
      const bytes = await rasterizeStudioSvg(downloaded.bytes);
      vectorSource = downloaded.bytes;
      downloaded = { bytes, contentType: "image/png" };
    } catch {
      await failImageJob(scope, job.id, "invalid_vector_image");
      return false;
    }
  }

  // A crashed worker or a failed upload can put the same paid review back on the cron.
  const reviewSettings = readSettingsRecord(job.settings);
  let reviews =
    typeof reviewSettings.videoReviews === "number"
      ? reviewSettings.videoReviews
      : 0;
  const saveReviews = async (reviewedMasters: Record<string, unknown>) => {
    const patch = { videoReviews: reviews, reviewedMasters };
    const saved = await patchSettlementSettings(
      reviewSettings,
      {
        id: job.id,
        settleLeaseOwner: lease,
        status: { in: [...LIVE_STATUSES] },
        cancelRequestedAt: null,
      },
      patch,
      { settleLeaseAt: new Date() },
    );
    if (!saved.count) throw new VideoReviewError("Lost video review lease");
    Object.assign(reviewSettings, patch);
  };
  const withReview: ReviewMaster = async (master, judge) => {
    const hash = crypto.createHash("sha256");
    if (typeof master === "string") {
      for await (const chunk of createReadStream(master)) hash.update(chunk);
    } else hash.update(master);
    const key = hash.digest("hex");
    const results = readSettingsRecord(reviewSettings.reviewedMasters);
    if (Object.hasOwn(results, key)) return results[key];
    if (reviews >= 2) throw new VideoReviewError("Video review budget spent");
    reviews++;
    await saveReviews(results);
    const result = await judge();
    await saveReviews({ ...results, [key]: result });
    return result;
  };
  if (animation && "bytes" in downloaded && !isEvalStubSource(sourceUrl)) {
    const { inspectTake } = await import("@/lib/image-studio/video-review");
    const { reviewCommercialTake } = await import(
      "@/lib/image-studio/commercial-direction"
    );
    try {
      const take = await inspectTake(downloaded.bytes, "9:16");
      if ("defect" in take) throw new VideoReviewError(take.defect);
      const accepted = await withReview(downloaded.bytes, async () => {
        const review = await reviewCommercialTake(
          { prompt: job.prompt },
          take.sheet,
        );
        return !review.defect;
      });
      if (accepted !== true)
        throw new VideoReviewError("Animation failed visual review");
    } catch (error) {
      return endVideo({ reviewError: error });
    }
  }
  let editedSeconds: number | null = null;
  let chargedCents = job.chargedCents;
  if (short && "bytes" in downloaded) {
    try {
      if (film && !isFilmMusicModel(job.model)) {
        await continueCommercial(job, film, lease, downloaded.bytes);
        return false;
      }
      const made = film
        ? await finishCommercial(
            job,
            short,
            film,
            downloaded.bytes,
            lease,
            launchReady,
          )
        : await makeShortVideo(job, short, downloaded.bytes, withReview);
      if (film) chargedCents = convertCreditsToCents(filmCredits(film));
      if (!made)
        throw new Error("The short had no words to time its shots by.");
      downloaded = { bytes: made.bytes, contentType: "video/mp4" };
      editedSeconds = Math.ceil(made.durationSeconds);
    } catch (error) {
      if (error instanceof VideoReviewError)
        return endVideo({ reviewError: error });
      if (error instanceof BrowserBusy) return deferVideo("browser_busy");
      // Paid footage is kept: the edit runs again once the instance has room.
      if (isDiskFull(error)) return deferVideo("disk_full");
      // Its launch cut failed late: the ordinary edit is the next settlement's.
      if (error instanceof LaunchFilmPending)
        return deferVideo("launch_film_pending", {
          launchFilmWaitingSince: error.since,
        });
      if (error instanceof SettlementLeaseLost) {
        warnSettlementDeferred(job.id, "lease_busy", requests?.fromReconcile);
        return false;
      }
      // Its music alone is no short. Nothing is delivered, so nothing is charged.
      const commercialDiagnostic = film
        ? {
            stage: isFilmMusicModel(job.model) ? "finish" : "continue",
            code: classifyCommercialErrorCode(error),
            takeName: film.takes.at(-1)?.name ?? null,
            takeCount: film.takes.length,
            defectCount: film.takes.filter((t) => Boolean(t.defect)).length,
            lastDefectKind: classifyTakeDefectKind(
              film.takes.at(-1)?.defect,
              film.takes.at(-1)?.defectCategory,
            ),
          }
        : undefined;
      recordCoreWarning(
        {
          operation: "image_job_settle",
          imageJobs: [
            {
              id: job.id,
              failure: messageSafeErrorFields(error),
              ...(commercialDiagnostic ? { commercialDiagnostic } : {}),
            },
          ],
        },
        {
          message: film
            ? "Could not complete the commercial"
            : "Could not put a short together",
          why: "Reading its pictures, voice or site, or running the edit, threw",
          fix: "The job is marked failed and nothing is charged. If this repeats, check that Core can read the studio's store and run its ffmpeg build.",
        },
      );
      if (film) return endVideo();
      await releaseSettlementLease(job.id, lease);
      await failImageJob(scope, job.id, "unknown");
      return false;
    }
  } else if (talking && !edits && onlyEdited(talking)) {
    // Its words were never timed, so Core cannot cut it in its shape.
    await releaseSettlementLease(job.id, lease);
    await markImageJobFailed(job.id, "unknown");
    return false;
  } else if (talking && edits && "bytes" in downloaded) {
    // An edit that runs the instance out of memory never reaches the catch
    // below (SOKOSUMI-CORE-5Z). So every attempt first records when the edit
    // first started, under the lease, and decides the give-up before the
    // edit runs again. Outside the try: a failed write is not a failed edit.
    const clock = {
      ...talking,
      editStartedAt: talking.editStartedAt ?? new Date().toISOString(),
    };
    const checkpoint = await patchSettlementSettings(
      job.settings,
      { id: job.id, settleLeaseOwner: lease },
      { editStartedAt: clock.editStartedAt },
    );
    reviewSettings.editStartedAt = clock.editStartedAt;
    // The lease expired and another settler took it: that one settles.
    if (checkpoint.count === 0) {
      warnSettlementDeferred(job.id, "lease_busy", requests?.fromReconcile);
      return false;
    }
    try {
      if (editRetriesSpent(clock)) {
        throw new Error("The edit kept failing past its retry window.");
      }
      const [site, endCard, broll, music, brand] = await Promise.all([
        cutOut
          ? readTalkingVideoSite(
              { falRequestId: requests?.sourceRequestId ?? job.falRequestId },
              talking,
            )
          : null,
        prisma.project
          .findUnique({
            where: { id: project.id },
            select: { id: true, name: true, logo: true, websiteUrl: true },
          })
          .then((brand) => (brand ? loadTalkingVideoEndCard(brand) : null)),
        readTalkingVideoExtra(
          TALKING_VIDEO_BROLL_ENDPOINT,
          talking.brollRequestId,
          "video/mp4",
        ),
        readTalkingVideoExtra(
          TALKING_VIDEO_MUSIC_ENDPOINT,
          talking.musicRequestId,
          "audio/wav",
        ),
        loadStudioBrand(project.id),
      ]);
      const accentColour = talkingVideoCaptionAccent(
        brand.look?.colors.length
          ? brand.look.colors
          : (brand.designColors ?? []),
      );
      const edited = await editTalkingVideo({
        script: job.prompt,
        withReview,
        shape: talking.shape,
        clip: downloaded.bytes,
        words: talking.words,
        clipSeconds: talking.durationSeconds,
        hookLine: talking.hookLine,
        ...(site ? { site } : {}),
        ...(endCard ? { endCard } : {}),
        ...(broll ? { broll } : {}),
        ...(music ? { music } : {}),
        ...(accentColour ? { accentColour } : {}),
      });
      // A shape cut from another job's parts is never charged for them, and
      // a job quoted at nothing (platform-paid) stays at nothing.
      if (
        !talking.sourceJobId &&
        (chargedCents ?? 0n) > 0n &&
        ((talking.broll && (!broll || !edited?.usedBroll)) ||
          (talking.music && !music))
      ) {
        // An extra that did not come is taken off the charge at delivery.
        chargedCents = convertCreditsToCents(
          creditsPerTalkingVideo(
            talkingVideoModelForEndpoint(job.model),
            job.prompt,
            {
              siteShots: talking.siteShots,
              broll: Boolean(broll && edited?.usedBroll),
              music: music !== null,
            },
          ),
        );
      }
      if (edited) {
        downloaded = { bytes: edited.bytes, contentType: "video/mp4" };
        editedSeconds = Math.ceil(edited.durationSeconds);
      } else if (onlyEdited(talking)) {
        throw new Error("The video had no words to time its cuts by.");
      }
    } catch (error) {
      if (error instanceof VideoReviewError)
        return endVideo({ reviewError: error });
      // A video in any shape but vertical is only ever its edit: the
      // presenter's vertical clip would be the wrong shape. Nothing is
      // delivered, so nothing is charged.
      if (onlyEdited(talking)) {
        recordCoreWarning(
          {
            operation: "image_job_settle",
            imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
          },
          {
            message: "Could not cut a video in its shape",
            why: "Reading its parts or running the edit threw",
            fix: "The job is marked failed and nothing is charged. If this repeats, check Core's ffmpeg build and the studio's store.",
          },
        );
        await releaseSettlementLease(job.id, lease);
        await markImageJobFailed(job.id, "unknown");
        return false;
      }
      // An edit that threw is often transient (memory pressure): leave the
      // job live for the cron to settle again, and ship the clip only once
      // the edit has kept failing past its deadline.
      if (!editRetriesSpent(clock)) {
        recordCoreWarning(
          {
            operation: "image_job_settle",
            imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
          },
          {
            message: "Will retry a talking video's edit",
            why: "Cutting and captioning the presenter clip threw",
            fix: "The job stays live and the cron retries the edit; it ships the presenter clip, charged for the presenter and voice only, if the edit keeps failing.",
          },
        );
        // Started once, under the lease, and released in the same write.
        await patchSettlementSettings(
          job.settings,
          { id: job.id, settleLeaseOwner: lease },
          talking.editFailedAt === undefined
            ? {
                editStartedAt: clock.editStartedAt,
                editFailedAt: new Date().toISOString(),
              }
            : {},
          {
            polledAt: new Date(),
            lastPollError: "Core's edit of the talking video threw",
            settleLeaseAt: null,
            settleLeaseOwner: null,
          },
        );
        return false;
      }
      // ffmpeg's output can name a caption, which is the script's words.
      recordCoreWarning(
        {
          operation: "image_job_settle",
          imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
        },
        {
          message: "Delivered a talking video without its edit",
          why: "Cutting and captioning the presenter clip kept throwing",
          fix: "The video was kept as its presenter model made it and charged for the presenter and voice only. If this repeats, check that Core can fetch and run its ffmpeg build.",
        },
      );
    }
  }

  if (talking && !short && editedSeconds === null && "bytes" in downloaded) {
    try {
      await reviewPresenterFallback(
        downloaded.bytes,
        talking,
        job.prompt,
        withReview,
        !edits && !!job.pendingMediaUrl && job.pendingMediaUrl !== sourceUrl,
      );
    } catch (error) {
      return endVideo({ reviewError: error });
    }
  }

  // A video that ships as the presenter's own clip has none of what the rest
  // of its quote paid for: captions, site, B-roll, music. It is charged for
  // the presenter and the voice. A shape cut from another job is never charged.
  if (
    talking &&
    !short &&
    !talking.sourceJobId &&
    editedSeconds === null &&
    (edits || job.pendingMediaUrl === null || job.pendingMediaUrl === sourceUrl)
  ) {
    const clipCents = convertCreditsToCents(
      creditsPerTalkingVideo(
        talkingVideoModelForEndpoint(job.model),
        job.prompt,
        {
          captions: false,
        },
      ),
    );
    // Local until the asset-and-debit transaction writes what was taken: the
    // row keeps the full quote reserved while the clip may still not store.
    if (clipCents < (chargedCents ?? 0n)) chargedCents = clipCents;
  }

  const backdrop =
    job.useProductCutout && !video && "bytes" in downloaded ? downloaded : null;
  if (backdrop) {
    try {
      downloaded = await composeJobCutout(
        job,
        project.organizationId,
        backdrop.bytes,
      );
    } catch (error) {
      await releaseSettlementLease(job.id, lease);
      if (
        (error instanceof HTTPException &&
          (error.status === 404 || error.status === 422)) ||
        (error instanceof DriveFileDownloadError &&
          error.reason !== "unavailable")
      ) {
        await failImageJob(scope, job.id, "product_cutout_unavailable");
      } else {
        await noteUnreachable(
          job.id,
          "Could not finish the product composition",
          "storage",
        );
        warnSettlementDeferred(
          job.id,
          "storage_unreachable",
          requests?.fromReconcile,
        );
      }
      return false;
    }
  }

  const sizeBytes =
    "bytes" in downloaded ? downloaded.bytes.byteLength : downloaded.sizeBytes;
  const checksum =
    "bytes" in downloaded
      ? crypto.createHash("sha256").update(downloaded.bytes).digest("hex")
      : downloaded.checksum;
  // The provider first, because it knows without us guessing; then the image's own
  // header, which is what covers the endpoints that report nothing. `recraft/v3`
  // returns WebP with no dimensions and `luma-photon` reports none at all, and both
  // stored 0x0 until this read the bytes.
  // A video Core edited is its shape's frame, whatever the provider's clip was.
  const dimensions =
    (talking && editedSeconds !== null
      ? VIDEO_SHAPE_FRAMES[talking.shape]
      : null) ??
    (downloaded.contentType === "image/png" &&
    readSettingsRecord(job.settings).studioImageIntent &&
    !("bytes" in downloaded)
      ? downloaded.dimensions
      : null) ??
    (!job.useProductCutout && !vectorSource
      ? readProviderSize(mediaInfo)
      : null) ??
    (video
      ? null
      : "bytes" in downloaded
        ? readImageDimensionsFromBytes(downloaded.bytes)
        : downloaded.dimensions);
  if (!dimensions && !video) {
    // Not a failure: the column holds 0 and the client falls back to the rendered
    // image's intrinsic size. Logged because a format nothing can read is worth
    // knowing about.
    recordCoreWarning(
      {
        operation: "image_job_settle",
        imageJobs: [
          {
            id: job.id,
            media: {
              contentType: loggableMediaType(downloaded.contentType),
              bytes: sizeBytes,
            },
          },
        ],
      },
      {
        message: "Stored a generated image without dimensions",
        why: "Neither the provider nor the image header gave a width and height",
        fix: "The image works; clients use its rendered size. If one content type repeats, teach readImageDimensionsFromBytes that format.",
      },
    );
  }

  // Private, and into the studio's own store — `studioBlobToken`, never
  // `BLOB_READ_WRITE_TOKEN`. Vercel fixes public-or-private per store, and the
  // shared platform store is public, so putting generated artwork there would
  // publish it: retrievable by URL, by anyone, with no credential. This store
  // is created with `--access private`, so the bytes are only readable by a
  // holder of this token — which lives on the server and is never sent to a
  // browser.
  //
  // The pathname is deliberately deterministic: a random suffix meant that
  // settlers racing the same job each wrote their own object, and the losers'
  // objects were left behind with nothing referencing them. The finished image
  // and any separate backdrop use stable keys, overwritten idempotently. The
  // keys are not secrets, and nothing about access control rests on them.
  let blob: Awaited<ReturnType<typeof studioPut>>;
  let backdropBlobPathname: string | undefined;
  try {
    const objectPath = studioObjectPath(job);
    if (vectorSource) {
      await putStudioBlob(
        `${objectPath}-source.svg`,
        Buffer.from(vectorSource),
        "image/svg+xml",
        studioBlobToken,
      );
    }
    if (backdrop) {
      const backdropHash = crypto
        .createHash("sha256")
        .update(backdrop.bytes)
        .digest("hex");
      const backdropBlob = await putStudioBlob(
        `${objectPath}-backdrop-${backdropHash.slice(0, 16)}`,
        backdrop.bytes,
        backdrop.contentType,
        studioBlobToken,
      );
      backdropBlobPathname = backdropBlob.pathname;
    }
    blob =
      "blob" in downloaded
        ? downloaded.blob
        : await putStudioBlob(
            `${objectPath}-${checksum.slice(0, 16)}`,
            downloaded.bytes,
            downloaded.contentType,
            studioBlobToken,
          );
  } catch (error) {
    // The same reasoning as the download above, and the same treatment. This
    // was the one settlement step that let its failure escape: the lease
    // stayed held, nothing was recorded on the row, and the caller only logged
    // it — so a store that refuses every write showed as "Generating" with no
    // error and no end. Releasing and noting it keeps the job recoverable and
    // lets the outage clock eventually say so.
    await releaseSettlementLease(job.id, lease);
    // "storage", not "result": the download above succeeded, so the provider
    // did its part and it is our store that refused. Reporting this as a
    // result outage told the reader the provider "produced an image we could
    // not fetch", which points at the wrong system. Same clock either way —
    // see OUTAGE_COLUMN.
    await noteUnreachable(
      job.id,
      error instanceof Error ? error.message : "image storage write failed",
      "storage",
    );
    warnSettlementDeferred(
      job.id,
      "storage_unreachable",
      requests?.fromReconcile,
    );
    return false;
  }

  const startsRender =
    job.model === RECRAFT_VECTOR_ENDPOINT &&
    readImageStudioRoute(job.settings) === "make_realistic" &&
    job.letteringQuoteCents != null;
  let delivered: {
    assetId: string;
    version: number | null;
    followUpJobId: string | null;
  } | null;
  try {
    delivered = await insertAsset({
      scope,
      settlement: { settleLeaseOwner: lease, falRequestId: job.falRequestId },
      isRender,
      startsRender,
      job: {
        id: job.id,
        projectId: project.id,
        workspaceId: project.workspaceId,
        model: job.model,
        prompt: job.prompt,
        exportHeadline: job.exportHeadline,
        lettering: job.lettering,
        letteringQuoteCents: job.letteringQuoteCents,
        sessionId: job.sessionId,
        productId: job.productId,
        productName: job.productName,
        batchSlotId: job.batchSlotId,
        settings: job.settings,
        parentAssetId: job.parentAssetId,
        requestedByUserId: job.requestedByUserId,
        organizationId: project.organizationId,
        chargedCents,
      },
      aiGenerated: job.kind === ProjectImageJobKind.TALKING_VIDEO,
      blobPathname: blob.pathname,
      backdropBlobPathname,
      backdropContentType: backdrop?.contentType,
      contentType: downloaded.contentType,
      mediaType: video
        ? ProjectImageMediaType.VIDEO
        : ProjectImageMediaType.IMAGE,
      durationSeconds: video
        ? (editedSeconds ?? readVideoSettings(job.settings).durationSeconds)
        : null,
      width: dimensions?.width ?? 0,
      height: dimensions?.height ?? 0,
      bytes: sizeBytes,
      checksum,
      // Every delivered video whose words were timed can be cut again, also
      // one delivered as its presenter clip after its own edit failed.
      ...(talking &&
      talking.shapes.length > 0 &&
      !talking.sourceJobId &&
      (short || talking.words.length > 0)
        ? { videoShapeJobs: videoShapeJobRows(job, talking) }
        : {}),
    });
  } catch (error) {
    if (isPrismaUniqueViolation(error)) return false; // Another settler won; its asset stands.
    if (error instanceof SettlementLeaseLost) return false;
    await releaseSettlementLease(job.id, lease);
    throw error;
  }
  if (!delivered) return false;
  // The next paid request is already durable. A crash here leaves a normal
  // PENDING row for recoverUnclaimedReservations, with the original quote.
  if (
    delivered.followUpJobId &&
    (await claimForSubmission(delivered.followUpJobId))
  ) {
    await sendClaimedJob(delivered.followUpJobId, project.organizationId);
  }
  if (startsRender) return false;
  if (job.batchSlotId && delivered.version !== null) {
    const replaced = await prisma.projectImageAsset
      .findFirst({
        where: {
          projectId: project.id,
          workspaceId: project.workspaceId,
          mediaType: ProjectImageMediaType.IMAGE,
          hiddenAt: null,
          version: { lt: delivered.version },
          job: {
            OR: [{ id: job.batchSlotId }, { batchSlotId: job.batchSlotId }],
          },
        },
        orderBy: { version: "desc" },
        select: { id: true },
      })
      .catch(() => null);
    if (replaced) {
      await recordStudioAdEvent({
        workspaceId: project.workspaceId,
        assetId: replaced.id,
        userId: job.requestedByUserId,
        type: "replaced_in_batch",
        meta: { jobId: job.id, batchSlotId: job.batchSlotId },
      });
    }
  }
  // Only the settler that stored the asset gets here, so this runs once per job.
  if (delivered.version !== null && !video) enqueueAdEval(job.id);
  await publishStudioAssetToFiles({
    assetId: delivered.assetId,
    jobId: job.id,
    workspaceId: project.workspaceId,
    organizationId: project.organizationId,
    userId: job.requestedByUserId,
    prompt: job.prompt,
    ...("bytes" in downloaded
      ? { bytes: downloaded.bytes }
      : { studioBlobPathname: blob.pathname, sizeBytes }),
    contentType: downloaded.contentType,
  });
  if (
    delivered.version !== null &&
    job.idempotencyKey?.startsWith(CMO_COMMERCIAL_PREFIX)
  ) {
    waitUntil(
      runAsBackgroundWork(async () => {
        // If this worker is stopped here, the production sync reviews and
        // schedules the film (`settleCmoCommercialReview`).
        const { reviewAndScheduleCmoCommercial } = await import(
          "@/services/cmo-commercials.service"
        );
        await reviewAndScheduleCmoCommercial({
          jobId: job.id,
          projectId: job.projectId,
          ...("bytes" in downloaded ? { bytes: downloaded.bytes } : {}),
        });
        // Delivered, as the launch film or not: nothing reads its parts again.
        // The cron's sweep removes what this leaves behind.
        if (film?.launch) await cleanLaunchFilm(job).catch(() => undefined);
      }).catch((error: unknown) => {
        emitCoreWarning(
          {
            operation: "cmo_commercial_auto_schedule",
            imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
          },
          {
            message: "Could not auto-schedule a completed weekly commercial",
            why: "Reviewing or scheduling the film threw after settlement",
            fix: "The commercial stays completed and manually schedulable on Calendar.",
          },
        );
      }),
    );
  }
  // The outage this dependency was in ends here, not earlier: publishing the
  // asset clears every clock in the same transaction that records the success.
  return delivered.version !== null;
}

/**
 * The other shapes of a delivered video, one job each. They are cut from the
 * parts this job already paid for (voice, presenter, cut-out, B-roll, music),
 * so they cost nothing more and are free. Each is settled on its own by the
 * next reconcile (`settleVideoShapeJob`), so every edit has the whole time a
 * settlement gets. A job like this is the only talking video that runs
 * without a provider request of its own.
 */
function videoShapeJobRows(
  job: {
    id: string;
    projectId: string;
    workspaceId: string;
    requestedByUserId: string;
    kind: ProjectImageJobKind;
    model: string;
    prompt: string;
    voiceBlobPathname: string | null;
    pendingMediaUrl: string | null;
    presenterConsentAt: Date | null;
    sessionId: string | null;
    productId: string | null;
    productName: string | null;
  },
  talking: TalkingVideoSettings,
  shapes: readonly VideoShape[] = talking.shapes,
): Prisma.ProjectImageJobCreateManyInput[] {
  const now = new Date();
  return shapes.map((shape) => ({
    projectId: job.projectId,
    workspaceId: job.workspaceId,
    sessionId: job.sessionId,
    productId: job.productId,
    productName: job.productName,
    requestedByUserId: job.requestedByUserId,
    kind: job.kind,
    model: job.model,
    prompt: job.prompt,
    settings: jsonInput({
      ...talking,
      storyboard: undefined,
      direction: undefined,
      // A shape's edit keeps its own clock, never its source's.
      editStartedAt: undefined,
      editFailedAt: undefined,
      secondStepStartedAt: undefined,
      aspectRatio: shape,
      shape,
      shapes: [],
      sourceJobId: job.id,
    } satisfies TalkingVideoSettings),
    referenceAssetIds: [],
    idempotencyKey: videoShapeJobKey(job.id, shape),
    status: ProjectImageJobStatus.RUNNING,
    chargedCents: 0n,
    submittedAt: now,
    voiceBlobPathname: job.voiceBlobPathname,
    pendingMediaUrl: job.pendingMediaUrl,
    presenterConsentAt: job.presenterConsentAt,
  }));
}

/**
 * Asks for one more shape of a delivered video, cut from its parts at no
 * cost, as a job of its own (`video-shape:<source>:<shape>`). False when the
 * video cannot be cut again: not delivered, delivered without Core's edit
 * (its words were never timed), itself a shape of another video, or already
 * in that shape (then the video itself is the cut).
 */
export async function requestVideoShape(
  sourceJobId: string,
  shape: VideoShape,
): Promise<boolean> {
  const job = await prisma.projectImageJob.findUnique({
    where: { id: sourceJobId },
    select: {
      id: true,
      projectId: true,
      workspaceId: true,
      requestedByUserId: true,
      kind: true,
      model: true,
      prompt: true,
      status: true,
      settings: true,
      voiceBlobPathname: true,
      pendingMediaUrl: true,
      presenterConsentAt: true,
      sessionId: true,
      productId: true,
      productName: true,
    },
  });
  if (
    job?.kind !== ProjectImageJobKind.TALKING_VIDEO ||
    job.status !== ProjectImageJobStatus.SUCCEEDED
  )
    return false;
  const talking = readTalkingVideoSettings(job.settings);
  if (
    readSettingsRecord(job.settings).commercialBrief ||
    talking.sourceJobId ||
    talking.shape === shape ||
    (!talking.format && talking.words.length === 0)
  )
    return false;
  // Already requested: skip launching Playwright or rewriting settings.
  const existing = await prisma.projectImageJob.count({
    where: {
      projectId: job.projectId,
      idempotencyKey: videoShapeJobKey(job.id, shape),
    },
  });
  if (existing > 0) return true;
  let nextTalking = talking;
  const needsPage = Boolean(
    talking.storyboard && !talking.picturePathnames.length,
  );
  const showsSite = talking.siteShots || needsPage;
  const neededDevice =
    showsSite && shape === "16:9" && !talking.siteDesktopPagePathname
      ? ("desktop" as const)
      : showsSite && shape !== "16:9" && !talking.sitePagePathname
        ? ("phone" as const)
        : null;
  if (neededDevice) {
    const MAX_SHAPE_SITE_CAPTURE_ATTEMPTS = 3;
    const priorAttempts = talking.siteCaptureAttempts ?? 0;
    if (priorAttempts >= MAX_SHAPE_SITE_CAPTURE_ATTEMPTS) return false;
    const project = await prisma.project.findUnique({
      where: { id: job.projectId },
      select: { websiteUrl: true },
    });
    if (needsPage && !project?.websiteUrl) return false;
    if (project?.websiteUrl) {
      const captured = await storeTalkingVideoSitePage(
        job,
        neededDevice,
        project.websiteUrl,
      );
      if (!captured) {
        const attempts = priorAttempts + 1;
        await prisma.projectImageJob.update({
          where: { id: job.id },
          data: {
            settings: jsonInput({ ...talking, siteCaptureAttempts: attempts }),
          },
          select: { id: true },
        });
        // Retry transient capture failures up to MAX_SHAPE_SITE_CAPTURE_ATTEMPTS;
        // once exhausted (e.g. a permanently unavailable site), return false so
        // callers fall back to the already-delivered vertical video instead of
        // stalling forever.
        return attempts < MAX_SHAPE_SITE_CAPTURE_ATTEMPTS;
      }
      const { siteCaptureAttempts: _cleared, ...cleanTalking } = talking;
      nextTalking =
        neededDevice === "desktop"
          ? {
              ...cleanTalking,
              siteShots: true,
              siteDesktopPagePathname: captured,
            }
          : { ...cleanTalking, siteShots: true, sitePagePathname: captured };
      await prisma.projectImageJob.update({
        where: { id: job.id },
        data: { settings: jsonInput(nextTalking) },
        select: { id: true },
      });
    }
  }
  await prisma.projectImageJob.createMany({
    data: videoShapeJobRows(job, nextTalking, [shape]),
    skipDuplicates: true,
  });
  return true;
}

/**
 * Cut one shape job from its source's parts: the source's last provider
 * result (presenter clip, cut-out or music) is read again and edited in this
 * job's shape. A source that did not deliver takes its shapes with it.
 */
async function settleVideoShapeJob(
  scope: MainnetScope,
  job: {
    id: string;
    settings: Prisma.JsonValue;
  },
): Promise<void> {
  const { sourceJobId } = readTalkingVideoSettings(job.settings);
  if (!sourceJobId) return;
  const source = await prisma.projectImageJob.findUnique({
    where: { id: sourceJobId },
    select: {
      status: true,
      model: true,
      falRequestId: true,
      pendingMediaUrl: true,
      settings: true,
    },
  });
  if (
    source?.status !== ProjectImageJobStatus.SUCCEEDED ||
    !source.falRequestId
  ) {
    if (
      !source ||
      !(LIVE_STATUSES as readonly string[]).includes(source.status)
    ) {
      await markImageJobFailed(job.id, "unknown");
    }
    return;
  }
  const result = await fetchQueueResult({
    model: queueModel(source),
    requestId: source.falRequestId,
  });
  if (result.kind === "pending") return;
  if (result.kind === "unreachable") {
    await noteUnreachable(job.id, result.message, "result");
    return;
  }
  if (result.kind === "error") {
    // The source's last request was an optional step (its cut-out) that
    // failed; it was delivered from its presenter clip, and so is this.
    if (source.pendingMediaUrl) {
      if (
        await storeMedia(scope, job.id, source.pendingMediaUrl, undefined, {
          fromReconcile: true,
        })
      ) {
        // Either way the month moves on: with this cut, or with the source.
        nudgeCmoMonth(job.id);
      }
    } else {
      await markImageJobFailed(job.id, "provider_error", result.message);
    }
    return;
  }
  if (
    await storeMedia(scope, job.id, result.media[0]!.url, undefined, {
      sourceRequestId: source.falRequestId,
      fromReconcile: true,
    })
  ) {
    nudgeCmoMonth(job.id);
  }
}

class SettlementLeaseLost extends Error {}

/**
 * Insert the version, take its number, and take the money.
 *
 * Version allocation is a read-then-write, so it runs serializable and the
 * `(rootId, version)` unique index backs it up: if two settlements in one lineage
 * still collide, the loser aborts and the helper retries it against a count that
 * now includes the winner.
 *
 * **This is the only place the studio charges for an image.** It is the right place
 * because it is already exactly-once per job: it early-returns on an existing asset
 * for this job, `ProjectImageAsset.jobId` is unique, it runs serializable, and the
 * caller treats a unique violation as "another settler won". A debit placed inside
 * it inherits all of that, so however many webhooks, polls and cron sweeps race one
 * job, the person is charged once.
 */
async function insertAsset(input: {
  /** The Network the charge is taken on. */
  scope: MainnetScope;
  settlement: { settleLeaseOwner: string; falRequestId: string | null } | null;
  isRender: boolean;
  startsRender: boolean;
  job: {
    id: string;
    projectId: string;
    workspaceId: string;
    model: string;
    prompt: string;
    exportHeadline: string | null;
    lettering?: string;
    letteringQuoteCents?: bigint | null;
    sessionId: string | null;
    productId: string | null;
    productName: string | null;
    batchSlotId?: string | null;
    settings: Prisma.JsonValue;
    parentAssetId: string | null;
    /** Who pays, and out of which pot. */
    requestedByUserId: string;
    organizationId: string | null;
    /** The quote written at submit. What gets taken here. */
    chargedCents: bigint | null;
  };
  aiGenerated: boolean;
  blobPathname: string;
  backdropBlobPathname?: string;
  backdropContentType?: string;
  contentType: string;
  mediaType: ProjectImageMediaType;
  durationSeconds: number | null;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  /**
   * A video's other shapes, reserved with its asset: a delivered video never
   * loses them to a failure after it was stored and charged.
   */
  videoShapeJobs?: Prisma.ProjectImageJobCreateManyInput[];
}): Promise<{
  assetId: string;
  version: number | null;
  followUpJobId: string | null;
} | null> {
  const { startsRender } = input;
  return await serializableTransaction(async (tx) => {
    const existing = await tx.projectImageAsset.findUnique({
      where: { jobId: input.job.id },
      select: { id: true },
    });
    if (existing)
      return { assetId: existing.id, version: null, followUpJobId: null };

    if (input.isRender) {
      // A terminal failure can restore the layout while the render is downloading.
      const current = await tx.projectImageJob.findUniqueOrThrow({
        where: { id: input.job.id },
        select: { status: true },
      });
      if (!(LIVE_STATUSES as readonly string[]).includes(current.status))
        return null;
    }
    let rootId: string | null = null;
    if (input.job.parentAssetId) {
      const parent = await tx.projectImageAsset.findFirst({
        where: {
          id: input.job.parentAssetId,
          projectId: input.job.projectId,
        },
        select: { rootId: true },
      });
      // A parent that vanished demotes the result to its own family rather
      // than losing the image.
      rootId = parent?.rootId ?? null;
    }

    const id = crypto.randomUUID();
    const family = rootId ?? id;
    const highest = await tx.projectImageAsset.findFirst({
      where: { rootId: family },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const version = (highest?.version ?? 0) + 1;

    // The charge. Quoted at submit, taken here, once.
    //
    // A shortfall must never cost somebody an image the platform has already paid
    // fal for. `prepareConsumption` cannot overdraw — it throws rather than letting
    // a balance go negative — so if the balance fell between submit and delivery the
    // debit fails, and letting that failure escape would abort this transaction,
    // leave the asset unwritten, and make settlement retry an image it can never
    // store. The image is kept and given away instead.
    //
    // `chargedCents` then has to become 0, not stay at the quote: the history
    // trigger reads it, and a row reporting a charge with no transaction behind it
    // is the feed lying about money. Zero is the true number.
    let chargedCents = input.job.chargedCents ?? 0n;
    let transactionId: string | null = null;
    if (chargedCents > 0n) {
      try {
        transactionId = await createTaskEventTransaction({
          userId: input.job.requestedByUserId,
          organizationId: input.job.organizationId,
          projectId: input.job.projectId,
          cents: chargedCents,
          scope: input.scope,
          tx,
        });
      } catch (error) {
        // Only a shortfall is survivable. Anything else — a pool timeout, a
        // serialization failure — is transient, and rethrowing lets the settler
        // retry the whole thing rather than silently giving an image away.
        if (!isInsufficientBalanceError(error)) throw error;
        recordCoreError(
          {
            operation: "image_job_settle",
            // The requester lives on the job entry: a poll's own user.id is
            // the reader, and several jobs can settle on one event.
            imageJobs: [
              {
                id: input.job.id,
                quotedCents: chargedCents.toString(),
                requestedByUserId: input.job.requestedByUserId,
                organizationId: input.job.organizationId,
              },
            ],
          },
          {
            message: "Delivered a generated image without charging for it",
            why: "The balance no longer covered the quote when the image was stored",
            fix: "The image was kept and the charge dropped. If this repeats, check why reservations no longer hold the quoted credits.",
          },
        );
        chargedCents = 0n;
        transactionId = null;
      }
    }

    await tx.projectImageAsset.create({
      data: {
        id,
        ...(startsRender && { hiddenAt: new Date() }),
        projectId: input.job.projectId,
        workspaceId: input.job.workspaceId,
        jobId: input.job.id,
        rootId: family,
        parentId: rootId ? input.job.parentAssetId : null,
        version,
        model: input.job.model,
        prompt: input.job.prompt,
        settings: input.job.settings ?? {},
        blobPathname: input.blobPathname,
        ...(input.backdropBlobPathname !== undefined
          ? { backdropBlobPathname: input.backdropBlobPathname }
          : {}),
        ...(input.backdropContentType !== undefined
          ? { backdropContentType: input.backdropContentType }
          : {}),
        contentType: input.contentType,
        mediaType: input.mediaType,
        aiGenerated: input.aiGenerated,
        durationSeconds: input.durationSeconds,
        width: input.width,
        height: input.height,
        bytes: input.bytes,
        checksum: input.checksum,
        ...(input.job.exportHeadline &&
        input.job.letteringQuoteCents == null &&
        input.mediaType === ProjectImageMediaType.IMAGE
          ? { headline: { create: { text: input.job.exportHeadline } } }
          : {}),
      },
    });
    if (input.videoShapeJobs?.length)
      await tx.projectImageJob.createMany({
        data: input.videoShapeJobs,
        skipDuplicates: true,
      });

    let followUpJobId: string | null = null;
    if (
      input.job.letteringQuoteCents != null &&
      (startsRender ||
        (input.job.lettering === "ideogram" && input.job.exportHeadline))
    ) {
      const raw = input.job.settings;
      const metadata =
        raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
      const secondSettings = startsRender
        ? metadata.renderSettings
        : metadata.letteringSettings;
      const secondModel = startsRender
        ? metadata.renderModel
        : metadata.letteringModel;
      const child = await tx.projectImageJob.create({
        data: {
          projectId: input.job.projectId,
          workspaceId: input.job.workspaceId,
          sessionId: input.job.sessionId,
          requestedByUserId: input.job.requestedByUserId,
          kind: ProjectImageJobKind.EDIT,
          model: typeof secondModel === "string" ? secondModel : "",
          prompt: startsRender
            ? input.job.prompt
            : `Add the approved headline: ${input.job.exportHeadline}`,
          exportHeadline: startsRender ? null : input.job.exportHeadline,
          lettering: startsRender ? "overlay" : "ideogram",
          settings: jsonInput({
            ...readSettings(secondSettings ?? {}),
            ...(startsRender && {
              route: "make_realistic",
              experimentArm: readStudioRouterArm(metadata) ?? undefined,
            }),
          }),
          productId: input.job.productId,
          productName: input.job.productName,
          batchSlotId: input.job.batchSlotId ?? input.job.id,
          parentAssetId: id,
          referenceAssetIds: [id],
          referenceFileIds: [],
          idempotencyKey: `studio-${startsRender ? "realistic" : "lettering"}:${input.job.id}`,
          status: ProjectImageJobStatus.PENDING,
          chargedCents: input.job.letteringQuoteCents,
        },
      });
      followUpJobId = child.id;
    }

    const completion = await tx.projectImageJob.updateMany({
      where: {
        id: input.job.id,
        ...(input.settlement
          ? { status: { in: [...LIVE_STATUSES] }, ...input.settlement }
          : { status: ProjectImageJobStatus.RUNNING }),
      },
      data: {
        status: ProjectImageJobStatus.SUCCEEDED,
        settledAt: new Date(),
        error: null,
        failureReason: null,
        settleLeaseAt: null,
        settleLeaseOwner: null,
        // What was actually taken, which is the quote unless the balance had moved.
        chargedCents,
        transactionId,
        // The job is done; no dependency is still owed a read.
        statusUnreachableSince: null,
        resultUnreachableSince: null,
        authUnreachableSince: null,
        unreachableSource: null,
      },
    });
    // Throw inside the transaction to also discard its debit and asset.
    if (completion.count !== 1)
      throw new SettlementLeaseLost(
        "The generation is no longer ours to settle",
      );
    return { assetId: id, version, followUpJobId };
  }, "Another image finished in this lineage at the same moment. Try again.");
}

/**
 * Bring a project's in-flight jobs up to date before reading them.
 *
 * This is what makes the studio work where fal cannot reach us — local
 * development and preview deployments have no callable webhook URL, so the
 * poll a client is already making is the settlement path. In production it is
 * the backstop for a delivery that never arrived.
 *
 * Bounded on purpose: a handful of provider reads per page load, never a scan,
 * and only for jobs quiet past {@link POLL_PROVIDER_READ_AFTER_MS}, so where
 * fal cannot call back a finished job shows within about that long.
 */
export async function reconcileProjectJobs(
  scope: MainnetScope,
  projectId: string,
): Promise<void> {
  await sweepStalledSubmissions(new Date(), { projectId });
  // Deployments without a reachable webhook settle here, so this is also where
  // a reservation stranded by a crashed request gets picked back up.
  await recoverUnclaimedReservations({ projectId }).catch((error) => {
    // Recovery sends prompts to the provider, whose errors can quote them.
    recordCoreWarning(
      {
        operation: "image_job_reconcile",
        project: { id: projectId },
        failure: messageSafeErrorFields(error),
      },
      {
        message: "Could not recover stranded image reservations for a project",
        why: "Recovering unclaimed reservations threw",
        fix: "Nothing is lost: the next poll or the image-jobs sync tries again.",
      },
    );
  });
  const now = new Date();
  const pending = await prisma.projectImageJob.findMany({
    where: {
      projectId,
      ...recoverableSelection(),
      AND: [notRecentlyFailedRead(now), needsPollProviderRead(now)],
    },
    orderBy: [
      { polledAt: { sort: "asc", nulls: "first" } },
      { createdAt: "asc" },
    ],
    take: LIMITS.IMAGE_STUDIO_CONCURRENT_JOBS_PER_PROJECT,
    select: { id: true },
  });
  const shape = await nextVideoShape({ projectId }, { createdAt: "asc" });
  // Only jobs quiet past POLL_PROVIDER_READ_AFTER_MS were selected; the rest
  // answer from their stored status. Provider status reads side by side,
  // settlement one job at a time. A read
  // takes about 350 ms, so in sequence a poll with three generating jobs took
  // over a second. Settling stays serial: each holds the instance's single
  // media slot (IMAGE_STUDIO_SETTLEMENTS_PER_INSTANCE), so siblings settling at
  // once would refuse each other until a later poll.
  const jobs = [...pending, ...shape];
  const limit = pLimit(LIMITS.IMAGE_STUDIO_CONCURRENT_JOBS_PER_PROJECT);
  const reads = await Promise.all(
    jobs.map((job) => limit(() => prefetchProviderStatus(job.id))),
  );
  for (const [index, job] of jobs.entries()) {
    try {
      await reconcileJob(scope, job.id, reads[index]);
    } catch (error) {
      // Provider reads and settlement errors can quote the prompt.
      // An array: evlog appends it, so each failed job keeps its own entry
      // when one poll fails several on the request's event.
      recordCoreWarning(
        {
          operation: "image_job_reconcile",
          imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
        },
        {
          message: "Could not reconcile an image job",
          why: "Asking the provider for the job's outcome or settling it threw",
          fix: "The job stays live; the next poll or the image-jobs sync tries again.",
        },
      );
    }
  }
}

/**
 * How long a poll trusts a generating job's stored status before it asks the
 * provider itself.
 *
 * fal calls `/webhooks/fal/image-jobs` when a job finishes and
 * `/sync/image-jobs` reconciles every few minutes, so the row is the job's
 * state. A poll reads the provider only for a job nothing has written for this
 * long: a webhook that never arrived, or a deployment fal cannot call back.
 * Reading every generating job on every three-second poll held
 * `GET /v1/projects/{id}/image-studio` at about 2.9 s p95. Each read writes
 * `polledAt`, which moves `updatedAt`, so a quiet job costs one provider read
 * per this interval, not one per poll.
 */
export const POLL_PROVIDER_READ_AFTER_MS = 30_000;

/** A delivery fal already made that settlement refused for capacity. */
const REFUSED_DELIVERY = {
  settings: { path: ["refusedMedia", "url"], string_starts_with: "" },
} satisfies Prisma.ProjectImageJobWhereInput;

/**
 * The jobs a poll still reconciles: quiet past {@link POLL_PROVIDER_READ_AFTER_MS},
 * or settled without a status read (a refused delivery, a benchmark stub).
 */
function needsPollProviderRead(now: Date) {
  return {
    OR: [
      {
        updatedAt: {
          lte: new Date(now.getTime() - POLL_PROVIDER_READ_AFTER_MS),
        },
      },
      REFUSED_DELIVERY,
      { falRequestId: { startsWith: EVAL_STUB_REQUEST_PREFIX } },
    ],
  } satisfies Prisma.ProjectImageJobWhereInput;
}

/**
 * How long a page read leaves a job in an outage alone after it last tried:
 * the sync sweep's own cadence (`/sync/image-jobs`, every five minutes).
 */
const OUTAGE_PAGE_RETRY_MS = 5 * 60 * 1000;

/**
 * Leaves out a job whose last read failed, until its retry is due.
 *
 * Page reads poll every three seconds, and a failing read is a full failed
 * settlement: status, result and download, one after the other. Retrying it on
 * each poll held a project's page at about three seconds for days while
 * changing nothing. The sync sweep and the webhook still try it, and a page
 * read tries again once the interval has passed.
 */
function notRecentlyFailedRead(now: Date) {
  return {
    OR: [
      {
        statusUnreachableSince: null,
        resultUnreachableSince: null,
        authUnreachableSince: null,
      },
      { polledAt: null },
      { polledAt: { lte: new Date(now.getTime() - OUTAGE_PAGE_RETRY_MS) } },
    ],
  } satisfies Prisma.ProjectImageJobWhereInput;
}

const WORKSPACE_RECONCILE_PROJECTS = 5;

/**
 * `reconcileProjectJobs` for every workspace project with work in flight.
 *
 * Capped, because the workspace view polls this: a workspace with many busy
 * projects settles a few per poll rather than making every provider call at
 * once. The cron sweep catches whatever this leaves.
 */
export async function reconcileWorkspaceJobs(
  scope: MainnetScope,
  workspaceId: string,
): Promise<void> {
  const projects = await prisma.projectImageJob.findMany({
    where: {
      project: { workspaceId },
      OR: [recoverableSelection(), videoShapeSelection()],
    },
    distinct: ["projectId"],
    take: WORKSPACE_RECONCILE_PROJECTS,
    select: { projectId: true },
  });
  for (const { projectId } of projects) {
    await reconcileProjectJobs(scope, projectId);
  }
}

/**
 * The cron sweep: jobs nobody is watching.
 *
 * Vercel runs crons on production only, which is precisely why
 * `reconcileProjectJobs` exists as well.
 *
 * Stops between jobs once `shouldContinue` says the run's deadline has
 * passed. A run that kept going held the sync lock past the next tick, so
 * every later tick answered 409 (SOKOSUMI-CORE-5Z). A job already started
 * finishes; the next run takes the rest, oldest first.
 */
export async function reconcileStaleJobs(options: {
  scope: MainnetScope;
  olderThanMs: number;
  limit: number;
  shouldContinue: () => boolean;
  now?: Date;
}): Promise<{
  swept: number;
  reconciled: number;
  recovered: number;
  abandoned: number;
  cancelled: number;
}> {
  const { shouldContinue } = options;
  const now = options.now ?? new Date();
  const swept = await sweepStalledSubmissions(now);
  // Reservations whose process died before it reached fal. Provably unsent,
  // so finishing them costs nothing that was not already intended.
  const reservations = await unclaimedReservations(now);
  const cancellations = await requestedCancellations(options.limit);
  // Deliveries refused for capacity first: live jobs still waiting on fal,
  // older than them, must not keep them out of the batch.
  // Reserve at most half for fast recovery. The rest always goes to the
  // oldest eligible jobs across both groups, including a one-job pass.
  const delivered = REFUSED_DELIVERY;
  const orderBy: Prisma.ProjectImageJobOrderByWithRelationInput[] = [
    { updatedAt: "asc" },
    { id: "asc" },
  ];
  const refused = await prisma.projectImageJob.findMany({
    where: { ...recoverableSelection(), ...delivered },
    orderBy,
    take: Math.floor(options.limit / 2),
    select: { id: true },
  });
  const stale = await prisma.projectImageJob.findMany({
    where: {
      ...recoverableSelection(),
      id: { notIn: refused.map((job) => job.id) },
      OR: [
        delivered,
        { updatedAt: { lt: new Date(now.getTime() - options.olderThanMs) } },
      ],
    },
    orderBy,
    take: options.limit - refused.length,
    select: { id: true },
  });
  // A shape is cut on the next sweep, stale or not: no provider will call back.
  const shape = await nextVideoShape({}, { createdAt: "asc" });
  const recovery = { submitted: 0, abandoned: 0, denied: 0 };
  let cancelled = 0;
  let reconciled = 0;
  const jobs = sweepOrder(
    [
      reservations.map((reservation) => ({ reservation })),
      cancellations.map((cancellation) => ({ cancellation })),
      refused,
      stale,
      shape,
    ],
    now,
  );
  for (const job of jobs) {
    if (!shouldContinue()) break;
    try {
      if ("reservation" in job) {
        await recoverReservation(job.reservation, now, recovery);
        continue;
      }
      if ("cancellation" in job) {
        cancelled += await finaliseCancellation(
          options.scope,
          job.cancellation,
        );
        continue;
      }
      await reconcileJob(options.scope, job.id);
      reconciled += 1;
    } catch (error) {
      const { id } =
        "reservation" in job
          ? job.reservation
          : "cancellation" in job
            ? job.cancellation
            : job;
      warnStaleJob(id, error);
    }
  }
  return {
    swept,
    reconciled,
    recovered: recovery.submitted,
    abandoned: recovery.abandoned,
    cancelled,
  };
}

/** The cadence of `/sync/image-jobs`: one sweep per slot. */
const SWEEP_CADENCE_MS = 5 * 60 * 1000;

/**
 * The sweep's jobs, one from each group in turn, led by a different group
 * each sweep.
 *
 * A sweep stops at its deadline, so the first jobs in the order are the ones
 * that run. A fixed order let a slow group (a delivery that keeps failing,
 * a backlog of provider polls) spend every sweep's time, and the oldest
 * provider jobs and the video shapes behind it never ran. The lead group
 * follows the clock, so it rotates without any stored position.
 */
function sweepOrder<T extends unknown[]>(groups: T[], now: Date): T[number][] {
  const lead = Math.floor(now.getTime() / SWEEP_CADENCE_MS) % groups.length;
  const rotated = [...groups.slice(lead), ...groups.slice(0, lead)];
  const longest = Math.max(0, ...rotated.map((group) => group.length));
  const order: T[number][] = [];
  for (let index = 0; index < longest; index += 1) {
    for (const group of rotated) {
      const job = group[index];
      if (job !== undefined) order.push(job);
    }
  }
  return order;
}

/**
 * Request cancellation.
 *
 * fal only signals the runner for a request already in progress, so this is a
 * request and not a guarantee, and it says nothing about billing. The status
 * we write says "we asked", and the UI says the same.
 */
export async function requestCancel(options: {
  scope: MainnetScope;
  jobId: string;
  projectId: string;
  workspaceId: string;
  userId: string;
}): Promise<{ accepted: boolean }> {
  await requireProjectAccess(options);
  const job = await prisma.projectImageJob.findFirst({
    where: { id: options.jobId, projectId: options.projectId },
  });
  if (!job) throw notFound("Image request not found");
  if (!job.falRequestId) {
    throw unprocessableEntity("This request has not reached the provider yet.");
  }
  const outcome = await cancelQueued({
    model: queueModel(job),
    requestId: job.falRequestId,
  });

  if (outcome === "accepted") {
    // Recorded as a request, not as an outcome. fal documents that a request
    // already in progress is only signalled, so it can still finish — and when
    // it does we keep the image rather than throwing away something paid for.
    // The job stays live and keeps reconciling.
    await prisma.projectImageJob.updateMany({
      where: {
        id: job.id,
        status: {
          in: [ProjectImageJobStatus.QUEUED, ProjectImageJobStatus.RUNNING],
        },
        cancelRequestedAt: null,
      },
      data: { cancelRequestedAt: new Date() },
    });
  }

  if (outcome === "already_finished") {
    // Nothing to cancel; let the normal reconcile collect the result.
    await reconcileJob(options.scope, job.id).catch(() => {});
  }

  return { accepted: outcome === "accepted" };
}

/**
 * Asks the provider to stop a paused month's pictures and films, commercials
 * included, as requestCancel does for one. Each step after the current one
 * checks the request and ends the job CANCELED, which charges nothing. A
 * request the provider already finished is kept, as requestCancel keeps it.
 */
export async function cancelCmoMonthJobs(projectId: string): Promise<number> {
  const jobs = await prisma.projectImageJob.findMany({
    where: {
      projectId,
      OR: [
        { idempotencyKey: { startsWith: `${CMO_MONTH_JOB_KEY_PREFIX}:` } },
        { idempotencyKey: { startsWith: CMO_COMMERCIAL_PREFIX } },
      ],
      status: {
        in: [ProjectImageJobStatus.QUEUED, ProjectImageJobStatus.RUNNING],
      },
      falRequestId: { not: null },
      cancelRequestedAt: null,
    },
    select: {
      id: true,
      model: true,
      pendingMediaUrl: true,
      settings: true,
      falRequestId: true,
    },
  });
  let asked = 0;
  for (const job of jobs) {
    if (!job.falRequestId) continue;
    const marked = await prisma.projectImageJob.updateMany({
      where: {
        id: job.id,
        status: {
          in: [ProjectImageJobStatus.QUEUED, ProjectImageJobStatus.RUNNING],
        },
        cancelRequestedAt: null,
      },
      data: { cancelRequestedAt: new Date() },
    });
    if (marked.count === 0) continue;
    asked += 1;
    // The mark alone stops the next step; the provider call only saves time.
    await cancelQueued({
      model: queueModel(job),
      requestId: job.falRequestId,
    }).catch(() => {});
  }
  return asked;
}

function requestedCancellations(limit: number) {
  return prisma.projectImageJob.findMany({
    where: {
      cancelRequestedAt: { not: null },
      status: { in: [...LIVE_STATUSES] },
    },
    orderBy: { cancelRequestedAt: "asc" },
    take: limit,
    select: {
      id: true,
      model: true,
      pendingMediaUrl: true,
      settings: true,
      falRequestId: true,
      projectId: true,
      parentAssetId: true,
      idempotencyKey: true,
      kind: true,
    },
  });
}

/**
 * Settle a job the provider confirms it never started.
 *
 * Only reached from the sweep, and only for a job whose cancellation was
 * requested and which fal now reports as gone. This is the one path that
 * writes CANCELED, and by then the provider has already said there is no
 * result coming.
 */
async function finaliseCancellation(
  scope: MainnetScope,
  job: Awaited<ReturnType<typeof requestedCancellations>>[number],
): Promise<number> {
  // The delivery sweep below owns these even when the queue has expired.
  if (!job.falRequestId || readRefusedMedia(job)) return 0;
  const status = await fetchQueueStatus({
    model: queueModel(job),
    requestId: job.falRequestId,
  });
  // Unreachable says nothing; leave it for the next pass.
  if (status.kind === "unreachable") return 0;
  if (status.kind === "not_found") {
    if (await deliverUncaptionedTalkingVideo(scope, job)) return 0;
    const settled = await finishWithoutAsset(
      job,
      {
        id: job.id,
        falRequestId: job.falRequestId,
        settings: { equals: jsonInput(job.settings) },
        status: {
          in: [ProjectImageJobStatus.QUEUED, ProjectImageJobStatus.RUNNING],
        },
      },
      ProjectImageJobStatus.CANCELED,
      "cancelled",
    );
    if (settled.count > 0) return settled.count;
    // A callback may have saved media after the sweep selected its deliveries.
  }
  // Still queued, running, or finished: the ordinary reconcile handles it,
  // including keeping an image that arrived despite the cancellation.
  await reconcileJob(scope, job.id);
  return 0;
}

/**
 * Recover a reservation whose process died before it claimed the submission.
 *
 * A row created by `reserveJob` but never claimed has provably not reached
 * fal: `submitAttempts` is still zero. A claimed PENDING row has one attempt
 * and belongs to the stalled submission sweep instead.
 *
 * Without this, a crash in that window left a `PENDING` row consuming the
 * project's concurrency budget for ever, and the replay path handed every
 * retry the same stuck row.
 */
export async function recoverUnclaimedReservations(
  options: { projectId?: string; now?: Date } = {},
): Promise<{ submitted: number; abandoned: number; denied: number }> {
  const now = options.now ?? new Date();
  const stale = await unclaimedReservations(now, options.projectId);
  const recovery = { submitted: 0, abandoned: 0, denied: 0 };
  for (const job of stale) {
    try {
      await recoverReservation(job, now, recovery);
    } catch (error) {
      warnStaleJob(job.id, error);
    }
  }
  return recovery;
}

const RESERVATIONS_PER_SWEEP = 20;

/**
 * Up to 20 reservations, half of them kept for videos deferred for capacity
 * (least recently deferred first), so a stream of new rows cannot push one
 * past its abandon limit unattempted. A share either group leaves unused
 * goes to the other.
 */
async function unclaimedReservations(now: Date, projectId?: string) {
  const where = {
    ...(projectId ? { projectId } : {}),
    status: ProjectImageJobStatus.PENDING,
    submitAttempts: 0,
    createdAt: { lt: new Date(now.getTime() - PENDING_RECOVERY_AFTER_MS) },
  } satisfies Prisma.ProjectImageJobWhereInput;
  const select = {
    id: true,
    createdAt: true,
    submitLeaseAt: true,
    kind: true,
    parentAssetId: true,
    idempotencyKey: true,
    settings: true,
    projectId: true,
    requestedByUserId: true,
  } satisfies Prisma.ProjectImageJobSelect;
  const read = (deferred: boolean) =>
    prisma.projectImageJob.findMany({
      where: { ...where, submitLeaseAt: deferred ? { not: null } : null },
      orderBy: deferred
        ? [{ submitLeaseAt: "asc" }, { id: "asc" }]
        : [{ createdAt: "asc" }, { id: "asc" }],
      take: RESERVATIONS_PER_SWEEP,
      select,
    });
  const [fresh, deferred] = await Promise.all([read(false), read(true)]);
  return sweepShare(deferred, fresh);
}

/**
 * At least half of a sweep for videos deferred on capacity, the rest for
 * fresh reservations; either side gets what the other leaves. Alternated, so
 * a sweep that stops at its deadline reaches both.
 */
export function sweepShare<T>(deferred: T[], fresh: T[]): T[] {
  const deferredTake = Math.max(
    RESERVATIONS_PER_SWEEP / 2,
    RESERVATIONS_PER_SWEEP - fresh.length,
  );
  const picked = deferred.slice(0, deferredTake);
  const rest = fresh.slice(0, RESERVATIONS_PER_SWEEP - picked.length);
  return Array.from(
    { length: Math.max(picked.length, rest.length) },
    (_, index) => [picked[index], rest[index]],
  )
    .flat()
    .filter((job): job is T => job !== undefined);
}

async function recoverReservation(
  job: Awaited<ReturnType<typeof unclaimedReservations>>[number],
  now: Date,
  recovery: { submitted: number; abandoned: number; denied: number },
) {
  // Past this age the person who asked has long gone; releasing the slot is
  // kinder than buying an image nobody is waiting for. A job deferred for
  // capacity (`returnToReservations`) was asked for and is still wanted: it
  // keeps getting attempts until the longer limit.
  const abandonAfterMs = job.submitLeaseAt
    ? DEFERRED_ABANDON_AFTER_MS
    : PENDING_ABANDON_AFTER_MS;
  if (job.createdAt.getTime() < now.getTime() - abandonAfterMs) {
    const released = await finishWithoutAsset(
      job,
      {
        id: job.id,
        status: ProjectImageJobStatus.PENDING,
        submitAttempts: 0,
      },
      ProjectImageJobStatus.FAILED,
      "abandoned_before_send",
    );
    recovery.abandoned += released.count;
    return;
  }

  // Recovery buys an image, so it needs the same permission the original
  // request needed — and it runs minutes later, with no request context, so
  // it has to ask again. Without this, a reservation left behind by someone
  // since removed from the organization was still sent to the provider and
  // charged.
  let access: ProjectAccess | null = null;
  try {
    access = await requireProjectAccessForUser({
      projectId: job.projectId,
      userId: job.requestedByUserId,
    });
  } catch (error) {
    if (!isAccessDenied(error)) {
      // Could not ask. Leave the row alone and try on the next sweep;
      // failing to check is not the same as being refused.
      // The failure rides on the job's own entry: a cause in warnings[]
      // could not be matched to its job once a poll logs several.
      recordCoreWarning(
        {
          operation: "image_job_recovery",
          imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
        },
        {
          message:
            "Could not check access before recovering an image reservation",
          why: "The project access check failed without an answer",
          fix: "The reservation is left alone and the next sweep checks again. If it repeats, look up the error name and code on its imageJobs entry.",
        },
      );
      return;
    }
  }

  if (!access) {
    const released = await finishWithoutAsset(
      job,
      {
        id: job.id,
        status: ProjectImageJobStatus.PENDING,
        submitAttempts: 0,
      },
      ProjectImageJobStatus.ORPHANED,
      "access_revoked",
    );
    recovery.denied += released.count;
    return;
  }

  if (!(await claimForSubmission(job.id))) return;
  try {
    const recovered = await sendClaimedJob(job.id, access.organizationId);
    // PENDING again: deferred for capacity, not sent.
    if (
      recovered.status !== ProjectImageJobStatus.FAILED &&
      recovered.status !== ProjectImageJobStatus.PENDING
    )
      recovery.submitted += 1;
  } catch (error) {
    // Sending builds the prompt, which its errors can quote.
    recordCoreWarning(
      {
        operation: "image_job_recovery",
        imageJobs: [{ id: job.id, failure: messageSafeErrorFields(error) }],
      },
      {
        message: "Could not send a recovered image reservation",
        why: "Submitting the claimed job to the provider threw",
        fix: "The job keeps its claim and the stalled-submission sweep resolves it. If this repeats, look up the error name and code under failure.",
      },
    );
  }
}

/**
 * True when an access check answered "no", false when it could not answer.
 *
 * `requireProjectAccess*` refuses with a 404 HTTPException. Anything else —
 * a dropped connection, a pool timeout — is the check being unavailable, and
 * treating that as a refusal throws away work that was perfectly authorized.
 */
function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof HTTPException ||
    (typeof error === "object" &&
      error !== null &&
      "status" in error &&
      (error as { status?: unknown }).status === 404)
  );
}

/** Old enough that its creator is not still waiting on the same request. */
const PENDING_RECOVERY_AFTER_MS = 60_000;
/** Old enough that sending it would surprise somebody. */
const PENDING_ABANDON_AFTER_MS = 30 * 60_000;
/** A capacity-deferred video waits this long from its creation. */
const DEFERRED_ABANDON_AFTER_MS = 2 * 60 * 60_000;

/**
 * The provider's own figures, when they are usable.
 *
 * fal sends `null` for endpoints that do not report a size, and the shape allows
 * anything, so this is where a half-reported size (a width with no height) is
 * rejected rather than stored as `1024x0`.
 */
function readProviderSize(
  size: { width: number | null; height: number | null } | undefined,
): { width: number; height: number } | null {
  if (!size) return null;
  const { width, height } = size;
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

export { readProviderSize, readSettings };
