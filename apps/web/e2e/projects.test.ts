import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp, waitForSetup } from "./sign-up.ts";

// A new user's first Project, end to end: create it, upload a long DESIGN.md,
// edit it with the toolbar and Save in view and the editor named (and, on a
// phone held sideways, still reachable and editable), then open
// Close from the project menu and keep the project open, with no menu left
// behind. Then hide it, follow a filter from Open to its Hidden match, show
// it and close it: its card says Closing and what is left. Each size signs
// up its own disposable mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PROJECT = "E2E bakery launch";
// Long enough that an unbounded editor runs past the screen at every size.
const DESIGN_MD = `# Bakery\n\n${Array.from(
  { length: 120 },
  (_, i) => `- Rule ${i + 1}: warm photos, plain words.`,
).join("\n")}\n`;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({ path: `${RESULTS_DIR}projects-${size}-${step}.png` });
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
    test("a new user creates a project, edits its DESIGN.md and keeps it open", async () => {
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
      await openSignUp(page, BASE_URL);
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
      await waitForSetup(page, BASE_URL);

      await page.goto(`${BASE_URL}/projects`);
      // The empty list renders once the projects have loaded; its create
      // buttons are live by then.
      await page.getByRole("heading", { name: "No projects yet" }).waitFor();
      await page
        .getByRole("button", { name: /^(New project|Create project)$/ })
        .filter({ visible: true })
        .first()
        .click();
      const wizard = page.getByRole("dialog", { name: "New project" });
      await wizard.getByLabel("Project name").fill(PROJECT);
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Create project" }).click();
      await page.waitForURL(/\/projects\/[^/?]+$/);
      await page.getByRole("heading", { level: 1, name: PROJECT }).waitFor();

      await page.getByRole("button", { name: "Upload" }).click();
      await page.locator('input[type="file"]').setInputFiles({
        name: "DESIGN.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(DESIGN_MD),
      });
      await page.getByText("Ready").waitFor();
      // A new DESIGN.md remounts the brand card and refreshes the page, which
      // can close a menu opened during it: open it again until Edit holds.
      for (let attempt = 1; ; attempt++) {
        await page.getByRole("button", { name: "Brand actions" }).click();
        try {
          await page
            .getByRole("menuitem", { name: "Edit" })
            .click({ timeout: 5_000 });
          break;
        } catch (error) {
          if (attempt === 3) throw error;
          await page.keyboard.press("Escape");
        }
      }
      await page.waitForURL(/\/design-md\/edit$/);
      const editor = page
        .getByRole("textbox", { name: "Edit DESIGN.md" })
        .filter({ visible: true });
      await editor.waitFor();
      const save = page.getByRole("button", { name: "Save" });
      const editorBox = await editor.boundingBox();
      const saveBox = await save.boundingBox();
      assert.ok(editorBox && saveBox, "editor and Save are on screen");
      // The editor scrolls inside itself: it ends above the Save bar and the
      // Save bar stays on the screen.
      assert.ok(
        editorBox.y + editorBox.height <= saveBox.y,
        `editor ends at ${editorBox.y + editorBox.height}, Save starts at ${saveBox.y}`,
      );
      assert.ok(saveBox.y + saveBox.height <= viewport.height);
      await shot(page, size, "design-md-edit");

      if (size === "phone") {
        // A phone held sideways: too short for the editor to fit, so the page
        // scrolls to it, and it still takes text.
        await page.setViewportSize({ width: 568, height: 320 });
        await editor.scrollIntoViewIfNeeded();
        const short = await editor.boundingBox();
        assert.ok(short, "editor is on screen sideways");
        assert.ok(
          short.height >= 96,
          `editor is ${short.height}px tall sideways`,
        );
        assert.ok(short.y >= 0 && short.y < 320, `editor starts at ${short.y}`);
        await editor.click();
        await page.keyboard.type("Sideways note.");
        await page.getByRole("button", { name: "Save" }).waitFor();
        assert.equal(
          await page.getByRole("button", { name: "Save" }).isEnabled(),
          true,
          "typing sideways makes Save available",
        );
        await shot(page, size, "design-md-edit-landscape");
        await page.getByRole("button", { name: "Cancel" }).click();
        await page.getByRole("button", { name: "Discard changes" }).click();
        await page.waitForURL(/\/design-md$/);
        await page.setViewportSize(viewport);
      } else {
        await page.getByRole("button", { name: "Cancel" }).click();
        await page.waitForURL(/\/design-md$/);
      }

      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Close" }).click();
      const confirm = page.getByRole("alertdialog", { name: "Close project?" });
      await confirm.waitFor();
      assert.equal(await page.getByRole("menu").count(), 0);
      await confirm.getByRole("button", { name: "Keep project open" }).click();
      await confirm.waitFor({ state: "detached" });
      assert.equal(await page.getByRole("menu").count(), 0);
      await shot(page, size, "kept-open");

      // Hidden, the project leaves Open; a filter in Open points to Hidden and
      // opens it with the filter kept.
      await page.goto(`${BASE_URL}/projects`);
      const card = page.getByRole("article").filter({ hasText: PROJECT });
      await card.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Hide" }).click();
      await card.waitFor({ state: "detached" });
      await page.getByLabel("Filter projects").fill("bakery");
      await page
        .getByRole("heading", { name: 'No open projects match "bakery".' })
        .waitFor();
      await shot(page, size, "filter-elsewhere");
      await page.getByRole("link", { name: "Show hidden projects" }).click();
      await page.waitForURL(/\/projects\?state=hidden&q=bakery$/);
      await card.waitFor();
      assert.equal(
        await page.getByLabel("Filter projects").inputValue(),
        "bakery",
      );
      await shot(page, size, "filter-hidden");

      // Shown again and closed, the card stays in Open marked Closing until
      // the close finishes, saying what is left.
      await card.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Show" }).click();
      await card.waitFor({ state: "detached" });
      // In the app, not a reload: a reload would cancel the Show in flight.
      await page.getByRole("radio", { name: "Open" }).click();
      await page.getByRole("button", { name: "Clear filter" }).click();
      await card.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Close" }).click();
      await page
        .getByRole("alertdialog", { name: "Close project?" })
        .getByRole("button", { name: "Close project" })
        .click();
      await card.getByText("Closing", { exact: true }).waitFor();
      await card.getByText("Finishing up, then moves to Closed").waitFor();
      await shot(page, size, "closing-card");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "no sideways page scroll");
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
