import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new owner records their own holiday on Company > Holidays. The New task
 * assignee picker then says they are away, and the Task page warns that the
 * leave covers the due date. Free only: the Task stays a Draft for a member.
 */

/** `YYYY-MM-DD`, `days` from today in UTC. */
function day(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

test.use(touchBelowDesktop);
test.use({ owner: { name: "Ada Tester", organization: true } });

test("leave shows in the assignee picker and over the due date", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  // The local stack has no Redis, so suggestTaskTags throws unavailable (HTTP 503).
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: [] }),
    }),
  );

  // A day either side of today covers "today" in any time zone.
  await page.goto("/company/holidays");
  await rejectNonEssentialCookies(page);
  // /company/holidays renders <WorkspaceCalendar defaultView="team" />, which
  // hits React hydration error #418 (tracked by the test.fail() test below and
  // fixed by PR #9830). Clear only that load's error so the rest of the journey
  // fails on any real error.
  expect(
    errors.filter((m) => !m.startsWith("Minified React error #418;")),
  ).toEqual([]);
  errors.length = 0;

  await page.getByRole("button", { name: "Record days away" }).click();
  const record = page.getByRole("dialog", { name: "Record days away" });
  await record.getByLabel("From").fill(day(-1));
  await record.getByLabel("To").fill(day(4));
  await record.getByRole("button", { name: "Add" }).click();
  await expect(record).toBeHidden();
  await expect(page.getByRole("button", { name: "Remove" })).toBeVisible();

  await page.keyboard.press("Alt+n");
  const newTask = page.getByRole("dialog", { name: "New task" });
  await newTask
    .getByRole("textbox", { name: "Task name" })
    .fill("Write the December newsletter");
  await newTask.getByRole("combobox", { name: /^Assignee:/ }).click();
  const me = page.getByRole("option", { name: /Ada Tester/ });
  await expect(me).toBeVisible();
  await expect(me).toContainText(/Away until/);
  await expectNoSidewaysScroll(page);
  await me.click();

  await newTask.getByRole("button", { name: "Set a due date" }).click();
  const due = page.getByRole("dialog", { name: "Due date" });
  await due.getByLabel("Due date").fill(day(2));
  await due.getByRole("button", { name: "Save" }).click();
  await newTask.getByRole("button", { name: "Create task" }).click();
  await newTask.getByRole("button", { name: "Bring me to the task" }).click();

  await expect(
    page.getByText(/^Away .+, including the due date$/),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  // Move the due date past the leave; the note goes back to "until".
  await page.getByRole("button", { name: /^Move due date to / }).click();
  await expect(page.getByText(/^Due date moved to /)).toBeVisible();
  await expect(page.getByText(/^Away until /)).toBeVisible();

  // No hydration error: the server and browser write the range alike.
  expect(errors).toEqual([]);
});

test("holidays page hydrates without errors", async ({
  signedInPage: page,
}) => {
  // App bug: /company/holidays renders <WorkspaceCalendar defaultView="team" />
  // (apps/web/src/app/(app)/company/holidays/page.tsx), which hits React hydration
  // error #418 because workspace-calendar.tsx:516 dateTimeRange renders thin
  // spaces on Node ICU and plain spaces in Chromium. PR #9830 fixes it and
  // removes this test.fail() marker.
  test.fail(
    true,
    "workspace-calendar.tsx:516: formatRange separators differ between Node and Chromium ICU",
  );
  const errors = collectPageErrors(page);

  await page.goto("/company/holidays");
  await rejectNonEssentialCookies(page);

  expect(errors).toEqual([]);
});
