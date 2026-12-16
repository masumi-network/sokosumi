import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FileSourceKind } from "@sokosumi/database";
import { getEnv } from "@/config/env";
import { driveHead, driveReadUrl } from "@/lib/drive-blob";
import { emitCoreWarning } from "@/lib/evlog";
import { runFfmpeg } from "@/lib/ffmpeg";
import type { FileActor } from "@/lib/files/actor";
import { readStudioBlobToken, studioPut } from "@/lib/image-studio/blob-store";
import {
  downloadMedia,
  fetchQueueResult,
  fetchQueueStatus,
  submitToQueue,
  uploadReference,
} from "@/lib/image-studio/fal-client";
import {
  buildTalkingVideoInput,
  buildTalkingVideoMusicInput,
  DEFAULT_TALKING_VIDEO_MODEL_ID,
  TALKING_VIDEO_MUSIC_ENDPOINT,
  talkingVideoModel,
} from "@/lib/image-studio/talking-video";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { loadLiveResources } from "@/services/file-search.service";
import { readStoredAssetBytes } from "@/services/image-studio-assets.service";

const MAX_BRAND_VIDEO_BYTES = 25 * 1024 * 1024;
const MAX_BRAND_VIDEOS_PER_REEL = 2;
const HEYGEN_POLL_INTERVAL_MS = 3_000;
const HEYGEN_CLIP_TIMEOUT_MS = 110_000;
const HEYGEN_COST_PER_SECOND_USD = 0.05;
const LYRIA_MUSIC_COST_USD = 0.1;
const LYRIA_MUSIC_TIMEOUT_MS = 45_000;
const MAX_BRAND_MUSIC_BYTES = 25 * 1024 * 1024;

const inFlightMusicByProject = new Map<string, Promise<Buffer | null>>();

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | null> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve, reject) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export function brandMusicBedPath(projectId: string): string {
  return `projects/${projectId}/image-studio/brand-cast/music-v1.wav`;
}

/**
 * Slices a contiguous MP3 window out of a spoken voiceover buffer so each
 * Brand Cast talking beat lip-syncs to the exact words spoken during its
 * timeline window.
 */
