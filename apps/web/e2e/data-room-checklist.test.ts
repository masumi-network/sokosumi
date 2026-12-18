import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

// A new organization makes a data room and fills its checklist: a deck
// uploaded with the room's own Upload ticks Pitch deck by its name, and a file
// uploaded from the Cap table row lands in the room's "Cap table" folder and
// ticks it. Invented PDFs only; each size signs up its own disposable inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

function pdf(text: string): Buffer {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${text}\n%%EOF\n`,
  );
}

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}data-room-checklist-${size}-${step}.png`,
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
    test("a new data room lists what investors ask for and ticks uploads", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);
      await page.goto(`${BASE_URL}/company/data-rooms`);
      await page.getByRole("button", { name: "New data room" }).click();
      await page.getByRole("textbox", { name: "Room name" }).fill("Seed round");
      await page.getByRole("button", { name: "Make data room" }).click();
      await page.waitForURL(/\/company\/data-rooms\/[^/?]+/);

      await page.getByRole("tab", { name: "Contents" }).click();
      const checklist = page.getByRole("region", {
        name: "What investors ask for",
      });
      await checklist.getByText("0 of 6 in the room").waitFor();
      await shot(page, size, "1-empty");

      // The room's own Upload: the deck counts by its name.
      let chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Upload files" }).last().click();
      await (await chooser).setFiles({
        name: "Northwind Pitch Deck.pdf",
        mimeType: "application/pdf",
        buffer: pdf("deck"),
      });
      await checklist.getByText("1 of 6 in the room").waitFor();
      await checklist.getByText("Northwind Pitch Deck.pdf").waitFor();

      // The row's Upload: a name with no keyword counts by its folder.
      chooser = page.waitForEvent("filechooser");
      await checklist.getByRole("button", { name: "Upload Cap table" }).click();
      await (await chooser).setFiles({
        name: "Ownership 2026.pdf",
        mimeType: "application/pdf",
        buffer: pdf("owners"),
      });
      await checklist.getByText("2 of 6 in the room").waitFor();
      await checklist.getByText("Ownership 2026.pdf").waitFor();
      // The file list shows the new folder without a reload.
      await page.getByRole("button", { name: "Move Cap table up" }).waitFor();
      await shot(page, size, "2-two-ticked");

      const box = await checklist.boundingBox();
      assert.ok(
        box && box.x + box.width <= viewport.width,
        "checklist sticks out past the screen",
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
