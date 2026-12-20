import { beforeEach, describe, expect, it, vi } from "vitest";

import { expectCoreLog, expectCoreLogWhys } from "@/test/core-log";

const { db, downloadMock, ffmpegLogMock, generateTextMock } = vi.hoisted(
  () => ({
    db: { findUnique: vi.fn(), updateMany: vi.fn() },
    downloadMock: vi.fn(),
    ffmpegLogMock: vi.fn(),
    generateTextMock: vi.fn(),
  }),
);

vi.mock("@/lib/db/prisma", () => ({ default: { cmoVideoFormat: db } }));
vi.mock("@/lib/ffmpeg", () => ({ readFfmpegLog: ffmpegLogMock }));
vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: () => ({ model: "stub" }),
}));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: generateTextMock,
}));
vi.mock("@/lib/cmo-video-format/source", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cmo-video-format/source")>()),
  downloadReferenceVideo: downloadMock,
}));

import { ReferenceVideoError } from "@/lib/cmo-video-format/source";
import {
  runCmoVideoFormatAnalysis,
  titleFromSummary,
} from "./cmo-video-formats";

const ID = "01a111e2-9c09-7180-9552-44161a45e89d";
const LOG = `  Duration: 00:00:07.03, start: 0.000000
  Stream #0:0: Video: h264, yuv420p, 1080x1920, 30 fps
[Parsed_metadata_1] frame:0 pts:1 pts_time:0.07
[Parsed_metadata_1] frame:1 pts:2 pts_time:5.5
`;
const CARD = {
  summary:
    "Rapid-fire montage around a centred mascot that settles on the brand lockup. More detail.",
  durationSec: 7.03,
  constants: ["Mascot fixed in the centre"],
  palette: "Cobalt and white",
  typography: "Geometric sans",
  sound: "Fast electronic hits",
  beats: [
    {
      startSec: 0,
      durationSec: 0.07,
      kind: "Graphic banner",
      picture: "Blue screen",
      motion: "Flash",
      text: "",
    },
  ],
};
const SOUND = {
  summary: "Playful micro-jingle",
  bpm: 125,
  genre: ["Minimal Electronic"],
  sections: [{ startSec: 0, endSec: 7, text: "Blips", styles: ["Bouncy"] }],
};

describe("runCmoVideoFormatAnalysis", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.findUnique.mockResolvedValue({
      sourceUrl: "https://x.com/a/status/1",
    });
    db.updateMany.mockResolvedValue({ count: 1 });
    downloadMock.mockResolvedValue(Buffer.from("mp4"));
    ffmpegLogMock.mockResolvedValue(LOG);
    generateTextMock.mockImplementation(
      async (request: { telemetry: { functionId: string } }) => ({
        output:
          request.telemetry.functionId === "cmo-video-format-card"
            ? CARD
            : SOUND,
      }),
    );
  });

  it("stores the cards, cuts and aspect, and names an untitled format from its summary", async () => {
    await runCmoVideoFormatAnalysis(ID);

    const formatCall = generateTextMock.mock.calls.find(
      ([request]) => request.telemetry.functionId === "cmo-video-format-card",
    )?.[0];
    expect(JSON.stringify(formatCall.messages)).toContain(
      "hard cuts at these seconds: 0.07, 5.5 (film length 7.03s)",
    );
    expect(formatCall.messages[0].content[1]).toMatchObject({
      type: "file",
      mediaType: "video/mp4",
    });
    expect(db.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: ID, status: "ANALYZING" },
      data: {
        status: "READY",
        error: null,
        aspectRatio: "9:16",
        durationSec: 7.03,
        cutTimes: [0.07, 5.5],
        card: CARD,
        soundCard: SOUND,
      },
    });
    expect(db.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: ID, title: "" },
      data: {
        title: "Rapid-fire montage around a centred mascot that settles on…",
      },
    });
  });

  it("does nothing for a deleted format", async () => {
    db.findUnique.mockResolvedValue(null);
    await runCmoVideoFormatAnalysis(ID);
    expect(downloadMock).not.toHaveBeenCalled();
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it("stores FAILED with the readable reason when the download fails", async () => {
    downloadMock.mockRejectedValue(
      new ReferenceVideoError("That X post has no video."),
    );
    expectCoreLogWhys("warn", "CMO video format analysis failed", [
      "Downloading or analyzing the reference video failed.",
    ]);
    await runCmoVideoFormatAnalysis(ID);
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: ID, status: "ANALYZING" },
      data: { status: "FAILED", error: "That X post has no video." },
    });
  });

  it("stores FAILED when a model call fails", async () => {
    generateTextMock.mockRejectedValue(new Error("Gateway timeout"));
    expectCoreLog("warn", "CMO video format analysis failed");
    await runCmoVideoFormatAnalysis(ID);
    expect(db.updateMany).toHaveBeenCalledTimes(1);
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: ID, status: "ANALYZING" },
      data: { status: "FAILED", error: "Analysis failed: Gateway timeout" },
    });
  });
});

describe("titleFromSummary", () => {
  it("keeps a short first sentence without its full stop", () => {
    expect(titleFromSummary("Logo sting on black. Then more.")).toBe(
      "Logo sting on black",
    );
  });
});
