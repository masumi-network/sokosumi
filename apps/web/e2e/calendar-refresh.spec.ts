import { expect, type Page, type Request } from "@playwright/test";

import {
  CONSENT_COOKIE,
  CONSENT_VERSION,
} from "../src/lib/analytics/consent.ts";
import {
  collectPageErrors,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";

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

/** The last Wednesday at least `daysAgo` days ago, and the Thursday after it. */
function pastDays(daysAgo = 7): [string, string] {
  const date = new Date(Date.now() - daysAgo * 86_400_000);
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

/** Records the document loads and calendar renders asked for after this call. */
function watchPage(page: Page) {
  const running = new Set<Request>();
  /** The day each calendar render was asked for, oldest first. */
  const asked: (string | null)[] = [];
  let documents = 0;
  page.on("request", (request) => {
    if (asksForCalendar(request)) {
      running.add(request);
      asked.push(dateOf(request.url()));
    }
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      documents += 1;
  });
  page.on("requestfinished", (request) => running.delete(request));
  page.on("requestfailed", (request) => running.delete(request));
  return {
    asked,
    async expectNoReload() {
      await expect.poll(() => running.size).toBe(0);
      await expect(page.locator("html")).toHaveAttribute("data-loaded", "once");
      expect(documents).toBe(0);
    },
  };
}

async function closeToast(page: Page) {
  await page.getByRole("button", { name: "Close toast" }).click();
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
}

/** Opens the Calendar and marks its document, so a reload loses the mark. */
async function openCalendar(page: Page, shown: string) {
  // A choice already made: looking for a banner that never shows takes 3 s.
  await page.context().addCookies([
    {
      name: CONSENT_COOKIE,
      value: encodeURIComponent(
        JSON.stringify({
          v: CONSENT_VERSION,
          necessary: true,
          analytics: false,
          marketing: false,
        }),
      ),
      url: test.info().project.use.baseURL!,
    },
  ]);
  await page.goto(`/calendar?view=week&date=${shown}`);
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
  // A new owner is told once to start a subscription. From tablet up that toast
  // covers New event for its 10 s, so close it as a reader would.
  await closeToast(page);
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

/** Moves the meeting to another day through its form. */
async function editMeetingDay(page: Page, day: string) {
  await meeting(page).click();
  await page
    .getByTestId("calendar-detail")
    .getByRole("button", { name: "Edit" })
    .click();
  const form = page.getByTestId("calendar-event-form");
  await form.locator('input[type="date"]').fill(day);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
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
  // The day opens, then refreshes. The day the reader was on is never asked for.
  expect(watched.asked).toEqual([day, day]);
  await expect(page.getByTestId("calendar-detail")).toBeVisible();
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

test("creating on the day shown asks the server once", async ({
  signedInPage: page,
}) => {
  const [shown] = pastDays();
  const watched = await openCalendar(page, shown);
  await createMeeting(page, shown);

  await expect.poll(() => watched.asked).toEqual([shown]);
  await expectMeetingOpens(page);
  await watched.expectNoReload();
  expect(watched.asked).toEqual([shown]);
});

test("an event moved to a week the browser still has shows there", async ({
  signedInPage: page,
}) => {
  const [, day] = pastDays();
  const [nextWeek] = pastDays(0);
  const watched = await openCalendar(page, nextWeek);
  await push(page, `/calendar?view=week&date=${day}`);
  await expect(page).toHaveURL(new RegExp(`date=${day}`));
  await createMeeting(page, day);
  await watched.expectNoReload();
  await push(page, `/calendar?view=week&date=${nextWeek}`);
  await expect(page).toHaveURL(new RegExp(`date=${nextWeek}`));
  await expect(meeting(page)).toHaveCount(0);
  await push(page, `/calendar?view=week&date=${day}`);
  await expect(meeting(page)).toBeVisible();
  await watched.expectNoReload();
  watched.asked.length = 0;

  await editMeetingDay(page, nextWeek);
  await expect(page).toHaveURL(new RegExp(`date=${nextWeek}`));
  await expect(meeting(page)).toBeVisible();
  await watched.expectNoReload();
  expect(watched.asked).toEqual([nextWeek, nextWeek]);
});

test("an event moved to a week that was only prefetched shows there", async ({
  signedInPage: page,
}) => {
  const [, day] = pastDays();
  const [nextWeek] = pastDays(0);
  const watched = await openCalendar(page, day);
  await createMeeting(page, day);
  await watched.expectNoReload();

  // What a resting sidebar hover asks for: the page with its content.
  const prefetched = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/calendar" && dateOf(url.href) === nextWeek;
  });
  await page.evaluate((href) => {
    (
      window as unknown as {
        next: { router: { prefetch(href: string, o: object): void } };
      }
    ).next.router.prefetch(href, { kind: "full" });
  }, `/calendar?view=week&date=${nextWeek}`);
  await (await prefetched).finished();
  watched.asked.length = 0;

  await editMeetingDay(page, nextWeek);
  await expect(page).toHaveURL(new RegExp(`date=${nextWeek}`));
  await expect(meeting(page)).toBeVisible();
  await watched.expectNoReload();
  expect(watched.asked).toEqual([nextWeek, nextWeek]);
});

test("Back and Forward after a save onto another day show the saved event", async ({
  signedInPage: page,
}) => {
  const [before, day] = pastDays();
  const [, nextDay] = pastDays(0);
  // History: the meeting's day, then the day before it, which shows it too.
  const watched = await openCalendar(page, day);
  await createMeeting(page, day);
  await watched.expectNoReload();
  await push(page, `/calendar?view=week&date=${before}`);
  await expect(page).toHaveURL(new RegExp(`date=${before}`));
  await expect(meeting(page)).toBeVisible();
  await watched.expectNoReload();

  await editMeetingDay(page, nextDay);
  await expect(page).toHaveURL(new RegExp(`date=${nextDay}`));
  await expect(meeting(page)).toBeVisible();
  await watched.expectNoReload();

  for (const old of [before, day]) {
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`date=${old}`));
    await expect(meeting(page), `Back shows the old ${old}`).toHaveCount(0);
  }
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`date=${before}`));
  await expect(meeting(page)).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`date=${nextDay}`));
  await expect(meeting(page)).toBeVisible();
  await watched.expectNoReload();
});

