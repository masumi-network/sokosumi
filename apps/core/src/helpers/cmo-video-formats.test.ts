import { writeFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PREVIEW_GRID } from "@/lib/cmo-video-format/remake-cuts";
import { ReferenceVideoError } from "@/lib/cmo-video-format/source";
import { expectCoreLog, expectCoreLogWhys } from "@/test/core-log";
import {
  runCmoVideoFormatAnalysis,
  titleFromSummary,
} from "./cmo-video-formats";

const { db, download, probe, measure, generateText, studioPut } = vi.hoisted(
  () => ({
    db: { findUnique: vi.fn(), updateMany: vi.fn() },
    download: vi.fn(),
    probe: vi.fn(),
    measure: vi.fn(),
    generateText: vi.fn(),
    studioPut: vi.fn(),
  }),
);
vi.mock("@/lib/db/prisma", () => ({ default: { cmoVideoFormat: db } }));
vi.mock("@/lib/image-studio/blob-store", () => ({ studioPut }));
vi.mock("@/lib/ffmpeg", () => ({
  readFfmpegLog: probe,
  runFfmpeg: measure,
}));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText,
}));
vi.mock("@/lib/cmo-video-format/source", async (original) => ({
  ...(await original<typeof import("@/lib/cmo-video-format/source")>()),
  downloadReferenceVideo: download,
}));

const ID = "01a111e2-9c09-7180-9552-44161a45e89d";
const LOG = `  Duration: 00:00:07.03, start: 0.000000
  Stream #0:0: Video: h264, yuv420p, 1080x1920, 30 fps
[Parsed_metadata_1] frame:0 pts:1 pts_time:0.07
[Parsed_metadata_1] frame:1 pts:2 pts_time:5.5
`;

describe("runCmoVideoFormatAnalysis", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.findUnique.mockResolvedValue({
      sourceUrl: "https://x.com/a/status/1",
      status: "ANALYZING",
    });
    db.updateMany.mockResolvedValue({ count: 1 });
    download.mockResolvedValue(Buffer.from("foreign-reference"));
    probe.mockResolvedValue(LOG);
    measure.mockImplementation(async (args: string[]) => {
      const grid = Buffer.alloc(703 * PREVIEW_GRID ** 2);
      grid.fill(210, 550 * PREVIEW_GRID ** 2);
      await writeFile(args.at(-1)!, grid);
    });
  });

  it("stores the shot list and rhythm without uploading media to models or blob storage", async () => {
    await runCmoVideoFormatAnalysis(ID);
    expect(generateText).not.toHaveBeenCalled();
    expect(studioPut).not.toHaveBeenCalled();
    expect(measure.mock.calls[0]![0]).toContain("-an");
    const { data } = db.updateMany.mock.calls[0]![0];
    expect(JSON.stringify(data)).not.toMatch(
      /foreign-reference|Buffer|examples/,
    );
    expect(data).toMatchObject({
      status: "READY",
      error: null,
      aspectRatio: "9:16",
      durationSec: 7.03,
      cutTimes: [0.07, 5.5],
      card: {
        durationSec: 7.03,
        beats: [
          { startSec: 0, durationSec: 0.07 },
          { startSec: 0.07, durationSec: 5.43 },
          {
            startSec: 5.5,
            durationSec: 1.53,
            picture: expect.stringContaining("bright"),
          },
        ],
      },
      soundCard: {
        bpm: 0,
        sections: [
          {
            startSec: 0,
            endSec: 7.03,
            text: expect.stringContaining("0.07, 5.5"),
          },
        ],
      },
    });
    expect(db.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: ID, title: "" },
      data: { title: "3 shots in 7.03s" },
    });
  });

  it("refuses an oversized timeline before sampling", async () => {
    probe.mockResolvedValue(LOG.replace("00:00:07.03", "00:01:01.00"));
    expectCoreLog("warn", "CMO video format analysis failed");
    await runCmoVideoFormatAnalysis(ID);
    expect(measure).not.toHaveBeenCalled();
    expect(db.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("does not overwrite the title if another analysis finished first", async () => {
    db.updateMany.mockResolvedValueOnce({ count: 0 });
    await runCmoVideoFormatAnalysis(ID);
    expect(db.updateMany).toHaveBeenCalledTimes(1);
    expect(db.updateMany.mock.calls[0]![0].where).toEqual({
      id: ID,
      status: "ANALYZING",
    });
  });

  it.each([null, { status: "READY" }])(
    "skips a deleted or completed format",
    async (row) => {
      db.findUnique.mockResolvedValue(row);
      await runCmoVideoFormatAnalysis(ID);
      expect(download).not.toHaveBeenCalled();
      expect(db.updateMany).not.toHaveBeenCalled();
    },
  );

  it("stores FAILED with the readable reason when the download fails", async () => {
    download.mockRejectedValue(
      new ReferenceVideoError("That X post has no video."),
    );
    expectCoreLogWhys("warn", "CMO video format analysis failed", [
      "Downloading or analyzing the reference video failed.",
    ]);
    await runCmoVideoFormatAnalysis(ID);
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: ID, status: "ANALYZING" },
      data: { status: "FAILED", error: "That X post has no video." },
    });
  });

  it("reports a local measurement failure without falling back to a model", async () => {
    measure.mockRejectedValue(new Error("Bad stream"));
    expectCoreLog("warn", "CMO video format analysis failed");
    await runCmoVideoFormatAnalysis(ID);
    expect(generateText).not.toHaveBeenCalled();
    expect(db.updateMany).toHaveBeenCalledTimes(1);
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: ID, status: "ANALYZING" },
      data: { status: "FAILED", error: "Analysis failed: Bad stream" },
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
