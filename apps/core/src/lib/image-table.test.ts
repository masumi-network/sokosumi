import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  generate: vi.fn(async (_options: Record<string, unknown>) => ({
    output: { rows: [["Item"], ["Tea"]] },
  })),
}));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: spies.generate,
}));

import { readImageTable } from "./image-table";

beforeEach(() => vi.clearAllMocks());

describe("readImageTable", () => {
  it("keeps the photo in the EU, keeps nothing and caps the output", async () => {
    expect(await readImageTable(new Uint8Array(4), "image/png")).toEqual([
      ["Item"],
      ["Tea"],
    ]);
    const options = spies.generate.mock.calls[0][0] as {
      providerOptions: { gateway: Record<string, unknown> };
      maxOutputTokens: number;
      messages: { content: { mediaType: string }[] }[];
    };
    expect(options.providerOptions.gateway).toMatchObject({
      inferenceRegion: { scope: "zone", geoRegion: "eu" },
      only: ["vertex"],
      zeroDataRetention: true,
      disallowPromptTraining: true,
    });
    expect(options.maxOutputTokens).toBe(16_000);
    expect(options.messages[0].content[0].mediaType).toBe("image/png");
  });
});
