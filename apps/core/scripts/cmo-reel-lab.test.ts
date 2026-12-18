/**
 * Makes one real short video for any website on this machine, through the
 * Short Video Piece Harness as production runs it: real site captures, the
 * Brand Cast presenter, the music bed, the voice, both reviewers. No database
 * and no Blob store: the cast, the music and what the brand's last videos
 * used are kept in the output folder, so a second run rotates like a second
 * post would.
 *
 *   REEL_URL=https://www.nmkr.io REEL_BRIEF="..." pnpm cmo:reel-lab
 *
 * REEL_URL     the brand's site (required)
 * REEL_BRIEF   what the video is for; default: introduce the product
 * REEL_PAGES   more pages to capture, comma separated
 * REEL_BRAND   brand name; default: the site's host
 * REEL_FACTS   verified facts, separated by "|"; default: read off the page
 * REEL_CHANNEL instagram (default), tiktok, youtube ...
 * REEL_LANG    en (default)
 * REEL_PRESENTER=0, REEL_MUSIC=0  leave the presenter or the music out
 * REEL_COLOURS  brand colours, comma separated; default: read off the site
 * REEL_LOGO     logo file or URL; default: the logo the site shows
 * REEL_OUT     output folder; default: the system temp folder
 * REEL_MAX_USD spend cap for the video; default 6
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { it } from "vitest";
import { getEnv } from "@/config/env";
import { readBrandVisual } from "@/lib/brand-visual";
import { buildTalkingVideoMusicInput } from "@/lib/image-studio/talking-video";
import { capturePage, MOBILE, withBrowser } from "@/lib/site-capture";
import { speakVoiceover } from "@/lib/soko-bot/voiceover";
import { generateBrandCast } from "@/services/cmo-brand-cast.service";
import {
  pickBrandCastCharacter,
  type StoredBrandCastCharacter,
} from "@/services/cmo-brand-cast-store.service";
import { generateShortVideoHeyGenClips } from "@/services/cmo-short-video-audio.service";
import {
  pickShortVideoClosing,
  runShortVideoPieceHarness,
  type ShortVideoClosing,
} from "@/services/cmo-short-video-harness.service";
import {
  formatUgcGuidance,
  resolveUgcFormatForPiece,
} from "@/services/cmo-ugc-formats.service";

const url = process.env.REEL_URL ?? "";
const host = url ? new URL(url).hostname.replace(/^www\./, "") : "";
const out = join(process.env.REEL_OUT ?? join(tmpdir(), "cmo-reel-lab"), host);
const brandName = process.env.REEL_BRAND ?? host;
const language = process.env.REEL_LANG ?? "en";

interface Past {
  format: string;
  hook: string;
  presenterId: string | null;
  hookTypes: string[];
  exampleSlugs: string[];
  closing?: ShortVideoClosing;
}

function readJson<T>(name: string, fallback: T): T {
  const path = join(out, name);
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as T)
    : fallback;
}

/** The brand's pages on a phone, as the brand capture saves them. */
async function capturePages() {
  const pages = [url, ...(process.env.REEL_PAGES ?? "").split(",")].filter(
    Boolean,
  );
  const assets: Record<string, Buffer> = {};
  const descriptions: Record<string, string> = {};
  let text = "";
  let description = "";
  await withBrowser(async (browser) => {
    for (const page of pages) {
      const shot = await capturePage(browser, page, {
        ...MOBILE,
        scale: 3,
        fullScreens: 3,
        read: true,
      }).catch(() => null);
      if (!shot?.fullPage) continue;
      const { channels } = await sharp(shot.fullPage).stats();
      if (channels.every((channel) => channel.stdev < 2)) continue;
      const name = `mobile-site-${Object.keys(assets).length + 1}.png`;
      assets[name] = await sharp(shot.fullPage).png().toBuffer();
      descriptions[name] =
        `Portrait phone capture, about three screens tall, scrolls like a screen recording (set scrollStartPct to start lower on the page): ${shot.title || page}`;
      writeFileSync(join(out, name.replace(".png", ".jpg")), shot.fullPage);
      text ||= shot.text ?? "";
      description ||= shot.description ?? "";
    }
  });
  return { assets, descriptions, text, description };
}

/** Mean brightness, 0 to 255, of a picture's visible pixels. */
async function brightness(png: Buffer): Promise<number> {
  const { data } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  let seen = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 128) continue;
    sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
    seen += 1;
  }
  return seen ? sum / seen : 255;
}

