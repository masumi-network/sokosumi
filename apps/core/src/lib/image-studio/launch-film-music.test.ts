import { describe, expect, it } from "vitest";

import type { LaunchScene, LaunchSpans } from "./launch-film";
import {
  filmMusicInput,
  fitLaunchMusic,
  LAUNCH_BAR_SECONDS,
  LAUNCH_BEAT_SECONDS,
  launchBriefTone,
  launchCutTimes,
  launchKeyScenes,
  launchLogoTime,
  launchMusicGain,
  launchMusicInput,
  launchMusicMarks,
  launchMusicShape,
  launchSoundGraph,
  launchSounds,
  launchSoundTrack,
  loudLevelDb,
  MUSIC_UNDER_VOICE_DB,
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
  const shape = launchMusicShape(
    { pivot: 10.5, convergence: 18.5, logo: 28 },
    spans,
    30,
  );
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

  it("lifts the music on the film's own cuts and its logo, not on the spoken times", () => {
    // The director cut the pivot a beat late, at 11 s, and put the logo at 27.5 s.
    const scenes = cutAt([0, 5, 11, 13, 18.5, 22, 27.5]);
    scenes[6] = { ...scenes[6]!, logoAtSec: 0 };
    const marks = launchMusicMarks(scenes, spans, 30);
    expect(marks).toEqual({ pivot: 11, convergence: 18.5, logo: 27.5 });
    const cut = launchMusicShape(marks, spans, 30);
    // One near-silence and one slam, on the cut.
    expect(value(cut.level, 10.35)).toBeGreaterThan(0.5);
    expect(value(cut.level, 10.85)).toBeLessThan(0.1);
    expect(value(cut.level, 11)).toBe(1.3);
    // Up front on the logo, where the impact is.
    expect(value(cut.level, 27.2)).toBe(1.3);
    expect(value(cut.level, 27.5)).toBe(1.7);
    // A film whose cuts are not near the spoken times falls back to them on the beat.
    expect(launchMusicMarks([html(30)], spans, 30)).toEqual({
      pivot: 10.5,
      convergence: 18.5,
      logo: 28,
    });
  });

  it("shapes the music by the film's parts", () => {
    expect(value(shape.open, 1)).toBeLessThan(0.6);
    expect(value(shape.open, 10.6)).toBe(1);
    expect(value(shape.open, 15)).toBeLessThan(0.75);
    expect(value(shape.open, 20)).toBe(1);
    // Heard from the first frame, not a whisper under the hook.
    expect(value(shape.level, 1)).toBeGreaterThanOrEqual(0.8);
    expect(value(shape.level, 1)).toBeLessThan(value(shape.level, 20));
    // Almost silent for the last half beat before the pivot, then at full weight on it.
    expect(value(shape.level, 10.35)).toBeLessThan(0.1);
    expect(value(shape.level, 10.5)).toBe(value(shape.level, 20));
    expect(value(shape.level, 15)).toBeLessThan(value(shape.level, 11));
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
      gain: 0.5,
    }).join(";");
    expect(graph).toContain("atempo=1.02560,atrim=start=0.6000");
    expect(graph).toContain("volume=volume='0.5000*(");
    // The voice pushes the music down a little; the made sounds are added after, at their own level.
    expect(graph).toContain(
      "[score][key]sidechaincompress=threshold=0.02:ratio=1.8:attack=5:release=120[ducked]",
    );
    expect(graph).toContain("[ducked][made]amix");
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
      gain: 0.5,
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
      gain: 0.5,
    }).join(";");
    expect(graph).not.toContain("atempo");
  });

  it("starts a score later when it was written to start into the film", () => {
    const graph = launchSoundGraph({
      voice: "voice",
      music: "2:a",
      sounds: "3:a",
      seconds: 30,
      musicSeconds: 32,
      fit: { tempo: 1, trim: -0.12, bars: false },
      shape,
      gain: 0.5,
    }).join(";");
    expect(graph).toContain("atempo=1.00000,adelay=120:all=1,asetpts=N/SR/TB,");
    expect(graph).not.toContain("atrim=start");
  });
});

