import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { briefSchema, type Story } from "./commercial-board";
import { plates } from "./commercial-edit";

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
});
