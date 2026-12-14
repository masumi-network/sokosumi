import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  cardForCopy,
  type FeedImage,
  feedSupportingCopy,
  renderFeedImage,
} from "./cmo-coded-graphics";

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
  const insight: FeedImage = {
    brand,
    aspectRatio: "1:1",
    headline: "Review the release",
    draft: "The date changed. Check the next scheduled post.",
    feedCopy: {
      kicker: "Launch day",
      kind: "insight",
      takeaway: "Check what goes out next.",
      items: [],
    },
  };
  it("sets distinct ink, accent and paper compositions for the same fallback", async () => {
    const faces = await Promise.all(
      [0, 1, 2].map(async (layoutSeed) => {
        const rendered = await renderFeedImage({ ...insight, layoutSeed });
        return sharp(rendered).resize(1, 1).removeAlpha().raw().toBuffer();
      }),
    );
    expect(new Set(faces.map((face) => face.toString("hex"))).size).toBe(3);
  });
  it.each([
    [-1, 2],
    [-2.75, 1],
    [3.9, 0],
  ])("renders seed %s like variant %s", async (layoutSeed, variant) => {
    const rendered = await renderFeedImage({ ...insight, layoutSeed });
    const expected = await renderFeedImage({ ...insight, layoutSeed: variant });
    expect(rendered.equals(expected)).toBe(true);
  });
  it.each(["steps", "comparison", "stat"] as const)(
    "uses %s details even when the caption is ordinary prose",
    async (kind) => {
      const render = (text: string) =>
        renderFeedImage({
          ...insight,
          feedCopy: {
            ...insight.feedCopy!,
            kind,
            items: [
              { label: kind === "stat" ? "24h" : "Plan", text },
              { label: "After", text: "Review together." },
            ],
          },
        });
      expect(
        (await render("Before the launch")).equals(
          await render("After approval"),
        ),
      ).toBe(false);
    },
  );
  it.each([
    ["insight", 357],
    ["stat", 549],
  ] as const)(
    "keeps %s artwork clear of square card text",
    async (kind, top) => {
      const png = await renderFeedImage({
        ...insight,
        brand: { ...brand, accent: "#33ff44" },
        layoutSeed: 0,
        feedCopy: {
          ...insight.feedCopy!,
          kind,
          items:
            kind === "stat" ? [{ label: "24h", text: "Until launch" }] : [],
        },
      });
      const band = await sharp(png)
        .extract({ left: 785, width: 214, top, height: 58 })
        .removeAlpha()
        .raw()
        .toBuffer();
      expect(band.some((g, i) => i % 3 === 1 && g > band[i - 1]! + 80)).toBe(
        false,
      );
    },
  );
  it("uses different caption sentences when a writer echoes its slide titles", () => {
    const lessons = ["Booking", "Handoff"].map((headline, index) =>
      feedSupportingCopy({
        ...insight,
        headline,
        draft: "A visitor chooses a time. A team member accepts the meeting.",
        slide: { index, total: 2, body: headline },
      }),
    );
    expect(lessons).toEqual([
      "A visitor chooses a time.",
      "A team member accepts the meeting.",
    ]);
  });
  it("removes the title line from a combined slide without cutting a sentence that starts with it", () => {
    const lesson = (body: string) =>
      feedSupportingCopy({
        ...insight,
        headline: "The release",
        slide: { index: 0, total: 2, body },
      });
    expect(lesson("The release\nCheck the date.")).toBe("Check the date.");
    expect(lesson("The release is tomorrow.")).toBe("The release is tomorrow.");
  });
  it("draws the slide's own lesson and the post fallback below a single title", async () => {
    const slide = { index: 1, total: 3 };
    const render = (body: string) =>
      renderFeedImage({ ...insight, slide: { ...slide, body } });
    expect(
      (await render("Check the date. Then publish.")).equals(
        await render("Check the date. Then reschedule."),
      ),
    ).toBe(false);
    expect(
      (await render("Check the date.")).equals(
        await render("Review the details."),
      ),
    ).toBe(false);
    const legacy = { ...insight, feedCopy: undefined };
    expect(
      (
        await renderFeedImage({
          ...legacy,
          draft: "Check the date ".repeat(12),
        })
      ).equals(await renderFeedImage({ ...legacy, draft: "" })),
    ).toBe(false);
    expect(
      (await renderFeedImage(legacy)).equals(
        await renderFeedImage({ ...legacy, draft: "Invite the editor." }),
      ),
    ).toBe(false);
  });
  it("keeps a single headline on one panel despite trailing blank lines", async () => {
    const render = (headline: string) =>
      renderFeedImage({ brand, aspectRatio: "4:5", headline });
    expect(
      (await render("Draft ready.\n\n")).equals(await render("Draft ready.")),
    ).toBe(true);
  });
  it.each([
    "Draft ready. Deadline missed.",
    "完成しました。間に合いませんでした。",
  ])(
    "separates both sentences of %s without drawing over the footer",
    async (headline) => {
      const png = await renderFeedImage({
        brand,
        aspectRatio: "4:5",
        headline,
      });
      const feed = await sharp(png).resize(320).removeAlpha().raw().toBuffer();
      expect([...feed.subarray(0, 3)]).toEqual([174, 54, 30]);
      expect([...feed.subarray(-3)]).toEqual([255, 254, 250]);
      const upper = feed.subarray(30 * 960, 150 * 960);
      const lower = feed.subarray(200 * 960, 320 * 960);
      expect(upper.some((channel) => channel > 230)).toBe(true);
      expect(lower.some((channel) => channel < 80)).toBe(true);
    },
  );
  it.each([
    [brand, "#000000"],
    [dark, "#ffffff"],
  ] as const)("repairs unreadable body ink on $paper", async (palette, ink) => {
    const render = (color: string) =>
      renderFeedImage({
        brand: { ...palette, ink: color },
        headline: "The handoff",
        aspectRatio: "4:5",
      });
    expect((await render(palette.paper)).equals(await render(ink))).toBe(true);
  });
  it("preserves chart scale and thick bars at feed width when the accent disappears on paper", async () => {
    const png = await renderFeedImage({
      brand: { ...brand, accent: "#ffedcc" },
      aspectRatio: "16:9",
      headline: "On time",
      draft: "Before: 25%\nAfter: 75%",
    });
    const feed = await sharp(png).resize(320).greyscale().raw().toBuffer();
    const length = (row: number) =>
      feed.subarray(320 * row, 320 * (row + 1)).filter((v) => v < 100).length;
    for (const row of [88, 90, 91]) {
      expect(length(row)).toBeCloseTo(73, -1);
      expect(length(row + 43)).toBeCloseTo(220, -1);
    }
  });
  it("selects the mark for the footer and reserves a backing plate for a missing variant", async () => {
    const mark = (background: string) =>
      sharp({ create: { width: 200, height: 50, channels: 3, background } })
        .png()
        .toBuffer();
    const logo = await mark("black");
    const darkLogo = await mark("white");
    const footer = async (
      palette: typeof brand,
      layout: Partial<Omit<FeedImage, "brand">> & { photo?: Buffer },
      alternate: Buffer | null = darkLogo,
    ) => {
      const png = await renderFeedImage({
        brand: { ...palette, logo, darkLogo: alternate },
        aspectRatio: "4:5",
        headline: "Meet the maker",
        ...layout,
      });
      const strip = await sharp(png)
        .extract({ left: 75, top: 1230, width: 16, height: 1 })
        .removeAlpha()
        .raw()
        .toBuffer();
      return [[...strip.subarray(0, 3)], [...strip.subarray(-3)]];
    };
    const black = [0, 0, 0];
    const white = [255, 255, 255];
    const cover = { slide: { index: 0, total: 2 } };
    expect(await footer(brand, { photo: logo })).toEqual([black, white]);
    expect(await footer(brand, cover)).toEqual([[174, 54, 30], white]);
    expect(await footer(dark, cover)).toEqual([[255, 148, 84], black]);
    expect(await footer(brand, { slide: { index: 1, total: 2 } })).toEqual([
      [255, 254, 250],
      black,
    ]);
    expect(await footer(brand, cover, null)).toEqual([white, black]);
    const items = [
      { label: "24h", text: "Review the draft" },
      { label: "After", text: "Share the result" },
    ];
    for (const kind of ["stat", "steps", "comparison", "insight"] as const) {
      const pixels = await footer(brand, {
        feedCopy: { ...insight.feedCopy!, kind, items },
        layoutSeed: 0,
      });
      expect(pixels[1], kind).toEqual(kind === "comparison" ? black : white);
    }
    expect((await footer(dark, { product: logo }))[1]).toEqual(white);
    expect((await footer(brand, { product: logo }))[1]).toEqual(black);
  });
  it("keeps a white photo bright above the type and shades both headline and address", async () => {
    const photo = await sharp({
      create: { width: 120, height: 150, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    const png = await renderFeedImage({
      brand: { ...brand, name: "field.co" },
      aspectRatio: "4:5",
      photo,
      headline: "One day left",
    });
    const feed = await sharp(png).resize(320).greyscale().raw().toBuffer();
    expect(feed[320 * 80]).toBe(255);
    expect(feed[320 * 245]).toBeLessThanOrEqual(90);
    for (const [start, end, height] of [
      [250, 340, 18],
      [350, 380, 9],
    ] as const) {
      let rows = 0;
      for (let y = start; y < end; y++) {
        if (feed.subarray(y * 320, (y + 1) * 320).some((v) => v > 200)) rows++;
      }
      expect(rows).toBeGreaterThanOrEqual(height);
    }
  });
  it.each(["4:5", "16:9"])(
    "uses the top of a tall capture at full column width on %s",
    async (aspectRatio) => {
      const product = await sharp({
        create: { width: 400, height: 2000, channels: 3, background: "red" },
      })
        .composite([
          {
            input: {
              create: {
                width: 400,
                height: 400,
                channels: 3,
                background: "blue",
              },
            },
            top: 0,
            left: 0,
          },
        ])
        .png()
        .toBuffer();
      const png = await renderFeedImage({
        brand,
        aspectRatio,
        headline: "The real page",
        product,
      });
      const feed = await sharp(png).resize(320).removeAlpha().raw().toBuffer();
      const y = aspectRatio === "4:5" ? 160 : 80;
      const row = feed.subarray(y * 960, (y + 1) * 960);
      const blue = row.filter(
        (v, i) => i % 3 === 0 && v < 10 && row[i + 2] === 255,
      );
      expect(blue.length).toBeGreaterThan(aspectRatio === "4:5" ? 265 : 150);
      expect(row[0]).toBe(255);
      expect(row[957]).toBe(255);
    },
  );
  it("fades to paper at the cropped image edge when rounding leaves space in the box", async () => {
    const product = await sharp({
      create: { width: 11, height: 40, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    const png = await renderFeedImage({
      brand,
      aspectRatio: "4:5",
      headline: "The real page",
      product,
    });
    const strip = await sharp(png)
      .extract({ left: 540, top: 540, width: 1, height: 600 })
      .removeAlpha()
      .raw()
      .toBuffer();
    const bezel = strip.indexOf(Buffer.from(brand.ink.slice(1), "hex"));
    expect(strip[0]).toBe(0);
    expect(bezel).toBeGreaterThan(0);
    expect(strip[bezel - 3]).toBeGreaterThan(248);
  });
  it("never substitutes a headline for a broken product capture", async () => {
    await expect(
      renderFeedImage({
        brand,
        aspectRatio: "4:5",
        headline: "The real page",
        product: Buffer.from("bad capture"),
      }),
    ).rejects.toThrow();
  });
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
              const band=await sharp(png).extract({left:0,top:190,width:1080,height:520}).png().toBuffer();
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
  it("silences Fontconfig error on stderr when FONTCONFIG_FILE is unset by loading bundled fonts.conf", () => {
    const { FONTCONFIG_FILE: _omitted, ...baseEnv } = process.env;
    const env: NodeJS.ProcessEnv = { ...baseEnv, PANGOCAIRO_BACKEND: "fc" };
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
        import { renderFeedImage } from "./src/services/cmo-coded-graphics.ts";
        const png = await renderFeedImage({ brand: ${JSON.stringify({ ...brand, fonts: [] })}, aspectRatio: "1:1", headline: "Fontconfig clean" });
        console.log(png.byteLength);
      `,
      ],
      {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        env,
        encoding: "utf8",
      },
    );
    expect(result.status).toBe(0);
    expect(Number(result.stdout.trim())).toBeGreaterThan(1000);
    expect(result.stderr).not.toContain("Fontconfig error");
  });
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
