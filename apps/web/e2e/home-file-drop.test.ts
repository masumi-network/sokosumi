import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user, straight after sign-up, brings an invented CSV in from Home:
// it is saved in Files, the card offers Open as table, and the import opens
// with its rows. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CSV = ["Shop,Orders", "Corner Bakery,12", "Harbour Deli,7"].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}home-file-drop-${size}-${step}.png`,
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
    test("a new user brings a CSV in from Home and opens it as a table", async () => {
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

      // Next keeps visited pages hidden in the DOM; use the one on screen.
      const card = page.getByTestId("home-file-drop").filter({ visible: true });
      await card.getByRole("heading", { name: "Bring a file" }).waitFor();
      await shot(page, size, "1-home");

      const chooser = page.waitForEvent("filechooser");
      await card.getByRole("button", { name: "Choose a file" }).click();
      await (await chooser).setFiles({
        name: "shops.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(CSV),
      });
      const saved = card.getByTestId("home-file-saved");
      await saved.getByText("Saved in Files").waitFor();
      // Choose a file is gone; keyboard focus moves to the saved file.
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute("data-testid") ===
          "home-file-saved",
      );
      await shot(page, size, "2-saved");

      await saved.getByRole("button", { name: "Open as table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByRole("cell", { name: "Harbour Deli" }).waitFor();
      assert.equal(await create.getByLabel("Title").inputValue(), "shops");
      await shot(page, size, "3-table");
      await page.keyboard.press("Escape");
      await create.waitFor({ state: "hidden" });

      await saved.getByRole("button", { name: "Bring another file" }).click();
      await page.waitForFunction(() =>
        document.activeElement?.textContent?.includes("Choose a file"),
      );

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
