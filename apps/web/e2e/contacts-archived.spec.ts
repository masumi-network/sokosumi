import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Add a contact, archive it from its panel, open Archived contacts from the
 * More actions menu (there is no Archived tab), see the panel is read-only,
 * restore it from its row, and go back to All contacts.
 */
const NAME = "Mira Testperson";

test.use(touchBelowDesktop);

test("a user archives a contact and restores it", async ({
  signedInPage: page,
}) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  await page.goto("/contacts");
  await rejectNonEssentialCookies(page);
  // The empty state renders once the client has loaded the contacts, so the
  // toolbar is live by then.
  await expect(page.getByRole("button", { name: "Add someone" })).toBeVisible();
  await page
    .getByRole("button", { name: /^Add (someone|contact)$/ })
    .filter({ visible: true })
    .click();
  const add = page.getByRole("dialog", { name: "Add contact" });
  await add.getByLabel("Name").fill(NAME);
  await add.getByRole("button", { name: "Add contact" }).click();

  const panel = page.getByRole("dialog", { name: NAME });
  await panel.getByRole("button", { name: "Contact options" }).click();
  await page.getByRole("menuitem", { name: "Archive contact" }).click();
  await expect(page.getByText(`${NAME} archived`)).toBeVisible();

  await expect(page.getByRole("radio", { name: /Archived/ })).toHaveCount(0);
  // The subscription toast covers the header's menu until it is closed.
  await page
    .getByRole("listitem")
    .filter({ hasText: "Start a subscription to continue" })
    .getByRole("button", { name: "Close toast" })
    .click();
  await page.getByRole("button", { name: "More actions" }).click();
  // Keyboard entry: the menu item by Enter, then focus on the heading.
  await page
    .getByRole("menuitem", { name: "Archived contacts" })
    .press("Enter");
  await expect(
    page.getByRole("heading", { name: "Archived contacts", level: 2 }),
  ).toBeFocused();
  await expect(page.getByRole("radio", { name: "Companies" })).toHaveCount(0);
  const row = page.getByRole("button", { name: NAME, exact: true });

  // The panel is read-only: its edit menus do not open.
  await row.click();
  await expect(panel.getByText(/^Archived on /)).toBeVisible();
  await expect(
    panel.getByRole("button", { name: /Change stage$/ }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: `Restore ${NAME}` }).click();
  await expect(page.getByText(`${NAME} restored`)).toBeVisible();
  await page.getByRole("button", { name: "Back to contacts" }).press("Enter");
  await expect(
    page.getByRole("radio", { name: "All contacts", checked: true }),
  ).toBeFocused();
  await expect(page.getByRole("button", { name: NAME }).first()).toBeVisible();
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});
