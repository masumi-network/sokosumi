import { expect, type Page } from "@playwright/test";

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

/** Opens the Agents page, taps the card and holds the profile until `release`. */
async function tapHeldCard(page: Page) {
  const agent = await seedCatalogAgent();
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
  return { agent, errors, release: () => release.resolve() };
}

async function expectProfile(page: Page, name: string) {
  await page.waitForURL((url) => /^\/agents\/[^/]+$/.test(url.pathname));
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

test("a card tap survives the search query write", async ({
  signedInPage: page,
}) => {
  const { agent, errors, release } = await tapHeldCard(page);
  const search = page.getByRole("searchbox", {
    name: "Search the Agent Marketplace",
  });
  await search.fill(agent.name);
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("query") === agent.name,
  );

  release();
  await expectProfile(page, agent.name);
  // Back returns to the search the reader left.
  await page.goBack();
  await expect(search).toHaveValue(agent.name);

  expect(errors).toEqual([]);
});

test("a card tap survives the section hash write", async ({
  signedInPage: page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "the section bar is phone only");
  // Short enough that Coworkers can reach the top: at the page's end the bar
  // counts as being in the last section.
  await page.setViewportSize({ width: 375, height: 420 });
  const { agent, errors, release } = await tapHeldCard(page);
  // Tapping the card already scrolled to the Marketplace, so move to another
  // section: a hash that is already set would not be written again.
  await expect(page).not.toHaveURL(/#agents-coworkers$/);
  await page
    .locator("#agents-coworkers")
    .evaluate((section) => section.scrollIntoView({ block: "start" }));
  await expect(page).toHaveURL(/#agents-coworkers$/);

  release();
  await expectProfile(page, agent.name);
  await page.goBack();
  await expect(page).toHaveURL(/\/agents#agents-coworkers$/);
  await page.goForward();
  await expectProfile(page, agent.name);

  expect(errors).toEqual([]);
});
