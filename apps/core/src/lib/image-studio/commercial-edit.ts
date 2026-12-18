import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captionFontsDir, runFfmpeg } from "@/lib/ffmpeg";
import {
  type CommercialBrief,
  commercialEdit,
  FILM_FPS,
  type Story,
  type Take,
} from "./commercial-board";
import type { TalkingVideoEndCard } from "./talking-video-brand";
import {
  filterPath,
  type SpokenWord,
  talkingVideoCaptionAccent,
  talkingVideoSubtitles,
  videoCaptions,
  videoMusicMix,
} from "./talking-video-edit";
import { VIDEO_LAYOUTS } from "./video-layout";
import { verifyVideoMaster } from "./video-review";

interface Sources {
  brief: CommercialBrief;
  story: Story;
  colors: string[];
  brand: string;
  pictures: Uint8Array[];
  page: Uint8Array | null;
  card: TalkingVideoEndCard | null;
}

interface Master {
  footage: Partial<Record<Take, Uint8Array>>;
  music: Uint8Array;
  voice: Uint8Array;
  words: SpokenWord[];
}

/** Builds composited picture/page plates and the logo end card for a commercial edit. */
export async function plates(input: Sources) {
  const { default: sharp } = await import("sharp");
  const { frame, safe, endCard } = VIDEO_LAYOUTS[input.brief.aspectRatio];
  const accent =
    input.colors.find((c) => /^#[0-9a-f]{6}$/i.test(c)) ?? "#222222";
  const background = (color: string) =>
    sharp({ create: { ...frame, channels: 3, background: color } });
  const result: Buffer[] = [];
  const placeWidth = Math.max(1, safe.right - safe.left - 40);
  const placeHeight = Math.max(1, safe.bottom - safe.top - 420);
  const place = async (image: ReturnType<typeof sharp>, color: string) => {
    const { data, info } = await image
      .resize({
        width: placeWidth,
        height: placeHeight,
        fit: "inside",
      })
      .png()
      .toBuffer({ resolveWithObject: true });
    result.push(
      await background(color)
        .composite([
          {
            input: data,
            top: Math.max(
              0,
              Math.min(
                frame.height - info.height,
                Math.round((safe.top + safe.bottom - info.height) / 2),
              ),
            ),
            left: Math.max(
              0,
              Math.min(
                frame.width - info.width,
                Math.round((safe.left + safe.right - info.width) / 2),
              ),
            ),
          },
        ])
        .png()
        .toBuffer(),
    );
  };
  for (const image of input.pictures) {
    try {
      await place(sharp(image).rotate(), accent);
    } catch {
      // Skip an unreadable product picture if another picture or page plate succeeds.
    }
  }
  if (input.page && result.length < 3) {
    try {
      const page = sharp(input.page);
      const { height = 0, width = 0 } = await page.metadata();
      if (width >= 1 && height >= 2) {
        const half = Math.max(
          1,
          Math.floor(Math.min(frame.height, height) / 2),
        );
        const section = Math.max(
          1,
          Math.min(height, half + Math.round(half * 0.08)),
        );
        const maxTop = Math.max(0, height - section);
        const tops = new Set([
          0,
          Math.max(0, Math.min(maxTop, 2 * half - section)),
        ]);
        for (const top of tops) {
          await place(
            page.clone().extract({ left: 0, top, width, height: section }),
            "#191919",
          );
        }
      }
    } catch {
      // Ignore unusable site capture if pictures already cover the demo plates.
    }
  }
  if (!result.length) throw new Error("No real product images");
  const card = background(input.card?.dark === false ? "#ffffff" : "#101010");
  if (input.card) {
    const fittedLogo = await sharp(input.card.logo)
      .resize({
        width: Math.max(1, safe.right - safe.left),
        height: Math.max(1, frame.height - 20),
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer({ resolveWithObject: true });
    card.composite([
      {
        input: fittedLogo.data,
        left: Math.max(
          0,
          Math.min(
            frame.width - fittedLogo.info.width,
            Math.floor((safe.left + safe.right - fittedLogo.info.width) / 2),
          ),
        ),
        top: Math.max(
          0,
          Math.min(
            frame.height - fittedLogo.info.height,
            endCard.logoCentre - Math.round(fittedLogo.info.height / 2),
          ),
        ),
      },
    ]);
  }
  return { images: result, card: await card.png().toBuffer() };
}

export type CommercialRenderStage =
  | "render_plates"
  | "render_subtitles"
  | "render_fonts"
  | "render_ffmpeg"
  | "render_verify";

export async function renderCommercial(
  input: Sources,
  master?: Master,
  onStage?: (stage: CommercialRenderStage) => void,
) {
  const cwd = await mkdtemp(join(tmpdir(), "commercial-"));
  try {
    const { aspectRatio, durationSeconds: seconds } = input.brief;
    const timeline = commercialEdit(seconds);
    const layout = VIDEO_LAYOUTS[aspectRatio];
    const { width, height } = layout.frame;
    const size = master ? `${width}:${height}` : `${width / 3}:${height / 3}`;
    const fps = FILM_FPS;
    onStage?.("render_plates");
    const { images, card } = await plates(input);
    const proof = timeline.find((c) => c.source === "proof")!;
    const demo = timeline.find((c) => c.source === "demo")!;
    const edit = timeline.flatMap((c) => {
      if (
        !(
          (c === demo && images.length >= 3) ||
          (c === proof && images.length >= 4)
        )
      )
        return [c];
      const frames = Math.floor(c.frames / 2);
      return [
        { ...c, frames, end: c.start + frames },
        { ...c, frames: c.frames - frames, start: c.start + frames },
      ];
    });
    const inputs: string[] = [];
    const graph: string[] = [];
    const add = async (name: string, bytes: Uint8Array) => {
      await writeFile(join(cwd, name), bytes);
      inputs.push("-protocol_whitelist", "file", "-i", name);
    };
    const lines = [
      {
        start: demo.start / fps,
        end: demo.end / fps,
        style: "Label" as const,
        text: input.brief.product?.trim() || input.brand.trim(),
      },
      {
        start: proof.start / fps,
        end: proof.end / fps,
        style: "Label" as const,
        text: input.story.proof,
      },
    ];
    let media = 0;
    for (const [i, cut] of edit.entries()) {
      const { source, frames, inFrame, start, end } = cut;
      const still =
        source === "demo" || source === "proof" || source === "card";
      if (still) {
        const image =
          source === "card" ? card : images[media++ % images.length]!;
        await add(i + ".png", image);
        const zoom =
          source === "card"
            ? "1"
            : source === "demo"
              ? "1+0.045*on/" + frames
              : "1.045-0.045*on/" + frames;
        graph.push(
          `[${i}:v]format=yuv444p,zoompan=z='${zoom}':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':s=${size.replace(":", "x")}:d=${frames}:fps=${fps},format=yuv420p,setsar=1${source === "card" ? ",fade=t=in:n=5" : ""}[v${i}]`,
        );
      } else if (master) {
        const clip = master.footage[source];
        if (!clip) throw new Error("Missing accepted shot");
        await add(i + ".mp4", clip);
        graph.push(
          `[${i}:v]fps=${fps},tpad=stop_mode=clone:stop=6,trim=start_frame=${inFrame}:end_frame=${inFrame + frames},setpts=PTS-STARTPTS,scale=${size}:force_original_aspect_ratio=increase,crop=${size},format=yuv420p,setsar=1[v${i}]`,
        );
      } else {
        inputs.push(
          "-f",
          "lavfi",
          "-i",
          `color=c=0x272727:s=${size.replace(":", "x")}:r=${fps}`,
        );
        graph.push(
          `[${i}:v]trim=end_frame=${frames},setpts=PTS-STARTPTS[v${i}]`,
        );
        lines.push({
          start: start / fps,
          end: end / fps,
          style: "Label" as const,
          text: source + " / " + input.story.actions[source].slice(0, 68),
        });
      }
    }
    const cardStart = edit.at(-1)!.start / fps;
    onStage?.("render_subtitles");
    const captions = talkingVideoSubtitles(
      {
        cuts: [],
        cutSentence: [],
        captions: master ? videoCaptions(master.words) : [],
        lines,
        captionBox: true,
        hookSeconds: master ? 1.75 : 0,
        speechSeconds: cardStart,
        durationSeconds: seconds,
      },
      input.story.hook,
      {
        text: [
          input.card?.text.trim() || input.brand.trim(),
          input.story.cta.trim(),
        ]
          .filter(Boolean)
          .join("  ·  "),
        dark: input.card?.dark ?? true,
      },
      { ...layout, text: { ...layout.text, label: 48 } },
      talkingVideoCaptionAccent(input.colors),
    );
    await writeFile(join(cwd, "captions.ass"), captions);
    onStage?.("render_fonts");
    const fonts = await captionFontsDir();
    graph.push(
      edit.map((_, i) => "[v" + i + "]").join("") +
        `concat=n=${edit.length}:v=1:a=0,setpts=N/(${fps}*TB),ass=captions.ass:fontsdir=${filterPath(fonts)}[video]`,
    );
    if (master) {
      await add("voice.mp3", master.voice);
      await add("music.wav", master.music);
      const voice = edit.length;
      const cues = edit.filter(
        (c) => c.source === "obstacle" || c.source === "payoff",
      );
      graph.push(
        `[${voice}:a]aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=${seconds}[voice]`,
        ...videoMusicMix({
          voice: "voice",
          music: `${voice + 1}:a`,
          seconds,
          hasVoice: true,
        }),
      );
      for (const [index, cut] of cues.entries()) {
        const delay = Math.round((1000 * cut.start) / fps);
        graph.push(
          `sine=frequency=${index ? 880 : 440}:duration=0.18:sample_rate=48000,afade=t=out:st=0.01:d=0.17,volume=0.25,adelay=${delay}:all=1[cue${index}]`,
        );
      }
      graph.push(
        "[mix][cue0][cue1]amix=inputs=3:duration=first:normalize=0,loudnorm=I=-15:TP=-2:LRA=11,aresample=48000[audio]",
      );
    }
    onStage?.("render_ffmpeg");
    await runFfmpeg(
      [
        "-xerror",
        "-filter_complex_threads",
        "2",
        ...inputs,
        "-filter_complex",
        graph.join(";"),
        "-map",
        "[video]",
        ...(master
          ? ["-map", "[audio]", "-c:a", "aac", "-b:a", "192k"]
          : ["-an"]),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-threads",
        "3",
        "-crf",
        master ? "17" : "25",
        "-pix_fmt",
        "yuv420p",
        "-r",
        String(fps),
        "-movflags",
        "+faststart",
        "film.mp4",
      ],
      { cwd, timeoutMs: 110000 },
    );
    const file = join(cwd, "film.mp4");
    if (master) {
      onStage?.("render_verify");
      await verifyVideoMaster(file, seconds, fps);
    }
    return await readFile(file);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
