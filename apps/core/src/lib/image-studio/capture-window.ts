import sharp from "sharp";

/**
 * The widest spread of grey a row of page background has: faint dot grids,
 * hairline card borders and JPEG noise stay under it, while a glyph, button,
 * picture or panel crossing the row goes over.
 */
const QUIET_SPREAD = 24;

/** Which rows of a capture are page background: no glyph, picture or control crosses them. */
export async function quietRows(png: Buffer): Promise<boolean[]> {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const margin = Math.round(width * 0.02);
  const rows: boolean[] = [];
  for (let y = 0; y < height; y += 1) {
    const base = y * width;
    let low = 255;
    let high = 0;
    for (let x = margin; x < width - margin; x += 1) {
      const grey = data[base + x] ?? 0;
      if (grey < low) low = grey;
      if (grey > high) high = grey;
      if (high - low > QUIET_SPREAD) break;
    }
    rows.push(high - low <= QUIET_SPREAD);
  }
  return rows;
}

/** Background rows at least this tall part two blocks; less is the space between lines of one paragraph. */
export function blockGap(width: number): number {
  return Math.max(8, Math.round(width * 0.036));
}

export interface CaptureWindow {
  top: number;
  height: number;
}

/**
 * The part of a capture to show: it starts and ends in background between
 * blocks, so no line, picture or button is cut. The capture's top is a page
 * or section edge and always a boundary; its bottom only when it ends in
 * background. Of the windows at least `minHeight` tall, each as tall as
 * `maxHeight` allows, picks the fullest near `startAt`. Null when no such window
 * exists: the capture cannot be shown without cutting something.
 */
export function blockWindow(
  quiet: readonly boolean[],
  options: {
    maxHeight: number;
    minHeight: number;
    startAt: number;
    gap: number;
  },
): CaptureWindow | null {
  const height = quiet.length;
  const pad = Math.floor(options.gap / 2);
  // Background runs a cut can land in: [first row, last row + 1) of each.
  const runs: { from: number; to: number }[] = [];
  let run = 0;
  for (let y = 0; y <= height; y += 1) {
    if (y < height && quiet[y]) {
      run += 1;
      continue;
    }
    const trailing = y === height && run >= Math.min(4, options.gap);
    if (run >= options.gap || trailing) runs.push({ from: y - run, to: y });
    run = 0;
  }
  const room = ({ from, to }: { from: number; to: number }) =>
    Math.min(pad, Math.floor((to - from) / 2));
  const starts = [
    0,
    ...runs
      .filter(({ from, to }) => from > 0 && to < height)
      .map((gap) => gap.to - room(gap)),
  ];
  let best: (CaptureWindow & { score: number }) | null = null;
  for (const top of starts) {
    const limit = top + options.maxHeight;
    // The cut sits just below the last block that fits, so no empty tail shows.
    let end = -1;
    for (const gap of runs) {
      const cut = gap.from + room(gap);
      if (gap.from > top && cut <= limit) end = Math.max(end, cut);
    }
    if (end - top < options.minHeight) continue;
    // A fuller window a little further from `startAt` beats a sliver at it.
    const score = end - top - Math.abs(top - options.startAt) / 2;
    if (!best || score > best.score) best = { top, height: end - top, score };
  }
  return best && { top: best.top, height: best.height };
}

/** Whether text or a picture runs into the capture's bottom edge: it was cut there. */
export function cutAtBottom(quiet: readonly boolean[]): boolean {
  return quiet.slice(-3).some((row) => !row);
}
