import { FileSourceKind, ProjectImageMediaType } from "@sokosumi/database";
import {
  type CmoCalendarEntry,
  sokoBotGenerateImageInputSchema as generateImageInputSchema,
  sokoBotGetImageInputSchema as getImageInputSchema,
} from "@sokosumi/soko-bot";
import { convertCreditsToCents } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import { createCoreLogger, logCoreWarning } from "@/lib/evlog";
import type { FileActor } from "@/lib/files/actor";
import { requireProjectAccess } from "@/lib/image-studio/access";
import { imageJobFailureMessage } from "@/lib/image-studio/failure-reason";
import {
  DEFAULT_TALKING_VIDEO_VOICE,
  resolveTalkingVideoVoice,
} from "@/lib/image-studio/talking-video";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { dailyCreditCapRefusalNow } from "@/lib/soko-bot/daily-credit-cap";
import {
  listCmoBrandPictures,
  listCmoBrandVideos,
} from "@/services/cmo-brand-media.service";
import { findCusoForBot } from "@/services/cmo-cuso.service";
import {
  buildCmoHarnessBrand,
  buildCmoHarnessNamedReferences,
  cmoLayoutPrompt,
  cmoRetryFeedback,
  finishCmoChatMeme,
  finishCmoChatPicture,
  loadStyleBrand,
  REFERENCE_STYLE_MODELS,
  withStyleRetryFeedback,
} from "@/services/cmo-media-maker.service";
import { buildMemeScenePrompt } from "@/services/cmo-meme-composer";
import {
  cmoPictureStyle,
  referenceComposition,
} from "@/services/cmo-picture-style.service";
import { talkingVideoPresenter } from "@/services/cmo-presenter.service";
import { cusoDrive } from "@/services/cuso-project-files.service";
import { loadLiveResources } from "@/services/file-search.service";
import { getJob } from "@/services/image-studio-assets.service";
import { ensureStudioAssetDriveFile } from "@/services/image-studio-drive.service";
import {
  CREATIVE_HARNESS_MODEL,
  createCommercialVideoJob,
  createCreativeHarnessJob,
  createImageJob,
  createShortVideoJob,
  createTalkingVideoJob,
  createVideoJob,
  DEFAULT_SETTINGS,
  reconcileProjectJobs,
} from "@/services/image-studio-jobs.service";
import { isMarketingFilePiece } from "@/services/marketing-strategy.service";
import { writeMarketingStrategyFiles } from "@/services/marketing-strategy-files.service";
import { recordSokoBotCheckUsage } from "@/services/soko-bot-billing.service";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotImageRefusedError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { actingMemberOf } from "./acting-scope";
import { studioLink } from "./media-models";
import { type RuntimeOperations } from "./operations";

/**
 * Writes the saved pieces that are not Social posts as the Project's Files
 * (an article, a page fix, ad copy, a newsletter issue) and links them to
 * the approved version. Returns how many were written.
 */
export async function writeCmoPieceFiles(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  version: { id: string },
  sent: { calendar?: unknown[] },
): Promise<number> {
  const entries = (sent.calendar ?? []) as CmoCalendarEntry[];
  if (!entries.some(isMarketingFilePiece)) return 0;
  const cuso = await findCusoForBot(authorized.turn.sokoBotId);
  const drive = cuso ? await cusoDrive(cuso) : null;
  if (!drive)
    throw new SokoBotRuntimeValidationError(
      "Cuso's Files are not available, so these pieces could not be written.",
    );
  return writeMarketingStrategyFiles({ version, drive, entries });
}

/** Reference Files for an image: image Files the owner may open, in order. */
export async function imageReferenceFiles(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  ids: string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const drive = await runtime.ownerDrive(authorized);
  const files = await loadLiveResources({
    workspaceId: drive.key.workspaceId,
    actor: drive.actor,
    resourceIds: ids,
  });
  for (const id of ids) {
    const file = files.find((candidate) => candidate.id === id);
    if (
      !file ||
      file.sourceKind !== FileSourceKind.DRIVE_UPLOAD ||
      !file.mimeType?.startsWith("image/")
    )
      throw new SokoBotRuntimeValidationError(
        `File ${id} is not an image in the owner's Files; use a picture id from brandPictures, list_files or get_image`,
      );
  }
  return ids;
}