/** The brand's colours, fonts and logo, read off its site as hiring does. */
async function brandLook() {
  const visual = await readBrandVisual(url);
  const colours = process.env.REEL_COLOURS
    ? process.env.REEL_COLOURS.split(",").map((colour) => colour.trim())
    : visual.colors.slice(0, 5);
  const background = visual.backgroundColor?.replace("#", "") ?? "ffffff";
  const darkSurface =
    /^[0-9a-f]{6}$/i.test(background) &&
    (Number.parseInt(background.slice(0, 2), 16) +
      Number.parseInt(background.slice(2, 4), 16) +
      Number.parseInt(background.slice(4, 6), 16)) /
      3 <
      96;
  const assets: Record<string, Buffer> = {};
  const descriptions: Record<string, string> = {};
  const logo = process.env.REEL_LOGO ?? visual.logoUrl;
  if (logo) {
    try {
      const bytes = /^https?:/.test(logo)
        ? Buffer.from(await (await fetch(logo)).arrayBuffer())
        : readFileSync(logo);
      const png = await sharp(bytes, { density: 300 })
        .resize({ width: 900, withoutEnlargement: true })
        .png()
        .toBuffer();
      // Dark ink reads on a light background, and the other way round.
      const dark = (await brightness(png)) < 128;
      const name = dark ? "logo-dark.png" : "logo-light.png";
      assets[name] = png;
      descriptions[name] = dark
        ? "Official brand logo in dark ink, for light backgrounds"
        : "Official brand logo in light ink, for dark backgrounds";
      writeFileSync(join(out, name), png);
    } catch {
      // A logo that does not load or decode: the video is made without one.
    }
  }
  return {
    colours,
    fonts: visual.fonts.slice(0, 3),
    darkSurface,
    assets,
    descriptions,
  };
}

async function cast(summary: string): Promise<StoredBrandCastCharacter[]> {
  if (process.env.REEL_PRESENTER === "0") return [];
  const saved = readJson<Omit<StoredBrandCastCharacter, "portraitPng">[]>(
    "cast.json",
    [],
  );
  if (saved.length > 0) {
    return saved.map((character) => ({
      ...character,
      poses: {},
      portraitPng: readFileSync(join(out, `cast-${character.id}.png`)),
    }));
  }
  const made = await generateBrandCast({
    businessName: brandName,
    website: url,
    brandSummary: summary,
    count: 3,
    includeExtraPoses: false,
  });
  const characters = made.characters.map(
    ({ id, name, role, gender, voice, vibe, setting, wardrobe, ...rest }) => ({
      id,
      name,
      role,
      gender,
      voice,
      vibe,
      setting,
      wardrobe,
      bestForAngles: rest.bestForAngles,
      portraitPng: rest.portraitPng,
      poses: {},
    }),
  );
  for (const character of characters) {
    writeFileSync(join(out, `cast-${character.id}.png`), character.portraitPng);
  }
  writeFileSync(
    join(out, "cast.json"),
    JSON.stringify(
      characters.map(({ portraitPng: _png, ...character }) => character),
      null,
      2,
    ),
  );
  return characters;
}

