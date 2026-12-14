import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { runFfmpeg } from "@/lib/ffmpeg";
import {
  type CreativeRenderer,
  stitchContactSheet,
} from "@/lib/image-studio/creative-harness-renderer";
import {
  generateStudioHarnessImage,
  type StudioHarnessModel,
} from "@/lib/image-studio/studio-harness-bridge";
import { VIDEO_LAYOUTS } from "@/lib/image-studio/video-layout";

export const SHORT_VIDEO_WIDTH = 1080;
export const SHORT_VIDEO_HEIGHT = 1920;
export const SHORT_VIDEO_FPS = 24;

export const SHORT_VIDEO_BEAT_KINDS = [
  "studio_scene",
  "website_video_clip",
  "site_capture",
  "html_card",
] as const;
export type ShortVideoBeatKind = (typeof SHORT_VIDEO_BEAT_KINDS)[number];

export interface ShortVideoBeatSpec {
  kind: ShortVideoBeatKind;
  durationSec: number;
  /** Short on-screen headline (3-6 words) rendered inside the 9:16 safe zone. */
  onScreenText?: string | null;
  /** Optional concise supporting line (<= 10 words) inside the safe zone. */
  subline?: string | null;
  /** Optional small kicker tag above the headline (1-3 words). */
  kicker?: string | null;
  /** Art-directed prompt for `studio_scene` beats (strictly wordless scene). */
  scenePrompt?: string | null;
  /** Studio model for `studio_scene` beats (defaults to `mai-image-2-7`). */
  studioModel?: StudioHarnessModel | null;
  /** Registered website video filename (e.g. `video-1.mp4`) for `website_video_clip`. */
  videoAsset?: string | null;
  /** Trim start time in seconds for `website_video_clip`. */
  clipStartSec?: number | null;
  /** Registered website capture filename (e.g. `site-1.png`) for `site_capture`. */
  siteAsset?: string | null;
  /** Full 1080x1920 static HTML document for `html_card` beats. */
  html?: string | null;
}

export interface RenderedShortBeat {
  index: number;
  kind: ShortVideoBeatKind;
  durationSec: number;
  hash: string;
  clipMp4: Buffer;
  keyframePng: Buffer;
  costUsd: number;
  modelUsed?: string;
}

export interface RenderShortVideoBeatsInput {
  beats: readonly ShortVideoBeatSpec[];
  renderer: CreativeRenderer;
  assets: Readonly<Record<string, Buffer>>;
  videoAssets?: Readonly<Record<string, Buffer>>;
  brandColors?: readonly string[];
  businessName?: string;
  voiceoverAudio?: Buffer | null;
  musicAudio?: Buffer | null;
  previousBeats?: ReadonlyMap<string, RenderedShortBeat>;
  /** Called as each beat finishes so partial failures still cache paid beats. */
  onBeatRendered?: (beat: RenderedShortBeat) => void;
  generateStudioScene?: (input: {
    model: StudioHarnessModel;
    prompt: string;
    aspectRatio: string;
  }) => Promise<{ png: Buffer; costUsd: number; model: StudioHarnessModel }>;
  abortSignal?: AbortSignal;
}

export interface RenderShortVideoBeatsResult {
  mp4: Buffer;
  posterPng: Buffer;
  contactSheetPng: Buffer;
  durationSeconds: number;
  beats: RenderedShortBeat[];
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function pickBrandAccent(colors?: readonly string[]): string {
  for (const raw of colors ?? []) {
    const trimmed = raw.trim();
    if (!/^#[0-9a-f]{6}$/i.test(trimmed)) continue;
    const r = Number.parseInt(trimmed.slice(1, 3), 16);
    const g = Number.parseInt(trimmed.slice(3, 5), 16);
    const b = Number.parseInt(trimmed.slice(5, 7), 16);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max - min >= 40) return trimmed;
  }
  return "#22C55E";
}

function pickTextOnColor(hex: string): string {
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.52 ? "#0B0D12" : "#FFFFFF";
}

function beatCacheKey(
  beat: ShortVideoBeatSpec,
  index: number,
  accent: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify({ index, accent, ...beat }))
    .digest("hex");
}

export type ShortVideoLogoAsset =
  | "logo-light.png"
  | "logo-dark.png"
  | "logo.png";

