import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user keeps their products in a Files Table and fills Content Studio's
// Products catalog from it: the columns are guessed from the headers, a row
// with no name and a link that is not a web address are left out and said
// so, and the products stay after Save and a reload. Free only: nothing is
// generated. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PRODUCTS = [
  "Name,Description,Price,Product page",
  "Clay mug,Glazed stoneware,EUR 24,https://example.com/mug",
  ",Gift wrap,EUR 3,",
  "Oak board,Solid oak,EUR 59,see shop",
].join("\n");

const SIZES = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}studio-products-${size}-${step}.png`,
  });
}

// A click before hydration does nothing, so click until the dialog opens.
async function openDialog(page: Page, button: string | RegExp, dialog: string) {
  const opened = page.getByRole("dialog", { name: dialog });
  for (let tries = 0; tries < 10; tries++) {
    await page
      .getByRole("button", { name: button, exact: true })
      .first()
      .click({ timeout: 3_000 })
      .catch(() => undefined);
    if (
      await opened.waitFor({ timeout: 3_000 }).then(
        () => true,
        () => false,
      )
    )
      return opened;
  }
  await page.screenshot({
    path: `${RESULTS_DIR}studio-products-no-dialog.png`,
  });
  throw new Error(`${dialog} did not open`);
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
    test("a new user fills Studio products from a Table", async () => {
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
      await page.waitForURL(/\/chat/);

      await page.goto(`${BASE_URL}/tables`);
      const create = await openDialog(page, "New table", "New table");
      await create.getByLabel("Title").fill("Shop products");
      await create.locator('input[type="file"]').setInputFiles({
        name: "products.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(PRODUCTS),
      });
      await create.getByRole("region", { name: "Columns" }).waitFor();
      await create.getByRole("button", { name: "Create table" }).click();
      await page.getByText("Oak board", { exact: true }).waitFor();

      await page.goto(`${BASE_URL}/studio`);
      // The header project switcher offers Create project.
      const picked = await openDialog(page, /^Project:/, "Switch project");
      const wizard = page.getByRole("dialog", { name: "New project" });
      if (!(await wizard.isVisible())) {
        await picked.getByText("Create project", { exact: true }).click();
      }
      await shot(page, size, "0-wizard");
      await wizard.getByLabel("Project name").fill("E2E shop");
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByLabel("Briefing").fill("Ads for our best sellers.");
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Create project" }).click();
      await page.waitForURL(/projectId=/);

      const products = await openDialog(page, "Products", "Products");
      await products.getByText("0 of 20 products").waitFor();
      await products.getByRole("button", { name: "Add from a table" }).click();
      await products
        .getByLabel("Table", { exact: true })
        .selectOption({ label: "Shop products" });
      await products
        .getByText("3 rows, 2 with a product name.", { exact: false })
        .waitFor();
      assert.equal(
        await products
          .getByLabel("Product page URL", { exact: true })
          .inputValue(),
        "3",
      );
      await shot(page, size, "1-mapped");
      await products.getByRole("button", { name: "Add 2 products" }).click();
      await products
        .getByText("2 products added from “Shop products”.", { exact: false })
        .waitFor();
      await products
        .getByText("1 row had no name and was left out.", { exact: false })
        .waitFor();
      await products
        .getByText("1 link wasn't a web address and was left empty.", {
          exact: false,
        })
        .waitFor();
      await shot(page, size, "2-added");
      await products.getByRole("button", { name: "Save products" }).click();
      await products.getByText("Products saved.").waitFor();

      await page.reload();
      await openDialog(page, "Products", "Products");
      await products.getByText("2 of 20 products").waitFor();
      await products
        .getByLabel("Product", { exact: true })
        .selectOption({ label: "Oak board" });
      assert.equal(
        await products.getByLabel("Price", { exact: true }).inputValue(),
        "EUR 59",
      );
      assert.equal(
        await products
          .getByLabel("Product page URL", { exact: true })
          .inputValue(),
        "",
      );
      await shot(page, size, "3-saved");

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      await context.close();
      assert.equal(overflow, 0, `page overflows by ${overflow}px`);
      assert.deepEqual(errors, []);
    });
  });
}
