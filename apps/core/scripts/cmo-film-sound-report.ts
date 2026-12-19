/**
 * What a cut film's sound did, for the launch film lab: every cut against
 * the beat measured in the finished film, its loudness and how far the music
 * sits under the voice, and a picture of the mix with the film's parts, the
 * beats and the cuts drawn on it.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import {
  LAUNCH_SECTIONS,
  type LaunchScene,
  type LaunchSpans,
} from "@/lib/image-studio/launch-film";
import {
  LAUNCH_BAR_SECONDS,
  LAUNCH_BEAT_SECONDS,
  LAUNCH_BPM,
  launchCutTimes,
  launchLogoTime,
  launchMusicShape,
  launchSoundGraph,
  launchSoundTrack,
  wavBytes,
} from "@/lib/image-studio/launch-film-music";
import type { LaunchSoundPlan } from "@/lib/image-studio/launch-film-render";
import {
  BEAT_SAMPLE_RATE,
  beatGrid,
  musicDrive,
} from "@/lib/image-studio/music-beat";
import { videoMusicMix } from "@/lib/image-studio/talking-video-edit";

const ffmpeg = () => process.env.FFMPEG_PATH ?? "ffmpeg";
const ON_BEAT_MS = 42; // one frame at 24 fps
const WIDTH = 1800;
/** Height of the lane that shows the music alone. */
const LANE = 110;

/** Where speech is understood: the band a telephone carries. */
const SPEECH_BAND = "highpass=f=300,lowpass=f=3400";

function decode(file: string, filter?: string): Float32Array {
  const raw = execFileSync(
    ffmpeg(),
    [
      "-v",
      "error",
      "-i",
      file,
      "-vn",
      ...(filter ? ["-af", filter] : []),
      "-ac",
      "1",
      "-ar",
      String(BEAT_SAMPLE_RATE),
      "-f",
      "f32le",
      "-",
    ],
    { maxBuffer: 1 << 30 },
  );
  return new Float32Array(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
  );
}

function decibels(samples: Float32Array, from: number, to: number): number {
  let sum = 0;
  const start = Math.floor(from * BEAT_SAMPLE_RATE);
  const end = Math.min(samples.length, Math.floor(to * BEAT_SAMPLE_RATE));
  for (let index = start; index < end; index += 1)
    sum += samples[index]! * samples[index]!;
  return 10 * Math.log10(sum / Math.max(1, end - start) + 1e-12);
}

function nearest(times: number[], time: number): number {
  return times.reduce((best, candidate) =>
    Math.abs(candidate - time) < Math.abs(best - time) ? candidate : best,
  );
}

function gridTimes(first: number, step: number, seconds: number): number[] {
  const times: number[] = [];
  for (
    let time = first - Math.ceil(first / step) * step;
    time <= seconds;
    time += step
  )
    if (time >= -1e-6) times.push(Math.max(0, time));
  return times;
}