/** Picks the best available brand logo for dark Reel frames, preferring light ink. */
export function pickShortVideoLogoAsset(
  assets: Readonly<Record<string, unknown>>,
): ShortVideoLogoAsset | null {
  if (Object.hasOwn(assets, "logo-light.png")) return "logo-light.png";
  if (Object.hasOwn(assets, "logo-dark.png")) return "logo-dark.png";
  if (Object.hasOwn(assets, "logo.png")) return "logo.png";
  return null;
}

/**
 * Renders a crisp 1080x1920 safe-zone editorial overlay PNG with transparent
 * background above a bottom-weighted editorial gradient scrim, leaving Reels
 * and TikTok chrome zones (`bottom > 1260px`, `right > 900px`, `top < 240px`)
 * completely clear of text.
 */
export function buildOverlayHtml(input: {
  kicker?: string | null;
  headline?: string | null;
  subline?: string | null;
  accent: string;
  logoAsset: ShortVideoLogoAsset | null;
  isFirstBeat: boolean;
}): string {
  const safe = VIDEO_LAYOUTS["9:16"].safe;
  const accentInk = pickTextOnColor(input.accent);
  const kickerHtml = input.kicker?.trim()
    ? `<div class="kicker">${escapeHtml(input.kicker.trim())}</div>`
    : "";
  const headlineHtml = input.headline?.trim()
    ? `<h1 class="headline">${escapeHtml(input.headline.trim())}</h1>`
    : "";
  const sublineHtml = input.subline?.trim()
    ? `<p class="subline">${escapeHtml(input.subline.trim())}</p>`
    : "";
  const needsLightPill =
    input.logoAsset === "logo-dark.png" || input.logoAsset === "logo.png";
  const logoHtml = input.logoAsset
    ? needsLightPill
      ? `<div class="logo-pill"><img class="logo" src="asset:${input.logoAsset}" alt="" /></div>`
      : `<img class="logo" src="asset:${input.logoAsset}" alt="" />`
    : "";

  return `<!doctype html>
<html>
<head>
<style>
  html, body {
    width: ${SHORT_VIDEO_WIDTH}px;
    height: ${SHORT_VIDEO_HEIGHT}px;
    margin: 0;
    padding: 0;
    background: transparent !important;
    overflow: hidden;
    font-family: "Inter", sans-serif;
  }
  .frame {
    position: relative;
    width: ${SHORT_VIDEO_WIDTH}px;
    height: ${SHORT_VIDEO_HEIGHT}px;
    background: linear-gradient(
      180deg,
      rgba(7, 9, 13, 0.42) 0%,
      rgba(7, 9, 13, 0.08) 28%,
      rgba(7, 9, 13, 0.12) 48%,
      rgba(7, 9, 13, 0.82) 72%,
      rgba(7, 9, 13, 0.94) 100%
    );
  }
  .top-bar {
    position: absolute;
    top: ${safe.top}px;
    left: ${safe.left}px;
    right: ${SHORT_VIDEO_WIDTH - safe.right}px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .logo-pill {
    display: inline-flex;
    align-items: center;
    padding: 10px 18px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.96);
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
  }
  .logo {
    max-height: 44px;
    max-width: 240px;
    object-fit: contain;
    filter: drop-shadow(0 2px 10px rgba(0, 0, 0, 0.45));
  }
  .logo-pill .logo {
    max-height: 36px;
    filter: none;
  }
  .copy-zone {
    position: absolute;
    left: ${safe.left}px;
    width: ${safe.right - safe.left}px;
    bottom: ${SHORT_VIDEO_HEIGHT - safe.bottom + 24}px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .kicker {
    display: inline-flex;
    align-self: flex-start;
    padding: 10px 20px;
    border-radius: 999px;
    background: ${input.accent};
    color: ${accentInk};
    font-family: "Montserrat", "Inter", sans-serif;
    font-weight: 900;
    font-size: 28px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .headline {
    margin: 0;
    color: #FFFFFF;
    font-family: "Montserrat", "Inter", sans-serif;
    font-weight: 900;
    font-size: ${input.isFirstBeat ? 82 : 72}px;
    line-height: 1.02;
    letter-spacing: -0.025em;
    text-shadow: 0 6px 26px rgba(0, 0, 0, 0.55);
  }
  .subline {
    margin: 0;
    color: rgba(255, 255, 255, 0.9);
    font-family: "Inter", sans-serif;
    font-weight: 700;
    font-size: 38px;
    line-height: 1.25;
    text-shadow: 0 3px 16px rgba(0, 0, 0, 0.55);
  }
</style>
</head>
<body>
  <div class="frame">
    <div class="top-bar">${logoHtml}</div>
    <div class="copy-zone">
      ${kickerHtml}
      ${headlineHtml}
      ${sublineHtml}
    </div>
  </div>
</body>
</html>`;
}

