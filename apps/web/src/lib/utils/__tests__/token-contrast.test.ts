import { describe, expect, it } from "vitest";

import {
  BRIDGES,
  contrastOf,
  GLOBALS_CSS,
  luminanceOf,
  THEMES,
} from "@/test/theme-tokens";

/**
 * The Masumi Family guide (5.2) fixes the palette; 5.11 fixes the floors. Where
 * the guide's own role table misses a floor, `globals.css` takes the nearest
 * neutral step that clears it, and this pins the pair rather than the value.
 */
const TEXT = 4.5;
const NON_TEXT = 3;

/** [foreground, background, floor]. Each pair is one the app renders. */
const PAIRS: [string, string, number][] = [
  ["foreground", "background", TEXT],
  ["foreground", "card-background", TEXT],
  ["muted-foreground", "background", TEXT],
  ["muted-foreground", "card-background", TEXT],
  ["muted-foreground", "muted", TEXT],
  ["muted-foreground", "quinary", TEXT],
  ["muted-foreground", "quaternary", TEXT],
  ["primary-foreground", "primary", TEXT],
  ["primary-foreground", "primary-hover", TEXT],
  ["sidebar-primary-foreground", "sidebar-primary", TEXT],
  ["sidebar-accent-foreground", "sidebar-accent", TEXT],
  ["tertiary-foreground", "sidebar-accent", TEXT],
  ["muted-foreground", "sidebar-accent", TEXT],
  ["sidebar-accent-foreground", "sidebar-hover", TEXT],
  ["tertiary-foreground", "sidebar-hover", TEXT],
  ["muted-foreground", "sidebar-hover", TEXT],
  ["secondary-foreground", "secondary", TEXT],
  ["background-muted", "foreground", TEXT],
  ["input", "background", NON_TEXT],
  ["input", "card-background", NON_TEXT],
  ["ring", "background", NON_TEXT],
  ["social-x-link", "background", TEXT],
  ...[
    "status-warning",
    "status-info",
    "status-success",
    "status-destructive",
  ].flatMap((token): [string, string, number][] => [
    [token, "background", TEXT],
    [token, "muted", TEXT],
  ]),
];

describe("token contrast", () => {
  for (const [theme, block] of Object.entries(THEMES)) {
    it.each(PAIRS)(
      `${theme}: --%s on --%s clears its floor`,
      (fg, bg, floor) => {
        expect(contrastOf(block, fg, bg)).toBeGreaterThanOrEqual(floor);
      },
    );

    it(`${theme}: the primary rests on its Iris and hovers to Iris Flower`, () => {
      // Iris Flower reads 7.3:1 on Neutral 950 against 2.7:1 on white, so
      // dark rests on Dark Iris (Proposed) and only hover is full Iris.
      const rest = theme === "dark" ? "#d141d1" : "#ff51ff";
      expect(block).toMatch(new RegExp(`--primary:\\s*${rest};`, "i"));
      expect(block).toMatch(new RegExp(`--status-working:\\s*${rest};`, "i"));
      expect(block).toMatch(/--primary-hover:\s*#ff51ff;/i);
    });

    it(`${theme}: --sidebar-hover sits strictly between --sidebar and --sidebar-accent`, () => {
      const rest = luminanceOf(block, "sidebar");
      const hover = luminanceOf(block, "sidebar-hover");
      const selected = luminanceOf(block, "sidebar-accent");
      expect(hover).toBeGreaterThan(Math.min(rest, selected));
      expect(hover).toBeLessThan(Math.max(rest, selected));
    });
  }

  it("bridges --sidebar-hover in @theme inline", () => {
    expect(BRIDGES).toMatch(
      /--color-sidebar-hover:\s*var\(\s*--sidebar-hover\s*\);/,
    );
  });

  it("keeps the retired info ramp retired", () => {
    // Every consumer of --semantic-info meant "in flight", never
    // "information". Reintroducing it recreates the duplicate role.
    expect(GLOBALS_CSS).not.toMatch(/--semantic-info(-[a-z]+)?:/);
    expect(GLOBALS_CSS).not.toContain("--color-semantic-info");
  });
});