async function music(): Promise<Buffer | null> {
  if (process.env.REEL_MUSIC === "0") return null;
  const path = join(out, "music.wav");
  if (existsSync(path)) return readFileSync(path);
  const response = await fetch("https://fal.run/fal-ai/lyria2", {
    method: "POST",
    headers: {
      authorization: `Key ${getEnv().FAL_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(buildTalkingVideoMusicInput()),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) {
    writeFileSync(
      join(out, "music-error.txt"),
      `${response.status} ${await response.text()}`,
    );
    return null;
  }
  const body = (await response.json()) as { audio?: { url?: string } };
  if (!body.audio?.url) {
    writeFileSync(join(out, "music-error.txt"), JSON.stringify(body));
    return null;
  }
  const bytes = Buffer.from(await (await fetch(body.audio.url)).arrayBuffer());
  writeFileSync(path, bytes);
  return bytes;
}

it.skipIf(!url)("makes one short video", { timeout: 1_800_000 }, async () => {
  mkdirSync(out, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const log: string[] = [];
  try {
    const site = await capturePages();
    const summary = (site.description || site.text).slice(0, 600) || brandName;
    const facts = process.env.REEL_FACTS
      ? process.env.REEL_FACTS.split("|").map((fact) => fact.trim())
      : [
          ...new Set(
            `${site.description}\n${site.text}`
              .split(/\n+|(?<=[.!?])\s+/)
              .map((line) => line.trim())
              .filter((line) => line.length >= 30 && line.length <= 220),
          ),
        ].slice(0, 14);
    const brief =
      process.env.REEL_BRIEF ??
      `Short video that shows a stranger what ${brandName} does and who it is for.`;
    const past = readJson<Past[]>("history.json", []);
    const [characters, musicAudio, look] = await Promise.all([
      cast(summary),
      music(),
      brandLook(),
    ]);
    const assets = { ...site.assets, ...look.assets };
    const character = pickBrandCastCharacter(
      characters,
      stamp,
      null,
      past.flatMap((video) => (video.presenterId ? [video.presenterId] : [])),
    );
    const closing = pickShortVideoClosing({
      hasCharacter: Boolean(character),
      hasPhonePage: Object.keys(site.assets).length > 0,
      recent: past.flatMap((video) => video.closing ?? []),
    });
    const ugcFormat = await resolveUgcFormatForPiece({
      brief,
      brandContext: `${brandName}\n${summary}`,
      language,
      hasCharacter: Boolean(character),
      hasWebsiteVideo: false,
      recentFormatIds: past.slice(0, 2).map((video) => video.format),
      recentHookTypes: past
        .slice(0, 3)
        .flatMap((video) => video.hookTypes.slice(0, 1)),
      recentExampleSlugs: past.flatMap((video) => video.exampleSlugs),
    });
    log.push(
      `brief: ${brief}`,
      `facts:\n${facts.map((fact) => `- ${fact}`).join("\n")}`,
      `captures: ${Object.keys(site.assets).join(", ") || "none"}`,
      `look: ${look.colours.join(" ") || "no colours"}, ${look.fonts.join(", ") || "no fonts"}, ${look.darkSurface ? "dark" : "light"} surface, ${Object.keys(look.assets).join(", ") || "no logo"}`,
      `presenter: ${character ? `${character.id} (${character.voice})` : "none"}`,
      `music: ${musicAudio ? "yes" : "no"}`,
      `format: ${ugcFormat.id}`,
      `closing: ${closing}`,
      formatUgcGuidance(ugcFormat),
    );
    const result = await runShortVideoPieceHarness({
      jobId: `lab-${stamp}`,
      brief,
      channel: process.env.REEL_CHANNEL ?? "instagram",
      languageCode: language,
      verifiedFacts: facts,
      recentHooks: past.map((video) => video.hook),
      closing,
      brand: {
        businessName: brandName,
        website: url,
        brandSummary: summary,
        contentLanguage: language,
        colours: look.colours,
        fonts: look.fonts,
        darkSurface: look.darkSurface,
      },
      ugcFormat,
      brandCharacter: character,
      assets,
      assetDescriptions: { ...site.descriptions, ...look.descriptions },
      musicAudio,
      maxUsd: Number(process.env.REEL_MAX_USD ?? 6),
      prepareVoiceover: async ({ voiceover, character: chosen }) => {
        const tts = await speakVoiceover({
          text: voiceover,
          ...(chosen?.voice ? { voice: chosen.voice } : {}),
          languageCode: language,
        });
        const voiceoverAudio = Buffer.from(tts.bytes);
        return {
          voiceoverAudio,
          durationSeconds:
            tts.durationSeconds ?? voiceoverAudio.byteLength / 16_000,
          wordTimings: tts.words,
          sentenceTimings: tts.sentences,
          costUsd: tts.costUsd,
        };
      },
      prepareAudioAndCharacter: async ({
        usesTalkingCharacter,
        talkingWindows,
        clipCache,
        character: chosen,
        existingVoiceover,
      }) => {
        if (
          !usesTalkingCharacter ||
          !chosen?.portraitPng ||
          !existingVoiceover ||
          talkingWindows.length === 0
        ) {
          return { musicAudio, costUsd: 0 };
        }
        const clips = await generateShortVideoHeyGenClips({
          portraitPng: chosen.portraitPng,
          voiceoverMp3: existingVoiceover.audio,
          voiceoverDurationSec: existingVoiceover.durationSeconds,
          talkingWindows,
          clipCache,
        });
        return {
          musicAudio,
          talkingCharacterClips: clips.clips,
          costUsd: clips.costUsd,
        };
      },
    });
    writeFileSync(join(out, `${stamp}.mp4`), result.mp4);
    writeFileSync(join(out, `${stamp}-sheet.png`), result.contactSheetPng);
    writeFileSync(
      join(out, "history.json"),
      JSON.stringify(
        [
          {
            format: ugcFormat.id,
            hook: result.script.hook,
            presenterId: character?.id ?? null,
            closing: result.closing,
            hookTypes: (ugcFormat.liveExamples ?? []).flatMap((example) =>
              example.hookType ? [example.hookType] : [],
            ),
            exampleSlugs: (ugcFormat.liveExamples ?? []).map(
              (example) => example.slug,
            ),
          } satisfies Past,
          ...past,
        ].slice(0, 8),
        null,
        2,
      ),
    );
    log.push(
      `seconds: ${result.durationSeconds}`,
      `usd: ${result.totalUsd.toFixed(2)}`,
      `script: ${JSON.stringify(result.script, null, 2)}`,
      `manifest: ${JSON.stringify(result.manifest, null, 2)}`,
    );
  } catch (error) {
    log.push(`FAILED: ${error instanceof Error ? error.stack : String(error)}`);
  }
  writeFileSync(join(out, `${stamp}.txt`), log.join("\n\n"));
});