export async function writeSoundReport(input: {
  work: string;
  scenes: LaunchScene[];
  seconds: number;
  spans: LaunchSpans | null;
  /** How the film's sound was planned; null for the plain mix. */
  plan: LaunchSoundPlan | null;
  voice: Uint8Array;
  music: Uint8Array | null;
}): Promise<string[]> {
  const { work, scenes, seconds, spans, plan } = input;
  const film = join(work, "film.mp4");
  const lines: string[] = [];
  const cuts = launchCutTimes(scenes);

  // Voice, music and the music under the voice, as they go into the mix.
  const dir = mkdtempSync(join(tmpdir(), "sound-report-"));
  let said: Float32Array | null = null;
  let bed: Float32Array | null = null;
  let score: Float32Array | null = null;
  let saidSpeech: Float32Array | null = null;
  let bedSpeech: Float32Array | null = null;
  let made: Float32Array | null = null;
  try {
    if (input.music) {
      writeFileSync(join(dir, "voice.mp3"), input.voice);
      writeFileSync(join(dir, "music.wav"), input.music);
      // Silent here, so the bed measured below is the music alone.
      writeFileSync(
        join(dir, "sounds.wav"),
        wavBytes(launchSoundTrack([], seconds)),
      );
      writeFileSync(
        join(dir, "made.wav"),
        wavBytes(launchSoundTrack(plan?.sounds ?? [], seconds)),
      );
      made = decode(join(dir, "made.wav"));
      const designed =
        plan && spans
          ? launchSoundGraph({
              voice: "voice",
              music: "1:a",
              sounds: "2:a",
              seconds,
              musicSeconds: plan.musicSeconds,
              fit: plan.fit,
              shape: launchMusicShape(plan.marks, spans, seconds),
              gain: plan.gain,
              ...(plan.score ? { once: true } : {}),
            })
          : null;
      const graph =
        designed ??
        videoMusicMix({
          voice: "voice",
          music: "1:a",
          seconds,
          hasVoice: true,
        });
      const stems = (lines: string[], outputs: string[]) =>
        execFileSync(
          ffmpeg(),
          [
            "-v",
            "error",
            "-y",
            "-i",
            "voice.mp3",
            "-i",
            "music.wav",
            "-i",
            "sounds.wav",
            "-filter_complex",
            lines.join(";"),
            ...outputs.flatMap((label) => [
              "-map",
              `[${label}]`,
              `${label}.wav`,
            ]),
          ],
          { cwd: dir },
        );
      stems(
        [
          `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=${seconds}[voice]`,
          ...graph.slice(0, -1),
        ],
        ["dialogue", "bed"],
      );
      said = decode(join(dir, "dialogue.wav"));
      bed = decode(join(dir, "bed.wav"));
      saidSpeech = decode(join(dir, "dialogue.wav"), SPEECH_BAND);
      bedSpeech = decode(join(dir, "bed.wav"), SPEECH_BAND);
      // The music alone, laid as the film has it, before it is shaped or ducked.
      stems([graph[0]!], [designed ? "m_fit" : "score"]);
      score = decode(join(dir, designed ? "m_fit.wav" : "score.wav"));
      execFileSync(ffmpeg(), [
        "-v",
        "error",
        "-y",
        "-i",
        join(dir, designed ? "m_fit.wav" : "score.wav"),
        "-filter_complex",
        `volume=${(
          0.95 /
            Math.max(
              0.01,
              score.reduce(
                (peak, sample) => Math.max(peak, Math.abs(sample)),
                0,
              ),
            )
        ).toFixed(
          2,
        )},showwavespic=s=${WIDTH}x${LANE}:colors=0x4FB37E:split_channels=0`,
        "-frames:v",
        "1",
        join(dir, "score.png"),
      ]);
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  // The beat, measured in the music alone as it lies under the film.
  // Launch music is asked for at one tempo; music that is not there is measured freely.
  const near = score ? beatGrid(score, LAUNCH_BPM) : null;
  const measured =
    near && near.confidence >= 0.6 ? near : score ? beatGrid(score) : null;
  const beats = measured
    ? gridTimes(measured.firstBeat, measured.beatSeconds, seconds)
    : [];
  const bars = measured
    ? gridTimes(measured.firstDownbeat, measured.beatSeconds * 4, seconds)
    : [];
  // Where the fit laid the bars: one on the anchor.
  const laidBars = plan?.fit
    ? gridTimes(
        plan.anchor,
        plan.fit.bars ? LAUNCH_BAR_SECONDS : LAUNCH_BEAT_SECONDS,
        seconds,
      )
    : [];
  lines.push(
    plan
      ? `music as it came: ${plan.beat ? `${plan.beat.bpm.toFixed(2)} bpm, beat confidence ${plan.beat.confidence.toFixed(2)}, bar confidence ${plan.beat.barConfidence.toFixed(2)}` : "no beat found"}`
      : "plain mix: the music was not fitted",
    ...(plan?.score
      ? [
          `score check: ${plan.score.followed ? "followed its plan" : "did not follow its plan"} (its own cut-out before the pivot ${plan.score.dipDb?.toFixed(1) ?? "none"} dB, rise on the pivot ${plan.score.dropDb?.toFixed(1) ?? "none"} dB over the beat before and ${plan.score.riseDb?.toFixed(1) ?? "none"} dB over the build, opening ${plan.score.introDb?.toFixed(1) ?? "none"} dB under the full part); drop found at ${plan.score.dropAt?.toFixed(2) ?? "none"}s of the track; ${plan.score.laid ? "laid with its drop on the pivot's cut" : "laid as it was written, shaped in the mix"}`,
        ]
      : []),
    plan?.fit
      ? `fit: played ${((plan.fit.tempo - 1) * 100).toFixed(2)}% faster, ${plan.fit.trim.toFixed(3)}s dropped from its start, a ${plan.fit.bars ? "bar" : "beat"} laid on the cut at ${plan.anchor.toFixed(2)}s`
      : "fit: none, the music runs as it came",
    measured
      ? `beat measured in the music as it lies under the film: ${measured.bpm.toFixed(2)} bpm, first beat ${measured.firstBeat.toFixed(3)}s, first bar ${measured.firstDownbeat.toFixed(3)}s, confidence ${measured.confidence.toFixed(2)}`
      : "no beat could be measured in the music",
    "",
    "cut      scene             to nearest measured beat   bar",
  );
  let onBeat = 0;
  let onBar = 0;
  let total = 0;
  if (measured)
    for (const [index, cut] of cuts.entries()) {
      if (index === 0) continue;
      const offset = Math.round((cut - nearest(beats, cut)) * 1000);
      const bar =
        Math.abs(cut - nearest(bars, cut)) * 1000 <= ON_BEAT_MS ||
        (laidBars.length > 0 &&
          plan?.fit?.bars === true &&
          Math.abs(cut - nearest(laidBars, cut)) * 1000 <= ON_BEAT_MS);
      if (Math.abs(offset) <= ON_BEAT_MS) onBeat += 1;
      if (bar) onBar += 1;
      total += Math.abs(offset);
      lines.push(
        `${cut.toFixed(2).padStart(6)}s  ${(scenes[index]!.id ?? scenes[index]!.kind).padEnd(16)}  ${`${offset >= 0 ? "+" : ""}${offset}ms`.padStart(8)}${Math.abs(offset) <= ON_BEAT_MS ? "  on the beat" : Math.abs(Math.abs(offset) - measured.beatSeconds * 500) <= ON_BEAT_MS ? "  on the half beat" : ""}${bar ? "    bar" : ""}`,
      );
    }
  const count = cuts.length - 1;
  if (measured)
    lines.push(
      "",
      `${onBeat} of ${count} cuts within one frame (${ON_BEAT_MS}ms) of a measured beat, ${onBar} on a bar line; mean distance ${(total / count).toFixed(0)}ms (cuts on half beats are ${Math.round(measured.beatSeconds * 500)}ms from a beat by design)`,
    );
  if (spans) {
    const logo = launchLogoTime(scenes, seconds);
    lines.push(
      `logo at ${logo.toFixed(2)}s${measured ? `: ${Math.round((logo - nearest(beats, logo)) * 1000)}ms from a measured beat` : ""}`,
    );
  }

  // Loudness of the finished film.
  const loud = spawnSync(
    ffmpeg(),
    ["-nostats", "-i", film, "-af", "ebur128=peak=true", "-f", "null", "-"],
    { encoding: "utf8", maxBuffer: 1 << 28 },
  ).stderr;
  const summary = loud.slice(loud.lastIndexOf("Summary:"));
  const integrated = summary.match(/I:\s+(-?[\d.]+) LUFS/)?.[1];
  const range = summary.match(/LRA:\s+(-?[\d.]+) LU/)?.[1];
  const peak = summary.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1];
  lines.push(
    "",
    `loudness: integrated ${integrated} LUFS, range ${range} LU, true peak ${peak} dBFS`,
  );

  // Voice against the music as it sits in the mix (before the last loudness pass, which moves both alike).
  if (said && bed && spans) {
    lines.push("", "voice against music (RMS, in the mix):");
    for (const section of ["hook", "pivot", "reveal"] as const) {
      const { start, end } = spans[section];
      const voiceDb = decibels(said, start, end);
      const bedDb = decibels(bed, start, end);
      lines.push(
        `  ${section.padEnd(7)} ${start.toFixed(1)}-${end.toFixed(1)}s: voice ${voiceDb.toFixed(1)} dB, music ${bedDb.toFixed(1)} dB, voice ${(voiceDb - bedDb).toFixed(1)} dB above`,
      );
    }
    const after = Math.min(seconds - 2.5, spans.reveal.end + 0.8);
    lines.push(
      `  closing card ${after.toFixed(1)}-${(seconds - 1.3).toFixed(1)}s: music ${decibels(bed, after, seconds - 1.3).toFixed(1)} dB (no voice)`,
      `  last 0.3s: music ${decibels(bed, seconds - 0.3, seconds).toFixed(1)} dB (faded out)`,
    );
    // Over every 50 ms the voice is heard in, and every 50 ms it is not.
    const power = (samples: Float32Array, speaking: boolean) => {
      const size = Math.round(0.05 * BEAT_SAMPLE_RATE);
      const until = Math.floor(spans.reveal.end * BEAT_SAMPLE_RATE);
      let sum = 0;
      let count = 0;
      for (let start = 0; start + size <= until; start += size) {
        if (
          decibels(
            said!,
            start / BEAT_SAMPLE_RATE,
            (start + size) / BEAT_SAMPLE_RATE,
          ) >
            -45 !==
          speaking
        )
          continue;
        for (let index = start; index < start + size; index += 1)
          sum += samples[index]! * samples[index]!;
        count += size;
      }
      return count ? 10 * Math.log10(sum / count + 1e-12) : null;
    };
    const speech = power(said, true)!;
    const under = power(bed, true)!;
    const gaps = power(bed, false);
    lines.push(
      `  while the voice speaks: voice ${speech.toFixed(1)} dB, music ${under.toFixed(1)} dB, voice ${(speech - under).toFixed(1)} dB above`,
      ...(saidSpeech && bedSpeech
        ? [
            `  in the speech band (300-3400 Hz) while it speaks: voice ${(power(saidSpeech, true)! - power(bedSpeech, true)!).toFixed(1)} dB above the music`,
          ]
        : []),
      `  in the voice's pauses: music ${gaps === null ? "no pauses" : `${gaps.toFixed(1)} dB (${(speech - gaps).toFixed(1)} dB under the speaking voice)`}`,
      `  music under the closing card against the speaking voice: ${(decibels(bed, after, seconds - 1.3) - speech).toFixed(1)} dB`,
      `  music, hook against reveal: ${(decibels(bed, spans.hook.start, spans.hook.end) - decibels(bed, spans.reveal.start, spans.reveal.end)).toFixed(1)} dB`,
    );
    if (score && measured) {
      const drive = musicDrive(score, measured);
      lines.push(
        "",
        `music's drive (the music alone, as laid): kick ${drive.kickDb.toFixed(1)} dB over the bass between beats, bass ${drive.lowDb.toFixed(1)} dB of the whole, beat strength ${drive.beatStrength.toFixed(2)}`,
        `music as it came, first 8s against 16-28s: ${(decibels(score, 0, 8) - decibels(score, 16, 28)).toFixed(1)} dB`,
      );
    }
    if (made && plan) {
      lines.push("", "made sounds against the music under them:");
      for (const sound of plan.sounds) {
        if (sound.kind === "tick") continue;
        const lead = sound.kind === "riser" || sound.kind === "whoosh";
        const from = lead ? sound.at - 0.3 : sound.at;
        const to = lead ? sound.at : sound.at + 0.3;
        lines.push(
          `  ${sound.kind.padEnd(6)} @${sound.at.toFixed(2)}s: ${(decibels(made, from, to) - decibels(bed, from, to)).toFixed(1)} dB over the music`,
        );
      }
    }
  }
  if (plan)
    lines.push(
      "",
      `made sounds: ${plan.sounds.map((sound) => `${sound.kind}@${sound.at.toFixed(2)}`).join(", ")}`,
    );
  writeFileSync(join(work, "sound.txt"), lines.join("\n"));

  // The mix, drawn: waveform over spectrogram, the film's parts, beats and cuts.
  const WAVE = 220;
  const SPECTRUM = 420;
  const HEAD = 64;
  const FOOT = 56;
  try {
    execFileSync(ffmpeg(), [
      "-v",
      "error",
      "-y",
      "-i",
      film,
      "-filter_complex",
      `[0:a]asplit=2[a][b];[a]showwavespic=s=${WIDTH}x${WAVE}:colors=0xE8E8E8:split_channels=0[wave];[b]showspectrumpic=s=${WIDTH}x${SPECTRUM}:legend=0:fscale=log:stop=12000[spectrum]`,
      "-map",
      "[wave]",
      "-frames:v",
      "1",
      join(dir, "wave.png"),
      "-map",
      "[spectrum]",
      "-frames:v",
      "1",
      join(dir, "spectrum.png"),
    ]);
    const x = (time: number) => ((time / seconds) * WIDTH).toFixed(1);
    const lane = score ? LANE : 0;
    const height = HEAD + lane + WAVE + SPECTRUM + FOOT;
    const marks: string[] = [];
    if (spans)
      for (const [index, section] of LAUNCH_SECTIONS.entries()) {
        const { start } = spans[section];
        marks.push(
          `<line x1="${x(start)}" y1="22" x2="${x(start)}" y2="${height - FOOT}" stroke="#FFD34D" stroke-width="1.5" stroke-dasharray="6 4"/>`,
          `<text x="${Number(x(start)) + 5}" y="${index % 2 ? 40 : 18}" fill="#FFD34D" font-size="15" font-family="Helvetica">${section} ${start.toFixed(1)}s</text>`,
        );
      }
    for (const beat of beats)
      marks.push(
        `<line x1="${x(beat)}" y1="${HEAD + lane + WAVE - 10}" x2="${x(beat)}" y2="${HEAD + lane + WAVE + 6}" stroke="#7CFFB2" stroke-width="1"/>`,
      );
    for (const bar of laidBars.length ? laidBars : bars)
      marks.push(
        `<line x1="${x(bar)}" y1="${HEAD + lane + WAVE - 26}" x2="${x(bar)}" y2="${HEAD + lane + WAVE + 14}" stroke="#7CFFB2" stroke-width="2.5"/>`,
      );
    for (const cut of cuts.slice(1))
      marks.push(
        `<line x1="${x(cut)}" y1="${HEAD - 14}" x2="${x(cut)}" y2="${HEAD + lane + 30}" stroke="#5CC8FF" stroke-width="1.5"/>`,
      );
    for (const sound of plan?.sounds ?? [])
      marks.push(
        `<circle cx="${x(sound.at)}" cy="${HEAD + lane + WAVE + SPECTRUM - 12}" r="${sound.kind === "tick" ? 3 : 6}" fill="${sound.kind === "tick" ? "#FFFFFF" : "#FF6B6B"}"/>`,
      );
    for (let second = 0; second <= seconds; second += 2)
      marks.push(
        `<text x="${Math.min(WIDTH - 24, Number(x(second)) + 2)}" y="${height - 34}" fill="#9A9A9A" font-size="13" font-family="Helvetica">${second}s</text>`,
      );
    marks.push(
      `<text x="6" y="${height - 12}" fill="#9A9A9A" font-size="13" font-family="Helvetica">top lane: the music alone · below: the final mix · blue: cuts · green ticks: measured beats (tall: bars) · yellow: parts · red: made sounds</text>`,
    );
    await sharp({
      create: {
        width: WIDTH,
        height,
        channels: 3,
        background: "#111111",
      },
    })
      .composite([
        ...(score
          ? [{ input: join(dir, "score.png"), left: 0, top: HEAD }]
          : []),
        { input: join(dir, "wave.png"), left: 0, top: HEAD + lane },
        { input: join(dir, "spectrum.png"), left: 0, top: HEAD + lane + WAVE },
        {
          input: Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}">${marks.join("")}</svg>`,
          ),
          left: 0,
          top: 0,
        },
      ])
      .png()
      .toFile(join(work, "mix.png"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return lines;
}
