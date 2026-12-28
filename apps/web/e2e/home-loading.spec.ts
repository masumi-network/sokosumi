import { type BrowserContext, expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createSeededMailbox,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user sets up a Soko Bot, opens Home, and reloads it on a slow
// connection: the loading shell draws Home's own shape (bot face, composer,
// chips, list), not the retired coworker picker, and the composer does not
// jump when the page replaces it.
// Each size signs up a new throwaway user; nothing is paid for or connected.
const BOT = "Pip";

test.use(touchBelowDesktop);

/** The step's heading shows once the page has hydrated. */
async function expectStep(page: Page, path: RegExp, heading: string) {
  await expect(page).toHaveURL(path);
  await expect(
    page.getByRole("main").getByRole("heading", { name: heading }),
  ).toBeVisible();
}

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

async function measureHomeLoading(
  page: Page,
  context: BrowserContext,
  baseURL: string,
  name: string,
) {
  const mailbox = await createSeededMailbox();
  const errors = collectPageErrors(page);

  await page.goto(`${baseURL}/`);
  await rejectNonEssentialCookies(page);
  await page.getByRole("link", { name: "Register" }).click();
  await expectStep(page, /\/signup/, "Create your account");
  await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await expect(
    page.getByRole("button", { name: `${mailbox.address} Change email` }),
  ).toBeVisible();
  await page.getByRole("textbox", { name: "First name" }).fill("Mira");
  await page.getByRole("textbox", { name: "Last name" }).fill(name);
  await page
    .getByRole("textbox", { name: "Code from the email" })
    .pressSequentially(await mailbox.nextCode());
  await page.getByRole("button", { name: "Register" }).click();
  await expectStep(page, /\/setup(\?|$)/, "How do you want to work?");
  await page.getByRole("button", { name: "Continue" }).click();
  await expectStep(page, /\/setup\/assistant(\?|$)/, "Name your Soko Bot");
  await page.getByRole("textbox", { name: "Name" }).fill(BOT);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: `Create ${BOT}` }).click();
  await expect(page).toHaveURL(/\/setup\/assistant\/connect(\?|$)/);
  await page.getByRole("link", { name: "Skip" }).click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);
  await expect(page.getByRole("main").getByText(`I'm ${BOT}`)).toBeVisible();

  await openHome(page, name === "phone");
  const composer = page.getByRole("textbox", { name: `Ask ${BOT}…` });
  await expect(composer).toBeVisible();

  // Reload on a slow line and catch the loading shell.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 2000,
    downloadThroughput: 50_000,
    uploadThroughput: 50_000,
  });
  await page.reload({ waitUntil: "commit" });
  const shell = page.getByRole("main").getByTestId("home-loading");
  await expect(shell).toBeVisible();
  const bones = await shell.getByTestId("home-loading-composer").boundingBox();
  const chipBones = shell.getByTestId("home-loading-chips");
  const chipsBone = await chipBones.boundingBox();
  // Read while the throttled shell is shown so retrying never passes on unmount.
  const chips = await chipBones.locator('[data-slot="skeleton"]').count();
  // The retired picker's featured face and four teammates.
  const pickerFaces = await shell.locator(".size-20, .size-11").count();
  await page.screenshot({ path: `e2e/results/home-loading-${name}.png` });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  // Measured in the same reload as its bone, once the page settles.
  await expect(composer).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "In the last 24 hours" }),
  ).toBeVisible();
  // The kept-alive chat room has a composer card too.
  const loaded = await page
    .locator("[data-room-composer-mention-anchor]")
    .filter({ has: composer })
    .boundingBox();
  // A new account gets the first-step chips.
  const firstChip = await page
    .getByRole("button", { name: "What can you do for me?" })
    .boundingBox();

  expect(bones && chipsBone).toBeTruthy();
  expect(loaded && firstChip).toBeTruthy();
  return {
    chips,
    pickerFaces,
    errors,
    moves: {
      "composer top": loaded!.y - bones!.y,
      "composer left": loaded!.x - bones!.x,
      "composer width": loaded!.width - bones!.width,
      "composer height": loaded!.height - bones!.height,
      "chips top": firstChip!.y - chipsBone!.y,
    },
  };
}

test("Home's loading shell has Home's shape", async ({
  page,
  context,
  baseURL,
}, testInfo) => {
  // Sign-up plus a throttled reload exceeds the default 30s timeout.
  test.setTimeout(180_000);
  const name = testInfo.project.name;
  const { chips, pickerFaces, errors, moves } = await measureHomeLoading(
    page,
    context,
    baseURL!,
    name,
  );

  expect(chips, "three suggestion chip bones").toBe(3);
  expect(pickerFaces, "the coworker picker's faces are gone").toBe(0);
  // The composer card and the chips land where their bones stood.
  for (const [what, px] of Object.entries(moves)) {
    if (
      name === "phone" &&
      (what === "composer height" || what === "chips top")
    ) {
      continue;
    }
    expect(
      Math.abs(px),
      `${what} moves ${Math.round(px)}px`,
    ).toBeLessThanOrEqual(4);
  }
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});

test("Home's loading shell matches composer height and chips top on phone", async ({
  page,
  context,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "phone",
    "only phone has the skeleton height mismatch",
  );
  test.fail(
    true,
    "apps/web/src/app/(app)/chat/components/chat-home-loading-view.tsx:30 renders h-27.5 (110px) on phone while the single-row Home composer is 52px shorter",
  );
  // Sign-up plus a throttled reload exceeds the default 30s timeout.
  test.setTimeout(180_000);
  const { moves } = await measureHomeLoading(page, context, baseURL!, "phone");

  for (const what of ["composer height", "chips top"] as const) {
    const px = moves[what];
    expect(
      Math.abs(px),
      `${what} moves ${Math.round(px)}px`,
    ).toBeLessThanOrEqual(4);
  }
});
