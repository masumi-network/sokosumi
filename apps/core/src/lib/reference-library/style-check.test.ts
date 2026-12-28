import { beforeEach, describe, expect, it, vi } from "vitest";

const { generateText, aiGateway } = vi.hoisted(() => ({
  generateText: vi.fn(),
  aiGateway: vi.fn(() => (model: string) => model),
}));
vi.mock("ai", () => ({
  generateText,
  Output: { object: (input: unknown) => input },
}));
vi.mock("@/lib/ai-gateway-purpose", () => ({
  aiGateway,
}));
vi.mock("@/lib/soko-bot/gateway-cost", () => ({
  gatewayCallUsage: () => ({ inputTokens: 0, outputTokens: 0 }),
  gatewayCostUsd: () => 0.01,
}));

import sharp from "sharp";
import {
  checkStyledPicture,
  type StyleCheckVerdict,
  styleCheckPasses,
} from "./style-check";

const clean: StyleCheckVerdict = {
  text: ["Review before you pay"],
  headlineCorrect: true,
  legible: true,
  copiedFromReference: false,
  brandColours: true,
  extraMarks: false,
  logo: "correct",
  plainCorner: null,
  garbled: false,
  screenFaithful: true,
  problems: [],
};

describe("styleCheckPasses", () => {
  it("passes a clean picture and turns down each failure", () => {
    expect(styleCheckPasses(clean)).toBe(true);
    expect(styleCheckPasses({ ...clean, headlineCorrect: false })).toBe(false);
    expect(styleCheckPasses({ ...clean, extraMarks: true })).toBe(false);
  });

  // The 16 Nov test drew the logo into the print; a drawn logo needs no
  // corner, a missing one needs any plain corner, a misdrawn one fails.
  it("passes a drawn logo, or a missing one with a plain corner to place it", () => {
    expect(styleCheckPasses({ ...clean, logo: "wrong" })).toBe(false);
    expect(styleCheckPasses({ ...clean, logo: "absent" })).toBe(false);
    expect(
      styleCheckPasses({ ...clean, logo: "absent", plainCorner: "top-left" }),
    ).toBe(true);
  });

  it("turns down a picture that invents what the brand's own page shows", () => {
    expect(styleCheckPasses({ ...clean, screenFaithful: false })).toBe(false);
  });

  it("allows a neutral overlay without brand colours only on editorial photos", () => {
    const neutral = {
      ...clean,
      brandColours: false,
      supportsPost: true,
      photoIntact: true,
    };
    expect(styleCheckPasses(neutral, "photo")).toBe(true);
    expect(styleCheckPasses(neutral, "feed")).toBe(false);
    expect(styleCheckPasses(neutral, "chat")).toBe(false);
  });
});

