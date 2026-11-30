import { beforeEach, describe, expect, it, vi } from "vitest";

const generateText = vi.hoisted(() => vi.fn());
vi.mock("ai", () => ({ generateText }));
vi.mock("@/lib/ai-gateway-purpose", () => ({
  aiGateway: () => ({ languageModel: (id: string) => id }),
}));

import { IMAGE_TEXT_MODEL, readImageText } from "./image-text.js";

beforeEach(() => generateText.mockReset());

describe("readImageText", () => {
  it("sends the image to the model and returns its text", async () => {
    generateText.mockResolvedValueOnce({ text: "  Total 12.50\n" });
    const image = new Uint8Array([1, 2]);
    expect(await readImageText(image, "image/png")).toBe("Total 12.50");
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        model: IMAGE_TEXT_MODEL,
        messages: [
          {
            role: "user",
            content: [{ type: "file", mediaType: "image/png", data: image }],
          },
        ],
      }),
    );
  });

  it("returns nothing when the model finds no text", async () => {
    generateText.mockResolvedValueOnce({ text: "NO_TEXT" });
    expect(await readImageText(new Uint8Array(), "image/jpeg")).toBe("");
  });
});
