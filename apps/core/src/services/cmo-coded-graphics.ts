import type { CmoCalendarEntry } from "@sokosumi/soko-bot";
import type { OverlayOptions } from "sharp";
import {
  flattenSurfaceColor,
  MAX_IMAGE_PIXELS,
} from "@/lib/image-studio/brand-overlay";
import { relativeLuminance } from "@/lib/image-studio/palette";
import { feedCanvas } from "./cmo-feed-canvas";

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
  title?: string;
  feedCopy?: CmoCalendarEntry["feedCopy"];
  kicker?: string;
  layoutSeed?: number;
  slide?: { index: number; total: number; body?: string };
}

export function feedLogo(
  brand: GraphicBrand,
  darkSurface: boolean,
): Uint8Array | null {
  return darkSurface
    ? (brand.darkLogo ?? brand.logo)
    : (brand.logo ?? brand.darkLogo ?? null);
}

const sentencesByLocale = new Intl.Segmenter(undefined, {
  granularity: "sentence",
});
const wordsByLocale = new Intl.Segmenter(undefined, { granularity: "word" });

export function feedSupportingCopy(
  input: Pick<FeedImage, "headline" | "draft" | "title" | "feedCopy" | "slide">,
): string {
  const headline = input.headline.toLocaleLowerCase().trim();
  const distinct = (line: string) =>
    line.length > 0 &&
    !line.includes("://") &&
    line.toLocaleLowerCase() !== headline;
  const { slide, feedCopy } = input;
  const line = slide
    ? slide.body
        ?.split("\n")
        .map((part) => part.trim())
        .filter(distinct)
        .join(" ")
    : feedCopy?.takeaway.trim();
  if (line && line.length <= 110 && distinct(line)) return line;
  if (slide && feedCopy?.items.length === slide.total) {
    const detail = feedCopy.items[slide.index]?.text;
    if (detail && distinct(detail)) return detail;
  }

  const alternatives = new Set<string>();
  let excerpt = "";
  for (const { segment } of sentencesByLocale.segment(
    input.draft?.slice(0, 600) ?? "",
  )) {
    const text = segment.trim();
    if (!distinct(text)) continue;
    if (text.length <= 110) alternatives.add(text);
    else if (!excerpt) {
      for (const word of wordsByLocale.segment(text)) {
        if (word.index + word.segment.length > 106) break;
        excerpt += word.segment;
      }
    }
  }
  // An echoed title can leave several slides without a lesson. Spread the
  // available caption sentences across those slots in reading order.
  for (const fallback of [feedCopy?.takeaway, input.title]) {
    if (alternatives.size >= (slide?.total ?? 1)) break;
    const text = fallback?.trim();
    if (text && text.length <= 110 && distinct(text)) alternatives.add(text);
  }
  if (alternatives.size) {
    const lines = [...alternatives];
    const position =
      slide && slide.total > 1 ? slide.index / (slide.total - 1) : 0;
    return lines[Math.round(position * (lines.length - 1))]!;
  }
  return excerpt ? `${excerpt.trimEnd()}…` : "";
}

function graphicFor(input: FeedImage): Card {
  const { feedCopy, headline } = input;
  if (!feedCopy) return cardForCopy(headline, input.draft ?? "");
  const { kind, items } = feedCopy;
  if (kind === "stat" && items[0])
    return { kind, value: items[0].label, detail: items[0].text };
  if (kind === "comparison" && items.length === 2) return { kind, rows: items };
  if (kind === "steps" && items.length >= 2)
    return { kind: "checklist", rows: items };
  return { kind: "headline" };
}

