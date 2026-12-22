import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readFfmpegLog, runFfmpeg } from "@/lib/ffmpeg";
import { withJobTempDir } from "@/lib/temp-space";
import { referenceTimings } from "./direction";
import { aspectRatioOf, parseProbeLog, probeVideo } from "./probe";
import { parseRemakeCuts, remakeProbeArgs } from "./remake-cuts";

const LOG = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'reference.mp4':
  Duration: 00:00:07.03, start: 0.000000, bitrate: 2101 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1280x720 [SAR 1:1 DAR 16:9], 1966 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 128 kb/s (default)
[Parsed_metadata_1 @ 0x600] frame:0    pts:1075    pts_time:0.0699870
[Parsed_metadata_1 @ 0x600] lavfi.scene_score=0.412
[Parsed_metadata_1 @ 0x600] frame:1    pts:1997    pts_time:0.13
[Parsed_metadata_1 @ 0x600] frame:2    pts:1997    pts_time:0.13
[Parsed_metadata_1 @ 0x600] frame:3    pts:96000   pts_time:6.25
`;

function minuteOfCuts(times: number[], strong?: number) {
  const header = LOG.split("[Parsed_metadata")[0]!.replace(
    "00:00:07.03",
    "00:01:00.00",
  );
  return (
    header +
    times
      .map(
        (time) =>
          `pts_time:${time}\nlavfi.scene_score=${time === strong ? 0.95 : 0.1}\n`,
      )
      .join("")
  );
}

describe("parseProbeLog", () => {
  it("reads duration, size and the hard cuts", () => {
    expect(parseProbeLog(LOG)).toEqual({
      durationSec: 7.03,
      width: 1280,
      height: 720,
      cutTimes: [0.07, 0.13, 6.25],
    });
  });

  it("swaps width and height for a rotated phone video", () => {
    const rotated = `${LOG}      displaymatrix: rotation of -90.00 degrees\n`;
    expect(parseProbeLog(rotated)).toMatchObject({ width: 720, height: 1280 });
  });

  it("reads a video without cuts", () => {
    const still = LOG.split("\n")
      .filter((line) => !line.includes("pts_time"))
      .join("\n");
    expect(parseProbeLog(still).cutTimes).toEqual([]);
  });

  it("preserves every measured boundary in a 48-shot edit, even with an early burst", () => {
    const times = Array.from({ length: 47 }, (_, i) => (i + 1) / 10);
    expect(parseProbeLog(minuteOfCuts(times)).cutTimes).toEqual(times);
  });

  it("selects measured cuts across a dense minute and favours strong nearby changes", () => {
    const times = Array.from({ length: 5999 }, (_, i) => (i + 1) / 100);
    const { cutTimes, durationSec } = parseProbeLog(minuteOfCuts(times, 29.8));
    const expected = Array.from({ length: 47 }, (_, i) => (i + 1) * 1.25);
    expected[23] = 29.8;
    expect(cutTimes).toEqual(expected);
    expect(referenceTimings(cutTimes, durationSec)).toHaveLength(48);
  });

  it("does not fill a long still with synthetic cuts after a rapid opening", () => {
    const burst = Array.from({ length: 60 }, (_, i) => (i + 1) / 100);
    const log = minuteOfCuts([...burst, 35, 59.7]);
    expect(parseProbeLog(log).cutTimes).toEqual([0.6, 35, 59.7]);
  });

  it("fails without a duration or a video stream", () => {
    expect(() => parseProbeLog("nothing")).toThrow("duration");
    expect(() =>
      parseProbeLog(
        "Duration: 00:00:01.00, start: 0\n Stream #0:0: Audio: aac",
      ),
    ).toThrow("video stream");
  });
});

it.runIf(process.env.FFMPEG_PATH)(
  "scans past the first 49 changes of a real 60-second MP4",
  async () => {
    await withJobTempDir("dense-reference", async (cwd) => {
      const file = join(cwd, "cuts.mp4");
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "color=black:s=90x160:r=24:d=60,negate=enable='lt(mod(n,6),3)'",
          "-c:v",
          "libx264",
          "-threads",
          "1",
          "-preset",
          "ultrafast",
          file,
        ],
        { cwd, timeoutMs: 10_000 },
      );
      const probe = await probeVideo(file, cwd, 10_000);
      expect(probe.durationSec).toBe(60);
      expect(probe.cutTimes).toHaveLength(47);
      expect(probe.cutTimes.at(-1)).toBe(58.75);
      expect(referenceTimings(probe.cutTimes, probe.durationSec)).toHaveLength(
        48,
      );
      const remake = await scanFrames(file, cwd);
      expect(remake.totalFrames).toBe(1800);
      expect(remake.cutFrames).toHaveLength(479);
    });
  },
  35_000,
);

describe("aspectRatioOf", () => {
  it.each([
    [1920, 1080, "16:9"],
    [1280, 718, "16:9"],
    [1080, 1920, "9:16"],
    [1080, 1080, "1:1"],
    [1080, 1350, "4:5"],
    [2000, 1000, "2:1"],
  ])("%ix%i is %s", (width, height, expected) => {
    expect(aspectRatioOf(width, height)).toBe(expected);
  });
});

it("suppresses weak one-frame echoes after hard cuts but keeps a flash", () => {
  const film =
    LOG.split("[Parsed_metadata")[0] +
    `
    pts_time:3.25
    lavfi.scene_score=0.528735
    pts_time:3.291667
    lavfi.scene_score=0.131834
    pts_time:6.75
    lavfi.scene_score=0.640312
    pts_time:6.791667
    lavfi.scene_score=0.631307
  `;
  expect(parseProbeLog(film).cutTimes).toEqual([3.25, 6.75, 6.79]);
});

describe("parseRemakeCuts", () => {
  function frame(index: number, difference = 0) {
    return ["Y", "U", "V"]
      .map((plane, n) => {
        const tag = `[Parsed_metadata_${n + 4} @ 0x600]`;
        return `${tag} frame:${index}    pts:${index}\n${tag} lavfi.signalstats.${plane}DIF=${n === 0 ? difference : 0}\n`;
      })
      .join("");
  }

  it("allows a two-minute local scan without changing the default limit", () => {
    const data = Array.from({ length: 3600 }, (_, i) =>
      frame(i, i === 3401 ? 15 : 0),
    ).join("");
    const stderr = new TextEncoder().encode(data);
    expect(() => parseRemakeCuts(stderr)).toThrow("frame count");
    expect(parseRemakeCuts(stderr, 120)).toEqual({
      fps: 30,
      totalFrames: 3600,
      cutFrames: [3401],
    });
    expect(() => parseRemakeCuts(data + frame(3600), 120)).toThrow(
      "frame count",
    );
  });

  it.each([0, 121, 0.25, NaN])(
    "rejects invalid %s second limits before running ffmpeg",
    (seconds) => {
      expect(() => remakeProbeArgs("source.mp4", seconds)).toThrow();
      expect(() => parseRemakeCuts(frame(0), seconds)).toThrow();
    },
  );

  it("rejects missing frames or color channels instead of moving the cuts", () => {
    expect(() => parseRemakeCuts(frame(0) + frame(2))).toThrow();
    expect(() =>
      parseRemakeCuts(frame(0) + frame(1).split("lavfi.signalstats.VDIF")[0]),
    ).toThrow();
  });

  it("keeps both boundaries of a one-frame insert", () => {
    const data = [0, 1, 1, 60, 59, 1, 1, 1]
      .map((value, i) => frame(i, value))
      .join("");
    expect(parseRemakeCuts(data).cutFrames).toEqual([3, 4]);
  });
});

async function scanFrames(file: string, cwd: string) {
  const log = await readFfmpegLog(remakeProbeArgs(file), {
    cwd,
    timeoutMs: 10000,
  });
  return parseRemakeCuts(log);
}

describe.runIf(process.env.FFMPEG_PATH)("remake frame scan", () => {
  function probeFilm(video: string, audio?: string) {
    return withJobTempDir("remake-cuts", async (cwd) => {
      const file = join(cwd, "original.mp4");
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          video,
          ...(audio ? ["-f", "lavfi", "-i", audio, "-c:a", "aac"] : []),
          "-c:v",
          "libx264",
          "-threads",
          "1",
          file,
        ],
        { cwd, timeoutMs: 10_000 },
      );
      return scanFrames(file, cwd);
    });
  }

  it("returns the first frame of each shot on a 30 fps grid and ignores longer audio", async () => {
    const film = await probeFilm(
      "color=black:s=90x160:r=30:d=2,negate=enable='between(n,17,38)'",
      "sine=d=2.15",
    );
    expect(film).toEqual({ fps: 30, totalFrames: 60, cutFrames: [17, 39] });
  });

  it("finds a small subject jump against a continuously panning background", async () => {
    const film = await probeFilm(
      [
        "color=black:s=180x160:r=30:d=2",
        "drawgrid=w=24:h=160:t=1:color=0x404040",
        "crop=90:160:x=n:y=0:exact=1",
        "drawbox=x=12:y=60:w=18:h=20:color=white:t=fill:enable='lt(n,26)'",
        "drawbox=x=48:y=60:w=18:h=20:color=white:t=fill:enable='gte(n,26)'",
      ].join(","),
    );
    expect(film.cutFrames).toEqual([26]);
  });

  it("does not mistake frames repeated by conversion from 15 fps for jump cuts", async () => {
    const film = await probeFilm(
      "color=black:s=180x160:r=15:d=2,drawgrid=w=18:h=160:t=2:color=white,crop=90:160:x=n:y=0:exact=1",
    );
    expect(film).toEqual({ fps: 30, totalFrames: 60, cutFrames: [] });
  });

  it("finds a cut that changes color without changing luma", async () => {
    const film = await probeFilm(
      "nullsrc=s=90x160:r=30:d=2,geq=lum='128':cb='if(lt(N,31),80,175)':cr='128'",
    );
    expect(film.cutFrames).toEqual([31]);
  });

  it("rejects footage longer than a minute without silently truncating it", async () => {
    await expect(probeFilm("color=black:s=90x160:r=5:d=61")).rejects.toThrow(
      "frame count",
    );
  });
});
