import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { expectCoreLog, expectCoreLogWhys } from "@/test/core-log";

const { db, downloadMock, ffmpegLogMock, generateTextMock } = vi.hoisted(
  () => ({
    db: { findUnique: vi.fn(), updateMany: vi.fn(), delete: vi.fn() },
    downloadMock: vi.fn(),
    ffmpegLogMock: vi.fn(),
    generateTextMock: vi.fn(),
  }),
);

vi.mock("@/lib/db/prisma", () => ({ default: { cmoVideoFormat: db } }));
const { studio, render, afterResponse } = vi.hoisted(() => ({
  studio: {
    studioPut: vi.fn(),
    studioDelete: vi.fn(),
    readStudioBlobToken: vi.fn(),
  },
  render: vi.fn(),
  afterResponse: vi.fn(),
}));
vi.mock("@/lib/image-studio/blob-store", () => studio);
vi.mock("@/helpers/after-response", () => ({ afterResponse }));
vi.mock("@/lib/ffmpeg", () => ({
  readFfmpegLog: ffmpegLogMock,
  runFfmpeg: render,
}));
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

import { readDirection } from "@/lib/cmo-video-format/direction";
import { ReferenceVideoError } from "@/lib/cmo-video-format/source";
import {
  deleteCmoVideoFormat,
  runCmoVideoFormatAnalysis,
  titleFromSummary,
} from "./cmo-video-formats";

