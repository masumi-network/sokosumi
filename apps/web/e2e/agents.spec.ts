import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  seedCatalogAgent,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A user finds an agent with the Marketplace search, reads its profile
 * and opens New task from it (cancelled; nothing is created or spent). The
 * profile keeps the app's side gutter at every size.
 */
const GUTTER = 12;

test.use(touchBelowDesktop);

test("a user opens an agent's profile from the gallery", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const agent = await seedCatalogAgent();
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);
  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await expect(page).toHaveURL(/\/chat$/);

  if (size === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "You" })
      .click();
    await page
      .getByRole("navigation", { name: "You" })
      .getByRole("link", { name: "Marketplace", exact: true })
      .click();
  } else {
    if (size === "tablet") {
      await page.getByRole("button", { name: "Show sidebar" }).click();
    }
    // Wider screens reach the page holding the Marketplace from Chats.
    await page.getByRole("link", { name: "Soko Bots", exact: true }).click();
  }
  await page.waitForURL(/\/agents(\?|#|$)/);

  const search = page.getByRole("searchbox", {
    name: "Search the Agent Marketplace",
  });
  const card = page.getByRole("link", { name: agent.name });
  await expect(card).toBeVisible();
  // A miss says so on screen and to screen readers, and lists nothing.
  await search.fill("zebra accounting robot");
  await expect(page.getByText("No agents match your search.")).toBeVisible();
  await expect(card).toHaveCount(0);
  const status = page.getByRole("status");
  await expect(status.filter({ hasText: /^No agents match$/ })).toBeAttached();
  await search.fill(agent.name);
  await expect(status.filter({ hasText: /^1 agent matches$/ })).toBeAttached();
  // A URL write drops a navigation that is still starting, so tap only after
  // the page's own writes: the search query here, the section hash on a phone.
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("query") === agent.name,
  );
  if (size === "phone") {
    await page
      .getByRole("group", { name: "Agent Marketplace" })
      .evaluate((section) => section.scrollIntoView({ block: "start" }));
    await expect(
      page
        .getByRole("navigation", { name: "Agents sections" })
        .getByRole("link", { name: "Marketplace" }),
    ).toHaveAttribute("aria-current", "location");
    await expect(page).toHaveURL(/#agents-marketplace$/);
  }
  await card.click();
  await page.waitForURL((url) => /^\/agents\/[^/]+$/.test(url.pathname));

  // Gutter: measured from the main content area, not the window, so an open
  // sidebar cannot stand in for the page's own margin.
  const title = page.getByRole("heading", { level: 1, name: agent.name });
  await expect(title).toBeVisible();
  const mainBox = (await page.locator("main[data-app-main]").boundingBox())!;
  const titleBox = (await title.boundingBox())!;
  expect(titleBox.x - mainBox.x).toBeGreaterThanOrEqual(GUTTER);
  const back = (await page
    .getByRole("article")
    .getByRole("link", { name: "Agents", exact: true })
    .boundingBox())!;
  expect(back.x - mainBox.x).toBeGreaterThanOrEqual(GUTTER);
  // The phone profile has no Share button.
  if (size !== "phone") {
    const share = (await page
      .getByRole("button", { name: "Share", exact: true })
      .boundingBox())!;
    expect(
      mainBox.x + mainBox.width - (share.x + share.width),
    ).toBeGreaterThanOrEqual(GUTTER);
  }
  await expectNoSidewaysScroll(page);

  await page.getByRole("button", { name: "Start a task" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  expect(errors).toEqual([]);
});