/** Starts an image in a Project's Content Studio, once checked. */
export async function generateImage(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
  toolCallId: string,
) {
  // Checked again here, after the reservation: a price or access change
  // since the preflight still refuses before anything is sent.
  const { input, model, settings, credits, referenceFileIds, style, design } =
    await runtime
      .checkImageRequest(authorized, raw, toolCallId)
      .catch((error: unknown) => {
        throw new SokoBotImageRefusedError(
          error instanceof Error ? error.message : "Image refused",
          { cause: error },
        );
      });
  if (design) {
    const cuso = await findCusoForBot(authorized.turn.sokoBotId);
    if (!cuso)
      throw new SokoBotImageRefusedError("This bot has no CMO Project.");
    const [brand, brandPictures, brandVideos] = await Promise.all([
      loadStyleBrand(cuso.projectId),
      listCmoBrandPictures(cuso.projectId).catch(() => []),
      listCmoBrandVideos(cuso.projectId).catch(() => []),
    ]);
    const { namedReferenceFiles, extraReferenceFileIds } =
      buildCmoHarnessNamedReferences({
        logoFileId: brand.logoFileId,
        brandPictures,
        brandVideos,
        explicitReferenceIds: referenceFileIds,
      });
    let job: Awaited<ReturnType<typeof createCreativeHarnessJob>>;
    try {
      job = await createCreativeHarnessJob({
        projectId: input.projectId,
        workspaceId: authorized.turn.workspaceId,
        userId: actingMemberOf(authorized),
        prompt: input.prompt,
        aspectRatio: settings.aspectRatio,
        channel: design.channel ?? null,
        designKind: design.kind,
        headline: design.headline ?? null,
        allowPhoto: design.allowPhoto,
        brand: buildCmoHarnessBrand({
          cuso,
          colours: brand.colours,
          fonts: brand.fonts ?? [],
          darkSurface: brand.darkSurface === true,
          brandVideos,
        }),
        referenceFileIds: extraReferenceFileIds,
        ...(namedReferenceFiles.length > 0 ? { namedReferenceFiles } : {}),
        sokoBotId: cuso.sokoBotId,
        idempotencyKey: `soko-bot:${authorized.turn.id}:${toolCallId}`,
      });
    } catch (error) {
      if (error instanceof HTTPException) {
        throw new SokoBotImageRefusedError(error.message, { cause: error });
      }
      throw error;
    }
    return {
      jobId: job.id,
      projectId: input.projectId,
      status: job.status,
      model: CREATIVE_HARNESS_MODEL,
      credits,
      note:
        job.status === "SUCCEEDED"
          ? "Ready now: call get_image in this turn for its fileId and link (do not call wait_for)."
          : job.status === "FAILED"
            ? "Failed. Call get_image for the reason before deciding how to proceed."
            : "Started in Creative Studio (2 competing layouts with visual review). It takes about a minute: call wait_for with its jobId, then get_image.",
    };
  }
  const cuso = style ? await findCusoForBot(authorized.turn.sokoBotId) : null;
  if (style && !cuso)
    throw new SokoBotImageRefusedError("This bot has no CMO Project.");
  const brand = style && cuso ? await loadStyleBrand(cuso.projectId) : null;
  const layoutInput =
    style && cuso
      ? {
          piece: {
            id: `${authorized.turn.id}:${toolCallId}`,
            visual: input.prompt,
            title: input.prompt,
            headline: style.headline ?? undefined,
          },
          slot: 0,
          businessName: cuso.businessName,
          brandPictures: referenceFileIds.length,
          logo: Boolean(brand?.logoFileId),
          // Chat requests describe their own medium ("Photograph...", "Illustrate...");
          // never override them with a seeded medium derived from toolCallId.
          allowDefaultKind: false,
        }
      : null;
  const basePrompt = input.meme
    ? buildMemeScenePrompt({
        scene: input.prompt,
        layout: input.meme.layout,
      })
    : layoutInput
      ? cmoLayoutPrompt({
          ...layoutInput,
          composition: null,
          pictureStyle: "",
        })
      : input.prompt;
  // Defer billable style/composition analysis until after Studio reserves and
  // claims the job, so admission refusals (429/422) and replays bill nothing.
  const preparePrompt =
    style && cuso && layoutInput
      ? async () => {
          const [composition, pictureStyle] = await Promise.all([
            referenceComposition(style.referenceId),
            cmoPictureStyle(
              cuso.projectId,
              brand?.colours ?? [],
              brand?.darkSurface === true,
            ),
          ]);
          await Promise.all([
            composition.costUsd > 0
              ? recordSokoBotCheckUsage({
                  sokoBotId: cuso.sokoBotId,
                  key: `cmo-reference-composition:${style.referenceId}`,
                  costUsd: composition.costUsd,
                })
              : Promise.resolve(),
            pictureStyle.costUsd > 0
              ? recordSokoBotCheckUsage({
                  sokoBotId: cuso.sokoBotId,
                  key: `cmo-picture-style:${cuso.projectId}`,
                  costUsd: pictureStyle.costUsd,
                })
              : Promise.resolve(),
          ]);
          return cmoLayoutPrompt({
            ...layoutInput,
            composition: composition.text,
            pictureStyle: pictureStyle.text,
          });
        }
      : undefined;
  const job = await startStudioImage({
    projectId: input.projectId,
    workspaceId: authorized.turn.workspaceId,
    userId: actingMemberOf(authorized),
    sessionId: null,
    ...(style && cuso ? { styleLayoutOnly: true } : {}),
    // A styled picture borrows the reference's layout in the brand's own look,
    // matching how a CMO month's layout-only pictures are generated.
    prompt: basePrompt,
    ...(preparePrompt ? { preparePrompt } : {}),
    modelId: model.id,
    settings,
    referenceAssetIds: [],
    // A styled picture's leading file reference is the brand's logo when
    // present; brandReferenceCount persists that slot for QA and retries even
    // if the Project logo changes before grading.
    ...(brand?.logoFileId ? { brandReferenceCount: 1 } : {}),
    referenceFileIds: brand?.logoFileId
      ? [brand.logoFileId, ...referenceFileIds]
      : referenceFileIds,
    referenceLibraryIds: style ? [style.referenceId] : [],
    parentAssetId: null,
    idempotencyKey: `soko-bot:${authorized.turn.id}:${toolCallId}`,
  });
  return {
    jobId: job.id,
    projectId: input.projectId,
    status: job.status,
    model: model.id,
    credits,
    ...(style ? {} : { studioUrl: studioLink(input.projectId) }),
    note: imageNote(job.status, Boolean(style)),
  };
}

