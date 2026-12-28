import { existsSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { withBrowser } from "@/lib/site-capture";
import { relativeLuminance } from "./palette";
import {
  renderVoiceoverCards,
  type VoiceoverCard,
  voiceoverAccent,
} from "./voiceover-cards";

const chrome = [
  process.env.CHROMIUM_EXECUTABLE_PATH,
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path) => path && existsSync(path));

vi.mock("@/config/env", () => ({
  getEnv: () => ({ CHROMIUM_EXECUTABLE_PATH: chrome }),
}));
vi.mock("@/lib/site-capture", { spy: true });

it("keeps a vivid brand hue and lifts dark accents above the charcoal background", () => {
  expect(voiceoverAccent(["invalid", "#fff", "#5fffa7"])).toBe("#5fffa7");
  for (const palette of [[], ["#001580"], ["#a01a34"], ["#032412"]]) {
    expect(relativeLuminance(voiceoverAccent(palette))).toBeGreaterThan(0.4);
  }
});

it("avoids launching Chromium when there are no cards", async () => {
  expect(await renderVoiceoverCards([], [])).toEqual([]);
  expect(withBrowser).not.toHaveBeenCalled();
});

describe.runIf(Boolean(chrome))("voiceover card pixels", () => {
  it("draws one deterministic batch inside the title area above the captions", async () => {
    const image = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    const hook: VoiceoverCard = {
      kind: "hook",
      title: "Which shipping option gets there first?",
      kicker: "Last delivery",
      detail: "Before the weekend",
    };
    const point: VoiceoverCard = {
      kind: "point",
      kicker: "Delivery",
      title: "Voraussichtlicher Liefertermin",
      detail: "Vor dem Wochenende",
    };
    const cards: VoiceoverCard[] = [
      hook,
      {
        kind: "stat",
        kicker: "Price",
        title: "$149.99",
        detail: "Express delivery",
      },
      {
        kind: "stat",
        kicker: "Parcel volume",
        title: "1,200,000,000,000",
        detail: "Packages shipped",
      },
      {
        kind: "compare",
        kicker: "Options",
        title: "Arrives before Saturday",
        detail: "No manual reassignment",
      },
      {
        kind: "step",
        kicker: "02",
        title: "Ask for a shipping estimate",
        detail: "Include your postcode",
      },
      point,
      point,
      point,
      point,
      { kind: "photo", kicker: "", title: "Packed order", detail: "", image },
      {
        kind: "product",
        kicker: "Weekend shipments",
        title: "Choose a shipping option before checkout",
        detail: "Verify the deadline for your address",
        image,
      },
      {
        kind: "end",
        kicker: "",
        title: "store.example",
        detail: "Get an estimate",
        image,
        dark: true,
      },
      {
        kind: "point",
        kicker: "",
        title: "Samstagszustellungsvereinbarung",
        detail: "<b>Lieferdatum</b> & Zeitfenster",
      },
      hook,
    ];
    const images = await renderVoiceoverCards(cards, ["#1300aa"]);
    expect(withBrowser).toHaveBeenCalledTimes(1);
    // The budget covers the wait for the instance's browser and the render.
    expect(withBrowser).toHaveBeenCalledWith(expect.any(Function), {
      softwareRendering: true,
      signal: expect.any(AbortSignal),
    });
    expect(images).toHaveLength(cards.length);
    expect(Buffer.from(images[0]!).equals(images.at(-1)!)).toBe(true);
    const layouts = images.filter((_, i) => cards[i] === point);
    expect(Buffer.from(layouts[0]!).equals(layouts[1]!)).toBe(false);
    expect(Buffer.from(layouts[1]!).equals(layouts[2]!)).toBe(false);
    expect(Buffer.from(layouts[0]!).equals(layouts[2]!)).toBe(false);
    expect(Buffer.from(layouts[0]!).equals(layouts[3]!)).toBe(true);
    const retry = await renderVoiceoverCards(
      [hook, point, point, point],
      ["#1300aa"],
    );
    expect(withBrowser).toHaveBeenCalledTimes(2);
    expect(retry).toHaveLength(4);
    for (const [index, png] of [images[0]!, ...layouts.slice(0, 3)].entries()) {
      expect(Buffer.from(png).equals(retry[index]!)).toBe(true);
    }
    for (const [index, png] of images.entries()) {
      const { kind } = cards[index]!;
      const { data, info } = await sharp(png)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(info).toMatchObject({ width: 1080, height: 1920 });
      let foreground = 0;
      let spill = 0;
      for (let i = 0; i < data.length; i += 3) {
        const peak = Math.max(data[i]!, data[i + 1]!, data[i + 2]!);
        const x = (i / 3) % info.width;
        const y = Math.floor(i / 3 / info.width);
        // Stats use dark ink on a bright poster with rounded corners.
        if (kind === "stat" && y < 1018) {
          if (x < 92 || x >= info.width - 92 || peak > 60) continue;
        } else if (peak < 200) continue;
        if (x < 150 || x >= 866 || y < 270 || y >= 984) spill++;
        foreground++;
      }
      expect(foreground, kind).toBeGreaterThan(5000);
      expect(spill, kind).toBe(0);
    }
  }, 60000);

  it("renders visually distinct hook templates for identical copy without safe-area spill", async () => {
    const sharedCopy = {
      kind: "hook" as const,
      kicker: "MULTICHAIN MINTS",
      title: "Adding another chain early?",
      detail: "Keep buyers on one wallet.",
    };
    const variedHooks: VoiceoverCard[] = [
      { ...sharedCopy, variant: "orbital" },
      { ...sharedCopy, variant: "sheet" },
      { ...sharedCopy, variant: "split" },
      { ...sharedCopy, variant: "monolith" },
    ];

    const images = await renderVoiceoverCards(variedHooks, ["#11f250"]);
    expect(images).toHaveLength(variedHooks.length);
    const uniqueBuffers = new Set(
      images.map((png) => Buffer.from(png).toString("base64")),
    );
    expect(uniqueBuffers.size).toBe(variedHooks.length);

    for (const [index, png] of images.entries()) {
      const variant = variedHooks[index]!.variant!;
      const { data, info } = await sharp(png)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      let foreground = 0;
      let spill = 0;
      for (let i = 0; i < data.length; i += 3) {
        const peak = Math.max(data[i]!, data[i + 1]!, data[i + 2]!);
        const x = (i / 3) % info.width;
        const y = Math.floor(i / 3 / info.width);
        if (peak < 200) continue;
        if (x < 150 || x >= 866 || y < 270 || y >= 984) {
          spill += 1;
        } else {
          foreground += 1;
        }
      }
      expect(foreground, variant).toBeGreaterThan(5000);
      expect(spill, variant).toBe(0);
    }
  }, 60000);
});