export async function renderFeedImage(
  input: FeedImage & { photo?: Uint8Array; jpeg?: boolean },
): Promise<Buffer> {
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
  const { accent } = brand;
  if (
    ![brand.paper, brand.ink, accent].every((color) =>
      /^#[0-9a-f]{6}$/i.test(color),
    )
  ) {
    throw new Error("Feed image colours must use #RRGGBB");
  }

  const copy = input.feedCopy;
  const card = graphicFor(input);
  const body = photo || product ? "" : feedSupportingCopy(input);
  const variant = ((Math.trunc(input.layoutSeed ?? 2) % 3) + 3) % 3;
  const dark =
    [brand.ink, brand.paper].find((color) => relativeLuminance(color) < 0.07) ??
    "#15161b";
  const light =
    [brand.paper, brand.ink].find((color) => relativeLuminance(color) > 0.8) ??
    "#f8f8f6";
  const poster =
    !photo &&
    !product &&
    !slide &&
    (card.kind === "headline" || card.kind === "quote");
  const paper = surface();
  function surface(): string {
    if (photo || product) return brand.paper;
    if (slide) return slide.index === 0 ? accent : brand.paper;
    if (poster && body) return [dark, accent, light][variant]!;
    if (copy && card.kind === "stat") return dark;
    if (copy && card.kind === "checklist") return accent;
    return brand.paper;
  }
  const ink = photo
    ? "#ffffff"
    : readableInk(brand.ink, paper, contrastInk(paper));
  const emphasis = readableInk(accent, paper, ink);
  const captionSize = unit * 0.046;
  const footer = bottom - unit * 0.065;
  const start = vertical ? 255 : pad;
  const end = footer - pad;
  const area = end - start;
  const at = (fraction: number) => start + area * fraction;
  const wide = width > height;
  const { layers, sharp, svg, panel, rect, fan, pointer, grid, type } =
    await feedCanvas(width, unit, ink, brand.fonts);
  const kickerText = input.kicker ?? copy?.kicker;

  async function kicker(
    y = start,
    label = kickerText,
    fill = paper === accent ? ink : accent,
  ) {
    if (label)
      await type(label, pad, y, inner * 0.76, unit * 0.069, unit * 0.036, {
        nowrap: true,
        pill: fill,
        color: contrastInk(fill),
      });
  }

  async function section(label = copy?.kicker) {
    if (!label) return;
    const size = unit * 0.032;
    panel(pad, start + size * 0.42, size, size, accent, 4);
    await type(
      label,
      pad + size * 1.6,
      start,
      inner * (poster && variant === 0 ? 0.55 : 1) - size * 2,
      size * 1.85,
      size * 1.12,
      { nowrap: true },
    );
  }
  if (photo) {
    const bar = height * (vertical ? 0.52 : 0.555);
    const fade = Math.round(height * 0.29);
    // At the first line even pure white pixels are darkened to #595959 or below.
    svg(
      0,
      0,
      width,
      height,
      `<linearGradient id="shade" x2="0" y2="1">
      <stop offset="0" stop-opacity="0"/><stop offset="${fade / (height - bar + fade)}" stop-opacity=".66"/>
      <stop offset="1" stop-opacity=".95"/></linearGradient>
      <rect y="${bar - fade}" width="${width}" height="${height - bar + fade}" fill="url(#shade)"/>`,
    );
    if (kickerText) await kicker(bar);
    const top = bar + unit * (kickerText ? 0.09 : 0.045);
    await type(
      headline,
      pad,
      top,
      inner,
      footer - top - unit * 0.026,
      unit * 0.11,
    );
  } else if (product) {
    if (kickerText) {
      grid(0, height, ink);
      await kicker();
    }
    const offset = kickerText ? unit * 0.085 : 0;
    await type(
      headline,
      pad,
      start + offset,
      wide ? inner * 0.41 : inner,
      (wide ? area : area * (kickerText ? 0.32 : 0.26)) - offset,
      unit * 0.082,
    );
    const boxWidth = wide ? Math.floor(inner * 0.53) : inner;
    const boxHeight = Math.floor(
      wide ? area * 0.9 : area * (kickerText ? 0.62 : 0.69),
    );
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

    const radius = Math.min(unit * 0.027, info.height / 4, info.width / 4);
    const bezel = unit * 0.015;
    const rim = ink;
    const frameTop = imageTop - bezel;
    const frameLeft = imageLeft - bezel;
    panel(
      frameLeft,
      frameTop + unit * 0.016,
      info.width + 2 * bezel,
      info.height + 2 * bezel,
      rim,
      radius + bezel,
      0.14,
    );
    panel(
      frameLeft,
      frameTop,
      info.width + 2 * bezel,
      info.height + 2 * bezel,
      rim,
      radius + bezel,
    );
    const mask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${info.width}" height="${info.height}"><rect width="100%" height="100%" rx="${radius}"/></svg>`,
    );
    const effects: OverlayOptions[] = [];
    if (shownHeight < autoOrient.height) {
      const fade = Math.max(1, Math.round(info.height * 0.11));
      effects.push({
        input: Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${info.width}" height="${fade}"><linearGradient id="fade" x2="0" y2="1"><stop offset="0" stop-color="${paper}" stop-opacity="0"/><stop offset="1" stop-color="${paper}"/></linearGradient><rect width="100%" height="100%" fill="url(#fade)"/></svg>`,
        ),
        left: 0,
        top: info.height - fade,
      });
    }
    const screen = await sharp(data)
      .composite([...effects, { input: mask, blend: "dest-in" }])
      .png()
      .toBuffer();
    layers.push({ input: screen, left: imageLeft, top: imageTop });
  } else if (slide) {
    const count = String(slide.index + 1).padStart(2, "0");
    const step = inner / slide.total;
    for (let i = 0; i < slide.total; i++)
      panel(
        pad + i * step,
        start,
        step - 9,
        10,
        i === slide.index ? emphasis : ink,
        5,
        i === slide.index ? 1 : 0.19,
      );
    if (copy)
      await type(
        copy.kicker,
        pad,
        at(0.055),
        inner * 0.64,
        area * 0.12,
        unit * 0.045,
        { nowrap: true },
      );
    await type(
      count,
      pad + inner * 0.68,
      at(0.036),
      inner * 0.32,
      area * 0.2,
      unit * 0.205,
      { color: emphasis, right: true, nowrap: true },
    );
    await type(headline, pad, at(0.27), inner, area * 0.37, unit * 0.11);
    rect(pad, at(0.7), inner, 2, ink, 0.4);
    await type(body, pad, at(0.745), inner, area * 0.2, unit * 0.044, {
      regular: true,
      twoLines: true,
    });
    await type(
      `${count} / ${String(slide.total).padStart(2, "0")}`,
      pad + inner * 0.65,
      footer,
      inner * 0.35,
      bottom - footer,
      captionSize,
      { right: true },
    );
  } else if (card.kind === "comparison") {
    await section();
    await type(headline, pad, at(0.12), inner, area * 0.2, unit * 0.077);
    const gap = unit * 0.024;
    const column = (inner - gap) / 2;
    const inset = unit * 0.042;
    for (const [index, row] of card.rows.entries()) {
      const x = pad + index * (column + gap);
      const fill = index
        ? accent
        : contrastInk(accent) === "#000000"
          ? dark
          : light;
      const color = contrastInk(fill);
      panel(x, at(0.365), column, area * 0.435, fill, unit * 0.026);
      await type(
        row.label,
        x + inset,
        at(0.385),
        column - 2 * inset,
        area * 0.085,
        unit * 0.039,
        { color },
      );
      rect(x + inset, at(0.49), column - 2 * inset, 2, color, 0.36);
      await type(
        row.text,
        x + inset,
        at(0.515),
        column - 2 * inset,
        area * 0.25,
        unit * 0.052,
        { color },
      );
    }
    const arrow = unit * 0.092;
    const centerX = (width - arrow) / 2;
    const centerY = at(0.582) - arrow / 2;
    panel(centerX, centerY, arrow, arrow, paper, arrow / 2);
    pointer(centerX, centerY, arrow, ink);
    await type(
      copy?.takeaway ?? "",
      pad,
      at(0.855),
      inner,
      area * 0.145,
      unit * 0.041,
      { regular: true },
    );
  } else if (card.kind === "checklist") {
    if (copy) grid(0, height, ink);
    await kicker();
    await type(
      headline,
      pad,
      at(copy ? 0.115 : 0),
      inner,
      area * 0.155,
      unit * 0.085,
    );
    const rowHeight = (area * 0.7) / card.rows.length;
    const fill = contrastInk(paper) === "#000000" ? light : dark;
    const color = contrastInk(fill);
    for (const [i, row] of card.rows.entries()) {
      const y = at(0.32) + i * rowHeight;
      const size = Math.min(unit * 0.082, rowHeight * 0.6);
      if (copy) {
        panel(pad, y + 6, inner, rowHeight * 0.915, ink, unit * 0.02, 0.21);
        panel(pad, y, inner, rowHeight * 0.915, fill, unit * 0.02);
      } else rect(pad, y, inner, 2, ink, 0.24);
      const x = pad + (copy ? unit * 0.026 : 0);
      panel(x, y + rowHeight * 0.45 - size / 2, size, size, color, size / 2);
      await type(
        String(i + 1).padStart(2, "0"),
        x + size * 0.23,
        y,
        size * 0.6,
        rowHeight * 0.9,
        unit * 0.037,
        { nowrap: true, color: fill },
      );
      const left = x + unit * 0.11;
      const textWidth = width - pad - left - unit * 0.024;
      if (copy)
        await type(
          row.label,
          left,
          y + rowHeight * 0.085,
          textWidth,
          rowHeight * 0.32,
          unit * 0.043,
          { color },
        );
      await type(
        row.text,
        left,
        y + rowHeight * (copy ? 0.405 : 0.08),
        textWidth,
        rowHeight * (copy ? 0.4 : 0.8),
        unit * (copy ? 0.037 : 0.055),
        { regular: !!copy, color: copy ? color : ink },
      );
    }
  } else if (card.kind === "stat") {
    const breakdown = copy?.items.slice(1) ?? [];
    if (copy) {
      grid(0, height, ink);
      await section();
      await type(headline, pad, at(0.105), inner, area * 0.145, unit * 0.059);
      const size = Math.min(unit * 0.257, area * 0.28);
      const rays = Array.from(
        { length: 40 },
        (_, i) =>
          `<path transform="rotate(${i * 9} 100 100)" d="M100 3v${i % 5 === 0 ? 44 : 24}"/>`,
      ).join("");
      svg(
        width - pad - size,
        at(0.29),
        size,
        size,
        `<g transform="scale(${size / 200})" stroke="${emphasis}" stroke-width="4">${rays}</g>`,
      );
    }
    await type(
      card.value,
      pad,
      at(copy ? 0.28 : 0.02),
      inner * (copy ? 0.655 : 1),
      area * (copy ? 0.31 : 0.5),
      unit * 0.42,
      { color: emphasis, nowrap: true },
    );
    await type(card.detail, pad, at(0.61), inner, area * 0.13, unit * 0.067);
    if (breakdown.length) {
      const column = inner / breakdown.length;
      for (const [i, row] of breakdown.entries()) {
        const x = pad + column * i;
        rect(x, at(0.795), column - 18, 3, emphasis);
        await type(
          row.label,
          x,
          at(0.81),
          column - 18,
          area * 0.08,
          unit * 0.04,
          { color: emphasis },
        );
        await type(
          row.text,
          x,
          at(0.89),
          column - 18,
          area * 0.11,
          unit * 0.04,
          { regular: true },
        );
      }
    } else {
      await type(body, pad, at(0.79), inner, area * 0.2, captionSize, {
        regular: true,
      });
    }
  } else if (card.kind === "chart") {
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
    }
  } else if (body) {
    const badge =
      copy?.kicker ??
      (input.title &&
      input.title.length <= 32 &&
      input.title !== headline &&
      input.title !== body
        ? input.title
        : undefined);
    if (variant === 0) {
      const size = Math.min(unit * 0.32, area * 0.32);
      fan(width - pad - size, start, size, emphasis, 0.95);
      await section(badge);
      await type(headline, pad, at(0.36), inner, area * 0.39, unit * 0.113);
      await type(body, pad, at(0.79), inner, area * 0.21, unit * 0.051, {
        regular: true,
      });
    } else if (variant === 1) {
      grid(0, height, ink);
      await kicker(start, badge);
      await type(headline, pad, at(0.14), inner, area * 0.45, unit * 0.112);
      panel(pad, at(0.69), inner, area * 0.31, ink, unit * 0.028);
      await type(
        body,
        pad + unit * 0.04,
        at(0.72),
        inner - unit * 0.08,
        area * 0.25,
        unit * 0.049,
        { color: contrastInk(ink) },
      );
    } else {
      grid(0, height, ink);
      await section(badge);
      const y = at(0.16);
      rect(pad, y, inner, 2, ink, 0.35);
      await type(headline, pad, at(0.21), inner, area * 0.43, unit * 0.118);
      const r = unit * 0.11;
      panel(pad, at(0.78), r, r, accent, r / 2);
      pointer(pad, at(0.78), r, contrastInk(accent));
      await type(
        body,
        pad + r * 1.4,
        at(0.72),
        inner - r * 1.4,
        area * 0.26,
        unit * 0.05,
        { regular: true },
      );
    }
  } else {
    const sentences = Array.from(
      sentencesByLocale.segment(headline.trim()),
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
      fan(width - pad - unit * 0.19, at(0.8), unit * 0.19, emphasis, 0.82);
      await type(headline, pad, start, inner, area * 0.78, unit * 0.139, {
        regular: card.kind === "quote",
      });
    }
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
