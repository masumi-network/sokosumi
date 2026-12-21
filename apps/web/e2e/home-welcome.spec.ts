import { expect, type Page } from "@playwright/test";
// probe: exercises Web journeys (changed); removed before review.

import {
  collectPageErrors,
  createSeededMailbox,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user creates a Soko Bot, leaves setup at the Connect step and opens
// the app again: the bot's unread welcome is the first Needs you row, it
// opens the bot's chat, and once read it is gone and "Nothing waits on you."
// is back. (Skip opens the chat, which reads the welcome on the way.)
// Each size signs up a new throwaway user; nothing is paid for or connected.
const BOT = "Pip";

/** Home through the app's own navigation, from anywhere in the app. */
async function openHome(page: Page, isPhone: boolean) {
  if (isPhone) {
    // A phone's chat room hides the tab bar; its Back shows it again.
    const back = page.getByRole("link", { name: "Back to chats" });
    if (await back.isVisible()) await back.click();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Home" })
      .click();
  } else {
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    if (await showSidebar.isVisible()) await showSidebar.click();
    await page.getByRole("link", { name: "Home", exact: true }).click();
  }
}

test.use(touchBelowDesktop);

async function expectStep(page: Page, path: RegExp, heading: string) {
  await page.waitForURL((url) => path.test(url.pathname));
  await expect(
    page.getByRole("main").getByRole("heading", { name: heading }),
  ).toBeVisible();
}

test("Home lists the bot's unread welcome until it is read", async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000);
  const name = testInfo.project.name;
  const mailbox = await createSeededMailbox();
  page.setDefaultTimeout(60_000);
  const errors = collectPageErrors(page);

  await page.goto(`${baseURL}/`);
  await rejectNonEssentialCookies(page);
  await page.getByRole("link", { name: "Register" }).click();
  await expectStep(page, /\/signup/, "Create your account");

  const chip = page.getByRole("button", {
    name: `${mailbox.address} Change email`,
  });
  for (let attempt = 0; !(await chip.isVisible()); attempt++) {
    expect(attempt, "the email step never took the address").toBeLessThan(3);
    await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
    await page.getByRole("button", { name: "Continue with email" }).click();
    await chip.waitFor({ timeout: 10_000 }).catch(() => {});
  }
  await page.getByRole("textbox", { name: "First name" }).fill("Mira");
  await page
    .getByRole("textbox", { name: "Last name" })
    .fill(`welcome ${name}`);
  await page
    .getByRole("textbox", { name: "Code from the email" })
    .pressSequentially(await mailbox.nextCode());
  await page.getByRole("button", { name: "Register" }).click();

  await expectStep(page, /\/setup$/, "How do you want to work?");
  await page.getByRole("button", { name: "Continue" }).click();
  await expectStep(page, /\/setup\/assistant$/, "Name your Soko Bot");
  await page.getByRole("textbox", { name: "Name" }).fill(BOT);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: `Create ${BOT}` }).click();
  await page.waitForURL((url) =>
    /\/setup\/assistant\/connect$/.test(url.pathname),
  );
  await page.goto(`${baseURL}/`);

  // Next keeps visited pages hidden in the DOM; read the one on screen.
  const needsYou = page.getByTestId("home-needs-you").filter({ visible: true });
  const row = needsYou.getByTestId("home-needs-you-row").first();
  await expect(row).toBeVisible();
  const link = row.getByRole("link");
  await expect(link).toHaveText(new RegExp(`${BOT} sent you a welcome`));

  await link.click();
  await page.waitForURL(/\/chat\/rooms\/[^/?]+\?message=/);
  await expect(page.getByRole("main").getByText(`I'm ${BOT}`)).toBeVisible();
  // The chat reads a room once the reader reaches its end, after the
  // jump; leaving sooner keeps it unread. The tab drops "(1)" then.
  await expect(page).not.toHaveTitle(/^\(/);

  await openHome(page, name === "phone");
  await expect(needsYou.getByText("Nothing waits on you.")).toBeVisible();
  await expect(needsYou.getByText(`${BOT} sent you a welcome`)).toBeHidden();
  expect(errors).toEqual([]);
});
