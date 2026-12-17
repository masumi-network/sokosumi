import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ACTION_NAMES, showGallery, visibleCount } from "./studio-gallery-page";

it("keeps the four hover actions, and no More button, on a desktop with a mouse", async () => {
  await page.viewport(1024, 844);
  showGallery();
  expect(matchMedia("(hover: none)").matches).toBe(false);
  expect(visibleCount("More actions")).toBe(0);
  const tile = screen.getAllByRole("figure")[0];
  const reroll = within(tile).getByRole("button", { name: "Re-roll" });
  const opacity = () => getComputedStyle(reroll.parentElement!).opacity;
  expect(opacity()).toBe("0");
  await userEvent.hover(tile);
  await expect.poll(opacity).toBe("1");
  for (const name of ACTION_NAMES)
    expect(
      within(tile)
        .getByRole(name === "Download" ? "link" : "button", { name })
        .checkVisibility({ visibilityProperty: true }),
    ).toBe(true);
});
