import { expect, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user finds a Calendar event from search: create an event in the
 * Sokosumi calendar, go to Tasks, open search and type a word of its title.
 * The Events group lists it with its day and time; picking it opens the
 * Calendar on that day with the event's details open. Picking it again from
 * search while the Calendar is open opens the details too.
 */
const TITLE = "Quokka pitch rehearsal";

test.use({
  ...touchBelowDesktop,
  timezoneId: "America/Los_Angeles",
});

async function openSearch(page: Page, size: string, query: string) {
  if (size === "phone") {
    await page.getByTestId("header-mobile-search-trigger").tap();
  } else {
    const globalSearch = page
      .getByRole("button", { name: "Search", exact: true })
      .and(page.locator("[aria-keyshortcuts]"));
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    await globalSearch.or(showSidebar).first().waitFor();
    if (await showSidebar.isVisible()) await showSidebar.click();
    await globalSearch.click();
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

test("a user finds a Calendar event in search and opens it on its day", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  // An event today in the Sokosumi calendar; nothing is sent.
  await page.goto("/calendar?view=agenda");
  await rejectNonEssentialCookies(page);
  await page.getByRole("button", { name: "New event" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill(TITLE);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByText(TITLE).first()).toBeVisible();

  // Search from another page, by one word of the title.
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  const search = await openSearch(page, size, "quokka");
  const event = search
    .getByRole("group", { name: "Events" })
    .getByRole("option", { name: new RegExp(`^${TITLE}`) });
  await expect(event).toBeVisible();
  await expectNoSidewaysScroll(page);

  await press(event, size);
  await expect(page).toHaveURL(/\/calendar\?.*entry=/);
  const detail = page.getByTestId("calendar-detail");
  await expect(detail.getByText(TITLE)).toBeVisible();
  await expectNoSidewaysScroll(page);

  // Closing drops the link, then the same pick from the open Calendar.
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  // The Calendar writes the browser's time zone into its URL once; a
  // navigation while Search is open closes Search, so let it settle.
  await expect
    .poll(() => {
      const url = new URL(page.url());
      return !url.searchParams.has("entry") && url.searchParams.has("timezone");
    })
    .toBe(true);
  const again = await openSearch(page, size, "quokka");
  await press(
    again
      .getByRole("group", { name: "Events" })
      .getByRole("option", { name: new RegExp(`^${TITLE}`) }),
    size,
  );
  await expect(
    page.getByTestId("calendar-detail").getByText(TITLE),
  ).toBeVisible();

  expect(errors).toEqual([]);
});