const UNCERTAIN_MEDIA =
  "The provider did not confirm this request. Do not start it again; tell the owner.";

function imageNote(status: string, styled: boolean): string {
  if (status === "SUBMISSION_UNCERTAIN") return UNCERTAIN_MEDIA;
  if (status === "FAILED")
    return styled
      ? "Failed. Tell the owner. Do not start another job or call get_image just to check why, as it can retry the render."
      : "Failed. Call get_image for the reason before deciding how to proceed.";
  if (status === "SUCCEEDED")
    return styled
      ? "Rendered. Call get_image now for the brand check. Only use the file once the check passes."
      : "Ready now: call get_image in this turn for its fileId and link (do not call wait_for).";
  return styled
    ? "Started in the look of that reference. Core checks the picture against it and places the brand's logo; one the check turns down is made again, at most four tries. It takes a minute or two: wait_for its jobId, then get_image."
    : "Started. An image takes about a minute; check it with get_image.";
}

function videoNote(status: string, talking: boolean): string {
  if (status === "SUBMISSION_UNCERTAIN") return UNCERTAIN_MEDIA;
  if (status === "FAILED")
    return "Failed. Call get_video for the reason before deciding how to proceed.";
  if (status === "SUCCEEDED")
    return "Ready now. Call get_video for the result without waiting.";
  return talking
    ? "Started. A talking video takes a few minutes; call wait_for with its jobId, then get_video."
    : "Started. A video takes a few minutes; check it with get_video.";
}

