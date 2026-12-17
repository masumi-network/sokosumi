import interWoff2 from "../shell/fonts/inter.woff2?inline";
import delaWoff2 from "./fonts/dela-gothic-one.woff2?inline";

/** The names CMO's `--font-sans` and `--font-display` ask for first. */
export const CMO_FONT_SANS = "CMO Inter";
export const CMO_FONT_DISPLAY = "CMO Dela Gothic One";

function bytesOf(dataUrl: string): Uint8Array<ArrayBuffer> {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/**
 * Adds CMO.xyz's two faces (design-system.md, Type): Inter for everything and
 * Dela Gothic One for the one headline. Embedded and handed to `FontFace` as
 * bytes, as `../shell/font.ts` does: hosts' default CSP blocks `data:` fonts.
 */
export function loadCmoFonts(): void {
  if (typeof FontFace === "undefined" || !document.fonts) return;
  document.fonts.add(
    new FontFace(CMO_FONT_SANS, bytesOf(interWoff2), { weight: "400 700" }),
  );
  document.fonts.add(
    new FontFace(CMO_FONT_DISPLAY, bytesOf(delaWoff2), { weight: "400" }),
  );
}
