import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { captionFontsDir, runFfmpeg } from "@/lib/ffmpeg";
import { briefSchema, type Story } from "./commercial-board";
import {
  type CommercialRenderStage,
  pageScroll,
  plates,
  renderCommercial,
} from "./commercial-edit";

vi.mock(import("@/lib/ffmpeg"), async (importOriginal) => ({
  ...(await importOriginal()),
  captionFontsDir: vi.fn(),
  runFfmpeg: vi.fn(),
}));

const baseStory: Story = {
  person: "a founder",
  unfinishedJob: "checking metrics",
  obstacle: "scattered tabs",
  result: "one clear view",
  motif: "clean desk",
  proof: "Live analytics",
  continuity: "daylight office",
  hook: "Still guessing numbers?",
  narration: "See live analytics in one clean view.",
  languageCode: "en",
  cta: "Try it today",
  music: "warm piano",
  actions: {
    hero: "Opens laptop",
    obstacle: "Switches tabs",
    detail: "Reads dashboard",
    payoff: "Closes notebook",
  },
};

/** A white page 1080 wide with a dark block of content at each `every` px. */
async function pageOf(
  height: number,
  blocks: { every: number } | { at: number[] },
) {
  const tops =
    "at" in blocks
      ? blocks.at
      : Array.from(
          { length: Math.floor(height / blocks.every) },
          (_, index) => index * blocks.every,
        );
  const block = await sharp({
    create: { width: 600, height: 100, channels: 3, background: "#123" },
  })
    .png()
    .toBuffer();
  return sharp({
    create: { width: 1080, height, channels: 3, background: "#fff" },
  })
    .composite(tops.map((top) => ({ input: block, top, left: 240 })))
    .png()
    .toBuffer();
}

describe("commercial page scroll", () => {
  const brief = briefSchema.parse({
    prompt: "Show live analytics",
    aspectRatio: "9:16",
    durationSeconds: 30,
  });

  it("cuts a page's long empty bands short and keeps its content", async () => {
    // Content at the top and the bottom, 3,800 empty pixels between.
    const page = await pageOf(6000, {
      at: [0, 200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 5900],
    });
    const scroll = await pageScroll({ brief, page });
    const { height } = await sharp(scroll!.image).metadata();
    // 2,100 px of content, 140 px kept of the band, the last block.
    expect(height).toBe(2100 + 140 + 100);
    expect(scroll!.travel).toBe(height! - 1920);
  });

  it("does not scroll a page that is empty once its bands are cut", async () => {
    const page = await pageOf(6000, { at: [0] });
    expect(await pageScroll({ brief, page })).toBeNull();
  });
});

