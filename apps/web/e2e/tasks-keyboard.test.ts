import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp, waitForSetup } from "./sign-up.ts";

// A keyboard user's Task: Tab from the title lands in the details (not on the
// file drop zone, where typing went nowhere), Create moves focus to "Bring me
// to the task" and reads "Task created", and Edit opens in the title instead
// of on Cancel. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const TASK = "E2E keyboard checklist";
const DETAILS = "Copy, images, review";

const SIZES = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

/** The focused element's accessible label or text, "body" when none. */
function focused(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "body";
    return (
      active.getAttribute("aria-label") ?? (active.textContent ?? "").trim()
    );
  });
}

async function waitForFocus(page: Page, name: string) {
  for (let i = 0; i < 40; i++) {
    if ((await focused(page)) === name) return;
    await page.waitForTimeout(250);
  }
  assert.equal(await focused(page), name);
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, isMobile, ...viewport } of SIZES) {
  describe(size, () => {
    test("Tab reaches the details, Create and Edit put focus to work", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const shot = (step: string) =>
        page.screenshot({
          path: `${RESULTS_DIR}tasks-keyboard-${size}-${step}.png`,
        });

      await openSignUp(page, BASE_URL);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page.getByRole("textbox", { name: "Last name" }).fill("Keys");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await waitForSetup(page, BASE_URL);

      await page.goto(`${BASE_URL}/tasks`);
      // Phone: the floating Create task button. Tablet: open the sidebar first.
      const fab = page.getByRole("button", { name: "Create task" });
      const showSidebar = page.getByRole("button", { name: "Show sidebar" });
      const newTaskButton = page.getByRole("button", { name: "New task" });
      await fab.or(showSidebar).or(newTaskButton).first().waitFor();
      if (await fab.isVisible()) await fab.click();
      else {
        if (await showSidebar.isVisible()) await showSidebar.click();
        await newTaskButton.click();
      }
      const dialog = page.getByRole("dialog", { name: "New task" });
      await waitForFocus(page, "Task name");

      // Title, Tab, details: the text lands in the details.
      await page.keyboard.type(TASK);
      await page.keyboard.press("Tab");
      await page.keyboard.type(DETAILS);
      await dialog.getByText(DETAILS).waitFor();
      await shot("1-details");

      // Assign yourself, so nothing starts on its own.
      await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
      await page.keyboard.type("E2E Keys");
      await page.keyboard.press("Enter");
      await dialog
        .getByRole("combobox", { name: "Assignee: E2E Keys" })
        .waitFor();

      await dialog.getByRole("button", { name: "Create task" }).click();
      const goToTask = dialog.getByRole("button", {
        name: "Bring me to the task",
      });
      await waitForFocus(page, "Bring me to the task");
      assert.match(
        (await goToTask.getAttribute("aria-describedby")) ?? "",
        /\S/,
      );
      await shot("2-created");
      await page.keyboard.press("Enter");
      await page.getByRole("heading", { level: 1, name: TASK }).waitFor();

      // Edit opens in the title, so Enter does not close it.
      await page.getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menuitem", { name: "Edit" }).click();
      await page.waitForURL(/\/edit$/);
      await waitForFocus(page, "Task name");
      await shot("3-edit");

      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}
