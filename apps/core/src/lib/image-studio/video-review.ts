import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { VideoShape } from "@sokosumi/utils";
import { CAPTION_FONT_FAMILY, captionFontsDir, runFfmpeg } from "@/lib/ffmpeg";
import { VIDEO_LAYOUTS } from "./video-layout";

const GRAY_PIXELS = 64 * 36;

export async function verifyVideoMaster(
  file: string,
  seconds: number,
  fps: number,
): Promise<void> {
  await decodeMaster(file, seconds, fps, []);
}

async function decodeMaster(
  file: string,
  seconds: number,
  fps: number,
  samples: string[],
): Promise<Buffer> {
  const cwd = path.dirname(file);
  await runFfmpeg(
    [
      "-xerror",
      "-protocol_whitelist",
      "file",
      "-i",
      path.resolve(file),
      "-map",
      "0:v:0",
      "-vf",
      "scale=64:36,format=gray",
      "-fps_mode",
      "passthrough",
      "-f",
      "rawvideo",
      "review.gray",
      "-map",
      "0:a:0",
      "-af",
      "aresample=8000",
      "-ac",
      "1",
      "-f",
      "s16le",
      "review.pcm",
      ...samples,
    ],
    { cwd, timeoutMs: 40000 },
  );
  const audio = await readFile(path.join(cwd, "review.pcm"));
  const picture = await readFile(path.join(cwd, "review.gray"));
  const videoSeconds = picture.length / (GRAY_PIXELS * fps);
  const audioSeconds = audio.length / 16000;
  if (
    Math.abs(videoSeconds - seconds) > 0.1 ||
    Math.abs(videoSeconds - audioSeconds) > 0.1
  )
    throw new Error("Incomplete edit or audio out of sync");
  let peak = 0;
  for (let i = 0; i < audio.length; i += 2)
    peak = Math.max(peak, Math.abs(audio.readInt16LE(i)));
  if (peak < 100) throw new Error("Silent video master");
  return picture;
}

export interface ReviewBeat {
  start: number;
  end: number;
  motion: boolean;
  checkPicture?: boolean;
  samples: number[];
}

const SHEET_TILES = 12;
export const MAX_REVIEW_SAMPLES = SHEET_TILES * 8;
const TILE_WIDTH = { "9:16": 270, "4:5": 320, "1:1": 360, "16:9": 480 };
const LABEL_HEIGHT = 32;
const TILE_GUTTER = 4;

function frameDefects(
  gray: Buffer,
  beats: readonly ReviewBeat[],
  fps: number,
  aspect: VideoShape,
): { beat: number; reason: string }[] {
  const { frame, safe, text } = VIDEO_LAYOUTS[aspect];
  // Word highlights keep changing even when the footage behind them has stalled.
  const above =
    Math.floor(((safe.bottom - 3 * text.caption) * 36) / frame.height) * 64;
  const subjectTop =
    Math.ceil(((safe.top + 3 * text.hook) * 36) / frame.height) * 64;
  const subjectLeft = Math.ceil((safe.left * 64) / frame.width) + 2;
  const subjectRight = Math.floor((safe.right * 64) / frame.width) - 2;
  const below = Math.ceil((safe.bottom * 36) / frame.height) * 64;
  const defects: { beat: number; reason: string }[] = [];
  let first = 0;
  for (const [index, beat] of beats.entries()) {
    const end =
      index === beats.length - 1
        ? gray.length / GRAY_PIXELS
        : Math.round(beat.end * fps);
    let anchor = first;
    let uniform = 0;
    const freezeFrames = Math.max(fps / 2, Math.min(fps, end - first));
    for (let n = first; n < end; n++) {
      let min = 255;
      let max = 0;
      let change = 0;
      let horizontalDetail = false;
      let verticalDetail = false;
      for (let i = 0; i < GRAY_PIXELS; i++) {
        const pixel = gray[n * GRAY_PIXELS + i]!;
        min = Math.min(min, pixel);
        max = Math.max(max, pixel);
        if (
          beat.checkPicture &&
          i >= subjectTop &&
          i < above &&
          i % 64 >= subjectLeft &&
          i % 64 < subjectRight
        ) {
          // A crop showing just a margin and a flat panel still has contrast in one direction.
          const offset = n * GRAY_PIXELS + i;
          if (i % 64 > subjectLeft && Math.abs(pixel - gray[offset - 1]!) >= 6)
            horizontalDetail = true;
          if (i >= subjectTop + 64 && Math.abs(pixel - gray[offset - 64]!) >= 6)
            verticalDetail = true;
        }
        if (beat.motion && (i < above || i >= below))
          change += Math.max(
            0,
            Math.abs(pixel - gray[anchor * GRAY_PIXELS + i]!) - 2,
          );
      }
      uniform =
        beat.checkPicture && !(horizontalDetail && verticalDetail)
          ? uniform + 1
          : 0;
      if (uniform >= fps * 0.75) {
        defects.push({ beat: index + 1, reason: "empty picture behind text" });
        break;
      }
      if (max < 8 || min > 247) {
        defects.push({ beat: index + 1, reason: "blank frames" });
        break;
      }
      if (change > 0.3 * (GRAY_PIXELS - below + above)) anchor = n;
      if (beat.motion && n - anchor + 1 >= freezeFrames) {
        defects.push({ beat: index + 1, reason: "frozen action" });
        break;
      }
    }
    first = end;
  }
  return defects;
}

