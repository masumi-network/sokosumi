import { execFile } from "node:child_process";
import { mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES } from "@sokosumi/soko-bot";
import {
  REMAKE_FPS as fps,
  REFERENCE_INPUT,
} from "../lib/cmo-video-format/remake-cuts";

const run = promisify(execFile);

interface RemakeShot {
  frame: number;
  frames: number;
  file: string;
  sourceIn: number;
  speed: number;
  zoom: number;
  x: number;
  y: number;
}

interface RemakeEdit {
  shots: RemakeShot[];
  width: number;
  height: number;
  totalFrames: number;
  audio?: string;
  output: string;
}

const ffmpeg = (args: string[]) =>
  run(
    "ffmpeg",
    ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args],
    {
      timeout: 120_000,
    },
  );

function filters(shot: RemakeShot, { width, height }: RemakeEdit) {
  const aspect = width / height;
  const cropWidth = `trunc(iw*min(1,${aspect}/dar)/${shot.zoom}/2)*2`;
  const cropHeight = `trunc(ih*min(1,dar/${aspect})/${shot.zoom}/2)*2`;
  return [
    "settb=AVTB",
    `setpts=(PTS-STARTPTS)/${shot.speed}`,
    `fps=${fps}`,
    `crop='${cropWidth}':'${cropHeight}':(iw-ow)*${shot.x}:(ih-oh)*${shot.y}`,
    `scale=${width}:${height}:flags=lanczos`,
    "setsar=1",
    "format=yuv420p",
  ].join(",");
}

async function verifyEdit(file: string, input: RemakeEdit): Promise<void> {
  const { stdout } = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-threads",
      "1",
      "-select_streams",
      "v:0",
      "-show_frames",
      "-show_entries",
      "frame=key_frame,pts_time:stream=width,height,display_aspect_ratio",
      "-of",
      "json",
      file,
    ],
    { timeout: 120_000 },
  );
  const {
    frames,
    streams,
  }: {
    frames: { key_frame: number; pts_time: string }[];
    streams: { width: number; height: number; display_aspect_ratio: string }[];
  } = JSON.parse(stdout);
  const video = streams[0];
  if (
    video?.width !== input.width ||
    video.height !== input.height ||
    video.display_aspect_ratio !== "9:16"
  )
    throw new Error("The output must be 9:16.");
  if (frames.length !== input.totalFrames) {
    throw new Error(
      `Unexpected frame count. Expected ${input.totalFrames}, got ${frames.length}.`,
    );
  }
  const cuts = new Set(input.shots.map((shot) => shot.frame));
  for (const [i, frame] of frames.entries()) {
    if (Math.round(Number(frame.pts_time) * fps) !== i) {
      throw new Error(`Unexpected timestamp at frame ${i}.`);
    }
    if (Boolean(frame.key_frame) !== cuts.has(i)) {
      throw new Error(`Unexpected keyframe placement at frame ${i}.`);
    }
  }
  if (input.audio) {
    const audio = await run(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=duration",
        "-of",
        "csv=p=0",
        file,
      ],
      { timeout: 10_000 },
    );
    if (!(Number(audio.stdout) + 0.001 >= input.totalFrames / fps)) {
      throw new Error("Audio is too short for this edit.");
    }
  }
}

export async function renderRemake(input: RemakeEdit): Promise<void> {
  if (input.width * 16 !== input.height * 9)
    throw new Error("The edit must be 9:16.");
  const dir = await mkdtemp(join(dirname(input.output), ".remake-"));
  try {
    const files: string[] = [];
    for (const [index, shot] of input.shots.entries()) {
      const name = `${index}.mp4`;
      const { stdout } = await ffmpeg([
        "-progress",
        "pipe:1",
        "-filter_threads",
        "1",
        "-ss",
        String(shot.sourceIn),
        ...REFERENCE_INPUT,
        "-i",
        shot.file,
        "-map",
        "0:v:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-vf",
        filters(shot, input),
        "-frames:v",
        String(shot.frames),
        "-c:v",
        "libx264",
        "-threads",
        "2",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-bf",
        "0",
        "-sc_threshold",
        "0",
        "-g",
        String(shot.frames + 1),
        "-force_key_frames",
        "0",
        "-video_track_timescale",
        String(fps),
        join(dir, name),
      ]);
      const frames = Number(
        stdout
          .match(/^frame=\d+/gm)
          ?.at(-1)
          ?.slice(6),
      );
      if (frames !== shot.frames) {
        throw new Error(
          `Shot ${index + 1} is too short. Expected ${shot.frames} frames, got ${frames}.`,
        );
      }
      files.push(`file ${name}\nduration ${shot.frames / fps}\n`);
    }
    const list = join(dir, "shots.ffconcat");
    await writeFile(list, files.join(""));
    const result = join(dir, "result.mp4");
    await ffmpeg([
      "-f",
      "concat",
      "-safe",
      "1",
      "-i",
      list,
      ...(input.audio
        ? ["-protocol_whitelist", "file", "-i", input.audio]
        : []),
      "-map",
      "0:v:0",
      "-c:v",
      "copy",
      "-video_track_timescale",
      String(fps),
      ...(input.audio
        ? [
            "-map",
            "1:a:0",
            "-af",
            `atrim=duration=${input.totalFrames / fps}`,
            "-c:a",
            "aac",
            "-ar",
            "48000",
            "-b:a",
            "192k",
          ]
        : []),
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      "-movflags",
      "+faststart",
      result,
    ]);
    if ((await stat(result)).size > SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES)
      throw new Error(
        "The edit exceeds the 50 MB upload limit. Use a shorter section.",
      );
    await verifyEdit(result, input);
    await rename(result, input.output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
