import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

function sleep(
  ms: number,
  _value?: undefined,
  options?: { signal?: AbortSignal },
): Promise<void> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ??
        new DOMException("The operation was aborted", "AbortError"),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(
        signal?.reason ??
          new DOMException("The operation was aborted", "AbortError"),
      );
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

import { FileSourceKind } from "@sokosumi/database";
import { TALKING_VIDEO_PRICE } from "@sokosumi/utils";
import { getEnv } from "@/config/env";
import { driveHead, driveReadUrl } from "@/lib/drive-blob";
import { emitCoreWarning } from "@/lib/evlog";
import { readFfmpegLog, runFfmpeg } from "@/lib/ffmpeg";
import type { FileActor } from "@/lib/files/actor";
import { readStudioBlobToken, studioPut } from "@/lib/image-studio/blob-store";
import {
  BRAND_MUSIC_BED_COUNT,
  type BrandMusicMood,
  brandMusicBedV2Path,
  brandMusicLastPath,
  brandMusicMood,
  brandMusicPrompt,
  nextBrandMusicSlot,
} from "@/lib/image-studio/brand-music";
import {
  downloadMedia,
  fetchQueueResult,
  fetchQueueStatus,
  submitToQueue,
  uploadReference,
} from "@/lib/image-studio/fal-client";
import {
  fitReferenceMusic,
  MUSIC_FIT_BUDGET_MS,
  type MusicReference,
  referenceMusicPlan,
} from "@/lib/image-studio/reference-music";
import {
  buildTalkingVideoInput,
  buildTalkingVideoMusicInput,
  DEFAULT_TALKING_VIDEO_MODEL_ID,
  TALKING_VIDEO_MUSIC_ENDPOINT,
  talkingVideoModel,
} from "@/lib/image-studio/talking-video";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type { CreativeBudgetLedger } from "@/services/cmo-creative-harness.service";
import { loadLiveResources } from "@/services/file-search.service";
import { readStoredAssetBytes } from "@/services/image-studio-assets.service";

const MAX_BRAND_VIDEO_BYTES = 25 * 1024 * 1024;
const MAX_BRAND_VIDEOS_PER_REEL = 2;
const HEYGEN_POLL_INTERVAL_MS = 3_000;
/** How long a render waits for its lip-sync clips: longer while the run has time to spare. */
export const HEYGEN_WAIT_MIN_MS = 110_000;
export const HEYGEN_WAIT_MAX_MS = 240_000;
const LYRIA_MUSIC_COST_USD = TALKING_VIDEO_PRICE.musicUsd;
const LYRIA_MUSIC_TIMEOUT_MS = 45_000;
/**
 * A purchase starts only with this much of the job left: Lyria2 (45 s), the
 * download (fal-client's 60 s), the Blob writes (30 s and 10 s) and 10 s for
 * the caller to record the spend. A job killed mid-purchase loses its cost.
 */
const MUSIC_PURCHASE_BUDGET_MS =
  LYRIA_MUSIC_TIMEOUT_MS + 60_000 + 40_000 + 10_000;
const MAX_BRAND_MUSIC_BYTES = 25 * 1024 * 1024;

const inFlightMusicByPath = new Map<string, Promise<Buffer | null>>();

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
        "-i",
        inPath,
        "-af",
        "apad",
        "-t",
        Math.max(1.2, durationSec).toFixed(2),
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

type MissingClipReason =
  | "aborted"
  | "empty"
  | "failed"
  | "frozen"
  | "not_found"
  | "rejected"
  | "timed_out"
  | "uncertain"
  | "unreadable";

async function pollFalVideoQueueJob(
  endpoint: string,
  requestId: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<{ url: string } | { missing: MissingClipReason; detail?: string }> {
  if (signal?.aborted) return { missing: "aborted" };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return { missing: "aborted" };
    try {
      await sleep(HEYGEN_POLL_INTERVAL_MS, undefined, { signal });
    } catch {
      return { missing: "aborted" };
    }
    const status = await fetchQueueStatus({
      model: endpoint,
      requestId,
    });
    if (status.kind === "error")
      return { missing: "unreadable", detail: status.message };
    if (status.kind === "not_found") return { missing: "not_found" };
    if (status.kind === "completed") {
      const result = await fetchQueueResult({
        model: endpoint,
        requestId,
      });
      if (result.kind === "error")
        return { missing: "failed", detail: result.message };
      if (result.kind === "media") {
        const url = result.media[0]?.url;
        return url ? { url } : { missing: "empty" };
      }
      // Transient "pending" or "unreachable" after completion: keep polling until deadline.
    }
  }
  return { missing: "timed_out" };
}

