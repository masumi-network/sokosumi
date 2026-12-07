import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user combines two Documents in Files: upload two invented Markdown
// notes, select both, put the second first, name the result and create it.
// The new Document opens with both notes as sections in that order, and Files
// keeps the originals. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}combine-documents-${size}-${step}.png`,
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
    test("a new user combines two Documents in Files", async () => {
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
      // Home forwards to /chat; either is the end of setup.
      await page.waitForURL(
        (url) => url.pathname === "/" || url.pathname === "/chat",
      );

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      await page
        .getByRole("tab", { name: "Workspace", selected: true })
        .waitFor();
      await page
        .locator('input[type="file"]:not([webkitdirectory])')
        .first()
        .setInputFiles([
          {
            name: "monday-notes.md",
            mimeType: "text/markdown",
            buffer: Buffer.from("# Done\n\nShipped the demo page.\n"),
          },
          {
            name: "tuesday-notes.md",
            mimeType: "text/markdown",
            buffer: Buffer.from("# Done\n\nCalled the printer.\n"),
          },
        ]);
      for (const name of ["monday-notes.md", "tuesday-notes.md"])
        await page.getByRole("checkbox", { name: `Select ${name}` }).click();
      await page.getByRole("button", { name: "Combine into document" }).click();

      const dialog = page.getByRole("dialog", {
        name: "Combine 2 documents",
      });
      await dialog
        .getByRole("button", { name: "Move monday-notes.md down" })
        .click();
      const order = await dialog.getByRole("listitem").allInnerTexts();
      assert.match(order[0], /tuesday-notes\.md/);
      await dialog.getByLabel("File name").fill("Week report");
      await shot(page, size, "1-order");

      await dialog.getByRole("button", { name: "Create document" }).click();
      await page.waitForURL(/\/documents\//);
      const editor = page.getByRole("textbox").last();
      await editor.getByText("Called the printer.").waitFor();
      const text = await editor.innerText();
      const at = [
        "tuesday-notes",
        "Called the printer.",
        "monday-notes",
        "Shipped the demo page.",
      ].map((part) => text.indexOf(part));
      assert.ok(
        at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1])),
        `order ${at}`,
      );
      await shot(page, size, "2-document");

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      for (const name of [
        "monday-notes.md",
        "tuesday-notes.md",
        "Week report.md",
      ])
        await page.getByRole("link", { name }).waitFor();
      // The selection the Document came from is cleared.
      assert.equal(await page.getByText("2 selected").count(), 0);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
