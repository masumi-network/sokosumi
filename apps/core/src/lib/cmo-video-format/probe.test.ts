import { describe, expect, it } from "vitest";

import { aspectRatioOf, parseProbeLog } from "./probe";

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

  it("fails without a duration or a video stream", () => {
    expect(() => parseProbeLog("nothing")).toThrow("duration");
    expect(() =>
      parseProbeLog(
        "Duration: 00:00:01.00, start: 0\n Stream #0:0: Audio: aac",
      ),
    ).toThrow("video stream");
  });
});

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
