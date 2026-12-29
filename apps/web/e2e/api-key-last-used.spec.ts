import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  coreUrl,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A user creates an API key: it says "No recorded use". One read through
// Core with that key, and the list says "Used just now"; Delete then warns
// that the key is still in use. Reads only: the key lists the user's own
// Tasks. The key stays in memory, is never logged, and no screenshot is taken
// while it shows.
const KEY_NAME = "E2E recipe sync";

test.use(touchBelowDesktop);

async function createApiKey(page: Page) {
  await expect(
    page.getByText("Create your first API key to get started."),
  ).toBeVisible();
  // Wait for client hydration so clicking Create opens the dialog reliably.
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Create" }).click();
  const dialog = page.getByRole("dialog", { name: "Create new API key" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(KEY_NAME);
  await dialog.getByRole("button", { name: "Create API key" }).click();
  const created = page.getByRole("dialog", { name: "New API key created" });
  // The key is the dialog's one button that is neither Done nor Close.
  const key = await created
    .getByRole("button")
    .filter({ hasNotText: /^(Done|Close)$/ })
    .innerText();
  await created.getByRole("button", { name: "Done" }).click();
  return key.trim();
}

test("a key shows its last use, and Delete warns while it is in use", async ({
  signedInPage: page,
  baseURL,
}, testInfo) => {
  const size = testInfo.project.name;
  const core = coreUrl(baseURL);
  const errors = collectPageErrors(page);

  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await expect(page).toHaveURL(/\/chat$/);

  if (size === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Menu" })
      .click();
    await page.getByRole("link", { name: "Developer" }).click();
    await page
      .getByRole("navigation", { name: "Developer" })
      .getByRole("link", { name: "API keys" })
      .click();
  } else {
    await page.goto("/developer/api-keys");
  }

  const key = await createApiKey(page);
  // A fresh key has no recorded use.
  await expect(
    page
      .getByText("No recorded use", { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();

  // Native fetch, not page.request: Playwright's DEBUG=pw:api prints
  // request headers. No redirects, so the key goes only to the paired
  // Core; failures report status only.
  const read = await fetch(new URL("/v1/tasks?limit=1", core).href, {
    redirect: "manual",
    headers: { authorization: `Bearer ${key}` },
  });
  expect(read.status, "reading Tasks with the key failed").toBe(200);

  await page.reload();
  const used = page
    .getByText(size === "desktop" ? "just now" : "Used just now", {
      exact: true,
    })
    .filter({ visible: true });
  await expect(used).toBeVisible();

  await page
    .getByRole("button", { name: "Delete API key" })
    .filter({ visible: true })
    .click();
  const dialog = page.getByRole("alertdialog", {
    name: "Delete API key",
  });
  await expect(
    dialog.getByText(
      "This key was used just now. Anything still using it will stop working.",
    ),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  expect(withoutAblyAuthErrors(errors), "page errors").toEqual([]);
});
