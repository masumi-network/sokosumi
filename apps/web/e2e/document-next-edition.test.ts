import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user keeps a dated standup Document in Files and starts next week's
// from it: the copy is dated today, keeps the open to-do and leaves the ticked
// one behind. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const STANDUP = [
  "## Done",
  "",
  "- [x] Send the pitch deck",
  "",
  "## Next",
  "",
  "- [ ] Book the venue",
  "",
  "Notes stay with every edition.",
  "",
].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}next-edition-${size}-${step}.png`,
  });
}

function today() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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
    test("a new user starts the next edition of a standup Document", async () => {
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
      // Setup ends on Home, which lives at /chat.
      await page.waitForURL((url) => ["/", "/chat"].includes(url.pathname));

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      await page
        .getByRole("tab", { name: "Workspace", selected: true })
        .waitFor();
      await page
        .locator('input[type="file"]:not([webkitdirectory])')
        .first()
        .setInputFiles({
          name: "Standup_2026-11-27.md",
          mimeType: "text/markdown",
          buffer: Buffer.from(STANDUP),
        });
      await page.getByRole("link", { name: "Standup_2026-11-27.md" }).click();
      await page.waitForURL(/\/documents\//);
      const first = page.url();
      await page.getByText("Send the pitch deck").first().waitFor();
      await shot(page, size, "1-document");

      await page.getByRole("button", { name: "More" }).click();
      await page.getByRole("menuitem", { name: /^Start next edition/ }).click();
      await page.waitForURL(
        (url) => url.href !== first && /\/documents\//.test(url.href),
      );
      const title = page.getByRole("textbox", { name: "Document title" });
      await page.waitForFunction(
        (want) =>
          (
            document.querySelector(
              'input[aria-label="Document title"]',
            ) as HTMLInputElement | null
          )?.value === want,
        `Standup_${today()}`,
      );
      assert.equal(await title.inputValue(), `Standup_${today()}`);
      await page.getByText("Book the venue").first().waitFor();
      await page.getByText("Notes stay with every edition.").first().waitFor();
      assert.equal(await page.getByText("Send the pitch deck").count(), 0);
      await shot(page, size, "2-next-edition");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
