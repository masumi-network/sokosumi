import { createHash } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { readDirection } from "./direction";
import { loadReferenceMaterial } from "./material";

const { download, run, probe } = vi.hoisted(() => ({
  download: vi.fn(),
  run: vi.fn(),
  probe: vi.fn(),
}));
vi.mock("@/lib/ffmpeg", () => ({ runFfmpeg: run, readFfmpegLog: probe }));
vi.mock("./source", async (original) => ({
  ...(await original<typeof import("./source")>()),
  downloadReferenceVideo: download,
}));

function reference() {
  const mp4 = Buffer.from("reference");
  const controller = new AbortController();
  const card = {
    durationSec: 6,
    referenceSha256: createHash("sha256").update(mp4).digest("hex"),
    direction: {
      idea: "Build a tower",
      invariants: ["One brick at a time"],
      shots: [0, 3].map((startSec) => ({
        startSec,
        durationSec: 3,
        camera: "Static front view",
        framing: "Centred",
        light: "Soft backlight",
        movement: "Brick arrives",
        transition: "Hard cut",
      })),
      accents: [{ atSec: 3, cue: "Clack" }],
    },
  };
  const input = {
    card,
    sourceUrl: "https://x.com/a/status/1",
    durationSec: 6,
    cutTimes: [3],
    signal: controller.signal,
  };
  return { input, controller, mp4 };
}

describe("private reference material", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("extracts a verified reference in order and removes its files", async () => {
    const { input, mp4 } = reference();
    download.mockResolvedValue(mp4);
    let shot = 0;
    run.mockImplementation(async (_args, { cwd }) => {
      await writeFile(join(cwd, `${shot}.mp4`), `clip ${shot}`);
      await writeFile(join(cwd, `${shot}-1.jpg`), `frame ${shot}`);
      shot++;
    });
    const result = await loadReferenceMaterial(input);
    expect(result.frames).toEqual([
      [Buffer.from("frame 0")],
      [Buffer.from("frame 1")],
    ]);
    expect(result.clips).toEqual([
      Buffer.from("clip 0"),
      Buffer.from("clip 1"),
    ]);
    expect(probe).not.toHaveBeenCalled();
    expect(
      await stat(run.mock.calls[0]![1].cwd, { throwIfNoEntry: false }),
    ).toBeUndefined();
  });

  it("rejects replaced bytes before opening the video", async () => {
    const { input } = reference();
    download.mockResolvedValue(Buffer.from("different"));
    await expect(loadReferenceMaterial(input)).rejects.toThrow(
      "no longer matches",
    );
    expect(run).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  it("rejects swapped cut lists and malformed direction before downloading", async () => {
    const { input } = reference();
    await expect(
      loadReferenceMaterial({ ...input, cutTimes: [4] }),
    ).rejects.toThrow("no longer matches");
    input.card.direction.shots[0]!.durationSec = 1;
    expect(readDirection(input.card)).toBeNull();
    await expect(loadReferenceMaterial(input)).rejects.toThrow(
      "no longer matches",
    );
    expect(download).not.toHaveBeenCalled();
  });

  it("rejects unbounded or invalid timelines before downloading", async () => {
    const { input } = reference();
    for (const cutTimes of [[0], [-1], [6], [1, 1], [NaN], Array(48).fill(1)]) {
      await expect(
        loadReferenceMaterial({ ...input, cutTimes }),
      ).rejects.toThrow();
    }
    expect(download).not.toHaveBeenCalled();
  });

  it("aborts between shots and removes the private job directory", async () => {
    const { input, controller, mp4 } = reference();
    download.mockResolvedValue(mp4);
    run.mockImplementationOnce(async () =>
      controller.abort(new Error("Cancelled")),
    );
    await expect(loadReferenceMaterial(input)).rejects.toThrow("Cancelled");
    expect(run).toHaveBeenCalledTimes(1);
    expect(
      await stat(run.mock.calls[0]![1].cwd, { throwIfNoEntry: false }),
    ).toBeUndefined();
  });

  it("checks file size before loading a clip", async () => {
    const { input, mp4 } = reference();
    download.mockResolvedValue(mp4);
    run.mockImplementationOnce(async (_args, { cwd }) => {
      await writeFile(join(cwd, "0.mp4"), Buffer.alloc(2 * 1024 * 1024 + 1));
    });
    await expect(loadReferenceMaterial(input)).rejects.toThrow("size limit");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