/** Starts a studio image; a refusal before sending is the model's to read. */
async function startStudioImage(input: Parameters<typeof createImageJob>[0]) {
  try {
    return await createImageJob(input);
  } catch (error) {
    // The studio's refusals (no balance, too many at once) come before it
    // sends anything.
    if (error instanceof HTTPException)
      throw new SokoBotImageRefusedError(error.message, { cause: error });
    throw error;
  }
}

/** A chat job's key: its turn, its tool call and, after a refused try, the try. */
const CHAT_JOB_KEY = /^soko-bot:([0-9a-f-]{36}):(.+?)(?::style:(\d))?$/;

/**
 * Where a styled picture Cuso started in chat stands, once its job ended:
 * checked and with the logo in Files, or made again on the next style model
 * when the check turned it down or the model failed. Null for any other job.
 */
async function styledChatPicture(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  job: { id: string; status: string; assetId: string | null },
) {
  const row = await prisma.projectImageJob.findUnique({
    where: { id: job.id },
    select: {
      projectId: true,
      idempotencyKey: true,
      referenceLibraryIds: true,
      referenceFileIds: true,
      brandReferenceCount: true,
      styleLayoutOnly: true,
      settings: true,
      prompt: true,
      error: true,
    },
  });
  const referenceId = row?.referenceLibraryIds[0];
  const key = CHAT_JOB_KEY.exec(row?.idempotencyKey ?? "");
  if (!row || !referenceId || !key) return null;
  if (job.status !== "SUCCEEDED" && job.status !== "FAILED") return null;
  const [, turnId, toolCallId, tried] = key;
  const cuso = await findCusoForBot(authorized.turn.sokoBotId);
  if (!cuso || !turnId || !toolCallId) return null;
  const call = await prisma.sokoBotToolCall.findFirst({
    where: { turnId, toolCallId },
    select: { input: true },
  });
  const asked = generateImageInputSchema.safeParse(call?.input);
  const drive = await runtime.ownerDrive(authorized);
  let problems = "the model could not make it";
  let qaProblems: string | null = null;
  if (job.status === "SUCCEEDED" && job.assetId) {
    const finished = await finishCmoChatPicture({
      cuso,
      drive: {
        workspaceId: drive.key.workspaceId,
        organizationId:
          drive.key.scope === "organization" ? drive.key.ownerId : null,
        userId: drive.actor.userId,
      },
      job: { ...row, id: job.id, assetId: job.assetId },
      styleReferenceId: referenceId,
      headline: asked.success ? (asked.data.headline ?? null) : null,
      scene: asked.success ? asked.data.prompt : null,
      layoutOnly: row.styleLayoutOnly === true,
    });
    if (finished.passed)
      return {
        jobId: job.id,
        status: job.status,
        failureReason: null,
        file: finished.file,
        note: "Made in the reference's look, checked, with the brand's logo. Put this fileId on the post as its media.",
      };
    problems = finished.problems;
    qaProblems =
      finished.qaProblems !== undefined
        ? finished.qaProblems
        : cmoRetryFeedback([finished.problems]);
  }
  const attempt = Number(tried ?? 1);
  const nextModel = REFERENCE_STYLE_MODELS[attempt];
  if (!nextModel)
    return {
      jobId: job.id,
      status: "FAILED",
      failureReason: null,
      note: `No model made a picture that passed the check (${problems}). Tell the owner, or start again with another reference from find_style_references or a shorter headline.`,
    };
  const rowSettings =
    row.settings &&
    typeof row.settings === "object" &&
    !Array.isArray(row.settings)
      ? (row.settings as Record<string, unknown>)
      : {};
  const submittedLogoPathname =
    typeof rowSettings.submittedLogoPathname === "string" &&
    rowSettings.submittedLogoPathname.trim().length > 0
      ? rowSettings.submittedLogoPathname
      : undefined;
  const rowPromptPending = rowSettings.promptPending === true;
  const retryPreparePrompt =
    rowPromptPending && row.styleLayoutOnly && asked.success
      ? async () => {
          const brand = await loadStyleBrand(cuso.projectId);
          const [composition, pictureStyle] = await Promise.all([
            referenceComposition(referenceId),
            cmoPictureStyle(
              cuso.projectId,
              brand?.colours ?? [],
              brand?.darkSurface === true,
            ),
          ]);
          await Promise.all([
            composition.costUsd > 0
              ? recordSokoBotCheckUsage({
                  sokoBotId: cuso.sokoBotId,
                  key: `cmo-reference-composition:${referenceId}`,
                  costUsd: composition.costUsd,
                })
              : Promise.resolve(),
            pictureStyle.costUsd > 0
              ? recordSokoBotCheckUsage({
                  sokoBotId: cuso.sokoBotId,
                  key: `cmo-picture-style:${cuso.projectId}`,
                  costUsd: pictureStyle.costUsd,
                })
              : Promise.resolve(),
          ]);
          const logoCount = row.brandReferenceCount ?? 0;
          return cmoLayoutPrompt({
            piece: {
              id: `${turnId}:${toolCallId}`,
              visual: asked.data.prompt,
              title: asked.data.prompt,
              headline: asked.data.headline ?? undefined,
            },
            slot: 0,
            businessName: cuso.businessName,
            brandPictures: Math.max(0, row.referenceFileIds.length - logoCount),
            logo: logoCount > 0,
            allowDefaultKind: false,
            composition: composition.text,
            pictureStyle: pictureStyle.text,
          });
        }
      : undefined;
  const next = await startStudioImage({
    projectId: row.projectId,
    workspaceId: authorized.turn.workspaceId,
    userId: actingMemberOf(authorized),
    sessionId: null,
    ...(row.styleLayoutOnly ? { styleLayoutOnly: true } : {}),
    prompt: qaProblems
      ? withStyleRetryFeedback(row.prompt, qaProblems)
      : row.prompt,
    ...(retryPreparePrompt ? { preparePrompt: retryPreparePrompt } : {}),
    modelId: nextModel,
    settings: {
      ...DEFAULT_SETTINGS,
      outputFormat: "jpeg",
      ...(asked.success && asked.data.aspectRatio
        ? { aspectRatio: asked.data.aspectRatio }
        : {}),
    },
    referenceAssetIds: [],
    ...(row.brandReferenceCount
      ? { brandReferenceCount: row.brandReferenceCount }
      : {}),
    ...(submittedLogoPathname ? { submittedLogoPathname } : {}),
    referenceFileIds: row.referenceFileIds,
    referenceLibraryIds: [referenceId],
    parentAssetId: null,
    idempotencyKey: `soko-bot:${turnId}:${toolCallId}:style:${attempt + 1}`,
  });
  return {
    jobId: next.id,
    status: next.status,
    failureReason: null,
    replaces: job.id,
    note: `The picture did not pass (${problems}), so it is being made again. Do not use the old one: wait_for jobId ${next.id}, then get_image with it.`,
  };
}

