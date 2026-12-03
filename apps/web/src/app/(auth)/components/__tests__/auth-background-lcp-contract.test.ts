import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  AUTH_BACKGROUND_IMAGES,
  AUTH_BACKGROUND_SIZES,
  pickAuthBackgroundImage,
} from "@/auth/components/auth-background";

const here = dirname(fileURLToPath(import.meta.url));
const authDir = join(here, "../..");
const webRoot = join(here, "../../../../..");

function readAuth(rel: string): string {
  return readFileSync(join(authDir, rel), "utf8");
}

/** Drop comments so docs do not false-positive scans. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("auth background LCP contract (SOK-782)", () => {
  it("picks deterministically per UTC day and rotates across the catalog", () => {
    expect(AUTH_BACKGROUND_IMAGES.length).toBeGreaterThan(0);

    const morning = Date.UTC(2026, 11, 3, 8, 0, 0);
    const evening = Date.UTC(2026, 11, 3, 23, 59, 59);
    expect(pickAuthBackgroundImage(morning)).toBe(
      pickAuthBackgroundImage(evening),
    );

    const seen = new Set(
      AUTH_BACKGROUND_IMAGES.map((_, offset) =>
        pickAuthBackgroundImage(Date.UTC(2026, 11, 1 + offset, 12, 0, 0)),
      ),
    );
    expect(seen.size).toBe(AUTH_BACKGROUND_IMAGES.length);
  });

  it("ships optimized WebP background assets on disk", () => {
    for (const imagePath of AUTH_BACKGROUND_IMAGES) {
      expect(imagePath).toMatch(/\.webp$/);
      expect(existsSync(join(webRoot, "public", imagePath))).toBe(true);
    }
  });

  it("auth-background is a server module with high-priority preloaded LCP image", () => {
    const code = stripComments(readAuth("components/auth-background.tsx"));

    // Chosen server-side for first paint — not a post-hydrate surprise.
    expect(code).not.toMatch(/["']use client["']/);
    expect(code).not.toMatch(/\buseState\b/);
    expect(code).not.toMatch(/\buseMountEffect\b/);
    expect(code).not.toMatch(/\buseEffect\b/);
    expect(code).not.toMatch(/\bMath\.random\b/);

    // Half-viewport hero must preload with high fetchPriority (Next deprecates priority → preload).
    expect(code).toMatch(/\bpreload\b/);
    expect(code).toMatch(/\bfetchPriority="high"/);
    expect(code).not.toMatch(/\bpriority\b/);
    expect(code).toMatch(/from\s+["']next\/image["']/);
    expect(code).toMatch(/\bpickAuthBackgroundImage\s*\(/);
    // Below Tailwind lg the panel is hidden — sizes must not claim 50vw there.
    expect(AUTH_BACKGROUND_SIZES).toBe("(max-width: 1023px) 0px, 50vw");
    expect(code).toMatch(/\bsizes=\{AUTH_BACKGROUND_SIZES\}/);
    expect(code).toMatch(/<AuthAside\s*\/>/);
    expect(code).not.toMatch(/export default async function AuthBackground/);
  });

  it("auth layout keeps Instant opt-out, mounts AuthBackground, and avoids competing preloads", () => {
    const layout = stripComments(readAuth("layout.tsx"));
    expect(layout).toMatch(/export\s+const\s+instant\s*=\s*false/);
    expect(layout).toMatch(/<AuthBackground\s*\/>/);
    expect(layout).toMatch(/min-h-6/);
    expect(layout).not.toMatch(/<ThemedLogo[^>]*\bpriority\b/);
    expect(layout).toMatch(/<Link\s+href="\/"[^>]*prefetch=\{false\}/);
  });

  it("enables AVIF and WebP formats in next.config.ts", () => {
    const nextConfig = stripComments(
      readFileSync(join(webRoot, "next.config.ts"), "utf8"),
    );
    expect(nextConfig).toMatch(
      /formats:\s*\[\s*["']image\/avif["']\s*,\s*["']image\/webp["']\s*,?\s*\]/,
    );
  });
});
