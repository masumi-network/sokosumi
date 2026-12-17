import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { captionFontsDir, runFfmpeg } from "@/lib/ffmpeg";
import { briefSchema, type Story } from "./commercial-board";
import {
  type CommercialRenderStage,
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
});
