import { describe, expect, it } from "vitest";

import type { LaunchScene, LaunchSpans } from "./launch-film";
import {
  fitLaunchMusic,
  LAUNCH_BAR_SECONDS,
  LAUNCH_BEAT_SECONDS,
  launchCutTimes,
  launchKeyScenes,
  launchLogoTime,
  launchMusicPrompt,
  launchMusicShape,
  launchSoundGraph,
  launchSounds,
  launchSoundTrack,
  SOUND_SAMPLE_RATE,
  snapLaunchScenes,
  wavBytes,
} from "./launch-film-music";
import type { BeatGrid } from "./music-beat";

const spans: LaunchSpans = {
  hook: { start: 0.1, end: 3.2 },
  buildUp: { start: 3.6, end: 9.8 },
  pivot: { start: 10.4, end: 12.1 },
  problem: { start: 12.6, end: 17.9 },
  convergence: { start: 18.3, end: 23.4 },
  reveal: { start: 23.9, end: 26.3 },
};

const html = (durationSec: number): LaunchScene => ({
  id: "s",
  kind: "html",
  durationSec,
  html: "<p>x</p>",
});

/** Scenes cut at the given times, the last running to `seconds`. */
function cutAt(times: number[], seconds = 30): LaunchScene[] {
  return times.map((time, index) =>
    html(Math.round(((times[index + 1] ?? seconds) - time) * 1000) / 1000),
  );
}

const grid = (over: Partial<BeatGrid> = {}): BeatGrid => ({
  bpm: 120,
  beatSeconds: 0.5,
  firstBeat: 0.1,
  firstDownbeat: 1.1,
  confidence: 0.6,
  barConfidence: 0.4,
  beats: [],
  downbeats: [],
  ...over,
});

describe("snapLaunchScenes", () => {
  it("moves every cut onto the half beat and keeps the length", () => {
    const scenes = cutAt([0, 1.13, 2.4, 3.71, 5.02, 10.31, 18.4, 23.8, 27.1]);
    const snapped = snapLaunchScenes(scenes, 30, spans);
    const cuts = launchCutTimes(snapped);
    for (const cut of cuts) expect((cut * 4) % 1).toBeCloseTo(0, 6);
    expect(snapped.reduce((sum, scene) => sum + scene.durationSec, 0)).toBe(30);
    launchCutTimes(scenes).forEach((cut, index) => {
      expect(Math.abs(cuts[index]! - cut)).toBeLessThanOrEqual(0.25);
    });
  });

  it("puts the pivot, convergence and reveal cuts on whole beats", () => {
    const scenes = cutAt([0, 2, 10.31, 12.7, 18.22, 23.77, 27]);
    const cuts = launchCutTimes(snapLaunchScenes(scenes, 30, spans));
    expect(cuts[2]).toBe(10.5);
    expect(cuts[4]).toBe(18);
    expect(cuts[5]).toBe(24);
  });

  it("leaves no scene shorter than a beat", () => {
    const scenes = cutAt([0, 1, 1.2, 1.4, 1.62, 5, 29.8]);
    const snapped = snapLaunchScenes(scenes, 30, spans);
    for (const scene of snapped)
      expect(scene.durationSec).toBeGreaterThanOrEqual(LAUNCH_BEAT_SECONDS);
    expect(snapped.reduce((sum, scene) => sum + scene.durationSec, 0)).toBe(30);
  });

  it("keeps a lengthened shot inside its five seconds", () => {
    const scenes: LaunchScene[] = [
      html(1.2),
      {
        id: "shot",
        kind: "footage",
        durationSec: 1.2,
        take: "hero",
        takeStartSec: 3.8,
      },
      html(27.6),
    ];
    const shot = snapLaunchScenes(scenes, 30, spans)[1]!;
    expect(shot.durationSec).toBe(1.25);
    expect(shot.kind === "footage" && shot.takeStartSec).toBe(3.75);
  });

  it("returns scenes it cannot place as they came", () => {
    const short = [html(10), html(10)];
    expect(snapLaunchScenes(short, 30, spans)).toBe(short);
    const one = [html(30)];
    expect(snapLaunchScenes(one, 30, spans)).toBe(one);
  });

  it("is a no-op on scenes already on the grid", () => {
    const scenes = cutAt([0, 1, 2.5, 10.5, 18, 24, 27]);
    expect(snapLaunchScenes(scenes, 30, spans)).toEqual(scenes);
  });
});

