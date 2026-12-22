import { expect, type Page, type Request } from "@playwright/test";

import {
  collectPageErrors,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * The Calendar refreshes after a write and on a realtime invalidation, while
 * its day, view and filters live in the URL. Whatever order these happen in,
 * the document never reloads, the picked day stays and a navigation arrives.
 */
test.use(touchBelowDesktop);
test.use({ timezoneId: "UTC", owner: { organization: true } });

const MEETING = "Design review";

/** The Calendar's own shortcut: it picks today at every size. */
const PICK_TODAY = ".";

const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/** A Wednesday in a past week, and the Thursday after it. */
function pastDays(): [string, string] {
  const date = new Date(Date.now() - 7 * 86_400_000);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 4) % 7));
  const day = dayKey(date);
  date.setUTCDate(date.getUTCDate() + 1);
  return [day, dayKey(date)];
}

/**
 * Today, the day beside it in the same Monday to Sunday week, and the later of
 * the two: a phone's three days show it from either.
 */
function thisWeek() {
  const now = new Date();
  const beside = new Date(now);
  beside.setUTCDate(now.getUTCDate() + (now.getUTCDay() === 0 ? -1 : 1));
  const later = beside > now ? beside : now;
  return { today: dayKey(now), beside: dayKey(beside), later: dayKey(later) };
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

const dateOf = (url: string) => new URL(url).searchParams.get("date");

/** Counts the document loads after this call, and the calendar renders still running. */
function watchPage(page: Page) {
  const running = new Set<Request>();
  let documents = 0;
  page.on("request", (request) => {
    if (asksForCalendar(request)) running.add(request);
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      documents += 1;
  });
  page.on("requestfinished", (request) => running.delete(request));
  page.on("requestfailed", (request) => running.delete(request));
  return {
    async expectNoReload() {
      await expect.poll(() => running.size).toBe(0);
      await expect(page.locator("html")).toHaveAttribute("data-loaded", "once");
      expect(documents).toBe(0);
    },
  };
}

/** Opens the Calendar and marks its document, so a reload loses the mark. */
async function openCalendar(page: Page, shown: string) {
  await page.goto(`/calendar?view=week&date=${shown}`);
  await rejectNonEssentialCookies(page);
  // The shortcuts and the grid answer only once React has the page.
  const calendar = page.getByTestId("workspace-calendar");
  await expect(calendar).toHaveCount(1);
  await expect
    .poll(() =>
      calendar.evaluate((node) =>
        Object.keys(node).some((key) => key.startsWith("__reactFiber")),
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    document.documentElement.dataset.loaded = "once";
  });
  return watchPage(page);
}

async function createMeeting(page: Page, day: string) {
  await page.getByRole("button", { name: "New event" }).click();
  const form = page.getByTestId("calendar-event-form");
  await form.getByRole("textbox", { name: "Title" }).fill(MEETING);
  await form.locator('input[type="date"]').fill(day);
  await form.locator('input[type="time"]').first().fill("10:00");
  await form.getByRole("button", { name: "Create" }).click();
  await expect(form).toBeHidden();
  await expect(meeting(page)).toBeVisible();
}

const meeting = (page: Page) =>
  page.getByTestId("calendar-entry").filter({ hasText: MEETING });

/**
 * Moves the meeting, which refreshes the page. A realtime invalidation runs
 * the same refresh; the local stack has no Ably.
 */
async function moveMeeting(page: Page) {
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PATCH",
  );
  await meeting(page).press("Alt+ArrowDown");
  await (await saved).finished();
}

async function expectMeetingOpens(page: Page) {
  await meeting(page).click();
  await expect(
    page.getByTestId("calendar-detail").getByRole("heading", { name: MEETING }),
  ).toBeVisible();
}

/** What a link click calls, for a route no link has prefetched. */
function push(page: Page, href: string) {
  return page.evaluate((to) => {
    (
      window as unknown as { next: { router: { push(href: string): void } } }
    ).next.router.push(to);
  }, href);
}

test("creating on another day of the week keeps the page and opens the meeting", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);
  const [shown, day] = pastDays();
  const watched = await openCalendar(page, shown);
  await createMeeting(page, day);

  await expect(page).toHaveURL(new RegExp(`date=${day}`));
  await expectMeetingOpens(page);
  await watched.expectNoReload();
  await expect(page.getByTestId("calendar-detail")).toBeVisible();
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

test("a day picked while a refresh is running stays picked, without a reload", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);
  const { today, beside, later } = thisWeek();
  const watched = await openCalendar(page, beside);
  await createMeeting(page, later);
  await expect(page).toHaveURL(new RegExp(`date=${later}`));
  await push(page, `/calendar?view=week&date=${beside}`);
  await expect(page).toHaveURL(new RegExp(`date=${beside}`));
  await watched.expectNoReload();

  const answer = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  await page.route(/\/calendar\?/, async (route) => {
    const request = route.request();
    if (asksForCalendar(request) && dateOf(request.url()) === beside) {
      asked.resolve();
      await answer.promise;
    }
    await route.continue();
  });
  await moveMeeting(page);
  await asked.promise;
  await page.keyboard.press(PICK_TODAY);
  answer.resolve();

  await watched.expectNoReload();
  await expect(page).toHaveURL(new RegExp(`view=week&date=${today}`));
  // The next refresh finds the page of the picked day.
  const refresh = page.waitForRequest(asksForCalendar);
  await moveMeeting(page);
  await refresh;
  await watched.expectNoReload();
  await expectMeetingOpens(page);
  await watched.expectNoReload();
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

test("leaving before a picked day has loaded, then Back, still refreshes in place", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);
  const { today, beside, later } = thisWeek();
  const watched = await openCalendar(page, beside);
  await createMeeting(page, later);
  await expect(page).toHaveURL(new RegExp(`date=${later}`));
  await push(page, `/calendar?view=week&date=${beside}`);
  await expect(page).toHaveURL(new RegExp(`date=${beside}`));
  await watched.expectNoReload();

  const answer = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  await page.route(/\/calendar\?/, async (route) => {
    const request = route.request();
    if (asksForCalendar(request) && dateOf(request.url()) === today) {
      asked.resolve();
      await answer.promise;
    }
    await route.continue();
  });
  await page.keyboard.press(PICK_TODAY);
  await asked.promise;
  await push(page, "/history");
  await expect(page).toHaveURL(/\/history/);
  answer.resolve();

  await page.goBack();
  // Today never rendered, so the entry must not name it: an address that
  // disagrees with its page is what makes a refresh reload.
  await expect(page).toHaveURL(new RegExp(`date=${beside}`));
  await watched.expectNoReload();
  const refresh = page.waitForRequest(asksForCalendar);
  await moveMeeting(page);
  await refresh;
  await watched.expectNoReload();
  await expectMeetingOpens(page);
  await watched.expectNoReload();
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

test("a refresh that lands during a navigation does not cancel it", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);
  const [shown] = pastDays();
  await openCalendar(page, shown);
  await createMeeting(page, shown);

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

  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  const moved = moveMeeting(page);
  await sent;
  await push(page, "/history");
  await requested.promise;

  write.resolve();
  await moved;
  await expect(page.getByText(/saved/i).first()).toBeVisible();
  destination.resolve();

  await expect(page).toHaveURL(/\/history/);
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});