describe("launchMusicInput", () => {
  it("asks for a track with drive at the fixed tempo, never a quiet bed", () => {
    const { prompt, negative_prompt } = launchMusicInput({});
    expect(prompt).toContain("Exactly 120 BPM");
    expect(prompt).toContain("four-on-the-floor kick");
    expect(prompt).toContain("High energy");
    expect(prompt).toContain("no vocals");
    expect(prompt).not.toMatch(/\b(soft|lo-fi|light|bed|space for)\b/i);
    expect(negative_prompt).toContain("ambient");
    expect(negative_prompt).toContain("vocals");
  });

  it("follows the brand's tone and the pace asked for", () => {
    const bold = launchMusicInput({ tone: "Bold, fearless, punchy" }).prompt;
    const calm = launchMusicInput({ tone: "Calm, warm and caring" }).prompt;
    expect(bold).toContain("launch anthem");
    expect(calm).toContain("Warm, confident modern pop");
    // A calm brand still gets a kick on every beat, at a steady pace.
    expect(calm).toContain("four-on-the-floor kick");
    expect(calm).toContain("Confident and upbeat");
    expect(
      launchMusicInput({ tone: "Calm, warm", pace: "driving" }).prompt,
    ).toContain("High energy");
  });

  it("reads the tone from the brand's facts", () => {
    expect(
      launchBriefTone("NMKR\nPalette: #000\nTone: Bold and direct\nMore"),
    ).toBe("Bold and direct");
    expect(launchBriefTone("NMKR\nNo such line")).toBe("");
  });

  it("gives a launch film its own track and leaves the storyboard's soft line out", () => {
    const launch = filmMusicInput({
      direction: "A sparse pulse on muted electric piano",
      launchBrief: "NMKR\nTone: Bold and direct",
    });
    expect(launch.prompt).toContain("Exactly 120 BPM");
    expect(launch.prompt).toContain("launch anthem");
    expect(launch.prompt).not.toContain("electric piano");
    expect(launch.negative_prompt).toContain("piano ballad");
  });

  it("asks for an ordinary commercial's music as its storyboard wrote it", () => {
    expect(filmMusicInput({ direction: "Quiet piano" })).toEqual({
      prompt: "Quiet piano. Instrumental only, space for dialogue, no vocals.",
    });
    expect(
      filmMusicInput({ direction: "Quiet piano", launchBrief: null }).prompt,
    ).not.toContain("BPM");
  });
});

describe("launchMusicGain", () => {
  const tone = (amplitude: number, seconds: number) =>
    Float32Array.from({ length: seconds * 8000 }, (_, n) =>
      n % 2 ? amplitude : -amplitude,
    );

  it("measures the loud stretches, not the pauses", () => {
    const voice = new Float32Array(8000 * 10);
    voice.set(tone(0.1, 3), 0);
    expect(loudLevelDb(voice, 8000)).toBeCloseTo(-20, 1);
    expect(loudLevelDb(new Float32Array(8000 * 4), 8000)).toBeNull();
  });

  it("sets the music one distance under the voice, however loud it came", () => {
    const under = (db: number) => 10 ** ((db - MUSIC_UNDER_VOICE_DB) / 20);
    expect(launchMusicGain(-20, -20)).toBeCloseTo(under(0), 6);
    expect(launchMusicGain(-8, -20)).toBeCloseTo(under(-12), 6);
    expect(launchMusicGain(-31, -20)).toBeCloseTo(under(11), 6);
    expect(launchMusicGain(-31, null)).toBeCloseTo(under(11), 6);
    // Silence is not turned up, and nothing is turned up without end.
    expect(launchMusicGain(null, -20)).toBe(1);
    expect(launchMusicGain(-70, -20)).toBe(4);
  });
});
