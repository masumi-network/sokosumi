import sharp, { type OverlayOptions, type Sharp } from "sharp";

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

function escapeXml(value: string): string {
  return value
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
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const lines: string[] = [];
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
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) {
        // Pack remaining words onto the last line and truncate cleanly if needed.
        const rest = words.slice(i).join(" ");
        if (rest.length <= maxCharsPerLine + 6) {
          lines.push(rest);
        } else {
          lines.push(
            `${rest.slice(0, Math.max(8, maxCharsPerLine - 1)).trimEnd()}...`,
          );
        }
        return lines;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

const TWO_PANEL_CUE_RE =
  /\b(two[- ]panel|split[- ]panel|expectation\s+vs\.?\s+reality|before\s+vs\.?\s+after|top\s+panel|bottom\s+panel|left\s+vs\.?\s+right|vs\.?\s+reality)\b/i;

/**
 * Picks a meme layout deterministically from the piece's visual description,
 * headline, and draft lines. Defaults to `top_bar` (modern X/LI/IG meme) for
 * single-thought captions, `two_panel` for explicit comparisons, and `overlay`
 * for short two-line setup/punchline jokes.
 */
export function chooseMemeLayout(input: {
  visual?: string | null;
  headline?: string | null;
  title?: string | null;
  draft?: string | null;
}): CmoMemeLayout {
  const combined = `${input.visual ?? ""} ${input.headline ?? ""} ${input.title ?? ""}`;
  if (TWO_PANEL_CUE_RE.test(combined)) return "two_panel";
  const lines = (input.draft ?? "")
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (
    lines.length >= 2 &&
    lines[0]!.length <= 58 &&
    lines[1]!.length <= 58 &&
    !/^(q:|a:|me:|them:|client:|founder:)/i.test(lines[0]!)
  ) {
    return "overlay";
  }
  return "top_bar";
}

/**
 * Extracts crisp top/bottom meme captions from a post's draft or brief when a
 * piece does not explicitly pass separate meme lines.
 */
export function deriveMemeCaptions(input: {
  layout: CmoMemeLayout;
  headline?: string | null;
  draft?: string | null;
  title?: string | null;
}): { topText: string; bottomText: string | null } {
  const draftLines = (input.draft ?? "")
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (input.layout === "two_panel" || input.layout === "overlay") {
    if (draftLines.length >= 2) {
      return {
        topText: draftLines[0]!.slice(0, 95),
        bottomText: draftLines[1]!.slice(0, 95),
      };
    }
    const base = (input.headline || input.title || draftLines[0] || "").trim();
    const splitMatch = base.match(/^(.+?)\s+(?:vs\.?|versus)\s+(.+)$/i);
    if (splitMatch) {
      return {
        topText: splitMatch[1]!.trim().slice(0, 80),
        bottomText: splitMatch[2]!.trim().slice(0, 80),
      };
    }
    return { topText: base.slice(0, 95), bottomText: null };
  }

  // Modern top_bar meme: prefer punchy first line(s) up to ~135 chars
  const firstTwo =
    draftLines.length >= 2 &&
    draftLines[0]!.length + draftLines[1]!.length <= 135
      ? `${draftLines[0]} ${draftLines[1]}`
      : (draftLines[0] ?? input.headline ?? input.title ?? "");
  return {
    topText: firstTwo.trim().slice(0, 145),
    bottomText: null,
  };
}

function buildTopBarSvg(input: {
  width: number;
  barHeight: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  paddingX: number;
  paddingY: number;
  theme: "light" | "dark";
}): Buffer {
  const bg = input.theme === "dark" ? "#111318" : "#ffffff";
  const fg = input.theme === "dark" ? "#f5f7fb" : "#111318";
  const border = input.theme === "dark" ? "#262b38" : "#e5e7eb";
  const textEls = input.lines
    .map((line, idx) => {
      const y = input.paddingY + input.fontSize * 0.85 + idx * input.lineHeight;
      return `<text x="${input.paddingX}" y="${Math.round(y)}" font-family="-apple-system, BlinkMacSystemFont, 'Inter', 'Helvetica Neue', Arial, sans-serif" font-size="${input.fontSize}" font-weight="700" fill="${fg}">${escapeXml(line)}</text>`;
    })
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${input.width}" height="${input.barHeight}">
    <rect x="0" y="0" width="${input.width}" height="${input.barHeight}" fill="${bg}" />
    <line x1="0" y1="${input.barHeight - 1}" x2="${input.width}" y2="${input.barHeight - 1}" stroke="${border}" stroke-width="2" />
    ${textEls}
  </svg>`;
  return Buffer.from(svg, "utf8");
}

function buildOverlaySvg(input: {
  width: number;
  height: number;
  topLines: string[];
  bottomLines: string[];
  fontSize: number;
  lineHeight: number;
  brandTag?: string | null;
}): Buffer {
  const strokeWidth = Math.max(6, Math.round(input.fontSize * 0.16));
  const cx = Math.round(input.width / 2);

  const renderGroup = (lines: string[], startY: number) =>
    lines
      .map((line, idx) => {
        const y = Math.round(startY + idx * input.lineHeight);
        return `<text x="${cx}" y="${y}" text-anchor="middle" font-family="Impact, 'Arial Black', 'Helvetica Neue', Arial, sans-serif" font-size="${input.fontSize}" font-weight="900" fill="#ffffff" stroke="#000000" stroke-width="${strokeWidth}" stroke-linejoin="round" paint-order="stroke">${escapeXml(line.toUpperCase())}</text>`;
      })
      .join("");

  const topStartY = Math.round(input.height * 0.06 + input.fontSize * 0.85);
  const bottomBlockHeight = input.bottomLines.length * input.lineHeight;
  const bottomStartY = Math.round(
    input.height -
      input.height * 0.05 -
      bottomBlockHeight +
      input.fontSize * 0.85,
  );

  const tagSvg = input.brandTag?.trim()
    ? `<text x="${input.width - 20}" y="${input.height - 16}" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, 'Inter', Arial, sans-serif" font-size="${Math.max(16, Math.round(input.width * 0.018))}" font-weight="600" fill="#ffffff" fill-opacity="0.72" stroke="#000000" stroke-width="3" paint-order="stroke">${escapeXml(input.brandTag.trim())}</text>`
    : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${input.width}" height="${input.height}">
    ${input.topLines.length > 0 ? renderGroup(input.topLines, topStartY) : ""}
    ${input.bottomLines.length > 0 ? renderGroup(input.bottomLines, bottomStartY) : ""}
    ${tagSvg}
  </svg>`;
  return Buffer.from(svg, "utf8");
}

function buildTwoPanelSvg(input: {
  width: number;
  height: number;
  topLines: string[];
  bottomLines: string[];
  fontSize: number;
  lineHeight: number;
  theme: "light" | "dark";
  brandTag?: string | null;
}): Buffer {
  const bg = input.theme === "dark" ? "#111318" : "#ffffff";
  const fg = input.theme === "dark" ? "#f5f7fb" : "#111318";
  const border = input.theme === "dark" ? "#262b38" : "#d1d5db";
  const padX = Math.round(input.width * 0.045);
  const padY = Math.round(input.fontSize * 0.55);

  const topBarH =
    input.topLines.length > 0
      ? Math.round(padY * 2 + input.topLines.length * input.lineHeight)
      : 0;
  const midY = Math.round(input.height / 2);
  const bottomBarH =
    input.bottomLines.length > 0
      ? Math.round(padY * 2 + input.bottomLines.length * input.lineHeight)
      : 0;

  const renderStrip = (lines: string[], yOffset: number, barH: number) => {
    if (lines.length === 0) return "";
    const texts = lines
      .map((line, idx) => {
        const y = Math.round(
          yOffset + padY + input.fontSize * 0.85 + idx * input.lineHeight,
        );
        return `<text x="${padX}" y="${y}" font-family="-apple-system, BlinkMacSystemFont, 'Inter', 'Helvetica Neue', Arial, sans-serif" font-size="${input.fontSize}" font-weight="700" fill="${fg}">${escapeXml(line)}</text>`;
      })
      .join("");
    return `
      <rect x="0" y="${yOffset}" width="${input.width}" height="${barH}" fill="${bg}" fill-opacity="0.96" />
      <line x1="0" y1="${yOffset + barH}" x2="${input.width}" y2="${yOffset + barH}" stroke="${border}" stroke-width="2" />
      ${texts}
    `;
  };

  const tagSvg = input.brandTag?.trim()
    ? `<text x="${input.width - 18}" y="${input.height - 14}" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, 'Inter', Arial, sans-serif" font-size="${Math.max(15, Math.round(input.width * 0.017))}" font-weight="600" fill="#ffffff" fill-opacity="0.72" stroke="#000000" stroke-width="3" paint-order="stroke">${escapeXml(input.brandTag.trim())}</text>`
    : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${input.width}" height="${input.height}">
    ${renderStrip(input.topLines, 0, topBarH)}
    <line x1="0" y1="${midY}" x2="${input.width}" y2="${midY}" stroke="${border}" stroke-width="4" />
    ${renderStrip(input.bottomLines, midY, bottomBarH)}
    ${tagSvg}
  </svg>`;
  return Buffer.from(svg, "utf8");
}

function buildBrandTagSvg(
  width: number,
  height: number,
  brandTag: string,
): Buffer {
  const fontSize = Math.max(16, Math.round(width * 0.018));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <text x="${width - 20}" y="${height - 16}" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, 'Inter', Arial, sans-serif" font-size="${fontSize}" font-weight="600" fill="#ffffff" fill-opacity="0.72" stroke="#000000" stroke-width="3" paint-order="stroke">${escapeXml(brandTag.trim())}</text>
  </svg>`;
  return Buffer.from(svg, "utf8");
}

/**
 * Composites deterministic, crisp, zero-typo meme typography onto a text-free
 * visual scene using `sharp` + SVG. Works identically on Node.js and Vercel
 * serverless with zero Python/Pillow dependency.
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
    const fontSize = Math.max(26, Math.round(width * 0.038));
    const lineHeight = Math.round(fontSize * 1.3);
    const paddingX = Math.round(width * 0.05);
    const paddingY = Math.round(fontSize * 0.85);
    const charsPerLine = Math.max(
      24,
      Math.floor((width - paddingX * 2) / (fontSize * 0.56)),
    );
    const lines = wrapMemeLines(input.topText, charsPerLine, 4);
    const barHeight =
      lines.length > 0
        ? Math.round(paddingY * 2 + lines.length * lineHeight)
        : 0;
    const totalHeight = height + barHeight;
    const barSvg =
      barHeight > 0
        ? buildTopBarSvg({
            width,
            barHeight,
            lines,
            fontSize,
            lineHeight,
            paddingX,
            paddingY,
            theme,
          })
        : null;

    const composites: OverlayOptions[] = [];
    if (barSvg) {
      composites.push({ input: barSvg, top: 0, left: 0 });
    }
    composites.push({ input: input.sceneBuffer, top: barHeight, left: 0 });
    if (input.brandTag?.trim()) {
      composites.push({
        input: buildBrandTagSvg(width, totalHeight, input.brandTag),
        top: 0,
        left: 0,
      });
    }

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
    const fontSize = Math.max(24, Math.round(width * 0.033));
    const lineHeight = Math.round(fontSize * 1.28);
    const charsPerLine = Math.max(
      26,
      Math.floor((width * 0.91) / (fontSize * 0.56)),
    );
    const topLines = wrapMemeLines(input.topText, charsPerLine, 2);
    const bottomLines = input.bottomText
      ? wrapMemeLines(input.bottomText, charsPerLine, 2)
      : [];
    const overlay = buildTwoPanelSvg({
      width,
      height,
      topLines,
      bottomLines,
      fontSize,
      lineHeight,
      theme,
      brandTag: input.brandTag,
    });
    const canvas = sharp(input.sceneBuffer).composite([
      { input: overlay, top: 0, left: 0 },
    ]);
    return encode(canvas, width, height);
  }

  // Classic top / bottom meme overlay (white bold uppercase with black stroke)
  const fontSize = Math.max(30, Math.round(width * 0.048));
  const lineHeight = Math.round(fontSize * 1.18);
  const charsPerLine = Math.max(
    18,
    Math.floor((width * 0.88) / (fontSize * 0.62)),
  );
  const topLines = wrapMemeLines(input.topText, charsPerLine, 2);
  const bottomLines = input.bottomText
    ? wrapMemeLines(input.bottomText, charsPerLine, 2)
    : [];
  const overlay = buildOverlaySvg({
    width,
    height,
    topLines,
    bottomLines,
    fontSize,
    lineHeight,
    brandTag: input.brandTag,
  });
  const canvas = sharp(input.sceneBuffer).composite([
    { input: overlay, top: 0, left: 0 },
  ]);
  return encode(canvas, width, height);
}
