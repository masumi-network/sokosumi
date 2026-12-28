import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Find a time: an owner and a teammate in the same Organization. The owner
 * starts a New event in the Calendar's two-week agenda and adds the teammate
 * as a guest: the form offers times with no visible conflict, names who it
 * cannot check (neither has a connected calendar), and a click on a time sets
 * the date and start. Nothing is saved.
 */
test.use({
  ...touchBelowDesktop,
  timezoneId: "America/Los_Angeles",
  owner: { name: "Ada Tester", teammate: "Jonas Weber", organization: true },
});

test("New event suggests times when everyone is free", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  // Two weeks always hold a free weekday hour, whatever the clock says.
  await page.goto("/calendar?view=agenda");
  await rejectNonEssentialCookies(page);
  await page.getByRole("button", { name: "New event" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Plan the launch");
  await page
    .getByRole("textbox", { name: "Add an e-mail address" })
    .fill("Jonas");
  await page.getByRole("button", { name: /^Jonas Weber/ }).click();

  const box = page.getByTestId("calendar-find-a-time");
  await expect(box.getByText("No conflicts we can see")).toBeVisible();
  const slots = box.getByRole("button");
  await expect(slots).toHaveCount(3);
  await expect(box).toContainText(/Calendars we can't see: you, Jonas Weber\./);

  const first = slots.first();
  const label = await first.innerText();
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  // The chip reads "Thu, Dec 3, 8:00 AM" (or 08:00); Start holds 24-hour time.
  const [, hour = "0", minute = "00", half] =
    label.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?$/) ?? [];
  const hours = (Number(hour) % 12) + (half === "PM" ? 12 : 0);
  await expect(page.locator('input[type="time"]').first()).toHaveValue(
    `${String(half ? hours : Number(hour)).padStart(2, "0")}:${minute}`,
  );

  await expectNoSidewaysScroll(page);
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});
