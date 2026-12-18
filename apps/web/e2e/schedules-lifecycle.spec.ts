import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user runs a Schedule through its whole life: create a weekly,
 * unassigned Schedule that ends after 3 runs, Run now (its Task is unassigned,
 * so nothing spends credits) and see the Task listed as Run now while
 * "Scheduled runs so far" stays 0, pause and resume, add Thursday, then End:
 * the Ends row says "Ended" and the Ended tab lists it. Free only.
 */
const SCHEDULE = "Weekly competitor check";

test.use({
  ...touchBelowDesktop,
  timezoneId: "America/Los_Angeles",
  owner: { organization: true },
});

/** The value next to a label in the detail page's Properties. */
function property(page: Page, label: string) {
  return page
    .getByRole("complementary")
    .locator("dt", { hasText: new RegExp(`^${label}$`) })
    .locator("xpath=following-sibling::dd[1]");
}

async function moreAction(page: Page, item: string) {
  await page
    .getByRole("main")
    .getByRole("button", { name: "More actions" })
    .click();
  await page.getByRole("menuitem", { name: item }).click();
}

test("a user creates, runs, pauses, edits and ends a Schedule", async ({
  signedInPage: page,
}) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);

  const now = new Date();
  await page.clock.setFixedTime(now);
  const initialDay = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    timeZone: "America/Los_Angeles",
  }).format(now);

  await page.goto("/schedules");
  await rejectNonEssentialCookies(page);

  await page
    .getByRole("button", { name: "New schedule" })
    .filter({ visible: true })
    .first()
    .click();
  const form = page.getByRole("dialog", { name: "New schedule" });
  await form.getByRole("textbox", { name: "Name" }).fill(SCHEDULE);
  await form.getByRole("radio", { name: "Weekly" }).click();
  await form.getByRole("button", { name: /^Ends / }).click();
  await page
    .getByRole("menuitemradio", { name: "After a number of runs" })
    .click();
  await form.getByRole("spinbutton", { name: "Ends" }).fill("3");
  await form.getByRole("button", { name: "Create schedule" }).click();

  await expect(page).toHaveURL(/\/schedules\/[^/?]+$/);
  await expect(
    page.getByRole("heading", { level: 1, name: SCHEDULE }),
  ).toBeVisible();
  await expect(property(page, "Ends")).toHaveText("After 3 runs");
  await expectNoSidewaysScroll(page);

  // Compare against the fixed instant captured before navigation so the check
  // cannot drift across midnight in Los Angeles while a wrong default still fails.
  const weekdays = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];
  await expect(property(page, "Repeats")).toContainText(
    `Weekly (${initialDay}, 9:00 AM)`,
  );
  const addedDay = initialDay === "Thursday" ? "Friday" : "Thursday";
  const expectedDays = [initialDay, addedDay]
    .sort((a, b) => weekdays.indexOf(a) - weekdays.indexOf(b))
    .join(", ");

  // Run now makes a Task at once; it does not count toward "after 3".
  await page.getByRole("main").getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText("Task created")).toBeVisible();
  const task = page.getByRole("link", { name: new RegExp(SCHEDULE) });
  await expect(task.filter({ hasText: "Run now" })).toBeVisible();
  await expect(property(page, "Scheduled runs so far")).toHaveText("0");
  await expectNoSidewaysScroll(page);

  await page.getByRole("main").getByRole("button", { name: "Pause" }).click();
  await expect(property(page, "State")).toContainText("Paused");
  await page.getByRole("main").getByRole("button", { name: "Resume" }).click();
  await expect(property(page, "State")).toContainText("Active");

  await moreAction(page, "Edit");
  const edit = page.getByRole("dialog", { name: "Edit schedule" });
  await edit.getByRole("button", { name: addedDay }).click();
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(property(page, "Repeats")).toContainText(
    `Weekly (${expectedDays}, 9:00 AM)`,
  );

  await moreAction(page, "End");
  await page
    .getByRole("alertdialog", { name: "End this schedule?" })
    .getByRole("button", { name: "End schedule" })
    .click();
  await expect(property(page, "State")).toContainText("Ended");
  // The planned end no longer applies once the Schedule is ended.
  await expect(property(page, "Ends")).toHaveText("Ended");
  await expectNoSidewaysScroll(page);

  // Back to the list and through the state tabs, as a user switches them.
  await page.getByRole("main").getByRole("link", { name: "Schedules" }).click();
  await expect(page).toHaveURL(/\/schedules$/);
  await page.getByRole("tab", { name: "Ended" }).click();
  await expect(page).toHaveURL(/scheduleState=ENDED/);
  await expect(
    page
      .getByRole("tabpanel", { name: "Ended" })
      .getByRole("link", { name: SCHEDULE }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "All" }).click();
  await expect(page).toHaveURL(/\/schedules$/);
  const all = page.getByRole("tabpanel", { name: "All" });
  await expect(all.getByRole("link", { name: SCHEDULE })).toBeVisible();
  // The list is no longer busy once the All rows have landed.
  await expect(all).not.toHaveAttribute("aria-busy");

  expect(errors).toEqual([]);
});
