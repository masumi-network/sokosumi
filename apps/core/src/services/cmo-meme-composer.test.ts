import { existsSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { interFont } from "./cmo-feed-canvas";
import { isCmoMemePiece } from "./cmo-media-maker.service";
import {
  buildMemeScenePrompt,
  chooseMemeLayout,
  composeMemeImage,
  deriveMemeCaptions,
  wrapMemeLines,
} from "./cmo-meme-composer";

async function makeBlankScene(width = 800, height = 600): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 28, g: 36, b: 54, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

describe("cmo-meme-composer", () => {
  it("builds strictly text-free scene prompts for every meme layout", () => {
    const topBar = buildMemeScenePrompt({
      scene: "A tired founder staring at 40 open browser tabs at 4pm on Friday",
      layout: "top_bar",
    });
    expect(topBar).toContain("ZERO text");
    expect(topBar).toContain("ZERO grey browser frames");
    expect(topBar).toContain("tired founder");

    const twoPanel = buildMemeScenePrompt({
      scene: "Top: shiny pitch deck. Bottom: empty content calendar in week 4",
      layout: "two_panel",
    });
    expect(twoPanel).toContain("two-panel split scene");
  });

  it("wraps long captions cleanly within line and character caps", () => {
    const lines = wrapMemeLines(
      "Out of office. While I was gone the AI shipped a pricing discount nobody approved and three integrations we do not have yet.",
      34,
      3,
    );
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(lines[0]!.length).toBeLessThanOrEqual(34);
  });

  it("never exceeds maxLines when paragraph 1 leaves maxLines - 1 lines and paragraph 2 wraps", () => {
    const lines = wrapMemeLines(
      "Setup line fits once.\nSecond paragraph is deliberately much longer so it wraps across multiple widths.\nThird paragraph trailing.",
      28,
      2,
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("Setup line fits once.");
    expect(lines[1]!.endsWith("...")).toBe(true);
    expect(lines[1]!.length).toBeLessThanOrEqual(30);
  });

  it("derives clean top and bottom captions from drafts and headlines", () => {
    expect(
      deriveMemeCaptions({
        layout: "two_panel",
        draft:
          "What the agency pitch deck promises:\n\nWhat actually ships in week 6:",
      }),
    ).toEqual({
      topText: "What the agency pitch deck promises:",
      bottomText: "What actually ships in week 6:",
    });

    expect(
      deriveMemeCaptions({
        layout: "top_bar",
        draft: "Approve once.\n\nSpend the rest of the month shipping product.",
      }),
    ).toEqual({
      topText: "Approve once.\nSpend the rest of the month shipping product.",
      bottomText: null,
    });
  });

  it("composites top_bar, two_panel, and overlay meme images cleanly with sharp", async () => {
    const scene = await makeBlankScene(800, 600);

    const topBar = await composeMemeImage({
      sceneBuffer: scene,
      layout: "top_bar",
      topText:
        "Out of office. While I was out, the AI shipped a 40% discount nobody approved.",
      brandTag: "cmo.xyz",
    });
    expect(topBar.mimeType).toBe("image/jpeg");
    expect(topBar.width).toBe(800);
    // Top bar expands canvas height cleanly above the full-bleed scene.
    expect(topBar.height).toBeGreaterThan(600);
    expect(topBar.buffer.length).toBeGreaterThan(5_000);

    const twoPanel = await composeMemeImage({
      sceneBuffer: scene,
      layout: "two_panel",
      topText: "WEEK 1: WE ARE POSTING DAILY THIS QUARTER",
      bottomText: "WEEK 4: LAST POST WAS 19 DAYS AGO",
      format: "png",
    });
    expect(twoPanel.mimeType).toBe("image/png");
    expect(twoPanel.width).toBe(800);
    expect(twoPanel.height).toBe(600);

    const overlay = await composeMemeImage({
      sceneBuffer: scene,
      layout: "overlay",
      topText: "PRODUCTION AT 2 AM",
      bottomText: "THIS IS FINE",
    });
    expect(overlay.width).toBe(800);
    expect(overlay.height).toBe(600);
    expect(overlay.buffer.length).toBeGreaterThan(5_000);
  });

  it("renders real foreground glyphs using the bundled Inter fontfile with zero SVG text reliance", async () => {
    expect(existsSync(interFont(false))).toBe(true);
    expect(existsSync(interFont(true))).toBe(true);

    const scene = await makeBlankScene(800, 600);
    const composed = await composeMemeImage({
      sceneBuffer: scene,
      layout: "top_bar",
      topText: "Two minutes to review.\nThen zero drafts lost.",
      brandTag: "acme.io",
      theme: "light",
      format: "png",
    });

    // Extract the top caption bar region above the 600px scene and verify dark
    // foreground glyph pixels were rendered onto the white caption bar.
    const barHeight = composed.height - 600;
    expect(barHeight).toBeGreaterThan(40);
    const { data } = await sharp(composed.buffer)
      .extract({ left: 0, top: 0, width: 800, height: barHeight - 4 })
      .raw()
      .toBuffer({ resolveWithObject: true });

    let darkPixels = 0;
    let brightPixels = 0;
    for (let i = 0; i < data.length; i += 4) {
      const lum = (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
      if (lum < 80) darkPixels += 1;
      else if (lum > 240) brightPixels += 1;
    }
    expect(darkPixels).toBeGreaterThan(500);
    expect(brightPixels).toBeGreaterThan(5_000);
  });

  it("picks meme layout from visual cues and detects single-image meme pieces", () => {
    expect(
      chooseMemeLayout({
        visual: "Two-panel split comparing week 1 ambition vs week 4 reality",
      }),
    ).toBe("two_panel");
    expect(
      chooseMemeLayout({
        visual: "Exhausted founder staring at empty calendar",
        draft: "Approve once.\nShip product all month.",
      }),
    ).toBe("top_bar");
    expect(
      chooseMemeLayout({
        visual: "Exhausted founder staring at empty calendar",
        draft:
          "Me: we will publish every single day this quarter. Also me three weeks later staring at an empty calendar.",
      }),
    ).toBe("top_bar");
    // Broadened two-panel cues trigger two_panel; automatic selection never defaults to 2011 overlay.
    expect(
      chooseMemeLayout({
        visual:
          "First panel shows a calm launch checklist, second panel shows 19 Slack pings at 11pm",
      }),
    ).toBe("two_panel");
    expect(
      chooseMemeLayout({
        visual:
          "On the left a clean roadmap doc, on the right a whiteboard covered in red arrows",
      }),
    ).toBe("two_panel");
    expect(
      chooseMemeLayout({
        visual: "Single close-up of a coffee cup next to a laptop",
        draft: "Shipped on Friday.\nPager at 6am.",
      }),
    ).toBe("top_bar");

    // top_bar preserves explicit line break between setup and payoff in wrapMemeLines.
    expect(wrapMemeLines("Setup line.\nPunchline lands here.", 40, 3)).toEqual([
      "Setup line.",
      "Punchline lands here.",
    ]);

    expect(
      isCmoMemePiece({
        angle: "industry_humor",
        channel: "x",
        format: "image",
      }),
    ).toBe(true);
    expect(
      isCmoMemePiece({
        angle: "contrarian",
        channel: "x",
        format: "image",
      }),
    ).toBe(false);
    expect(
      isCmoMemePiece({
        angle: "industry_humor",
        channel: "instagram",
        format: "short_video",
      }),
    ).toBe(false);
  });
});

it("handles 1-line drafts and headline fallbacks gracefully and only throws when all copy fields are empty", async () => {
  // Multi-sentence single-line draft splits cleanly on sentence boundaries.
  expect(
    deriveMemeCaptions({
      layout: "top_bar",
      draft: "Shipped on Friday at 4:59 PM. Pager went off at 5:01 PM.",
    }),
  ).toEqual({
    topText: "Shipped on Friday at 4:59 PM.\nPager went off at 5:01 PM.",
    bottomText: null,
  });

  // Single punchy sentence on top_bar renders a valid single-line top bar PNG.
  const singleLine = deriveMemeCaptions({
    layout: "top_bar",
    draft: "When the client asks for one quick tweak before launch",
  });
  expect(singleLine).toEqual({
    topText: "When the client asks for one quick tweak before launch",
    bottomText: null,
  });
  const scene = await makeBlankScene(800, 600);
  const composed = await composeMemeImage({
    sceneBuffer: scene,
    layout: "top_bar",
    topText: singleLine.topText,
    bottomText: singleLine.bottomText,
    format: "png",
  });
  expect(composed.mimeType).toBe("image/png");
  expect(composed.height).toBeGreaterThan(600);

  // Single-sentence draft on two_panel pairs distinct headline with draft, or drops bottomText when identical.
  expect(
    deriveMemeCaptions({
      layout: "two_panel",
      headline: "What the roadmap says",
      draft: "What actually ships on Friday",
    }),
  ).toEqual({
    topText: "What the roadmap says",
    bottomText: "What actually ships on Friday",
  });
  expect(
    deriveMemeCaptions({
      layout: "two_panel",
      headline: "Same line",
      draft: "Same line",
    }),
  ).toEqual({
    topText: "Same line",
    bottomText: null,
  });

  // Empty draft falls back to headline/title instead of deadlocking production.
  expect(
    deriveMemeCaptions({
      layout: "top_bar",
      title: "Final final V7",
      headline: "File names",
      draft: null,
    }),
  ).toEqual({
    topText: "File names",
    bottomText: null,
  });

  // Throws only when draft, headline, and title are all empty.
  expect(() =>
    deriveMemeCaptions({
      layout: "top_bar",
      title: "   ",
      headline: null,
      draft: "",
    }),
  ).toThrow(/draft, headline, or title/);
});
