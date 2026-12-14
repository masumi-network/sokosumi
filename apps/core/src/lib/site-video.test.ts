import { describe, expect, it } from "vitest";

import { sniffSiteVideoType } from "./site-video";

const bytes = (...parts: (string | number[])[]) =>
  Buffer.concat(
    parts.map((part) =>
      typeof part === "string"
        ? Buffer.from(part, "latin1")
        : Buffer.from(part),
    ),
  );

describe("sniffSiteVideoType", () => {
  it("names an ISO media file by its brand and a WebM by its EBML header", () => {
    expect(sniffSiteVideoType(bytes([0, 0, 0, 32], "ftypisom", "rest"))).toBe(
      "video/mp4",
    );
    expect(sniffSiteVideoType(bytes([0, 0, 0, 20], "ftypqt  ", "rest"))).toBe(
      "video/quicktime",
    );
    expect(
      sniffSiteVideoType(bytes([0x1a, 0x45, 0xdf, 0xa3], "webm-body")),
    ).toBe("video/webm");
  });

  it("knows nothing else as a video, whatever it is called", () => {
    expect(sniffSiteVideoType(bytes("<!doctype html><html>"))).toBeNull();
    expect(
      sniffSiteVideoType(bytes([0xff, 0xd8, 0xff, 0xe0], "JFIF")),
    ).toBeNull();
    expect(sniffSiteVideoType(bytes("ftyp"))).toBeNull();
    expect(sniffSiteVideoType(new Uint8Array())).toBeNull();
  });
});
