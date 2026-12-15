import { normalizeHex } from "@sokosumi/utils";

export function studioRgbColors(palette: readonly string[]) {
  return palette.flatMap((color) => {
    const hex = normalizeHex(color);
    return hex
      ? [
          {
            r: Number.parseInt(hex.slice(1, 3), 16),
            g: Number.parseInt(hex.slice(3, 5), 16),
            b: Number.parseInt(hex.slice(5, 7), 16),
          },
        ]
      : [];
  });
}

export function relativeLuminance(hex: string): number {
  const channel = (at: number) => {
    const srgb = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
