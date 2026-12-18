import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Every sidebar destination is on the You page. On a phone it is the only
 * menu. Pages opened from it keep the You tab lit and go back to You by name,
 * and the settings row is told apart from the Notifications inbox.
 */
test.use(touchBelowDesktop);

test("a user reaches every destination from You", async ({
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
  const youTab = tabs.getByRole("link", { name: "You" });
  const openYou = async () => {
    // Wider screens have the sidebar; the You page is the phone menu.
    if (phone) await youTab.click();
    else await page.goto("/you");
    await page.waitForURL(`${baseURL}/you`);
  };
  await openYou();

  const menu = page.getByRole("navigation", { name: "You" });
  const row = (name: string) => menu.getByRole("link", { name, exact: true });
  // Rows carry `from=you` and keep their own params.
  for (const [name, path] of [
    ["Marketplace", "/agents"],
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
    const backToYou = page.getByRole("link", {
      name: "Back to You",
      exact: true,
    });
    for (const [name, path] of [
      ["Contacts", "/contacts"],
      ["Credit history", "/history"],
      ["Calendar", "/calendar"],
      ["Marketplace", "/agents"],
    ]) {
      if (name !== "Contacts") {
        await openYou();
        await row(name).click();
        await page.waitForURL((url) => url.pathname === path);
      }
      await expect(youTab, `${name} keeps You lit`).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(backToYou).toHaveText("You");
      await backToYou.click();
      await page.waitForURL(`${baseURL}/you`);
    }

    const expectYouChrome = async (why: string) => {
      await expect(youTab, why).toHaveAttribute("aria-current", "page");
      await expect(backToYou, why).toHaveCount(1);
    };
    const expectOwnChrome = async (why: string) => {
      await expect(
        tabs.getByRole("link", { name: "Home" }),
        why,
      ).toHaveAttribute("aria-current", "page");
      await expect(backToYou, why).toHaveCount(0);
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
    await expectYouChrome("Forward to Contacts opened from You");
    await page.reload();
    await expectYouChrome("reload of Contacts opened from You");

    // A fresh visit that did not come from You keeps Home.
    await page.goto("/contacts");
    await expectOwnChrome("Contacts opened directly");

    // A Cmd/Ctrl-click opens a marked new tab and leaves this tab alone:
    // Back here still lands on the earlier, unmarked visit.
    await youTab.click();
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
    await openYou();

    await row("Ads").click();
    await page.waitForURL((url) => url.pathname === "/ads");
    await backToYou.click();
    await page.waitForURL(`${baseURL}/you`);
  }

  expect(errors).toEqual([]);
});
