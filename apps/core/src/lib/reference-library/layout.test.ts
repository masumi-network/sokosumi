import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { generateText } = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock("ai", () => ({
  gateway: (model: string) => model,
  generateText,
  Output: { object: (input: unknown) => input },
}));
vi.mock("@/lib/soko-bot/gateway-cost", () => ({
  gatewayCallUsage: () => ({ inputTokens: 0, outputTokens: 0 }),
  gatewayCostUsd: () => 0.02,
}));

import {
  describeComposition,
  fallbackPictureStyle,
  layoutBlockMap,
  pickBestPicture,
} from "./layout";

const picture = (background: string) =>
  sharp({ create: { width: 64, height: 80, channels: 3, background } })
    .jpeg()
    .toBuffer();

beforeEach(() => generateText.mockReset());

describe("layoutBlockMap", () => {
  it("keeps the frame's shape in three greys and drops every colour", async () => {
    const map = await layoutBlockMap(await picture("#3366cc"));
    const { width, height } = await sharp(map).metadata();
    expect(width).toBe(800);
    expect(height).toBe(1000);
    const { data } = await sharp(map)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(new Set(data)).toEqual(new Set([150]));
  });
});

describe("describeComposition", () => {
  it("ends on a whole sentence when the description runs long", async () => {
    // Cut mid-sentence, "A short caption sits at t" reached the image model
    // (local eval, 2026-11-21).
    const first = `A wide band spans the top ${"and more ".repeat(40)}.`;
    generateText.mockResolvedValue({
      text: `${first} A short caption sits at the bottom ${"right ".repeat(80)}`,
    });
    const { text } = await describeComposition(await picture("#ffffff"));
    expect(text).toBe(first);
  });
});

describe("pickBestPicture", () => {
  it("shows the layout first and returns the candidate it names, with why", async () => {
    generateText.mockResolvedValue({
      output: { best: 2, reason: "Clearest headline" },
    });
    const result = await pickBestPicture({
      candidates: [await picture("#fff"), await picture("#000")],
      layout: await picture("#888"),
      brief: { scene: "A press", headline: "Mint now", kind: "bold graphic" },
      look: "Flat brand look.",
    });
    expect(result).toEqual({
      index: 1,
      reason: "Clearest headline",
      costUsd: 0.02,
    });
    const content = generateText.mock.calls[0]?.[0].messages[0].content;
    // The brief, then each image after its own label.
    expect(
      content.map(
        (part: { type: string; text?: string }) => part.text ?? part.type,
      ),
    ).toEqual([
      content[0].text,
      "Layout:",
      "file",
      "Candidate 1:",
      "file",
      "Candidate 2:",
      "file",
    ]);
    expect(JSON.parse(content[0].text)).toMatchObject({
      brandLook: "Flat brand look.",
    });
  });

  it("never returns a candidate that does not exist", async () => {
    generateText.mockResolvedValue({ output: { best: 9, reason: "?" } });
    const result = await pickBestPicture({
      candidates: [await picture("#fff")],
      layout: await picture("#888"),
      brief: { scene: null, headline: null, kind: null },
      look: "",
    });
    expect(result.index).toBe(0);
  });

  it("flattens transparent light artwork onto a dark surface for vision calls", async () => {
    generateText.mockResolvedValue({ text: "Centered mark." });
    const whiteLogo = await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect x="10" y="5" width="20" height="10" fill="#ffffff"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    await describeComposition(new Uint8Array(whiteLogo));
    const filePart = generateText.mock.calls[0]?.[0].messages[0].content[1];
    const { data, info } = await sharp(filePart.data)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeLessThan(35);
    const center = (10 * info.width + 20) * info.channels;
    expect(data[center]).toBeGreaterThan(220);
  });
});

describe("fallbackPictureStyle", () => {
  it("preserves dark-surface brands instead of forcing whitespace", () => {
    const dark = fallbackPictureStyle(["#11f250", "#09090b"], {
      darkSurface: true,
    });
    expect(dark).toContain("a dark canvas and generous breathing room");
    expect(dark).not.toContain("generous whitespace");
    expect(fallbackPictureStyle(["#11f250"])).toContain("generous whitespace");
  });
});
