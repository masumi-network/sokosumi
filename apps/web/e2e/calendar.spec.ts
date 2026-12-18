import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user's first look at the Calendar: reach it through the app's own
// navigation (the You page on a phone, the Calendar rail item elsewhere), see
// it open on today with the Show menu and empty state, then create an event
// in the Sokosumi calendar and find it in the agenda. Runs in Los Angeles,
// where the UTC day is tomorrow every evening.
const EVENT = "Draft the December newsletter intro";

test.use(touchBelowDesktop);
test.use({ timezoneId: "America/Los_Angeles" });

async function openCalendar(page: Page, size: string) {
  const tabs = page.getByRole("navigation", { name: "Main navigation" });
  if (size === "phone") {
    await tabs.getByRole("link", { name: "You", exact: true }).click();
    await page.waitForURL(/\/you(\?.*)?$/);
    await page
      .getByRole("navigation", { name: "You" })
      .getByRole("link", { name: "Calendar", exact: true })
      .click();
  } else {
    await tabs.getByRole("button", { name: "Calendar", exact: true }).click();
  }
  await page.waitForURL(/\/calendar(\?.*)?$/);
}

test("a new user's Calendar opens on today, then shows a new event", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await openCalendar(page, size);

  // Show opens with no filter count badge on a first visit (legacy "Show & filter").
  await expect(
    page.getByRole("button", { name: "Show", exact: true }).first(),
  ).toBeVisible();
  // Opens on today's period in America/Los_Angeles.
  if (size === "phone") {
    await expect(
      page.getByRole("heading", { level: 1, name: "Next two weeks" }),
    ).toBeVisible();
  } else {
    const now = new Date();
    const todayInLa = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      day: "numeric",
    }).format(now);
    const monthInLa = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short",
    }).format(now);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 1 })).toContainText(
      monthInLa,
    );
    await expect(
      main.getByRole("button", { name: todayInLa, exact: true }),
    ).toBeVisible();
  }

  // The Calendar toolbar replaced "Schedule a task" with "New event".
  await page
    .getByRole("button", { name: "New event", exact: true })
    .and(page.locator(":visible"))
    .click();
  const form = page.getByRole("complementary", { name: "New event" });
  await form.getByRole("textbox", { name: "Title" }).fill(EVENT);
  await form.getByRole("button", { name: "Create", exact: true }).click();

  // Agenda is a phone view; tablet and desktop show the new event in Week.
  if (size === "phone") {
    await page.getByRole("radio", { name: "Agenda" }).click();
  }
  await expect(
    page.getByRole("button", { name: new RegExp(EVENT) }),
  ).toBeVisible();

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test("a new user's empty Calendar does not say it is filtered", async ({
  signedInPage: page,
}, testInfo) => {
  test.fail(
    true,
    "workspace-calendar.tsx:1196-1199: default-off layers count as a filter for a new user",
  );
  test.setTimeout(60_000);
  const size = testInfo.project.name;

  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await openCalendar(page, size);

  await expect(
    page.getByText("Nothing planned. Press C to add something."),
  ).toBeVisible();
});