/**
 * Composites meme captions onto a completed text-free `generate_image({ meme })`
 * job and writes the finished file to the owner's Drive. Returns null for any
 * non-meme job.
 */
async function memeChatPicture(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  job: { id: string; status: string; assetId: string | null },
) {
  if (job.status !== "SUCCEEDED" || !job.assetId) return null;
  const row = await prisma.projectImageJob.findUnique({
    where: { id: job.id },
    select: { projectId: true, idempotencyKey: true, prompt: true },
  });
  const key = CHAT_JOB_KEY.exec(row?.idempotencyKey ?? "");
  if (!row || !key) return null;
  const [, turnId, toolCallId] = key;
  if (!turnId || !toolCallId) return null;
  const call = await prisma.sokoBotToolCall.findFirst({
    where: { turnId, toolCallId },
    select: { input: true },
  });
  const asked = generateImageInputSchema.safeParse(call?.input);
  if (!asked.success || !asked.data.meme) return null;
  const drive = await runtime.ownerDrive(authorized);
  const file = await finishCmoChatMeme({
    projectId: row.projectId,
    drive: {
      projectId: row.projectId,
      workspaceId: drive.key.workspaceId,
      organizationId:
        drive.key.scope === "organization" ? drive.key.ownerId : null,
      userId: drive.actor.userId,
    },
    job: { id: job.id, assetId: job.assetId, prompt: row.prompt },
    meme: asked.data.meme,
  });
  if (!file) return null;
  return {
    jobId: job.id,
    status: job.status,
    failureReason: null,
    file,
    note: "Composed meme graphic with crisp caption overlay. Put this fileId on the post as its media.",
  };
}

