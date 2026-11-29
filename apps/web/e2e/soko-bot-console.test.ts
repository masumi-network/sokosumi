import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { type Browser, chromium, type Page } from "playwright";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new organization's first workspace bot, from Agents to its console and
 * room: the console sits under Work (phone back goes to Agents), a rename
 * reaches the bot's room, and its activity shows what the person asked, not
 * the prompt Core built around it.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CONSOLE_URL = /\/soko-bots\/[^/?]+(\?.*)?$/;
// A bot answer can take a while on a cold preview.
const ANSWER_TIMEOUT = 120_000;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function openAgents(page: Page, name: string) {
  if (name === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Chats" })
      .click();
  }
  // The tablet layout keeps the sidebar behind a toggle.
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  if (name === "tablet" && (await showSidebar.isVisible())) {
    await showSidebar.click();
  }
  await page.getByRole("link", { name: "Soko Bots" }).first().click();
  await page.waitForURL(`${BASE_URL}/agents`);
}

/** Agents → the bot's profile → Open settings. */
async function openConsole(page: Page, name: string, bot: string) {
  await openAgents(page, name);
  await page.getByRole("main").getByRole("link", { name: bot }).click();
  await page.getByRole("link", { name: "Open settings" }).click();
  await page.waitForURL(CONSOLE_URL);
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    before(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    after(() => browser.close());

    test("a workspace bot's console, rename and activity", async () => {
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
      const workPressed =
        name === "phone"
          ? null
          : await page
              .getByRole("navigation", { name: "Main navigation" })
              .getByRole("button", { name: "Work" })
              .getAttribute("aria-pressed");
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
      const roomHeader = page
        .getByRole("main")
        .getByRole("button", { name: "Studio Helper" })
        .first();
      await roomHeader.waitFor();

      // Ask it something by name.
      const composer = page.getByRole("textbox", { name: /^Message #/ });
      await composer.click();
      await composer.pressSequentially("@Stu");
      await page.getByRole("option", { name: /Studio Helper/ }).click();
      await composer.pressSequentially("what is your name?");
      await composer.press("Enter");
      // Sent: the composer clears once the message is in the room.
      await page.waitForFunction(
        () =>
          !document
            .querySelector('[role="textbox"][aria-label^="Message #"]')
            ?.textContent?.trim(),
      );

      // Its activity names the question, not the prompt, once the turn ends.
      await openConsole(page, name, "Studio Helper");
      await page.getByRole("switch", { name: "Advanced" }).click();
      const row = page.getByRole("button", {
        name: /^@studio-helper what is your name\? · Done/,
      });
      // The console refreshes a running turn; reload while it is still going.
      const deadline = Date.now() + ANSWER_TIMEOUT;
      while (!(await row.isVisible())) {
        if (Date.now() > deadline) throw new Error("turn did not finish");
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
