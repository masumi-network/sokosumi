import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(join(__dirname, "../../app/globals.css"), "utf8");

it("keeps the open post's last line clear of the corner chat button in every layout", () => {
  const px = (rule: string | undefined, property: string) =>
    Number(new RegExp(`${property}:\\s*(\\d+)px`).exec(rule ?? "")?.[1]);
  const corner = /\.cuso-corner \{([^}]*)\}/.exec(css)?.[1];
  const button = /\.cuso-corner-btn \{([^}]*)\}/.exec(css)?.[1];
  // The button floats over the bottom of whatever scrolls under it.
  const covered = px(corner, "bottom") + px(button, "min-height");
  expect(covered).toBeGreaterThan(0);

  const reserves = [
    ...css.matchAll(
      /\.entry-modal-(?:preview-col|rail|single) \{[^}]*?padding:\s*\d+px \d+px (\d+)px;/g,
    ),
  ].map((match) => Number(match[1]));
  // The desktop preview column, the rail, the rail on a phone, and the single column.
  expect(reserves).toHaveLength(4);
  for (const reserve of reserves) {
    expect(reserve).toBeGreaterThanOrEqual(covered + 16);
  }
  expect(css).toMatch(
    /@media \(min-width:\s*861px\)\s*\{\s*\.entry-modal-wide \.cuso-corner \{/,
  );
});

it("lets a post's state wrap in the open post, so its reason never pushes the sheet wider", () => {
  // `.state` stays on one line on cards; in the sheet it can carry a reason
  // ("Didn't go out. X paused our posting for a day. …").
  const rule =
    /\.post-foot \.state,\s*\.sheet-state \.state\s*\{([^}]*)\}/.exec(css)?.[1];
  expect(rule).toBeDefined();
  expect(rule).toMatch(/white-space:\s*normal/);
  expect(rule).toMatch(/min-width:\s*0/);
});
