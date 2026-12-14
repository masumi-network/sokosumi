import { readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import { inspectStudioPixels } from "./studio-pixel-review";

vi.mock("tesseract.js", () => ({
  default: {
    OEM: {},
    PSM: {},
    createWorker: async () => {
      throw new Error("missing wasm");
    },
  },
}));

const core = path.resolve(import.meta.dirname, "../../..");
const script = path.join(core, "scripts/ocr-bundle.mjs");

describe("OCR packaging", () => {
  it("names every runtime file the deployment has to carry", async () => {
    const { ocrBundleFailures } = await import(script);
    const source = readFileSync(
      path.join(import.meta.dirname, "studio-pixel-review.ts"),
      "utf8",
    );
    expect(ocrBundleFailures(source, path.join(core, "dist"))).toEqual([]);
    expect(ocrBundleFailures("", path.join(core, "dist"))).toHaveLength(7);
  });

  it("records an unavailable text check and leaves it unknown", async () => {
    expectCoreLog("warn", "Skipped the image text checks");
    const bytes = await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    const { findings } = await inspectStudioPixels(bytes, "1:1", {
      noText: true,
    });
    expect(findings).toContainEqual(
      expect.objectContaining({ id: "unwanted_text", pass: null }),
    );
  });
});