test("a save that lands after Back already opened its day refreshes there", async ({
  signedInPage: page,
}) => {
  const [before, day] = pastDays();
  const [nextWeek] = pastDays(0);
  const open = async (date: string) => {
    await push(page, `/calendar?view=week&date=${date}`);
    await expect(page).toHaveURL(new RegExp(`date=${date}`));
  };
  const watched = await openCalendar(page, before);
  await createMeeting(page, before);
  await watched.expectNoReload();
  await open(day);
  await watched.expectNoReload();
  await open(before);
  await expect(meeting(page)).toHaveAttribute("aria-label", /Wednesday/);
  await watched.expectNoReload();

  const write = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  await page.route("**/v1/workspaces/calendar/events/*", async (route) => {
    if (route.request().method() === "PATCH") {
      held.resolve();
      await write.promise;
    }
    await route.continue();
  });
  const saved = editMeetingDay(page, day);
  await held.promise;
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`date=${day}`));
  await watched.expectNoReload();
  watched.asked.length = 0;
  write.resolve();
  await saved;

  // The refresh belongs to this save and does not wait for the next navigation.
  await expect.poll(() => watched.asked).toEqual([day]);
  await expect(meeting(page)).toHaveAttribute("aria-label", /Thursday/);
  await watched.expectNoReload();
  await open(nextWeek);
  await expect(meeting(page)).toHaveCount(0);
  await watched.expectNoReload();
  expect(watched.asked).toEqual([day, nextWeek]);
});

test("Back to another week before a save lands stays on that week", async ({
  signedInPage: page,
}) => {
  const [earlier] = pastDays(14);
  const [before, day] = pastDays();
  const watched = await openCalendar(page, earlier);
  await push(page, `/calendar?view=week&date=${before}`);
  await expect(page).toHaveURL(new RegExp(`date=${before}`));
  await watched.expectNoReload();
  await page.getByRole("button", { name: "New event" }).click();
  const form = page.getByTestId("calendar-event-form");
  await form.getByRole("textbox", { name: "Title" }).fill(MEETING);
  await form.locator('input[type="date"]').fill(day);

  const write = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  await page.route("**/v1/workspaces/calendar/events", async (route) => {
    if (route.request().method() === "POST") {
      held.resolve();
      await write.promise;
    }
    await route.continue();
  });
  await form.getByRole("button", { name: "Create" }).click();
  await held.promise;
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`date=${earlier}`));
  await watched.expectNoReload();
  watched.asked.length = 0;
  write.resolve();

  // Only the refresh, for the week the reader went to.
  await expect.poll(() => watched.asked).toEqual([earlier]);
  await watched.expectNoReload();
  expect(watched.asked).toEqual([earlier]);
  await expect(page).toHaveURL(new RegExp(`date=${earlier}`));
  await page.goForward();
  await expect(meeting(page)).toBeVisible();
});

test("leaving before a save onto another week lands keeps the page left for", async ({
  signedInPage: page,
}) => {
  const [, day] = pastDays();
  const [, nextDay] = pastDays(0);
  await openCalendar(page, day);
  await createMeeting(page, day);

  const write = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  await page.route("**/v1/workspaces/calendar/events/*", async (route) => {
    if (route.request().method() === "PATCH") {
      held.resolve();
      await write.promise;
    }
    await route.continue();
  });
  const answer = Promise.withResolvers<void>();
  const leaving = Promise.withResolvers<void>();
  await page.route(/\/history\b/, async (route) => {
    leaving.resolve();
    await answer.promise;
    await route.continue();
  });
  const saved = editMeetingDay(page, nextDay);
  await held.promise;
  await push(page, "/history");
  await leaving.promise;
  write.resolve();
  await saved;
  answer.resolve();

  await expect(page).toHaveURL(/\/history/);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`date=${day}`));
  await expect(meeting(page), "Back shows the old week").toHaveCount(0);
});

test("leaving right after a save onto another week keeps the page left for", async ({
  signedInPage: page,
}) => {
  const [, day] = pastDays();
  const [, nextDay] = pastDays(0);
  await page.clock.install();
  const watched = await openCalendar(page, day);
  await createMeeting(page, day);
  await watched.expectNoReload();

  const answer = Promise.withResolvers<void>();
  const leaving = Promise.withResolvers<void>();
  await page.route(/\/history\b/, async (route) => {
    leaving.resolve();
    await answer.promise;
    await route.continue();
  });
  // The toast leaves on a timer too, and covers Save while the clock is stopped.
  await closeToast(page);
  // With the clock stopped, a write waiting on a timer runs only after the
  // reader has left, and before the page they left for has loaded.
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  await editMeetingDay(page, nextDay);
  await push(page, "/history");
  await leaving.promise;
  await page.clock.runFor(1_000);
  answer.resolve();
  await page.clock.resume();

  await expect(page).toHaveURL(/\/history$/);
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
  // The refresh is answered only once the picked day is on its way, so the
  // two overlap. Without a navigation this fails here, not on a timeout.
  await expect
    .poll(() => watched.asked.at(-1), "the picked day was never asked for")
    .toBe(today);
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
