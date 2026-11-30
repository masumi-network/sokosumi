import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user turns a WhatsApp chat export already in Files into a Table:
// upload an invented Android export (a notice, a multi-line message), open it,
// Open as table, check the mapping, create, and find one row per message in
// the Table. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const CHAT = [
  "28/11/2026, 08:58 - Messages and calls are end-to-end encrypted.",
  "28/11/2026, 09:06 - Mara Lind: Flour order is in",
  "40 kg rye, 25 kg spelt",
  "28/11/2026, 13:40 - Tobi Renn: Thanks, I'll pick it up",
].join("\n");
const FILE = "WhatsApp Chat with Bakery crew.txt";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}whatsapp-to-table-${size}-${step}.png`,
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
    test("a new user opens a WhatsApp chat export from Files as a table", async () => {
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
          name: FILE,
          mimeType: "text/plain",
          buffer: Buffer.from(CHAT),
        });
      await page.getByRole("link", { name: FILE }).click();
      const viewer = page.getByTestId("document-viewer");
      await shot(page, size, "1-viewer");

      await viewer.getByRole("button", { name: "Open as table" }).click();
      const create = page.getByRole("dialog", { name: "New table" });
      await create.getByText("2 rows", { exact: false }).waitFor();
      assert.equal(
        await create.getByLabel("Title").inputValue(),
        "WhatsApp Chat with Bakery crew",
      );
      assert.deepEqual(
        await create
          .getByRole("textbox", { name: "Column name" })
          .evaluateAll((inputs) =>
            inputs.map((input) => (input as HTMLInputElement).value),
          ),
        ["Date", "Time", "Sender", "Message"],
      );
      await shot(page, size, "2-mapping");

      await create.getByRole("button", { name: "Create table" }).click();
      await page.waitForURL(/\/drive\/tables\//);
      const grid = page.getByRole("grid");
      await grid.getByText("Tobi Renn").waitFor();
      await grid.getByText("13:40").waitFor();
      await shot(page, size, "3-table");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
