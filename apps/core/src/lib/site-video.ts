import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runFfmpeg } from "@/lib/ffmpeg";

/** The video files a site capture keeps, and each one's file extension. */
export const SITE_VIDEO_EXTENSIONS = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
} as const;
export type SiteVideoType = keyof typeof SITE_VIDEO_EXTENSIONS;
export type SiteVideoExtension = (typeof SITE_VIDEO_EXTENSIONS)[SiteVideoType];

/**
 * What the bytes are, read from their first bytes: an ISO media file names
 * its brand after `ftyp` at offset 4, a WebM starts with the EBML header.
 * Null for anything else, whatever its server called it.
 */
export function sniffSiteVideoType(bytes: Uint8Array): SiteVideoType | null {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp") {
    return head.toString("latin1", 8, 12) === "qt  "
      ? "video/quicktime"
      : "video/mp4";
  }
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) {
    return "video/webm";
  }
  return null;
}

export interface SiteVideoProbe {
  width: number;
  height: number;
  durationSeconds: number;
  hasAudio: boolean;
  /** A JPEG still a fifth of the way in, past a fade from black. */
  poster: Buffer;
  /** A second JPEG still, three fifths of the way in. */
  frame: Buffer | null;
}

/** Narrower or shorter clips are decorations, not a product demo. */
const MIN_WIDTH = 320;
const MIN_SECONDS = 1;
const STEP_TIMEOUT_MS = 20_000;
/** Frames a second counted to measure the clip. */
const COUNT_FPS = 2;
/** Seconds of a clip ffmpeg reads; a longer clip measures as this long. */
const MAX_PROBE_SECONDS = 180;
/**
 * The demuxer ffmpeg is told to use, so the file's own bytes never pick one:
 * a playlist or a script named `.mp4` fails to open instead of being run.
 */
const DEMUXERS = {
  mp4: "mov,mp4,m4a,3gp,3g2,mj2",
  mov: "mov,mp4,m4a,3gp,3g2,mj2",
  webm: "matroska,webm",
} as const satisfies Record<SiteVideoExtension, string>;

/** The file ffmpeg could not decode, or a clip too small or short to use. */
export class UnusableSiteVideoError extends Error {}

/**
 * Measures a downloaded video with ffmpeg and cuts two stills from it.
 * Throws `UnusableSiteVideoError` for a corrupt, tiny or sub-second clip, and
 * any other error when ffmpeg itself is not available or ran out of time, so
 * the caller can keep the video unmeasured.
 */
export async function probeSiteVideo(
  bytes: Buffer,
  extension: SiteVideoExtension,
): Promise<SiteVideoProbe> {
  const { default: sharp } = await import("sharp");
  const cwd = await mkdtemp(path.join(tmpdir(), "site-video-"));
  const source = `source.${extension}`;
  const input = [
    ...["-xerror", "-protocol_whitelist", "file"],
    ...["-t", String(MAX_PROBE_SECONDS), "-f", DEMUXERS[extension]],
    ...["-i", source],
  ];
  const run = (args: string[]) =>
    runFfmpeg(args, { cwd, timeoutMs: STEP_TIMEOUT_MS }).catch(
      (error: unknown) => {
        // An exit code is ffmpeg's verdict on the file; anything else (no
        // binary, a timeout's signal) says nothing about it.
        throw error instanceof Error &&
          /^ffmpeg exited with \d/.test(error.message)
          ? new UnusableSiteVideoError("ffmpeg could not decode the video")
          : error;
      },
    );
  const still = async (name: string, seconds: number) => {
    await run([
      "-ss",
      seconds.toFixed(2),
      ...input,
      ...["-map", "0:v:0", "-frames:v", "1", "-q:v", "2", name],
    ]);
    return readFile(path.join(cwd, name));
  };
  try {
    await writeFile(path.join(cwd, source), bytes);
    await run([
      ...input,
      ...["-map", "0:v:0", "-vf", `fps=${COUNT_FPS},scale=2:2,format=gray`],
      ...["-f", "rawvideo", "count.gray"],
    ]);
    const durationSeconds =
      (await readFile(path.join(cwd, "count.gray"))).length / (4 * COUNT_FPS);
    if (durationSeconds < MIN_SECONDS)
      throw new UnusableSiteVideoError("The video is under a second long");
    const poster = await still("poster.jpg", durationSeconds * 0.2);
    const { width = 0, height = 0 } = await sharp(poster).metadata();
    if (width < MIN_WIDTH)
      throw new UnusableSiteVideoError("The video is too small to use");
    const frame = await still("frame.jpg", durationSeconds * 0.6).catch(
      () => null,
    );
    const hasAudio = await runFfmpeg(
      [...input, "-map", "0:a:0", "-t", "1", "-f", "null", "-"],
      { cwd, timeoutMs: STEP_TIMEOUT_MS },
    ).then(
      () => true,
      () => false,
    );
    return { width, height, durationSeconds, hasAudio, poster, frame };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
