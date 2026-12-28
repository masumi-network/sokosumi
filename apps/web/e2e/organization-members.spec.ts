import { expect, type Locator } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * An owner opens their Organization: Members is a card with its count, Invite
 * and a search that finds them by name and by email, with their role on screen
 * at every size. Delete on their only workspace says plainly it can't happen
 * yet and offers only Close, with no name to type.
 * Free only: nothing is sent, saved or deleted.
 */
const OWNER_NAME = "Ada Tester";
const ORGANIZATION = "Test Studio";

test.use({
  ...touchBelowDesktop,
  owner: { name: OWNER_NAME, organization: true, personalWorkspace: false },
});

async function expectInside(locator: Locator, width: number, label: string) {
  await expect(locator, `${label} is visible`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} is on screen`).not.toBeNull();
  expect(box!.x, `${label} starts at ${box!.x}`).toBeGreaterThanOrEqual(0);
  expect(
    box!.x + box!.width,
    `${label} ends at ${box!.x + box!.width} on a ${width}px screen`,
  ).toBeLessThanOrEqual(width);
}

test("Members card searches and fits; blocked Delete offers only Close", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const width = page.viewportSize()!.width;
  const errors = collectPageErrors(page);

  await page.goto("/company/team");
  await rejectNonEssentialCookies(page);

  const members = page.locator("#members");
  await expect(
    members.getByRole("heading", { level: 2, name: /^Members\s*1$/ }),
  ).toBeVisible();
  await expect(
    members.getByRole("button", { name: "Invite member" }),
  ).toBeVisible();
  // One search serves the page: the team list and the accounts card.
  const main = page.getByRole("main");
  const search = main.getByRole("searchbox", { name: "Filter this list" });

  const row = members.getByRole("row").filter({ hasText: OWNER_NAME });
  await expect(row).toBeVisible();
  await expectInside(row.getByText("Owner"), width, "Owner role");
  const email = (await row.innerText()).match(/\S+@\S+/)?.[0];
  expect(email, "the owner's row shows their email").toBeTruthy();
  const status = main
    .getByRole("status")
    .filter({ hasText: /^(No matches|\d+ match(es)?)$/ });

  // Each search starts from no match, so a row that returns proves the query
  // found it.
  // The name matches the team list and the accounts card; only the card
  // holds the email.
  for (const [query, found] of [
    [OWNER_NAME, "2 matches"],
    [email!, "1 match"],
  ]) {
    await search.fill("nobody-by-this-name");
    await expect(members.getByText("No results.")).toBeVisible();
    await expect(row).toBeHidden();
    await expect(status).toHaveText("No matches");
    await search.fill(query);
    await expect(row).toBeVisible();
    await expect(status).toHaveText(found);
  }
  await search.fill("");
  await expect(row).toBeVisible();
  if (size !== "desktop") {
    // Phones and tablets hide Email and Last seen; their sorts live in Sort.
    const sortButton = members.getByRole("button", { name: "Sort" });
    await sortButton.click();
    await page
      .getByRole("menuitemradio", { name: "Email, descending" })
      .click();
    await expect(row).toBeVisible();
    await sortButton.click();
    await expect(
      page.getByRole("menuitemradio", { name: "Email, descending" }),
    ).toBeChecked();
    await page.keyboard.press("Escape");
  }
  await members.scrollIntoViewIfNeeded();
  await expectNoSidewaysScroll(page);

  // Deleting the organization stays on the organization page.
  await page.goto("/organization");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("alertdialog", {
    name: `${ORGANIZATION} can't be deleted yet`,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("It's your only workspace")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  expect(await dialog.getByRole("button").allInnerTexts()).toEqual(["Close"]);
  await expectNoSidewaysScroll(page);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  expect(errors).toEqual([]);
});
