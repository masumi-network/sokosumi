import { PREVIEW_GRID, type RemakeProbe } from "./remake-cuts";

/** Suggest space for new text from local edge density, without transcribing the source. */
export function textPlacement(
  gray: Uint8Array,
  width: number,
  height: number,
): string {
  const bands = ["upper", "middle", "lower"].map((name, index) => {
    const start = Math.floor((index * height) / 3);
    const end = Math.floor(((index + 1) * height) / 3);
    let edges = 0;
    for (let y = start + 1; y < end; y++) {
      for (let x = 1; x < width; x++) {
        const i = y * width + x;
        edges +=
          Math.abs(gray[i]! - gray[i - 1]!) +
          Math.abs(gray[i]! - gray[i - width]!);
      }
    }
    return { name, density: edges / ((width - 1) * (end - start - 1)) };
  });
  const [quiet, next] = bands.sort((a, b) => a.density - b.density);
  return quiet!.density < next!.density * 0.8
    ? `Consider the ${quiet!.name} third for new text (lowest edge density).`
    : "No clear low-detail band. Place text against the new footage.";
}

export function shotCues(
  probe: Pick<RemakeProbe, "totalFrames" | "cutFrames">,
  pixels: Uint8Array,
) {
  const area = PREVIEW_GRID ** 2;
  if (pixels.length !== probe.totalFrames * area)
    throw new Error("Incomplete visual analysis.");
  return [0, ...probe.cutFrames].map((frame, i) => {
    const end = probe.cutFrames[i] ?? probe.totalFrames;
    let total = 0;
    let change = 0;
    let x = 0;
    let y = 0;
    let peak = 0;
    let peakAt = frame;
    for (let n = frame; n < end; n++) {
      let motion = 0;
      for (let j = 0; j < area; j++) {
        const pos = n * area + j;
        total += pixels[pos]!;
        if (n === frame) continue;
        const delta = Math.abs(pixels[pos]! - pixels[pos - area]!);
        x += delta * ((j % PREVIEW_GRID) + 0.5);
        y += delta * (Math.floor(j / PREVIEW_GRID) + 0.5);
        motion += delta;
      }
      change += motion;
      if (motion > peak) {
        peak = motion;
        peakAt = n;
      }
    }
    const mean = total / area / (end - frame);
    const midpoint = Math.floor((frame + end - 1) / 2) * area;
    const center = (sum: number) =>
      Math.round((100 * sum) / (change * PREVIEW_GRID));
    return {
      frame,
      light: mean > 170 ? "bright" : mean < 85 ? "dark" : "mid",
      textPlacement: textPlacement(
        pixels.subarray(midpoint, midpoint + area),
        PREVIEW_GRID,
        PREVIEW_GRID,
      ),
      ...(peak > area
        ? { peakAt, changeCenterPercent: [center(x), center(y)] }
        : {}),
    } as const;
  });
}
