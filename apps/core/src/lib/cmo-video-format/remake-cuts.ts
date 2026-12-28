export const MAX_PIXELS = 4096 * 2160;
// Accept only a local MP4, with no external tracks or playlist protocols.
export const REFERENCE_INPUT = [
  "-protocol_whitelist",
  "file",
  "-f",
  "mov",
  "-enable_drefs",
  "0",
  "-max_pixels",
  String(MAX_PIXELS),
  "-threads",
  "2",
];

export const REMAKE_FPS = 30;
export const REMAKE_SIZE = { width: 720, height: 1280 } as const;
const MIN_FRAME_CHANGE = 4;
const MOTION_MULTIPLIER = 2.5;

export interface RemakeProbe {
  fps: typeof REMAKE_FPS;
  totalFrames: number;
  /** Zero-based first frame of each new shot. Excludes the initial frame. */
  cutFrames: number[];
}

function frameCuts(changes: number[]): number[] {
  const cuts: number[] = [];
  for (let i = 1; i < changes.length; i++) {
    const delta = changes[i]!;
    if (delta < MIN_FRAME_CHANGE) continue;
    // The median ignores a repeated frame or the other side of a one-frame insert.
    const neighbors = [i - 2, i - 1, i + 1, i + 2]
      .filter((j) => j > 0 && j < changes.length)
      .map((j) => changes[j]!)
      .sort((a, b) => a - b);
    const motion =
      neighbors.length === 4
        ? (neighbors[1]! + neighbors[2]!) / 2
        : (neighbors.at(-1) ?? 0);
    if (delta >= MOTION_MULTIPLIER * motion) cuts.push(i);
  }
  return cuts;
}

function frameLimit(seconds: number): number {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 120)
    throw new Error("Invalid remake scan duration.");
  return seconds * REMAKE_FPS;
}

export const PREVIEW_GRID = 12;

export function remakeProbeArgs(
  file: string,
  maxSeconds = 60,
  grid = false,
): string[] {
  return [
    "-hide_banner",
    ...REFERENCE_INPUT,
    "-t",
    String(maxSeconds + 1),
    "-i",
    file,
    "-map",
    "0:v:0",
    "-filter_threads",
    "1",
    "-vf",
    [
      `fps=${REMAKE_FPS}`,
      "scale=90:160:flags=area",
      "format=yuv420p",
      "signalstats",
      "metadata=print:key=lavfi.signalstats.YDIF",
      "metadata=print:key=lavfi.signalstats.UDIF",
      "metadata=print:key=lavfi.signalstats.VDIF",
      ...(grid
        ? [`scale=${PREVIEW_GRID}:${PREVIEW_GRID}:flags=area`, "format=gray"]
        : []),
    ].join(","),
    "-frames:v",
    String(frameLimit(maxSeconds) + 1),
    "-fps_mode",
    "passthrough",
    "-an",
    "-f",
    grid ? "rawvideo" : "null",
    "-",
  ];
}

export function parseRemakeCuts(
  stderr: Uint8Array | string,
  maxSeconds = 60,
): RemakeProbe {
  const limit = frameLimit(maxSeconds);
  const log =
    typeof stderr === "string" ? stderr : new TextDecoder().decode(stderr);
  const changes: number[] = [];
  let difference = 0;
  let channel = 0;
  const statistic =
    /^\[Parsed_metadata_[^\n\]]+\] frame:(\d+)[^\n]*\n\[Parsed_metadata_[^\n\]]+\] lavfi\.signalstats\.([YUV])DIF=(\S+)/gm;
  for (const [, frame, plane, value] of log.matchAll(statistic)) {
    const delta = Number(value);
    if (
      Number(frame) !== changes.length ||
      plane !== "YUV"[channel] ||
      !(delta >= 0 && delta <= 255)
    )
      throw new Error("Invalid reference frame data.");
    // In YUV 4:2:0 each chroma plane has a quarter of the luma samples.
    difference += plane === "Y" ? delta : delta / 4;
    channel++;
    if (channel === 3) {
      if (changes.length === limit)
        throw new Error("Invalid reference frame count.");
      changes.push(difference);
      difference = 0;
      channel = 0;
    }
  }
  if (!changes.length || channel !== 0)
    throw new Error("Invalid reference frame count.");
  return {
    fps: REMAKE_FPS,
    totalFrames: changes.length,
    cutFrames: frameCuts(changes),
  };
}