/** Starts a video in a Project's Content Studio, once checked. */
export async function generateVideo(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
  toolCallId: string,
) {
  const { input, model, settings, credits, sourceAssetId } = await runtime
    .checkVideoRequest(authorized, raw, toolCallId)
    .catch((error: unknown) => {
      throw new SokoBotImageRefusedError(
        error instanceof Error ? error.message : "Video refused",
        { cause: error },
      );
    });
  let job: Awaited<ReturnType<typeof createVideoJob>>;
  try {
    job = await createVideoJob({
      projectId: input.projectId,
      workspaceId: authorized.turn.workspaceId,
      userId: actingMemberOf(authorized),
      sessionId: null,
      prompt: input.prompt,
      modelId: model.id,
      settings,
      sourceAssetId,
      idempotencyKey: `soko-bot:${authorized.turn.id}:${toolCallId}`,
    });
  } catch (error) {
    if (error instanceof HTTPException)
      throw new SokoBotImageRefusedError(error.message, { cause: error });
    throw error;
  }
  return {
    jobId: job.id,
    projectId: input.projectId,
    status: job.status,
    credits,
    durationSeconds: settings.durationSeconds,
    studioUrl: studioLink(input.projectId),
    note: videoNote(job.status, false),
  };
}

/**
 * Splits edited-video picture ids into Content Studio image assets vs Drive
 * image files (e.g. captured site screenshots or uploaded brand photos listed
 * in Brand Assets / `list_files`). Unrecognized ids stay in `assetIds` so
 * downstream validation still fails closed.
 */
async function splitEditedVideoPictures(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  projectId: string,
  rawIds: readonly string[] | undefined,
  includeHiddenAssets: boolean,
): Promise<{ assetIds: string[]; fileIds: string[]; actor?: FileActor }> {
  const uniqueIds = [...new Set(rawIds ?? [])];
  if (uniqueIds.length === 0) return { assetIds: [], fileIds: [] };
  const studioAssets = await prisma.projectImageAsset.findMany({
    where: {
      id: { in: uniqueIds },
      projectId,
      mediaType: ProjectImageMediaType.IMAGE,
      ...(includeHiddenAssets ? {} : { hiddenAt: null }),
    },
    select: { id: true },
  });
  const studioIdSet = new Set(studioAssets.map((asset) => asset.id));
  const remaining = uniqueIds.filter((id) => !studioIdSet.has(id));
  if (remaining.length === 0) {
    return { assetIds: uniqueIds, fileIds: [] };
  }
  const drive = await runtime.ownerDrive(authorized);
  const files = await loadLiveResources({
    workspaceId: drive.key.workspaceId,
    actor: drive.actor,
    resourceIds: remaining,
  });
  const fileIdSet = new Set(
    files
      .filter(
        (file) =>
          file.sourceKind === FileSourceKind.DRIVE_UPLOAD &&
          file.mimeType?.startsWith("image/"),
      )
      .map((file) => file.id),
  );
  const assetIds = uniqueIds.filter((id) => !fileIdSet.has(id));
  const fileIds = uniqueIds.filter((id) => fileIdSet.has(id));
  return {
    assetIds,
    fileIds,
    ...(fileIds.length > 0 ? { actor: drive.actor } : {}),
  };
}

