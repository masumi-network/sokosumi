/**
 * Makes one real commercial for any website on this machine, with the parts
 * production uses: the site's phone page, the direction, each shot with its
 * inspection and review, the voice, the score, the edit and the finished-film
 * review. No database and no Blob store: everything is kept in the output
 * folder, and FILM_REUSE cuts the film again from a run's saved shots without
 * paying for them twice.
 *
 *   FFMPEG_PATH=/path/to/ffmpeg-with-libass \
 *   FILM_URL=https://www.nmkr.io FILM_BRIEF="..." pnpm cmo:commercial-lab
 *
 * FILM_URL      the brand's site (required)
 * FILM_BRIEF    what the film is for; default: launch the product
 * FILM_BRAND    brand name; default: the site's host
 * FILM_PRODUCT  product name shown over the demo; default: the brand
 * FILM_CTA      the closing action
 * FILM_SECONDS  30 (default) or 15
 * FILM_ASPECT   16:9 (default) or 9:16
 * FILM_COLORS   brand colours, comma separated hex; default: read off the site
 * FILM_LOGO     address or file of the logo; default: read off the site
 * FILM_REUSE    a run's folder, by name or full path: cut it again from its saved
 *               shots; to change its logo, replace the `logo` file in it
 * FILM_OUT      output folder; default: the system temp folder
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "vitest";
import { readBrandVisual } from "@/lib/brand-visual";
import { runFfmpeg } from "@/lib/ffmpeg";
import {
  advanceFilm,
  briefSchema,
  commercialEdit,
  commercialShots,
  FILM_FPS,
  type Film,
  filmCredits,
  nextTake,
} from "@/lib/image-studio/commercial-board";
import {
  directCommercial,
  reviewCommercialTake,
} from "@/lib/image-studio/commercial-direction";
import { renderCommercial } from "@/lib/image-studio/commercial-edit";
import { commercialReviewBlocker } from "@/lib/image-studio/commercial-review";
import {
  downloadMedia,
  fetchQueueResult,
  fetchQueueStatus,
  submitToQueue,
  uploadReference,
} from "@/lib/image-studio/fal-client";
import {
  buildTalkingVideoMusicInput,
  TALKING_VIDEO_MUSIC_ENDPOINT,
} from "@/lib/image-studio/talking-video";
import {
  captureTalkingVideoSitePage,
  fitEndCardLogo,
  siteAddress,
} from "@/lib/image-studio/talking-video-brand";
import type { SpokenWord } from "@/lib/image-studio/talking-video-edit";
import { buildFalVideoInput } from "@/lib/image-studio/video-model";
import { inspectTake } from "@/lib/image-studio/video-review";
import { capturePage, MOBILE, withBrowser } from "@/lib/site-capture";
import { speakVoiceover } from "@/lib/soko-bot/voiceover";

const url = process.env.FILM_URL ?? "";
const host = url ? new URL(url).hostname.replace(/^www\./, "") : "";
const root = join(
  process.env.FILM_OUT ?? join(tmpdir(), "cmo-commercial-lab"),
  host,
);
const brandName = process.env.FILM_BRAND ?? host;
const MAX_MEDIA_BYTES = 200_000_000;

async function fal(model: string, input: Record<string, unknown>) {
  const sent = await submitToQueue({ model, input, webhookUrl: null });
  if (sent.kind !== "queued")
    throw new Error(`fal did not queue ${model}: ${sent.message}`);
  for (let waited = 0; waited < 600_000; waited += 5_000) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const status = await fetchQueueStatus({
      model,
      requestId: sent.requestId,
    });
    if (status.kind === "error") throw new Error(status.message);
    if (status.kind !== "completed") continue;
    const result = await fetchQueueResult({
      model,
      requestId: sent.requestId,
    });
    if (result.kind === "error") throw new Error(result.message);
    if (result.kind !== "media") continue;
    const media = await downloadMedia(result.media[0]!.url, MAX_MEDIA_BYTES);
    return (media as { bytes: Uint8Array }).bytes;
  }
  throw new Error(`fal took too long for ${model}`);
}

/** Everything a film is cut from, as one run saved it. */
interface Saved {
  film: Film;
  words: SpokenWord[];
  brandText: string;
}