export function reviewFrameIndex(
  time: number,
  start: number,
  end: number,
  fps: number,
): number {
  return Math.max(
    Math.round(start * fps),
    Math.min(Math.round(end * fps) - 1, Math.round(time * fps)),
  );
}

/** Samples on the final edit clock, after cuts, cards and captions are burned in. */
export async function inspectVideoMaster(
  file: string,
  seconds: number,
  fps: number,
  aspect: VideoShape,
  beats: readonly ReviewBeat[],
): Promise<{ sheets: Buffer[]; defects: { beat: number; reason: string }[] }> {
  const tiles: { frame: number; label: string }[] = [];
  let at = 0;
  for (const [i, beat] of beats.entries()) {
    const first = Math.round(beat.start * fps);
    const end = Math.round(beat.end * fps);
    if (
      Math.abs(beat.start - at) > 0.001 ||
      end <= first ||
      !beat.samples.length ||
      tiles.length + beat.samples.length > MAX_REVIEW_SAMPLES
    )
      throw new Error("Incomplete or excessive review samples");
    for (const [j, time] of beat.samples.entries()) {
      if (!(time >= beat.start && time < beat.end))
        throw new Error("Out-of-beat review samples");
      const frame = reviewFrameIndex(time, beat.start, beat.end, fps);
      tiles.push({
        frame,
        label: `B${i + 1}.${j + 1}   ${(frame / fps).toFixed(2)}s`,
      });
    }
    at = beat.end;
  }
  if (!tiles.length || Math.abs(at - seconds) > 0.001)
    throw new Error("Missing review samples");
  const frames = [...new Set(tiles.map((tile) => tile.frame))].sort(
    (a, b) => a - b,
  );
  const select = frames.map((frame) => `eq(n,${frame})`).join("+");
  const width = TILE_WIDTH[aspect];
  const layout = VIDEO_LAYOUTS[aspect].frame;
  const height = (width * layout.height) / layout.width;
  const gray = await decodeMaster(file, seconds, fps, [
    "-map",
    "0:v:0",
    "-vf",
    `select='${select}',scale=${width}:-2,format=rgb24`,
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    "review.rgb",
  ]);
  const rgb = await readFile(path.join(path.dirname(file), "review.rgb"));
  const bytes = width * height * 3;
  if (rgb.length !== frames.length * bytes)
    throw new Error("Missing rendered frames or wrong aspect ratio");

  const { ensureBundledFontconfig } = await import("@/lib/fontconfig");
  ensureBundledFontconfig();
  const { default: sharp } = await import("sharp");
  const fontfile = path.join(await captionFontsDir(), "Montserrat-Black.ttf");
  const sheets: Buffer[] = [];
  for (let start = 0; start < tiles.length; start += SHEET_TILES) {
    const page = tiles.slice(start, start + SHEET_TILES);
    const columns = Math.min(width > height ? 3 : 4, page.length);
    const overlays = page.flatMap(({ frame, label }, i) => {
      const left = (i % columns) * (width + 2 * TILE_GUTTER) + TILE_GUTTER;
      const top = Math.floor(i / columns) * (height + LABEL_HEIGHT);
      const offset = frames.indexOf(frame) * bytes;
      return [
        {
          top: top + LABEL_HEIGHT,
          left,
          input: rgb.subarray(offset, offset + bytes),
          raw: { width, height, channels: 3 as const },
        },
        {
          top: top + 6,
          left: left + 8,
          input: {
            text: {
              text: label,
              font: `${CAPTION_FONT_FAMILY} 20`,
              fontfile,
              rgba: true,
            },
          },
        },
      ];
    });
    sheets.push(
      await sharp({
        create: {
          width: columns * (width + 2 * TILE_GUTTER),
          height: Math.ceil(page.length / columns) * (height + LABEL_HEIGHT),
          channels: 3,
          background: "white",
        },
      })
        .composite(overlays)
        .jpeg({ quality: 88 })
        .toBuffer(),
    );
  }
  return { sheets, defects: frameDefects(gray, beats, fps, aspect) };
}