export interface HeyGenClip {
  requestId: string | null;
  /** The job failed once, or its clip was refused, and it was ordered again. */
  reordered?: true;
  /** The reviewer named this clip's lip sync: the next render orders another. */
  refused?: true;
  url?: string;
  bytes?: Buffer;
  /** Seconds of picture in `bytes`; null when it could not be read. */
  seconds?: number | null;
  costUsd?: number;
}

export interface TalkingWindow {
  beatIndex: number;
  startSec: number;
  durationSec: number;
}

export function heyGenCostUsd(durationSec: number): number {
  return Math.ceil(durationSec) * TALKING_VIDEO_PRICE.perSecondUsd;
}

export function planHeyGenClips(input: {
  voiceoverMp3: Buffer;
  voiceoverDurationSec: number;
  talkingWindows: readonly TalkingWindow[];
  clipCache: ReadonlyMap<string, HeyGenClip>;
}) {
  const audioHash = createHash("sha256")
    .update(input.voiceoverMp3)
    .digest("hex");
  const windows = new Map<
    string,
    { beatIndices: number[]; safeStart: number; sliceDur: number }
  >();
  let holdUsd = 0;
  for (const win of input.talkingWindows) {
    const safeStart = Math.max(
      0,
      Math.min(win.startSec, Math.max(0, input.voiceoverDurationSec - 1.2)),
    );
    const sliceDur = Math.max(1.2, win.durationSec + 0.45);
    const key = `${audioHash}:${safeStart.toFixed(2)}:${sliceDur.toFixed(2)}`;
    const existing = windows.get(key);
    if (existing) {
      existing.beatIndices.push(win.beatIndex);
      continue;
    }
    windows.set(key, { beatIndices: [win.beatIndex], safeStart, sliceDur });
    const cached = input.clipCache.get(key);
    if (!cached || cached.refused || (cached.requestId && !cached.url)) {
      holdUsd += heyGenCostUsd(sliceDur);
    }
  }
  return { windows, holdUsd };
}

/** Marks the delivered clips of these windows so the next render orders new ones. An open job stays as it is. */
export function refuseHeyGenClips(
  input: Parameters<typeof planHeyGenClips>[0],
): HeyGenClip[] {
  return [...planHeyGenClips(input).windows.keys()].flatMap((key) => {
    const clip = input.clipCache.get(key);
    if (!clip?.url) return [];
    clip.refused = true;
    return [clip];
  });
}

/**
 * Seconds of picture in a clip. The clip's own header also counts a longer
 * sound track, so the picture is copied out alone and its header read. Every
 * clip measured in production with ffmpeg's frame count read nothing
 * (2026-12-21); the header's `Duration:` line is printed by every version.
 */
