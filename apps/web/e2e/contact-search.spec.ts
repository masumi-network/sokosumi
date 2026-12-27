import { expect, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user finds a Contact from search: add a contact with a company
 * and email, go to Tasks, open search and type part of the company. In the
 * People group they copy the email (toast, clipboard, search stays open), then
 * pick Mention in a new task with the keyboard: the New task draft opens, holds
 * focus, and its Details carry a link to the contact. They cancel the draft,
 * search again and pick the person; the Contact's panel opens in Contacts.
 */
const NAME = "Mira Testperson";
const COMPANY = "Quokka Labs";
const EMAIL = "mira@quokka-labs.example";

test.use({
  ...touchBelowDesktop,
  permissions: ["clipboard-read", "clipboard-write"],
});

async function openSearch(page: Page, size: string, query: string) {
  if (size === "phone") {
    await page.getByTestId("header-mobile-search-trigger").tap();
  } else {
    const searchButton = page.getByRole("button", {
      name: "Search",
      exact: true,
    });
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    await expect(searchButton.or(showSidebar)).toBeVisible();
    if (!(await searchButton.isVisible())) {
      await showSidebar.click();
      await expect(searchButton).toBeVisible();
    }
    await searchButton.click();
  }
  const dialog = page.getByRole("dialog", { name: "Search" });
  const input = dialog.getByRole("combobox");
  await expect(input).toBeVisible();
  if (size === "phone") await page.keyboard.type(query);
  else await input.fill(query);
  return dialog;
}

async function press(locator: Locator, size: string) {
  if (size === "phone") await locator.tap();
  else await locator.click();
}

test("a user finds a contact in search and opens it", async ({
  signedInPage: page,
}, testInfo) => {
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  // The local stack has no Redis, so suggestTaskTags throws unavailable (HTTP 503).
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: [] }),
    }),
  );

  await page.goto("/contacts");
  await rejectNonEssentialCookies(page);
  await expect(page.getByRole("button", { name: "Add someone" })).toBeVisible();
  await page
    .getByRole("button", { name: /^Add (someone|contact)$/ })
    .filter({ visible: true })
    .click();

  const add = page.getByRole("dialog", { name: "Add contact" });
  await add.getByLabel("Name").fill(NAME);
  await add.getByLabel("Organization").fill(COMPANY);
  await add.getByLabel("Channel 1", { exact: true }).fill(EMAIL);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(page.getByRole("dialog", { name: NAME })).toBeVisible();

  // Search from another page, by part of the company name.
  await page.goto("/tasks");
  await expect(
    page.getByRole("heading", { name: "No tasks yet" }),
  ).toBeVisible();
  const search = await openSearch(page, size, "quokka");
  const people = search.getByRole("group", { name: "People" });
  // Anchored: the row's quick actions also carry the name.
  const person = people.getByRole("option", {
    name: new RegExp(`^${NAME}`),
  });
  await expect(person).toBeVisible();
  await expect(people.getByText(COMPANY)).toBeVisible();
  await expect(
    search.getByText("No results found"),
    "search says No results found next to a matching contact",
  ).toBeHidden();
  await expectNoSidewaysScroll(page);

  // Copy email: a toast, the address on the clipboard, search stays open.
  await press(people.getByRole("option", { name: `Copy ${EMAIL}` }), size);
  await expect(page.getByText("Email copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EMAIL);
  await expect(search, "Copy email closed search").toBeVisible();

  // Mention in a new task, by keyboard: arrow to it, Enter.
  const mention = people.getByRole("option", {
    name: `Mention ${NAME} in a new task`,
  });
  for (let step = 0; step < 6; step++) {
    if ((await mention.getAttribute("aria-selected")) === "true") break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(mention).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");

  const draft = page.getByRole("dialog", { name: "New task" });
  await expect(draft).toBeVisible();
  await expect(search).toBeHidden();
  const focusInDraft = () =>
    draft.evaluate((el) => el.contains(document.activeElement));
  expect(await focusInDraft(), "focus is not in the New task draft").toBe(true);

  const details = draft.getByRole("textbox", { name: "Details" });
  const link = details.getByRole("link", { name: NAME });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", /\/contacts\?contact=[\w-]+$/);
  expect(await focusInDraft(), "focus left the New task draft").toBe(true);
  await expectNoSidewaysScroll(page);

  // Leave the draft unsent.
  await press(draft.getByRole("button", { name: "Cancel" }), size);
  await expect(draft).toBeHidden();

  // Opening the contact from the row still works.
  const again = await openSearch(page, size, "quokka");
  const row = again
    .getByRole("group", { name: "People" })
    .getByRole("option", { name: new RegExp(`^${NAME}`) });
  await press(row, size);
  await expect(page).toHaveURL(/\/contacts\?contact=/);
  await expect(page.getByRole("dialog", { name: NAME })).toBeVisible();
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});
