import { expect } from "@playwright/test";

import {
  collectPageErrors,
  seedCatalogAgent,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A tapped Marketplace card still opens when the page writes its URL while the
 * profile loads. The profile's requests are held, so the write always lands
 * during the navigation.
 */
test.use(touchBelowDesktop);

test("a card tap survives the page's own URL writes", async ({
  signedInPage: page,
}, testInfo) => {
  const agent = await seedCatalogAgent();
  const phone = testInfo.project.name === "phone";
  const errors = collectPageErrors(page);
  const release = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  await page.route(
    (url) => /^\/agents\/[^/]+$/.test(url.pathname),
    async (route) => {
      // The click's own request, not a prefetch.
      if (!route.request().headers()["next-router-prefetch"])
        requested.resolve();
      await release.promise;
      await route.continue();
    },
  );
  await page.goto("/agents");
  await rejectNonEssentialCookies(page);

  await page.getByRole("link", { name: agent.name }).click();
  await requested.promise;

  // The search query.
  await page
    .getByRole("searchbox", { name: "Search the Agent Marketplace" })
    .fill(agent.name);
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("query") === agent.name,
  );
  // The phone section bar's hash, written as the page scrolls.
  if (phone) {
    await page
      .getByRole("group", { name: "Agent Marketplace" })
      .evaluate((section) => section.scrollIntoView({ block: "start" }));
    await expect(page).toHaveURL(/#agents-marketplace$/);
  }

  release.resolve();
  await page.waitForURL((url) => /^\/agents\/[^/]+$/.test(url.pathname));
  await expect(
    page.getByRole("heading", { level: 1, name: agent.name }),
  ).toBeVisible();

  // Back returns to the search the reader left.
  await page.goBack();
  await expect(
    page.getByRole("searchbox", { name: "Search the Agent Marketplace" }),
  ).toHaveValue(agent.name);

  expect(errors).toEqual([]);
});
