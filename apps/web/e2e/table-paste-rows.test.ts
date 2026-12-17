import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp } from "./sign-up.ts";

// A new user pastes rows copied from a spreadsheet straight onto a Files
// Table, as in Sheets: New row, Ctrl+V, and the rows land below by column
// position. A value that doesn't fit its column is left out and counted.
// Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CSV = ["Name,Company,Seats", "Sam Reid,Globex,4"].join("\n");
/** What Sheets puts on the clipboard: tabs between cells, a newline per row. */
const COPIED = [
  "Lena Ortiz\tNorthwind\t12",
  "Priya Shah\tInitech\tlots",
  "Tom Berg\tUmbrella\t3",
].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}paste-rows-${size}-${step}.png`,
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
    test("a new user pastes spreadsheet rows onto a table", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: BASE_URL,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      const mailbox = await createMailbox();
      await openSignUp(page, BASE_URL);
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
      // A click before hydration opens nothing.
      await page.waitForLoadState("networkidle");
      await page.getByRole("button", { name: "New table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByLabel("Title").fill("Expo leads");
      await create.locator('input[type="file"]').setInputFiles({
        name: "expo-leads.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(CSV),
      });
      await create.getByRole("region", { name: "Columns" }).waitFor();
      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/tables\/[0-9a-f-]{36}/);
      await page.getByText("Sam Reid", { exact: true }).waitFor();

      // Copied in another app; the page only receives the paste.
      await page.evaluate(
        (text) => navigator.clipboard.writeText(text),
        COPIED,
      );
      await page.getByRole("button", { name: "New row" }).click();
      // The grid takes focus once the new row is saved; paste only then.
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("role") === "grid",
      );
      await page.keyboard.press("ControlOrMeta+V");
      await page
        .getByText("1 value didn't fit its column", { exact: false })
        .waitFor();
      for (const name of ["Lena Ortiz", "Priya Shah", "Tom Berg"])
        await page.getByText(name, { exact: true }).waitFor();
      await page.getByText("Umbrella", { exact: true }).waitFor();
      // "lots" is not a number: left out, never guessed.
      assert.equal(await page.getByText("lots", { exact: true }).count(), 0);
      await shot(page, size, "1-pasted");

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
