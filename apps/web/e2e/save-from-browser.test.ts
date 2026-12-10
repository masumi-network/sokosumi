import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, devices, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user opens Tasks › View options › Save from browser and gets the
// Save to Sokosumi bookmark. Run on another site's page, the bookmark opens
// New task in a new tab with that page's title, link and selected text in the
// brief. Nothing is created. Each size signs up its own disposable mail.tm
// inbox; everything it does is free.
//
// Playwright cannot drag to a browser bookmarks bar, so the test reads the
// bookmark's address and runs it on the page, as a click on the bookmark does.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
// An invented page, served by the test, never fetched from the network.
const PAGE_URL = "https://shop.example.test/pricing";

// Phone and tablet send their own user agent: the server picks the Tasks
// layout from it, and a mismatched agent fails hydration.
const PROJECTS = [
  {
    name: "phone",
    width: 375,
    height: 812,
    isMobile: true,
    userAgent: devices["Pixel 7"].userAgent,
  },
  {
    name: "tablet",
    width: 768,
    height: 1024,
    isMobile: true,
    userAgent: devices["Galaxy Tab S4"].userAgent,
  },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}save-from-browser-${size}-${step}.png`,
  });
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page scrolls sideways by ${overflow}px`);
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, isMobile, userAgent, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("the Save to Sokosumi bookmark starts a Task from another page", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        userAgent,
      });
      await context.route(PAGE_URL, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<title>Plans and pricing | Example Shop</title><p id=quote>Annual plans save 20 percent.</p>",
        }),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      // ponytail: app pages on phone and tablet (e.g. /contacts, untouched
      // here) report React #418 on some loads, while they hydrate. That
      // baseline is let through only until each page has loaded; once the
      // feature is in use, every error fails. Drop this when #418 is fixed.
      const loading = new Set<Page>();
      const watch = (tab: Page) => {
        loading.add(tab);
        tab.on("pageerror", (e) => {
          if (!(isMobile && loading.has(tab) && e.message.includes("#418")))
            errors.push(e.message);
        });
      };
      watch(page);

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
      await page.waitForURL(`${BASE_URL}/chat`);

      await page.goto(`${BASE_URL}/tasks`);
      const viewOptions = page.getByRole("button", { name: "View options" });
      await viewOptions.waitFor();
      await viewOptions.click();
      const menuItem = page.getByRole("button", { name: "Save from browser…" });
      await menuItem.waitFor();
      // The menu opened, so the page has hydrated.
      loading.delete(page);
      await menuItem.click();
      const dialog = page.getByRole("dialog", {
        name: "Start a task from any web page",
      });
      const bookmark = dialog.getByRole("link", { name: "Save to Sokosumi" });
      await bookmark.waitFor();
      await noSidewaysScroll(page);
      await shot(page, size, "1-dialog");

      const href = (await bookmark.getAttribute("href")) ?? "";
      assert.ok(href?.startsWith("javascript:"), `bookmark is ${href}`);
      assert.equal(await bookmark.getAttribute("draggable"), "true");
      await dialog.getByRole("button", { name: "Done" }).click();

      // On another site, select a sentence and use the bookmark.
      const site = await context.newPage();
      await site.goto(PAGE_URL);
      await site.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(document.getElementById("quote") as Node);
        getSelection()?.addRange(range);
      });
      // Nothing of the page may leave the browser before Create: no tag
      // suggestion request, no similar-task search in Core, and no request
      // to Sokosumi naming the page in any case or form. Listening on the
      // context catches the new tab from its first request.
      const leaked: string[] = [];
      context.on("request", (request) => {
        const url = new URL(request.url());
        if (url.hostname === new URL(PAGE_URL).hostname) return;
        let sent = `${request.url()} ${request.postData() ?? ""}`;
        try {
          sent = decodeURIComponent(sent);
        } catch {}
        if (
          url.pathname === "/api/tasks/tag-suggestions" ||
          (url.pathname.endsWith("/v1/tasks") && url.searchParams.has("q")) ||
          /annual plans|example shop|shop\.example\.test/i.test(sent)
        )
          leaked.push(`${request.method()} ${request.url()}`);
      });
      const [opened] = await Promise.all([
        context.waitForEvent("page"),
        site.evaluate(href.slice("javascript:".length)),
      ]);
      watch(opened);
      const newTask = opened.getByRole("dialog", { name: "New task" });
      await newTask.waitFor();
      // The page's text came in the fragment, which never reaches a server,
      // and the address drops it once New task has it.
      assert.equal(new URL(opened.url()).search, "");
      assert.equal(new URL(opened.url()).hash, "");
      const details = newTask.getByRole("textbox", { name: "Details" });
      await details.getByText("Plans and pricing | Example Shop").waitFor();
      // The dialog is drawn in the browser, so the tab has hydrated.
      loading.delete(opened);
      const brief = await details.innerText();
      assert.match(brief, /shop\.example\.test\/pricing/);
      assert.match(brief, /Annual plans save 20 percent\./);
      await noSidewaysScroll(opened);
      await shot(opened, size, "2-new-task");
      // Tag suggestions and similar-task search would have fired by now.
      await opened.waitForTimeout(3_000);
      assert.deepEqual(leaked, []);

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