/** Builds a clean 1080x1920 product-UI spotlight card for a `site_capture` beat. */
function buildSiteCaptureBeatHtml(input: {
  siteAsset: string;
  kicker?: string | null;
  headline?: string | null;
  subline?: string | null;
  accent: string;
  logoAsset: "logo-light.png" | "logo-dark.png" | "logo.png" | null;
}): string {
  const safe = VIDEO_LAYOUTS["9:16"].safe;
  const accentInk = pickTextOnColor(input.accent);
  const needsLightPill =
    input.logoAsset === "logo-dark.png" || input.logoAsset === "logo.png";
  const logoHtml = input.logoAsset
    ? needsLightPill
      ? `<div class="logo-pill"><img class="logo" src="asset:${input.logoAsset}" alt="" /></div>`
      : `<img class="logo" src="asset:${input.logoAsset}" alt="" />`
    : "";
  return `<!doctype html>
<html>
<head>
<style>
  html, body {
    width: ${SHORT_VIDEO_WIDTH}px;
    height: ${SHORT_VIDEO_HEIGHT}px;
    margin: 0;
    background: #0B0D12;
    color: #FFFFFF;
    font-family: "Inter", sans-serif;
    overflow: hidden;
  }
  .wrap {
    position: relative;
    width: 100%;
    height: 100%;
    background: radial-gradient(circle at 20% 15%, ${input.accent}24 0%, #0B0D12 58%);
  }
  .safe-stack {
    position: absolute;
    top: ${safe.top}px;
    left: ${safe.left}px;
    width: ${safe.right - safe.left}px;
    height: ${safe.bottom - safe.top}px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 24px;
  }
  .header {
    display: flex;
    flex-direction: column;
    gap: 16px;
    flex-shrink: 0;
  }
  .logo-pill {
    display: inline-flex;
    align-self: flex-start;
    align-items: center;
    padding: 9px 16px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.96);
    margin-bottom: 4px;
  }
  .logo {
    max-height: 42px;
    max-width: 220px;
    align-self: flex-start;
    object-fit: contain;
    margin-bottom: 4px;
  }
  .logo-pill .logo {
    max-height: 34px;
    margin-bottom: 0;
  }
  .kicker {
    display: inline-flex;
    align-self: flex-start;
    padding: 9px 18px;
    border-radius: 999px;
    background: ${input.accent};
    color: ${accentInk};
    font-family: "Montserrat", "Inter", sans-serif;
    font-weight: 900;
    font-size: 26px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .headline {
    margin: 0;
    font-family: "Montserrat", "Inter", sans-serif;
    font-weight: 900;
    font-size: 62px;
    line-height: 1.04;
    letter-spacing: -0.025em;
  }
  .bezel {
    flex: 1 1 auto;
    min-height: 360px;
    max-height: 540px;
    border-radius: 28px;
    overflow: hidden;
    border: 2px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 32px 80px rgba(0, 0, 0, 0.65);
    background: #141822;
  }
  .bezel img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: top center;
  }
  .subline {
    margin: 0;
    font-size: 32px;
    font-weight: 700;
    line-height: 1.25;
    color: rgba(255, 255, 255, 0.88);
    flex-shrink: 0;
  }
</style>
</head>
<body>
  <div class="wrap">
    <div class="safe-stack">
      <div class="header">
        ${logoHtml}
        ${input.kicker?.trim() ? `<div class="kicker">${escapeHtml(input.kicker.trim())}</div>` : ""}
        ${input.headline?.trim() ? `<h1 class="headline">${escapeHtml(input.headline.trim())}</h1>` : ""}
      </div>
      <div class="bezel">
        <img src="asset:${escapeHtml(input.siteAsset)}" alt="" />
      </div>
      ${input.subline?.trim() ? `<p class="subline">${escapeHtml(input.subline.trim())}</p>` : ""}
    </div>
  </div>
</body>
</html>`;
}

