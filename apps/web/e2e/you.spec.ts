import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Every sidebar destination is on the Menu page. On a phone it is the only
 * menu. Its pages keep the bottom bar with Menu lit and go back to Menu by name,
 * however they were opened. The settings row is told apart from the
 * Notifications inbox.
 */
test.use(touchBelowDesktop);
// Company and Organization have rows only in an Organization. Mailboxes also
// needs a Mailbox, which nothing seeds here: unit tests cover its row.
test.use({ owner: { organization: true } });

const MENU_PAGES = [
  "/contacts",
  "/history",
  "/calendar",
  "/agents",
  "/company",
  "/organization",
  "/tables",
  "/seo",
  "/ads",
  "/competitors",
  "/connections",
];

test("a user reaches every destination from Menu", async ({
  signedInPage: page,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  const phone = testInfo.project.name === "phone";
  const errors = collectPageErrors(page);
  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await expect(page).toHaveURL(`${baseURL}/chat`);

  const tabs = page.getByRole("navigation", { name: "Main navigation" });
  const menuTab = tabs.getByRole("link", { name: "Menu" });
  const openMenu = async () => {
    // Wider screens have the sidebar; the Menu page is the phone menu.
    if (phone) await menuTab.click();
    else await page.goto("/you");
    await page.waitForURL(`${baseURL}/you`);
  };
  await openMenu();

  const menu = page.getByRole("navigation", { name: "Menu" });
  const row = (name: string) => menu.getByRole("link", { name, exact: true });
  await expect(row("Notification settings")).toHaveAttribute(
    "href",
    "/account/notifications",
  );
  await expect(row("Notifications"), "named apart from inbox").toHaveCount(0);
  await expectNoSidewaysScroll(page);

  await row("Contacts").click();
  await page.waitForURL(`${baseURL}/contacts`);

  const backToMenu = page.getByRole("link", {
    name: "Back to Menu",
    exact: true,
  });
  if (!phone) {
    // The bar and its Back belong to the phone.
    await expect(page.locator("[data-mobile-bottom-nav]")).toBeHidden();
    await expect(backToMenu).toBeHidden();
  } else {
    const expectMenuChrome = async (why: string) => {
      await expect(menuTab, why).toHaveAttribute("aria-current", "page");
      await expect(backToMenu, why).toHaveText("Menu");
    };
    for (const path of MENU_PAGES) {
      if (path !== "/contacts") {
        await openMenu();
        const link = menu.locator(`a[href="${path}"]`);
        await expect(link, `${path} row`).toBeVisible();
        await link.click();
        await page.waitForURL((url) => url.pathname === path);
      }
      await expectMenuChrome(`${path} opened from Menu`);
      await backToMenu.click();
      await page.waitForURL(`${baseURL}/you`);
    }

    // Opened by a link instead, a page still belongs to Menu.
    await page.goto("/contacts");
    await expectMenuChrome("Contacts opened directly");
    await backToMenu.click();
    await page.waitForURL(`${baseURL}/you`);
  }

  expect(errors).toEqual([]);
});
