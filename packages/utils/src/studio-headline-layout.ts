export type StudioHeadlineBand = "top" | "bottom";

export function studioHeadlineRect(
  width: number,
  height: number,
  band: StudioHeadlineBand,
) {
  // Generated Story dimensions can be rounded to the model's grid.
  const story = Math.abs(width / height - 9 / 16) < 0.02;
  const safe = Math.ceil(height * (story ? 0.15 : 0.04));
  /** Fraction of the frame used as the headline band. */
  const rows = Math.max(1, Math.round(height * (story ? 0.25 : 0.32)));
  const x = Math.round(width * 0.05);
  const y = band === "top" ? safe : height - safe - rows;
  return { x, y, width: width - 2 * x, height: rows };
}

export function studioHeadlineArea(
  width: number,
  height: number,
  band: StudioHeadlineBand,
) {
  const rect = studioHeadlineRect(width, height, band);
  const percent = (coordinate: number) =>
    Math.round((coordinate * 100) / height);
  return `the ${band} headline band, 5–95% across and ${percent(rect.y)}–${percent(rect.y + rect.height)}% down the frame`;
}

export function chooseStudioHeadlineBand(
  data: ArrayLike<number>,
  width: number,
  height: number,
  channels: number,
): StudioHeadlineBand {
  function variance(band: StudioHeadlineBand) {
    const rect = studioHeadlineRect(width, height, band);
    let sum = 0;
    let squares = 0;
    let count = 0;
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      for (let x = rect.x; x < rect.x + rect.width; x++) {
        const i = (y * width + x) * channels;
        const luma =
          0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
        sum += luma;
        squares += luma * luma;
        count++;
      }
    }
    return squares / count - (sum / count) ** 2;
  }
  return variance("top") - variance("bottom") > 200 ? "bottom" : "top";
}
