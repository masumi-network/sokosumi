import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { emitCoreWarning } from "@/lib/evlog";
import { runFfmpeg } from "@/lib/ffmpeg";
import { readStudioBlobToken } from "@/lib/image-studio/blob-store";
import { withJobTempDir } from "@/lib/temp-space";
import { readDirection, referenceTimings } from "./direction";
import {
  loadExamples,
  MAX_FRAME_BYTES,
  MAX_STORED_EXAMPLES_BYTES,
} from "./examples";
import { probeVideo, referenceSha256, saveReference } from "./probe";
import { REFERENCE_INPUT } from "./remake-cuts";
import { downloadReferenceVideo, ReferenceVideoError } from "./source";

export interface ReferenceMaterial {
  frames: Buffer[][];
  mp4: Buffer;
  clips: Buffer[];
}

interface MaterialInput {
  sourceUrl: string;
  card: unknown;
  cutTimes: number[];
  sampleCutTimes?: number[];
  durationSec: number;
  signal: AbortSignal;
}

const MIB = 1024 * 1024;
const MAX_EXAMPLES_BYTES = 24 * MIB;
const EXTRACTION_TIMEOUT_MS = 60_000;

function mismatch(): never {
  throw new ReferenceVideoError(
    "The reference no longer matches the analyzed video.",
  );
}

function digestForSelection({ card, cutTimes, durationSec }: MaterialInput) {
  if (
    !card ||
    typeof card !== "object" ||
    !("durationSec" in card) ||
    typeof card.durationSec !== "number" ||
    !Number.isFinite(card.durationSec)
  )
    mismatch();
  if (!("referenceSha256" in card) && !("direction" in card)) {
    if (Math.abs(card.durationSec - durationSec) > 0.1) mismatch();
    return null;
  }
  const direction = readDirection(card);
  if (
    !direction ||
    card.durationSec !== durationSec ||
    !("referenceSha256" in card) ||
    typeof card.referenceSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(card.referenceSha256) ||
    direction.shots.length !== cutTimes.length + 1 ||
    direction.shots.some(
      (shot, i) => i > 0 && shot.startSec !== cutTimes[i - 1],
    )
  )
    mismatch();
  return card.referenceSha256;
}

function shotArgs(
  file: string,
  index: number,
  startSec: number,
  durationSec: number,
  output: "both" | "stills" | "motion",
) {
  // The cut detector rounds to hundredths. Keep the first frame of a cut
  // rounded up and exclude the first frame belonging to the following shot.
  const seek = Math.max(0, startSec - 0.005);
  const length = startSec + durationSec - 0.005 - seek;
  const middle = durationSec / 2;
  const last = durationSec * 0.9;
  const frames = Math.max(48, Math.min(96, Math.round(durationSec * 24)));
  const filters = [
    "[0:v:0]setpts=PTS-STARTPTS,scale=w='2*ceil(360*sqrt(clip(dar,0.25,4)))':h='2*ceil(360/sqrt(clip(dar,0.25,4)))',setsar=1" +
      (output === "both"
        ? ",split[scene][examples]"
        : output === "stills"
          ? "[examples]"
          : "[scene]"),
  ];
  const outputs: string[] = [];
  if (output !== "motion") {
    filters.push(
      `[examples]select='isnan(prev_selected_t)+gte(t,${middle})*lt(prev_selected_t,${middle})+gte(t,${last})*lt(prev_selected_t,${last})'[stills]`,
    );
    outputs.push(
      "-map",
      "[stills]",
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      "-frames:v",
      "3",
      "-fps_mode",
      "passthrough",
      "-q:v",
      "3",
      `${index}-%d.jpg`,
    );
  }
  if (output !== "stills") {
    filters.push(
      `[scene]setpts=PTS*${Math.min(1, 4 / durationSec)},fps=24:eof_action=pass,tpad=stop_mode=clone:stop_duration=2[clip]`,
    );
    outputs.push(
      "-map",
      "[clip]",
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      "-frames:v",
      String(frames),
      "-c:v",
      "libx264",
      "-threads",
      "2",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-maxrate",
      "1600k",
      "-bufsize",
      "1600k",
      "-movflags",
      "+faststart",
      `${index}.mp4`,
    );
  }
  return [
    ...REFERENCE_INPUT,
    "-ss",
    String(seek),
    "-t",
    String(length),
    "-i",
    file,
    "-filter_complex_threads",
    "1",
    "-filter_complex",
    filters.join(";"),
    ...outputs,
  ];
}

