import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { cardForCopy, renderFeedImage } from "./cmo-coded-graphics";

const brand = {
  name: "Field & Co",
  fonts: ["Inter"],
  paper: "#fffefa",
  ink: "#111821",
  accent: "#ae361e",
  logo: null,
  dark: false,
};
const dark = {
  ...brand,
  paper: "#10141a",
  ink: "#fffefa",
  accent: "#ff9454",
  dark: true,
};

describe("copy to layout", () => {
  it.each(["Old way/New way", "Before/After", "Myth/Reality"])(
    "preserves both sides of %s",
    (pair) => {
      const [a, b] = pair.split("/");
      expect(
        cardForCopy("The handoff", `${a}: Ask twice\n${b}: Read the brief`),
      ).toEqual({
        kind: "comparison",
        rows: [
          { label: a, text: "Ask twice" },
          { label: b, text: "Read the brief" },
        ],
      });
    },
  );
  it("keeps decimal punctuation and parses percentage magnitudes", () => {
    expect(cardForCopy("Share", "April: 12,5%\nMay: 50%")).toEqual({
      kind: "chart",
      rows: [
        { label: "April", text: "12,5%", value: 12.5 },
        { label: "May", text: "50%", value: 50 },
      ],
    });
  });
  it.each([
    "A: 10%\nB: 300%",
    "A: 7%\nB: $20",
    "A: 7%\nB: 8%\nThis third label is too long to fit: 90%",
    "A: 0%",
    "One\nTwo",
    "- Only one",
  ])("avoids guessing a scale or series from %s", (text) => {
    expect(cardForCopy("Results", text)).toEqual({ kind: "headline" });
  });
  it("does not invent quote marks or attribution", () => {
    expect(cardForCopy("Ship small.", "")).toEqual({ kind: "headline" });
    expect(cardForCopy("“Ship small.”", "")).toEqual({ kind: "quote" });
  });
});
describe("feed raster", () => {
  it.each([
    ["regular", "“WWWW”", "“iiii”"],
    ["bold", "WWWW", "iiii"],
  ])(
    "renders proportional %s glyphs with no system fonts",
    (_, wide, narrow) => {
      const dir = mkdtempSync(join(tmpdir(), "cmo-fonts-"));
      try {
        const config = join(dir, "fonts.conf");
        writeFileSync(config, "<fontconfig></fontconfig>");
        const output = execFileSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            `
            import sharp from "sharp";
            import {renderFeedImage} from "./src/services/cmo-coded-graphics.ts";
            process.chdir(process.argv[1]);
            for(const headline of process.argv.slice(2)){
              const png=await renderFeedImage({brand:${JSON.stringify({ ...brand, fonts: [] })},aspectRatio:"1:1",headline});
              const band=await sharp(png).extract({left:0,top:190,width:1080,height:640}).png().toBuffer();
              const {info}=await sharp(band).trim().png().toBuffer({resolveWithObject:true});
              console.log(info.width,info.height);
            }
          `,
            dir,
            wide,
            narrow,
          ],
          {
            cwd: fileURLToPath(new URL("../../", import.meta.url)),
            env: {
              ...process.env,
              FONTCONFIG_FILE: config,
              PANGOCAIRO_BACKEND: "fc",
            },
            encoding: "utf8",
          },
        );
        const [wideWidth, wideHeight, narrowWidth, narrowHeight] = output
          .trim()
          .split(/\s+/)
          .map(Number);
        expect(wideWidth).toBeGreaterThan(2 * narrowWidth);
        expect(Math.min(wideHeight, narrowHeight)).toBeGreaterThan(70);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  it.each(["", "   \t"])("rejects an empty headline %j", async (headline) => {
    await expect(
      renderFeedImage({ brand, aspectRatio: "1:1", headline }),
    ).rejects.toThrow("headline");
  });
  it.each(["paper", "ink", "accent"])(
    "rejects malformed %s before creating markup",
    async (field) => {
      await expect(
        renderFeedImage({
          brand: { ...brand, [field]: '#000000" size="999' },
          headline: "Valid copy",
          aspectRatio: "1:1",
        }),
      ).rejects.toThrow("#RRGGBB");
    },
  );
  it("fits quoted copy on a square when the requested ratio is unknown", async () => {
    const input = {
      brand,
      headline: `"It's ready" & <check>`,
      aspectRatio: "unexpected",
    };
    expect(await renderFeedImage(input)).toEqual(
      await renderFeedImage({ ...input, aspectRatio: "1:1" }),
    );
  });
  it("uses ink when a stat's accent is too close to the paper", async () => {
    const input = {
      brand: { ...brand, accent: "#fffdfb" },
      headline: "87% fewer clicks",
      aspectRatio: "1:1",
    };
    expect(await renderFeedImage(input)).toEqual(
      await renderFeedImage({
        ...input,
        brand: { ...brand, accent: brand.ink },
      }),
    );
  });
  it.each([
    ["16:9", 1600, 900, "Before: One queue\nAfter: A shared inbox"],
    ["4:5", 1080, 1350, "Spring: 0%\nSummer: 100%"],
    ["1:1", 1080, 1080, "- Choose\n- Draft\n- Check\n- Send"],
    ["9:16", 1080, 1920, ""],
  ] as const)(
    "fits %s with safe outer margins",
    async (aspectRatio, width, height, draft) => {
      const input = { brand, aspectRatio, draft, headline: "W".repeat(60) };
      const png = await renderFeedImage(input);
      expect((await renderFeedImage(input)).equals(png)).toBe(true);
      expect(await sharp(png).metadata()).toMatchObject({
        width,
        height,
        format: "png",
      });
      const { channels } = await sharp(png).stats();
      expect(channels[0]!.stdev).toBeGreaterThan(10);
      for (const left of [0, width - 40]) {
        const pixels = await sharp(png)
          .extract({ left, top: 0, width: 40, height })
          .raw()
          .toBuffer();
        expect(new Set(pixels)).toEqual(new Set([255, 254, 250]));
      }
    },
  );
  it("places distinct slides with safe markup, a real logo and a dark surface", async () => {
    const logo = await sharp({
      create: { width: 280, height: 55, channels: 3, background: "#00ff00" },
    })
      .png()
      .toBuffer();
    const input = {
      brand: { ...dark, logo },
      aspectRatio: "4:5",
      headline: "R&D <launch> “café”",
    };
    const render = (index: number) =>
      renderFeedImage({ ...input, slide: { index, total: 3 } });
    const png = await render(0);
    expect(png.equals(await render(1))).toBe(false);
    const pixels = await sharp(png)
      .extract({ left: 90, top: 1230, width: 10, height: 10 })
      .raw()
      .toBuffer();
    expect([...pixels.slice(0, 3)]).toEqual([0, 255, 0]);
  });
  it.each([
    "A quieter workday",
    "“Decide before the call.”",
    "35% fewer calls",
    "130,000 conversations",
  ])("keeps the subject above the overlay for %s", async (headline) => {
    const photo = await sharp({
      create: { width: 300, height: 300, channels: 3, background: "#446677" },
    })
      .jpeg()
      .toBuffer();
    const png = await renderFeedImage({
      brand: dark,
      aspectRatio: "16:9",
      photo,
      headline,
      jpeg: true,
    });
    expect(await sharp(png).metadata()).toMatchObject({
      format: "jpeg",
      width: 1600,
      height: 900,
    });
    const data = await sharp(png).raw().toBuffer();
    expect(data[0]).toBeCloseTo(68, -1);
    expect(data.at(-1)).toBeLessThan(45);
  });
});
