import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user uploads invented meeting notes to Files, opens them as a
// Document and turns two of the three open to-dos into Draft Tasks. Each line
// then links its Task, the button counts only the to-do left, and the Tasks
// are on the board. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const NOTES = [
  "# Kickoff",
  "",
  "- [ ] Send the deck to the bakery",
  "- [x] Book the room",
  "- [ ] Draft the spring budget",
  "- [ ] Ask about delivery days",
].join("\n");

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}document-make-tasks-${size}-${step}.png`,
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
    test("a new user turns a Document's to-dos into Draft Tasks", async () => {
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
          name: "kickoff.md",
          mimeType: "text/markdown",
          buffer: Buffer.from(NOTES),
        });
      await page.getByRole("link", { name: "kickoff.md" }).click();
      await page.waitForURL(/\/documents\//);

      await page.getByRole("button", { name: "Make 3 Tasks" }).click();
      const dialog = page.getByRole("dialog", {
        name: "Make Tasks from this document",
      });
      await shot(page, size, "1-dialog");
      await dialog
        .getByRole("checkbox", { name: "Ask about delivery days" })
        .click();
      await dialog
        .getByRole("button", { name: "Create 2 Draft Tasks" })
        .click();
      // Leave at once through the toast: the links must already be kept.
      await page.getByRole("button", { name: "Open tasks" }).click();
      await page.waitForURL(`${BASE_URL}/tasks`);
      await page.getByText("Send the deck to the bakery").first().waitFor();
      await page.getByText("Draft the spring budget").first().waitFor();
      assert.equal(
        await page.getByText("Ask about delivery days").count(),
        0,
        "the unticked to-do made no Task",
      );

      // After a reload the document still links both Tasks, and only the
      // unticked to-do is left to convert.
      await page.goBack();
      await page.waitForURL(/\/documents\//);
      await page.reload();
      await page.getByRole("button", { name: "Make 1 Task" }).waitFor();
      await shot(page, size, "2-linked");
      await page.getByRole("button", { name: "Source" }).click();
      const source = await page.locator(".cm-content").innerText();
      const links = [...source.matchAll(/\]\((\/tasks\/[^)]+)\)/g)].map(
        (m) => m[1],
      );
      assert.equal(links.length, 2, `two Task links in:\n${source}`);
      assert.match(
        source,
        /Send the deck to the bakery\s\[[^\]]+\]\(\/tasks\//,
      );

      // The first link opens the matching Draft Task, which links back.
      await page.goto(`${BASE_URL}${links[0]}`);
      await page
        .getByRole("heading", { name: "Send the deck to the bakery" })
        .waitFor();
      await page.getByRole("link", { name: "kickoff" }).waitFor();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
