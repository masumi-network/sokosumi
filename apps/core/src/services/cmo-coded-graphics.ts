import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { OverlayOptions } from "sharp";
import {
  flattenSurfaceColor,
  MAX_IMAGE_PIXELS,
} from "@/lib/image-studio/brand-overlay";
import { relativeLuminance } from "@/lib/image-studio/palette";

interface GraphicBrand {
  name: string;
  fonts?: readonly string[];
  paper: string;
  ink: string;
  accent: string;
  logo: Uint8Array | null;
  darkLogo?: Uint8Array | null;
}

interface Row {
  label: string;
  text: string;
}

type Card =
  | { kind: "comparison" | "checklist"; rows: Row[] }
  | { kind: "chart"; rows: (Row & { value: number })[] }
  | { kind: "stat"; value: string; detail: string }
  | { kind: "headline" | "quote" };

const PAIRS = new Set([
  "old way/new way",
  "before/after",
  "myth/reality",
  "then/now",
  "assumption/reality",
]);
const PERCENT = /^(100|\d{1,2}(?:[.,]\d{1,2})?)%$/;

export function cardForCopy(headline: string, draft: string): Card {
  const lines = draft
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const fields = lines.filter((line) => /^[^:]+:\s+/.test(line));
  const labeled = fields.flatMap((line) => {
    const match = /^([^:\n]{1,28}):\s+(.{1,80})$/u.exec(line);
    return match ? [{ label: match[1]!.trim(), text: match[2]!.trim() }] : [];
  });
  if (
    labeled.length === fields.length &&
    labeled.length >= 2 &&
    labeled.length <= 4 &&
    labeled.every((row) => PERCENT.test(row.text))
  ) {
    return {
      kind: "chart",
      rows: labeled.map((row) => ({
        ...row,
        value: Number(row.text.slice(0, -1).replace(",", ".")),
      })),
    };
  }
  if (
    labeled.length === 2 &&
    PAIRS.has(labeled.map((row) => row.label.toLowerCase()).join("/"))
  ) {
    return { kind: "comparison", rows: labeled };
  }
  const bullets = lines.filter((line) => /^(?:[-*•]|\d+[.)])\s+/.test(line));
  if (
    bullets.length >= 2 &&
    bullets.length <= 4 &&
    bullets.every((line) => line.length <= 72)
  ) {
    return {
      kind: "checklist",
      rows: bullets.map((line, index) => ({
        label: String(index + 1).padStart(2, "0"),
        text: line.replace(/^(?:[-*•]|\d+[.)])\s+/, ""),
      })),
    };
  }
  const stat = /^([€£$]?\d[\d,.]*(?:%|x|×|[kKmM])?)\s+(.+)$/u.exec(headline);
  if (stat && stat[1]!.length <= 12)
    return { kind: "stat", value: stat[1]!, detail: stat[2]! };
  return { kind: /^["“«‘]/u.test(headline) ? "quote" : "headline" };
}

const SIZES: Record<string, [number, number]> = {
  "16:9": [1600, 900],
  "4:5": [1080, 1350],
  "1:1": [1080, 1080],
  "9:16": [1080, 1920],
};

export interface FeedImage {
  brand: GraphicBrand;
  aspectRatio: string;
  headline: string;
  draft?: string;
  product?: Uint8Array;
  slide?: { index: number; total: number };
}

export function feedLogo(
  brand: GraphicBrand,
  darkSurface: boolean,
): Uint8Array | null {
  return darkSurface
    ? (brand.darkLogo ?? brand.logo)
    : (brand.logo ?? brand.darkLogo ?? null);
}

function interFont(regular: boolean): string {
  const file = regular ? "Inter-Regular.ttf" : "Inter-Bold.ttf";
  const asset = `assets/fonts/${file}`;
  const path = [
    fileURLToPath(new URL(`../../${asset}`, import.meta.url)),
    fileURLToPath(new URL(`../${asset}`, import.meta.url)),
    resolve(asset),
  ].find(existsSync);
  if (!path) throw new Error(`Missing bundled font: ${asset}`);
  return path;
}

export async function renderFeedImage(
  input: FeedImage & { photo?: Uint8Array; jpeg?: boolean },
): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const { brand, headline, slide, photo, product } = input;
  if (!headline.trim()) throw new Error("A feed image needs a headline");
  const [width, height] = Object.hasOwn(SIZES, input.aspectRatio)
    ? SIZES[input.aspectRatio]!
    : SIZES["1:1"]!;
  const unit = Math.min(width, height);
  const pad = Math.round(unit * 0.075);
  const inner = width - 2 * pad;
  const vertical = height > width * 1.5;
  const bottom = height - (vertical ? 285 : pad);
  const layers: OverlayOptions[] = [];
  const { accent } = brand;
  const paper = slide?.index === 0 ? accent : brand.paper;
  if (
    ![brand.paper, brand.ink, accent].every((color) =>
      /^#[0-9a-f]{6}$/i.test(color),
    )
  ) {
    throw new Error("Feed image colours must use #RRGGBB");
  }
  const ink = photo
    ? "#ffffff"
    : readableInk(brand.ink, paper, contrastInk(paper));
  const emphasis = readableInk(accent, paper, ink);
  const captionSize = width * 0.046;
  const font = brand.fonts?.find((name) => /^[\p{L}\d -]{1,50}$/u.test(name));
  function rect(
    x: number,
    y: number,
    w: number,
    h: number,
    background: string,
    alpha = 1,
  ) {
    if (Math.round(w) < 1 || Math.round(h) < 1) return;
    const color = Number.parseInt(background.slice(1), 16);
    layers.push({
      input: {
        create: {
          width: Math.round(w),
          height: Math.round(h),
          channels: 4,
          background: {
            r: color >> 16,
            g: (color >> 8) & 255,
            b: color & 255,
            alpha,
          },
        },
      },
      left: Math.round(x),
      top: Math.round(y),
    });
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
    const raster = sharp({
      text: {
        text: `<span foreground="${options.color ?? ink}">${escaped}</span>`,
        font: `${font ? font + "," : ""}Inter ${options.regular ? "" : "Bold "}${Math.round(size)}`,
        fontfile: interFont(options.regular === true),
        ...(options.nowrap
          ? {}
          : { width: Math.floor(w), wrap: "word-char" as const }),
        rgba: true,
      },
    });
    const { data, info } = await raster
      .resize(Math.floor(w), Math.floor(h), {
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer({ resolveWithObject: true });
    layers.push({
      input: data,
      left: Math.round(options.right ? x + w - info.width : x),
      top: Math.round(y + (h - info.height) / 2),
    });
  }
  const footer = bottom - unit * 0.065;
  const start = vertical ? 255 : pad;
  const end = footer - pad;
  const area = end - start;
  const card = cardForCopy(headline, photo || slide ? "" : (input.draft ?? ""));
  if (photo) {
    const bar = height * (vertical ? 0.56 : 0.6);
    const fade = Math.round(height * 0.26);
    // At the first line even pure white pixels are darkened to #595959 or below.
    layers.push({
      input: Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><linearGradient id="shade" x2="0" y2="1"><stop offset="0" stop-opacity="0"/><stop offset="${fade / (height - bar + fade)}" stop-opacity=".65"/><stop offset="1" stop-opacity=".95"/></linearGradient><rect y="${bar - fade}" width="${width}" height="${height - bar + fade}" fill="url(#shade)"/></svg>`,
      ),
      left: 0,
      top: 0,
    });
    const top = bar + unit * 0.038;
    const available = footer - top - unit * 0.04;
    if (card.kind === "stat") {
      rect(pad, top, inner * 0.29, available, accent);
      await type(
        card.value,
        pad + 15,
        top,
        inner * 0.29 - 30,
        available,
        unit * 0.09,
        { color: contrastInk(accent), nowrap: true },
      );
      await type(
        card.detail,
        pad + inner * 0.34,
        top,
        inner * 0.66,
        available,
        unit * 0.067,
      );
    } else {
      const quote = card.kind === "quote";
      if (quote) rect(pad, top, unit * 0.008, available, accent);
      const indent = quote ? unit * 0.04 : 0;
      await type(
        headline,
        pad + indent,
        top,
        inner - indent,
        available,
        unit * 0.091,
        { regular: quote },
      );
    }
  } else if (product) {
    const wide = width > height;
    const boxWidth = wide ? Math.floor(inner * 0.53) : inner;
    const boxHeight = Math.floor(wide ? area : area * 0.72);
    const capture = sharp(product, { limitInputPixels: MAX_IMAGE_PIXELS });
    const { autoOrient } = await capture.metadata();
    const shownHeight = Math.min(
      autoOrient.height,
      Math.floor((autoOrient.width * boxHeight) / boxWidth),
    );
    const { data, info } = await capture
      .autoOrient()
      .extract({
        left: 0,
        top: 0,
        width: autoOrient.width,
        height: Math.max(1, shownHeight),
      })
      .resize(boxWidth, boxHeight, { fit: "inside" })
      .png()
      .toBuffer({ resolveWithObject: true });
    const imageLeft = Math.round(width - pad - (boxWidth + info.width) / 2);
    const imageTop = Math.round(end - (boxHeight + info.height) / 2);
    layers.push({ input: data, left: imageLeft, top: imageTop });
    if (shownHeight < autoOrient.height) {
      const fade = Math.round(info.height * 0.1);
      layers.push({
        input: Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${info.width}" height="${fade}"><linearGradient id="fade" x2="0" y2="1"><stop offset="0" stop-color="${paper}" stop-opacity="0"/><stop offset="1" stop-color="${paper}"/></linearGradient><rect width="100%" height="100%" fill="url(#fade)"/></svg>`,
        ),
        left: imageLeft,
        top: Math.round(imageTop + info.height - fade),
      });
    }
    await type(
      headline,
      pad,
      start,
      wide ? inner * 0.42 : inner,
      wide ? area : area * 0.24,
      unit * 0.079,
    );
  } else if (slide) {
    const step = inner / slide.total;
    for (let i = 0; i < slide.total; i++)
      rect(
        pad + i * step,
        start,
        step - 8,
        12,
        i === slide.index ? emphasis : ink,
        i === slide.index ? 1 : 0.18,
      );
    if (slide.index)
      await type(
        String(slide.index + 1).padStart(2, "0"),
        pad,
        start + area * 0.08,
        inner,
        area * 0.23,
        unit * 0.23,
        { color: emphasis },
      );
    await type(
      headline,
      pad,
      start + area * (slide.index ? 0.37 : 0.12),
      inner,
      area * (slide.index ? 0.56 : 0.78),
      unit * (slide.index ? 0.104 : 0.13),
    );
    await type(
      `${slide.index + 1} / ${slide.total}`,
      pad + inner * 0.7,
      footer,
      inner * 0.3,
      bottom - footer,
      captionSize,
      { right: true },
    );
  } else if ("rows" in card) {
    await type(
      headline,
      pad,
      start,
      inner,
      area * 0.24,
      Math.min(width * 0.084, unit * 0.104),
    );
    const rowHeight = (area * 0.68) / card.rows.length;
    for (const [index, row] of card.rows.entries()) {
      const top = start + area * 0.32 + index * rowHeight;
      if (card.kind === "comparison") {
        const inset = pad * 0.44;
        const color = index ? contrastInk(accent) : ink;
        if (index) rect(pad, top, inner, rowHeight, accent);
        else rect(pad, top, inner, 3, ink);
        await type(
          row.label,
          pad + inset,
          top,
          inner - 2 * inset,
          rowHeight * 0.36,
          captionSize,
          { color },
        );
        await type(
          row.text,
          pad + inset,
          top + rowHeight * 0.36,
          inner - 2 * inset,
          rowHeight * 0.55,
          width * 0.066,
          { color },
        );
        continue;
      }
      if ("value" in row && typeof row.value === "number") {
        await type(
          row.label,
          pad,
          top,
          inner * 0.7,
          rowHeight * 0.72,
          captionSize,
          { regular: true },
        );
        await type(
          row.text,
          pad + inner * 0.72,
          top,
          inner * 0.28,
          rowHeight * 0.72,
          width * 0.06,
          { right: true },
        );
        rect(pad, top + rowHeight * 0.75, inner, rowHeight * 0.14, ink, 0.1);
        rect(
          pad,
          top + rowHeight * 0.75,
          (inner * row.value) / 100,
          rowHeight * 0.14,
          emphasis,
        );
      } else {
        const labelWidth = inner * 0.11;
        rect(pad, top, inner, 2, ink, 0.2);
        await type(
          row.label,
          pad,
          top,
          labelWidth - 16,
          rowHeight,
          captionSize,
          { color: emphasis },
        );
        await type(
          row.text,
          pad + labelWidth,
          top + rowHeight * 0.12,
          inner - labelWidth,
          rowHeight * 0.76,
          width * 0.06,
        );
      }
    }
  } else if (card.kind === "stat") {
    await type(card.value, pad, start, inner, area * 0.6, unit * 0.5, {
      color: emphasis,
      nowrap: true,
    });
    await type(
      card.detail,
      pad,
      start + area * 0.65,
      inner,
      area * 0.31,
      unit * 0.075,
    );
  } else if (card.kind === "headline") {
    const sentences = Array.from(
      new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(
        headline.trim(),
      ),
      ({ segment }) => segment.trim(),
    ).filter(Boolean);
    if (sentences.length === 2) {
      const split = Math.round(start + area * 0.48);
      rect(0, 0, width, split, accent);
      await type(
        sentences[0]!,
        pad,
        start,
        inner,
        split - start - pad,
        unit * 0.13,
        {
          color: contrastInk(accent),
        },
      );
      await type(
        sentences[1]!,
        pad,
        split + pad,
        inner,
        end - split - pad,
        unit * 0.13,
      );
    } else {
      rect(pad, end - pad, inner, pad, accent);
      await type(headline, pad, start, inner, area - 2 * pad, unit * 0.145);
    }
  } else {
    rect(pad, start, unit * 0.18, unit * 0.018, accent);
    await type(
      headline,
      pad,
      start + area * 0.1,
      inner,
      area * 0.83,
      unit * 0.12,
      { regular: true },
    );
  }
  const darkSurface = Boolean(photo) || contrastInk(paper) === "#ffffff";
  const mark = feedLogo(brand, darkSurface);
  const logo =
    mark &&
    (await sharp(mark, { limitInputPixels: 4_000_000 })
      .resize(Math.round(inner * 0.25), Math.floor(bottom - footer), {
        fit: "inside",
      })
      .png()
      .toBuffer({ resolveWithObject: true })
      .catch(() => null));
  if (logo) {
    if (!brand.logo || !brand.darkLogo) {
      const surface = await flattenSurfaceColor(logo.data);
      if ((surface === "#111111") !== darkSurface)
        rect(
          pad - 10,
          footer - 10,
          logo.info.width + 20,
          bottom - footer + 20,
          surface,
        );
    }
    layers.push({
      input: logo.data,
      left: pad,
      top: Math.round(footer + (bottom - footer - logo.info.height) / 2),
    });
  } else {
    await type(
      brand.name,
      pad,
      footer,
      inner * 0.62,
      bottom - footer,
      captionSize,
    );
  }
  const base = photo
    ? sharp(photo, { limitInputPixels: MAX_IMAGE_PIXELS })
        .autoOrient()
        .resize(width, height, { fit: "cover" })
    : sharp({ create: { width, height, channels: 3, background: paper } });
  const result = base.composite(layers);
  return input.jpeg
    ? result
        .jpeg(
          photo
            ? { quality: 94, chromaSubsampling: "4:4:4" }
            : { quality: 92, mozjpeg: true },
        )
        .toBuffer()
    : result.png().toBuffer();
}

function contrastInk(hex: string): string {
  return relativeLuminance(hex) > 0.179 ? "#000000" : "#ffffff";
}

function readableInk(
  color: string,
  background: string,
  fallback: string,
): string {
  const a = relativeLuminance(color) + 0.05;
  const b = relativeLuminance(background) + 0.05;
  return Math.max(a, b) / Math.min(a, b) >= 4.5 ? color : fallback;
}
