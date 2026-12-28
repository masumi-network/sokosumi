import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  blockGap,
  blockWindow,
  cutAtBottom,
  quietRows,
} from "./capture-window";

/** A white page with dark "lines of text" at the given row ranges. */
async function page(
  width: number,
  height: number,
  lines: readonly [number, number][],
  dots = false,
): Promise<Buffer> {
  const rects = lines
    .map(
      ([top, bottom]) =>
        `<rect x="${width * 0.1}" y="${top}" width="${width * 0.7}" height="${bottom - top}" fill="#111"/><rect x="${width * 0.82}" y="${top}" width="${width * 0.05}" height="${bottom - top}" fill="#111"/>`,
    )
    .join("");
  const grid = dots
    ? `<pattern id="d" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.5" fill="#eceef0"/></pattern><rect width="100%" height="100%" fill="url(#d)"/>`
    : "";
  return sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${grid}${rects}</svg>`,
    ),
  )
    .png()
    .toBuffer();
}

describe("capture windows", () => {
  it("reads text rows as busy and the page background, faint dots included, as quiet", async () => {
    const quiet = await quietRows(await page(400, 200, [[50, 70]], true));
    expect(quiet[30]).toBe(true);
    expect(quiet[60]).toBe(false);
    expect(quiet[150]).toBe(true);
  });

  it("cuts between blocks, never inside a paragraph", async () => {
    // Two paragraphs of three lines: lines 10px apart, paragraphs 80px apart.
    const lines: [number, number][] = [
      [40, 60],
      [70, 90],
      [100, 120],
      [200, 220],
      [230, 250],
      [260, 280],
    ];
    const quiet = await quietRows(await page(400, 400, lines));
    const gap = blockGap(400);
    // Room for a paragraph and a half: the window stops after the first.
    const window = blockWindow(quiet, {
      maxHeight: 230,
      minHeight: 60,
      startAt: 0,
      gap,
    });
    expect(window).not.toBeNull();
    expect(window!.top).toBe(0);
    const end = window!.top + window!.height;
    expect(end).toBeGreaterThan(120);
    expect(end).toBeLessThan(200);
    // Started lower, it opens on the second paragraph, whole.
    const lower = blockWindow(quiet, {
      maxHeight: 230,
      minHeight: 60,
      startAt: 190,
      gap,
    })!;
    expect(lower.top).toBeGreaterThan(120);
    expect(lower.top).toBeLessThan(200);
    expect(lower.top + lower.height).toBeGreaterThan(280);
  });

  it("finds no window when every cut would split text", async () => {
    const lines: [number, number][] = Array.from({ length: 30 }, (_, i) => [
      i * 30,
      i * 30 + 22,
    ]);
    const quiet = await quietRows(await page(400, 900, lines));
    expect(
      blockWindow(quiet, {
        maxHeight: 400,
        minHeight: 160,
        startAt: 0,
        gap: blockGap(400),
      }),
    ).toBeNull();
  });

  it("tells a capture cut through its last line from one ending in background", async () => {
    expect(
      cutAtBottom(await quietRows(await page(400, 100, [[60, 100]]))),
    ).toBe(true);
    expect(cutAtBottom(await quietRows(await page(400, 100, [[20, 40]])))).toBe(
      false,
    );
  });
});