describe("launchSounds", () => {
  const scenes = cutAt([0, 1, 2.5, 10.5, 13, 18, 24, 27]);

  it("hits the turning cuts, rises into the pivot and reveal, ends on the logo", () => {
    expect(launchKeyScenes(scenes, spans)).toEqual({
      pivot: 3,
      convergence: 5,
      reveal: 6,
    });
    const sounds = launchSounds(scenes, 30, spans);
    const at = (kind: string) =>
      sounds.filter((sound) => sound.kind === kind).map((sound) => sound.at);
    expect(at("hit")).toEqual([10.5, 18, 24]);
    expect(at("whoosh")).toEqual([10.5, 18, 24]);
    expect(at("riser")).toEqual([10.5, 24]);
    expect(at("impact")).toEqual([28]);
    expect(at("tick")).toEqual([]);
  });

  it("follows the director's accents and logo time", () => {
    const marked = scenes.map((scene, index) => ({
      ...scene,
      ...(index === 1 ? { accent: "hit" as const } : {}),
      ...(index === 2 ? { accent: "soft" as const } : {}),
      ...(index === 3 ? { accent: "none" as const } : {}),
      ...(index === 7 ? { logoAtSec: 0.5 } : {}),
    }));
    const sounds = launchSounds(marked, 30, spans);
    const hits = sounds.filter((sound) => sound.kind === "hit");
    expect(hits.map((sound) => sound.at)).toEqual([1, 18, 24]);
    expect(
      sounds.filter((sound) => sound.kind === "tick").map((sound) => sound.at),
    ).toEqual([2.5]);
    expect(launchLogoTime(marked, 30)).toBe(27.5);
  });

  it("stays sparse however many cuts a film has", () => {
    const many = cutAt(
      Array.from({ length: 40 }, (_, index) => index * 0.5),
      30,
    )
      .slice(0, 39)
      .concat(html(10.5))
      .map((scene) => ({ ...scene, accent: "hit" as const }));
    const sounds = launchSounds(many, 30, spans);
    expect(sounds.filter((sound) => sound.kind === "hit").length).toBe(5);
    expect(sounds.length).toBeLessThanOrEqual(5 * 2 + 8 + 2 + 1);
  });
});

describe("launchSoundTrack", () => {
  it("is as long as the film, never clips and is silent away from sounds", () => {
    const track = launchSoundTrack(
      [
        { kind: "riser", at: 10.5 },
        { kind: "whoosh", at: 10.5 },
        { kind: "hit", at: 10.5 },
        { kind: "tick", at: 13 },
        { kind: "impact", at: 28 },
      ],
      30,
    );
    expect(track.length).toBe(30 * SOUND_SAMPLE_RATE);
    let peak = 0;
    for (const sample of track) peak = Math.max(peak, Math.abs(sample));
    expect(peak).toBeGreaterThan(0.1);
    expect(peak).toBeLessThan(1);
    const quiet = track.subarray(2 * SOUND_SAMPLE_RATE, 8 * SOUND_SAMPLE_RATE);
    expect(quiet.every((sample) => sample === 0)).toBe(true);
    // The hit begins on its cut, the riser ends on it.
    const before = track.subarray(
      Math.round(10.2 * SOUND_SAMPLE_RATE),
      Math.round(10.5 * SOUND_SAMPLE_RATE),
    );
    expect(before.some((sample) => sample !== 0)).toBe(true);
  });

  it("makes the same track every time", () => {
    const sounds = [{ kind: "whoosh" as const, at: 5 }];
    expect(launchSoundTrack(sounds, 8)).toEqual(launchSoundTrack(sounds, 8));
  });

  it("writes a mono 16-bit wav", () => {
    const bytes = Buffer.from(wavBytes(new Float32Array([0, 1, -1, 2])));
    expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
    expect(bytes.readUInt32LE(24)).toBe(SOUND_SAMPLE_RATE);
    expect(bytes.readUInt32LE(40)).toBe(8);
    expect(bytes.readInt16LE(46)).toBe(32_767);
    expect(bytes.readInt16LE(50)).toBe(32_767);
  });
});

