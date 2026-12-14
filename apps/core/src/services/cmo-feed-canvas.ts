import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { OverlayOptions } from "sharp";

const interFontPaths = new Map<string, string>();
let bundledFontconfigResolved: string | null | undefined;

function resolveBundledFontAsset(file: string): string | undefined {
  const asset = `assets/fonts/${file}`;
  return [
    fileURLToPath(new URL(`../../${asset}`, import.meta.url)),
    fileURLToPath(new URL(`../${asset}`, import.meta.url)),
    resolve(asset),
  ].find(existsSync);
}

/**
 * Points Fontconfig at Core's bundled `assets/fonts/fonts.conf` when
 * `FONTCONFIG_FILE` is unset so Pango/librsvg/libass do not emit
 * `Fontconfig error: Cannot load default config file: File not found` on
 * serverless Linux runtimes that lack `/etc/fonts/fonts.conf`.
 */
export function ensureBundledFontconfig(): string | null {
  if (process.env.FONTCONFIG_FILE) return process.env.FONTCONFIG_FILE;
  if (bundledFontconfigResolved === undefined) {
    bundledFontconfigResolved = resolveBundledFontAsset("fonts.conf") ?? null;
  }
  if (bundledFontconfigResolved) {
    process.env.FONTCONFIG_FILE = bundledFontconfigResolved;
  }
  return bundledFontconfigResolved;
}

export function interFont(regular: boolean): string {
  ensureBundledFontconfig();
  const file = regular ? "Inter-Regular.ttf" : "Inter-Bold.ttf";
  const cached = interFontPaths.get(file);
  if (cached) return cached;
  const path = resolveBundledFontAsset(file);
  if (!path) throw new Error(`Missing bundled font: assets/fonts/${file}`);
  interFontPaths.set(file, path);
  return path;
}

export async function feedCanvas(
  width: number,
  unit: number,
  ink: string,
  fonts?: readonly string[],
) {
  ensureBundledFontconfig();
  const { default: sharp } = await import("sharp");
  const layers: OverlayOptions[] = [];
  function svg(x: number, y: number, w: number, h: number, content: string) {
    layers.push({
      input: Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}">${content}</svg>`,
      ),
      left: Math.round(x),
      top: Math.round(y),
    });
  }
  function panel(
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    r: number,
    opacity = 1,
  ) {
    svg(
      x,
      y,
      w,
      h,
      `<rect width="100%" height="100%" rx="${r}" fill="${fill}" opacity="${opacity}"/>`,
    );
  }
  function fan(
    x: number,
    y: number,
    size: number,
    color: string,
    opacity: number,
  ) {
    const lines = Array.from(
      { length: 28 },
      (_, i) =>
        `<ellipse cx="230" cy="200" rx="157" ry="74" transform="rotate(${i * 6.43} 200 200)"/>`,
    ).join("");
    svg(
      x,
      y,
      size,
      size,
      `<g transform="scale(${size / 400})" fill="none" stroke="${color}" stroke-width="1.65" opacity="${opacity}">${lines}</g>`,
    );
  }
  const font = fonts?.find((name) => /^[\p{L}\d -]{1,50}$/u.test(name));
  function rect(
    x: number,
    y: number,
    w: number,
    h: number,
    background: string,
    alpha = 1,
  ) {
    if (Math.round(w) > 0 && Math.round(h) > 0)
      panel(x, y, w, h, background, 0, alpha);
  }
  async function type(
    text: string,
    x: number,
    y: number,
    w: number,
    h: number,
    size: number,
    options: {
      color?: string;
      right?: boolean;
      regular?: boolean;
      nowrap?: boolean;
      twoLines?: boolean;
      pill?: string;
    } = {},
  ) {
    const escaped = text
      .replace(/\p{Cc}/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    if (!escaped) return;

    const fontfile = interFont(options.regular === true);
    function raster(px: number, measure = w) {
      const tracking = options.regular ? 0 : -Math.round(px * 36);
      return sharp({
        text: {
          text: `<span foreground="${options.color ?? ink}" letter_spacing="${tracking}" font_features="tnum">${escaped}</span>`,
          font: `${font ? font + "," : ""}Inter ${options.regular ? "" : "Bold "}${Math.round(px)}`,
          fontfile,
          ...(options.nowrap
            ? {}
            : { width: Math.floor(measure), wrap: "word" as const }),
          rgba: true,
        },
      });
    }
    let source = raster(size);
    if (!options.nowrap) {
      const meta = await source.metadata();
      if (options.twoLines && meta.height > size * 2.35) {
        for (const scale of [0.92, 0.84, 0.76]) {
          source = raster(size * scale);
          if ((await source.metadata()).height <= size * scale * 2.35) break;
        }
      } else if (meta.height > h * 1.08)
        source = raster(size * Math.sqrt(h / meta.height));
      else if (meta.height > size * 1.4) {
        const balanced = raster(size, w * 0.83);
        if ((await balanced.metadata()).height <= meta.height * 1.08)
          source = balanced;
      }
    }
    const { data, info } = await source
      .resize(Math.floor(w), Math.floor(h), {
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer({ resolveWithObject: true });
    const left = options.right ? x + w - info.width : x;
    if (options.pill)
      panel(left, y, info.width + unit * 0.052, h, options.pill, h / 2);
    layers.push({
      input: data,
      left: Math.round(left + (options.pill ? unit * 0.026 : 0)),
      top: Math.round(y + (h - info.height) / 2),
    });
  }
  function pointer(x: number, y: number, size: number, color: string) {
    svg(
      x,
      y,
      size,
      size,
      `<path d="M28 50h44m-21 -21 21 21-21 21" transform="scale(${size / 100})" fill="none" stroke="${color}" stroke-width="6"/>`,
    );
  }
  function grid(top: number, h: number, color: string) {
    svg(
      0,
      top,
      width,
      h,
      `<pattern id="p" width="64" height="64" patternUnits="userSpaceOnUse"><path d="M64 0H0V64" fill="none" stroke="${color}" stroke-width="2" opacity=".13"/></pattern><rect width="100%" height="100%" fill="url(#p)"/>`,
    );
  }

  return { layers, sharp, svg, panel, rect, fan, pointer, grid, type };
}
