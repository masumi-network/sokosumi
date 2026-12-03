import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { type Browser, chromium, type Page } from "playwright";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new organization's first workspace bot, from Agents to its console and
 * room: the console sits under Work (phone back goes to Agents), a rename
 * reaches the bot's room, a plain question there gets the mention hint, and
 * the mentioned question titles its activity row.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CONSOLE_URL = /\/soko-bots\/[^/?]+(\?.*)?$/;
/** A bot turn: classify, run, answer. */
const ANSWER_TIMEOUT = 120_000;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

/**
 * Taps until the page reaches `url`, up to three times. Right after sign-up a
 * tab-bar tap can land before it is live, and the tablet panel re-renders its
 * rows as it opens; either way the tap is lost, not wrong.
 */
async function tapUntil(page: Page, tap: () => Promise<void>, url: RegExp) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await tap().catch(() => {});
    const arrived = await page
      .waitForURL(url, { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (arrived) return;
  }
  throw new Error(`did not reach ${url}`);
}

/**
 * Agents through the app's own navigation: the phone's You tab and the
 * tablet rail's Work section list it; the desktop sidebar has a Soko Bots row.
 * A brand-new user has no rooms, and the phone's empty chat list carries no
 * Soko Bots row.
 */
async function openAgents(page: Page, name: string) {
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const agents = page.getByRole("link", { name: "Agents", exact: true });
  const agentsUrl = /\/agents(\?.*)?$/;
  if (name === "phone") {
    await tapUntil(
      page,
      () => nav.getByRole("link", { name: "You" }).click(),
      /\/you(\?.*)?$/,
    );
    await tapUntil(page, () => agents.click({ timeout: 10_000 }), agentsUrl);
  } else if (name === "tablet") {
    const work = nav.getByRole("button", { name: "Agents" });
    await tapUntil(
      page,
      async () => {
        if ((await work.getAttribute("aria-pressed")) !== "true")
          await work.click();
        await agents.first().click({ timeout: 10_000 });
      },
      agentsUrl,
    );
  } else {
    await page
      .getByRole("link", { name: "Soko Bot", exact: true })
      .first()
      .click();
    await page
      .getByRole("link", { name: "Agents", exact: true })
      .first()
      .click();
    await page.waitForURL(agentsUrl);
  }
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    before(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    after(() => browser.close());

    test("a workspace bot's console, rename, mention hint and activity", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      await openAgents(page, name);
      await page.getByRole("button", { name: "New Soko Bot" }).click();
      await page.getByRole("textbox", { name: "Name" }).fill("Team Helper");
      await page.getByRole("button", { name: "Create" }).click();
      await page.waitForURL(CONSOLE_URL);
      await page.getByRole("heading", { name: "Team Helper" }).waitFor();

      // Where am I: Work on the rail, Agents behind the phone's back.
      // The rail marks the page's section as its location (pressed also
      // follows an open panel); it follows the client navigation a moment later.
      const workPressed =
        name === "phone"
          ? null
          : await page
              .waitForFunction(
                () =>
                  document
                    .querySelector('nav[aria-label="Main navigation"]')
                    ?.querySelector('[aria-current="location"]')
                    ?.textContent?.trim() === "Agents",
                null,
                { timeout: 10_000 },
              )
              .then(() => "true")
              .catch(() => "false");
      const phoneBack =
        name === "phone"
          ? await page
              .getByRole("banner")
              .getByRole("link", { name: "Back" })
              .getAttribute("href")
          : null;

      // Rename it; its room follows.
      await page.getByRole("switch", { name: "Advanced" }).click();
      const nameField = page.getByRole("textbox", { name: "Name" });
      await nameField.fill("Studio Helper");
      await page.getByRole("button", { name: "Save" }).click();
      await page.getByText("Name saved.").waitFor();
      await page.getByRole("button", { name: "Open chat" }).click();
      await page.waitForURL(/\/chat\/rooms\//);
      // The room's own header names it (in the top bar on a phone or tablet).
      const roomHeader = page
        .getByRole("button", { name: "Studio Helper", exact: true })
        .first();
      await roomHeader.waitFor();

      const composer = page.getByRole("textbox", { name: /^Message #/ });
      const roomName = await composer.getAttribute("aria-label");

      // A plain question gets a hint that the bot answers mentions; its
      // button puts the mention in the composer.
      await composer.click();
      await composer.pressSequentially("Hi, what is your name?");
      await composer.press("Enter");
      const mention = page.getByRole("button", {
        name: "Mention Studio Helper",
      });
      await mention.waitFor();
      const hint = await page
        .getByText("Studio Helper answers when you mention it.")
        .isVisible();
      await mention.click();
      await composer.pressSequentially("what is your name?");
      await composer.press("Enter");
      // Sent: the composer clears and the hint goes, the message names it.
      await page.waitForFunction(
        () =>
          !document
            .querySelector('[role="textbox"][aria-label^="Message #"]')
            ?.textContent?.trim(),
      );
      await mention.waitFor({ state: "detached" });
      await page.screenshot({
        path: `${RESULTS_DIR}${name}-soko-bot-room.png`,
      });

      // Its activity names the question, not the prompt, once the turn ends.
      await page.goBack();
      await page.waitForURL(CONSOLE_URL);
      const advanced = page.getByRole("switch", { name: "Advanced" });
      const row = page.getByRole("button", {
        name: /^@studio-helper what is your name\? · Done/,
      });
      // The console refreshes a running turn; reload while it is still going.
      const deadline = Date.now() + ANSWER_TIMEOUT;
      while (!(await row.isVisible())) {
        if (Date.now() > deadline) throw new Error("turn did not finish");
        if ((await advanced.getAttribute("aria-checked")) !== "true")
          await advanced.click();
        if (await row.isVisible()) break;
        await page.waitForTimeout(5_000);
        await page.reload();
      }
      await row.click();
      const turn = page.locator("li").filter({ has: row });
      // The row title and the opened turn's own message.
      const asked = turn.getByText("@studio-helper what is your name?", {
        exact: true,
      });
      await asked.nth(1).waitFor();
      const question = await asked.count();
      const turnText = (await turn.textContent()) ?? "";
      await page.screenshot({
        path: `${RESULTS_DIR}${name}-soko-bot-console.png`,
      });
      await context.close();

      if (name !== "phone") assert.equal(workPressed, "true", "rail on Work");
      if (name === "phone") assert.equal(phoneBack, "/agents", "phone back");
      assert.equal(roomName, "Message #Studio Helper", "room renamed");
      assert.ok(hint, "hint under the plain question");
      assert.equal(question, 2, "question in the row and the opened turn");
      assert.ok(!turnText.includes("CONTEXT"), "built prompt in the turn");
      assert.ok(
        !turnText.includes("mentioned you"),
        "built prompt in the turn",
      );
      assert.deepEqual(errors, []);
    });
  });
}
