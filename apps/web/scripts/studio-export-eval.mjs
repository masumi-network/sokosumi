import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build } from "vite";

// Exercise the same canvas and font code used by the download button.
const [input, output, headline, logoPosition, palette = "[]"] =
  process.argv.slice(2);
const entry = new URL(
  "../src/app/(app)/projects/components/image-studio/studio-ad-headline.ts",
  import.meta.url,
);
const bundle = await build({
  configFile: false,
  logLevel: "silent",
  build: {
    write: false,
    lib: {
      entry: fileURLToPath(entry),
      formats: ["iife"],
      name: "StudioExport",
    },
  },
});
const browser = await chromium.launch({
  channel: process.env.VERIFY_SOKOSUMI_CHANNEL || "chrome",
});
try {
  const page = await browser.newPage();
  await page.addStyleTag({
    content: ":root { --media-ground: #000000; --on-media: #ffffff; }",
  });
  await page.route("**/*", (route) => route.abort());
  await page.addScriptTag({
    content: bundle[0].output.find((chunk) => chunk.type === "chunk").code,
  });
  const encoded = await page.evaluate(
    async ({ bytes, headline, logoPosition, colors }) => {
      const source = new Blob([Uint8Array.fromBase64(bytes)], {
        type: "image/png",
      });
      const png = await globalThis.StudioExport.renderStudioHeadline(
        source,
        headline,
        logoPosition,
        { colors },
      );
      return new Uint8Array(await png.arrayBuffer()).toBase64();
    },
    {
      colors: JSON.parse(palette),
      bytes: (await readFile(input)).toString("base64"),
      headline,
      logoPosition,
    },
  );
  await writeFile(output, Buffer.from(encoded, "base64"));
} finally {
  await browser.close();
}
