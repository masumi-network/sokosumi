import { readFfmpegLog } from "@/lib/ffmpeg";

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
  /** Seconds of each hard cut, ascending, rounded to hundredths. */
  cutTimes: number[];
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
  const cutTimes = [
    ...new Set(
      [...log.matchAll(/pts_time:([0-9.]+)/g)]
        .map((match) => Math.round(Number(match[1]) * 100) / 100)
        .filter((time) => time > 0 && time < durationSec),
    ),
  ].sort((a, b) => a - b);
  return {
    durationSec: Math.round(durationSec * 100) / 100,
    width,
    height,
    cutTimes,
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

export async function probeVideo(
  file: string,
  cwd: string,
): Promise<VideoProbe> {
  const log = await readFfmpegLog(
    [
      "-hide_banner",
      "-i",
      file,
      "-vf",
      `select='gt(scene,${SCENE_THRESHOLD})',metadata=print`,
      "-an",
      "-f",
      "null",
      "-",
    ],
    { cwd, timeoutMs: PROBE_TIMEOUT_MS },
  );
  return parseProbeLog(log);
}
