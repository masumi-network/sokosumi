import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createSeededMailbox,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new organization's first workspace bot, from Agents to its console and
 * room: the console sits under Work (phone back goes to Agents), a rename
 * reaches the bot's room, a plain question there gets the mention hint, and
 * the mentioned question titles its activity row.
 */
const CONSOLE_URL = /\/soko-bots\/[^/?]+(\?.*)?$/;
/** A bot turn: classify, run, answer. */
const ANSWER_TIMEOUT = 120_000;

test.use(touchBelowDesktop);

/** Signs up a new Organization via the seeded mailbox so it receives signup credits. */
async function signUpWithOrganization(
  page: Page,
  baseURL: string,
  size: string,
) {
  const mailbox = await createSeededMailbox();
  await page.goto(`${baseURL}/`);
  await rejectNonEssentialCookies(page);
  await page.getByRole("link", { name: "Register" }).click();
  await page.waitForURL((url) => /\/signup/.test(url.pathname));
  await page
    .getByRole("main")
    .getByRole("heading", { name: "Create your account" })
    .waitFor();
  await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("textbox", { name: "First name" }).fill("Ada");
  await page.getByRole("textbox", { name: "Last name" }).fill(size);
  await page
    .getByRole("textbox", { name: "Code from the email" })
    .pressSequentially(await mailbox.nextCode());
  await page.getByRole("button", { name: "Register" }).click();
  await page.waitForURL((url) => /\/setup$/.test(url.pathname));
  await page.getByRole("radio", { name: /Organization/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const dialog = page.getByRole("dialog", { name: "Create organization" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Ada Test Studio");
  await dialog.getByRole("textbox", { name: "Website" }).fill("example.com");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByRole("heading", { name: "Your logo" }).waitFor();
  await dialog
    .getByRole("button", { name: /^(Skip for now|Continue)$/ })
    .click();
  await dialog.getByRole("button", { name: "Finish setup" }).click();
  await dialog.getByRole("button", { name: "Go to workspace" }).click();
  await page.waitForURL((url) => /\/setup\/assistant$/.test(url.pathname));
  await page.getByRole("link", { name: "Later" }).click();
  await page.waitForURL((url) => /^(\/|\/chat)$/.test(url.pathname));
}

/**
 * Agents through the app's own navigation: the phone's You tab lists it as
 * Marketplace, the tablet rail's Work panel lists Agents, and the desktop
 * Chats sidebar links Soko Bots to /agents.
 */
async function openAgents(page: Page, size: string) {
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const agentsUrl = /\/agents(\?.*)?$/;
  if (size === "phone") {
    await nav.getByRole("link", { name: "You" }).click();
    await page.waitForURL(/\/you(\?.*)?$/);
    await page
      .getByRole("navigation", { name: "You" })
      .getByRole("link", { name: "Marketplace", exact: true })
      .click();
  } else if (size === "tablet") {
    const work = nav.getByRole("button", { name: "Work" });
    if ((await work.getAttribute("aria-pressed")) !== "true") {
      await work.click();
    }
    await page
      .getByRole("navigation", { name: "Work" })
      .getByRole("link", { name: "Agents", exact: true })
      .click();
  } else {
    await page.getByRole("link", { name: "Soko Bots", exact: true }).click();
  }
  await page.waitForURL(agentsUrl);
}

/**
 * Signs up an Organization, creates and renames a workspace bot, opens its
 * room, and verifies a plain message produces the mention hint.
 */
async function createAndOpenRenamedBotRoom(
  page: Page,
  baseURL: string,
  size: string,
) {
  await signUpWithOrganization(page, baseURL, size);
  await openAgents(page, size);

  await page.getByRole("button", { name: "New Soko Bot" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Team Helper");
  await page.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(CONSOLE_URL);
  await expect(
    page.getByRole("heading", { name: "Team Helper" }),
  ).toBeVisible();

  // Where am I: Work on the rail, Agents behind the phone's back.
  if (size === "phone") {
    await expect(
      page.getByRole("banner").getByRole("link", { name: "Back" }),
    ).toHaveAttribute("href", "/agents");
  } else {
    await expect(
      page
        .getByRole("navigation", { name: "Main navigation" })
        .locator('[aria-current="location"]'),
    ).toHaveText(/^\s*Work\s*$/);
  }

  // Rename it; its room follows.
  await page.getByRole("switch", { name: "Advanced" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Studio Helper");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Name saved.")).toBeVisible();
  await page.getByRole("button", { name: "Open chat" }).click();
  await page.waitForURL(/\/chat\/rooms\//);

  // The room's own header names it (in the top bar on a phone or tablet).
  await expect(
    page.getByRole("button", { name: "Studio Helper", exact: true }).first(),
  ).toBeVisible();

  const composer = page.getByRole("textbox", { name: /^Message #/ });
  await expect(composer).toHaveAttribute(
    "aria-label",
    "Message #Studio Helper",
  );

  // A plain question gets a hint that the bot answers mentions; its button
  // puts the mention in the composer. Use the Send button so touch keyboards
  // (phone/tablet) submit instead of inserting a newline.
  await composer.click();
  await composer.pressSequentially("Hi, what is your name?");
  await page.getByRole("button", { name: "Send message" }).click();
  const mention = page.getByRole("button", {
    name: "Mention Studio Helper",
  });
  await expect(mention).toBeVisible();
  await expect(
    page.getByText("Studio Helper answers when you mention it."),
  ).toBeVisible();

  return { composer, mention };
}

/** Filters out missing-Ably 502 page errors on the disposable stack. */
function unexpectedPageErrors(errors: string[]) {
  return errors.filter((error) => !error.includes("Ably auth failed (502):"));
}

test("a workspace bot's console, rename and mention hint", async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);

  await createAndOpenRenamedBotRoom(page, baseURL!, testInfo.project.name);

  expect(unexpectedPageErrors(errors)).toEqual([]);
});

test("a mentioned question titles the workspace bot's activity row", async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  const errors = collectPageErrors(page);

  const { composer, mention } = await createAndOpenRenamedBotRoom(
    page,
    baseURL!,
    testInfo.project.name,
  );

  await mention.click();
  await composer.pressSequentially("what is your name?");
  await page.getByRole("button", { name: "Send message" }).click();
  // Sent: the composer clears and the hint goes.
  await expect(composer).toHaveText("");
  await expect(mention).toBeHidden();

  // Its activity names the question, not the prompt, once the turn ends.
  await page.goBack();
  await page.waitForURL(CONSOLE_URL);
  const advanced = page.getByRole("switch", { name: "Advanced" });
  const row = page.getByRole("button", {
    name: /^@studio-helper what is your name\? · Done/,
  });
  await expect
    .poll(
      async () => {
        if ((await advanced.getAttribute("aria-checked")) !== "true") {
          await advanced.click();
        }
        if (await row.isVisible()) return true;
        await page.reload();
        if ((await advanced.getAttribute("aria-checked")) !== "true") {
          await advanced.click();
        }
        return row.isVisible();
      },
      {
        timeout: ANSWER_TIMEOUT,
        intervals: [3_000, 5_000],
        message: "turn did not finish",
      },
    )
    .toBe(true);

  const turn = page.locator("li").filter({ has: row });
  const asked = turn.getByText("@studio-helper what is your name?", {
    exact: true,
  });
  // The row is a toggle: it starts open if the turn was still running, and a
  // click before hydration is lost. Open it, do not flip it.
  await expect(async () => {
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
    await expect(asked).toHaveCount(2, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  const turnText = (await turn.textContent()) ?? "";
  expect(turnText, "built prompt in the turn").not.toContain("CONTEXT");
  expect(turnText, "built prompt in the turn").not.toContain("mentioned you");

  expect(unexpectedPageErrors(errors)).toEqual([]);
});
