import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import JSZip from "jszip";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user brings an invented ChatGPT data export into Files: picks the
// zip, unticks one chat, imports the other, and reads it as a Document in the
// ChatGPT folder. Each size signs up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

function chat(id: string, title: string, createTime: number, turns: string[]) {
  const mapping: Record<string, unknown> = {};
  turns.forEach((text, index) => {
    mapping[`${id}-${index}`] = {
      parent: index === 0 ? null : `${id}-${index - 1}`,
      message: {
        author: { role: index % 2 === 0 ? "user" : "assistant" },
        content: { content_type: "text", parts: [text] },
      },
    };
  });
  return {
    id,
    title,
    create_time: createTime,
    current_node: `${id}-${turns.length - 1}`,
    mapping,
  };
}

async function exportZip() {
  const zip = new JSZip();
  zip.file(
    "conversations.json",
    JSON.stringify([
      chat("a", "Bakery launch plan", 1_764_590_400, [
        "Plan a launch week for our corner bakery.",
        "Day 1: free tasting. Day 3: loyalty cards. Day 7: thank-you post.",
      ]),
      chat("b", "Holiday opening hours", 1_764_633_600, [
        "Write our holiday opening hours notice.",
        "We're open 8–14 on Dec 24 and closed Dec 25–26.",
      ]),
    ]),
  );
  zip.file("chat.html", "<html></html>");
  return zip.generateAsync({ type: "nodebuffer" });
}

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}chatgpt-import-${size}-${step}.png`,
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
    test("a new user imports a ChatGPT chat as a Document", async () => {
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
      const more = page.getByTestId("files-mobile-actions");
      if (await more.isVisible()) await more.click();
      else await page.getByRole("button", { name: "Upload" }).click();
      await page.getByRole("menuitem", { name: "ChatGPT export" }).click();

      const dialog = page.getByRole("dialog", {
        name: "Bring your ChatGPT chats",
      });
      await dialog.getByTestId("chatgpt-import-input").setInputFiles({
        name: "chatgpt-export.zip",
        mimeType: "application/zip",
        buffer: await exportZip(),
      });
      await dialog.getByText("Found 2 chats").waitFor();
      await shot(page, size, "1-chats");

      await dialog
        .getByRole("checkbox", { name: /Holiday opening hours/ })
        .click();
      await dialog.getByRole("button", { name: "Import 1 chat" }).click();
      await dialog.waitFor({ state: "hidden" });

      const doc = page.getByRole("link", {
        // Day and time follow the runner's zone; the title is what matters.
        name: /^2025-12-0[12] \d\d\.\d\d Bakery launch plan\.md$/,
      });
      await doc.waitFor();
      assert.equal(
        await page.getByRole("link", { name: /Holiday opening hours/ }).count(),
        0,
        "the unticked chat stays out",
      );
      await shot(page, size, "2-folder");

      await doc.click();
      await page.getByText("Day 3: loyalty cards").first().waitFor();
      await shot(page, size, "3-document");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
