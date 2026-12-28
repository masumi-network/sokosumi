import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

let bundledFontconfigResolved: string | null | undefined;

export function resolveBundledFontAsset(file: string): string | undefined {
  const asset = `assets/fonts/${file}`;
  return [
    fileURLToPath(new URL(`../../${asset}`, import.meta.url)),
    fileURLToPath(new URL(`../${asset}`, import.meta.url)),
    resolve(asset),
  ].find(existsSync);
}

/**
 * Points Fontconfig at Core's bundled `assets/fonts/fonts.conf` when
 * `FONTCONFIG_FILE` is unset so Pango/librsvg/libass do not emit
 * `Fontconfig error: Cannot load default config file: File not found` on
 * serverless Linux runtimes that lack `/etc/fonts/fonts.conf`.
 */
export function ensureBundledFontconfig(): string | null {
  if (process.env.FONTCONFIG_FILE) return process.env.FONTCONFIG_FILE;
  if (bundledFontconfigResolved === undefined) {
    bundledFontconfigResolved = resolveBundledFontAsset("fonts.conf") ?? null;
  }
  if (bundledFontconfigResolved) {
    process.env.FONTCONFIG_FILE = bundledFontconfigResolved;
  }
  return bundledFontconfigResolved;
}
