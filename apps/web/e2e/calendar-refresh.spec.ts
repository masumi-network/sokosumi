import { expect, type Page, type Request } from "@playwright/test";

import {
  collectPageErrors,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * The Calendar writes its zone and picked day into the URL without a
 * navigation, then refreshes after a write. That refresh must not reload the
 * document, read the address before the day is in it, or cancel a navigation.
 */
test.use(touchBelowDesktop);
test.use({ timezoneId: "UTC", owner: { organization: true } });

const MEETING = "Design review";

/** A Wednesday in a past week, and the Thursday after it. */
function pastDays(): [string, string] {
  const date = new Date(Date.now() - 7 * 86_400_000);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 4) % 7));
  const day = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + 1);
  return [day, date.toISOString().slice(0, 10)];
}

/** The page asking the server to render the calendar, however it asks. */
function asksForCalendar(request: Request) {
  const headers = request.headers();
  return (
    new URL(request.url()).pathname === "/calendar" &&
    headers["next-router-prefetch"] === undefined &&
    (headers.rsc !== undefined || headers["next-action"] !== undefined)
  );
}

async function createMeeting(page: Page, shown: string, day: string) {
  await page.goto(`/calendar?view=week&date=${shown}`);
  await rejectNonEssentialCookies(page);
  await page.getByRole("button", { name: "New event" }).click();
  const form = page.getByTestId("calendar-event-form");
  await form.getByRole("textbox", { name: "Title" }).fill(MEETING);
  await form.locator('input[type="date"]').fill(day);
  await form.locator('input[type="time"]').first().fill("10:00");
  const refreshed = page.waitForResponse((response) =>
    asksForCalendar(response.request()),
  );
  await form.getByRole("button", { name: "Create" }).click();
  await expect(form).toBeHidden();
  await (await refreshed).finished();
}

/** Set on the document, so a reload loses it. */
function markDocument(page: Page) {
  return page.evaluate(() => {
    document.documentElement.dataset.loaded = "once";
  });
}

test("creating on another day of the week keeps the page and opens the meeting", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);
  const [shown, day] = pastDays();
  // What the page asks for once the event is saved; loading it asks too.
  const asked: (string | null)[] = [];
  let saved = false;
  page.on("request", (request) => {
    if (request.url().endsWith("/v1/workspaces/calendar/events")) {
      saved ||= request.method() === "POST";
    } else if (saved && asksForCalendar(request)) {
      asked.push(new URL(request.url()).searchParams.get("date"));
    }
  });
  await createMeeting(page, shown, day);
  await markDocument(page);
  // One render, of the day the meeting is on: never of the day left behind.
  expect(asked).toEqual([day]);

  await expect(page).toHaveURL(new RegExp(`date=${day}`));
  await page.getByTestId("calendar-entry").filter({ hasText: MEETING }).click();
  await expect(
    page
      .getByTestId("calendar-detail")
      .getByRole("button", { name: "Follow up" }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-loaded", "once");
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

// A realtime invalidation runs this same refresh; the local stack has no Ably,
// so a meeting moved just before the click stands in for it.
test("a refresh that lands during a navigation does not cancel it", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);
  const [shown] = pastDays();
  await createMeeting(page, shown, shown);

  const write = Promise.withResolvers<void>();
  await page.route("**/v1/workspaces/calendar/events/*", async (route) => {
    if (route.request().method() === "PATCH") await write.promise;
    await route.continue();
  });
  const destination = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  await page.route(/\/history\b/, async (route) => {
    requested.resolve();
    await destination.promise;
    await route.continue();
  });

  const entry = page.getByTestId("calendar-entry").filter({ hasText: MEETING });
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await entry.press("Alt+ArrowDown");
  await sent;
  // `window.next.router` is what a link click calls; this route is not
  // prefetched, so the navigation stays pending until its answer arrives.
  await page.evaluate(() => {
    (
      window as unknown as { next: { router: { push(href: string): void } } }
    ).next.router.push("/history");
  });
  await requested.promise;

  const saved = page.waitForResponse(
    (response) => response.request().method() === "PATCH",
  );
  write.resolve();
  await (await saved).finished();
  await expect(page.getByText(/saved/i).first()).toBeVisible();
  destination.resolve();

  await expect(page).toHaveURL(/\/history/);
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});