/**
 * Turns a single 1080x1920 image into a smooth subtle Ken Burns motion clip
 * (zero static frozen frames!) with exact `durationSec` at 24fps.
 */
async function renderKenBurnsClip(input: {
  workDir: string;
  imagePath: string;
  outputPath: string;
  durationSec: number;
  zoomDirection: "in" | "out";
  overlayPath?: string;
}): Promise<void> {
  const frames = Math.max(24, Math.round(input.durationSec * SHORT_VIDEO_FPS));
  const zoomExpr =
    input.zoomDirection === "in"
      ? `1+0.06*(on/${frames})`
      : `1.06-0.06*(on/${frames})`;
  const baseFilter = `scale=${SHORT_VIDEO_WIDTH * 2}:${SHORT_VIDEO_HEIGHT * 2}:force_original_aspect_ratio=increase,crop=${SHORT_VIDEO_WIDTH * 2}:${SHORT_VIDEO_HEIGHT * 2},zoompan=z='${zoomExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${SHORT_VIDEO_WIDTH}x${SHORT_VIDEO_HEIGHT}:fps=${SHORT_VIDEO_FPS},format=yuv420p`;

  if (input.overlayPath) {
    await runFfmpeg(
      [
        "-y",
        "-i",
        input.imagePath,
        "-i",
        input.overlayPath,
        "-filter_complex",
        `[0:v]${baseFilter}[bg];[1:v]scale=${SHORT_VIDEO_WIDTH}:${SHORT_VIDEO_HEIGHT}[ov];[bg][ov]overlay=0:0:eof_action=repeat,format=yuv420p[v]`,
        "-map",
        "[v]",
        "-t",
        input.durationSec.toFixed(3),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-r",
        String(SHORT_VIDEO_FPS),
        "-pix_fmt",
        "yuv420p",
        "-an",
        input.outputPath,
      ],
      { cwd: input.workDir, timeoutMs: 45_000 },
    );
    return;
  }

  await runFfmpeg(
    [
      "-y",
      "-i",
      input.imagePath,
      "-vf",
      baseFilter,
      "-t",
      input.durationSec.toFixed(3),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-r",
      String(SHORT_VIDEO_FPS),
      "-pix_fmt",
      "yuv420p",
      "-an",
      input.outputPath,
    ],
    { cwd: input.workDir, timeoutMs: 45_000 },
  );
}

/**
 * Trims a harvested website MP4 clip to 1080x1920 24fps and optionally
 * composites the crisp safe-zone HTML typography overlay on top.
 */
async function renderWebsiteVideoClip(input: {
  workDir: string;
  sourceVideoPath: string;
  outputPath: string;
  startSec: number;
  durationSec: number;
  overlayPath?: string;
}): Promise<void> {
  const safeStart =
    Number.isFinite(input.startSec) && input.startSec > 0 ? input.startSec : 0;
  const runClip = async (seekSec: number) => {
    const scaleCrop = `scale=${SHORT_VIDEO_WIDTH}:${SHORT_VIDEO_HEIGHT}:force_original_aspect_ratio=increase,crop=${SHORT_VIDEO_WIDTH}:${SHORT_VIDEO_HEIGHT},fps=${SHORT_VIDEO_FPS},setpts=PTS-STARTPTS`;
    const args = [
      "-y",
      "-protocol_whitelist",
      "file",
      "-stream_loop",
      "-1",
      "-i",
      input.sourceVideoPath,
    ];
    if (seekSec > 0) {
      args.push("-ss", seekSec.toFixed(2));
    }
    if (input.overlayPath) {
      args.push(
        "-protocol_whitelist",
        "file",
        "-i",
        input.overlayPath,
        "-filter_complex",
        `[0:v]${scaleCrop}[bg];[1:v]scale=${SHORT_VIDEO_WIDTH}:${SHORT_VIDEO_HEIGHT}[ov];[bg][ov]overlay=0:0:eof_action=repeat,format=yuv420p[v]`,
        "-map",
        "[v]",
      );
    } else {
      args.push("-vf", `${scaleCrop},format=yuv420p`);
    }
    args.push(
      "-t",
      input.durationSec.toFixed(3),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-r",
      String(SHORT_VIDEO_FPS),
      "-pix_fmt",
      "yuv420p",
      "-an",
      input.outputPath,
    );
    await runFfmpeg(args, { cwd: input.workDir, timeoutMs: 45_000 });
  };

  try {
    await runClip(safeStart);
  } catch (error) {
    if (safeStart > 0) {
      await runClip(0);
      return;
    }
    throw error;
  }
}