function exampleReader(cwd: string, budget: number, signal: AbortSignal) {
  async function example(name: string, limit: number) {
    const path = join(cwd, name);
    const info = await stat(path, { throwIfNoEntry: false });
    if (!info) return null;
    if (!info.size || info.size > Math.min(limit, budget))
      throw new ReferenceVideoError(
        "The reference examples exceed the size limit.",
      );
    budget -= info.size;
    return readFile(path, { signal });
  }
  return {
    clip: (index: number) => example(`${index}.mp4`, 2 * MIB),
    async frames(index: number) {
      const stills: Buffer[] = [];
      for (let frame = 1; frame <= 3; frame++) {
        const jpeg = await example(`${index}-${frame}.jpg`, MAX_FRAME_BYTES);
        if (!jpeg) break;
        stills.push(jpeg);
      }
      if (!stills.length)
        throw new ReferenceVideoError("A reference shot has no usable frames.");
      return stills;
    },
  };
}

export async function collectExamples(
  file: string,
  cwd: string,
  timings: ReturnType<typeof referenceTimings>,
): Promise<Buffer[][] | undefined> {
  if (!readStudioBlobToken()) return;
  const frames: Buffer[][] = [];
  const signal = AbortSignal.timeout(EXTRACTION_TIMEOUT_MS);
  const reader = exampleReader(cwd, MAX_STORED_EXAMPLES_BYTES, signal);
  try {
    for (const [i, shot] of timings.entries()) {
      signal.throwIfAborted();
      await runFfmpeg(
        shotArgs(file, i, shot.startSec, shot.durationSec, "stills"),
        { cwd, timeoutMs: 15_000 },
      );
      frames.push(await reader.frames(i));
    }
    return frames;
  } catch {
    emitCoreWarning(
      { operation: "cmo_video_examples.capture" },
      {
        message: "Could not capture video format examples",
        why: "The JPEG extraction failed or exceeded its time or size limit.",
        fix: "The verified reference will be sampled on demand.",
      },
    );
    return;
  }
}

export async function loadReferenceMaterial(
  input: MaterialInput,
): Promise<ReferenceMaterial> {
  const { signal, durationSec, cutTimes } = input;
  signal.throwIfAborted();
  const original = referenceTimings(cutTimes, durationSec);
  const sameCuts =
    !input.sampleCutTimes ||
    (input.sampleCutTimes.length === cutTimes.length &&
      input.sampleCutTimes.every((t, i) => t === cutTimes[i]));
  const timings = sameCuts
    ? original
    : referenceTimings(input.sampleCutTimes!, durationSec);
  const digest = digestForSelection(input);
  const mp4 = await downloadReferenceVideo(input.sourceUrl, signal);
  signal.throwIfAborted();
  if (digest && referenceSha256(mp4) !== digest) mismatch();
  const cached =
    digest && sameCuts
      ? await loadExamples(input.card, digest, timings.length, signal)
      : null;

  return withJobTempDir("cmo-reference", async (cwd) => {
    const file = await saveReference(mp4, cwd);
    const deadline = Date.now() + EXTRACTION_TIMEOUT_MS;
    function remaining() {
      signal.throwIfAborted();
      const ms = deadline - Date.now();
      if (ms <= 0)
        throw new ReferenceVideoError("Reference extraction timed out.");
      return ms;
    }

    // Older format cards predate content hashes. Re-check the measured edit.
    if (!digest) {
      const probe = await probeVideo(file, cwd, remaining());
      if (
        probe.durationSec !== durationSec ||
        probe.cutTimes.length !== cutTimes.length ||
        probe.cutTimes.some((cut, i) => cut !== cutTimes[i])
      )
        mismatch();
    }

    const used = cached
      ? cached.flat().reduce((sum, b) => sum + b.length, 0)
      : 0;
    const reader = exampleReader(cwd, MAX_EXAMPLES_BYTES - used, signal);
    const frames: Buffer[][] = [];
    const clips: Buffer[] = [];
    for (const [i, shot] of timings.entries()) {
      await runFfmpeg(
        shotArgs(
          file,
          i,
          shot.startSec,
          shot.durationSec,
          cached ? "motion" : "both",
        ),
        {
          cwd,
          timeoutMs: Math.min(15_000, remaining()),
        },
      );
      signal.throwIfAborted();
      const clip = await reader.clip(i);
      if (!clip)
        throw new ReferenceVideoError("A reference shot has no usable frames.");
      clips.push(clip);
      frames.push(cached ? cached[i]! : await reader.frames(i));
    }
    return { frames, clips, mp4 };
  });
}
