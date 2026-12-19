import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Copy free times: a new user opens the Calendar's two-week agenda, presses
 * Copy free times › 1 hour and gets one line per day with free time plus the
 * time zone on the clipboard. Nothing is saved.
 */
const ZONE = "America/Los_Angeles";

/** "Mon, Dec 7" labels of the next weekdays in ZONE; today counts while an hour is left. */
function nextWeekdays(now: Date, count: number): string[] {
  const part = (date: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { timeZone: ZONE, ...options }).format(
      date,
    );
  const [hours = 0, minutes = 0] = part(now, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .split(":")
    .map(Number);
  const labels: string[] = [];
  for (let day = 0; labels.length < count; day++) {
    const date = new Date(now.getTime() + day * 86_400_000);
    if (["Sat", "Sun"].includes(part(date, { weekday: "short" }))) continue;
    if (day === 0 && hours * 60 + minutes > 17 * 60) continue;
    labels.push(
      part(date, { weekday: "short", month: "short", day: "numeric" }),
    );
  }
  return labels;
}

test.use(touchBelowDesktop);
test.use({ timezoneId: ZONE, owner: { organization: true } });

test("Copy free times puts your free hours on the clipboard", async ({
  signedInPage: page,
  baseURL,
}) => {
  const errors = collectPageErrors(page);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: baseURL,
  });

  // Two weeks always hold a free weekday hour, whatever the clock says.
  await page.goto(`/calendar?view=agenda&timezone=${ZONE}`);
  await rejectNonEssentialCookies(page);

  await page.getByRole("button", { name: "Copy free times" }).click();
  await expect(
    page.getByText("Uses calendars Sokosumi can see.", { exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "1 hour" }).click();
  await expect(page.getByText("Free times copied")).toBeVisible();

  const text = await page.evaluate(() => navigator.clipboard.readText());
  // A new user's empty calendar: the next five weekdays, today only while
  // an hour of 08:00–18:00 is left, then whole working days.
  const lines = text.split("\n");
  expect(lines.at(-1)).toBe(`Times in ${ZONE}`);
  const days = lines.slice(0, -1);
  expect(
    days.map((line) => line.split(": ")[0]),
    text,
  ).toEqual(nextWeekdays(new Date(), 5));
  for (const [index, line] of days.entries()) {
    expect(line, line).toMatch(
      index === 0
        ? /: \d{1,2}:\d{2}( [AP]M)?–(6:00 PM|18:00)$/
        : /: (8:00 AM–6:00 PM|08:00–18:00)$/,
    );
  }

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
