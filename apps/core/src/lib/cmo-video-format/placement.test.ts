import { expect, it } from "vitest";
import { shotCues, textPlacement } from "./placement";
import { PREVIEW_GRID } from "./remake-cuts";

it.each(["upper", "middle", "lower"])(
  "suggests the %s third when it has the fewest edges",
  (name) => {
    const band = ["upper", "middle", "lower"].indexOf(name);
    const pixels = Uint8Array.from({ length: 144 }, (_, i) =>
      Math.floor(i / 48) === band ? 0 : (i % 2) * 255,
    );
    expect(textPlacement(pixels, 12, 12)).toContain(`${name} third`);
  },
);

it("reports no placement preference for a flat frame", () => {
  expect(textPlacement(new Uint8Array(144), 12, 12)).toContain("No clear");
});

it("measures change inside each shot without counting the cut as movement", () => {
  const area = PREVIEW_GRID ** 2;
  const pixels = new Uint8Array(4 * area);
  pixels.fill(240, area, 2 * area);
  const [first, second] = shotCues({ totalFrames: 4, cutFrames: [2] }, pixels);
  expect(first).toMatchObject({ peakAt: 1, changeCenterPercent: [50, 50] });
  expect(second).not.toHaveProperty("peakAt");
});
