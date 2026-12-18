import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ROOM_COMPOSER_TEXTAREA_CLASSNAME } from "@/components/chat/room-message-composer";
import { APP_VIEWPORT_BASE } from "@/lib/app-viewport";
import { EDITABLE_TEXT_SIZE_CLASSNAME } from "@/lib/utils/editable-text-size";

/**
 * iOS Safari auto-zooms focused controls when computed font-size < 16px.
 * Prevent focus zoom via 16px mobile editable typography (`text-base md:text-sm`)
 * instead of locking pinch-to-zoom (`maximumScale: 1` / `userScalable: false`),
 * which violates WCAG 1.4.4 Resize Text.
 */

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const VIEWPORT_LAYOUTS = [
  "app/layout.tsx",
  "app/(app)/chat/layout.tsx",
] as const;

describe("iOS focus-zoom guard", () => {
  it("APP_VIEWPORT_BASE allows pinch-to-zoom (no maximumScale or userScalable lock)", () => {
    expect("maximumScale" in APP_VIEWPORT_BASE).toBe(false);
    expect("userScalable" in APP_VIEWPORT_BASE).toBe(false);
    const source = readFileSync(
      path.join(SRC_ROOT, "lib/app-viewport.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/maximumScale\s*:/);
    expect(source).not.toMatch(/userScalable\s*:\s*false/);
  });

  it.each(VIEWPORT_LAYOUTS)(
    "%s spreads APP_VIEWPORT_BASE into the viewport export",
    (rel) => {
      const content = readFileSync(path.join(SRC_ROOT, rel), "utf8");
      expect(content).toMatch(
        /import\s*\{\s*APP_VIEWPORT_BASE\s*\}\s*from\s*["']@\/lib\/app-viewport["']/,
      );
      const block = content.match(
        /export const viewport:\s*Viewport\s*=\s*\{([\s\S]*?)\n\};/,
      );
      expect(block, `missing viewport export object in ${rel}`).not.toBeNull();
      expect(block?.[1]).toMatch(/\.\.\.APP_VIEWPORT_BASE\b/);
    },
  );

  it("editables use text-base md:text-sm (no px floor)", () => {
    expect(EDITABLE_TEXT_SIZE_CLASSNAME).toBe("text-base md:text-sm");
    expect(EDITABLE_TEXT_SIZE_CLASSNAME).not.toMatch(/16px/);
    expect(ROOM_COMPOSER_TEXTAREA_CLASSNAME).toContain("text-base");
    expect(ROOM_COMPOSER_TEXTAREA_CLASSNAME).toContain("md:text-sm");
  });
});
