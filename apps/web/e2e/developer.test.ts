import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Locator } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";

// A new user creates an API key and sees it, with its actions, at every size. On a
// phone they reach Developer from the You tab, and the header Back returns to
// the Developer menu, not to Chats. Wider screens switch section from the
// Developer row. Then they create an OAuth client and read its card.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const KEY_NAME = "E2E recipe sync";
// Long enough that a cramped card would cut it off.
const CLIENT_NAME = "E2E recipe app for the weekend meal planning team";
const REDIRECT_URI = "https://recipes.example.com/callback";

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
afterAll(() => browser.close());

for (const { name: size, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a new user creates an API key and sees it in the list", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const shot = (step: string) =>
        page.screenshot({
          path: `${RESULTS_DIR}developer-${size}-${step}.png`,
        });

      await page.goto(`${BASE_URL}/signup`);
      await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByRole("textbox", { name: "First name" }).fill("E2E");
      await page.getByRole("textbox", { name: "Last name" }).fill("Developer");
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await page.waitForURL(`${BASE_URL}/`);

      if (size === "phone") {
        await page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: "You" })
          .click();
        await page.getByRole("link", { name: "Developer" }).click();
        await page
          .getByRole("navigation", { name: "Developer" })
          .getByRole("link", { name: "API keys" })
          .click();
      } else {
        await page.goto(`${BASE_URL}/developer/api-keys`);
      }

      await page.getByRole("button", { name: "Create" }).click();
      const dialog = page.getByRole("dialog", { name: "Create new API key" });
      await dialog.getByRole("textbox", { name: "Name" }).fill(KEY_NAME);
      await dialog.getByRole("button", { name: "Create API key" }).click();
      await page
        .getByRole("dialog", { name: "New API key created" })
        .getByRole("button", { name: "Done" })
        .click();

      // The new key's row sits inside the screen, not beside the header.
      // The new key's name and its Delete action sit inside the screen, not
      // past a sideways scroll. Phones show a stacked list, wider screens the
      // table; only one of them is visible.
      const onScreen = async (name: string, locator: Locator) => {
        await locator.waitFor();
        const box = await locator.boundingBox();
        assert.ok(
          box && box.x >= 0 && box.x + box.width <= viewport.width,
          `${name} is off screen at x=${box?.x}`,
        );
      };
      await onScreen(
        "the key name",
        page.getByText(KEY_NAME, { exact: true }).filter({ visible: true }),
      );
      await onScreen(
        "the Delete action",
        page
          .getByRole("button", { name: "Delete API key" })
          .filter({ visible: true }),
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "the page scrolls sideways");
      await shot("1-api-keys");

      if (size === "phone") {
        await page.getByRole("link", { name: "Back", exact: true }).click();
        await page.waitForURL(`${BASE_URL}/you/developer`);
        await page
          .getByRole("heading", { level: 1, name: "Developer" })
          .waitFor();
        await shot("2-back");
        await page
          .getByRole("navigation", { name: "Developer" })
          .getByRole("link", { name: "OAuth clients" })
          .click();
      } else {
        // One click from section to section, with the current one marked.
        const sections = page.getByRole("navigation", {
          name: "Developer sections",
        });
        await sections.getByRole("link", { name: "OAuth clients" }).click();
        await page.waitForURL(`${BASE_URL}/developer/oauth-clients`);
        assert.equal(
          await sections
            .getByRole("link", { name: "OAuth clients" })
            .getAttribute("aria-current"),
          "page",
        );
      }
      await page.waitForURL(`${BASE_URL}/developer/oauth-clients`);
      if (size === "phone") {
        // Phones switch section through You → Developer, not a row of tabs.
        assert.equal(
          await page
            .getByRole("navigation", { name: "Developer sections" })
            .count(),
          0,
          "the section row shows on a phone",
        );
      }

      await page.getByRole("button", { name: "Create OAuth client" }).click();
      const clientDialog = page.getByRole("dialog", {
        name: "Create new OAuth client",
      });
      await clientDialog
        .getByRole("textbox", { name: "Name" })
        .fill(CLIENT_NAME);
      await clientDialog
        .getByRole("textbox", { name: "Redirect URIs" })
        .fill(REDIRECT_URI);
      await clientDialog
        .getByRole("button", { name: "Create OAuth client" })
        .click();
      await page
        .getByRole("dialog", { name: "OAuth client created" })
        .getByRole("button", { name: "Done" })
        .click();

      // The client's whole name and all three actions sit inside the screen.
      const clientName = page.getByText(CLIENT_NAME, { exact: true });
      await onScreen("the client name", clientName);
      assert.equal(
        await clientName.evaluate((el) => el.scrollWidth > el.clientWidth),
        false,
        "the client name is cut off",
      );
      const redirect = await page
        .getByText(REDIRECT_URI, { exact: true })
        .boundingBox();
      for (const action of [
        "Edit OAuth client",
        "Rotate client secret",
        "Delete OAuth client",
      ]) {
        const button = page.getByRole("button", { name: action });
        await onScreen(action, button);
        if (size === "phone") {
          // Phones put the actions in a row at the card's foot, below the
          // details, not in a column beside them.
          const box = await button.boundingBox();
          assert.ok(
            box && redirect && box.y >= redirect.y + redirect.height,
            `${action} is not below the client details`,
          );
        }
      }
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1,
        ),
        false,
        "the OAuth page scrolls sideways",
      );
      await shot("3-oauth-clients");

      // A filter that hides every client says so in the list, not a blank card.
      await page
        .getByRole("searchbox", { name: "Filter this list" })
        .fill("zebra");
      await page
        .getByText("No OAuth clients match your search.", { exact: true })
        .waitFor();
      await shot("4-oauth-no-match");

      assert.deepEqual(errors, [], "page errors");
      await context.close();
    });
  });
}