describe("fitLaunchMusic", () => {
  it("lays a bar's first beat on the anchor", () => {
    const fit = fitLaunchMusic(grid(), 10.5)!;
    expect(fit.tempo).toBe(1);
    expect(fit.bars).toBe(true);
    // Bar starts at 1.1 + 2k in the music; after the trim one is at 10.5.
    expect((1.1 - fit.trim - 10.5) % LAUNCH_BAR_SECONDS).toBeCloseTo(0, 6);
    expect(fit.trim).toBeGreaterThanOrEqual(0);
    expect(fit.trim).toBeLessThan(LAUNCH_BAR_SECONDS);
  });

  it("falls back to any beat when the bars are unclear", () => {
    const fit = fitLaunchMusic(grid({ barConfidence: 0.02 }), 10.5)!;
    expect(fit.bars).toBe(false);
    expect(fit.trim).toBeCloseTo(0.1, 6);
  });

  it("corrects a tempo a little off and scales the phase with it", () => {
    const fit = fitLaunchMusic(grid({ bpm: 117, firstDownbeat: 1.17 }), 0)!;
    expect(fit.tempo).toBeCloseTo(120 / 117, 6);
    expect(fit.trim).toBeCloseTo(1.17 / (120 / 117), 6);
  });

  it("refuses music with no clear beat or the wrong tempo", () => {
    expect(fitLaunchMusic(null, 0)).toBeNull();
    expect(fitLaunchMusic(grid({ confidence: 0.05 }), 0)).toBeNull();
    expect(fitLaunchMusic(grid({ bpm: 96 }), 0)).toBeNull();
  });
});

describe("launchSoundGraph", () => {
  const shape = launchMusicShape(spans, 30);

  it("shapes the music by the film's parts", () => {
    const value = (points: [number, number][], time: number) => {
      let last = points[0]![1];
      for (let index = 1; index < points.length; index += 1) {
        const [from, start] = points[index - 1]!;
        const [to, end] = points[index]!;
        if (time >= to) last = end;
        else if (time > from)
          return start + ((end - start) * (time - from)) / (to - from);
      }
      return last;
    };
    expect(value(shape.open, 1)).toBeLessThan(0.35);
    expect(value(shape.open, 10.6)).toBe(1);
    expect(value(shape.open, 15)).toBeLessThan(0.6);
    expect(value(shape.open, 20)).toBe(1);
    expect(value(shape.level, 1)).toBeLessThan(value(shape.level, 20));
    expect(value(shape.level, 28)).toBeGreaterThan(value(shape.level, 20));
    for (const points of [shape.open, shape.level])
      for (let index = 1; index < points.length; index += 1)
        expect(points[index]![0]).toBeGreaterThan(points[index - 1]![0]);
  });

  it("stretches, trims and ducks fitted music", () => {
    const graph = launchSoundGraph({
      voice: "voice",
      music: "2:a",
      sounds: "3:a",
      seconds: 30,
      musicSeconds: 32.8,
      fit: { tempo: 1.0256, trim: 0.6, bars: true },
      shape,
    }).join(";");
    expect(graph).toContain("atempo=1.02560,atrim=start=0.6000");
    expect(graph).toContain("sidechaincompress");
    expect(graph).toContain("lowpass=f=700");
    expect(graph).toContain("afade=t=out:st=28.800");
    expect(graph.endsWith("[mix]")).toBe(true);
  });

  it("repeats short music from a bar line", () => {
    const graph = launchSoundGraph({
      voice: "voice",
      music: "2:a",
      sounds: "3:a",
      seconds: 30,
      musicSeconds: 21,
      fit: { tempo: 1, trim: 0.6, bars: true },
      shape,
    }).join(";");
    expect(graph).toContain(`aloop=loop=-1:size=${44100 * 20}`);
  });

  it("leaves unfitted music at its own speed", () => {
    const graph = launchSoundGraph({
      voice: "voice",
      music: "2:a",
      sounds: "3:a",
      seconds: 30,
      musicSeconds: 32,
      fit: null,
      shape,
    }).join(";");
    expect(graph).not.toContain("atempo");
  });
});

describe("launchMusicPrompt", () => {
  it("asks for the film's direction at the fixed tempo", () => {
    const prompt = launchMusicPrompt("Warm analog synths, confident. ");
    expect(
      prompt.startsWith("Warm analog synths, confident. Exactly 120 BPM"),
    ).toBe(true);
    expect(prompt).toContain("no vocals");
  });
});
