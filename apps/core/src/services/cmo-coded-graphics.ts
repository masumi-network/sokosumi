import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { OverlayOptions } from "sharp";
import { flattenSurfaceColor } from "@/lib/image-studio/brand-overlay";
import { relativeLuminance } from "@/lib/image-studio/palette";

interface GraphicBrand {
  name: string;
  fonts?: readonly string[];
  paper: string;
  ink: string;
  accent: string;
  logo: Uint8Array | null;
  dark: boolean;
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
  slide?: { index: number; total: number };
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
  const { brand, headline, slide, photo } = input;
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
  const { paper, ink, accent } = brand;
  if (![paper, ink, accent].every((color) => /^#[0-9a-f]{6}$/i.test(color))) {
    throw new Error("Feed image colours must use #RRGGBB");
  }
  const contrast =
    Math.max(
      relativeLuminance(paper) + 0.05,
      relativeLuminance(accent) + 0.05,
    ) /
    Math.min(relativeLuminance(paper) + 0.05, relativeLuminance(accent) + 0.05);
  const emphasis = contrast >= 4.5 ? accent : ink;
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
    const bar = height * (vertical ? 0.56 : 0.62);
    rect(0, bar, width, height - bar, paper, 0.94);
    rect(pad, bar, unit * 0.14, unit * 0.012, accent);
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
        unit * 0.078,
        { regular: quote },
      );
    }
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
        unit * 0.2,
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
      unit * 0.037,
      { right: true },
    );
  } else if ("rows" in card) {
    await type(headline, pad, start, inner, area * 0.24, unit * 0.084);
    const rowHeight = (area * 0.68) / card.rows.length;
    for (const [index, row] of card.rows.entries()) {
      const top = start + area * 0.32 + index * rowHeight;
      rect(pad, top, inner, 2, ink, 0.2);
      if ("value" in row && typeof row.value === "number") {
        await type(
          row.label,
          pad,
          top,
          inner * 0.7,
          rowHeight * 0.72,
          unit * 0.046,
          { regular: true },
        );
        await type(
          row.text,
          pad + inner * 0.72,
          top,
          inner * 0.28,
          rowHeight * 0.72,
          unit * 0.055,
          { right: true },
        );
        rect(pad, top + rowHeight * 0.75, inner, 12, ink, 0.1);
        rect(
          pad,
          top + rowHeight * 0.75,
          (inner * row.value) / 100,
          12,
          emphasis,
        );
      } else {
        const labelWidth = inner * (card.kind === "comparison" ? 0.29 : 0.11);
        await type(
          row.label,
          pad,
          top,
          labelWidth - 16,
          rowHeight,
          unit * 0.042,
          { color: emphasis },
        );
        await type(
          row.text,
          pad + labelWidth,
          top + rowHeight * 0.12,
          inner - labelWidth,
          rowHeight * 0.76,
          unit * 0.052,
        );
      }
    }
  } else if (card.kind === "stat") {
    await type(card.value, pad, start, inner, area * 0.6, unit * 0.36, {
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
  } else {
    rect(pad, start, unit * 0.18, unit * 0.018, accent);
    await type(
      headline,
      pad,
      start + area * 0.1,
      inner,
      area * 0.83,
      unit * 0.12,
      { regular: card.kind === "quote" },
    );
  }
  const logo =
    brand.logo &&
    (await sharp(brand.logo, { limitInputPixels: 4_000_000 })
      .resize(Math.round(inner * 0.25), Math.floor(bottom - footer), {
        fit: "inside",
      })
      .png()
      .toBuffer({ resolveWithObject: true })
      .catch(() => null));
  if (logo) {
    const surface = await flattenSurfaceColor(logo.data);
    if ((surface === "#111111") !== brand.dark)
      rect(
        pad - 10,
        footer - 10,
        logo.info.width + 20,
        bottom - footer + 20,
        surface,
      );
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
      unit * 0.034,
    );
  }
  const base = photo
    ? sharp(photo, { limitInputPixels: 20_000_000 })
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