describe("checkStyledPicture", () => {
  beforeEach(() => {
    generateText.mockReset();
    generateText.mockResolvedValue({ output: clean });
  });

  it("checks the finished photo at feed width without reserving a second logo corner", async () => {
    const picture = await sharp({
      create: { width: 1080, height: 1350, channels: 3, background: "#111" },
    })
      .png()
      .toBuffer();
    const input = {
      picture,
      reference: null,
      headline: "Review before you pay",
      colours: ["#111111"],
      lines: ["Books"],
      feedPost: "Check the title and edition before buying a book.",
    };
    const pass = {
      ...clean,
      logo: "absent",
      supportsPost: true,
      photoIntact: true,
    };
    generateText.mockResolvedValueOnce({ output: pass });
    expect(await checkStyledPicture(input)).toMatchObject({
      passes: true,
      costUsd: 0.01,
    });
    const call = generateText.mock.calls[0]![0];
    const parts = call.messages[0].content;
    expect(parts).toHaveLength(3);
    expect(JSON.parse(parts[0].text)).toMatchObject({
      feedPost: input.feedPost,
    });
    expect(await sharp(parts[1].data).metadata()).toMatchObject({
      height: 1024,
    });
    expect(await sharp(parts[2].data).metadata()).toMatchObject({
      width: 320,
      height: 400,
    });
    expect(call.system).toContain("natural colours");
    expect(call.system).toContain("photo and headline together");
    expect(call.system).toContain("faces or hands");
    expect(call.system).toContain("blank or simulated screens");
    expect(call.system).not.toContain("Look past the headline");
    expect(
      call.output.schema.safeParse({ ...clean, supportsPost: true }).success,
    ).toBe(false);
    expect(call.output.schema.safeParse(pass).success).toBe(true);
    for (const failure of [
      { legible: false },
      { supportsPost: false },
      { photoIntact: false },
      { headlineCorrect: false },
      { garbled: true },
      { extraMarks: true },
      { screenFaithful: false },
      { logo: "wrong" },
    ]) {
      generateText.mockResolvedValueOnce({ output: { ...pass, ...failure } });
      expect((await checkStyledPicture(input)).passes).toBe(false);
    }
  });

  it("omits an unreadable logo only when the photo renderer can use the brand name", async () => {
    const picture = await sharp({
      create: { width: 80, height: 80, channels: 3, background: "#111" },
    })
      .png()
      .toBuffer();
    const input = {
      picture,
      headline: "Review before you pay",
      colours: ["#111111"],
      lines: ["Books"],
      feedPost: "Verify the edition.",
      logo: Buffer.from("<html>Logo unavailable</html>"),
    };
    generateText.mockResolvedValueOnce({
      output: {
        ...clean,
        logo: "absent",
        supportsPost: true,
        photoIntact: true,
      },
    });
    expect(
      (await checkStyledPicture({ ...input, reference: null })).passes,
    ).toBe(true);
    const call = generateText.mock.calls[0]![0];
    expect(call.messages[0].content).toHaveLength(3);
    expect(call.system).not.toContain("The third image is the brand's logo");
    await expect(
      checkStyledPicture({ ...input, reference: picture }),
    ).rejects.toThrow();
    expect(generateText).toHaveBeenCalledTimes(1);
  });

  it("keeps the reference order and checks the argument only on feed jobs", async () => {
    const picture = await sharp({
      create: { width: 800, height: 400, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    const input = {
      picture,
      reference: picture,
      headline: "Review before you pay",
      colours: ["#111111"],
      logo: picture,
      brandPictures: [picture],
    };
    generateText.mockResolvedValueOnce({
      output: { ...clean, supportsPost: false },
    });
    expect(
      (await checkStyledPicture({ ...input, feedPost: "Verify the edition." }))
        .passes,
    ).toBe(false);
    const feed = generateText.mock.calls[0]![0];
    expect(feed.messages[0].content).toHaveLength(6);
    expect(
      await sharp(feed.messages[0].content.at(-1).data).metadata(),
    ).toMatchObject({ width: 320 });
    expect(feed.system).toContain("supportsPost");
    expect(feed.system).toContain("Look past the headline");
    expect(feed.system).not.toContain("photoIntact");
    expect(
      feed.output.schema.safeParse({ ...clean, supportsPost: true }).success,
    ).toBe(true);
    expect(feed.system).toContain("screenFaithful");
    expect((await checkStyledPicture(input)).passes).toBe(true);
    const chat = generateText.mock.calls[1]![0];
    expect(chat.messages[0].content).toHaveLength(5);
    expect(chat.system).not.toContain("supportsPost");
    expect(chat.output.schema.safeParse(clean).success).toBe(true);
  });

  // NMKR's scenes ask for tokens, and 8 of 46 refusals (2026-11-19) were
  // tokens read as stray coins; a real coin's mark is still turned down.
  it("reads the scene, so a token it asks for is not a stray coin", async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    await checkStyledPicture({
      picture: new Uint8Array(png),
      reference: new Uint8Array(png),
      headline: "Own the asset",
      colours: ["#11f250"],
      scene: "A hand passing a token to a buyer",
    });
    const call = generateText.mock.calls[0]?.[0];
    expect(JSON.parse(call.messages[0].content[0].text)).toMatchObject({
      scene: "A hand passing a token to a buyer",
    });
    expect(call.system).toContain(
      "A token, NFT or coin the scene asks for is asked for",
    );
    expect(call.system).toContain("real currency's or company's symbol");
    expect(aiGateway).toHaveBeenCalledWith("cmo");
  });

  // 20 of 47 rejections (2026-11-20) were "brand colours don't lead" on
  // faithful sepia and ink prints; the test lettered a second line and nmkr.io.
  it("allows period tones, a second line, the address and the drawn logo", async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 4, background: "#0000" },
    })
      .png()
      .toBuffer();
    await checkStyledPicture({
      picture: new Uint8Array(png),
      reference: new Uint8Array(png),
      headline: "Mint now",
      lines: ["Tokens and NFTs for everyone", "nmkr.io"],
      colours: ["#11f250"],
      logo: new Uint8Array(png),
    });
    const call = generateText.mock.calls[0]?.[0];
    expect(call.system).toContain("no colour outside them dominates");
    expect(call.system).not.toContain("lead the picture");
    expect(call.system).toContain("one of the lines given");
    expect(call.system).toContain("The third image is the brand's logo");
    expect(call.system).toContain("real currency's or company's symbol");
    expect(call.system).toContain("no price, number, plan name");
    expect(JSON.parse(call.messages[0].content[0].text).lines).toEqual([
      "Tokens and NFTs for everyone",
      "nmkr.io",
    ]);
    // Picture, reference, logo.
    expect(call.messages[0].content).toHaveLength(4);
  });

  // cmo-v11 borrows only the print's layout; missing its look is no failure.
  it("judges a layout-only picture by the layout, not the print's look", async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    await checkStyledPicture({
      picture: new Uint8Array(png),
      reference: new Uint8Array(png),
      headline: "Mint now",
      colours: ["#11f250"],
      layoutOnly: true,
    });
    const call = generateText.mock.calls[0]?.[0];
    expect(call.system).toContain(
      "whose LAYOUT only the picture was told to follow",
    );
    expect(call.system).toContain(
      "missing them never counts against the picture",
    );
  });

  it("flattens a transparent white logo onto a dark surface so QA can see it", async () => {
    const opaque = await sharp({
      create: { width: 16, height: 16, channels: 3, background: "#222" },
    })
      .png()
      .toBuffer();
    const whiteLogo = await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect x="10" y="5" width="20" height="10" fill="#ffffff"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    await checkStyledPicture({
      picture: new Uint8Array(opaque),
      reference: new Uint8Array(opaque),
      headline: "Mint now",
      colours: ["#11f250"],
      logo: new Uint8Array(whiteLogo),
    });
    const logoPart = generateText.mock.calls[0]?.[0].messages[0].content[3];
    const { data, info } = await sharp(logoPart.data)
      .raw()
      .toBuffer({ resolveWithObject: true });
    // Corner (0,0) was transparent -> flattened onto #111111 dark charcoal.
    expect(data[0]).toBeLessThan(35);
    // Center (20,10) holds the white wordmark -> stays bright.
    const center = (10 * info.width + 20) * info.channels;
    expect(data[center]).toBeGreaterThan(220);
  });
});