export async function matchesProviderAspect(
  reference: Uint8Array,
  aspect: VideoShape,
): Promise<boolean> {
  const { default: sharp } = await import("sharp");
  const { width, height } = await sharp(reference).metadata();
  const frame = VIDEO_LAYOUTS[aspect].frame;
  return Math.abs(width / height - frame.width / frame.height) <= 0.06;
}

export async function inspectTake(bytes: Uint8Array, aspect: "9:16" | "16:9") {
  const cwd = await mkdtemp(path.join(tmpdir(), "commercial-review-"));
  try {
    await writeFile(path.join(cwd, "take.mp4"), bytes);
    await runFfmpeg(
      [
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-i",
        "take.mp4",
        "-an",
        "-vf",
        "fps=24,scale=64:36,format=gray",
        "-frames:v",
        "120",
        "-f",
        "rawvideo",
        "frames.gray",
        "-vf",
        "fps=2,tpad=stop_mode=clone:stop=1,scale=320:-2,tile=5x2",
        "-frames:v",
        "1",
        "sheet.jpg",
        "-vf",
        "fps=24,select=eq(n\\,36)",
        "-frames:v",
        "1",
        "reference.png",
      ],
      { cwd, timeoutMs: 25000 },
    );
    const data = await readFile(path.join(cwd, "frames.gray"));
    const size = 64 * 36;
    // Commercial edits read at most 114 frames (4.75s) from a 5s take; allow
    // minor MP4 container rounding (114-120 frames) rather than failing 4.95s takes.
    if (data.length < 114 * size || data.length % size !== 0)
      return { defect: "short take" } as const;
    let moving = 0;
    let dark = 0;
    let still = 0;
    let anchor = 0;
    for (let start = 0; start < data.length; start += size) {
      let change = 0;
      let light = 0;
      for (let i = 0; i < size; i++) {
        const pixel = data[start + i]!;
        light += pixel;
        if (start > anchor) {
          // Compare against the last anchor frame (as frameDefects does) so
          // smooth live-action motion accumulates instead of failing a tight
          // 41ms frame-to-frame threshold on a 64x36 downscale.
          change += Math.max(0, Math.abs(pixel - data[anchor + i]!) - 2);
        }
      }
      if ((light < size * 6 || light > size * 249) && ++dark > 5)
        return { defect: "blank frames" } as const;
      if (change > size * 0.15) {
        moving++;
        anchor = start;
        still = 0;
      } else if (++still > 60) {
        return { defect: "frozen action" } as const;
      }
    }
    if (moving < 2) return { defect: "frozen action" } as const;
    const reference = await readFile(path.join(cwd, "reference.png"));
    if (!(await matchesProviderAspect(reference, aspect)))
      return { defect: "wrong aspect ratio" } as const;
    return {
      reference,
      sheet: await readFile(path.join(cwd, "sheet.jpg")),
      moving,
      dark,
    };
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}
