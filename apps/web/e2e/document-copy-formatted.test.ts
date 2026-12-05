import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user writes a Document in Files and picks More › Copy with formatting.
// The clipboard holds the rendered HTML (heading, bold, list, link) and the
// Markdown as plain text, both without the file's front matter. Free only.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const BODY = `## What ships on 1 March

The new **booking page** goes live for all customers.

- Online booking in three steps
- Reminders by text message

Questions? See [our help pages](https://example.com/help).
`;
const MARKDOWN = `---\nowner: launch team\n---\n\n${BODY}`;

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
    test("Copy with formatting puts the Document on the clipboard as rich text", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({ viewport });
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: BASE_URL,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await page.goto(`${BASE_URL}/signup`);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("Writer");
      await page.getByRole("textbox", { name: "Last name" }).fill("E2E");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      // Home, which a phone can redirect on to /chat before "/" finishes loading.
      await page.waitForURL(/\/(chat)?$/);

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      await page
        .getByRole("tab", { name: "Workspace", selected: true })
        .waitFor();
      // Narrow screens keep New document in the toolbar's More actions menu.
      const button = page.getByRole("button", { name: "New document" });
      if (await button.isVisible()) await button.click();
      else {
        await page.getByTestId("files-mobile-actions").click();
        await page.getByRole("menuitem", { name: "New document" }).click();
      }
      await page.waitForURL(/\/documents\/[^/?]+$/);

      // Source view takes the Markdown as typed, without list continuation.
      await page
        .getByRole("button", { name: "Source", exact: true })
        .filter({ visible: true })
        .click();
      await page
        .getByRole("textbox", { name: "Document", exact: true })
        .click();
      await page.keyboard.insertText(MARKDOWN);
      await page.getByRole("status").getByText("Saved").waitFor();

      await page.getByRole("button", { name: "More" }).click();
      await page
        .getByRole("menuitem", { name: "Copy with formatting" })
        .click();
      await page.getByText("Copied with formatting").waitFor();
      await page.screenshot({
        path: `${RESULTS_DIR}document-copy-formatted-${size}.png`,
      });

      const clipboard = await page.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        const text = async (type: string) => (await item.getType(type)).text();
        return {
          html: await text("text/html"),
          plain: await text("text/plain"),
        };
      });
      assert.match(clipboard.html, /<h2>What ships on 1 March<\/h2>/);
      assert.match(clipboard.html, /<strong>booking page<\/strong>/);
      assert.match(clipboard.html, /<ul>[\s\S]*<li>Online booking/);
      assert.match(
        clipboard.html,
        /<a href="https:\/\/example\.com\/help">our help pages<\/a>/,
      );
      assert.doesNotMatch(clipboard.html, /owner: launch team/);
      assert.equal(clipboard.plain.trim(), BODY.trim());

      assert.deepEqual(errors, [], "page errors");
      await context.close();
    });
  });
}
