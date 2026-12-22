import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PREVIEW_GRID } from "../lib/cmo-video-format/remake-cuts";
import { buildEdit, checkEdit, findReferences, videoRemake } from "./remake";
import { renderRemake } from "./remake-render";

const run = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) };
});

const nonPortrait = [
  { width: 1280, height: 720 },
  { width: 720, height: 720 },
];

const reference = {
  fps: 30 as const,
  totalFrames: 1226,
  cutFrames: [15, 30, 47, 61, 95, 1194],
  width: 720 as const,
  height: 1280 as const,
  sha256: "a".repeat(64),
};

describe("Cuso reference edits", () => {
  let dir: string;
  beforeEach(async () => {
    run.mockReset();
    dir = await mkdtemp(join(tmpdir(), "cuso-edit-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps a subsecond cut and the entire closing shot on the source clock", () => {
    const edit = buildEdit(reference);
    expect(edit).toMatchObject({ width: 720, height: 1280 });
    expect(edit.shots.map((s) => s.frame)).toEqual([0, ...reference.cutFrames]);
    expect(edit.shots.at(-1)).toMatchObject({ frame: 1194, frames: 32 });
    expect(edit.shots[3].frames).toBe(14);
  });

  it.each(nonPortrait)(
    "plans 9:16 from a $width x $height reference using only local text cues",
    async (size) => {
      const source = join(dir, "launch.mp4");
      await writeFile(source, "source");
      const folder = join(dir, "draft");
      const stderr = [..."YUV"]
        .map(
          (plane) =>
            `[Parsed_metadata_1] frame:0\n[Parsed_metadata_1] lavfi.signalstats.${plane}DIF=0`,
        )
        .join("\n");
      run
        .mockResolvedValueOnce({ stdout: JSON.stringify({ streams: [size] }) })
        .mockResolvedValueOnce({
          stdout: Buffer.alloc(PREVIEW_GRID ** 2),
          stderr,
        });
      const result = await videoRemake(["plan", source, folder]);
      expect(run).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ width: 720, height: 1280, shots: 1 });
      expect(result).not.toHaveProperty("preview");
      expect((await readdir(folder)).sort()).toEqual([
        "edit.json",
        "reference.json",
      ]);
      const cue = JSON.parse(
        await readFile(join(folder, "reference.json"), "utf8"),
      );
      expect(cue.visuals).toEqual([
        { frame: 0, light: "dark", textPlacement: expect.any(String) },
      ]);
      expect(cue).not.toHaveProperty("sheet");
      expect(cue).not.toHaveProperty("previewFrames");
    },
  );

  it.each(nonPortrait)(
    "refuses a $width x $height plan before rendering",
    async (size) => {
      const edit = { ...buildEdit(reference), ...size };
      await expect(checkEdit(dir, reference, edit)).rejects.toThrow(
        /width|height/,
      );
      await expect(
        renderRemake({
          ...edit,
          totalFrames: reference.totalFrames,
          output: join(dir, "final.mp4"),
        }),
      ).rejects.toThrow(/9:16/);
      await writeFile(
        join(dir, "reference.json"),
        JSON.stringify({ ...reference, ...size }),
      );
      await expect(videoRemake(["check", dir])).rejects.toThrow(/width|height/);
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("refuses an incomplete plan or cuts moved by one frame", async () => {
    const edit = buildEdit(reference);
    await expect(checkEdit(dir, reference, edit)).rejects.toThrow(/shot 1/i);
    edit.shots.splice(2, 1);
    await expect(checkEdit(dir, reference, edit)).rejects.toThrow(/count/i);
    const moved = buildEdit(reference);
    moved.shots[0].frames++;
    await expect(checkEdit(dir, reference, moved)).rejects.toThrow(/timing/i);
  });

  it("rejects the original and any reuse of the same footage under another name", async () => {
    const ref = { ...reference, cutFrames: [15], totalFrames: 30 };
    const edit = buildEdit(ref);
    for (const [i, shot] of edit.shots.entries()) {
      shot.file = i ? "second.mp4" : "first.mp4";
      shot.action = "Show the real product";
      await writeFile(join(dir, shot.file), "identical file");
    }
    await expect(checkEdit(dir, ref, edit)).rejects.toThrow(/overlap/i);
    edit.shots[1].sourceIn = 0.5;
    const verified = await checkEdit(dir, ref, edit);
    expect(verified.shots[1].sourceIn).toBe(0.5);
    const { createHash } = await import("node:crypto");
    await expect(
      checkEdit(
        dir,
        {
          ...ref,
          sha256: createHash("sha256").update("identical file").digest("hex"),
        },
        edit,
      ),
    ).rejects.toThrow(/original/i);
    edit.shots[0].file = "../movie.mp4";
    await expect(checkEdit(dir, ref, edit)).rejects.toThrow(/path/i);
  });

  it("finds startup launches separately from hype edits and testimonials", () => {
    const launches = findReferences("launch", "Linear");
    expect(launches[0].title).toMatch(/linear/i);
    expect(launches.every((x) => x.group === "launch")).toBe(true);
    expect(findReferences("hype", "").length).toBeGreaterThan(2);
    expect(
      findReferences("ugc", "").some((x) =>
        x.url.includes("1971752257239818395"),
      ),
    ).toBe(true);
    expect(findReferences("launch", "nothing-matches-this-id")).toEqual([]);
  });

  it("never overwrites an edit in progress", async () => {
    await writeFile(join(dir, "edit.json"), "work in progress");
    await expect(videoRemake(["plan", "missing.mp4", dir])).rejects.toThrow();
    expect(await readFile(join(dir, "edit.json"), "utf8")).toBe(
      "work in progress",
    );
  });
});

it("keeps unsupported sources out of automatic choices, and offers preview links separately", async () => {
  const launches = findReferences("launch", "");
  expect(launches.every((item) => item.seconds && item.seconds <= 120)).toBe(
    true,
  );
  expect(findReferences("launch", "vertical").length).toBeGreaterThan(0);
  const previews = findReferences("tiktok", "");
  expect(previews.length).toBeGreaterThan(0);
  expect(previews.every((x) => x.style === "preview")).toBe(true);
  await expect(
    videoRemake(["plan", previews[0].url, "unused"]),
  ).rejects.toThrow(/MP4/);
});

it("can find the rest of a long catalogue without resending it on every turn", async () => {
  const a = await videoRemake(["find", "launch"]);
  const b = await videoRemake(["find", "launch", "--page=2"]);
  expect(a).toHaveLength(12);
  expect(b).toHaveLength(12);
  expect(a).not.toEqual(b);
});
