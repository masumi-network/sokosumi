import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { openHome, signUpWithSokoBot } from "./sign-up-with-soko-bot.ts";

// A new user with a Soko Bot opens a Table, a Document and an image in
// Files; Home then lists all three under "Pick up where you left off",
// newest first, and a row opens its item again. Before anything is opened
// the list is not there. Each size signs up a new throwaway user; nothing is
// paid for or connected.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const HEADING = "Pick up where you left off";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

// A 2x2 PNG, enough for Files to show it in its image preview.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4H/gfiBggFABAsgk9MxG6KgAAAABJRU5ErkJggg==",
  "base64",
);

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  browser = await chromium.launch();
});
afterAll(() => browser.close());

function continueList(page: Page) {
  // Next keeps visited pages hidden in the DOM; read the one on screen.
  return page.getByRole("region", { name: HEADING }).filter({ visible: true });
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    test("Home lists the Table, Document and file the reader opened", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(60_000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));

        await signUpWithSokoBot(page, BASE_URL, {
          bot: "Pip",
          lastName: `continue ${name}`,
        });
        await openHome(page, name === "phone");
        await page
          .getByRole("heading", { name: "Needs you" })
          .filter({ visible: true })
          .waitFor();
        assert.equal(await continueList(page).count(), 0);

        await page.goto(`${BASE_URL}/tables`);
        await page.getByRole("button", { name: "New table" }).click();
        const newTable = page.getByRole("dialog", { name: "New table" });
        await newTable
          .getByRole("textbox", { name: "Title" })
          .fill("Spring leads");
        await newTable.getByRole("button", { name: "Create table" }).click();
        await page.waitForURL(/\/tables\/[^/?]+/);
        await page.getByRole("grid", { name: "Spring leads" }).waitFor();

        await page.goto(`${BASE_URL}/drive?view=workspace`);
        await page
          .getByRole("tab", { name: "Workspace", selected: true })
          .waitFor();
        // Phones keep New document in the More actions menu. It opens the
        // Document it makes.
        const newDocument = page.getByRole("button", { name: "New document" });
        const mobileActions = page.getByTestId("files-mobile-actions");
        await newDocument
          .or(mobileActions)
          .filter({ visible: true })
          .first()
          .waitFor();
        if (await newDocument.isVisible()) {
          await newDocument.click();
        } else {
          await mobileActions.click();
          await page.getByRole("menuitem", { name: "New document" }).click();
        }
        await page.waitForURL(/\/documents\//);
        await page.getByRole("textbox", { name: "Document title" }).waitFor();

        await page.goto(`${BASE_URL}/drive?view=workspace`);
        await page
          .getByRole("tab", { name: "Workspace", selected: true })
          .waitFor();
        // Phones upload from the floating button, desktops from a menu. The
        // tablet Workspace header has no upload control (drag and drop only),
        // so there the spec uses the page's file input.
        const file = {
          name: "spring-banner.png",
          mimeType: "image/png",
          buffer: PNG,
        };
        const uploadFab = page.getByRole("button", { name: "Upload file" });
        const uploadMenu = page
          .getByRole("button", { name: "Upload", exact: true })
          .filter({ visible: true });
        await newDocument
          .or(mobileActions)
          .filter({ visible: true })
          .first()
          .waitFor();
        if (await uploadFab.isVisible()) {
          const chooser = page.waitForEvent("filechooser");
          await uploadFab.click();
          await (await chooser).setFiles(file);
        } else if ((await uploadMenu.count()) > 0) {
          const chooser = page.waitForEvent("filechooser");
          await uploadMenu.first().click();
          await page.getByRole("menuitem", { name: "Files" }).click();
          await (await chooser).setFiles(file);
        } else {
          await page
            .locator('input[type="file"]:not([webkitdirectory])')
            .first()
            .setInputFiles(file);
        }
        await page.getByRole("link", { name: "spring-banner.png" }).click();
        await page.getByRole("dialog", { name: "Image" }).waitFor();
        await page.keyboard.press("Escape");

        // Home's sidebar link lives under Chats, not under Records.
        await page.goto(`${BASE_URL}/chat`);
        const list = continueList(page);
        await list.waitFor();
        const links = list.getByRole("link");
        assert.deepEqual(
          (await links.allTextContents()).map((text) =>
            ["spring-banner.png", "Untitled.md", "Spring leads"].find((item) =>
              text.includes(item),
            ),
          ),
          ["spring-banner.png", "Untitled.md", "Spring leads"],
        );
        await page.screenshot({
          path: `${RESULTS_DIR}home-continue-${name}.png`,
        });

        await links.filter({ hasText: "Spring leads" }).click();
        await page.waitForURL(/\/tables\/[^/?]+/);
        await page.getByRole("grid", { name: "Spring leads" }).waitFor();

        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }, 300_000);
  });
}
