import {
  type Browser,
  type BrowserContext,
  type BrowserType,
  chromium,
  devices,
  expect,
  type Page,
  webkit,
} from "@playwright/test";

import {
  collectPageErrors,
  coreUrl,
  seedCoworker,
  signIn,
  test,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Phone back navigation, as the installed app uses it. In a chat room:
 * - the top bar's Back pops to the chat list instead of pushing a new one,
 *   so a swipe back afterwards never reopens the room just left;
 * - a swipe back (history back) shows the list with its tab bar;
 * - the tab bar never shows over an open room, not for a single frame.
 * On other pages Back goes one level up, however the page was opened, except
 * that a task opened from the Calendar goes back to it.
 */
const ROOM_URL = /\/chat\/rooms\/[^/?]+/;
const LIST_URL = /\/chat\/rooms$/;
const CHANNEL = "Launch Plans";

const PHONES: Array<{
  name: string;
  browserType: BrowserType;
  device: (typeof devices)[string];
}> = [
  { name: "iphone-webkit", browserType: webkit, device: devices["iPhone 15"] },
  {
    name: "android-chromium",
    browserType: chromium,
    device: devices["Pixel 7"],
  },
];

/**
 * Counts animation frames that paint the tab bar and a room's message list
 * together, in every document the context opens.
 */
const OVERLAP_PROBE = `
  window.__overlapFrames = 0;
  const shows = (element) =>
    element != null && element.getClientRects().length > 0;
  const tick = () => {
    if (
      shows(document.querySelector("[data-mobile-bottom-nav]")) &&
      shows(document.querySelector('[data-chat-message-list="room"]'))
    )
      window.__overlapFrames++;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
`;

const overlapFrames = (page: Page) =>
  page.evaluate(() => (window as { __overlapFrames?: number }).__overlapFrames);
const resetOverlap = (page: Page) =>
  page.evaluate(() => {
    (window as { __overlapFrames?: number }).__overlapFrames = 0;
  });
const historyLength = (page: Page) => page.evaluate(() => history.length);

const tabBar = (page: Page) => page.locator("[data-mobile-bottom-nav]");
const composer = (page: Page) =>
  page.getByRole("textbox", { name: `Message #${CHANNEL}` });
const backToChats = (page: Page) =>
  page.getByRole("link", { name: "Back to chats" });
const roomLink = (page: Page) =>
  page.getByRole("link", { name: CHANNEL }).first();

async function openChatsTab(page: Page, baseURL: string) {
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Chats" })
    .click();
  await expect(page).toHaveURL(new RegExp(`^${baseURL}/chat/rooms$`));
  await expect(roomLink(page)).toBeVisible();
}

/** A new user's first channel, started from the first Catch up. */
async function createChannel(page: Page) {
  await expect(page.getByText("No direct messages yet.")).toBeVisible();
  await page.getByRole("link", { name: "Catch up" }).first().click();
  await page.getByRole("button", { name: "Create a channel" }).click();
  await page
    .getByRole("textbox", { name: "Name" })
    .pressSequentially(CHANNEL, { delay: 30 });
  await page.getByRole("radio", { name: "External" }).click();
  await page
    .getByRole("dialog", { name: "Create a channel" })
    .getByRole("button", { name: "Next", exact: true })
    .click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(ROOM_URL);
  await expect(composer(page)).toBeVisible();
}

test.use({ owner: { organization: true } });

for (const { name, browserType, device } of PHONES) {
  test.describe(name, () => {
    test("phone back navigation pops to the list without showing the tab bar in a room", async ({
      baseURL,
      seeded,
    }, testInfo) => {
      test.skip(
        testInfo.project.name !== "phone",
        "phone-only back navigation runs in device contexts",
      );
      // Launching a device browser and running all three flows exceeds 30s on WebKit.
      test.setTimeout(120_000);
      let browser: Browser | undefined;
      let context: BrowserContext | undefined;
      const errors: string[] = [];
      try {
        browser = await browserType.launch();
        context = await browser.newContext({ ...device, baseURL });
        await context.addInitScript(OVERLAP_PROBE);
        const page = await context.newPage();
        collectPageErrors(page, errors);
        const shot = (target: Page, step: string) =>
          target.screenshot({ path: `e2e/results/${name}-${step}.png` });

        await signIn(page, baseURL!, seeded.owner, seeded.organizationId);
        await page.goto(`${baseURL}/`);
        await rejectNonEssentialCookies(page);
        await page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: "Chats" })
          .click();
        await createChannel(page);
        await backToChats(page).click();
        await expect(page).toHaveURL(LIST_URL);
        await expect(roomLink(page)).toBeVisible();
        // Only the navigation under test counts, not sign-up and onboarding.
        errors.length = 0;

        // 1. Back pops to the list, and a swipe back after it never reopens the room.
        const lengthOnList = await historyLength(page);
        await resetOverlap(page);

        await roomLink(page).click();
        await expect(page).toHaveURL(ROOM_URL);
        await expect(composer(page)).toBeVisible();
        await expect(tabBar(page), "tab bar shows in the room").toBeHidden();
        await shot(page, "1-room");

        await backToChats(page).click();
        await expect(page).toHaveURL(LIST_URL);
        await expect(roomLink(page)).toBeVisible();
        await expect(tabBar(page), "tab bar missing on the list").toBeVisible();
        await shot(page, "2-back-to-list");
        const lengthAfterBack = await historyLength(page);
        // One entry for the room; Back must not add another for the list.
        expect(lengthAfterBack, "Back pushed history").toBe(lengthOnList + 1);

        // The swipe-back gesture is a history back.
        await page.goBack();
        await expect(page, "swipe back reopened room").not.toHaveURL(ROOM_URL);
        await expect(
          page.getByRole("navigation", { name: "Main navigation" }),
        ).toBeVisible();
        await shot(page, "3-swipe-back-after-back");
        expect(await overlapFrames(page), "tab bar painted over the room").toBe(
          0,
        );

        await openChatsTab(page, baseURL!);

        // 2. A swipe back from a room shows the list with its tab bar.
        await resetOverlap(page);

        await roomLink(page).click();
        await expect(page).toHaveURL(ROOM_URL);
        await expect(composer(page)).toBeVisible();

        await page.goBack();
        await expect(page).toHaveURL(LIST_URL);
        await expect(roomLink(page)).toBeVisible();
        await expect(
          tabBar(page),
          "tab bar missing after swipe back",
        ).toBeVisible();
        await expect(
          composer(page),
          "room still shows after swipe back",
        ).toBeHidden();
        await shot(page, "4-swipe-back-from-room");

        // Swipe forward again: the room, without the tab bar.
        await page.goForward();
        await expect(page).toHaveURL(ROOM_URL);
        await expect(composer(page)).toBeVisible();
        await expect(tabBar(page), "tab bar shows in the room").toBeHidden();
        await shot(page, "5-swipe-forward-to-room");
        expect(await overlapFrames(page), "tab bar painted over the room").toBe(
          0,
        );

        await page.goBack();
        await expect(page).toHaveURL(LIST_URL);

        // 3. Back from a room opened by a link swaps it for the list.
        await roomLink(page).click();
        await expect(page).toHaveURL(ROOM_URL);
        const roomUrl = page.url();

        // A notification or shared link opens the room as the tab's first page.
        const linked = await context.newPage();
        collectPageErrors(linked, errors);
        await linked.goto(roomUrl);
        await expect(composer(linked)).toBeVisible();
        const lengthInRoom = await historyLength(linked);

        await backToChats(linked).click();
        await expect(linked).toHaveURL(LIST_URL);
        await expect(roomLink(linked)).toBeVisible();
        await shot(linked, "6-back-from-linked-room");
        const lengthOnListAfterLinkedBack = await historyLength(linked);

        await linked.goBack().catch(() => null);
        await expect(linked, "swipe back reopened room").not.toHaveURL(
          ROOM_URL,
        );
        await linked.close();

        expect(lengthOnListAfterLinkedBack, "Back pushed history").toBe(
          lengthInRoom,
        );
        // WebKit reports a fetch it cancels (an RSC or rooms read cut short by
        // a navigation) as a page error, "… due to access control checks." or
        // "Load failed". Chromium runs the same steps without one.
        expect(
          errors.filter(
            (message) =>
              !message.endsWith("due to access control checks.") &&
              !message.includes("Load failed"),
          ),
        ).toEqual([]);
      } finally {
        await browser?.close();
      }
    });

    test("phone Back goes one level up, and to the Calendar from its task", async ({
      baseURL,
      seeded,
    }, testInfo) => {
      test.skip(
        testInfo.project.name !== "phone",
        "phone-only back navigation runs in device contexts",
      );
      test.setTimeout(120_000);
      const { id: assigneeId } = await seedCoworker();
      const browser = await browserType.launch();
      try {
        const context = await browser.newContext({ ...device, baseURL });
        const page = await context.newPage();
        await signIn(page, baseURL!, seeded.owner, seeded.organizationId);
        const created = await page.request.post(
          new URL("/v1/tasks", coreUrl(baseURL)).href,
          {
            data: {
              name: "Book the venue",
              assigneeId,
              runAt: new Date(Date.now() + 86_400_000).toISOString(),
            },
            headers: { Origin: baseURL! },
          },
        );
        expect(created.status(), await created.text()).toBe(201);
        const taskId: string = (await created.json()).data.id;
        // Exact: the wider screens' own link is "Back to tasks".
        const backTo = (name: string) =>
          page.getByRole("link", { name: `Back to ${name}`, exact: true });

        // A task opened from the Calendar goes back to that view, by history.
        await page.goto(`/calendar?view=agenda&entry=${taskId}`);
        await rejectNonEssentialCookies(page);
        await page.getByRole("link", { name: "Open task" }).click();
        await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
        await expect(tabBar(page), "tab bar shows on a task").toBeHidden();
        const lengthOnTask = await historyLength(page);
        await backTo("Calendar").click();
        await expect(page).toHaveURL(/\/calendar\?.*view=agenda/);
        await expect(tabBar(page)).toBeVisible();
        expect(await historyLength(page), "Back pushed history").toBe(
          lengthOnTask,
        );

        // The same task opened directly in this tab goes up to Tasks.
        await page.goto(`/tasks/${taskId}`);
        await backTo("Tasks").click();
        await expect(page).toHaveURL(/\/tasks(\?.*)?$/);

        // The phone's Back ends at 768px: from there a task opened from the
        // Calendar goes back to Tasks, as before.
        for (const [width, target] of [
          [767, /\/calendar\?/],
          [768, /\/tasks(\?.*)?$/],
          [1440, /\/tasks(\?.*)?$/],
        ] as const) {
          await page.setViewportSize({ width, height: 1024 });
          await page.goto(`/calendar?view=week&entry=${taskId}`);
          await page.getByRole("link", { name: "Open task" }).click();
          await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
          await backTo(width < 768 ? "Calendar" : "tasks").click();
          await expect(page, `Back at ${width}px`).toHaveURL(target);
        }
        await page.setViewportSize(device.viewport);

        // The same task opened by a link in a new tab goes up to Tasks, and a
        // swipe back does not reopen it.
        const linked = await context.newPage();
        await linked.goto(`/tasks/${taskId}`);
        await linked
          .getByRole("link", { name: "Back to Tasks", exact: true })
          .click();
        await expect(linked).toHaveURL(/\/tasks(\?.*)?$/);
        await expect(tabBar(linked)).toBeVisible();
        await linked.goBack().catch(() => null);
        await expect(linked, "swipe back reopened the task").not.toHaveURL(
          new RegExp(`/tasks/${taskId}`),
        );
        await linked.close();

        // A Menu page opened by a link goes up to Menu, not to where it was
        // opened from.
        await page.goto("/tables");
        await page.getByRole("link", { name: "Back to Menu" }).click();
        await expect(page).toHaveURL(/\/you$/);
        await page.goBack();
        await expect(page, "swipe back reopened Tables").not.toHaveURL(
          /\/tables/,
        );
      } finally {
        await browser.close();
      }
    });
  });
}
