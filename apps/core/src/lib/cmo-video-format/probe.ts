import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readFfmpegLog } from "@/lib/ffmpeg";
import { MIN_FREE_TEMP_BYTES, requireTempSpace } from "@/lib/temp-space";
import { MAX_REFERENCE_SECONDS, MAX_REFERENCE_SHOTS } from "./direction";
import { MAX_PIXELS, REFERENCE_INPUT } from "./remake-cuts";
import { MAX_REFERENCE_VIDEO_BYTES } from "./source";

const PROBE_TIMEOUT_MS = 90_000;
/** The lab's threshold: low enough to catch fast typographic cuts. */
const SCENE_THRESHOLD = 0.08;
const ASPECT_TOLERANCE = 0.03;
const NAMED_ASPECTS: readonly [string, number][] = [
  ["16:9", 16 / 9],
  ["9:16", 9 / 16],
  ["1:1", 1],
  ["4:5", 4 / 5],
  ["4:3", 4 / 3],
  ["3:4", 3 / 4],
];

export interface VideoProbe {
  durationSec: number;
  width: number;
  height: number;
  /** Representative hard cuts, ascending and rounded to hundredths. */
  cutTimes: number[];
}

function representativeCuts(log: string, durationSec: number): number[] {
  const cuts = new Map<number, number>();
  let previousTime = -1;
  let previousScore = 0;
  for (const match of log.matchAll(
    /pts_time:([0-9.]+)(?:[^\n]*\n[^\n]*?lavfi\.scene_score=([0-9.]+))?/g,
  )) {
    const time = Number(match[1]);
    const score = Number(match[2]);
    const echo =
      time - previousTime <= 0.05 &&
      previousScore >= 0.3 &&
      score < previousScore / 3;
    previousTime = time;
    previousScore = score;
    const cut = Math.round(time * 100) / 100;
    if (!echo && cut > 0 && cut < durationSec)
      cuts.set(cut, Number.isFinite(score) ? score : 0);
  }
  if (cuts.size < MAX_REFERENCE_SHOTS)
    return [...cuts.keys()].sort((a, b) => a - b);

  // Give each part of the edit a slot. Strong changes can outweigh a smaller
  // distance to the slot centre. Empty slots add no invented cuts.
  const slots = new Map<number, { cut: number; weight: number }>();
  for (const [cut, score] of cuts) {
    const position = (cut * MAX_REFERENCE_SHOTS) / durationSec;
    const slot = Math.max(
      1,
      Math.min(MAX_REFERENCE_SHOTS - 1, Math.round(position)),
    );
    const weight = score - Math.abs(position - slot);
    const current = slots.get(slot);
    if (!current || weight > current.weight) slots.set(slot, { cut, weight });
  }
  return [...slots.values()].map(({ cut }) => cut).sort((a, b) => a - b);
}

/** Reads duration, frame size and hard cuts from ffmpeg's `info` log. */
export function parseProbeLog(log: string): VideoProbe {
  const duration = log.match(/Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!duration) throw new Error("ffmpeg did not report a duration");
  const durationSec =
    Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]);
  const size = log.match(/Stream #[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/);
  if (!size) throw new Error("ffmpeg did not report a video stream");
  const rotated = /rotation of -?(90|270)(\.0+)? degrees/.test(log);
  const [width, height] = rotated
    ? [Number(size[2]), Number(size[1])]
    : [Number(size[1]), Number(size[2])];
  return {
    durationSec: Math.round(durationSec * 100) / 100,
    width,
    height,
    cutTimes: representativeCuts(log, durationSec),
  };
}

export function aspectRatioOf(width: number, height: number): string {
  const ratio = width / height;
  const named = NAMED_ASPECTS.find(
    ([, value]) => Math.abs(ratio - value) / value <= ASPECT_TOLERANCE,
  );
  if (named) return named[0];
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  return `${width / divisor}:${height / divisor}`;
}

export function referenceSha256(mp4: Buffer): string {
  return createHash("sha256").update(mp4).digest("hex");
}

export async function saveReference(mp4: Buffer, cwd: string) {
  if (!mp4.length || mp4.length > MAX_REFERENCE_VIDEO_BYTES)
    throw new Error("The reference must be an MP4 of at most 50 MB.");
  await requireTempSpace(mp4.length + MIN_FREE_TEMP_BYTES, cwd);
  const file = join(cwd, "reference.mp4");
  await writeFile(file, mp4, { mode: 0o600 });
  return file;
}

export async function probeVideo(
  file: string,
  cwd: string,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<VideoProbe> {
  const log = await readFfmpegLog(
    [
      "-hide_banner",
      ...REFERENCE_INPUT,
      "-t",
      String(MAX_REFERENCE_SECONDS),
      "-i",
      file,
      "-map",
      "0:v:0",
      "-vf",
      // Log one scene score per distinct centisecond through the whole film.
      `select='gt(scene,${SCENE_THRESHOLD})*(isnan(prev_selected_t)+gt(floor(t*100+0.5),floor(prev_selected_t*100+0.5)))',metadata=print:key=lavfi.scene_score`,
      "-fps_mode",
      "passthrough",
      "-an",
      "-f",
      "null",
      "-",
    ],
    { cwd, timeoutMs: Math.min(timeoutMs, PROBE_TIMEOUT_MS) },
  );
  const probe = parseProbeLog(log);
  if (
    probe.width * probe.height > MAX_PIXELS ||
    Math.max(probe.width / probe.height, probe.height / probe.width) > 4
  )
    throw new Error("The reference resolution or aspect ratio is unsupported.");
  return probe;
}
