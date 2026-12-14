import sharp, { type OverlayOptions, type Sharp } from "sharp";
import { interFont } from "./cmo-feed-canvas";
import { memeLines } from "./cmo-post-formats";

export type CmoMemeLayout = "top_bar" | "overlay" | "two_panel";

export interface BuildMemeScenePromptInput {
  scene: string;
  layout: CmoMemeLayout;
  /** Optional brand aesthetic hint (palette / illustration feel) without turning it into an ad. */
  brandPaletteHint?: string | null;
}

export interface ComposeMemeImageInput {
  /** Raw image buffer of the text-free visual scene (PNG/JPEG/WebP). */
  sceneBuffer: Buffer;
  layout: CmoMemeLayout;
  /** Primary meme caption (top bar text, top overlay text, or top/left panel header). */
  topText: string;
  /** Optional secondary meme caption (bottom overlay text or bottom/right panel header). */
  bottomText?: string | null;
  /** Optional subtle corner handle/brand signature (kept quiet, never like an ad banner). */
  brandTag?: string | null;
  /** Light white caption bar (modern X/LI/IG meme) or dark caption bar. Default: "light". */
  theme?: "light" | "dark";
  /** Output format. Default: "jpeg" (required by Instagram, works everywhere). */
  format?: "jpeg" | "png";
}

export interface ComposedMemeResult {
  buffer: Buffer;
  width: number;
  height: number;
  mimeType: "image/jpeg" | "image/png";
  layout: CmoMemeLayout;
}

/**
 * Builds a strictly text-free image generation prompt for `meta/muse-image`
 * (or fallback image models). Following the "separate scene from text" pattern,
 * the image model draws ONLY the expressive comedic scene while `sharp`
 * composites crisp, zero-typo meme text deterministically afterward.
 */
export function buildMemeScenePrompt(input: BuildMemeScenePromptInput): string {
  const cleanScene = input.scene.replace(/\s+/g, " ").trim();
  const layoutHint =
    input.layout === "two_panel"
      ? "Compose as a clean vertical two-panel split scene (top half showing the first situation, bottom half showing the contrasting reality, separated by a crisp thin divider line) with clear breathing room at the top of each half."
      : input.layout === "overlay"
        ? "Frame the main expressive subject in the center third with slightly darker, uncluttered space near the top and bottom edges so caption text reads cleanly."
        : "Compose as a single expressive, punchy editorial cartoon or candid photographic meme reaction scene filling the entire frame edge-to-edge.";

  const palette = input.brandPaletteHint?.trim()
    ? `Subtle visual feel: ${input.brandPaletteHint.trim()}.`
    : "Clean, high-contrast modern editorial illustration or candid photography look.";

  return [
    `Expressive internet-native meme visual scene: ${cleanScene}.`,
    layoutHint,
    palette,
    "CRITICAL: Draw ZERO text, ZERO letters, ZERO numbers, ZERO speech bubbles, ZERO captions, ZERO logos, ZERO watermarks, ZERO grey browser frames, and ZERO real named celebrities or copyrighted movie characters anywhere in the image.",
  ].join(" ");
}

