import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import english from "../../../../../../messages/en.json";
import {
  ACTION_NAMES,
  ASSETS,
  showGallery,
  visibleCount,
} from "./studio-gallery-page";

it("shows one More button per tile on a 390px touch screen", async () => {
  await page.viewport(390, 844);
  showGallery();
  expect(matchMedia("(hover: none)").matches).toBe(true);
  for (const name of ACTION_NAMES) expect(visibleCount(name)).toBe(0);
  expect(visibleCount("More actions")).toBe(ASSETS.length);
  for (const tile of screen.getAllByRole("figure")) {
    const box = tile.getBoundingClientRect();
    const more = within(tile)
      .getByRole("button", { name: "More actions" })
      .getBoundingClientRect();
    const select = within(tile)
      .getByRole("button", { name: english.App.Studio.select })
      .getBoundingClientRect();
    expect(more.x + more.width).toBeLessThanOrEqual(box.x + box.width);
    expect(more.y - box.y).toBeLessThan(16);
    expect(more.x).toBeGreaterThan(select.x + select.width);
    expect((more.width * more.height) / (box.width * box.height)).toBeLessThan(
      0.08,
    );
  }
});