const ID = "01a111e2-9c09-7180-9552-44161a45e89d";
const LOG = `  Duration: 00:00:07.03, start: 0.000000
  Stream #0:0: Video: h264, yuv420p, 1080x1920, 30 fps
[Parsed_metadata_1] frame:0 pts:1 pts_time:0.07
[Parsed_metadata_1] frame:1 pts:2 pts_time:5.5
`;
const DETAILS = {
  name: "Mascot-locked rapid montage",
  summary:
    "Rapid-fire montage around a centred mascot that settles on the brand lockup. More detail.",
  constants: ["Mascot fixed in the centre"],
  palette: "Cobalt and white",
  typography: "Geometric sans",
  sound: "Fast electronic hits",
};
const IDEA = "A fixed mascot stays legible while the background accelerates.";
const SHOT = {
  camera: "Static front view",
  framing: "Mascot at centre",
  light: "Flat overhead glow",
  movement: "Flash",
  transition: "Hard cut",
};
const BEAT = {
  kind: "Graphic banner",
  picture: "Blue screen",
  text: "",
};
const STORY = {
  styles: ["commercial", "design"],
  channels: ["instagram", "tiktok"],
  narration: "silent",
  moments: [
    { startSec: 0, role: "hook", action: "A flash" },
    { startSec: 1.75, role: "action", action: "Hold the mascot" },
    { startSec: 5.5, role: "payoff", action: "Reveal the logo" },
  ],
};
const MODEL_CARD = {
  story: STORY,
  ...DETAILS,
  idea: IDEA,
  beats: [1, 2, 3].map((index) => ({ index, ...BEAT, ...SHOT })),
};
const TIMINGS = [
  { startSec: 0, durationSec: 0.07 },
  { startSec: 0.07, durationSec: 5.43 },
  { startSec: 5.5, durationSec: 1.53 },
];
const DIRECTION = {
  idea: IDEA,
  invariants: DETAILS.constants,
  shots: TIMINGS.map((time) => ({ ...time, ...SHOT })),
  accents: [{ atSec: 0.07, cue: "Bell on flash" }],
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
      status: "ANALYZING",
    });
    db.updateMany.mockResolvedValue({ count: 1 });
    downloadMock.mockResolvedValue(Buffer.from("mp4"));
    ffmpegLogMock.mockResolvedValue(LOG);
    generateTextMock.mockImplementation(
      async (request: { telemetry: { functionId: string } }) => ({
        output:
          request.telemetry.functionId === "cmo-video-format-card"
            ? MODEL_CARD
            : { ...SOUND, accents: DIRECTION.accents },
      }),
    );
  });

  it("stores the cards, cuts and aspect, and gives an untitled format the card's short name", async () => {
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
        card: {
          ...DETAILS,
          story: STORY,
          durationSec: 7.03,
          beats: TIMINGS.map((time) => ({
            ...time,
            ...BEAT,
            motion: SHOT.movement,
          })),
          direction: DIRECTION,
          referenceSha256: createHash("sha256").update("mp4").digest("hex"),
        },
        soundCard: {
          ...SOUND,
          sections: [{ ...SOUND.sections[0], endSec: 7.03 }],
        },
      },
    });
    expect(db.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: ID, title: "" },
      data: { title: "Mascot-locked rapid montage" },
    });
    expect(readDirection(db.updateMany.mock.calls[0]![0].data.card)).toEqual(
      DIRECTION,
    );
  });

  it("refuses an oversized timeline before asking either model", async () => {
    ffmpegLogMock.mockResolvedValue(LOG.replace("00:00:07.03", "00:01:01.00"));
    expectCoreLog("warn", "CMO video format analysis failed");
    await runCmoVideoFormatAnalysis(ID);
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(db.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  describe("private examples", () => {
    beforeEach(() => {
      studio.readStudioBlobToken.mockReturnValue("local-test-only");
      let index = 0;
      render.mockImplementation(async (_args, { cwd }) => {
        await writeFile(
          join(cwd, `${index++}-1.jpg`),
          Buffer.from([255, 216, 255, 217]),
        );
      });
    });

    it("stores one private object and deletes it with the format", async () => {
      await runCmoVideoFormatAnalysis(ID);
      const { card } = db.updateMany.mock.calls[0]![0].data;
      expect(card.examples).toMatchObject({
        formatId: ID,
        lengths: [[4], [4], [4]],
      });
      expect(studio.studioPut).toHaveBeenCalledTimes(1);
      const path = `cmo-video-formats/${ID}/${card.examples.objectId}.bin`;
      expect(studio.studioPut).toHaveBeenCalledWith(
        path,
        expect.any(Buffer),
        expect.objectContaining({
          access: "private",
          allowOverwrite: false,
          addRandomSuffix: false,
        }),
      );
      expect(JSON.stringify(card)).not.toContain("Buffer");
      db.delete.mockResolvedValueOnce({ card });
      await deleteCmoVideoFormat(ID);
      expect(db.delete).toHaveBeenCalledWith({
        where: { id: ID },
        select: { card: true },
      });
      expect(studio.studioDelete).not.toHaveBeenCalled();
      await afterResponse.mock.calls[0]![0]();
      expect(studio.studioDelete).toHaveBeenCalledWith(
        path,
        expect.any(Object),
      );
    });

    it("removes its own upload when a competing analysis or deletion wins", async () => {
      db.updateMany.mockResolvedValueOnce({ count: 0 });
      await runCmoVideoFormatAnalysis(ID);
      expect(studio.studioDelete).toHaveBeenCalledWith(
        studio.studioPut.mock.calls[0]![0],
        expect.any(Object),
      );
      expect(db.updateMany).toHaveBeenCalledTimes(1);
    });

    it("keeps a successfully committed object when the database reply is lost", async () => {
      db.updateMany.mockImplementationOnce(async ({ data }) => {
        db.findUnique.mockResolvedValueOnce({ card: data.card });
        throw new Error("Response lost");
      });
      expectCoreLog("warn", "CMO video format analysis failed");
      await runCmoVideoFormatAnalysis(ID);
      expect(studio.studioPut).toHaveBeenCalledTimes(1);
      expect(studio.studioDelete).not.toHaveBeenCalled();
    });

    it("still saves the verified card when private storage fails", async () => {
      studio.studioPut.mockRejectedValueOnce(new Error("Unavailable"));
      expectCoreLog("warn", "Private reference examples unavailable");
      await runCmoVideoFormatAnalysis(ID);
      const { data } = db.updateMany.mock.calls[0]![0];
      expect(data.status).toBe("READY");
      expect(data.card).not.toHaveProperty("examples");
      expect(studio.studioDelete).toHaveBeenCalledWith(
        studio.studioPut.mock.calls[0]![0],
        expect.any(Object),
      );
    });
  });

  it.each([
    [
      "out-of-order shots",
      { ...MODEL_CARD, beats: MODEL_CARD.beats.toReversed() },
      SOUND,
    ],
    [
      "missing shot",
      { ...MODEL_CARD, beats: MODEL_CARD.beats.slice(1) },
      SOUND,
    ],
    [
      "accent past the end",
      MODEL_CARD,
      { ...SOUND, accents: [{ atSec: 8, cue: "Hit" }] },
    ],
    [
      "soundtrack gap",
      MODEL_CARD,
      { ...SOUND, sections: [{ ...SOUND.sections[0], startSec: 3 }] },
    ],
  ] as const)(
    "rejects an invalid analysis with %s",
    async (_reason, card, sound) => {
      generateTextMock
        .mockResolvedValueOnce({ output: card })
        .mockResolvedValueOnce({ output: { accents: [], ...sound } });
      expectCoreLog("warn", "CMO video format analysis failed");
      await runCmoVideoFormatAnalysis(ID);
      expect(db.updateMany).toHaveBeenCalledTimes(1);
      expect(db.updateMany).toHaveBeenCalledWith({
        where: { id: ID, status: "ANALYZING" },
        data: { status: "FAILED", error: expect.any(String) },
      });
    },
  );

  it("does not analyze a completed format again", async () => {
    db.findUnique.mockResolvedValue({ status: "READY" });
    await runCmoVideoFormatAnalysis(ID);
    expect(downloadMock).not.toHaveBeenCalled();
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