async function extractMidKeyframe(
  workDir: string,
  clipPath: string,
  durationSec: number,
  outPngPath: string,
): Promise<Buffer> {
  const midpoint = Math.max(0.2, durationSec * 0.5);
  await runFfmpeg(
    [
      "-y",
      "-ss",
      midpoint.toFixed(2),
      "-i",
      clipPath,
      "-frames:v",
      "1",
      "-q:v",
      "2",
      outPngPath,
    ],
    { cwd: workDir, timeoutMs: 20_000 },
  );
  return await readFile(outPngPath);
}

/**
 * Renders an array of 9:16 beats (mixing Content Studio scenes, real website
 * video clips, product site captures, and Chromium HTML cards), stitches them
 * into a single playable H.264/AAC MP4, and produces a labelled beat-by-beat
 * contact sheet for vision inspection.
 */
export async function renderShortVideoBeats(
  input: RenderShortVideoBeatsInput,
): Promise<RenderShortVideoBeatsResult> {
  if (input.beats.length === 0) {
    throw new Error("Short video requires at least one beat.");
  }
  const workDir = await mkdtemp(path.join(tmpdir(), "cmo-short-harness-"));
  const accent = pickBrandAccent(input.brandColors);
  const logoAsset = pickShortVideoLogoAsset(input.assets);
  const studioGenerator =
    input.generateStudioScene ??
    (async (req: {
      model: StudioHarnessModel;
      prompt: string;
      aspectRatio: string;
    }) => {
      const generated = await generateStudioHarnessImage({
        model: req.model,
        prompt: req.prompt,
        aspectRatio: req.aspectRatio,
        abortSignal: input.abortSignal,
      });
      return {
        png: generated.png,
        costUsd: generated.costUsd,
        model: generated.model,
      };
    });

  try {
    const renderedBeats: RenderedShortBeat[] = [];

    for (const [index, beat] of input.beats.entries()) {
      input.abortSignal?.throwIfAborted();
      const rawDuration = Number.isFinite(beat.durationSec)
        ? beat.durationSec
        : 3.5;
      const durationSec = Math.min(6, Math.max(2, rawDuration));
      const hash = beatCacheKey({ ...beat, durationSec }, index, accent);
      const cached = input.previousBeats?.get(hash);
      const clipPath = path.join(workDir, `beat-${index + 1}.mp4`);

      if (cached) {
        await writeFile(clipPath, cached.clipMp4);
        renderedBeats.push({ ...cached, index });
        continue;
      }

      let costUsd = 0;
      let modelUsed: string | undefined;
      const overlayWanted =
        beat.kind === "studio_scene" || beat.kind === "website_video_clip";
      let overlayPath: string | undefined;
      if (
        overlayWanted &&
        (beat.onScreenText?.trim() ||
          beat.subline?.trim() ||
          beat.kicker?.trim())
      ) {
        const overlayHtml = buildOverlayHtml({
          kicker: beat.kicker,
          headline: beat.onScreenText,
          subline: beat.subline,
          accent,
          logoAsset,
          isFirstBeat: index === 0,
        });
        const overlayRendered = await input.renderer.render({
          width: SHORT_VIDEO_WIDTH,
          height: SHORT_VIDEO_HEIGHT,
          html: overlayHtml,
          assets: input.assets,
          transparent: true,
        });
        overlayPath = path.join(workDir, `beat-${index + 1}-overlay.png`);
        await writeFile(overlayPath, overlayRendered.png);
      }

      if (beat.kind === "website_video_clip") {
        const assetName = beat.videoAsset?.trim() ?? "";
        const videoBytes = input.videoAssets?.[assetName];
        if (!videoBytes) {
          throw new Error(
            `Website video asset "${assetName}" is not registered.`,
          );
        }
        const sourceVideoPath = path.join(workDir, `src-${index + 1}.mp4`);
        await writeFile(sourceVideoPath, videoBytes);
        await renderWebsiteVideoClip({
          workDir,
          sourceVideoPath,
          outputPath: clipPath,
          startSec: beat.clipStartSec ?? 0,
          durationSec,
          overlayPath,
        });
      } else if (beat.kind === "studio_scene") {
        const model = beat.studioModel ?? "mai-image-2-7";
        const scenePrompt = [
          beat.scenePrompt?.trim() ||
            "Cinematic vertical editorial scene with warm directional daylight and rich physical materials.",
          "Strictly wordless full-bleed 9:16 vertical composition. No text, letters, numbers, captions, watermarks or logos anywhere. Leave clean darker tonal space in the lower-middle safe zone for overlaid typography.",
        ].join(" ");
        const generated = await studioGenerator({
          model,
          prompt: scenePrompt,
          aspectRatio: "9:16",
        });
        costUsd = generated.costUsd;
        modelUsed = generated.model;
        const resized = await sharp(generated.png)
          .resize(SHORT_VIDEO_WIDTH, SHORT_VIDEO_HEIGHT, { fit: "cover" })
          .png()
          .toBuffer();
        const scenePath = path.join(workDir, `beat-${index + 1}-scene.png`);
        await writeFile(scenePath, resized);
        await renderKenBurnsClip({
          workDir,
          imagePath: scenePath,
          outputPath: clipPath,
          durationSec,
          zoomDirection: index % 2 === 0 ? "in" : "out",
          overlayPath,
        });
      } else if (beat.kind === "site_capture") {
        const siteName = beat.siteAsset?.trim() ?? "";
        if (!siteName || !Object.hasOwn(input.assets, siteName)) {
          throw new Error(
            `Site capture asset "${siteName}" is not registered.`,
          );
        }
        const cardHtml = buildSiteCaptureBeatHtml({
          siteAsset: siteName,
          kicker: beat.kicker,
          headline: beat.onScreenText,
          subline: beat.subline,
          accent,
          logoAsset,
        });
        const card = await input.renderer.render({
          width: SHORT_VIDEO_WIDTH,
          height: SHORT_VIDEO_HEIGHT,
          html: cardHtml,
          assets: input.assets,
        });
        const cardPath = path.join(workDir, `beat-${index + 1}-site.png`);
        await writeFile(cardPath, card.png);
        await renderKenBurnsClip({
          workDir,
          imagePath: cardPath,
          outputPath: clipPath,
          durationSec,
          zoomDirection: "in",
        });
      } else {
        const cardHtml = beat.html?.trim();
        if (!cardHtml) {
          throw new Error(`Beat ${index + 1} (html_card) requires html.`);
        }
        const card = await input.renderer.render({
          width: SHORT_VIDEO_WIDTH,
          height: SHORT_VIDEO_HEIGHT,
          html: cardHtml,
          assets: input.assets,
        });
        const cardPath = path.join(workDir, `beat-${index + 1}-card.png`);
        await writeFile(cardPath, card.png);
        await renderKenBurnsClip({
          workDir,
          imagePath: cardPath,
          outputPath: clipPath,
          durationSec,
          zoomDirection: index % 2 === 0 ? "in" : "out",
        });
      }

      const keyframePath = path.join(workDir, `beat-${index + 1}-key.png`);
      const keyframePng = await extractMidKeyframe(
        workDir,
        clipPath,
        durationSec,
        keyframePath,
      );
      const clipMp4 = await readFile(clipPath);
      const renderedBeat: RenderedShortBeat = {
        index,
        kind: beat.kind,
        durationSec,
        hash,
        clipMp4,
        keyframePng,
        costUsd,
        ...(modelUsed ? { modelUsed } : {}),
      };
      renderedBeats.push(renderedBeat);
      input.onBeatRendered?.(renderedBeat);
    }

    input.abortSignal?.throwIfAborted();
    const totalDuration = renderedBeats.reduce(
      (sum, b) => sum + b.durationSec,
      0,
    );
    const concatList = renderedBeats
      .map((_, i) => `file 'beat-${i + 1}.mp4'`)
      .join("\n");
    const concatPath = path.join(workDir, "concat.txt");
    await writeFile(concatPath, concatList, "utf8");
    const videoOnlyPath = path.join(workDir, "video-only.mp4");
    await runFfmpeg(
      [
        "-y",
        "-protocol_whitelist",
        "file",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatPath,
        "-c",
        "copy",
        videoOnlyPath,
      ],
      { cwd: workDir, timeoutMs: 45_000 },
    );

    const finalPath = path.join(workDir, "short-final.mp4");
    if (input.voiceoverAudio) {
      const voicePath = path.join(workDir, "voice.audio");
      await writeFile(voicePath, input.voiceoverAudio);
      if (input.musicAudio) {
        const musicPath = path.join(workDir, "music.audio");
        await writeFile(musicPath, input.musicAudio);
        await runFfmpeg(
          [
            "-y",
            "-protocol_whitelist",
            "file",
            "-i",
            videoOnlyPath,
            "-i",
            voicePath,
            "-stream_loop",
            "-1",
            "-i",
            musicPath,
            "-filter_complex",
            `[1:a]aresample=44100,apad,volume=1.0[vo];[2:a]aresample=44100,volume=0.18[mu];[vo][mu]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0[a]`,
            "-map",
            "0:v:0",
            "-map",
            "[a]",
            "-t",
            totalDuration.toFixed(3),
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            finalPath,
          ],
          { cwd: workDir, timeoutMs: 45_000 },
        );
      } else {
        await runFfmpeg(
          [
            "-y",
            "-protocol_whitelist",
            "file",
            "-i",
            videoOnlyPath,
            "-i",
            voicePath,
            "-af",
            "aresample=44100,apad",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-t",
            totalDuration.toFixed(3),
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            finalPath,
          ],
          { cwd: workDir, timeoutMs: 45_000 },
        );
      }
    } else if (input.musicAudio) {
      const musicPath = path.join(workDir, "music.audio");
      await writeFile(musicPath, input.musicAudio);
      await runFfmpeg(
        [
          "-y",
          "-protocol_whitelist",
          "file",
          "-i",
          videoOnlyPath,
          "-stream_loop",
          "-1",
          "-i",
          musicPath,
          "-af",
          "aresample=44100,volume=0.45",
          "-map",
          "0:v:0",
          "-map",
          "1:a:0",
          "-t",
          totalDuration.toFixed(3),
          "-c:v",
          "copy",
          "-c:a",
          "aac",
          "-b:a",
          "128k",
          "-movflags",
          "+faststart",
          finalPath,
        ],
        { cwd: workDir, timeoutMs: 45_000 },
      );
    } else {
      // Clean silent AAC track matching exact duration so every player handles the MP4 cleanly.
      await runFfmpeg(
        [
          "-y",
          "-i",
          videoOnlyPath,
          "-f",
          "lavfi",
          "-t",
          totalDuration.toFixed(3),
          "-i",
          "anullsrc=channel_layout=stereo:sample_rate=44100",
          "-map",
          "0:v:0",
          "-map",
          "1:a:0",
          "-shortest",
          "-c:v",
          "copy",
          "-c:a",
          "aac",
          "-b:a",
          "128k",
          "-movflags",
          "+faststart",
          finalPath,
        ],
        { cwd: workDir, timeoutMs: 45_000 },
      );
    }

    let cursor = 0;
    const sheetTiles = renderedBeats.map((beat, idx) => {
      const start = cursor;
      cursor += beat.durationSec;
      return {
        png: beat.keyframePng,
        label: `Beat ${idx + 1} · ${start.toFixed(1)}-${cursor.toFixed(1)}s (${beat.kind})`,
      };
    });
    const contactSheetPng = await stitchContactSheet(sheetTiles);
    const mp4 = await readFile(finalPath);

    return {
      mp4,
      posterPng: renderedBeats[0]!.keyframePng,
      contactSheetPng,
      durationSeconds: Number(totalDuration.toFixed(2)),
      beats: renderedBeats,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