export async function generateEditedVideo(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
  toolCallId: string,
) {
  const { input, credits } = await runtime
    .checkEditedVideoRequest(authorized, raw, toolCallId)
    .catch((error: unknown) => {
      throw new SokoBotImageRefusedError(
        error instanceof Error ? error.message : "Video refused",
        { cause: error },
      );
    });
  const capped = await dailyCreditCapRefusalNow(
    authorized.turn.sokoBotId,
    convertCreditsToCents(credits),
  );
  if (capped) throw new SokoBotImageRefusedError(capped);
  const scope = {
    projectId: input.projectId,
    workspaceId: authorized.turn.workspaceId,
    userId: actingMemberOf(authorized),
    idempotencyKey: `soko-bot:${authorized.turn.id}:${toolCallId}`,
  };
  const { edit } = input;
  const pictures = await splitEditedVideoPictures(
    runtime,
    authorized,
    input.projectId,
    edit.assetIds,
    edit.kind === "short",
  );
  let job: Awaited<ReturnType<typeof createShortVideoJob>>;
  try {
    if (edit.kind === "commercial") {
      const { kind: _kind, ...brief } = edit;
      job = await createCommercialVideoJob({
        ...scope,
        ...brief,
        ...(edit.assetIds !== undefined ? { assetIds: pictures.assetIds } : {}),
        ...(pictures.fileIds.length > 0 && pictures.actor
          ? { files: { ids: pictures.fileIds, actor: pictures.actor } }
          : {}),
        maxCredits: input.maxCredits,
      });
    } else {
      job = await createShortVideoJob({
        ...scope,
        format: edit.format,
        script: edit.script,
        hookLine: edit.hookLine ?? null,
        ...(edit.launchDate ? { launchDate: edit.launchDate } : {}),
        voice: edit.voice ?? DEFAULT_TALKING_VIDEO_VOICE,
        languageCode: edit.languageCode ?? "en",
        pictures: {
          assetIds: pictures.assetIds,
          fileIds: pictures.fileIds,
          ...(pictures.actor ? { actor: pictures.actor } : {}),
        },
      });
    }
  } catch (error) {
    if (error instanceof HTTPException)
      throw new SokoBotImageRefusedError(error.message, { cause: error });
    throw error;
  }
  return {
    jobId: job.id,
    projectId: input.projectId,
    status: job.status,
    credits,
    studioUrl: studioLink(input.projectId),
    note:
      job.status === "SUBMISSION_UNCERTAIN"
        ? "The provider did not confirm the request. Do not start it again."
        : job.status === "FAILED"
          ? "The video could not start. Use get_video for the reason."
          : "Call wait_for with this jobId, then get_video to check the draft.",
  };
}

/** Starts a talking video in a Project's Content Studio, once checked. */
export async function generateTalkingVideo(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
  toolCallId: string,
) {
  const { input, model, credits } = await runtime
    .checkTalkingVideoRequest(authorized, raw, toolCallId)
    .catch((error: unknown) => {
      throw new SokoBotImageRefusedError(
        error instanceof Error ? error.message : "Talking video refused",
        { cause: error },
      );
    });
  const userId = actingMemberOf(authorized);
  const presenter = await talkingVideoPresenter({
    projectId: input.projectId,
    presenter: input.presenter,
    userId,
  });
  if (!presenter)
    throw new SokoBotImageRefusedError(
      "This Project has no owner photo with consent. Pick a stock presenter.",
    );
  let job: Awaited<ReturnType<typeof createTalkingVideoJob>>;
  try {
    job = await createTalkingVideoJob({
      projectId: input.projectId,
      workspaceId: authorized.turn.workspaceId,
      userId,
      modelId: model.id,
      script: input.script,
      voice: resolveTalkingVideoVoice(presenter, input.voice),
      languageCode: input.languageCode ?? "en",
      presenter,
      broll: input.broll,
      music: input.music,
      idempotencyKey: `soko-bot:${authorized.turn.id}:${toolCallId}`,
    });
  } catch (error) {
    if (error instanceof HTTPException)
      throw new SokoBotImageRefusedError(error.message, { cause: error });
    throw error;
  }
  return {
    jobId: job.id,
    projectId: input.projectId,
    status: job.status,
    credits,
    studioUrl: studioLink(input.projectId),
    note: videoNote(job.status, true),
  };
}

