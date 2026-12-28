import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Record days away: a member puts a call on their Sokosumi calendar, picks days
 * around it on Company › Holidays, sees the call and opens it on the Calendar.
 * No days away are recorded.
 */
const EVENT = "Customer call";

/** YYYY-MM-DD, `days` from today. Two weeks out keeps time zones out of it. */
const dayFromNow = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.use(touchBelowDesktop);
test.use({ owner: { organization: true } });

test("Record days away lists your meetings on the chosen days", async ({
  signedInPage: page,
}) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);

  await page.goto("/calendar");
  await rejectNonEssentialCookies(page);
  await page
    .getByRole("button", { name: "New event", exact: true })
    .and(page.locator(":visible"))
    .click();
  const form = page.getByRole("complementary", { name: "New event" });
  await form.getByRole("textbox", { name: "Title" }).fill(EVENT);
  await form.getByLabel("Date", { exact: true }).fill(dayFromNow(14));
  await form.getByLabel("Start", { exact: true }).fill("10:00");
  await form.getByLabel("End", { exact: true }).fill("11:00");
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Created in Sokosumi.")).toBeVisible();

  await page.goto("/company/holidays");
  const dialog = page.getByRole("dialog", { name: "Record days away" });
  // A click before hydration is lost: click until the dialog opens.
  await expect(async () => {
    if (!(await dialog.isVisible()))
      await page.getByRole("button", { name: "Record days away" }).click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });

  // Days without a meeting say so.
  await dialog.getByLabel("To", { exact: true }).fill(dayFromNow(22));
  await dialog.getByLabel("From", { exact: true }).fill(dayFromNow(20));
  await expect(dialog.getByRole("status")).toHaveText(
    "No meetings on these days in the calendars Sokosumi can see.",
  );

  await dialog.getByLabel("From", { exact: true }).fill(dayFromNow(12));
  await expect(dialog.getByRole("status")).toHaveText(
    "You have 1 meeting on these days.",
  );
  const link = dialog.getByRole("link", { name: new RegExp(EVENT) });
  await expect(link).toBeVisible();
  await expectNoSidewaysScroll(page);

  // The meeting opens beside the form, which keeps the chosen days.
  const opened = page.waitForEvent("popup");
  await link.click();
  const calendar = await opened;
  await expect(
    calendar.getByRole("heading", { name: EVENT, exact: true }),
  ).toBeVisible();
  await calendar.close();
  await expect(dialog.getByLabel("From", { exact: true })).toHaveValue(
    dayFromNow(12),
  );
  expect(errors).toEqual([]);
});
