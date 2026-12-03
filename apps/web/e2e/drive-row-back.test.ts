import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user files a CSV in a folder, opens it by tapping the row away from
// its name, goes to the file's Details page and comes back to the same
// folder. The Details page shows the size the way the list does. Each size
// signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const FOLDER = "Quarterly reports";
const CSV = ["Month,Spend", "October,120", "November,95"].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}drive-row-back-${size}-${step}.png`,
  });
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a file opens from its row and Details goes back to its folder", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      const mailbox = await createMailbox();
      await page.goto(`${BASE_URL}/signup`);
      await page.getByLabel("Email").fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByLabel("First name").fill("E2E");
      await page.getByLabel("Last name").fill("Tester");
      await page
        .getByLabel("Code from the email")
        .fill(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(`${BASE_URL}/`);

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      await page
        .getByRole("tab", { name: "Workspace", selected: true })
        .waitFor();
      await page.getByRole("button", { name: "New folder" }).first().click();
      await page
        .getByRole("dialog", { name: "Create new folder" })
        .getByRole("textbox")
        .fill(FOLDER);
      await page.keyboard.press("Enter");
      await page.waitForURL(/folder=Quarterly/);
      await page
        .locator('input[type="file"]:not([webkitdirectory])')
        .first()
        .setInputFiles({
          name: "budget.csv",
          mimeType: "text/csv",
          buffer: Buffer.from(CSV),
        });
      const row = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name: "budget.csv" }) });
      await row.waitFor();
      await shot(page, size, "1-folder");

      // The row's far end, well clear of the name: the whole row opens the file.
      const box = await row.boundingBox();
      assert.ok(box, "row has no box");
      await row.click({
        position: { x: box.width - 16, y: box.height / 2 },
      });
      const viewer = page.getByTestId("drive-file-viewer");
      await viewer.getByRole("columnheader", { name: "Spend" }).waitFor();
      await shot(page, size, "2-viewer");

      await viewer.getByRole("link", { name: "Details" }).click();
      await page.waitForURL(/\/drive\/files\//);
      await page.getByRole("heading", { name: "budget.csv" }).waitFor();
      await page.getByText(`· ${Buffer.byteLength(CSV)} B`).waitFor();
      await shot(page, size, "3-details");

      await page.getByRole("link", { name: "Back to files" }).click();
      await page.waitForURL(/[?&]folder=Quarterly\+reports/);
      // Back is a history pop, so the preview that was open comes back with
      // the folder; close it to see the folder behind.
      await viewer.getByRole("button", { name: "Close" }).click();
      await page
        .getByRole("navigation", { name: "Folders" })
        .getByRole("button", { name: FOLDER })
        .waitFor();
      await shot(page, size, "4-back");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
