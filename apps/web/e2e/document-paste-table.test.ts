import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user pastes two spreadsheet ranges into a new Document: one with a
// header row, one without. The ranges are invented and go on the clipboard
// the way Sheets puts them there (HTML table plus tab-separated text).
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const SHOPS = [
  ["Shop", "City", "Orders"],
  ["Corner Bakery", "Berlin", "1,240"],
  ["Harbour Books", "Hamburg", "860"],
];
const WEEKS = [
  ["2025-10-06", "310"],
  ["2025-10-13", "342"],
];

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function pasteRange(page: Page, rows: string[][]) {
  await page.evaluate(async (cells) => {
    const plain = cells.map((r) => r.join("\t")).join("\n");
    const html = `<table>${cells
      .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
      .join("")}</table>`;
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([plain], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
  }, rows);
  await page.keyboard.press("ControlOrMeta+V");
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
    test("a new user pastes spreadsheet ranges as tables", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        permissions: ["clipboard-read", "clipboard-write"],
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
      await page.waitForURL(`${BASE_URL}/chat`);

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      await page
        .getByRole("tab", { name: "Workspace", selected: true })
        .waitFor();
      // Narrow screens keep New document in the More actions menu.
      const direct = page.getByRole("button", { name: "New document" });
      if (await direct.isVisible()) await direct.click();
      else {
        await page.getByRole("button", { name: "More actions" }).click();
        await page.getByRole("menuitem", { name: "New document" }).click();
      }
      const editor = page.getByRole("textbox", {
        name: "Document",
        exact: true,
      });
      await editor.click();
      await page.keyboard.type("Orders by shop:");
      await page.keyboard.press("Enter");
      await pasteRange(page, SHOPS);

      const tables = page.locator("table.cm-rendered-table");
      await tables
        .first()
        .getByRole("cell", { name: "Corner Bakery" })
        .waitFor();
      assert.deepEqual(
        await tables.first().locator("th").allInnerTexts(),
        SHOPS[0],
      );
      assert.equal(await tables.first().locator("tr").count(), 3);

      await page.keyboard.type("Orders per week:");
      await page.keyboard.press("Enter");
      await pasteRange(page, WEEKS);
      await tables.nth(1).getByRole("cell", { name: "2025-10-06" }).waitFor();
      // No header in the range: every row stays data, none becomes a header.
      assert.equal(await tables.nth(1).locator("th").count(), 0);
      assert.equal(await tables.nth(1).locator("td").count(), 4);
      await page.getByRole("status").getByText("Saved").first().waitFor();
      await page.screenshot({
        path: `${RESULTS_DIR}document-paste-table-${size}.png`,
      });

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
