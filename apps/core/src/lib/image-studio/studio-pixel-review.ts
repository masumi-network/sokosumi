import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { StudioImageIntent } from "@sokosumi/utils";
import pTimeout from "p-timeout";
import sharp, { type Sharp } from "sharp";
import {
  type HeadlineWord,
  headlineLayoutChecks,
  type StudioPixelFinding,
  storySeamCheck,
} from "./ad-eval-checks";

export async function inspectStudioPixels(
  bytes: Buffer | Uint8Array,
  ratio: string,
  intent: StudioImageIntent,
  readText = Boolean(intent.requiredLines?.length || intent.noText),
) {
  const image = sharp(bytes, { limitInputPixels: 20_000_000 }).autoOrient();
  const {
    autoOrient: { width, height },
  } = await image.metadata();
  const [w, h] = ratio.split(":").map(Number);
  const findings: StudioPixelFinding[] = [
    { id: "aspect", pass: Math.abs(width / height / (w / h) - 1) <= 0.011 },
  ];
  if (ratio === "9:16") {
    const { data, info } = await image
      .clone()
      .resize(96, 192, { fit: "fill" })
      .removeAlpha()
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    findings.push(storySeamCheck(data, info.width, info.height));
  }
  const ocr = readText
    ? await readStudioWords(image).catch(() => undefined)
    : undefined;
  const words = ocr?.words ?? [];
  const lines = ocr?.lines;
  if (intent.noText) {
    // Shadows and texture can produce sparse one-character OCR guesses.
    // Keep every token in the audit; only clear lettering triggers a paid remake.
    const lettering = words.filter(
      (word) => word.confidence >= 75 && /[\p{L}\p{N}]/u.test(word.text),
    );
    findings.push({
      id: "unwanted_text",
      pass: ocr ? !lettering.length : null,
      measured: lettering.length,
    });
  }
  findings.push(...headlineLayoutChecks(words, intent));
  return { findings, words, lines, width, height };
}

export async function readStudioWords(image: Sharp) {
  const { default: Tesseract } = await import("tesseract.js");
  const require = createRequire(import.meta.url);
  const langPath = dirname(
    require.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"),
  );
  const startupError = Promise.withResolvers<never>();
  const starting = Tesseract.createWorker("eng", Tesseract.OEM.LSTM_ONLY, {
    langPath,
    cacheMethod: "none",
    errorHandler: startupError.reject,
    workerPath: require.resolve("tesseract.js/src/worker-script/node/index.js"),
  });
  const worker = await pTimeout(
    Promise.race([starting, startupError.promise]),
    {
      milliseconds: 15_000,
    },
  ).catch((error: unknown) => {
    // A worker that finishes loading after the deadline still needs disposal.
    void starting.then((late) => late.terminate()).catch(() => undefined);
    throw error;
  });
  try {
    await worker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
    });
    const { data: raster, info } = await image
      .clone()
      .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });
    const { data } = await pTimeout(
      worker.recognize(raster, {}, { blocks: true, text: true }),
      { milliseconds: 15_000 },
    );
    const lines = data.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const words: HeadlineWord[] = [];
    for (const block of data.blocks ?? [])
      for (const paragraph of block.paragraphs)
        for (const line of paragraph.lines) {
          for (const word of line.words) {
            const { x0, y0, x1, y1 } = word.bbox;
            words.push({
              text: word.text.trim(),
              confidence: word.confidence,
              baseline:
                (line.baseline.y0 + line.baseline.y1) / (2 * info.height),
              box: {
                left: x0 / info.width,
                top: y0 / info.height,
                right: x1 / info.width,
                bottom: y1 / info.height,
              },
            });
          }
        }
    return { words, lines };
  } finally {
    await worker.terminate();
  }
}