function escapePango(value: string): string {
  return value
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Word-wraps a meme caption cleanly without breaking words awkwardly or
 * overflowing the horizontal margin. Caps at `maxLines` with clean ellipsis
 * only if an extreme outlier arrives.
 */
export function wrapMemeLines(
  raw: string,
  maxCharsPerLine: number,
  maxLines = 4,
): string[] {
  const paragraphs = raw
    .split(/\r?\n+/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (paragraphs.length === 0) return [];
  const lines: string[] = [];

  for (let pIndex = 0; pIndex < paragraphs.length; pIndex += 1) {
    const words = paragraphs[pIndex]!.split(" ");
    let current = "";
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i]!;
      if (!current) {
        current = word;
        continue;
      }
      if (current.length + 1 + word.length <= maxCharsPerLine) {
        current = `${current} ${word}`;
      } else {
        if (lines.length === maxLines - 1) {
          const rest = [
            current,
            ...words.slice(i),
            ...paragraphs.slice(pIndex + 1),
          ]
            .filter(Boolean)
            .join(" ");
          if (rest.length <= maxCharsPerLine + 6) {
            lines.push(rest);
          } else {
            lines.push(
              `${rest.slice(0, Math.max(8, maxCharsPerLine - 1)).trimEnd()}...`,
            );
          }
          return lines;
        }
        lines.push(current);
        current = word;
      }
    }
    if (current) {
      if (lines.length === maxLines - 1 && pIndex < paragraphs.length - 1) {
        const rest = [current, ...paragraphs.slice(pIndex + 1)].join(" ");
        lines.push(
          rest.length <= maxCharsPerLine + 6
            ? rest
            : `${rest.slice(0, Math.max(8, maxCharsPerLine - 1)).trimEnd()}...`,
        );
        return lines;
      }
      lines.push(current);
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

const TWO_PANEL_CUE_RE =
  /\b(two[- ]panel|split[- ]panel|expectation\s+vs\.?\s+reality|before\s+vs\.?\s+after|top\s+panel|bottom\s+panel|first\s+panel|second\s+panel|left\s+vs\.?\s+right|vs\.?\s+reality)\b|\bon the left\b[\s\S]{0,160}\bon the right\b/i;

/**
 * Picks a modern meme layout deterministically from the piece's visual
 * description and headline. Returns `two_panel` for explicit comparisons and
 * defaults to `top_bar` (modern X/LI/IG editorial meme) everywhere else.
 * Explicit `overlay` remains supported only when passed directly.
 */
export function chooseMemeLayout(input: {
  visual?: string | null;
  headline?: string | null;
  title?: string | null;
  draft?: string | null;
}): CmoMemeLayout {
  const combined = `${input.visual ?? ""} ${input.headline ?? ""} ${input.title ?? ""}`;
  if (TWO_PANEL_CUE_RE.test(combined)) return "two_panel";
  return "top_bar";
}

function cleanFallbackCaption(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

const MEME_TRAILER_LINE_RE =
  /^https?:|^#|^(?:link in|learn more|read more|sign up)\b/i;

/**
 * Extracts crisp top/bottom meme captions from a post's draft (falling back
 * cleanly to a single-line top bar or headline/title when a draft has no
 * newline so humor posts never deadlock media attachment).
 */
export function deriveMemeCaptions(input: {
  layout: CmoMemeLayout;
  headline?: string | null;
  draft?: string | null;
  title?: string | null;
}): { topText: string; bottomText: string | null } {
  const [pairedSetup, pairedPayoff] = memeLines(input.draft);
  if (pairedSetup && pairedPayoff) {
    if (input.layout === "top_bar") {
      return { topText: `${pairedSetup}\n${pairedPayoff}`, bottomText: null };
    }
    return { topText: pairedSetup, bottomText: pairedPayoff };
  }

  // `memeLines` returns [] on 1-line or longer drafts; parse lines directly so
  // humanizer/repair single-line edits never stall meme attachment.
  const draftLines = (input.draft ?? "")
    .trim()
    .split(/\r?\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0 && !MEME_TRAILER_LINE_RE.test(line));

  let setup = draftLines[0];
  let payoff = draftLines[1];

  if (setup && !payoff) {
    const sentences = setup
      .split(/(?<=[.?!])\s+/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (sentences.length >= 2) {
      setup = sentences[0]!;
      payoff = sentences.slice(1).join(" ");
    } else if (input.layout === "top_bar") {
      return { topText: setup, bottomText: null };
    } else {
      const lead =
        cleanFallbackCaption(input.headline) ||
        cleanFallbackCaption(input.title);
      if (lead && lead.toLowerCase() !== setup.toLowerCase()) {
        return { topText: lead, bottomText: setup };
      }
      return { topText: setup, bottomText: null };
    }
  }

  if (!setup) {
    const fallback =
      cleanFallbackCaption(input.headline) || cleanFallbackCaption(input.title);
    if (!fallback) {
      throw new Error(
        "A meme needs a draft, headline, or title to render captions.",
      );
    }
    return { topText: fallback, bottomText: null };
  }

  // Modern top_bar meme: preserve the setup/payoff line break.
  if (input.layout === "top_bar") {
    return { topText: `${setup}\n${payoff}`, bottomText: null };
  }
  return { topText: setup, bottomText: payoff ?? null };
}

interface RasterizedText {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * Rasterizes meme typography through Pango with our bundled Inter TTF fontfile
 * so Linux serverless runtimes (which lack a system Fontconfig catalog) render
 * crisp glyphs instead of missing-font tofu bars.
 */
async function rasterizeMemeText(input: {
  lines: readonly string[];
  fontSize: number;
  maxWidth: number;
  maxHeight?: number;
  color: string;
  alpha?: string;
  align?: "left" | "centre" | "right";
  regular?: boolean;
}): Promise<RasterizedText | null> {
  const cleaned = input.lines.map(escapePango).filter(Boolean);
  if (cleaned.length === 0) return null;
  const fontfile = interFont(input.regular === true);
  const weight = input.regular ? "" : "Bold ";
  const tracking = input.regular ? 0 : -Math.round(input.fontSize * 20);
  const alphaAttr = input.alpha ? ` alpha="${input.alpha}"` : "";
  const markup = `<span foreground="${input.color}"${alphaAttr} letter_spacing="${tracking}">${cleaned.join("\n")}</span>`;
  let pipeline = sharp({
    text: {
      text: markup,
      font: `Inter ${weight}${Math.round(input.fontSize)}`,
      fontfile,
      width: Math.max(1, Math.floor(input.maxWidth)),
      wrap: "word",
      align: input.align ?? "left",
      rgba: true,
    },
  });
  if (input.maxHeight) {
    pipeline = pipeline.resize(
      Math.max(1, Math.floor(input.maxWidth)),
      Math.max(1, Math.floor(input.maxHeight)),
      { fit: "inside", withoutEnlargement: true },
    );
  }
  const { data, info } = await pipeline
    .png()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function buildBrandTagOverlays(
  width: number,
  height: number,
  brandTag: string | null | undefined,
  options: { marginX?: number; marginY?: number; scale?: number } = {},
): Promise<OverlayOptions[]> {
  const trimmed = brandTag?.trim();
  if (!trimmed) return [];
  const fontSize = Math.max(15, Math.round(width * (options.scale ?? 0.018)));
  const marginX = options.marginX ?? 20;
  const marginY = options.marginY ?? 14;
  const maxWidth = Math.max(80, Math.round(width * 0.45));
  const [shadow, fill] = await Promise.all([
    rasterizeMemeText({
      lines: [trimmed],
      fontSize,
      maxWidth,
      color: "#000000",
      alpha: "70%",
      align: "right",
      regular: false,
    }),
    rasterizeMemeText({
      lines: [trimmed],
      fontSize,
      maxWidth,
      color: "#ffffff",
      alpha: "82%",
      align: "right",
      regular: false,
    }),
  ]);
  if (!fill) return [];
  const left = Math.max(0, width - marginX - fill.width);
  const top = Math.max(0, height - marginY - fill.height);
  const layers: OverlayOptions[] = [];
  if (shadow) {
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
      [1, 1],
    ] as const) {
      layers.push({
        input: shadow.data,
        left: Math.max(0, left + dx),
        top: Math.max(0, top + dy),
      });
    }
  }
  layers.push({ input: fill.data, left, top });
  return layers;
}

function buildTopBarBackgroundSvg(input: {
  width: number;
  barHeight: number;
  theme: "light" | "dark";
}): Buffer {
  const bg = input.theme === "dark" ? "#111318" : "#ffffff";
  const border = input.theme === "dark" ? "#262b38" : "#e5e7eb";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${input.width}" height="${input.barHeight}">
    <rect x="0" y="0" width="${input.width}" height="${input.barHeight}" fill="${bg}" />
    <line x1="0" y1="${input.barHeight - 1}" x2="${input.width}" y2="${input.barHeight - 1}" stroke="${border}" stroke-width="2" />
  </svg>`;
  return Buffer.from(svg, "utf8");
}

function buildTwoPanelBackgroundSvg(input: {
  width: number;
  height: number;
  topBarH: number;
  midY: number;
  bottomBarH: number;
  theme: "light" | "dark";
}): Buffer {
  const bg = input.theme === "dark" ? "#111318" : "#ffffff";
  const border = input.theme === "dark" ? "#262b38" : "#d1d5db";
  const renderStripBg = (yOffset: number, barH: number) => {
    if (barH <= 0) return "";
    return `
      <rect x="0" y="${yOffset}" width="${input.width}" height="${barH}" fill="${bg}" fill-opacity="0.96" />
      <line x1="0" y1="${yOffset + barH}" x2="${input.width}" y2="${yOffset + barH}" stroke="${border}" stroke-width="2" />
    `;
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${input.width}" height="${input.height}">
    ${renderStripBg(0, input.topBarH)}
    <line x1="0" y1="${input.midY}" x2="${input.width}" y2="${input.midY}" stroke="${border}" stroke-width="4" />
    ${renderStripBg(input.midY, input.bottomBarH)}
  </svg>`;
  return Buffer.from(svg, "utf8");
}

async function buildOutlinedOverlayLayers(input: {
  lines: readonly string[];
  width: number;
  fontSize: number;
  top: number;
  maxHeight: number;
}): Promise<OverlayOptions[]> {
  if (input.lines.length === 0) return [];
  const upper = input.lines.map((line) => line.toUpperCase());
  const maxWidth = Math.max(80, Math.round(input.width * 0.88));
  const [outline, fill] = await Promise.all([
    rasterizeMemeText({
      lines: upper,
      fontSize: input.fontSize,
      maxWidth,
      maxHeight: input.maxHeight,
      color: "#000000",
      align: "centre",
      regular: false,
    }),
    rasterizeMemeText({
      lines: upper,
      fontSize: input.fontSize,
      maxWidth,
      maxHeight: input.maxHeight,
      color: "#ffffff",
      align: "centre",
      regular: false,
    }),
  ]);
  if (!fill) return [];
  const left = Math.max(0, Math.round((input.width - fill.width) / 2));
  const stroke = Math.max(2, Math.round(input.fontSize * 0.06));
  const layers: OverlayOptions[] = [];
  if (outline) {
    for (const [dx, dy] of [
      [-stroke, -stroke],
      [stroke, -stroke],
      [-stroke, stroke],
      [stroke, stroke],
      [-stroke, 0],
      [stroke, 0],
      [0, -stroke],
      [0, stroke],
    ] as const) {
      layers.push({
        input: outline.data,
        left: Math.max(0, left + dx),
        top: Math.max(0, input.top + dy),
      });
    }
  }
  layers.push({ input: fill.data, left, top: Math.max(0, input.top) });
  return layers;
}

/**
 * Composites deterministic, crisp, zero-typo meme typography onto a text-free
 * visual scene using `sharp` + Pango bundled `Inter` fontfiles (no system
 * fontconfig dependency). Works identically on macOS and Vercel Linux Lambda.
 */
export async function composeMemeImage(
  input: ComposeMemeImageInput,
): Promise<ComposedMemeResult> {
  const meta = await sharp(input.sceneBuffer).metadata();
  const width = meta.width ?? 1024;
  const height = meta.height ?? 1024;
  const theme = input.theme ?? "light";
  const format = input.format ?? "jpeg";

  const encode = async (pipeline: Sharp, outW: number, outH: number) => {
    const buffer =
      format === "png"
        ? await pipeline.png().toBuffer()
        : await pipeline.jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    return {
      buffer,
      width: outW,
      height: outH,
      mimeType: (format === "png" ? "image/png" : "image/jpeg") as
        | "image/png"
        | "image/jpeg",
      layout: input.layout,
    };
  };

  if (input.layout === "top_bar") {
    const fontSize = Math.max(24, Math.round(width * 0.036));
    const paddingX = Math.round(width * 0.05);
    const paddingY = Math.round(fontSize * 0.78);
    const charsPerLine = Math.max(
      24,
      Math.floor((width - paddingX * 2) / (fontSize * 0.56)),
    );
    const lines = wrapMemeLines(input.topText, charsPerLine, 4);
    const fg = theme === "dark" ? "#f5f7fb" : "#111318";
    const textRaster = await rasterizeMemeText({
      lines,
      fontSize,
      maxWidth: width - paddingX * 2,
      color: fg,
      align: "left",
      regular: false,
    });
    const barHeight = textRaster
      ? Math.round(paddingY * 2 + textRaster.height)
      : 0;
    const totalHeight = height + barHeight;

    const composites: OverlayOptions[] = [];
    if (barHeight > 0 && textRaster) {
      composites.push({
        input: buildTopBarBackgroundSvg({ width, barHeight, theme }),
        top: 0,
        left: 0,
      });
      composites.push({
        input: textRaster.data,
        top: paddingY,
        left: paddingX,
      });
    }
    composites.push({ input: input.sceneBuffer, top: barHeight, left: 0 });
    composites.push(
      ...(await buildBrandTagOverlays(width, totalHeight, input.brandTag)),
    );

    const canvas = sharp({
      create: {
        width,
        height: totalHeight,
        channels: 4,
        background:
          theme === "dark"
            ? { r: 17, g: 19, b: 24, alpha: 1 }
            : { r: 255, g: 255, b: 255, alpha: 1 },
      },
    }).composite(composites);

    return encode(canvas, width, totalHeight);
  }

  if (input.layout === "two_panel") {
    const fontSize = Math.max(22, Math.round(width * 0.031));
    const padX = Math.round(width * 0.045);
    const padY = Math.round(fontSize * 0.52);
    const charsPerLine = Math.max(
      26,
      Math.floor((width * 0.91) / (fontSize * 0.56)),
    );
    const topLines = wrapMemeLines(input.topText, charsPerLine, 2);
    const bottomLines = input.bottomText
      ? wrapMemeLines(input.bottomText, charsPerLine, 2)
      : [];
    const fg = theme === "dark" ? "#f5f7fb" : "#111318";
    const maxStripTextH = Math.max(
      fontSize * 2,
      Math.floor(height * 0.28) - padY * 2,
    );
    const [topRaster, bottomRaster, tagLayers] = await Promise.all([
      rasterizeMemeText({
        lines: topLines,
        fontSize,
        maxWidth: width - padX * 2,
        maxHeight: maxStripTextH,
        color: fg,
        align: "left",
        regular: false,
      }),
      rasterizeMemeText({
        lines: bottomLines,
        fontSize,
        maxWidth: width - padX * 2,
        maxHeight: maxStripTextH,
        color: fg,
        align: "left",
        regular: false,
      }),
      buildBrandTagOverlays(width, height, input.brandTag, {
        marginX: 18,
        marginY: 14,
        scale: 0.017,
      }),
    ]);

    const midY = Math.round(height / 2);
    const topBarH = topRaster ? Math.round(padY * 2 + topRaster.height) : 0;
    const bottomBarH = bottomRaster
      ? Math.round(padY * 2 + bottomRaster.height)
      : 0;

    const composites: OverlayOptions[] = [
      {
        input: buildTwoPanelBackgroundSvg({
          width,
          height,
          topBarH,
          midY,
          bottomBarH,
          theme,
        }),
        top: 0,
        left: 0,
      },
    ];
    if (topRaster) {
      composites.push({ input: topRaster.data, top: padY, left: padX });
    }
    if (bottomRaster) {
      composites.push({
        input: bottomRaster.data,
        top: midY + padY,
        left: padX,
      });
    }
    composites.push(...tagLayers);

    const canvas = sharp(input.sceneBuffer).composite(composites);
    return encode(canvas, width, height);
  }

  // Classic top / bottom meme overlay (white bold uppercase with black outline)
  const fontSize = Math.max(28, Math.round(width * 0.044));
  const charsPerLine = Math.max(
    18,
    Math.floor((width * 0.88) / (fontSize * 0.62)),
  );
  const topLines = wrapMemeLines(input.topText, charsPerLine, 2);
  const bottomLines = input.bottomText
    ? wrapMemeLines(input.bottomText, charsPerLine, 2)
    : [];
  const maxBandH = Math.max(fontSize * 2, Math.round(height * 0.28));
  const topY = Math.round(height * 0.05);

  const [topLayers, bottomMeasure, tagLayers] = await Promise.all([
    buildOutlinedOverlayLayers({
      lines: topLines,
      width,
      fontSize,
      top: topY,
      maxHeight: maxBandH,
    }),
    bottomLines.length > 0
      ? rasterizeMemeText({
          lines: bottomLines.map((line) => line.toUpperCase()),
          fontSize,
          maxWidth: Math.max(80, Math.round(width * 0.88)),
          maxHeight: maxBandH,
          color: "#ffffff",
          align: "centre",
          regular: false,
        })
      : Promise.resolve(null),
    buildBrandTagOverlays(width, height, input.brandTag),
  ]);

  const bottomY = bottomMeasure
    ? Math.max(
        Math.round(height * 0.55),
        height - Math.round(height * 0.05) - bottomMeasure.height,
      )
    : height;
  const bottomLayers =
    bottomLines.length > 0
      ? await buildOutlinedOverlayLayers({
          lines: bottomLines,
          width,
          fontSize,
          top: bottomY,
          maxHeight: maxBandH,
        })
      : [];

  const canvas = sharp(input.sceneBuffer).composite([
    ...topLayers,
    ...bottomLayers,
    ...tagLayers,
  ]);
  return encode(canvas, width, height);
}
