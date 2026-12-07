import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user's first ad brief in Content Studio: reach it through the sidebar
// (opened from the header on a phone), create a project from "Start from a
// website", add a product and use it in the brief, then pick a starting point.
// The brief must name the product rather than ask for "[product]", and a
// Generate that is refused for the slots still left keeps "Undo template".
// Generating costs credits, so the spec only presses Generate while a slot is
// unfilled, which the studio refuses before any request. If that guard ever
// regresses, the generation request is aborted in the browser and counted, so
// the spec fails without spending. Each size signs up its own disposable
// mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const PRODUCT = "E2E Cold Brew Can";

const SIZES = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

/**
 * Aborts and counts every request that would start a paid generation: the
 * studio's `startImageGeneration` Server Action (a POST carrying a brief and
 * its settings) or a direct Core job create.
 */
async function blockGenerations(page: Page) {
  const attempts: string[] = [];
  await page.route("**/*", (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const body = request.postData() ?? "";
    const action =
      request.headers()["next-action"] !== undefined &&
      body.includes('"prompt"') &&
      body.includes('"settings"');
    const coreJob = /\/image-studio\/.*jobs/.test(request.url());
    if (!action && !coreJob) return route.fallback();
    attempts.push(request.url());
    return route.abort();
  });
  return attempts;
}

async function openContentStudio(page: Page) {
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  const marketing = page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Marketing" });
  await showSidebar.or(marketing).first().waitFor();
  if (await showSidebar.isVisible()) await showSidebar.click();
  await marketing.click();
  await page.getByRole("link", { name: "Content Studio", exact: true }).click();
  await page.waitForURL(/\/studio$/);
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, ...viewport } of SIZES) {
  describe(size, () => {
    test("a new user's product reaches the starting-point brief", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({
        viewport,
        isMobile: size !== "desktop",
        hasTouch: size !== "desktop",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const generations = await blockGenerations(page);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const shot = (step: string) =>
        page.screenshot({
          path: `${RESULTS_DIR}content-studio-${size}-${step}.png`,
        });

      await page.goto(`${BASE_URL}/signup`);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page.getByRole("textbox", { name: "Last name" }).fill("Tester");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      // Home is /chat; "Later" lands there.
      await page.waitForURL(/\/chat$/);

      await openContentStudio(page);
      await page.getByRole("button", { name: "Start from a website" }).click();
      const wizard = page.getByRole("dialog", { name: "New project" });
      await wizard.getByLabel("Project name").fill("E2E cold brew launch");
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Continue" }).click();
      await wizard.getByRole("button", { name: "Create project" }).click();
      await page.waitForURL(/\/studio\?projectId=/);
      if (await wizard.isVisible())
        await wizard.getByRole("button", { name: "Close" }).click();
      await shot("1-project");

      await page.getByRole("button", { name: "Products" }).click();
      const products = page.getByRole("dialog", { name: "Products" });
      await products.getByRole("button", { name: "Add product" }).click();
      await products.getByLabel("Product name").fill(PRODUCT);
      await products.getByRole("button", { name: "Save products" }).click();
      await page.getByText("Products saved.").waitFor();
      await products.getByRole("button", { name: "Use in brief" }).click();
      await products.waitFor({ state: "hidden" });

      await page.getByRole("button", { name: "Choose what to make" }).click();
      await page
        .getByRole("dialog", { name: "What do you want to make first?" })
        .getByRole("button", { name: "Product imagery / e-commerce" })
        .click();
      const brief = page.getByRole("textbox", {
        name: "Describe the ad you want to create…",
      });
      const value = await brief.inputValue();
      assert.ok(value.includes(`hero image for ${PRODUCT}.`), value);
      assert.ok(!value.includes("[product]"), value);
      await shot("2-brief");

      await page.getByRole("button", { name: "Generate" }).click();
      await page.getByText(/^Fill in \[approved headline\]/).waitFor();
      await page.getByRole("button", { name: "Undo template" }).waitFor();
      await shot("3-refused");
      assert.deepEqual(generations, [], "a refused brief sent a generation");

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `page is ${overflow}px wider than the screen`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
