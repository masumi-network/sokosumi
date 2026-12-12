import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { renderVideoCards, runFfmpeg, verifyVideoMaster } = vi.hoisted(() => ({
  renderVideoCards: vi.fn(),
  runFfmpeg: vi.fn(),
  verifyVideoMaster: vi.fn(),
}));
vi.mock("./video-review", () => ({ verifyVideoMaster }));
vi.mock("./video-cards", () => ({ renderVideoCards }));
vi.mock("@/lib/ffmpeg", () => ({
  CAPTION_FONT_FAMILY: "Montserrat Black",
  captionFontsDir: async () => "/fonts",
  runFfmpeg,
}));

import { editShortVideo } from "./talking-video-edit";

/** "New winter menu. From 3 December. Come taste it." */
const WORDS = [
  ["New", "winter", "menu."],
  ["From", "3", "December."],
  ["Come", "taste", "it."],
].flatMap((sentence, index) =>
  sentence.map((text, word) => ({
    text,
    start: index * 1.5 + word * 0.4,
    end: index * 1.5 + word * 0.4 + 0.3,
  })),
);

const BRAND = { colors: ["#6400FF"], font: "Inter" };

let seen: { args: string[]; captions: string; files: string[] } | null = null;

beforeEach(() => {
  seen = null;
  renderVideoCards.mockReset();
  runFfmpeg.mockReset();
  verifyVideoMaster.mockReset().mockResolvedValue(undefined);
  runFfmpeg.mockImplementation(
    async (args: string[], { cwd }: { cwd: string }) => {
      const { readdir } = await import("node:fs/promises");
      seen = {
        args,
        captions: await readFile(path.join(cwd, "captions.ass"), "utf8"),
        files: await readdir(cwd),
      };
      await writeFile(path.join(cwd, "edited.mp4"), "video");
    },
  );
});

const launch = (extra: object = {}) =>
  editShortVideo({
    format: "launch",
    voice: new Uint8Array([1]),
    words: WORDS,
    seconds: 4.5,
    hookLine: "New winter menu",
    pictures: [new Uint8Array([2])],
    launch: { date: "3 December", brand: BRAND },
    ...extra,
  });

describe("a launch short", () => {
  it("shows its date card in the brand over the sentence that says when, without captions under it", async () => {
    renderVideoCards.mockResolvedValue([new Uint8Array([9])]);

    await launch({ shape: "4:5" });

    expect(renderVideoCards).toHaveBeenCalledWith(
      [{ kind: "date", date: "3 December", text: "New winter menu" }],
      BRAND,
      "4:5",
    );
    expect(seen!.files).toContain("card-0.png");
    expect(seen!.args.join(" ")).toMatch(/overlay.*between\(t,/);
    expect(seen!.captions).toContain("Caption,,0,0,0,,{\\c&H0000E6FF&}menu.");
    expect(seen!.captions).toContain("taste");
    expect(seen!.captions).not.toContain("December.");
    // The hook line makes way for the card that repeats it.
    expect(seen!.captions).toMatch(
      /0:00:00\.00,0:00:01\.\d\d,Hook,,0,0,0,,New winter menu/,
    );
  });

  it("is made with its captions and no card when the card cannot be drawn", async () => {
    renderVideoCards.mockResolvedValue(null);

    const edited = await launch();

    expect(edited).not.toBeNull();
    expect(seen!.files).not.toContain("card-0.png");
    expect(seen!.captions).toContain("December.");
  });

  it("shows the date over a launch told in one sentence, the hook line making way", async () => {
    renderVideoCards.mockResolvedValue([new Uint8Array([9])]);
    const one = WORDS.slice(0, 3).map((word, index) =>
      index === 2 ? { ...word, text: "menu, 3 December." } : word,
    );

    await launch({ words: one, seconds: 1.5 });

    expect(renderVideoCards).toHaveBeenCalledWith(
      [{ kind: "date", date: "3 December", text: "New winter menu" }],
      BRAND,
      "9:16",
    );
    expect(seen!.files).toContain("card-0.png");
    expect(seen!.args.join(" ")).toMatch(/between\(t,0(\.0+)?,/);
    expect(seen!.captions).not.toContain(",Hook,");
    expect(seen!.captions).not.toContain("December.");
  });

  it("keeps a one-sentence launch's hook line and captions when its card cannot be drawn", async () => {
    renderVideoCards.mockResolvedValue(null);
    const one = WORDS.slice(0, 3);

    await launch({ words: one, seconds: 1.5 });

    expect(seen!.files).not.toContain("card-0.png");
    expect(seen!.captions).toContain(",Hook,,0,0,0,,New winter menu");
    expect(seen!.captions).toContain("menu.");
  });

  it("withholds a broken master even when ffmpeg produced bytes", async () => {
    verifyVideoMaster.mockRejectedValueOnce(new Error("Silent video master"));
    await expect(launch()).rejects.toThrow("Silent video master");
    expect(verifyVideoMaster).toHaveBeenCalledWith(
      expect.stringMatching(/edited\.mp4$/),
      expect.any(Number),
      30,
    );
  });

  it("refuses a blank or music-only substitution for a narrated short", async () => {
    await expect(launch({ pictures: [] })).rejects.toThrow("no real pictures");
    await expect(launch({ voice: undefined })).rejects.toThrow(
      "missing its narration",
    );
    expect(runFfmpeg).not.toHaveBeenCalled();
  });

  it("draws no card for any other format", async () => {
    await launch({ format: "voiceover" });

    expect(renderVideoCards).not.toHaveBeenCalled();
    expect(seen!.captions).toContain("December.");
  });
});
