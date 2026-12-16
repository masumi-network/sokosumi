import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FileSourceKind } from "@sokosumi/database";
import { driveHead, driveReadUrl } from "@/lib/drive-blob";
import { emitCoreWarning } from "@/lib/evlog";
import { runFfmpeg } from "@/lib/ffmpeg";
import type { FileActor } from "@/lib/files/actor";
import {
  downloadMedia,
  fetchQueueResult,
  fetchQueueStatus,
  submitToQueue,
  uploadReference,
} from "@/lib/image-studio/fal-client";
import {
  buildTalkingVideoInput,
  DEFAULT_TALKING_VIDEO_MODEL_ID,
  talkingVideoModel,
} from "@/lib/image-studio/talking-video";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { loadLiveResources } from "@/services/file-search.service";

const MAX_BRAND_VIDEO_BYTES = 25 * 1024 * 1024;
const MAX_BRAND_VIDEOS_PER_REEL = 2;
const HEYGEN_POLL_INTERVAL_MS = 3_000;
const HEYGEN_CLIP_TIMEOUT_MS = 180_000;
const HEYGEN_COST_PER_SECOND_USD = 0.05;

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
): Promise<string | null> {
  const submitted = await submitToQueue({
    model: endpoint,
    input,
    webhookUrl: null,
  });
  if (submitted.kind !== "queued") return null;

  const deadline = Date.now() + HEYGEN_CLIP_TIMEOUT_MS;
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
      continue;
    }
    try {
      if (!imageUrl) {
        imageUrl = await uploadReference({
          bytes: input.portraitPng,
          contentType: "image/png",
          fileName: "brand-cast-portrait.png",
        });
      }
      const audioSlice = await sliceAudioWindowMp3(
        input.voiceoverMp3,
        safeStart,
        sliceDur,
      );
      const audioUrl = await uploadReference({
        bytes: audioSlice,
        contentType: "audio/mpeg",
        fileName: `beat-${win.beatIndex}-vo.mp3`,
      });
      const videoUrl = await runFalVideoQueueJob(
        model.endpoint,
        buildTalkingVideoInput({ imageUrl, audioUrl }),
        input.signal,
      );
      if (!videoUrl) continue;
      const { bytes } = await downloadMedia(videoUrl, 60_000_000, "video/mp4");
      const buf = Buffer.from(bytes);
      input.clipCache.set(cacheKey, buf);
      clips.set(win.beatIndex, buf);
      newBilledSec += sliceDur;
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cmo_short_video_audio.heygen_clip",
          beatIndex: win.beatIndex,
        },
        {
          message: "Skipped failed Brand Cast HeyGen lip-sync clip for beat",
          why: "Audio slice, fal upload, or HeyGen render threw",
          fix: "Short video renderer falls back to portrait motion or alternate beat.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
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