describe("commercial plates", () => {
  it("handles oversized logos, tiny page heights, and unreadable pictures without throwing", async () => {
    const validPng = await sharp({
      create: { width: 400, height: 300, channels: 3, background: "#2244aa" },
    })
      .png()
      .toBuffer();
    const oversizedLogo = await sharp({
      create: { width: 1600, height: 1400, channels: 4, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const tinyPage = await sharp({
      create: { width: 320, height: 2, channels: 3, background: "#111111" },
    })
      .png()
      .toBuffer();

    const out = await plates({
      brand: "Acme",
      colors: ["#2244aa"],
      pictures: [Buffer.from("not-an-image"), validPng],
      page: tinyPage,
      card: { logo: oversizedLogo, dark: true, text: "acme.test" },
      brief: briefSchema.parse({
        prompt: "Show live analytics",
        aspectRatio: "9:16",
        durationSeconds: 15,
      }),
      story: baseStory,
    });

    expect(out.images.length).toBeGreaterThanOrEqual(2);
    const cardMeta = await sharp(out.card).metadata();
    expect(cardMeta.width).toBe(1080);
    expect(cardMeta.height).toBe(1920);
  });

  it("throws No real product images when all inputs are unusable", async () => {
    await expect(
      plates({
        brand: "Acme",
        colors: [],
        pictures: [Buffer.from("bad")],
        page: null,
        card: null,
        brief: briefSchema.parse({
          prompt: "Show live analytics",
          aspectRatio: "9:16",
          durationSeconds: 15,
        }),
        story: baseStory,
      }),
    ).rejects.toThrow("No real product images");
  });

  it("reports render stages in execution order during preview rendering", async () => {
    vi.mocked(captionFontsDir).mockResolvedValueOnce("/tmp/fonts");
    vi.mocked(runFfmpeg).mockImplementationOnce(
      async (args: string[], options?: { cwd?: string }) => {
        const out = args.at(-1);
        if (out && options?.cwd) {
          await writeFile(join(options.cwd, out), Buffer.from("mp4"));
        }
      },
    );
    const validPng = await sharp({
      create: { width: 400, height: 300, channels: 3, background: "#2244aa" },
    })
      .png()
      .toBuffer();
    const stages: CommercialRenderStage[] = [];

    const out = await renderCommercial(
      {
        brand: "Acme",
        colors: ["#2244aa"],
        pictures: [validPng],
        page: null,
        card: null,
        brief: briefSchema.parse({
          prompt: "Show live analytics",
          aspectRatio: "9:16",
          durationSeconds: 15,
        }),
        story: baseStory,
      },
      undefined,
      (stage) => stages.push(stage),
    );

    expect(out.toString()).toBe("mp4");
    expect(stages).toEqual([
      "render_plates",
      "render_subtitles",
      "render_fonts",
      "render_ffmpeg",
    ]);
  });

  it("renders a 30s preview starting demo at 7.5s without a post-payoff demo cut or leading card separator", async () => {
    const validPng = await sharp({
      create: { width: 400, height: 300, channels: 3, background: "#2244aa" },
    })
      .png()
      .toBuffer();

    const runPreview = async (brand: string) => {
      vi.mocked(captionFontsDir).mockResolvedValueOnce("/tmp/fonts");
      let captionsAss = "";
      let ffmpegArgs: string[] = [];
      vi.mocked(runFfmpeg).mockImplementationOnce(async (args, options) => {
        ffmpegArgs = args;
        const out = args.at(-1);
        if (options?.cwd) {
          captionsAss = await readFile(
            join(options.cwd, "captions.ass"),
            "utf8",
          );
          if (out) await writeFile(join(options.cwd, out), Buffer.from("mp4"));
        }
      });
      const out = await renderCommercial({
        brand,
        colors: ["#2244aa"],
        pictures: [validPng, validPng, validPng, validPng],
        page: null,
        card: null,
        brief: briefSchema.parse({
          prompt: "Show live analytics",
          aspectRatio: "9:16",
          durationSeconds: 30,
        }),
        story: baseStory,
      });
      return { out, captionsAss, ffmpegArgs };
    };

    const branded = await runPreview("nmkr.io");
    expect(branded.out.toString()).toBe("mp4");
    expect(branded.ffmpegArgs.join(" ")).toContain(
      "[v7][v8]concat=n=9:v=1:a=0",
    );
    expect(branded.ffmpegArgs.join(" ")).toContain("[7:v]trim=end_frame=108");
    expect(branded.captionsAss).toContain(
      "Dialogue: 1,0:00:07.50,0:00:15.00,Label,,0,0,0,,nmkr.io",
    );
    expect(branded.captionsAss).toContain(
      "Dialogue: 1,0:00:15.00,0:00:21.50,Label,,0,0,0,,Live analytics",
    );
    expect(branded.captionsAss).toContain(
      "Dialogue: 1,0:00:26.00,0:00:30.00,Card,,0,0,0,,nmkr.io · Try it today",
    );

    const page = await pageOf(5000, { every: 200 });
    vi.mocked(captionFontsDir).mockResolvedValueOnce("/tmp/fonts");
    let scrollArgs = "";
    let scrollAss = "";
    vi.mocked(runFfmpeg).mockImplementationOnce(async (args, options) => {
      scrollArgs = args.join(" ");
      scrollAss = await readFile(join(options!.cwd!, "captions.ass"), "utf8");
      await writeFile(join(options!.cwd!, args.at(-1)!), Buffer.from("mp4"));
    });
    await renderCommercial({
      brand: "nmkr.io",
      colors: ["#2244aa"],
      pictures: [],
      page,
      card: null,
      brief: briefSchema.parse({
        prompt: "Show live analytics",
        aspectRatio: "9:16",
        durationSeconds: 30,
      }),
      story: baseStory,
    });
    // The real page scrolls through demo and proof, each from where the last stopped.
    expect(scrollArgs).toContain("[3:v]crop=1080:1920:0:'0+1600*");
    expect(scrollArgs).toContain("[4:v]crop=1080:1920:0:'1600+1480*");
    expect(scrollArgs).not.toContain("zoompan=z='1+0.045");
    // No label sits on the page's own words.
    expect(scrollAss).not.toContain(",Label,,0,0,0,,nmkr.io");
    expect(scrollAss).not.toContain("Live analytics");
    // The card pushes in slowly instead of standing still.
    expect(scrollArgs).toContain("zoompan=z='1+0.04*on/96'");

    const scrollOf = async (height: number, durationSeconds: 15 | 30) => {
      vi.mocked(captionFontsDir).mockResolvedValueOnce("/tmp/fonts");
      let args = "";
      vi.mocked(runFfmpeg).mockImplementationOnce(async (all, options) => {
        args = all.join(" ");
        await writeFile(join(options!.cwd!, all.at(-1)!), Buffer.from("mp4"));
      });
      await renderCommercial({
        brand: "nmkr.io",
        colors: ["#2244aa"],
        pictures: [],
        page: await pageOf(height, { every: 200 }),
        card: null,
        brief: briefSchema.parse({
          prompt: "Show live analytics",
          aspectRatio: "9:16",
          durationSeconds,
        }),
        story: baseStory,
      });
      return args;
    };
    // A 2.25 second cut travels at most 350 px a second of a 1080p frame.
    const short = await scrollOf(6000, 15);
    expect(short).toContain("[3:v]crop=1080:1920:0:'0+1400*");
    expect(short).toContain("[4:v]crop=1080:1920:0:'1400+1400*");
    // 200 px left for the proof: it holds where the demo stopped and zooms.
    const held = await scrollOf(1920 + 1800, 30);
    expect(held).toContain("[3:v]crop=1080:1920:0:'0+1600*");
    expect(held).not.toContain("[4:v]crop=1080:1920:0:");
    expect(held).toContain(
      "[4:v]format=yuv444p,zoompan=z='1.045-0.045*on/156'",
    );

    for (const emptyBrand of ["", "   "]) {
      const blankBrand = await runPreview(emptyBrand);
      expect(blankBrand.captionsAss).toContain(
        "Dialogue: 1,0:00:26.00,0:00:30.00,Card,,0,0,0,,Try it today",
      );
      expect(blankBrand.captionsAss).not.toContain("· Try it today");
    }
  });
});
