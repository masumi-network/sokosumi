import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { type Browser, chromium, type Page } from "playwright";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user turns a photo in Files into text: upload an invented bakery
// receipt (rendered HTML, no real business), open it and pick Make text. The
// app saves `Bakery receipt text.md` beside it and opens it with the words
// from the photo; Search then finds the receipt by a word only in the image.
// Each size signs up its own mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const RECEIPT = readFileSync(
  new URL("./fixtures/bakery-receipt.jpeg", import.meta.url),
);

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}image-text-${size}-${step}.png`,
  });
}

let browser: Browser;
before(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
after(() => browser.close());

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a new user makes text from a photo in Files", async () => {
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
          name: "Bakery receipt.jpeg",
          mimeType: "image/jpeg",
          buffer: RECEIPT,
        });
      await page.getByRole("link", { name: /Bakery.receipt\.jpeg/ }).click();
      const make = page.getByRole("button", {
        name: "Make text from this image",
      });
      await shot(page, size, "1-image");
      await make.click();
      await page.waitForURL(/\/drive\/files\//, { timeout: 90_000 });
      await page.getByRole("heading", { name: /receipt text\.md$/ }).waitFor();
      await page.getByText("TOTAL EUR 22.70").first().waitFor();
      await shot(page, size, "2-text");

      // Search finds the receipt by a word that is only in the photo.
      if (size === "phone") {
        await page.getByTestId("header-mobile-search-trigger").tap();
      } else {
        const showSidebar = page.getByRole("button", { name: "Show sidebar" });
        if (await showSidebar.isVisible()) await showSidebar.click();
        await page.getByRole("button", { name: "Search", exact: true }).click();
      }
      await page
        .getByRole("dialog", { name: "Search" })
        .getByRole("combobox")
        .fill("almond croissant");
      await page
        .getByRole("option", { name: /receipt text\.md/ })
        .first()
        .waitFor({ timeout: 60_000 });
      await shot(page, size, "3-search");
      const sideways = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      assert.ok(sideways <= 1, `page scrolls sideways by ${sideways}px`);

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
