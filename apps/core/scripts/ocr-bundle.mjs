/** The files a Core build must name so the deployment carries the OCR runtime. */
import { statSync } from "node:fs";
import path from "node:path";

const OCR_FILES = [
  "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
  "tesseract.js-core/tesseract-core-relaxedsimd.wasm",
  "tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm",
  "tesseract.js-core/tesseract-core-simd.wasm",
  "tesseract.js-core/tesseract-core-simd-lstm.wasm",
  "tesseract.js-core/tesseract-core.wasm",
  "tesseract.js-core/tesseract-core-lstm.wasm",
];

/** `code` is the bundle's text; its specifiers resolve from `outDir`. */
export function ocrBundleFailures(code, outDir) {
  return OCR_FILES.flatMap((file) => {
    const specifier = `../node_modules/${file}`;
    if (!code.includes(`"${specifier}"`))
      return [`${file}: the bundle does not name it, so it is not traced`];
    return statSync(path.resolve(outDir, specifier), {
      throwIfNoEntry: false,
    })?.isFile()
      ? []
      : [`${file}: not installed`];
  });
}
