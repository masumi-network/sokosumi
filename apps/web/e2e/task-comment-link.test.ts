import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { type Browser, chromium, type Page } from "playwright";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user drafts a Task for themself, posts six comments so the oldest
// folds away, copies a link to that oldest comment, and opens the link fresh.
// The Task unfolds older comments and lands on the linked one. Drafts and
// comments are free: nothing runs and no credits are spent.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const DECISION = "Decision: the hero uses the blue logo.";
const LATER = [
  "First draft of the copy is in.",
  "Can we cut the FAQ to five questions?",
  "Done, five questions now.",
  "Hero photos go into Files today.",
  "Which headline did we agree on?",
];

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

let browser: Browser;
before(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
after(() => browser?.close());

/** A Draft assigned to the user, so nothing runs and no credits are spent. */
async function draftOwnTask(page: Page, firstName: string) {
  // Its sidebar button is hidden at tablet width; the shortcut is not. Home
  // may still be hydrating, so press again until the dialog opens.
  const dialog = page.getByRole("dialog", { name: "New task" });
  for (
    let attempt = 0;
    attempt < 10 && !(await dialog.isVisible());
    attempt++
  ) {
    await page.keyboard.press("Alt+N");
    await dialog.waitFor({ timeout: 2000 }).catch(() => {});
  }
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type(firstName);
  await page.keyboard.press("Enter");
  await dialog
    .getByRole("combobox", { name: "Status: Draft" })
    .waitFor({ state: "attached" });
  await dialog
    .getByRole("textbox", { name: "Task name" })
    .fill("Spring launch page copy");
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.getByRole("button", { name: "Bring me to the task" }).click();
  await page.waitForURL(/\/tasks\/[^/?]+$/);
}

/** True when the row's box sits inside the viewport, not just rendered. */
function inViewport(page: Page, eventId: string) {
  return page.evaluate((id) => {
    const row = document.querySelector(`[data-message-id="${id}"]`);
    if (!row) return false;
    const box = row.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= window.innerHeight && box.height > 0;
  }, eventId);
}

/** Posts one comment and waits until it is saved and the composer is free. */
async function comment(page: Page, text: string, shown = text) {
  const box = page.getByRole("textbox", { name: "Write a comment..." });
  await box.click();
  await box.pressSequentially(text);
  await page.keyboard.press("Enter");
  await page
    .locator('[data-message-id]:not([data-message-id^="optimistic:"])')
    .filter({ hasText: shown })
    .first()
    .waitFor();
  await page.waitForFunction(
    () =>
      document
        .querySelector('form [contenteditable="true"]')
        ?.textContent?.trim() === "",
  );
}

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a link to a folded comment opens the Task at that comment", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({ viewport });
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: BASE_URL,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      // React reports an update inside the router's insertion effect on the
      // console. Avatar probes 404 by design and are not app errors.
      page.on("console", (message) => {
        if (
          message.type() === "error" &&
          !message.text().startsWith("Failed to load resource")
        ) {
          errors.push(message.text());
        }
      });

      await page.goto(`${BASE_URL}/signup`);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("Linker");
      await page.getByRole("textbox", { name: "Last name" }).fill("E2E");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(`${BASE_URL}/`);

      await draftOwnTask(page, "Linker");
      // Copy the link while the decision is on screen, then bury it.
      await comment(page, DECISION);
      const decisionRow = page
        .locator("[data-message-id]")
        .filter({ hasText: DECISION })
        .filter({ visible: true });
      await decisionRow
        .getByRole("button", { name: "Copy link to comment" })
        .click();
      await page.getByText("Link to comment copied").waitFor();
      const link = await page.evaluate(() => navigator.clipboard.readText());
      const eventId = await decisionRow.getAttribute("data-message-id");
      assert.equal(new URL(link).hash, `#comment-${eventId}`);
      for (const text of LATER) await comment(page, text);

      // Open it fresh: the decision is folded behind Show older comments.
      await page.goto("about:blank");
      await page.goto(link);
      const landed = page.locator('[data-search-landed="true"]');
      await landed.waitFor();
      assert.equal(await landed.getAttribute("data-message-id"), eventId);
      assert.ok(
        await inViewport(page, eventId as string),
        "linked comment in view",
      );
      assert.equal(
        await page.getByRole("button", { name: /older comments/ }).count(),
        0,
        "older comments unfolded",
      );
      await page.screenshot({
        path: `${RESULTS_DIR}task-comment-link-${size}.png`,
      });

      // Same Task, in-app: a link in a new comment to another comment jumps
      // there without reloading the page.
      const photosId = await page
        .locator("[data-message-id]")
        .filter({ hasText: LATER[3] })
        .filter({ visible: true })
        .getAttribute("data-message-id");
      // Origin-relative, so Markdown renders a Next Link and the router's
      // pushState path runs, not a native fragment jump.
      const photosLink = `${new URL(link).pathname}#comment-${photosId}`;
      await page.evaluate(() => {
        (window as unknown as { e2eSameDocument: boolean }).e2eSameDocument =
          true;
      });
      await comment(
        page,
        `See [the photos note](${photosLink})`,
        "See the photos note",
      );
      const photosAnchor = page
        .getByRole("link", { name: "the photos note" })
        .last();
      assert.equal(await photosAnchor.getAttribute("href"), photosLink);
      await photosAnchor.click();
      await page
        .locator(`[data-search-landed="true"][data-message-id="${photosId}"]`)
        .waitFor();
      assert.ok(
        await inViewport(page, photosId as string),
        "second comment in view",
      );
      assert.equal(
        await page.evaluate(
          () =>
            (window as unknown as { e2eSameDocument?: boolean })
              .e2eSameDocument,
        ),
        true,
        "jumped without a reload",
      );

      assert.deepEqual(errors, [], "page and console errors");
      await context.close();
    });
  });
}