const STUDIO_JOB_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where an image or video started with `generate_image` or `generate_video` has got to. */
export async function getStudioJob(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
) {
  const input = getImageInputSchema.parse(raw);
  if (!STUDIO_JOB_ID.test(input.jobId)) {
    throw new SokoBotRuntimeValidationError(
      `"${input.jobId.slice(0, 80)}" is not a Content Studio job id. get_image and get_video only check jobs started with generate_image, generate_video, generate_edited_video or generate_talking_video, by the jobId they returned. A YouTube or other web video is not a studio job: read its page with web_fetch on the full link, or use a video file the owner uploaded (list_files).`,
    );
  }
  runtime.requireImageProject(authorized, input.projectId);
  const scope = {
    projectId: input.projectId,
    workspaceId: authorized.turn.workspaceId,
    userId: actingMemberOf(authorized),
  };
  try {
    // Access before reconciling: reconciliation calls the provider, and a
    // Project id the owner cannot open must not reach it.
    await requireProjectAccess(scope);
    // A benchmark job settles when it is sent (the media stub); there is
    // nothing at a provider to reconcile. Image Studio is Mainnet only,
    // whatever the turn's Network.
    if (!(await isEvalWorkspaceNow(prisma, scope.workspaceId)))
      await reconcileProjectJobs(
        createNetworkScope("mainnet"),
        input.projectId,
      );
    const job = await getJob({ ...scope, jobId: input.jobId });
    if (!job) return null;
    const styled = await styledChatPicture(runtime, authorized, job);
    if (styled) return styled;
    const meme = await memeChatPicture(runtime, authorized, job);
    if (meme) return meme;
    // A copy that fails leaves the image where it is, in the studio; the
    // bot is told there is no Files copy rather than the call failing.
    const file = job.assetId
      ? await runtime
          .imageInOwnerDrive(authorized, {
            projectId: input.projectId,
            assetId: job.assetId,
            jobId: job.id,
            prompt: job.prompt,
          })
          .catch((error: unknown) => {
            // A tool call in a background turn: its own event.
            const log = createCoreLogger({
              operation: "soko_bot_studio_job",
              imageJob: { id: job.id },
              turn: { id: authorized.turn.id },
            });
            logCoreWarning(
              log,
              {
                message: "Could not copy a studio image into Files",
                why: "The Files copy failed",
                fix: "The image stays in the studio and the bot is told there is no Files copy; asking for the job again retries the copy.",
              },
              // Only safe fields: turn work can echo its prompt.
              { failure: messageSafeErrorFields(error) },
            );
            log.emit();
            return null;
          })
      : null;
    return {
      jobId: job.id,
      status: job.status,
      failureReason: job.failureReason ?? null,
      // The code alone does not say what the owner can do about it.
      ...(job.failureReason === "site_blocked" ||
      job.failureReason === "no_product_pictures"
        ? { note: imageJobFailureMessage(job.failureReason) }
        : {}),
      studioUrl: studioLink(input.projectId, job.assetId),
      ...(job.assetId ? { file } : {}),
    };
  } catch (error) {
    if (error instanceof HTTPException)
      throw new SokoBotRuntimeValidationError(error.message, { cause: error });
    throw error;
  }
}

/**
 * A ready studio image, copied once into the owner's Files. Studio images
 * live in the studio's private store, where neither list_files nor the
 * Social tools can reach them, so "make an image and post it" failed. The
 * copy is keyed by the job, so asking again returns the same file.
 */
export async function imageInOwnerDrive(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  image: {
    projectId: string;
    assetId: string;
    jobId: string;
    prompt: string;
  },
): Promise<{ id: string; name: string; link: string } | null> {
  const drive = await runtime.ownerDrive(authorized);
  const file = await ensureStudioAssetDriveFile({
    projectId: image.projectId,
    assetId: image.assetId,
    workspaceId: drive.key.workspaceId,
    organizationId:
      drive.key.scope === "organization" ? drive.key.ownerId : null,
    userId: drive.actor.userId,
    prompt: image.prompt,
    jobId: image.jobId,
  });
  if (!file) return null;
  return { id: file.id, name: file.name, link: `/drive/files/${file.id}` };
}
