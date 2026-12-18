import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * A new owner adds a teammate without an account, then records one company
 * closure for Everyone on Company > Holidays. Both get a row, the toast counts
 * them, and Undo removes exactly those rows. Free only.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

/** `YYYY-MM-DD`, `days` from today in UTC. */
function day(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}company-closure-leave-${size}-${step}.png`,
  });
}

async function assertNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page is ${overflow}px wider than the screen`);
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("records a closure for everyone and undoes it", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);

      await page.goto(`${BASE_URL}/company/team`);
      await page
        .getByRole("button", { name: "Add someone without an account" })
        .click();
      const add = page.getByRole("dialog", {
        name: "Add someone without an account",
      });
      await add.getByRole("textbox", { name: "Name" }).fill("Ben Baker");
      await add.getByRole("button", { name: "Add" }).click();
      await add.waitFor({ state: "hidden" });

      await page.goto(`${BASE_URL}/company/holidays`);
      await page.getByRole("button", { name: "Record days away" }).click();
      const record = page.getByRole("dialog", { name: "Record days away" });
      await record.getByRole("combobox", { name: "Person" }).click();
      await page.getByRole("option", { name: "Everyone (2)" }).click();
      await record.getByText(/^One record per person/).waitFor();
      await record.getByLabel("From").fill(day(10));
      await record.getByLabel("To").fill(day(14));
      await record.getByRole("combobox", { name: "Kind" }).click();
      await page.getByRole("option", { name: "Other" }).click();
      await record.getByLabel("Note").fill("Company closure");
      await assertNoOverflow(page);
      await shot(page, name, "dialog");
      await record.getByRole("button", { name: "Add" }).click();

      await page.getByText("Recorded for 2 people.").waitFor();
      const removes = page.getByRole("button", { name: "Remove" });
      await removes.nth(1).waitFor();
      assert.equal(await removes.count(), 2);
      await assertNoOverflow(page);
      await shot(page, name, "recorded");

      await page.getByRole("button", { name: "Undo" }).click();
      await page.getByText("No days away yet").waitFor();
      await shot(page, name, "undone");

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
