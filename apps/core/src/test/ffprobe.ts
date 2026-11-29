import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

/** Whether Core can run ffmpeg here: its pinned build on Linux x64, else FFMPEG_PATH. */
export const CAN_RUN_FFMPEG =
  (process.platform === "linux" && process.arch === "x64") ||
  Boolean(process.env.FFMPEG_PATH);

/** The ffprobe beside FFMPEG_PATH, when there is one. */
const FFPROBE = process.env.FFMPEG_PATH
  ? path.join(path.dirname(process.env.FFMPEG_PATH), "ffprobe")
  : null;

export const HAS_FFPROBE = Boolean(FFPROBE && existsSync(FFPROBE));

/** The first video stream of an mp4, as ffprobe reads it. */
export async function probeVideo(file: string): Promise<{
  codec_name: string;
  width: number;
  height: number;
  pix_fmt: string;
  nb_read_frames: string;
}> {
  const { stdout } = await promisify(execFile)(FFPROBE!, [
    ...["-v", "error", "-count_frames", "-select_streams", "v:0"],
    ...[
      "-show_entries",
      "stream=codec_name,width,height,pix_fmt,nb_read_frames",
    ],
    ...["-of", "json", file],
  ]);
  return (JSON.parse(stdout) as { streams: never[] }).streams[0]!;
}
