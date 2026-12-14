import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { renderVideoCards, runFfmpeg, reviewEdit } = vi.hoisted(() => ({
  renderVideoCards: vi.fn(),
  runFfmpeg: vi.fn(),
  reviewEdit: vi.fn(),
}));
vi.mock("./talking-video-review", async (original) => ({
  ...(await original<typeof import("./talking-video-review")>()),
  reviewEdit,
}));
vi.mock("./video-cards", () => ({ renderVideoCards }));
vi.mock("@/lib/ffmpeg", () => ({
  CAPTION_FONT_FAMILY: "Montserrat Black",
  captionFontsDir: async () => "/fonts",
  runFfmpeg,
}));

import {
  editShortVideo,
  editTalkingVideo,
  readingTimings,
} from "./talking-video-edit";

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
  reviewEdit.mockReset().mockResolvedValue([]);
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
    pictures: [{ bytes: new Uint8Array([2]) }],
    launch: { date: "3 December", brand: BRAND },
    ...extra,
  });

describe("a launch short", () => {
  it("shows its date card in the brand over the sentence that says when, without captions under it", async () => {
    renderVideoCards.mockResolvedValue([new Uint8Array([9])]);

    await launch({ shape: "4:5" });

    expect(renderVideoCards).toHaveBeenCalledWith(
      [{ kind: "title", text: "From 3 December." }],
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
      [{ kind: "title", text: "New winter menu, 3 December." }],
      BRAND,
      "9:16",
    );
    expect(seen!.files).toContain("card-0.png");
    expect(seen!.args.join(" ")).toMatch(/between\(t,0(\.0+)?,/);
    expect(seen!.captions).not.toContain(",Hook,");
    expect(seen!.captions).not.toContain("December.");
  });

  it("preserves the date and captions when a one-sentence launch card cannot be drawn", async () => {
    renderVideoCards.mockResolvedValue(null);
    const one = WORDS.slice(0, 3);

    await launch({ words: one, seconds: 1.5 });

    expect(seen!.files).not.toContain("card-0.png");
    expect(seen!.captions).toContain(",Label,,0,0,0,,3 December");
    expect(seen!.captions).toContain("menu.");
  });

  it("withholds a broken master even when ffmpeg produced bytes", async () => {
    reviewEdit.mockRejectedValueOnce(new Error("Silent video master"));
    await expect(launch()).rejects.toMatchObject({
      cause: expect.objectContaining({ message: "Silent video master" }),
    });
    expect(reviewEdit).toHaveBeenCalledWith(
      expect.stringMatching(/edited\.mp4$/),
      expect.objectContaining({ cuts: expect.any(Array) }),
      expect.objectContaining({ words: WORDS }),
    );
  });

  it("replaces only the rejected launch graphic with the original timed captions and reviews the new master", async () => {
    renderVideoCards.mockResolvedValue([new Uint8Array([9])]);
    reviewEdit.mockResolvedValueOnce([
      { beat: 2, start: 1.26, end: 2.52, issue: "overlay", reuse: 0 },
    ]);
    await launch();
    expect(renderVideoCards).toHaveBeenCalledTimes(1);
    expect(runFfmpeg).toHaveBeenCalledTimes(2);
    expect(reviewEdit).toHaveBeenCalledTimes(2);
    expect(seen!.captions).toContain("December.");
    expect(seen!.captions).toContain(",CaptionBox,");
    expect(seen!.args).not.toContain("card-0.png");
    expect(reviewEdit.mock.calls[1]![1].cuts).toEqual(
      reviewEdit.mock.calls[0]![1].cuts,
    );
  });

  it("never suppresses the spoken line for a date card shorter than its fades", async () => {
    renderVideoCards.mockResolvedValue([new Uint8Array([9])]);
    await launch({
      words: [{ text: "Today.", start: 0, end: 0.15 }],
      seconds: 0.35,
    });
    expect(renderVideoCards).not.toHaveBeenCalled();
    expect(seen!.captions).toContain("Today.");
  });

  it("withholds a twice-rejected edit without a third render", async () => {
    reviewEdit.mockResolvedValue([
      { beat: 1, start: 0, end: 1.26, issue: "overlay", reuse: 0 },
    ]);
    await expect(launch()).rejects.toThrow("visual review");
    expect(reviewEdit).toHaveBeenCalledTimes(2);
    expect(runFfmpeg).toHaveBeenCalledTimes(2);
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

it("returns to the original speaker just for an irrelevant B-roll insert", async () => {
  const words = readingTimings("Your crowded inbox needs a day off. Try this.");
  reviewEdit.mockResolvedValueOnce([
    { beat: 2, start: 1, end: 3, issue: "mismatch", reuse: 0 },
  ]);
  const result = await editTalkingVideo({
    clip: new Uint8Array([1]),
    broll: new Uint8Array([2]),
    clipSeconds: words.at(-1)!.end,
    hookLine: null,
    words,
  });
  const [before, after] = reviewEdit.mock.calls.map((call) => call[1]);
  expect(before.cuts[1].shot).toBe("broll");
  expect(after.cuts).toEqual(
    before.cuts.map((cut: { shot: string }) =>
      cut.shot === "broll" ? { ...cut, shot: "camera", zoom: 1 } : cut,
    ),
  );
  expect(before.captions).toEqual(after.captions);
  expect(seen!.args).not.toContain("broll.mp4");
  expect(result?.usedBroll).toBe(false);
});

it("fits a reframed tall picture between the opening title and captions", async () => {
  reviewEdit.mockResolvedValueOnce([
    { beat: 1, start: 0, end: 1.26, issue: "framing", reuse: 0 },
  ]);
  await launch({
    format: "voiceover",
    pictures: [
      { bytes: new Uint8Array([1]), viewport: { top: 464, height: 548 } },
      { bytes: new Uint8Array([2]) },
    ],
  });
  const graph = seen!.args.join(" ");
  expect(graph).toContain(
    "[pf0]scale=780:548:force_original_aspect_ratio=decrease",
  );
  expect(graph).toContain("overlay=120+(780-w)/2:464+(548-h)/2");
});

it("reserves room for the whole title without moving the donor shot", async () => {
  reviewEdit.mockResolvedValueOnce([
    { beat: 1, start: 0, end: 1.5, issue: "mismatch", reuse: 3 },
    { beat: 2, start: 1.5, end: 3, issue: "mismatch", reuse: 3 },
  ]);
  await launch({
    format: "voiceover",
    words: [
      { text: "From", start: 0, end: 1.5 },
      { text: "here.", start: 1.5, end: 3 },
      { text: "Next.", start: 3, end: 4 },
    ],
    seconds: 4,
    pictures: [
      { bytes: new Uint8Array([1]) },
      { bytes: new Uint8Array([2]), viewport: { top: 240, height: 772 } },
    ],
  });
  const graph = seen!.args.join(" ");
  expect(graph).toContain("[pf0]crop=iw:548:");
  expect(graph).toContain("[pb0][pt0]overlay=(1020-w)/2:464");
  expect(graph).toContain("[pb1][pt1]overlay=(1020-w)/2:464");
  expect(graph).toContain("[pf2]crop=iw:772:");
  expect(graph).toContain("[pb2][pt2]overlay=(1020-w)/2:240");
});

it("reuses the specific insert selected by the judge without moving other shots", async () => {
  reviewEdit.mockResolvedValueOnce([
    { beat: 1, start: 0, end: 1.26, issue: "mismatch", reuse: 3 },
  ]);
  await launch({
    format: "voiceover",
    pictures: [1, 2, 3].map((n) => ({ bytes: new Uint8Array([n]) })),
  });
  const [before, after] = reviewEdit.mock.calls.map((call) => call[1]);
  expect(after.cuts[0]).toEqual({
    ...before.cuts[2],
    motion: {
      index: before.cuts[2].motion.index,
      offset: 0,
      duration: before.cuts[0].end - before.cuts[0].start,
    },
    start: before.cuts[0].start,
    end: before.cuts[0].end,
  });
  expect(after.cuts.slice(1)).toEqual(before.cuts.slice(1));
});

it.each(["defect", "continuity"])(
  "changes motion for a single-cut voiceover %s without losing the last picture",
  async (issue) => {
    reviewEdit.mockResolvedValueOnce([
      { beat: 3, start: 2.52, end: 3.78, issue, reuse: 0 },
    ]);
    await launch({
      format: "voiceover",
      pictures: [1, 2, 3].map((n) => ({ bytes: new Uint8Array([n]) })),
    });
    const [before, after] = reviewEdit.mock.calls.map((call) => call[1]);
    const proof = before.cuts[2];
    expect(proof).toMatchObject({ picture: 2, motion: { index: 2 } });
    expect(after.cuts).toEqual(
      before.cuts.with(2, {
        ...proof,
        motion: { ...proof.motion, index: 3 },
      }),
    );
  },
);

it("recuts a stalled hold without replacing the proof with the opening picture", async () => {
  const words = readingTimings(
    "Pick a date. Choose a seat. The last screen shows your table number and the time to arrive for dinner.",
  );
  reviewEdit.mockResolvedValueOnce([
    { beat: 4, start: 5, end: 7, issue: "defect", reuse: 0 },
  ]);
  await launch({
    format: "voiceover",
    pictures: [1, 2, 3].map((n) => ({ bytes: new Uint8Array([n]) })),
    words,
    seconds: words.at(-1)!.end,
  });
  const [before, after] = reviewEdit.mock.calls.map((call) => call[1]);
  const held = before.cuts[3];
  expect(held.picture).toBe(2);
  expect(held.motion.offset).toBeGreaterThan(0);
  expect(after.cuts).toEqual(
    before.cuts.with(3, {
      ...held,
      motion: { index: 3, offset: 0, duration: held.end - held.start },
    }),
  );
});

it("keeps a date that only appeared on a rejected card", async () => {
  renderVideoCards.mockResolvedValue([new Uint8Array([9])]);
  reviewEdit.mockResolvedValueOnce([
    { beat: 2, start: 1.26, end: 2.52, issue: "overlay", reuse: 0 },
  ]);
  const words = WORDS.map((word, index) => ({
    ...word,
    text: ["Doors", "open", "soon."][index - 3] ?? word.text,
  }));
  await launch({ words });
  expect(seen!.captions).toContain("3 December");
  expect(seen!.captions).toContain("soon.");
  expect(seen!.args).not.toContain("card-0.png");
});
