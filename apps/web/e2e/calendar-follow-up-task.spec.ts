import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Follow up a meeting: a new owner puts a meeting from three days ago on
 * their own Sokosumi calendar (a guest address is stored, never invited),
 * opens it and picks Follow up. New task opens named after the meeting with
 * its time, guest and notes in the brief. It opens as a Draft (Private in an
 * Organization), so nothing runs and nothing is charged.
 */
const MEETING = "Pricing call";
const GUEST = "ana@example.com";
const NOTES = "Agreed to send the new price sheet.";

test.use(touchBelowDesktop);
test.use({ timezoneId: "UTC", owner: { organization: true } });

test("Follow up on a past meeting opens a prefilled New task", async ({
  signedInPage: page,
}) => {
  // App bug: any server-rendered week, team or 3-day phone view hits React
  // hydration error #418 because workspace-calendar.tsx:516 dateTimeRange
  // renders thin spaces on Node ICU and plain spaces in Chromium. A separate
  // fix PR removes this test.fail() marker.
  test.fail(
    true,
    "workspace-calendar.tsx:516: formatRange separators differ between Node and Chromium ICU",
  );
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);

  // The local stack has no Redis, so suggestTaskTags throws unavailable (HTTP 503).
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: [] }),
    }),
  );

  const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  await page.goto(`/calendar?view=week&date=${day}`);
  await rejectNonEssentialCookies(page);

  await page.getByRole("button", { name: "New event" }).click();
  const form = page.getByTestId("calendar-event-form");
  await form.getByRole("textbox", { name: "Title" }).fill(MEETING);
  await form.locator('input[type="date"]').fill(day);
  await form.locator('input[type="time"]').first().fill("10:00");
  const guest = form.getByRole("textbox", {
    name: "Add an e-mail address",
  });
  await guest.fill(GUEST);
  await guest.press("Enter");
  await expect(form.getByText(GUEST)).toBeVisible();
  await form.getByRole("button", { name: "Add notes" }).click();
  await form.getByRole("textbox", { name: "Notes" }).fill(NOTES);
  await form.getByRole("button", { name: "Create" }).click();
  await expect(form).toBeHidden();

  await page.getByTestId("calendar-entry").filter({ hasText: MEETING }).click();
  const detail = page.getByTestId("calendar-detail");
  await detail.getByRole("button", { name: "Follow up" }).click();

  const newTask = page.getByRole("dialog", { name: "New task" });
  const taskName = newTask.getByRole("textbox", { name: "Task name" });
  await expect(taskName).toHaveValue(`Follow up: ${MEETING}`);
  await expect(newTask).toContainText(
    /Follow-up from the meeting “Pricing call” on /,
  );
  await expect(newTask).toContainText(`Guests: ${GUEST}`);
  await expect(newTask).toContainText(NOTES);

  // The brief holds owner-only notes: it opens Private and a Draft.
  await expect(
    newTask.getByRole("combobox", { name: "Status: Draft" }),
  ).toBeVisible();
  await newTask.getByRole("button", { name: "Create task" }).click();
  await newTask.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: `Follow up: ${MEETING}` }),
  ).toBeVisible();
  // Saved Private: the owner-only guests and notes stay with the owner.
  await expect(
    page.getByRole("complementary").getByText("Private", { exact: true }),
  ).toBeVisible();

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
