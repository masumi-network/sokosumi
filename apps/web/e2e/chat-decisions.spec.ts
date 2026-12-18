import { expect } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new user opens a new channel's Decisions log (on the phone from the
 * header's More chat options menu, by touch and by mouse) and then Catch up's
 * Decisions tab. The log stays open and, with no decisions, carries no note on
 * fixing one. Catch up's tabs stay on screen while the Decisions tab loads.
 */
const FIX_NOTE = /If one is wrong/;

test.use({
  ...touchBelowDesktop,
  owner: { name: "Ada Tester", organization: true },
});

test("decisions log opens and stays without a fix note; Catch up tabs stay while a tab loads", async ({
  signedInPage: page,
}, testInfo) => {
  const name = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/chat");
  await rejectNonEssentialCookies(page);

  if (name === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Chats" })
      .click();
  }
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  if (name === "tablet") await showSidebar.click();
  // The chat list redraws once rooms load; a tap before that can be lost.
  await expect(page.getByText("No direct messages yet.")).toBeVisible();
  await page.getByRole("button", { name: "Create channel" }).click();
  await page
    .getByRole("textbox", { name: "Name" })
    .pressSequentially("Launch Plans", { delay: 30 });
  const createDialog = page.getByRole("dialog", { name: "Create a channel" });
  await createDialog.getByRole("button", { name: "Next", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Add people to Launch Plans" })
    .getByRole("button", { name: "Create" })
    .click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);
  await expect(page.getByText("No messages yet")).toBeVisible();

  const log = page.getByTestId("room-decisions-panel");
  const menu = page.getByRole("button", { name: "More chat options" });
  const menuItem = page.getByRole("menuitem", { name: "Decisions" });

  // Wait for any open/close animations to settle before asserting the log stayed open.
  const expectLogStaysOpen = async () => {
    await expect(
      log.getByText("No decisions here yet.", { exact: false }),
    ).toBeVisible();
    await log.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished));
    });
    await expect(log).toBeVisible();
  };

  if (name === "phone") {
    await menu.tap();
    await menuItem.tap();
    await expectLogStaysOpen();
    await page.keyboard.press("Escape");
    await expect(log).toBeHidden();
    // A mouse leaving the picked item used to hand focus back to the
    // closing menu, which closed the log (a narrow window, a trackpad).
    await menu.click();
    await menuItem.click();
  } else {
    await page.getByRole("button", { name: "Decisions" }).click();
  }
  await expectLogStaysOpen();
  await expect(log.getByText(FIX_NOTE)).toBeHidden();
  await page.keyboard.press("Escape");

  if (name === "phone") {
    await page.getByRole("link", { name: "Back to chats" }).click();
    await expect(page).toHaveURL(/\/chat(\/rooms)?$/);
  }
  if (name === "tablet" && (await showSidebar.isVisible())) {
    await showSidebar.click();
  }
  await page.getByRole("link", { name: "Catch up" }).click();
  const tabs = page.getByRole("navigation", { name: "Catch up sections" });
  await expect(tabs).toBeVisible();
  await tabs.getByRole("link", { name: "Saved" }).click();
  await expect(page).toHaveURL(/\/chat\/catch-up\/saved$/);
  await expect(page.getByText("Nothing saved yet")).toBeVisible();

  // Hold the Decisions page's navigation read (not its prefetch) so the
  // tab's loading shell stays up long enough to look at.
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await page.route(/\/chat\/catch-up\/decisions\?_rsc=/, async (route) => {
    const headers = route.request().headers();
    if (!headers["next-router-prefetch"]) await held;
    await route.continue();
  });
  await tabs.getByRole("link", { name: "Decisions" }).click();
  const loading = page.getByTestId("chat-unread-view-loading");
  await expect(loading).toBeVisible();
  await expect(tabs).toBeVisible();
  release();
  await expect(page).toHaveURL(/\/chat\/catch-up\/decisions$/);
  await expect(page.getByTestId("decisions-empty")).toBeVisible();
  await expect(loading).toBeHidden();
  await expect(page.getByText(FIX_NOTE)).toBeHidden();
  await expect(tabs.getByRole("link", { name: "Decisions" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(errors).toEqual([]);
});
