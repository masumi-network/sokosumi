import { expect, type Locator } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user creates an API key and sees it, with its actions, at every
 * size. On a phone they reach Developer from the Menu tab, and the header Back
 * returns to the Developer menu, not to Chats. Wider screens switch section
 * from the Developer row. Then they create an OAuth client and read its card.
 */
const KEY_NAME = "E2E recipe sync";
// Long enough that a cramped card would cut it off.
const CLIENT_NAME = "E2E recipe app for the weekend meal planning team";
const REDIRECT_URI = "https://recipes.example.com/callback";

test.use(touchBelowDesktop);

async function expectOnScreen(name: string, locator: Locator, width: number) {
  await expect(locator, `${name} is visible`).toBeVisible();
  const box = await locator.boundingBox();
  expect(
    box && box.x >= 0 && box.x + box.width <= width,
    `${name} is off screen at x=${box?.x}`,
  ).toBe(true);
}

test("a user creates an API key and an OAuth client", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const width = page.viewportSize()!.width;
  const errors = collectPageErrors(page);

  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await expect(page).toHaveURL(/\/chat$/);

  if (size === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Menu" })
      .click();
    await page.getByRole("link", { name: "Developer" }).click();
    await page
      .getByRole("navigation", { name: "Developer" })
      .getByRole("link", { name: "API keys" })
      .click();
  } else {
    await page.goto("/developer/api-keys");
  }

  const dialog = page.getByRole("dialog", { name: "Create new API key" });
  // A click before hydration is lost: click until the dialog opens.
  await expect(async () => {
    if (!(await dialog.isVisible()))
      await page
        .getByRole("button", { name: "Create" })
        .click({ timeout: 1000 });
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
  await dialog.getByRole("textbox", { name: "Name" }).fill(KEY_NAME);
  await dialog.getByRole("button", { name: "Create API key" }).click();
  await page
    .getByRole("dialog", { name: "New API key created" })
    .getByRole("button", { name: "Done" })
    .click();

  // The new key's name and its Delete action sit inside the screen, not past a
  // sideways scroll. Phones show a stacked list, wider screens the table; only
  // one of them is visible.
  await expectOnScreen(
    "the key name",
    page.getByText(KEY_NAME, { exact: true }).filter({ visible: true }),
    width,
  );
  await expectOnScreen(
    "the Delete action",
    page
      .getByRole("button", { name: "Delete API key" })
      .filter({ visible: true }),
    width,
  );
  await expectNoSidewaysScroll(page);

  if (size === "phone") {
    await page
      .getByRole("link", { name: "Back to Developer", exact: true })
      .click();
    await expect(page).toHaveURL(/\/you\/developer$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Developer" }),
    ).toBeVisible();
    await page
      .getByRole("navigation", { name: "Developer" })
      .getByRole("link", { name: "OAuth clients" })
      .click();
  } else {
    // One click from section to section, with the current one marked.
    const sections = page.getByRole("navigation", {
      name: "Developer sections",
    });
    await sections.getByRole("link", { name: "OAuth clients" }).click();
    await expect(page).toHaveURL(/\/developer\/oauth-clients$/);
    await expect(
      sections.getByRole("link", { name: "OAuth clients" }),
    ).toHaveAttribute("aria-current", "page");
  }
  await expect(page).toHaveURL(/\/developer\/oauth-clients$/);
  if (size === "phone") {
    // Phones switch section through You → Developer, not a row of tabs.
    await expect(
      page.getByRole("navigation", { name: "Developer sections" }),
    ).toHaveCount(0);
  }

  await page.getByRole("button", { name: "Create OAuth client" }).click();
  const clientDialog = page.getByRole("dialog", {
    name: "Create new OAuth client",
  });
  await clientDialog.getByRole("textbox", { name: "Name" }).fill(CLIENT_NAME);
  await clientDialog
    .getByRole("textbox", { name: "Redirect URIs" })
    .fill(REDIRECT_URI);
  await clientDialog
    .getByRole("button", { name: "Create OAuth client" })
    .click();
  await page
    .getByRole("dialog", { name: "OAuth client created" })
    .getByRole("button", { name: "Done" })
    .click();

  // The client's whole name and all three actions sit inside the screen.
  const clientName = page.getByText(CLIENT_NAME, { exact: true });
  await expectOnScreen("the client name", clientName, width);
  expect(
    await clientName.evaluate((el) => el.scrollWidth > el.clientWidth),
    "the client name is cut off",
  ).toBe(false);
  const redirect = await page
    .getByText(REDIRECT_URI, { exact: true })
    .boundingBox();
  for (const action of [
    "Edit OAuth client",
    "Rotate client secret",
    "Delete OAuth client",
  ]) {
    const button = page.getByRole("button", { name: action });
    await expectOnScreen(action, button, width);
    if (size === "phone") {
      // Phones put the actions in a row at the card's foot, below the details,
      // not in a column beside them.
      const box = await button.boundingBox();
      expect(
        box && redirect && box.y >= redirect.y + redirect.height,
        `${action} is not below the client details`,
      ).toBe(true);
    }
  }
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});