export async function pictureSeconds(mp4: Buffer): Promise<number | null> {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cmo-sv-clip-"));
  try {
    const clip = path.join(tmpDir, "clip.mp4");
    const picture = path.join(tmpDir, "picture.mp4");
    writeFileSync(clip, mp4);
    const options = { cwd: tmpDir, timeoutMs: 10_000 };
    await runFfmpeg(
      ["-i", clip, "-map", "0:v:0", "-c", "copy", picture],
      options,
    );
    const log = await readFfmpegLog(
      ["-i", picture, "-c", "copy", "-f", "null", "-"],
      options,
    );
    const [, h, m, s] =
      log.match(/Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/) ?? [];
    if (s === undefined) throw new Error("ffmpeg reported no duration");
    return Number((Number(h) * 3600 + Number(m) * 60 + Number(s)).toFixed(2));
  } catch (error) {
    emitCoreWarning(
      { operation: "cmo_short_video_audio.heygen_clip_unmeasured" },
      {
        message: "Could not measure a HeyGen lip-sync clip",
        why: "ffmpeg could not copy or read the clip's picture",
        fix: "The clip is used unmeasured; a short clip then goes unreported.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return null;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** A clip that holds one picture this long shows the presenter as a still photo. */
export const FROZEN_CLIP_SEC = 1;

/**
 * Seconds a clip's picture stands still, from ffmpeg's freezedetect. A clip
 * HeyGen returned as a held frame played as a frozen photo of the presenter
 * while the voice went on (2026-12-22). Null when it could not be read.
 */
export async function stillSeconds(
  mp4: Buffer,
  pictureSec: number | null,
): Promise<number | null> {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cmo-sv-still-"));
  try {
    const clip = path.join(tmpDir, "clip.mp4");
    writeFileSync(clip, mp4);
    const log = await readFfmpegLog(
      [
        "-i",
        clip,
        "-map",
        "0:v:0",
        "-vf",
        `freezedetect=d=${FROZEN_CLIP_SEC}`,
        "-f",
        "null",
        "-",
      ],
      { cwd: tmpDir, timeoutMs: 15_000 },
    );
    const starts = [...log.matchAll(/freeze_start: (\d+(?:\.\d+)?)/g)];
    const durations = [...log.matchAll(/freeze_duration: (\d+(?:\.\d+)?)/g)];
    let total = durations.reduce((sum, [, sec]) => sum + Number(sec), 0);
    // A freeze that lasts to the last frame has a start and no duration.
    const open = starts[durations.length]?.[1];
    if (open !== undefined && pictureSec !== null)
      total += Math.max(0, pictureSec - Number(open));
    return Number(total.toFixed(2));
  } catch {
    return null;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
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
  talkingWindows: readonly TalkingWindow[];
  clipCache: Map<string, HeyGenClip>;
  waitMs?: number;
  signal?: AbortSignal;
}): Promise<{ clips: Map<number, Buffer>; costUsd: number }> {
  const clips = new Map<number, Buffer>();
  const model = talkingVideoModel(DEFAULT_TALKING_VIDEO_MODEL_ID);
  const { windows } = planHeyGenClips(input);
  let costUsd = 0;
  let portraitUpload: Promise<string> | undefined;
  const details = new Map<number, string>();
  const waitUntil = Date.now() + (input.waitMs ?? HEYGEN_WAIT_MIN_MS);
  const warn = (beatIndex: number, reason: string, error?: unknown) =>
    emitCoreWarning(
      {
        operation: "cmo_short_video_audio.heygen_clip",
        beatIndex,
        reason,
        providerMessage: details
          .get(beatIndex)
          ?.replace(/https?:\/\/\S+/g, "[url]")
          .slice(0, 200),
      },
      {
        message: "Skipped failed Brand Cast HeyGen lip-sync clip for beat",
        why: "Audio slice, fal upload, or HeyGen render gave no clip",
        fix: "HeyGen clip omitted for this beat; short video harness will retry or replace the beat.",
      },
      error === undefined
        ? undefined
        : { failure: messageSafeErrorFields(error) },
    );
  await Promise.all(
    [...windows].map(async ([key, { beatIndices, safeStart, sliceDur }]) => {
      if (input.signal?.aborted) return;
      const primaryBeatIndex = beatIndices[0]!;
      const clipOrReason = async (
        reorder = false,
      ): Promise<Buffer | MissingClipReason> => {
        let clip = input.clipCache.get(key);
        const again = reorder || clip?.refused;
        if (!clip || again) {
          portraitUpload ??= uploadReference({
            bytes: input.portraitPng,
            contentType: "image/png",
            fileName: "brand-cast-portrait.png",
          });
          const imageUrl = await portraitUpload;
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
          if (input.signal?.aborted) return "aborted";
          const submitted = await submitToQueue({
            model: model.endpoint,
            input: buildTalkingVideoInput({ imageUrl, audioUrl }),
            webhookUrl: null,
          });
          if (submitted.kind === "rejected") return "rejected";
          clip = {
            requestId: submitted.kind === "queued" ? submitted.requestId : null,
            ...(again ? { reordered: true } : {}),
          };
          input.clipCache.set(key, clip);
        }
        if (!clip.requestId) return "uncertain";
        if (!clip.url) {
          const polled = await pollFalVideoQueueJob(
            model.endpoint,
            clip.requestId,
            input.signal,
            waitUntil - Date.now(),
          );
          if ("missing" in polled) {
            if (polled.detail) details.set(primaryBeatIndex, polled.detail);
            return polled.missing;
          }
          clip.url = polled.url;
          clip.costUsd = heyGenCostUsd(sliceDur);
          costUsd += clip.costUsd;
        }
        if (!clip.bytes) {
          const { bytes } = await downloadMedia(
            clip.url,
            60_000_000,
            "video/mp4",
          );
          if (!bytes.byteLength) return "empty";
          clip.bytes = Buffer.from(bytes);
          clip.seconds = await pictureSeconds(clip.bytes);
          // The slice carries 0.45 s more than the beat, so this clip ends early.
          if (clip.seconds !== null && clip.seconds < sliceDur - 0.45) {
            emitCoreWarning(
              {
                operation: "cmo_short_video_audio.heygen_clip_short",
                beatIndex: primaryBeatIndex,
                askedSeconds: Number(sliceDur.toFixed(2)),
                clipSeconds: clip.seconds,
              },
              {
                message: "HeyGen lip-sync clip is shorter than its beat",
                why: "HeyGen returned less picture than the audio slice it was given",
                fix: "The beat holds the clip's last frame so later beats stay with the voice.",
              },
            );
          }
          const still = await stillSeconds(clip.bytes, clip.seconds);
          if (still !== null && still >= FROZEN_CLIP_SEC) {
            details.set(primaryBeatIndex, `picture still for ${still}s`);
            clip.bytes = undefined;
            return "frozen";
          }
        }
        return clip.bytes;
      };
      try {
        let clip = await clipOrReason();
        // "failed" is a finished job without a video and "frozen" one whose
        // presenter never moves, so a new order cannot pay for a clip that
        // is still being made.
        if (
          (clip === "failed" || clip === "frozen") &&
          !input.clipCache.get(key)?.reordered &&
          !input.signal?.aborted
        ) {
          warn(primaryBeatIndex, `${clip}_once`);
          details.delete(primaryBeatIndex);
          clip = await clipOrReason(true);
        }
        if (typeof clip === "string") {
          warn(primaryBeatIndex, clip);
          return;
        }
        for (const beatIndex of beatIndices) clips.set(beatIndex, clip);
      } catch (error) {
        warn(primaryBeatIndex, "threw", error);
      }
    }),
  );
  return { clips, costUsd: Number(costUsd.toFixed(6)) };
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

async function lastBrandMusicSlot(projectId: string): Promise<number | null> {
  try {
    const bytes = await readStoredAssetBytes(
      brandMusicLastPath(projectId),
      200,
    );
    if (!bytes) return null;
    const slot: unknown = JSON.parse(Buffer.from(bytes).toString("utf8")).slot;
    return typeof slot === "number" ? slot : null;
  } catch {
    return null;
  }
}

/**
 * A reference gets its own original track, fitted to this edit at render time.
 * The music bed for a Project's next Reel. With the brand's voice it is one
 * of a few beds in the brand's mood, the one after the bed the last Reel
 * used, made on first use and kept in private Studio Blob storage. Without
 * it, or with `CMO_VIDEO_MUSIC` off, it is the one fixed bed every Project
 * used to share. Fails open to an older bed and then to `null`, so music
 * never delays or breaks a Reel.
 */
export async function ensureBrandMusicBedForProject(input: {
  projectId: string;
  signal?: AbortSignal;
  /** When the job ends; too close, nothing is bought. */
  deadlineMs?: number;
  ledger?: CreativeBudgetLedger;
  brand?: { voiceTone?: string | null };
  reference?: MusicReference;
}): Promise<Buffer | null> {
  if (input.signal?.aborted) return null;
  const token = readStudioBlobToken();
  if (!token) return null;
  const fixed = () =>
    ensureMusicBed(input, {
      token,
      pathname: brandMusicBedPath(input.projectId),
      music: buildTalkingVideoMusicInput(),
    });
  if (getEnv().CMO_VIDEO_MUSIC !== "on") return fixed();
  const mood = brandMusicMood(input.brand?.voiceTone);
  const plan = input.reference
    ? referenceMusicPlan(input.reference, mood)
    : null;
  if (plan) {
    if (plan.silent) return null;
    const original = await ensureMusicBed(input, {
      token,
      pathname: `projects/${input.projectId}/image-studio/brand-cast/music-ref-${plan.key}.wav`,
      music: { ...buildTalkingVideoMusicInput(), prompt: plan.prompt },
    });
    if (input.signal?.aborted) return null;
    const bed = original ?? (await storedBrandBed(input.projectId, mood));
    if (!bed || input.signal?.aborted) return null;
    if (
      input.deadlineMs !== undefined &&
      input.deadlineMs - Date.now() < MUSIC_FIT_BUDGET_MS
    )
      return bed;
    try {
      const fitted = await fitReferenceMusic(bed, plan, input.signal);
      return input.signal?.aborted ? null : fitted;
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cmo_short_video_audio.reference_mix",
          projectId: input.projectId,
        },
        {
          message: "Could not align the music to the reference cuts",
          why: "Measuring or mixing the music failed",
          fix: "Using the generated track as received.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      return input.signal?.aborted ? null : bed;
    }
  }
  if (!input.brand) return fixed();
  const slot = nextBrandMusicSlot(await lastBrandMusicSlot(input.projectId));
  const bed = await ensureMusicBed(input, {
    token,
    pathname: brandMusicBedV2Path(input.projectId, mood, slot),
    music: {
      ...buildTalkingVideoMusicInput(),
      prompt: brandMusicPrompt(mood, slot),
    },
  });
  if (bed) {
    await studioPut(
      brandMusicLastPath(input.projectId),
      Buffer.from(JSON.stringify({ slot })),
      {
        access: "private",
        token,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
        abortSignal: AbortSignal.timeout(10_000),
      },
    ).catch(() => undefined);
    return bed;
  }
  if (input.signal?.aborted) return null;
  return storedBrandBed(input.projectId, mood, slot);
}

async function storedBrandBed(
  projectId: string,
  mood: BrandMusicMood,
  slot?: number,
): Promise<Buffer | null> {
  // This bed could not be made: an earlier bed of the brand's, then the old shared one.
  for (let other = 0; other < BRAND_MUSIC_BED_COUNT; other += 1) {
    if (other === slot) continue;
    const kept = await readStoredAssetBytes(
      brandMusicBedV2Path(projectId, mood, other),
      MAX_BRAND_MUSIC_BYTES,
    ).catch(() => null);
    if (kept?.byteLength) return Buffer.from(kept);
  }
  const old = await readStoredAssetBytes(
    brandMusicBedPath(projectId),
    MAX_BRAND_MUSIC_BYTES,
  ).catch(() => null);
  return old?.byteLength ? Buffer.from(old) : null;
}

/** One stored music bed: read when it exists, else made, paid from the ledger and stored. */
async function ensureMusicBed(
  input: {
    projectId: string;
    signal?: AbortSignal;
    deadlineMs?: number;
    ledger?: CreativeBudgetLedger;
  },
  bed: { token: string; pathname: string; music: Record<string, unknown> },
): Promise<Buffer | null> {
  const { token, pathname } = bed;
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

  if (!getEnv().FAL_KEY || input.signal?.aborted) return null;

  const pending = inFlightMusicByPath.get(pathname);
  if (pending) return raceWithAbort(pending, input.signal);

  if (input.ledger && input.ledger.remainingUsd() < LYRIA_MUSIC_COST_USD) {
    return null;
  }
  if (
    input.deadlineMs !== undefined &&
    input.deadlineMs - Date.now() < MUSIC_PURCHASE_BUDGET_MS
  ) {
    return null;
  }
  const hold = input.ledger?.reserve(0, "ugc/music", LYRIA_MUSIC_COST_USD);
  const started = performance.now();
  const taskSignal = AbortSignal.timeout(LYRIA_MUSIC_TIMEOUT_MS);
  const task = (async (): Promise<Buffer | null> => {
    let costUsd = 0;
    try {
      const submitted = await submitToQueue({
        model: TALKING_VIDEO_MUSIC_ENDPOINT,
        input: bed.music,
        webhookUrl: null,
      });
      if (submitted.kind !== "queued") return null;
      const polled = await pollFalVideoQueueJob(
        TALKING_VIDEO_MUSIC_ENDPOINT,
        submitted.requestId,
        taskSignal,
        LYRIA_MUSIC_TIMEOUT_MS,
      );
      if ("missing" in polled) return null;
      // Record provider cost right after Lyria2 generation + download succeed so
      // a Blob cache write failure never drops provider spend accounting.
      costUsd = LYRIA_MUSIC_COST_USD;
      const { bytes, contentType } = await downloadMedia(
        polled.url,
        MAX_BRAND_MUSIC_BYTES,
        "audio/wav",
      );
      const buf = Buffer.from(bytes);
      if (buf.byteLength === 0) return null;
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
      if (hold) {
        input.ledger?.settleUsd(
          hold,
          costUsd,
          Math.round(performance.now() - started),
        );
      }
      inFlightMusicByPath.delete(pathname);
    }
  })();

  inFlightMusicByPath.set(pathname, task);
  const result = await task;
  return input.signal?.aborted ? null : result;
}