export async function sliceAudioWindowMp3(
  voiceoverMp3: Buffer,
  startSec: number,
  durationSec: number,
): Promise<Buffer> {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cmo-sv-slice-"));
  try {
    const inPath = path.join(tmpDir, "vo.mp3");
    const outPath = path.join(tmpDir, "slice.mp3");
    writeFileSync(inPath, voiceoverMp3);
    await runFfmpeg(
      [
        "-ss",
        Math.max(0, startSec).toFixed(2),
        "-t",
        Math.max(1.2, durationSec).toFixed(2),
        "-i",
        inPath,
        "-acodec",
        "libmp3lame",
        "-b:a",
        "128k",
        outPath,
      ],
      { cwd: tmpDir, timeoutMs: 30_000 },
    );
    return readFileSync(outPath);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runFalVideoQueueJob(
  endpoint: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  timeoutMs = HEYGEN_CLIP_TIMEOUT_MS,
): Promise<string | null> {
  if (signal?.aborted) return null;
  const submitted = await submitToQueue({
    model: endpoint,
    input,
    webhookUrl: null,
  });
  if (submitted.kind !== "queued") return null;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return null;
    try {
      await sleep(HEYGEN_POLL_INTERVAL_MS, undefined, { signal });
    } catch {
      return null;
    }
    const status = await fetchQueueStatus({
      model: endpoint,
      requestId: submitted.requestId,
    });
    if (status.kind === "error" || status.kind === "not_found") return null;
    if (status.kind === "completed") {
      const result = await fetchQueueResult({
        model: endpoint,
        requestId: submitted.requestId,
      });
      if (result.kind === "error") return null;
      if (result.kind === "media") {
        return result.media[0]?.url ?? null;
      }
      // Transient "pending" or "unreachable" after completion: keep polling until deadline.
    }
  }
  return null;
}

/**
 * Generates lip-synced HeyGen Avatar 6 Turbo clips for each talking beat in a
 * Short Video Piece Harness run, reusing clips across render passes via
 * `clipCache`. Fails open per beat so a transient HeyGen error never aborts
 * the entire Reel.
 */
export async function generateShortVideoHeyGenClips(input: {
  portraitPng: Buffer;
  voiceoverMp3: Buffer;
  voiceoverDurationSec: number;
  talkingWindows: readonly {
    beatIndex: number;
    startSec: number;
    durationSec: number;
  }[];
  clipCache: Map<string, Buffer>;
  signal?: AbortSignal;
}): Promise<{ clips: Map<number, Buffer>; costUsd: number }> {
  const clips = new Map<number, Buffer>();
  let newBilledSec = 0;
  let imageUrl: string | null = null;
  const model = talkingVideoModel(DEFAULT_TALKING_VIDEO_MODEL_ID);
  const audioHash = createHash("sha256")
    .update(input.voiceoverMp3)
    .digest("hex")
    .slice(0, 12);

  const pendingByKey = new Map<
    string,
    {
      beatIndices: number[];
      safeStart: number;
      sliceDur: number;
      cacheKey: string;
    }
  >();

  for (const win of input.talkingWindows) {
    if (input.signal?.aborted) break;
    const safeStart = Math.max(
      0,
      Math.min(win.startSec, Math.max(0, input.voiceoverDurationSec - 1.2)),
    );
    const sliceDur = Math.min(
      win.durationSec + 0.25,
      Math.max(1.2, input.voiceoverDurationSec - safeStart),
    );
    const cacheKey = `${audioHash}:${safeStart.toFixed(1)}:${sliceDur.toFixed(1)}`;
    const cached = input.clipCache.get(cacheKey);
    if (cached) {
      clips.set(win.beatIndex, cached);
    } else {
      const existing = pendingByKey.get(cacheKey);
      if (existing) {
        existing.beatIndices.push(win.beatIndex);
      } else {
        pendingByKey.set(cacheKey, {
          beatIndices: [win.beatIndex],
          safeStart,
          sliceDur,
          cacheKey,
        });
      }
    }
  }

  const pendingWindows = [...pendingByKey.values()];

  if (pendingWindows.length > 0 && !input.signal?.aborted) {
    try {
      imageUrl = await uploadReference({
        bytes: input.portraitPng,
        contentType: "image/png",
        fileName: "brand-cast-portrait.png",
      });
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cmo_short_video_audio.heygen_portrait_upload",
        },
        {
          message:
            "Skipped Brand Cast HeyGen clips after portrait upload failed",
          why: "Portrait upload to fal storage threw",
          fix: "Short video renderer falls back to portrait motion or alternate beats.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      return { clips, costUsd: 0 };
    }

    const uploadedImageUrl = imageUrl;
    await Promise.all(
      pendingWindows.map(
        async ({ beatIndices, safeStart, sliceDur, cacheKey }) => {
          if (input.signal?.aborted) return;
          const primaryBeatIndex = beatIndices[0]!;
          try {
            const audioSlice = await sliceAudioWindowMp3(
              input.voiceoverMp3,
              safeStart,
              sliceDur,
            );
            const audioUrl = await uploadReference({
              bytes: audioSlice,
              contentType: "audio/mpeg",
              fileName: `beat-${primaryBeatIndex}-vo.mp3`,
            });
            const videoUrl = await runFalVideoQueueJob(
              model.endpoint,
              buildTalkingVideoInput({ imageUrl: uploadedImageUrl, audioUrl }),
              input.signal,
            );
            if (!videoUrl) return;
            const { bytes } = await downloadMedia(
              videoUrl,
              60_000_000,
              "video/mp4",
            );
            const buf = Buffer.from(bytes);
            input.clipCache.set(cacheKey, buf);
            for (const beatIndex of beatIndices) {
              clips.set(beatIndex, buf);
            }
            newBilledSec += sliceDur;
          } catch (error) {
            emitCoreWarning(
              {
                operation: "cmo_short_video_audio.heygen_clip",
                beatIndex: primaryBeatIndex,
              },
              {
                message:
                  "Skipped failed Brand Cast HeyGen lip-sync clip for beat",
                why: "Audio slice, fal upload, or HeyGen render threw",
                fix: "Short video renderer falls back to portrait motion or alternate beat.",
              },
              { failure: messageSafeErrorFields(error) },
            );
          }
        },
      ),
    );
  }

  return {
    clips,
    costUsd: Number((newBilledSec * HEYGEN_COST_PER_SECOND_USD).toFixed(4)),
  };
}

/**
 * Loads up to two real brand website MP4 videos from workspace files so the
 * Short Video Piece Harness can include `website_video_clip` beats. Skips any
 * missing, oversized, or unreadable video without failing the job.
 */
export async function loadHarnessBrandVideos(input: {
  workspaceId: string;
  userId: string;
  organizationId: string | null;
  fileIds: readonly string[];
}): Promise<Record<string, Buffer>> {
  const uniqueIds = [...new Set(input.fileIds.map((id) => id.trim()))].filter(
    Boolean,
  );
  if (uniqueIds.length === 0) return {};

  const actor: FileActor = {
    userId: input.userId,
    organizationId: input.organizationId,
    kind: "soko_bot",
  };
  const resources = await loadLiveResources({
    workspaceId: input.workspaceId,
    actor,
    resourceIds: uniqueIds,
  }).catch(() => []);

  const videoAssets: Record<string, Buffer> = {};
  let videoIndex = 0;
  for (const id of uniqueIds) {
    if (videoIndex >= MAX_BRAND_VIDEOS_PER_REEL) break;
    const file = resources.find((candidate) => candidate.id === id);
    if (
      file?.sourceKind !== FileSourceKind.DRIVE_UPLOAD ||
      !file.mimeType?.startsWith("video/")
    ) {
      continue;
    }
    try {
      const blob = await driveHead(file.sourceId);
      if (!blob || blob.size <= 0 || blob.size > MAX_BRAND_VIDEO_BYTES) {
        continue;
      }
      const url =
        blob.access === "public" ? blob.url : await driveReadUrl(file.sourceId);
      const response = await fetch(url, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) continue;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_BRAND_VIDEO_BYTES) {
        continue;
      }
      videoIndex += 1;
      videoAssets[`video-${videoIndex}.mp4`] = bytes;
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cmo_short_video_audio.brand_video",
          workspaceId: input.workspaceId,
          fileId: id,
        },
        {
          message: "Skipped optional brand video that failed to download",
          why: "Drive read or fetch threw",
          fix: "Short video harness continues with remaining assets.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
  }
  return videoAssets;
}

/**
 * Ensures a project has a cached instrumental Lyria2 background music bed
 * stored once in private Studio Blob storage for Short Video Piece Harness
 * Reels. Deduplicates concurrent callers per project and fails open to `null`
 * so a transient Lyria2 error never delays or breaks a Reel.
 */
export async function ensureBrandMusicBedForProject(input: {
  projectId: string;
  signal?: AbortSignal;
  onGeneratedCost?: (costUsd: number) => Promise<void> | void;
}): Promise<Buffer | null> {
  if (input.signal?.aborted) return null;
  const token = readStudioBlobToken();
  if (!token) return null;

  const pathname = brandMusicBedPath(input.projectId);
  try {
    const existing = await readStoredAssetBytes(
      pathname,
      MAX_BRAND_MUSIC_BYTES,
    );
    if (existing && existing.byteLength > 0) {
      return Buffer.from(existing);
    }
  } catch (error) {
    // `readStoredAssetBytes` returns `null` for BlobNotFoundError; an exception
    // indicates a transient store/network failure. Fail open without paying to
    // regenerate and overwrite a potentially valid cached track.
    emitCoreWarning(
      {
        operation: "cmo_short_video_audio.brand_music_read",
        projectId: input.projectId,
      },
      {
        message:
          "Brand background music cache read failed; skipping regeneration",
        why: "Studio Blob read threw a transient store or network error",
        fix: "Short video harness continues voice-only for this Reel without overwriting cached music.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return null;
  }

  if (!getEnv().FAL_KEY) return null;

  const pending = inFlightMusicByProject.get(input.projectId);
  if (pending) return raceWithAbort(pending, input.signal);

  const taskSignal = AbortSignal.timeout(LYRIA_MUSIC_TIMEOUT_MS);
  const task = (async (): Promise<Buffer | null> => {
    try {
      const audioUrl = await runFalVideoQueueJob(
        TALKING_VIDEO_MUSIC_ENDPOINT,
        buildTalkingVideoMusicInput(),
        taskSignal,
        LYRIA_MUSIC_TIMEOUT_MS,
      );
      if (!audioUrl) return null;
      const { bytes, contentType } = await downloadMedia(
        audioUrl,
        MAX_BRAND_MUSIC_BYTES,
        "audio/wav",
      );
      const buf = Buffer.from(bytes);
      if (buf.byteLength === 0) return null;
      // Record provider cost right after Lyria2 generation + download succeed so
      // a Blob cache write failure never drops provider spend accounting.
      if (input.onGeneratedCost) {
        await Promise.resolve(
          input.onGeneratedCost(LYRIA_MUSIC_COST_USD),
        ).catch(() => undefined);
      }
      try {
        await studioPut(pathname, buf, {
          access: "private",
          token,
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: contentType || "audio/wav",
          abortSignal: AbortSignal.timeout(30_000),
        });
      } catch (putError) {
        emitCoreWarning(
          {
            operation: "cmo_short_video_audio.brand_music_cache_write",
            projectId: input.projectId,
          },
          {
            message:
              "Brand background music generated but failed to cache in Studio Blob",
            why: "Studio Blob put threw after Lyria2 download succeeded",
            fix: "Returning downloaded track for the current Reel; next Reel will retry caching.",
          },
          { failure: messageSafeErrorFields(putError) },
        );
      }
      return buf;
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cmo_short_video_audio.brand_music",
          projectId: input.projectId,
        },
        {
          message:
            "Brand background music generation failed; Reel continues voice-only",
          why: "Lyria2 generation or audio download threw",
          fix: "Short video harness renders with voiceover and subtitles without music bed.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      return null;
    } finally {
      inFlightMusicByProject.delete(input.projectId);
    }
  })();

  inFlightMusicByProject.set(input.projectId, task);
  return raceWithAbort(task, input.signal);
}
