// Draws the pictures CMO's emails load from app.cmo.xyz (Gmail and Outlook drop
// SVG), at twice the size they are shown:
//
//   node scripts/build-cmo-email-assets.mjs
//
// The lockups are rasterised as they are, never redrawn or recoloured. Each
// pose stands in his light pool, so the Iris band and dark mode need no layers.
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";

// Core already depends on sharp; this needs no dependency of its own.
const sharp = createRequire(
  new URL("../apps/core/package.json", import.meta.url),
)("sharp");

const PUBLIC = new URL("../apps/cmo/public/", import.meta.url);
const OUT = new URL("email/", PUBLIC);
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

/** Shown at 121 × 46. */
const LOCKUP = { width: 242, height: 92 };

/** Shown at 260 × 176, Cuso 164 tall with his feet on the bottom edge. */
const STAGE = { width: 520, height: 352 };
const CUSO_HEIGHT = 328;
/** The pool runs past the bottom edge, so the band cuts it flat. */
const LIGHT_POOL = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${STAGE.width}" height="${STAGE.height}"><ellipse cx="260" cy="348" rx="220" ry="48" fill="#f5f5f5"/></svg>`,
);

/** The email's pose name, and the drawing in `public/cuso/` it shows. */
const POSES = { friendly: "friendly", pointing: "pointing", done: "correct" };

async function raster(path, size) {
  const svg = await readFile(new URL(path, PUBLIC));

  return sharp(svg)
    .resize({ ...size, fit: "contain", background: CLEAR })
    .png()
    .toBuffer();
}

await mkdir(OUT, { recursive: true });

for (const colour of ["black", "white"]) {
  const lockup = await raster(
    `logo/cmo-xyz-lockup-stacked-text-${colour}.svg`,
    LOCKUP,
  );
  await sharp(lockup).toFile(
    new URL(`logo-stacked-${colour}.png`, OUT).pathname,
  );
}

for (const [pose, drawing] of Object.entries(POSES)) {
  const cuso = await raster(`cuso/${drawing}.svg`, {
    width: STAGE.width,
    height: CUSO_HEIGHT,
  });
  await sharp(LIGHT_POOL)
    .composite([{ input: cuso, left: 0, top: STAGE.height - CUSO_HEIGHT }])
    .png({ compressionLevel: 9 })
    .toFile(new URL(`cuso-${pose}-stage.png`, OUT).pathname);
}
