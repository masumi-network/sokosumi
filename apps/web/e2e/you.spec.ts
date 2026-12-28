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
 * menu. Pages opened from it keep the Menu tab lit and go back to Menu by name,
 * and the settings row is told apart from the Notifications inbox.
 */
test.use(touchBelowDesktop);

test("a user reaches every destination from Menu", async ({
  signedInPage: page,
  context,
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
  // Rows carry `from=you` and keep their own params.
  for (const [name, path] of [
    ["Agents", "/agents"],
    ["TikTok Studio", "/tiktok-studio"],
    ["Contacts", "/contacts"],
  ]) {
    const href = new URL((await row(name).getAttribute("href")) ?? "", baseURL);
    expect(href.pathname, `${name} row`).toBe(path);
    expect(href.searchParams.get("from"), `${name} marker`).toBe("you");
  }
  await expect(row("Notification settings")).toHaveAttribute(
    "href",
    "/account/notifications",
  );
  await expect(row("Notifications"), "named apart from inbox").toHaveCount(0);
  await expectNoSidewaysScroll(page);

  await row("Contacts").click();
  await page.waitForURL(`${baseURL}/contacts?from=you`);

  if (phone) {
    const backToMenu = page.getByRole("link", {
      name: "Back to Menu",
      exact: true,
    });
    for (const [name, path] of [
      ["Contacts", "/contacts"],
      ["Credit history", "/history"],
      ["Calendar", "/calendar"],
      ["Agents", "/agents"],
    ]) {
      if (name !== "Contacts") {
        await openMenu();
        await row(name).click();
        await page.waitForURL((url) => url.pathname === path);
      }
      await expect(menuTab, `${name} keeps Menu lit`).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(backToMenu).toHaveText("Menu");
      await backToMenu.click();
      await page.waitForURL(`${baseURL}/you`);
    }

    const expectMenuChrome = async (why: string) => {
      await expect(menuTab, why).toHaveAttribute("aria-current", "page");
      await expect(backToMenu, why).toHaveCount(1);
    };
    const expectOwnChrome = async (why: string) => {
      await expect(
        tabs.getByRole("link", { name: "Home" }),
        why,
      ).toHaveAttribute("aria-current", "page");
      await expect(backToMenu, why).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Go to home" }),
        why,
      ).toHaveCount(1);
    };

    // Each visit keeps its own chrome through Back, Forward and reload.
    await row("Contacts").click();
    await page.waitForURL(`${baseURL}/contacts?from=you`);
    await page.goBack();
    await page.waitForURL(`${baseURL}/you`);
    await page.goForward();
    await page.waitForURL(`${baseURL}/contacts?from=you`);
    await expectMenuChrome("Forward to Contacts opened from Menu");
    await page.reload();
    await expectMenuChrome("reload of Contacts opened from Menu");

    // A fresh visit that did not come from Menu keeps Home.
    await page.goto("/contacts");
    await expectOwnChrome("Contacts opened directly");

    // A Cmd/Ctrl-click opens a marked new tab and leaves this tab alone:
    // Back here still lands on the earlier, unmarked visit.
    await menuTab.click();
    await page.waitForURL(`${baseURL}/you`);
    const [newTab] = await Promise.all([
      context.waitForEvent("page"),
      row("Contacts").click({ modifiers: ["ControlOrMeta"] }),
    ]);
    await expect(newTab).toHaveURL(
      (url) =>
        url.pathname === "/contacts" && url.searchParams.get("from") === "you",
    );
    await newTab.close();
    await expect(page).toHaveURL(`${baseURL}/you`);
    await page.goBack();
    await page.waitForURL(`${baseURL}/contacts`);
    await expectOwnChrome("Back to the visit opened directly");
    await openMenu();

    await row("Ads").click();
    await page.waitForURL((url) => url.pathname === "/ads");
    await backToMenu.click();
    await page.waitForURL(`${baseURL}/you`);
  }

  expect(errors).toEqual([]);
});
