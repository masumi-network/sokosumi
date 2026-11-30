import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user turns a photo of a price list into a Table: upload an invented
// café price list, open it in Files, Make table from photo, check every row
// in the dialog, create, and find the rows in the Table. Each size signs up
// its own disposable mail.tm inbox. The read is Sokosumi's own model call,
// free to the user.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PHOTO = readFileSync(
  new URL("./fixtures/cafe-price-list.jpg", import.meta.url),
);

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}photo-to-table-${size}-${step}.png`,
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
    test("a new user makes a Table from a photo of a price list", async () => {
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
      await page
        .locator('input[type="file"]:not([webkitdirectory])')
        .first()
        .setInputFiles({
          name: "cafe-price-list.jpg",
          mimeType: "image/jpeg",
          buffer: PHOTO,
        });
      await page.getByRole("link", { name: "cafe-price-list.jpg" }).click();
      await page
        .getByTestId("image-viewer")
        .getByRole("button", { name: "Make table from photo" })
        .click();

      const create = page.getByRole("dialog", { name: "New table" });
      // The model read takes a few seconds.
      const rows = create.getByRole("region", { name: "Rows from the photo" });
      await rows.getByText("Almond croissant").waitFor({ timeout: 90_000 });
      await rows.getByText("6.40").waitFor();
      assert.equal(
        await create.getByLabel("Title").inputValue(),
        "cafe-price-list",
      );
      await shot(page, size, "1-rows");

      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/drive\/tables\//);
      const grid = page.getByRole("grid");
      await grid.getByText("Carrot cake").waitFor();
      await grid.getByText("Cappuccino").waitFor();
      await shot(page, size, "2-table");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
