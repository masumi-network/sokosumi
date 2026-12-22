import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { shotCues } from "../lib/cmo-video-format/placement";
import {
  PREVIEW_GRID,
  parseRemakeCuts,
  REFERENCE_INPUT,
  REMAKE_SIZE,
  type RemakeProbe,
  remakeProbeArgs,
} from "../lib/cmo-video-format/remake-cuts";
import {
  downloadReferenceVideo,
  MAX_REFERENCE_VIDEO_BYTES,
  parseXStatusLink,
} from "../lib/cmo-video-format/source";

const run = promisify(execFile);
const seconds = 120;

async function inspect(file: string, sha256: string) {
  const { stdout } = await run(
    "ffprobe",
    [
      "-v",
      "error",
      ...REFERENCE_INPUT,
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height:stream_side_data=rotation",
      "-of",
      "json",
      file,
    ],
    { timeout: 15000 },
  );
  const stream = JSON.parse(stdout).streams?.[0];
  const portraitTurn =
    Math.abs(stream?.side_data_list?.[0]?.rotation ?? 0) % 180 === 90;
  const ratio = portraitTurn
    ? stream.height / stream.width
    : stream?.width / stream?.height;
  if (!(ratio >= 0.25 && ratio <= 4))
    throw new Error("Invalid reference dimensions");
  const { stderr, stdout: pixels } = await run(
    "ffmpeg",
    [
      "-nostdin",
      "-nostats",
      "-v",
      "info",
      ...remakeProbeArgs(file, seconds, true),
    ],
    { encoding: "buffer", maxBuffer: 4 * 1024 * 1024, timeout: 90000 },
  );
  const probe = parseRemakeCuts(stderr, seconds);
  if (probe.cutFrames.length >= 120)
    throw new Error(
      "More than 120 shots. Choose a shorter reference or a single section.",
    );
  return {
    ...probe,
    ...REMAKE_SIZE,
    sha256,
    visuals: shotCues(probe, pixels),
  };
}

export async function inspectReference(input: string) {
  if (!parseXStatusLink(input)) {
    if (input.includes("://"))
      throw new Error(
        "Use an X post or an authorized local MP4. A TikTok preview is not footage.",
      );
    const file = resolve(input);
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_REFERENCE_VIDEO_BYTES)
      throw new Error("Use a local MP4 up to 50 MiB.");
    return inspect(
      file,
      createHash("sha256")
        .update(await readFile(file))
        .digest("hex"),
    );
  }
  const dir = await mkdtemp(join(tmpdir(), "cuso-reference-"));
  try {
    const file = join(dir, "input.mp4");
    const bytes = await downloadReferenceVideo(
      input,
      AbortSignal.timeout(70000),
    );
    await writeFile(file, bytes);
    return await inspect(
      file,
      createHash("sha256").update(bytes).digest("hex"),
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

export async function compareEdit(
  file: string,
  ref: RemakeProbe & {
    visuals: { frame: number; light: string; peakAt?: number }[];
  },
) {
  const { stdout } = await run(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      ...REFERENCE_INPUT,
      "-i",
      file,
      "-filter_threads",
      "1",
      "-vf",
      `scale=${PREVIEW_GRID}:${PREVIEW_GRID}:flags=area,format=gray`,
      "-frames:v",
      String(ref.totalFrames),
      "-an",
      "-f",
      "rawvideo",
      "-",
    ],
    { encoding: "buffer", timeout: 90000 },
  );
  const shots = shotCues(ref, stdout);
  const review = [];
  for (const [i, shot] of shots.entries()) {
    const expected = ref.visuals[i];
    if (!expected || expected.frame !== shot.frame)
      throw new Error("The reference cues no longer match the shots.");
    if (
      shot.light !== expected.light &&
      shot.light !== "mid" &&
      expected.light !== "mid"
    )
      review.push({
        shot: i + 1,
        reason: "light",
        expected: expected.light,
        actual: shot.light,
      });
    const length = (ref.cutFrames[i] ?? ref.totalFrames) - shot.frame;
    if (
      expected.peakAt !== undefined &&
      length >= 15 &&
      (shot.peakAt === undefined ||
        Math.abs(shot.peakAt - expected.peakAt) > Math.max(6, length * 0.2))
    )
      review.push({
        shot: i + 1,
        reason: "motion",
        expected: expected.peakAt,
        actual: shot.peakAt ?? null,
      });
  }
  return review;
}
