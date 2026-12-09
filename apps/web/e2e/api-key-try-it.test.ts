import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user creates an API key and uses Try it: the commands never hold the
// key, and Test key says who the key acts as. Free only. The key stays in the
// page, is never logged, and no screenshot is taken while the dialog shows it.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const KEY_NAME = "E2E try it";

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser?.close());

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("Try it shows safe commands and Test key names the account", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await page.goto(`${BASE_URL}/signup`);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page.getByRole("textbox", { name: "Last name" }).fill("Keys");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      // Sign-up lands on /chat (Home).
      await page.waitForURL(/\/chat$/);

      if (size === "phone") {
        await page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: "You" })
          .click();
        await page.getByRole("link", { name: "Developer" }).click();
        await page
          .getByRole("navigation", { name: "Developer" })
          .getByRole("link", { name: "API keys" })
          .click();
      } else {
        await page.goto(`${BASE_URL}/developer/api-keys`);
      }

      // The list re-renders once it loads; opening Create before that loses the dialog.
      await page
        .getByText("Create your first API key to get started.")
        .filter({ visible: true })
        .waitFor();
      await page.getByRole("button", { name: "Create" }).click();
      const form = page.getByRole("dialog", { name: "Create new API key" });
      await form.getByRole("textbox", { name: "Name" }).fill(KEY_NAME);
      await form.getByRole("button", { name: "Create API key" }).click();

      const created = page.getByRole("dialog", { name: "New API key created" });
      const tryIt = created.getByRole("region", { name: "Try it" });
      await tryIt.waitFor();
      const key = (
        await created
          .getByRole("button")
          .filter({ hasNotText: /^(Done|Close)$/ })
          .first()
          .innerText()
      ).trim();
      const commands = await tryIt.locator("code").allInnerTexts();
      assert.equal(commands.length, 3, "three commands");
      assert.ok(
        commands.every((command) => !command.includes(key)),
        "a command holds the key",
      );
      assert.match(commands.join("\n"), /Bearer \$SOKOSUMI_API_KEY/);

      await tryIt.getByRole("button", { name: "Test key" }).click();
      const status = tryIt.getByRole("status");
      await status
        .getByText("Works. This key acts as E2E Keys.", { exact: false })
        .waitFor();
      await status.getByText(mailbox.address, { exact: true }).waitFor();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1,
        ),
        false,
        "the page scrolls sideways",
      );

      await created.getByRole("button", { name: "Done" }).click();
      await page
        .getByText(KEY_NAME, { exact: true })
        .filter({ visible: true })
        .waitFor();
      await page.screenshot({
        path: `${RESULTS_DIR}api-key-try-it-${size}.png`,
      });

      assert.deepEqual(errors, [], "page errors");
      await context.close();
    });
  });
}