async function shoot(dir: string): Promise<Saved> {
  const brief = briefSchema.parse({
    prompt:
      process.env.FILM_BRIEF ??
      `Launch film that shows a stranger what ${brandName} does and who it is for.`,
    ...(process.env.FILM_PRODUCT ? { product: process.env.FILM_PRODUCT } : {}),
    ...(process.env.FILM_CTA ? { cta: process.env.FILM_CTA } : {}),
    durationSeconds: Number(process.env.FILM_SECONDS ?? 30),
    aspectRatio: process.env.FILM_ASPECT ?? "16:9",
  });
  const page = await captureTalkingVideoSitePage(
    url,
    brief.aspectRatio === "16:9" ? "desktop" : "phone",
  );
  if (!page) throw new Error("The site's page could not be captured");
  writeFileSync(join(dir, "page.jpg"), page);
  const read = await withBrowser((browser) =>
    capturePage(browser, url, { ...MOBILE, read: true }),
  ).catch(() => null);
  const brandText = [brandName, read?.description, read?.text]
    .filter(Boolean)
    .join("\n");
  // The look production reads off the Project: its colours and its logo.
  const visual = await readBrandVisual(url);
  const colors = process.env.FILM_COLORS
    ? process.env.FILM_COLORS.split(",").map((color) => color.trim())
    : visual.colors.slice(0, 5);
  const logoAddress = process.env.FILM_LOGO ?? visual.logoUrl;
  if (logoAddress) {
    const logo = /^https?:/.test(logoAddress)
      ? await fetch(logoAddress).then(
          async (response) =>
            response.ok ? Buffer.from(await response.arrayBuffer()) : null,
          () => null,
        )
      : readFileSync(logoAddress);
    if (logo) writeFileSync(join(dir, "logo"), logo);
  }
  const { story, planningTokens } = await directCommercial(
    brief,
    brandText,
    colors,
    true,
  );
  const film: Film = {
    brief,
    story,
    colors,
    planningTokens,
    preview: "local",
    processing: false,
    takes: [nextTake(brief, story, "hero")],
  };
  const spoken = await speakVoiceover({
    text: story.narration,
    languageCode: story.languageCode,
  });
  writeFileSync(join(dir, "voice.mp3"), spoken.bytes);
  const words = spoken.words.map(({ word, start, end }) => ({
    text: word,
    start,
    end,
  }));
  const voiceLimit =
    commercialEdit(brief.durationSeconds).find(
      (cut) => cut.source === "payoff",
    )!.start / FILM_FPS;
  if (!words.length || words.at(-1)!.end > voiceLimit)
    throw new Error("The narration leaves no room for the payoff");

  for (
    let take: Film["takes"][number] | null = film.takes[0]!;
    take;
    take = advanceFilm(film)
  ) {
    const shot = commercialShots(brief.durationSeconds).find(
      (candidate) => candidate.name === take.name,
    )!;
    const reference =
      take.name === "payoff" && film.reference
        ? readFileSync(film.reference)
        : undefined;
    const bytes = await fal(
      take.model,
      buildFalVideoInput(shot.model, {
        prompt: take.prompt,
        settings: { ...shot.settings, aspectRatio: brief.aspectRatio },
        imageUrl: reference
          ? await uploadReference({
              bytes: reference,
              contentType: "image/png",
              fileName: "hero.png",
            })
          : null,
      }),
    );
    const name = `take-${film.takes.length}-${take.name}`;
    const inspected = await inspectTake(bytes, brief.aspectRatio);
    if ("defect" in inspected) {
      take.defect = inspected.defect;
      continue;
    }
    writeFileSync(join(dir, `${name}-sheet.jpg`), inspected.sheet);
    Object.assign(
      take,
      await reviewCommercialTake(take, inspected.sheet, reference, {
        isCmo: true,
      }),
    );
    if (take.defect) continue;
    take.path = join(dir, `${name}.mp4`);
    writeFileSync(take.path, bytes);
    if (take.name === "hero") {
      film.reference = join(dir, "hero.png");
      writeFileSync(film.reference, inspected.reference);
    }
  }
  writeFileSync(
    join(dir, "music.wav"),
    await fal(TALKING_VIDEO_MUSIC_ENDPOINT, {
      ...buildTalkingVideoMusicInput(),
      prompt: `${story.music}. Instrumental only, space for dialogue, no vocals.`,
    }),
  );
  const saved = { film, words, brandText };
  writeFileSync(join(dir, "film.json"), JSON.stringify(saved, null, 2));
  return saved;
}

it.skipIf(!url)("makes one commercial", { timeout: 2_400_000 }, async () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = resolve(root, process.env.FILM_REUSE ?? stamp);
  mkdirSync(dir, { recursive: true });
  const log: string[] = [];
  try {
    const { film, words } = existsSync(join(dir, "film.json"))
      ? (JSON.parse(readFileSync(join(dir, "film.json"), "utf8")) as Saved)
      : await shoot(dir);
    const logo = existsSync(join(dir, "logo"))
      ? readFileSync(join(dir, "logo"))
      : null;
    const footage: Partial<Record<Film["takes"][number]["name"], Uint8Array>> =
      {};
    for (const take of film.takes)
      if (take.path) footage[take.name] = readFileSync(take.path);
    const mp4 = await renderCommercial(
      {
        brief: film.brief,
        story: film.story,
        colors: film.colors,
        brand: brandName,
        pictures: [],
        page: readFileSync(join(dir, "page.jpg")),
        card: logo
          ? { ...(await fitEndCardLogo(logo)), text: siteAddress(url) ?? host }
          : null,
      },
      {
        footage,
        music: readFileSync(join(dir, "music.wav")),
        voice: readFileSync(join(dir, "voice.mp3")),
        words,
      },
    );
    const cut = `cut-${stamp}`;
    writeFileSync(join(dir, `${cut}.mp4`), mp4);
    await runFfmpeg(
      [
        "-i",
        `${cut}.mp4`,
        "-vf",
        `fps=1/2,scale=216:-2,tile=${Math.ceil(film.brief.durationSeconds / 2)}x1`,
        "-frames:v",
        "1",
        `${cut}-frames.png`,
      ],
      { cwd: dir, timeoutMs: 60_000 },
    );
    log.push(
      `story: ${JSON.stringify(film.story, null, 2)}`,
      `takes: ${film.takes
        .map(
          (take) =>
            `${take.name}${take.defect ? ` REJECTED (${take.defect})` : ""}`,
        )
        .join(", ")}`,
      `brand look: colours ${film.colors.join(", ") || "none"}; logo ${logo ? "yes" : "no"}`,
      `credits: ${filmCredits(film)}`,
      `review blocker: ${(await commercialReviewBlocker(film, mp4)) ?? "none"}`,
    );
  } catch (error) {
    log.push(`FAILED: ${error instanceof Error ? error.stack : String(error)}`);
  }
  writeFileSync(join(dir, `log-${stamp}.txt`), log.join("\n\n"));
});
